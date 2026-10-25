// asentum-indexer · HTTP API. Exposes /health, /address/:addr/stats,
// /address/:addr/txs. Bound to 127.0.0.1 in production; the Next.js
// explorer proxies browser traffic through its /api/indexer route.
//
// milkie · 2026

import { createServer } from 'node:http';
import { makeRpc } from './rpc.js';
import { URL } from 'node:url';
import { txsForAddress, statsForAddress, decodeMethod, setTxMethod, indexHealth, recentTxs, globalStats, proposerStats, listContracts, normAddr, transfersForAddress, tokensForAddress, transfersForTx, getMeta } from './db.js';

// An address in the path, 0x hex or ase1. Normalised to lowercase hex.
const ADDR_PATH = '(0x[0-9a-fA-F]{40}|ase1[02-9ac-hj-np-z]{38})';
function pathAddr(raw) {
  const a = normAddr(raw);
  return /^0x[0-9a-f]{40}$/.test(a) ? a : null;
}

// Token balances per address, kept briefly so a page that re-renders does
// not re-read every balanceOf from the node.
const HOLDINGS_TTL_MS = 20_000;
const MAX_HOLDINGS = 60;
const holdingsCache = new Map(); // addr -> { at, body }

// The public RPC is served by nodes started from a short snapshot, which
// cannot look up old transactions. Fill methods for those from a node that
// keeps the whole chain, only for the rows the public RPC could not answer.
const HISTORY_RPC_URL = process.env.HISTORY_RPC_URL || 'http://204.168.220.88:8545';

export function startApi({ db, rpc, view = null, port, host }) {
  const historyRpc = makeRpc(HISTORY_RPC_URL);
  const server = createServer(async (req, res) => {
    // Lenient CORS for local-dev convenience. In production the indexer
    // sits behind localhost and only Next.js reaches it, so the headers
    // are effectively no-ops.
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const path = u.pathname;

      if (path === '/health') {
        const stats = indexHealth(db);
        let head = null;
        let lag = null;
        try {
          head = await rpc.getBlockNumber();
          lag = head - stats.lastIndexedBlock;
        } catch {}
        return json(res, 200, { ok: true, ...stats, head, lag });
      }

      // Network-wide aggregate counts.
      if (path === '/stats') {
        return json(res, 200, globalStats(db));
      }

      // Latest N transactions across the whole chain, regardless of address.
      if (path === '/txs/recent') {
        const limit = Math.min(50, Math.max(1, parseInt(u.searchParams.get('limit') || '13', 10)));
        return json(res, 200, { rows: recentTxs(db, limit) });
      }

      // All deployed contracts (dynamic: any tx that created a contract).
      if (path === '/contracts') {
        return json(res, 200, { contracts: listContracts(db) });
      }

      // Per-validator proposer stats: total blocks and recent-window blocks.
      // Window is configurable up to 100k blocks (~5.8 days at 5s blocks).
      if (path === '/validators/proposer-stats') {
        const window = Math.min(100000, Math.max(1, parseInt(u.searchParams.get('window') || '30', 10)));
        return json(res, 200, proposerStats(db, window));
      }

      // /address/:addr/transfers?page=&size=&kind=native|token
      // Native ASE paid out by contracts and token transfers that touch the
      // address, read from receipt events.
      const trMatch = path.match(new RegExp(`^/address/${ADDR_PATH}/transfers$`));
      if (trMatch) {
        const addr = pathAddr(trMatch[1]);
        if (!addr) return json(res, 400, { error: 'bad address' });
        const page = Math.max(1, parseInt(u.searchParams.get('page') || '1', 10));
        const size = Math.min(100, Math.max(1, parseInt(u.searchParams.get('size') || '25', 10)));
        const k = u.searchParams.get('kind');
        const kind = k === 'native' || k === 'token' ? k : null;
        const result = transfersForAddress(db, addr, { page, size, kind });
        // Transfers are indexed from the block this feature went live, and
        // the backfill (src/backfill-transfers.js) walks down from there.
        // indexedFrom is the lowest block covered, so the page can say so.
        const liveFrom = getMeta(db, 'transfers_from_block');
        const cursor = getMeta(db, 'transfers_backfill_cursor');
        const from = [liveFrom, cursor].filter((x) => x != null).map(Number);
        return json(res, 200, { ...result, indexedFrom: from.length ? Math.min(...from) : null });
      }

      // /address/:addr/tokens — ARC-20 tokens the address has sent or
      // received, with the current balanceOf for each.
      const tkMatch = path.match(new RegExp(`^/address/${ADDR_PATH}/tokens$`));
      if (tkMatch) {
        const addr = pathAddr(tkMatch[1]);
        if (!addr) return json(res, 400, { error: 'bad address' });
        const hit = holdingsCache.get(addr);
        if (hit && Date.now() - hit.at < HOLDINGS_TTL_MS) return json(res, 200, hit.body);
        const tokens = tokensForAddress(db, addr, MAX_HOLDINGS);
        const out = [];
        for (let i = 0; i < tokens.length; i += 6) {
          const chunk = tokens.slice(i, i + 6);
          const bals = await Promise.all(chunk.map((t) => (view ? view(t.address, 'balanceOf', [addr]).catch(() => null) : null)));
          chunk.forEach((t, j) => {
            const b = bals[j];
            const ok = b != null && /^\d+$/.test(String(b));
            out.push({ ...t, balance: ok ? String(b) : null });
          });
        }
        const body = { tokens: out, limit: MAX_HOLDINGS };
        holdingsCache.set(addr, { at: Date.now(), body });
        if (holdingsCache.size > 5000) holdingsCache.delete(holdingsCache.keys().next().value);
        return json(res, 200, body);
      }

      // /tx/:hash/transfers — the indexed transfers of one tx.
      const txTrMatch = path.match(/^\/tx\/(0x[0-9a-fA-F]{64})\/transfers$/);
      if (txTrMatch) {
        return json(res, 200, { rows: transfersForTx(db, txTrMatch[1]) });
      }

      // /address/:addr/txs?page=&size=&role=
      const txMatch = path.match(new RegExp(`^/address/${ADDR_PATH}/txs$`));
      if (txMatch) {
        const addr = pathAddr(txMatch[1]);
        if (!addr) return json(res, 400, { error: 'bad address' });
        const page = Math.max(1, parseInt(u.searchParams.get('page') || '1', 10));
        const size = Math.min(100, Math.max(1, parseInt(u.searchParams.get('size') || '25', 10)));
        const role = u.searchParams.get('role'); // 'from' | 'to' | 'created' | null
        const result = txsForAddress(db, addr, { page, size, role });
        // Rows indexed before the method column existed: fill the method in
        // for the page being viewed (at most `size` lookups) and keep it.
        const missing = result.rows.filter((r) => r.method == null);
        if (missing.length > 0) {
          try {
            const txs = await rpc.batch(missing.map((r) => ({ method: 'eth_getTransactionByHash', params: [r.hash] })));
            missing.forEach((r, i) => {
              const tx = txs[i];
              const m = tx ? decodeMethod(tx.input, tx.to) : null;
              if (m) { r.method = m; setTxMethod(db, r.hash, m); }
            });
            const still = missing.filter((r) => r.method == null);
            if (still.length > 0) {
              const old = await historyRpc.batch(still.map((r) => ({ method: 'eth_getTransactionByHash', params: [r.hash] })));
              still.forEach((r, i) => {
                const tx = old[i];
                const m = tx ? decodeMethod(tx.input, tx.to) : null;
                if (m) { r.method = m; setTxMethod(db, r.hash, m); }
              });
            }
          } catch { /* leave blank; the next view retries */ }
        }
        return json(res, 200, result);
      }

      // /address/:addr/stats
      const statMatch = path.match(new RegExp(`^/address/${ADDR_PATH}/stats$`));
      if (statMatch) {
        const addr = pathAddr(statMatch[1]);
        if (!addr) return json(res, 400, { error: 'bad address' });
        return json(res, 200, statsForAddress(db, addr));
      }

      return json(res, 404, { error: 'not found' });
    } catch (err) {
      console.error('[api] handler error:', err);
      return json(res, 500, { error: err?.message || 'internal error' });
    }
  });

  server.listen(port, host, () => {
    console.log(`[api] listening on http://${host}:${port}`);
  });

  return server;
}

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

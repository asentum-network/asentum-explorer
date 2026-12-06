import { writeFileSync } from 'node:fs';
// asentum-indexer · HTTP API. Exposes /health, /address/:addr/stats,
// /address/:addr/txs. Bound to 127.0.0.1 in production; the Next.js
// explorer proxies browser traffic through its /api/indexer route.
//
// milkie · 2026

import { createServer } from 'node:http';
import { hexToAse1 } from './addr-util.mjs';
import { safeImageUrl, resolveNftUri, tokenIdStr, DEFAULT_IPFS_GATEWAY } from '../../lib/nft.mjs';
import {
  listCollections, getCollection, collectionCounts, collectionTokens, getToken as getNftToken, tokenTransfers,
  collectionTransfers, nftsOwnedBy, nftTransfersForAddress, nftTransfersForTx,
} from './nft-db.js';
import { makeRpc } from './rpc.js';
import { primaryNames, nameInfo, nameHistory, namesOfAddress, addressNameHistory, recentNames, namesTotals } from './names-db.js';
import { namesStatus } from './names-worker.js';
import { tokenHolders, isEligibleToken, minHolders } from './token-holders-db.js';
import { normalizeName } from '../../lib/names.mjs';
import { URL } from 'node:url';
import { txsForAddress, statsForAddress, decodeMethod, setTxMethod, indexHealth, recentTxs, globalStats, proposerStats, listContracts, normAddr, transfersForAddress, tokensForAddress, transfersForTx, getMeta, getToken } from './db.js';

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

const CURRENT_FILE = '/run/asentum-indexer/current';
let currentFileOk = true;
function noteRequest(url) {
  if (!currentFileOk) return;
  try { writeFileSync(CURRENT_FILE, `${new Date().toISOString()} ${String(url).slice(0, 300)}\n`); }
  catch { currentFileOk = false; }
}

export function startApi({ db, rpc, view = null, port, host }) {
  const historyRpc = makeRpc(HISTORY_RPC_URL);
  const server = createServer(async (req, res) => {
    // 2026-12-05: the API runs synchronous SQLite on the main thread, so one
    // pathological request freezes indexing and every other request (14:47 UTC
    // that day, 35+ min). The request being handled is written to a tmpfs file
    // first, so after a freeze `cat /run/asentum-indexer/current` names it, and
    // anything slower than 2 s is logged when it finishes.
    const t0 = Date.now();
    noteRequest(req.url);
    res.on('finish', () => {
      const ms = Date.now() - t0;
      if (ms > 2000) console.warn(`[api] slow ${ms} ms ${String(req.url).slice(0, 200)}`);
    });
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
      // Paged, newest first (2026-12-06; the whole list froze the indexer).
      if (path === '/contracts') {
        const { page, size } = pageParams(u, 25);
        return json(res, 200, listContracts(db, { page, size }));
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

      // /address/:addr/tokens: ARC-20 tokens the address has sent or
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

      // /token/:addr/holders?page=&size= (2026-11-07). ARC-20 holders by
      // balance, read from the token contract by token-holders-worker.js.
      // pct is the share of the balances known so far; pending is how many
      // holders of this token are still waiting for a balanceOf, so the page
      // can say the list is still being counted.
      const thMatch = path.match(new RegExp(`^/token/${ADDR_PATH}/holders$`));
      if (thMatch) {
        const addr = pathAddr(thMatch[1]);
        if (!addr) return json(res, 400, { error: 'bad address' });
        const tk = getToken(db, addr);
        // Tokens below the recipient minimum (AsePad spam) answer like a
        // non-token, so the explorer shows no Holders tab for them.
        if (!tk || tk.is_token !== 1 || !isEligibleToken(db, addr)) return json(res, 404, { error: 'not an indexed ARC-20 token' });
        const { page, size } = pageParams(u, 25);
        const r = tokenHolders(db, addr, { page, size });
        return json(res, 200, {
          token: { address: hexToAse1(addr), symbol: tk.symbol, name: tk.name, decimals: tk.decimals ?? 18 },
          ...r,
          min_holders: minHolders(),
        });
      }

      // /tx/:hash/transfers: the indexed transfers of one tx (and its NFT
      // transfers under nfts).
      const txTrMatch = path.match(/^\/tx\/(0x[0-9a-fA-F]{64})\/transfers$/);
      if (txTrMatch) {
        return json(res, 200, { rows: transfersForTx(db, txTrMatch[1]), nfts: nftTransfersForTx(db, txTrMatch[1]).map(nftTransferOut) });
      }

      // ---- Native @usernames (src/names-db.js; index-only queries) ----
      // Every answer carries active (the node's view, see names-worker.js).
      // The explorer shows nothing while it is false.

      // /names/status
      if (path === '/names/status') {
        return json(res, 200, { ...namesState(db), ...namesTotals(db), lastIndexedBlock: parseInt(getMeta(db, 'last_indexed_block') || '-1', 10) });
      }

      // /names/primary?a=<addr>&a=<addr>... (up to 100, 0x or ase1)
      // -> { active, names: { <ase1>: name } } for the addresses that have one.
      if (path === '/names/primary') {
        const st = namesState(db);
        const raw = u.searchParams.getAll('a').flatMap((x) => x.split(',')).slice(0, 100);
        const hexes = [...new Set(raw.map((x) => pathAddr(x.trim())).filter(Boolean))];
        const out = {};
        if (st.active) for (const [a, n] of primaryNames(db, hexes)) out[hexToAse1(a)] = n;
        return json(res, 200, { active: st.active, names: out });
      }

      // /names/recent?limit=
      if (path === '/names/recent') {
        const st = namesState(db);
        const limit = Math.min(50, Math.max(1, parseInt(u.searchParams.get('limit') || '20', 10) || 20));
        return json(res, 200, { active: st.active, rows: st.active ? recentNames(db, limit).map(nameOut) : [], ...namesTotals(db) });
      }

      // /names/name/:name -> owner, records, primary flag, history
      const nmMatch = path.match(/^\/names\/name\/([^/]{1,80})$/);
      if (nmMatch) {
        const st = namesState(db);
        let raw = nmMatch[1];
        try { raw = decodeURIComponent(raw); } catch { /* keep */ }
        const name = normalizeName(raw);
        if (!name) return json(res, 400, { active: st.active, error: 'invalid name' });
        const info = st.active ? nameInfo(db, name) : null;
        const history = st.active ? nameHistory(db, name, 100).map(nameEventOut) : [];
        return json(res, info ? 200 : 404, { active: st.active, name, info: info ? nameOut(info) : null, history });
      }

      // /names/address/:addr -> its primary name, the names it owns, its name history
      const naMatch = path.match(new RegExp(`^/names/address/${ADDR_PATH}$`));
      if (naMatch) {
        const st = namesState(db);
        const addr = pathAddr(naMatch[1]);
        if (!addr) return json(res, 400, { error: 'bad address' });
        if (!st.active) return json(res, 200, { active: false, address: hexToAse1(addr), primary: null, names: [], total: 0, history: [] });
        const r = namesOfAddress(db, addr, 100);
        return json(res, 200, {
          active: true, address: hexToAse1(addr), primary: r.primary, total: r.total,
          names: r.names.map(nameOut), history: addressNameHistory(db, addr, 50).map(nameEventOut),
        });
      }

      // ---- ARC-721 (see src/nft-db.js; every query is index-only) ----

      // /tx/:hash/nfts: NFT transfers of one tx.
      const txNftMatch = path.match(/^\/tx\/(0x[0-9a-fA-F]{64})\/nfts$/);
      if (txNftMatch) {
        return json(res, 200, { rows: nftTransfersForTx(db, txNftMatch[1]).map(nftTransferOut) });
      }

      // /nft/collections?page=&size=
      if (path === '/nft/collections') {
        const { page, size } = pageParams(u, 24);
        const r = listCollections(db, page, size);
        return json(res, 200, {
          page: r.page, size: r.size, total: r.total,
          rows: r.rows.map((c) => collectionOut(c, collectionCounts(db, c.address))),
        });
      }

      // /nft/collection/:addr?page=&size=: info plus a page of its tokens.
      const collMatch = path.match(new RegExp(`^/nft/collection/${ADDR_PATH}$`));
      if (collMatch) {
        const addr = pathAddr(collMatch[1]);
        if (!addr) return json(res, 400, { error: 'bad address' });
        const c = getCollection(db, addr);
        if (!c || c.is_nft !== 1) return json(res, 404, { error: c && c.is_nft == null ? 'collection not verified yet' : 'not an indexed ARC-721 collection' });
        const { page, size } = pageParams(u, 24);
        const counts = collectionCounts(db, addr);
        const t = collectionTokens(db, addr, page, size);
        return json(res, 200, {
          collection: collectionOut(c, counts),
          tokens: { page: t.page, size: t.size, total: counts.tokens, rows: t.rows.map((x) => tokenOut(x, c)) },
          page: t.page, size: t.size, total: counts.tokens,
        });
      }

      // /nft/collection/:addr/transfers?page=&size=
      const collTrMatch = path.match(new RegExp(`^/nft/collection/${ADDR_PATH}/transfers$`));
      if (collTrMatch) {
        const addr = pathAddr(collTrMatch[1]);
        if (!addr) return json(res, 400, { error: 'bad address' });
        const c = getCollection(db, addr);
        if (!c || c.is_nft !== 1) return json(res, 404, { error: 'not an indexed ARC-721 collection' });
        const { page, size } = pageParams(u, 25);
        const r = collectionTransfers(db, addr, page, size);
        return json(res, 200, { page: r.page, size: r.size, total: r.total, rows: r.rows.map((x) => nftTransferOut({ ...x, collection_name: c.name, collection_symbol: c.symbol })) });
      }

      // /nft/token/:addr/:id: one token: owner, metadata, transfer history.
      const tokMatch = path.match(new RegExp(`^/nft/token/${ADDR_PATH}/([0-9]{1,78})$`));
      if (tokMatch) {
        const addr = pathAddr(tokMatch[1]);
        const id = tokenIdStr(tokMatch[2]);
        if (!addr || !id) return json(res, 400, { error: 'bad address or token id' });
        const c = getCollection(db, addr);
        if (!c || c.is_nft !== 1) return json(res, 404, { error: 'not an indexed ARC-721 collection' });
        const t = getNftToken(db, addr, id);
        if (!t) return json(res, 404, { error: 'token not found' });
        const transfers = tokenTransfers(db, addr, id, 100);
        return json(res, 200, {
          token: tokenOut(t, c),
          collection: collectionOut(c, collectionCounts(db, addr)),
          transfers: transfers.map((x) => nftTransferOut({ ...x, collection_name: c.name, collection_symbol: c.symbol, meta_name: t.meta_name, meta_image: t.meta_image })),
        });
      }

      // /address/:addr/nfts?page=&size=: NFTs the address holds now.
      const ownMatch = path.match(new RegExp(`^/address/${ADDR_PATH}/nfts$`));
      if (ownMatch) {
        const addr = pathAddr(ownMatch[1]);
        if (!addr) return json(res, 400, { error: 'bad address' });
        const { page, size } = pageParams(u, 24);
        const r = nftsOwnedBy(db, addr, page, size);
        const rows = r.rows.map((x) => tokenOut(x, { address: x.collection, name: x.collection_name, symbol: x.collection_symbol }));
        return json(res, 200, {
          address: hexToAse1(addr), page: r.page, size: r.size, total: r.total,
          // Compact form for wallets: name is the token's metadata name (or
          // "SYMBOL #id" until it is fetched), symbol the collection's.
          items: rows.map((t) => ({
            collection: t.collection,
            collectionName: t.collectionName,
            name: t.name || `${t.collectionSymbol || t.collectionName || 'NFT'} #${t.tokenId}`,
            symbol: t.collectionSymbol,
            tokenId: t.tokenId,
            image: t.image,
            tokenURI: t.tokenURI,
            owner: t.owner,
          })),
          rows,
        });
      }

      // /address/:addr/nft-transfers?page=&size=: NFTs sent or received.
      const ownTrMatch = path.match(new RegExp(`^/address/${ADDR_PATH}/nft-transfers$`));
      if (ownTrMatch) {
        const addr = pathAddr(ownTrMatch[1]);
        if (!addr) return json(res, 400, { error: 'bad address' });
        const { page, size } = pageParams(u, 25);
        const r = nftTransfersForAddress(db, addr, page, size);
        return json(res, 200, { page: r.page, size: r.size, total: r.total, rows: r.rows.map(nftTransferOut) });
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

function pageParams(u, defSize) {
  const page = Math.min(100000, Math.max(1, parseInt(u.searchParams.get('page') || '1', 10) || 1));
  // ?limit= is accepted as another name for ?size= (wallet integrations).
  const raw = u.searchParams.get('size') || u.searchParams.get('limit') || String(defSize);
  const size = Math.min(100, Math.max(1, parseInt(raw, 10) || defSize));
  return { page, size };
}

// ---- NFT response shapes (addresses always ase1; images ready for <img>) --

const IPFS_GATEWAY = process.env.IPFS_GATEWAY || DEFAULT_IPFS_GATEWAY;
const ase1 = (a) => (a ? hexToAse1(a) : null);
const ZERO_HEX = '0x0000000000000000000000000000000000000000';

function parseJsonCol(v) {
  if (!v) return null;
  try { return JSON.parse(v); } catch { return null; }
}

function collectionOut(c, counts = null) {
  const meta = parseJsonCol(c.meta_json);
  return {
    address: ase1(c.address),
    standard: 'ARC-721',
    name: c.name,
    symbol: c.symbol,
    totalSupply: c.total_supply,
    totalMinted: c.total_minted,
    maxSupply: c.max_supply,
    owner: ase1(c.contract_owner),
    firstBlock: c.first_block,
    firstTx: c.first_tx,
    image: safeImageUrl(c.preview_image, IPFS_GATEWAY),
    description: meta?.description ?? null,
    metadataURI: c.meta_uri || null,
    ...(counts ? { tokens: counts.tokens, burned: counts.burned, holders: counts.holders } : {}),
  };
}

function metadataStatus(t) {
  if (t.meta_fetched_at) return 'ok';
  if (t.burned && t.meta_next_at == null) return 'unavailable';
  if (t.meta_next_at != null) return 'pending';
  if (t.meta_error) return 'error';
  return 'pending';
}

function tokenOut(t, c) {
  return {
    collection: ase1(t.collection),
    collectionName: c?.name ?? null,
    collectionSymbol: c?.symbol ?? null,
    tokenId: t.token_id,
    owner: t.burned ? null : ase1(t.owner),
    burned: !!t.burned,
    tokenURI: t.token_uri ?? null,
    tokenURIResolved: t.token_uri ? (/^data:/i.test(t.token_uri) ? null : resolveNftUri(t.token_uri, IPFS_GATEWAY)) : null,
    name: t.meta_name ?? null,
    description: t.meta_description ?? null,
    image: safeImageUrl(t.meta_image, IPFS_GATEWAY),
    imageRaw: t.meta_image ?? null,
    attributes: parseJsonCol(t.meta_attributes) || [],
    metadataStatus: metadataStatus(t),
    metadataError: t.meta_fetched_at ? null : t.burned && t.meta_next_at == null ? 'burned before its metadata was read' : t.meta_error ?? null,
    metadataFetchedAt: t.meta_fetched_at ?? null,
    mintedBlock: t.minted_block ?? null,
    lastBlock: t.last_block ?? null,
    lastTx: t.last_tx ?? null,
  };
}

function nftTransferOut(x) {
  return {
    txHash: x.tx_hash,
    logIndex: x.log_index,
    blockNumber: x.block_number,
    timestamp: x.timestamp,
    collection: ase1(x.collection),
    collectionName: x.collection_name ?? null,
    collectionSymbol: x.collection_symbol ?? null,
    tokenId: x.token_id,
    tokenName: x.meta_name ?? null,
    image: x.meta_image !== undefined ? safeImageUrl(x.meta_image, IPFS_GATEWAY) : undefined,
    from: ase1(x.from_addr),
    to: ase1(x.to_addr),
    kind: x.from_addr === ZERO_HEX ? 'mint' : x.to_addr === ZERO_HEX ? 'burn' : 'transfer',
    direct: !!x.direct,
  };
}

// ---- name response shapes (addresses always ase1) ---------------------------

function namesState(db) {
  const st = namesStatus();
  // Indexed names mean the registry is live even if the probe has not
  // answered yet (a busy node right after a restart).
  const active = st.active || (st.supported !== false && namesTotals(db).total > 0);
  return { active, supported: st.supported, activatesAt: st.activatesAt, checkedAt: st.checkedAt };
}

function nameOut(n) {
  return {
    name: n.name,
    owner: ase1(n.owner),
    registeredBlock: n.registered_block,
    registeredTx: n.registered_tx,
    registeredAt: n.registered_at,
    fee: n.fee,
    via: n.via,
    updatedBlock: n.updated_block,
    ...(n.records ? { records: n.records } : {}),
    ...(n.primary != null ? { primary: n.primary } : {}),
  };
}

function nameEventOut(e) {
  return {
    txHash: e.tx_hash,
    logIndex: e.log_index,
    blockNumber: e.block_number,
    timestamp: e.timestamp,
    kind: e.kind,
    name: e.name,
    address: ase1(e.addr1),
    to: ase1(e.addr2),
    data: e.data,
    verified: e.trust !== 0,
  };
}

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

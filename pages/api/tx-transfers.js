// asentum-explorer · /api/tx-transfers?hash=0x...
// Value that moved inside one transaction: native ASE paid out by contracts
// and ARC-20 token transfers, read from the receipt's events with the token
// of each transfer worked out (lib/transfers.mjs). Live from the node, so it
// works for any transaction the node still has, indexed or not.
//
// A swap's top-level tx only shows the ASE sent in; the tokens (or ASE) paid
// back are events inside it, which is why swaps "didn't show up".

import { readTransfers, resolveTransferTokens, readTokenMeta, parsePool } from '@/lib/transfers.mjs';

const RPCS = [
  process.env.TX_INFO_RPC || process.env.CONTRACT_INFO_RPC || 'http://204.168.132.194:8545',
  process.env.HISTORY_RPC_URL || 'http://204.168.220.88:8545',
].filter((v, i, a) => v && a.indexOf(v) === i);

// Token metadata and pool tokens do not change; keep them for the life of
// the process (bounded).
const tokenCache = new Map(); // addr -> meta | null
const poolCache = new Map(); // `${contract}:${id}` -> { token0, token1 } | null
const resultCache = new Map(); // hash -> body (finalized txs never change)

function remember(map, key, value, max = 20000) {
  map.set(key, value);
  if (map.size > max) map.delete(map.keys().next().value);
}

async function jsonRpc(base, method, params) {
  const r = await fetch(base, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const j = await r.json();
  if (j.error) throw new Error(j.error.message || 'rpc error');
  return j.result;
}

function makeView(base) {
  return async (contract, method, args) => {
    const r = await fetch(`${base.replace(/\/+$/, '')}/view`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ contract, method, args }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) {
      const e = new Error(`HTTP ${r.status}`);
      e.network = true;
      throw e;
    }
    const j = await r.json();
    if (!j.ok) throw new Error(j.reason || 'view failed');
    return j.returnValue;
  };
}

async function tokenMeta(view, address) {
  if (tokenCache.has(address)) return tokenCache.get(address);
  let networkFailure = false;
  const guarded = (c, m, a) => view(c, m, a).catch((err) => {
    if (err.network || err.name === 'TimeoutError') networkFailure = true;
    throw err;
  });
  const meta = await readTokenMeta(guarded, address);
  if (meta || !networkFailure) remember(tokenCache, address, meta);
  return meta;
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return res.status(405).json({ error: 'method not allowed' });
  }
  const hash = String(req.query.hash || '').toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(hash)) return res.status(400).json({ error: 'bad hash' });
  if (resultCache.has(hash)) {
    res.setHeader('Cache-Control', 'public, max-age=300');
    return res.status(200).json(resultCache.get(hash));
  }

  try {
    let tx = null;
    let receipt = null;
    let base = RPCS[0];
    for (const b of RPCS) {
      [tx, receipt] = await Promise.all([
        jsonRpc(b, 'eth_getTransactionByHash', [hash]).catch(() => null),
        jsonRpc(b, 'eth_getTransactionReceipt', [hash]).catch(() => null),
      ]);
      if (tx && receipt) { base = b; break; }
    }
    if (!tx || !receipt) return res.status(404).json({ error: 'transaction not found' });

    const view = makeView(base);
    const read = readTransfers(tx, receipt);
    const rows = await resolveTransferTokens(read, {
      isToken: async (a) => !!(await tokenMeta(view, a)),
      poolTokens: async (contract, id) => {
        const key = `${contract}:${id}`;
        if (poolCache.has(key)) return poolCache.get(key);
        const p = parsePool(await view(contract, 'getPool', [String(id)]).catch(() => null));
        if (p) remember(poolCache, key, p);
        return p;
      },
    }, tx.to);

    const transfers = [];
    for (const r of rows) {
      const meta = r.token ? await tokenMeta(view, r.token) : null;
      transfers.push({
        logIndex: r.logIndex,
        kind: r.kind,
        from: r.from,
        to: r.to,
        value: r.value,
        token: r.token,
        symbol: r.kind === 'native' ? 'ASE' : meta?.symbol ?? null,
        name: meta?.name ?? null,
        decimals: r.kind === 'native' ? 18 : meta?.decimals ?? 18,
      });
    }
    const body = { hash, transfers };
    // Only cache once the tx is in a block; a pending one can still change.
    if (tx.blockNumber) remember(resultCache, hash, body, 5000);
    res.setHeader('Cache-Control', tx.blockNumber ? 'public, max-age=300' : 'no-store');
    return res.status(200).json(body);
  } catch (err) {
    return res.status(502).json({ error: 'could not read this transaction right now' });
  }
}

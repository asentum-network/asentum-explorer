// asentum-indexer · Turns receipts into transfer rows (native ASE paid out by
// contracts, ARC-20 token transfers). The decoding rules live in
// lib/transfers.mjs, shared with the explorer's tx page; this file adds the
// lookups (token metadata, AMM pool tokens) cached in SQLite.
//
// milkie · 2026

import { readTransfers, resolveTransferTokens, readTokenMeta, parsePool } from '../../lib/transfers.mjs';
import { getToken, putToken, getPoolTokens, putPoolTokens } from './db.js';
import { isNftCollection } from './nft-db.js';

// Contract reads through the node's POST /view. A contract-level failure
// ({ok:false}) is an answer and can be cached; a network failure is not.
export function makeView(baseUrl) {
  const url = `${String(baseUrl).replace(/\/+$/, '')}/view`;
  return async function view(contract, method, args = []) {
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contract, method, args }),
        signal: AbortSignal.timeout(6_000),
      });
    } catch (err) {
      const e = new Error(`view unreachable: ${err.message}`);
      e.network = true;
      throw e;
    }
    if (!res.ok) {
      const e = new Error(`view HTTP ${res.status}`);
      e.network = true;
      throw e;
    }
    const j = await res.json();
    if (!j.ok) throw new Error(j.reason || 'view failed');
    return j.returnValue;
  };
}

// Token metadata, from the cache or the chain. Returns the tokens row.
export async function tokenInfo(db, view, address) {
  const cached = getToken(db, address);
  if (cached) return cached;
  let networkFailure = false;
  const guarded = async (c, m, a) => {
    try { return await view(c, m, a); } catch (err) {
      if (err.network) networkFailure = true;
      throw err;
    }
  };
  const meta = await readTokenMeta(guarded, address);
  // A node that could not be reached says nothing about the contract, so
  // only cache a "not a token" answer the node actually gave.
  if (!meta && networkFailure) return null;
  putToken(db, address, meta);
  return getToken(db, address);
}

export function lookups(db, view) {
  return {
    isToken: async (address) => {
      // An ARC-721 collection answers symbol() too, but it is not an ARC-20
      // token: never let it explain a token transfer.
      if (isNftCollection(db, address) === 1) return false;
      const row = await tokenInfo(db, view, address);
      return !!row?.is_token;
    },
    poolTokens: async (contract, poolId) => {
      const cached = getPoolTokens(db, contract, poolId);
      if (cached) return cached;
      let raw;
      try { raw = await view(contract, 'getPool', [String(poolId)]); } catch { return null; }
      const p = parsePool(raw);
      // Pool tokens never change once the pool exists.
      if (p) putPoolTokens(db, contract, poolId, p);
      return p;
    },
  };
}

// Token metadata for tokens found through another event (a Swap names its
// tokens) is fetched in the background: a /view on a busy node can take
// seconds, and indexing should not wait for a symbol. Until it lands the
// transfer is stored with its token address and shows without a symbol.
const metaQueue = new Set();
let metaWorker = null;
function queueMeta(db, view, address) {
  if (getToken(db, address)) return;
  metaQueue.add(address);
  if (metaWorker) return;
  metaWorker = (async () => {
    while (metaQueue.size > 0) {
      const a = metaQueue.values().next().value;
      metaQueue.delete(a);
      try { await tokenInfo(db, view, a); } catch { /* retried when seen again */ }
    }
    metaWorker = null;
  })();
}

// Transfer rows for one tx: [{ txHash, logIndex, kind, token, from, to, value }].
export async function txTransfers(db, view, tx, receipt, { waitForMeta = false } = {}) {
  if (!receipt) return [];
  const read = readTransfers(tx, receipt);
  if (read.transfers.length === 0) return [];
  const rows = await resolveTransferTokens(read, lookups(db, view), tx.to);
  for (const r of rows) {
    if (!r.token) continue;
    if (waitForMeta) await tokenInfo(db, view, r.token).catch(() => null);
    else queueMeta(db, view, r.token);
  }
  const hash = String(tx.hash || receipt.transactionHash).toLowerCase();
  return rows.map((r) => ({ txHash: hash, ...r }));
}

// Transfer rows for every tx of a block.
export async function blockTransfers(db, view, block, receiptsByHash) {
  const out = [];
  for (const tx of block.transactions || []) {
    if (!tx || typeof tx !== 'object') continue;
    if (!tx.input || tx.input === '0x') continue; // plain transfers emit nothing
    const receipt = receiptsByHash[String(tx.hash).toLowerCase()];
    try {
      out.push(...(await txTransfers(db, view, tx, receipt)));
    } catch (err) {
      console.error(`[transfers] tx ${tx.hash} skipped:`, err.message);
    }
  }
  return out;
}

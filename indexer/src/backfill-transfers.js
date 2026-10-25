// asentum-indexer · One-shot backfill of the transfers table for blocks
// indexed before transfer indexing existed.
//
// The live indexer records transfers from the block it was upgraded at
// (meta transfers_from_block). This script walks DOWN from there, so the
// covered range is always one piece [cursor, head] and the address page can
// say how far back its transfer list goes. It only touches contract calls
// (txs with input); plain transfers emit no events. Resumable: progress is
// kept in meta transfers_backfill_cursor.
//
//   node src/backfill-transfers.js [--to 0] [--from N]
//
// Env: DB_PATH, HISTORY_RPC_URL (a node with the whole chain; receipts of
// old txs are not on light-snapshot nodes), VIEW_RPC_URL, RATE_MS (pause
// between RPC requests, default 1000), TX_BATCH (txs per request, default
// 20; each tx is two calls), BLOCK_SPAN (blocks per DB scan, default 200).
// Safe to run while the indexer runs.
//
// milkie · 2026

import { openDb, getMeta, setMeta, replaceTxTransfers } from './db.js';
import { makeRpc } from './rpc.js';
import { makeView, txTransfers } from './transfers.js';

function arg(name, def = null) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v == null || v.startsWith('--') ? true : v;
}

const RPC_URL = process.env.HISTORY_RPC_URL || process.env.RPC_URL || 'http://204.168.220.88:8545';
const DB_PATH = process.env.DB_PATH || './data/index.db';
const RATE_MS = parseInt(process.env.RATE_MS || '1000', 10);
const TX_BATCH = parseInt(process.env.TX_BATCH || '20', 10);
const BLOCK_SPAN = parseInt(process.env.BLOCK_SPAN || '200', 10);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const db = openDb(DB_PATH);
const rpc = makeRpc(RPC_URL);
const view = makeView(process.env.VIEW_RPC_URL || RPC_URL);

const liveFrom = getMeta(db, 'transfers_from_block');
const cursorMeta = getMeta(db, 'transfers_backfill_cursor');
let top = arg('from') != null ? parseInt(arg('from'), 10) : cursorMeta != null ? parseInt(cursorMeta, 10) - 1 : liveFrom != null ? parseInt(liveFrom, 10) - 1 : NaN;
const bottom = parseInt(arg('to', '0'), 10);
if (!Number.isFinite(top)) {
  console.error('[backfill] no starting point: run the upgraded indexer first (it records transfers_from_block) or pass --from N');
  process.exit(2);
}

async function withRetry(fn, what) {
  for (let attempt = 0; ; attempt++) {
    try { return await fn(); } catch (err) {
      if (attempt >= 8) throw err;
      const wait = Math.min(60_000, RATE_MS * 2 ** (attempt + 1));
      console.warn(`[backfill] ${what} failed (${err.message}); retrying in ${wait} ms`);
      await sleep(wait);
    }
  }
}

const callsIn = db.prepare(`
  SELECT hash, block_number, timestamp FROM txs
  WHERE block_number BETWEEN ? AND ? AND has_input = 1 AND status = 1
  ORDER BY block_number DESC
`);

console.log(`[backfill] rpc=${RPC_URL} from block ${top} down to ${bottom}`);
let txCount = 0;
let rowCount = 0;
const started = Date.now();

while (top >= bottom) {
  const lo = Math.max(bottom, top - BLOCK_SPAN + 1);
  const calls = callsIn.all(lo, top);
  for (let i = 0; i < calls.length; i += TX_BATCH) {
    const chunk = calls.slice(i, i + TX_BATCH);
    const res = await withRetry(() => rpc.batch(chunk.flatMap((t) => [
      { method: 'eth_getTransactionByHash', params: [t.hash] },
      { method: 'eth_getTransactionReceipt', params: [t.hash] },
    ])), `txs at ${chunk[0].block_number}`);
    const rows = [];
    for (let j = 0; j < chunk.length; j++) {
      const tx = res[2 * j];
      const receipt = res[2 * j + 1];
      if (!tx || !receipt) continue;
      rows.push({ t: chunk[j], transfers: await txTransfers(db, view, tx, receipt, { waitForMeta: true }) });
    }
    db.transaction(() => {
      for (const r of rows) replaceTxTransfers(db, r.t.hash, r.t.block_number, r.t.timestamp, r.transfers);
    })();
    txCount += rows.length;
    rowCount += rows.reduce((s, r) => s + r.transfers.length, 0);
    await sleep(RATE_MS);
  }
  setMeta(db, 'transfers_backfill_cursor', lo);
  const mins = (Date.now() - started) / 60000;
  console.log(`[backfill] blocks ${lo}-${top} · ${calls.length} calls · total ${txCount} txs, ${rowCount} transfers · ${mins.toFixed(1)} min`);
  top = lo - 1;
}

console.log(`[backfill] done down to block ${bottom}`);
db.close();

// asentum-indexer · One-shot @username backfill over a block range.
//
// Only needed when the names code reaches the indexer AFTER the indexer has
// already passed the flag day (block 1,200,000): the live indexer records
// registry events from the moment it runs the new code, and names cannot
// exist before the flag day. Reads each block's receipts from the node's
// GET /block/:n/receipts and writes the registry events exactly as the live
// indexer does (lib/names.mjs, names-db.js). Safe to run while the indexer
// runs and safe to run twice.
//
//   node src/backfill-names.js [--from 1200000] [--to <block>] [--all-blocks]
//
// --to defaults to the indexer's last indexed block. Blocks the index knows
// to have no transactions are skipped unless --all-blocks is given.
// Env: DB_PATH, RPC_URL, CONCURRENCY (default 2), RATE_MS (default 600).
//
// milkie · 2026

import { openDb, getMeta, setMeta } from './db.js';
import { applyNameEvents } from './names-db.js';
import { makeRpc } from './rpc.js';
import { readNameEventsNative, NAMES_ACTIVATION_BLOCK } from '../../lib/names.mjs';

function arg(name, def = null) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v == null || v.startsWith('--') ? true : v;
}

const RPC_URL = (process.env.RPC_URL || 'https://testnet.asentum.com').replace(/\/+$/, '');
const DB_PATH = process.env.DB_PATH || './data/index.db';
const CONCURRENCY = Math.max(1, parseInt(process.env.CONCURRENCY || '2', 10));
const RATE_MS = parseInt(process.env.RATE_MS || '600', 10);
const ALL_BLOCKS = !!arg('all-blocks', false);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const db = openDb(DB_PATH);
const rpc = makeRpc(RPC_URL);

const from = parseInt(arg('from', String(NAMES_ACTIVATION_BLOCK)), 10);
let to = arg('to') != null ? parseInt(arg('to'), 10) : parseInt(getMeta(db, 'last_indexed_block') || 'NaN', 10);
if (!Number.isFinite(to)) to = await rpc.getBlockNumber();
if (!Number.isFinite(from) || from < 0) { console.error('usage: node src/backfill-names.js [--from <block>] [--to <block>]'); process.exit(2); }
if (to < from) { console.log(`[names-backfill] nothing to do (${from} > ${to})`); process.exit(0); }

const blockRow = db.prepare('SELECT timestamp, tx_count FROM blocks WHERE number = ?');

async function withRetry(fn, what) {
  for (let attempt = 0; ; attempt++) {
    try { return await fn(); } catch (err) {
      if (attempt >= 8) throw err;
      const wait = Math.min(60_000, 1000 * 2 ** attempt);
      if (attempt > 0 || !/429/.test(err.message)) console.warn(`[names-backfill] ${what} failed (${err.message}); retrying in ${wait} ms`);
      await sleep(wait);
    }
  }
}

async function getJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (r.status === 429) throw new Error('rate limited (429)');
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

async function scanBlock(n) {
  const known = blockRow.get(n);
  if (known && known.tx_count === 0 && !ALL_BLOCKS) return { n, rows: [], skipped: true };
  const body = await withRetry(() => getJson(`${RPC_URL}/block/${n}/receipts`), `receipts of ${n}`);
  if (!body || !Array.isArray(body.receipts)) throw new Error(`block ${n}: unexpected receipts response`);
  const receipts = [...body.receipts].sort((a, b) => a.txIndex - b.txIndex);
  const rows = [];
  let firstLog = 0;
  for (const r of receipts) {
    for (const ev of readNameEventsNative(r, firstLog)) rows.push({ ...ev, txHash: String(r.txHash).toLowerCase() });
    firstLog += Array.isArray(r.events) ? r.events.length : 0;
  }
  let timestamp = known?.timestamp;
  if (rows.length && timestamp == null) {
    const b = await withRetry(() => rpc.getBlockByNumber(n, false), `header of ${n}`);
    timestamp = parseInt(b.timestamp, 16);
  }
  return { n, rows, timestamp };
}

console.log(`[names-backfill] rpc=${RPC_URL} blocks ${from}-${to} (concurrency ${CONCURRENCY})`);
let found = 0;
for (let n = from; n <= to; n += CONCURRENCY) {
  const batch = [];
  for (let k = n; k < Math.min(to + 1, n + CONCURRENCY); k++) batch.push(k);
  const results = await Promise.all(batch.map(scanBlock));
  db.transaction(() => {
    for (const r of results) if (r.rows.length) { applyNameEvents(db, r.n, r.timestamp, r.rows); found += r.rows.length; }
  })();
  for (const r of results) for (const x of r.rows) console.log(`[names-backfill] block ${r.n} · ${x.kind} @${x.name}${x.direct ? '' : ' (indirect, checked by the worker)'}`);
  const last = batch[batch.length - 1];
  setMeta(db, 'names_backfill_cursor', last);
  if ((last - from + 1) % 500 < CONCURRENCY || last === to) console.log(`[names-backfill] up to ${last} · ${found} registry events`);
  await sleep(RATE_MS);
}
console.log(`[names-backfill] done: blocks ${from}-${to}, ${found} registry events`);
db.close();

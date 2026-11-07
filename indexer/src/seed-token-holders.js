// asentum-indexer · One-time seeding of the ARC-20 holders queue
// (token-holders-db.js) from the stored token transfers (2026-11-07).
//
// Every (token, sender) and (token, recipient) of a token transfer, for
// tokens known to be ARC-20, goes on token_holders_dirty; the worker then
// reads each balance from the contract. Walks the transfers table by rowid
// in SEED_BATCH steps (default 20,000 rows), each one short read plus one
// short write transaction, with SEED_PAUSE_MS (default 50) between, so the
// live indexer on the same 25 GB file never waits behind it. Resumable and
// idempotent: progress is meta token_holders_seed_cursor, and a pair that is
// already queued is left alone. Safe to run while the indexer runs.
//
//   node src/seed-token-holders.js [--reset]
//
// milkie · 2026

import { openDb, getMeta, setMeta } from './db.js';
import { seedHoldersBatch } from './token-holders-db.js';

const DB_PATH = process.env.DB_PATH || './data/index.db';
const BATCH = Math.max(1000, parseInt(process.env.SEED_BATCH || '20000', 10));
const PAUSE_MS = parseInt(process.env.SEED_PAUSE_MS || '50', 10);
const CURSOR = 'token_holders_seed_cursor';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const db = openDb(DB_PATH);
if (process.argv.includes('--reset')) setMeta(db, CURSOR, 0);

let cursor = parseInt(getMeta(db, CURSOR) || '0', 10);
const started = Date.now();
let queued = 0;
let scanned = 0;
let steps = 0;
console.log(`[seed] holders queue from transfers rowid ${cursor}, ${BATCH} rows per step`);

for (;;) {
  // Re-read the end each step: rows the live indexer adds meanwhile are
  // queued by it already, but walking them too costs nothing.
  const top = db.prepare('SELECT MAX(rowid) AS n FROM transfers').get().n || 0;
  if (cursor >= top) break;
  const hi = Math.min(top, cursor + BATCH);
  const r = seedHoldersBatch(db, cursor, hi);
  setMeta(db, CURSOR, hi);
  cursor = hi;
  queued += r.queued;
  scanned += r.scanned;
  if (++steps % 25 === 0 || cursor >= top) {
    const secs = ((Date.now() - started) / 1000).toFixed(0);
    console.log(`[seed] rowid ${cursor}/${top} · ${scanned} token transfers · ${queued} pairs queued · ${secs} s`);
  }
  await sleep(PAUSE_MS);
}

const total = db.prepare('SELECT COUNT(*) AS n FROM token_holders_dirty').get().n;
setMeta(db, 'token_holders_seeded_at', Date.now());
console.log(`[seed] done at rowid ${cursor}: ${queued} pairs queued by this run, ${total} in the queue now`);
db.close();

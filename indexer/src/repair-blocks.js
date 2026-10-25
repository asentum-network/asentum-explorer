// asentum-indexer · One-shot repair: find indexed blocks the chain no longer
// has and index the real ones in their place.
//
// The indexer used to trust every block it stored. After a rewind (the
// 306,001 fork recovery on 2026-10-01 replaced about 160 blocks) the dead
// blocks stayed in the index and the real blocks at those heights, with
// their txs, were never indexed. The live loop now checks parent hashes;
// this script cleans up what happened before that.
//
//   node src/repair-blocks.js --from 305990 --to 306400 [--dry-run]
//   node src/repair-blocks.js --from 0 --to 521000 --dry-run   (full scan)
//
// Env: DB_PATH, RPC_URL (a node with the whole chain: HISTORY_RPC_URL is
// used first when set), VIEW_RPC_URL, RATE_MS (pause between RPC requests,
// default 1000), CHUNK (blocks per request, default 20).
// Safe to run while the indexer runs (SQLite WAL + busy timeout).
//
// milkie · 2026

import { openDb, rollbackBlock } from './db.js';
import { makeRpc } from './rpc.js';
import { makeView } from './transfers.js';
import { fetchReceipts, writeBlock } from './indexer.js';

function arg(name, def = null) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v == null || v.startsWith('--') ? true : v;
}

const RPC_URL = process.env.HISTORY_RPC_URL || process.env.RPC_URL || 'http://204.168.220.88:8545';
const DB_PATH = process.env.DB_PATH || './data/index.db';
const RATE_MS = parseInt(process.env.RATE_MS || '1000', 10);
const CHUNK = parseInt(process.env.CHUNK || '20', 10);
const from = parseInt(arg('from', '-1'), 10);
const to = parseInt(arg('to', '-1'), 10);
const dryRun = !!arg('dry-run', false);

if (!(from >= 0 && to >= from)) {
  console.error('usage: node src/repair-blocks.js --from N --to M [--dry-run]');
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const db = openDb(DB_PATH);
const rpc = makeRpc(RPC_URL);
const view = makeView(process.env.VIEW_RPC_URL || RPC_URL);

async function withRetry(fn, what) {
  for (let attempt = 0; ; attempt++) {
    try { return await fn(); } catch (err) {
      if (attempt >= 8) throw err;
      const wait = Math.min(60_000, RATE_MS * 2 ** (attempt + 1));
      console.warn(`[repair] ${what} failed (${err.message}); retrying in ${wait} ms`);
      await sleep(wait);
    }
  }
}

console.log(`[repair] rpc=${RPC_URL} db=${DB_PATH} range=${from}..${to}${dryRun ? ' (dry run)' : ''}`);
const stored = db.prepare('SELECT number, hash FROM blocks WHERE number BETWEEN ? AND ?');
let checked = 0;
let replaced = 0;
let missing = 0;

for (let lo = from; lo <= to; lo += CHUNK) {
  const hi = Math.min(to, lo + CHUNK - 1);
  const ours = new Map(stored.all(lo, hi).map((r) => [r.number, r.hash]));
  const nums = [];
  for (let n = lo; n <= hi; n++) nums.push(n);
  const heads = await withRetry(
    () => rpc.batch(nums.map((n) => ({ method: 'eth_getBlockByNumber', params: ['0x' + n.toString(16), false] }))),
    `headers ${lo}-${hi}`,
  );
  const bad = [];
  nums.forEach((n, i) => {
    const h = heads[i];
    if (!h) return; // the node does not have it; leave the row alone
    checked++;
    const mine = ours.get(n);
    if (!mine) { missing++; bad.push(n); return; }
    if (mine !== h.hash.toLowerCase()) bad.push(n);
  });
  for (const n of bad) {
    console.log(`[repair] block ${n}: ${ours.has(n) ? 'stored block is not on chain' : 'not indexed'}`);
    if (dryRun) { replaced++; continue; }
    const block = await withRetry(() => rpc.getBlockByNumber(n, true), `block ${n}`);
    if (!block) continue;
    const receipts = await fetchReceipts(rpc, block, n);
    const removed = rollbackBlock(db, n);
    await writeBlock(db, view, block, receipts);
    replaced++;
    console.log(`[repair] block ${n}: removed ${removed} dead txs, indexed ${(block.transactions || []).length}`);
    await sleep(RATE_MS);
  }
  if ((lo - from) % (CHUNK * 250) === 0) console.log(`[repair] at ${hi} · checked ${checked} · fixed ${replaced}`);
  await sleep(RATE_MS);
}

console.log(`[repair] done · checked ${checked} blocks · ${dryRun ? 'would fix' : 'fixed'} ${replaced} (${missing} were not indexed at all)`);
db.close();

// asentum-indexer · One-shot ARC-721 backfill over a block range.
//
// Reads each block's receipts from the node's GET /block/:n/receipts and
// records every ARC-721 Transfer (and TokenURISet / BaseURISet) exactly as
// the live indexer does (lib/nft.mjs, db.js applyNftEvents). Safe to run
// while the indexer runs and safe to run twice: rows are keyed by (tx, log
// index) and a token's owner only moves forward in (block, log index).
// Collection checks and metadata are left to the indexer's NFT worker, which
// picks the new rows up on its own.
//
//   node src/backfill-nfts.js --from 761600 [--to <block>] [--all-blocks]
//
// ARC-721 was published on 25 Oct 2026, so no collection is older than
// about block 755,000. --to defaults to the indexer's last indexed block.
// Blocks the index knows to have no transactions are skipped unless
// --all-blocks is given (with a fresh db every block is read).
//
// Env: DB_PATH, RPC_URL (default https://testnet.asentum.com), CONCURRENCY
// (blocks in flight, default 2), RATE_MS (pause between rounds, default 600,
// about 3 blocks a second: the node allows a burst of 240 block reads, then
// 4 a second per IP, and answers 429 above that; 429s are retried).
//
// milkie · 2026

import { openDb, getMeta, setMeta, applyNftEvents } from './db.js';
import { makeRpc } from './rpc.js';
import { readNftEventsNative, tokenSortKey } from '../../lib/nft.mjs';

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

const from = parseInt(arg('from', 'NaN'), 10);
if (!Number.isFinite(from) || from < 0) {
  console.error('usage: node src/backfill-nfts.js --from <block> [--to <block>] [--all-blocks]');
  process.exit(2);
}
let to = arg('to') != null ? parseInt(arg('to'), 10) : parseInt(getMeta(db, 'last_indexed_block') || 'NaN', 10);
if (!Number.isFinite(to)) to = await rpc.getBlockNumber();
if (to < from) { console.error(`[nft-backfill] nothing to do (${from} > ${to})`); process.exit(0); }

const blockRow = db.prepare('SELECT timestamp, tx_count FROM blocks WHERE number = ?');

async function withRetry(fn, what) {
  for (let attempt = 0; ; attempt++) {
    try { return await fn(); } catch (err) {
      if (attempt >= 8) throw err;
      const wait = Math.min(60_000, 1000 * 2 ** attempt);
      if (attempt > 0 || !/429/.test(err.message)) console.warn(`[nft-backfill] ${what} failed (${err.message}); retrying in ${wait} ms`);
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

// The ARC-721 rows of one block, with the block's timestamp.
async function scanBlock(n) {
  const known = blockRow.get(n);
  if (known && known.tx_count === 0 && !ALL_BLOCKS) return { n, rows: [], skipped: true };
  const body = await withRetry(() => getJson(`${RPC_URL}/block/${n}/receipts`), `receipts of ${n}`);
  if (!body || !Array.isArray(body.receipts)) throw new Error(`block ${n}: unexpected receipts response`);
  const receipts = [...body.receipts].sort((a, b) => a.txIndex - b.txIndex);
  const rows = [];
  let firstLog = 0;
  for (const r of receipts) {
    for (const ev of readNftEventsNative(r, firstLog)) {
      rows.push({ ...ev, txHash: String(r.txHash).toLowerCase(), idSort: ev.tokenId != null ? tokenSortKey(ev.tokenId) : null });
    }
    firstLog += Array.isArray(r.events) ? r.events.length : 0;
  }
  let timestamp = known?.timestamp;
  if (rows.length && timestamp == null) {
    const b = await withRetry(() => rpc.getBlockByNumber(n, false), `header of ${n}`);
    timestamp = parseInt(b.timestamp, 16);
  }
  return { n, rows, timestamp };
}

console.log(`[nft-backfill] rpc=${RPC_URL} blocks ${from}-${to} (concurrency ${CONCURRENCY})`);
const started = Date.now();
let found = 0;
let read = 0;
for (let n = from; n <= to; n += CONCURRENCY) {
  const batch = [];
  for (let k = n; k < Math.min(to + 1, n + CONCURRENCY); k++) batch.push(k);
  const results = await Promise.all(batch.map(scanBlock));
  db.transaction(() => {
    for (const r of results) {
      if (!r.skipped) read++;
      if (r.rows.length) { applyNftEvents(db, r.n, r.timestamp, r.rows); found += r.rows.length; }
    }
  })();
  for (const r of results) for (const x of r.rows) {
    if (x.type === 'transfer') console.log(`[nft-backfill] block ${r.n} · ${x.collection} #${x.tokenId} ${x.from} -> ${x.to}${x.direct ? '' : ' (indirect)'}`);
  }
  const last = batch[batch.length - 1];
  setMeta(db, 'nft_backfill_cursor', last);
  if ((last - from + 1) % 500 < CONCURRENCY || last === to) {
    console.log(`[nft-backfill] up to ${last} · ${read} blocks read · ${found} NFT events · ${((Date.now() - started) / 60000).toFixed(1)} min`);
  }
  await sleep(RATE_MS);
}
console.log(`[nft-backfill] done: blocks ${from}-${to}, ${found} NFT events`);
db.close();

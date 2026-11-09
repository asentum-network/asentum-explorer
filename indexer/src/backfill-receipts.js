// asentum-indexer · One-shot backfill of missing receipts (2026-11-09).
//
// Before receipts_pending existed, a block whose receipt batch failed was
// indexed with status NULL on its txs and never looked at again. This walks
// the index for txs with status NULL, a range of blocks at a time, re-reads
// their receipts and writes them with reprocessBlock (src/receipts-retry.js),
// the same code the live retry queue uses. Safe to run while the indexer
// runs, safe to stop at any point and run again (it resumes from the cursor
// in meta 'receipts_backfill_cursor'), and writing a receipt twice changes
// nothing.
//
//   node src/backfill-receipts.js [--from N] [--to N] [--dry-run] [--restart] [--rearm]
//
//   --from      first block (default: the first indexed block). A run picks
//               up after its saved cursor (meta, one per --from/--to range)
//   --to        last block (default: last_indexed_block at start; newer
//               blocks are covered by the live retry queue)
//   --dry-run   read-only: scan and report how many blocks/txs and how long,
//               no RPC calls, no writes
//   --restart   ignore the saved cursor
//   --rearm     put blocks the live retry queue gave up on back in it
//
// Env: DB_PATH, RPC_URL (eth_getBlockByNumber + eth_getTransactionReceipt,
// batches of at most 100; default https://testnet.asentum.com, which from the
// gateway goes to the internal pool), FALLBACK_RPC_URL (asked for a block the
// first node does not have: the internal pool node only keeps blocks from
// ~1,190,000; a baked node keeps more), VIEW_RPC_URL (token metadata for transfers,
// cached), MAX_RPS (HTTP requests per second, default 4), SCAN_BLOCKS
// (blocks per scan query, default 2000), SCAN_PAUSE_MS (default 250),
// TRANSFERS=0 to skip transfer rows.
//
// A block the node does not have (pruned node, 'unavailable') or that is no
// longer canonical ('mismatch', needs repair-blocks.js) is listed in the log
// and the summary, not retried. A block whose receipts still fail goes on
// the live retry queue. After errors the job pauses (5 s doubling to 5 min).
//
// milkie · 2026

import Database from 'better-sqlite3';
import { openDb, getMeta, setMeta, setReceiptsPending } from './db.js';
import { makeRpc } from './rpc.js';
import { makeView } from './transfers.js';
import { reprocessBlock } from './receipts-retry.js';

function arg(name, def = null) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v == null || v.startsWith('--') ? true : v;
}

const DB_PATH = process.env.DB_PATH || './data/index.db';
const RPC_URL = process.env.RPC_URL || 'https://testnet.asentum.com';
const VIEW_RPC_URL = process.env.VIEW_RPC_URL || RPC_URL;
const FALLBACK_RPC_URL = process.env.FALLBACK_RPC_URL || '';
const MAX_RPS = Math.max(0.1, parseFloat(process.env.MAX_RPS || '4'));
const SCAN_BLOCKS = Math.max(10, parseInt(process.env.SCAN_BLOCKS || '2000', 10));
const SCAN_PAUSE_MS = parseInt(process.env.SCAN_PAUSE_MS || '250', 10);
const DRY = !!arg('dry-run', false);
const CURSOR_KEY = 'receipts_backfill_cursor';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmtDur = (s) => (s < 120 ? `${Math.round(s)} s` : s < 7200 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);

// Requests one block costs: the block, then its missing receipts in
// batches of at most 100.
const costOf = (missing) => 1 + Math.ceil(missing / 100);

const db = DRY ? new Database(DB_PATH, { readonly: true, fileMustExist: true }) : openDb(DB_PATH);
if (DRY) db.pragma('busy_timeout = 10000');

const lastIndexed = parseInt(getMeta(db, 'last_indexed_block') || '-1', 10);
const firstBlock = db.prepare('SELECT number FROM blocks ORDER BY number ASC LIMIT 1').get()?.number ?? 0;
// A run over an explicit range keeps its own cursor, so the same command
// run again carries on where it stopped.
const startArg = arg('from') != null ? parseInt(arg('from'), 10) : null;
const to = arg('to') != null ? parseInt(arg('to'), 10) : lastIndexed;
const cursorKey = startArg != null || arg('to') != null ? `${CURSOR_KEY}:${startArg ?? 'first'}-${to}` : CURSOR_KEY;
const saved = arg('restart') ? null : getMeta(db, cursorKey);
const base = startArg ?? firstBlock;
const from = saved != null ? Math.max(base, parseInt(saved, 10) + 1) : base;
if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0) {
  console.error('usage: node src/backfill-receipts.js [--from N] [--to N] [--dry-run] [--restart] [--rearm]');
  process.exit(2);
}

if (!DRY && arg('rearm')) {
  const r = db.prepare('UPDATE receipts_pending SET attempts = 0, next_at = ? WHERE next_at IS NULL').run(Date.now());
  console.log(`[receipts-backfill] re-armed ${r.changes} given-up blocks on the live retry queue`);
}

// Blocks in [a, b] with txs that have status NULL. Range scan on
// idx_txs_block, one short read per chunk.
const scanStmt = db.prepare(`
  SELECT block_number AS n, COUNT(*) AS missing FROM txs
  WHERE block_number BETWEEN ? AND ? AND status IS NULL
  GROUP BY block_number ORDER BY block_number
`);

console.log(`[receipts-backfill] ${DRY ? 'DRY RUN ' : ''}blocks ${from}-${to} · rpc ${RPC_URL}${FALLBACK_RPC_URL ? ` (fallback ${FALLBACK_RPC_URL})` : ''} · max ${MAX_RPS} req/s · scan ${SCAN_BLOCKS} blocks/query${saved != null ? ` · resuming after cursor ${saved}` : ''}`);
if (to < from) { console.log('[receipts-backfill] nothing to do'); process.exit(0); }

const rpc = DRY ? null : makeRpc(RPC_URL);
const fallback = DRY || !FALLBACK_RPC_URL ? null : makeRpc(FALLBACK_RPC_URL);
const view = DRY || process.env.TRANSFERS === '0' ? null : makeView(VIEW_RPC_URL);

// Simple pacing: every request waits until 1/MAX_RPS after the previous.
let nextSlot = 0;
async function pace(requests) {
  const now = Date.now();
  const wait = Math.max(0, nextSlot - now);
  nextSlot = Math.max(now, nextSlot) + (requests * 1000) / MAX_RPS;
  if (wait) await sleep(wait);
}

const t0 = Date.now();
const totals = { blocks: 0, txs: 0, written: 0, ok: 0, partial: 0, queued: 0, unavailable: 0, mismatch: 0, none: 0, gone: 0, requests: 0 };
const unavailable = [];
const mismatch = [];
let lastLog = Date.now();
let errStreak = 0;

for (let a = from; a <= to; a += SCAN_BLOCKS) {
  const b = Math.min(to, a + SCAN_BLOCKS - 1);
  const rows = scanStmt.all(a, b);
  for (const { n, missing } of rows) {
    totals.blocks++;
    totals.txs += missing;
    totals.requests += costOf(missing);
    if (DRY) continue;

    for (;;) {
      await pace(costOf(missing));
      let res;
      try {
        res = await reprocessBlock(db, rpc, view, n);
        if (res.status === 'unavailable' && fallback) {
          await pace(costOf(missing));
          res = await reprocessBlock(db, fallback, view, n);
          if (res.status !== 'unavailable') totals.fallback = (totals.fallback || 0) + 1;
        }
      } catch (err) {
        res = { status: 'error', error: err.message };
      }
      if (res.status === 'no-receipts' && !res.error) {
        // The node answered, with null: it does not have these receipts
        // now. Leave the block to the live retry queue, no pause.
        db.transaction(() => setReceiptsPending(db, n, missing)).immediate();
        totals.queued++;
        console.warn(`[receipts-backfill] block ${n}: node returned no receipts for ${missing} txs; queued for the live retry`);
        break;
      }
      if (res.status === 'error' || res.status === 'no-receipts') {
        // The node is struggling: back off, then try this block again.
        errStreak++;
        const wait = Math.min(300_000, 5000 * 2 ** (errStreak - 1));
        console.warn(`[receipts-backfill] block ${n}: ${res.status}${res.error ? ` (${res.error})` : ''}; pausing ${fmtDur(wait / 1000)}`);
        if (errStreak >= 6) {
          // Six in a row: leave it to the live retry queue and move on.
          db.transaction(() => setReceiptsPending(db, n, missing)).immediate();
          totals.queued++;
          errStreak = 0;
          await sleep(wait);
          break;
        }
        await sleep(wait);
        continue;
      }
      errStreak = 0;
      totals[res.status] = (totals[res.status] || 0) + 1;
      totals.written += res.written || 0;
      if (res.status === 'unavailable') { unavailable.push(n); console.warn(`[receipts-backfill] block ${n}: not on this node (pruned?); ${missing} txs left`); }
      if (res.status === 'mismatch') { mismatch.push(n); console.warn(`[receipts-backfill] block ${n}: index holds a block the chain replaced; run src/repair-blocks.js --from ${n} --to ${n}`); }
      if (res.status === 'partial') totals.queued++; // still queued in receipts_pending
      break;
    }
  }
  if (!DRY) setMeta(db, cursorKey, b);

  if (Date.now() - lastLog > 30_000 || b === to) {
    lastLog = Date.now();
    const el = (Date.now() - t0) / 1000;
    const frac = (b - from + 1) / (to - from + 1);
    const eta = frac > 0 ? el / frac - el : 0;
    console.log(`[receipts-backfill] up to ${b} (${(frac * 100).toFixed(1)}%) · ${totals.blocks} blocks / ${totals.txs} txs with status NULL · ${totals.written} receipts written · elapsed ${fmtDur(el)}${b < to ? ` · eta ${fmtDur(eta)}` : ''}`);
  }
  if (SCAN_PAUSE_MS) await sleep(SCAN_PAUSE_MS);
}

const el = (Date.now() - t0) / 1000;
if (DRY) {
  console.log(`[receipts-backfill] DRY RUN done in ${fmtDur(el)}: ${totals.blocks} blocks, ${totals.txs} txs with status NULL in ${from}-${to}`);
  console.log(`[receipts-backfill] a real run makes ~${totals.requests} RPC requests (block + receipt batches of 100): ~${fmtDur(totals.requests / MAX_RPS)} at ${MAX_RPS} req/s, plus the scan (~${fmtDur(el)})`);
} else {
  console.log(`[receipts-backfill] done in ${fmtDur(el)}: ${totals.blocks} blocks / ${totals.txs} txs scanned · ${totals.written} receipts written · ok ${totals.ok}${totals.fallback ? ` (${totals.fallback} via fallback)` : ''} · still partial/queued ${totals.queued} · not on node ${totals.unavailable} · replaced on chain ${totals.mismatch}`);
  if (unavailable.length) console.log(`[receipts-backfill] not on this node (first 50): ${unavailable.slice(0, 50).join(' ')}${unavailable.length > 50 ? ' ...' : ''} (rerun with RPC_URL of an archive node and --from/--to)`);
  if (mismatch.length) console.log(`[receipts-backfill] replaced on chain, need repair-blocks.js (first 50): ${mismatch.slice(0, 50).join(' ')}`);
}
db.close();

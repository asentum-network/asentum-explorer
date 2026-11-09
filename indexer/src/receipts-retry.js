// asentum-indexer · Late receipts (2026-11-09).
//
// A block whose receipts did not all arrive (RPC 502/504/timeout during the
// overload days) is still indexed, with status NULL on the txs that lack a
// receipt, and queued in receipts_pending (db.js). This loop re-reads those
// receipts and writes them with writeLateReceipts (indexer.js), which goes
// through the live path's own writers, so txs, address rows, transfers, NFT
// and name events come out exactly as if the receipt had come the first
// time. src/backfill-receipts.js uses reprocessBlock for the blocks indexed
// before the queue existed.
//
// Gentle on purpose: one block at a time, RECEIPTS_RETRY_GAP_MS between
// blocks, at most RECEIPTS_RETRY_PER_TICK blocks per RECEIPTS_RETRY_MS. A
// block that keeps failing backs off (1 min, 2 min, 4 min, ... capped at
// 6 h) and is given up after RECEIPTS_RETRY_MAX attempts (next_at NULL; the
// row stays as a record, and backfill-receipts.js --include-given-up takes
// it again). RECEIPTS_RETRY=0 turns the loop off.
//
// milkie · 2026

import { blockHashAt, nullStatusTxs } from './db.js';
import { fetchReceipts, writeLateReceipts } from './indexer.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Re-read the missing receipts of one indexed block and write them.
 * Returns { status, written, remaining } where status is
 *   'ok'          every tx of the block now has a receipt
 *   'partial'     some receipts still missing (block stays queued)
 *   'none'        nothing to do (no tx with status NULL; queue row cleared)
 *   'gone'        the block is no longer in the index (unwound)
 *   'mismatch'    the chain has another block at this height: the live loop
 *                 or repair-blocks.js has to re-index it, not this
 *   'unavailable' the node has no such block (pruned node, or behind)
 *   'no-receipts' the node returned none of the missing receipts
 */
export async function reprocessBlock(db, rpc, view, n, { tries = 2, dryRun = false } = {}) {
  const stored = blockHashAt(db, n);
  if (!stored) {
    if (!dryRun) db.prepare('DELETE FROM receipts_pending WHERE block_number = ?').run(n);
    return { status: 'gone', written: 0, remaining: 0 };
  }
  const missing = nullStatusTxs(db, n);
  if (missing.length === 0) {
    if (!dryRun) db.prepare('DELETE FROM receipts_pending WHERE block_number = ?').run(n);
    return { status: 'none', written: 0, remaining: 0 };
  }
  const block = await rpc.getBlockByNumber(n, true);
  if (!block) return { status: 'unavailable', written: 0, remaining: missing.length };
  if (String(block.hash).toLowerCase() !== stored) return { status: 'mismatch', written: 0, remaining: missing.length };

  const receipts = await fetchReceipts(rpc, block, n, { hashes: missing, tries });
  const got = Object.keys(receipts).length;
  if (got === 0) return { status: 'no-receipts', error: receipts.lastError, written: 0, remaining: missing.length };
  if (dryRun) return { status: got === missing.length ? 'ok' : 'partial', written: 0, remaining: missing.length - got, wouldWrite: got };

  const res = await writeLateReceipts(db, view, block, receipts, stored);
  if (!res) return { status: 'mismatch', written: 0, remaining: missing.length };
  return { status: res.remaining === 0 ? 'ok' : 'partial', written: res.written, remaining: res.remaining };
}

const RETRY_MS = parseInt(process.env.RECEIPTS_RETRY_MS || '30000', 10);
const PER_TICK = parseInt(process.env.RECEIPTS_RETRY_PER_TICK || '5', 10);
const GAP_MS = parseInt(process.env.RECEIPTS_RETRY_GAP_MS || '1000', 10);
const MAX_ATTEMPTS = parseInt(process.env.RECEIPTS_RETRY_MAX || '20', 10);
const MAX_BACKOFF_MS = 6 * 3600_000;

export function backoffMs(attempts) {
  return Math.min(MAX_BACKOFF_MS, 60_000 * 2 ** Math.max(0, attempts - 1));
}

// Record a failed try: back off, or give up after MAX_ATTEMPTS.
export function bumpPending(db, n, attempts, error, { maxAttempts = MAX_ATTEMPTS, now = Date.now() } = {}) {
  const nextAt = attempts >= maxAttempts ? null : now + backoffMs(attempts);
  db.prepare('UPDATE receipts_pending SET attempts = ?, next_at = ?, last_error = ? WHERE block_number = ?')
    .run(attempts, nextAt, String(error || '').slice(0, 200), n);
  return nextAt;
}

// One pass over the due rows. Exported for tests.
export async function retryDue(db, rpc, view, { perTick = PER_TICK, gapMs = GAP_MS, maxAttempts = MAX_ATTEMPTS, log = console } = {}) {
  const due = db.prepare('SELECT block_number, attempts FROM receipts_pending WHERE next_at IS NOT NULL AND next_at <= ? ORDER BY next_at LIMIT ?')
    .all(Date.now(), perTick);
  let fixed = 0;
  for (let i = 0; i < due.length; i++) {
    const { block_number: n, attempts } = due[i];
    let res;
    try {
      res = await reprocessBlock(db, rpc, view, n);
    } catch (err) {
      res = { status: 'error', error: err.message };
    }
    if (res.status === 'ok' || res.status === 'none' || res.status === 'gone') {
      if (res.written) log.log(`[receipts] block ${n}: ${res.written} late receipts written`);
      fixed++;
    } else {
      // 'partial' keeps its row (writeLateReceipts updated missing); every
      // other outcome is a failed try.
      const next = bumpPending(db, n, attempts + 1, res.error || res.status, { maxAttempts });
      log.warn(`[receipts] block ${n}: ${res.status}${res.error ? ` (${res.error})` : ''}, ${res.remaining ?? '?'} still missing; ${next === null ? 'giving up' : `next try in ${Math.round((next - Date.now()) / 1000)} s`}`);
    }
    if (i < due.length - 1) await sleep(gapMs);
  }
  return { tried: due.length, fixed };
}

export function startReceiptsRetry({ db, rpc, view }) {
  if (process.env.RECEIPTS_RETRY === '0') return;
  (async () => {
    // First pass a little after boot, so it never competes with startup.
    await sleep(Math.min(RETRY_MS, 15_000));
    for (;;) {
      try {
        await retryDue(db, rpc, view);
      } catch (err) {
        console.error('[receipts] retry pass failed:', err.message);
      }
      await sleep(RETRY_MS);
    }
  })();
}

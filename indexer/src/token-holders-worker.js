// asentum-indexer · Drains the ARC-20 holders queue (token-holders-db.js) by
// asking each token contract for balanceOf(holder), off the indexing path.
//
// 2026-11-07: the public RPC followers are overloaded, and seeding queues
// ~300k pairs at once, so this worker is deliberately slow: one call at a
// time, never more than TOKEN_HOLDERS_RPS per second (default 4, no bursts
// after an idle spell), and after a network error or timeout it waits 2 s,
// 4 s, 8 s ... up to 60 s before the next call. At 4/s the first seed takes
// about a day for every token; the holders tab says "still counting" until
// a token's queue is empty.
//
// A pair is only asked about once its newest transfer is
// TOKEN_HOLDERS_LAG_BLOCKS behind the indexed head, so a node a block or two
// behind the indexer does not answer with the balance from before the
// transfer. checked_block is the indexed head at the time of the call (the
// node's /view does not say which block it read).
//
// Only tokens in token_holders_eligible are asked about (at least
// TOKEN_HOLDERS_MIN recipients, see token-holders-db.js). Every
// TOKEN_HOLDERS_ELIGIBLE_REFRESH_MS (default an hour) the worker promotes
// tokens that reached the minimum since and queues their pairs.
//
// milkie · 2026

import { getMeta } from './db.js';
import { dueHolders, settleHolder, dropDirtyToken, refreshEligible, minHolders } from './token-holders-db.js';

const RPS = Math.max(0.1, Number(process.env.TOKEN_HOLDERS_RPS || '4') || 4);
const LAG_BLOCKS = parseInt(process.env.TOKEN_HOLDERS_LAG_BLOCKS || '5', 10);
const IDLE_MS = parseInt(process.env.TOKEN_HOLDERS_IDLE_MS || '10000', 10);
const BATCH = 50;
const MAX_BACKOFF_MS = 60_000;
const REFRESH_MS = parseInt(process.env.TOKEN_HOLDERS_ELIGIBLE_REFRESH_MS || '3600000', 10);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The wait before the next call: the rate gap, or the error backoff.
export function nextDelayMs(rps, failures) {
  const gap = Math.ceil(1000 / rps);
  if (failures <= 0) return gap;
  return Math.max(gap, Math.min(MAX_BACKOFF_MS, 1000 * 2 ** failures));
}

export function startTokenHoldersWorker({ db, view }) {
  let stopped = false;
  let failures = 0;
  let lastCallAt = 0;
  let done = 0;
  let cursor = 0; // rowid of the last pair looked at; back to 0 at the end of the queue

  async function ask(d) {
    const wait = lastCallAt + nextDelayMs(RPS, failures) - Date.now();
    if (wait > 0) await sleep(wait);
    lastCallAt = Date.now();
    const head = parseInt(getMeta(db, 'last_indexed_block') || '0', 10);
    let raw;
    try {
      raw = await view(d.token, 'balanceOf', [d.holder]);
    } catch (err) {
      if (err.network || err.name === 'TimeoutError') {
        failures++;
        if (failures === 1 || failures % 10 === 0) console.warn(`[holders] balanceOf unreachable (${err.message}); backing off ${nextDelayMs(RPS, failures)} ms`);
        return false;
      }
      // The contract answered with an error: no balance to show.
      raw = null;
    }
    failures = 0;
    const ok = raw != null && /^\d{1,78}$/.test(String(raw));
    settleHolder(db, d, ok ? String(raw) : null, head);
    done++;
    if (done % 1000 === 0) console.log(`[holders] ${done} balances read since start`);
    return true;
  }

  let refreshedAt = 0;
  function refresh() {
    refreshedAt = Date.now();
    const r = refreshEligible(db, minHolders());
    if (r.promoted || r.demoted) console.log(`[holders] eligible tokens: +${r.promoted} -${r.demoted}, ${r.queued} pairs queued`);
  }

  (async () => {
    console.log(`[holders] worker started (${RPS} balanceOf/s, ${LAG_BLOCKS} blocks behind the index, tokens with ${minHolders()}+ recipients)`);
    while (!stopped) {
      try {
        if (Date.now() - refreshedAt >= REFRESH_MS) refresh();
        const head = parseInt(getMeta(db, 'last_indexed_block') || '0', 10);
        const due = dueHolders(db, cursor, head - LAG_BLOCKS, BATCH);
        if (due.length === 0) {
          cursor = 0;
          await sleep(IDLE_MS);
          continue;
        }
        for (const d of due) {
          if (stopped) break;
          if (d.is_token === 0 || !d.eligible) {
            const n = dropDirtyToken(db, d.token);
            if (n > 0) console.log(`[holders] ${d.token} is ${d.is_token === 0 ? 'not an ARC-20 token' : 'not eligible'}; dropped ${n} queued holders`);
            cursor = d.rid;
            continue;
          }
          // Metadata not fetched yet: leave it for the next pass.
          if (d.is_token == null) { cursor = d.rid; continue; }
          if (!(await ask(d))) break; // retry this pair after the backoff
          cursor = d.rid;
        }
      } catch (err) {
        console.error('[holders] tick failed:', err.message);
        await sleep(5_000);
      }
    }
  })();
  return { stop() { stopped = true; } };
}

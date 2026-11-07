// asentum-indexer · ARC-20 holders per token (2026-11-07).
//
// Balances are read from the token contract (balanceOf), never summed from
// transfers: the transfers table only starts at block 306,001, so a sum is
// wrong for every early holder. The index only says WHO to ask:
//
//   token_holders        one row per (token, holder) with a balance above
//                        zero. A balance that reads 0 deletes the row, so the
//                        holders list and its count need no "balance > 0"
//                        filter. bal_sort is the balance zero-padded to 78
//                        digits (uint256 max is 78), so string order is
//                        numeric order and the (token, bal_sort DESC) index
//                        serves the list.
//   token_holders_dirty  (token, holder) pairs whose balance may have
//                        changed. Filled by the live indexer (same
//                        transaction as the transfer) and once by
//                        seed-token-holders.js from the stored transfers,
//                        drained by token-holders-worker.js. block is the
//                        newest transfer that touched the pair (the worker
//                        waits a few blocks so a lagging node is not asked
//                        too early); bumps counts re-dirties, so the worker
//                        only clears a pair nobody touched while it was
//                        asking the node.
//
// Only tokens with at least TOKEN_HOLDERS_MIN (default 10) distinct
// recipients are counted (2026-11-07): AsePad made thousands of tokens that
// nobody but their creator ever held, and asking balanceOf for those would
// cost hours of a busy node for pages nobody opens.
//
//   token_holders_seen      every (token, party) the transfers name, recv = 1
//                           once the party received the token. WITHOUT ROWID
//                           so it is clustered by token. Written by the live
//                           path and the seed; the list the queue is filled
//                           from when a token becomes eligible.
//   token_holders_recipients  distinct recipients per token, kept up to date
//                           as seen rows are added (a GROUP BY over the 4.4M
//                           transfers took 11 s for one 25k-transfer token on
//                           the live file, so it is never run whole).
//   token_holders_eligible  tokens at or above the minimum. Only these get
//                           queue rows and answer on /token/:addr/holders.
//                           refreshEligible() promotes (and queues the seen
//                           pairs of) new ones; the worker calls it hourly.
//
// New tables only, so the migration is instant on the 25 GB index.
//
// milkie · 2026

import { hexToAse1, ase1ToHex } from './addr-util.mjs';

export const HOLDER_ZERO = '0x0000000000000000000000000000000000000000';
const BAL_DIGITS = 78;
const ADDR_RE = /^0x[0-9a-f]{40}$/;
const hexOf = (a) => {
  if (!a) return null;
  const s = String(a).toLowerCase();
  return s.startsWith('ase1') ? ase1ToHex(s) : s;
};

export function migrateTokenHolders(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS token_holders (
      token TEXT NOT NULL,
      holder TEXT NOT NULL,
      balance TEXT NOT NULL,
      bal_sort TEXT NOT NULL,
      checked_block INTEGER,
      PRIMARY KEY (token, holder)
    );
    CREATE INDEX IF NOT EXISTS idx_token_holders_bal ON token_holders(token, bal_sort DESC);

    CREATE TABLE IF NOT EXISTS token_holders_dirty (
      token TEXT NOT NULL,
      holder TEXT NOT NULL,
      block INTEGER NOT NULL DEFAULT 0,
      bumps INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (token, holder)
    );

    CREATE TABLE IF NOT EXISTS token_holders_seen (
      token TEXT NOT NULL,
      holder TEXT NOT NULL,
      recv INTEGER NOT NULL DEFAULT 0,
      block INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (token, holder)
    ) WITHOUT ROWID;

    CREATE TABLE IF NOT EXISTS token_holders_recipients (
      token TEXT PRIMARY KEY,
      recipients INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS token_holders_eligible (
      token TEXT PRIMARY KEY,
      recipients INTEGER NOT NULL,
      computed_at INTEGER NOT NULL
    );
  `);
}

export function minHolders() {
  const n = parseInt(process.env.TOKEN_HOLDERS_MIN || '10', 10);
  return Number.isFinite(n) && n >= 1 ? n : 10;
}

// A balance as a sortable string, or null when it is not a uint256 decimal.
export function balSort(balance) {
  const s = String(balance ?? '');
  if (!/^\d{1,78}$/.test(s)) return null;
  return s.replace(/^0+(?=\d)/, '').padStart(BAL_DIGITS, '0');
}

// balance / sum as a percentage string with `places` decimals, cut not
// rounded ("12.3456"). BigInt all the way: 18-decimal supplies overflow a
// double long before they are interesting.
export function pctOf(balance, sum, places = 4) {
  const b = BigInt(balance);
  const s = BigInt(sum);
  if (s <= 0n || b <= 0n) return places > 0 ? `0.${'0'.repeat(places)}` : '0';
  const scale = 10n ** BigInt(places);
  const v = (b * 100n * scale) / s;
  if (places === 0) return v.toString();
  const whole = v / scale;
  const frac = (v % scale).toString().padStart(places, '0');
  return `${whole}.${frac}`;
}

// ---- the dirty queue ----------------------------------------------------------

const stmtCache = new WeakMap();
function stmts(db) {
  let s = stmtCache.get(db);
  if (s) return s;
  s = {
    markDirty: db.prepare(`
      INSERT INTO token_holders_dirty (token, holder, block, bumps) VALUES (?, ?, ?, 0)
      ON CONFLICT(token, holder) DO UPDATE SET
        block = MAX(token_holders_dirty.block, excluded.block),
        bumps = token_holders_dirty.bumps + 1
    `),
    seedDirty: db.prepare('INSERT OR IGNORE INTO token_holders_dirty (token, holder, block) VALUES (?, ?, ?)'),
    clearDirty: db.prepare('DELETE FROM token_holders_dirty WHERE token = ? AND holder = ? AND bumps = ?'),
    dropDirtyToken: db.prepare('DELETE FROM token_holders_dirty WHERE token = ?'),
    putHolder: db.prepare(`
      INSERT INTO token_holders (token, holder, balance, bal_sort, checked_block) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(token, holder) DO UPDATE SET
        balance = excluded.balance, bal_sort = excluded.bal_sort, checked_block = excluded.checked_block
    `),
    delHolder: db.prepare('DELETE FROM token_holders WHERE token = ? AND holder = ?'),
    seenNew: db.prepare('INSERT OR IGNORE INTO token_holders_seen (token, holder, recv, block) VALUES (?, ?, ?, ?)'),
    seenRecv: db.prepare('UPDATE token_holders_seen SET recv = 1, block = MAX(block, ?) WHERE token = ? AND holder = ? AND recv = 0'),
    seenBlock: db.prepare('UPDATE token_holders_seen SET block = ? WHERE token = ? AND holder = ? AND block < ?'),
    countRecipient: db.prepare(`
      INSERT INTO token_holders_recipients (token, recipients) VALUES (?, 1)
      ON CONFLICT(token) DO UPDATE SET recipients = recipients + 1
    `),
    isEligible: db.prepare('SELECT 1 FROM token_holders_eligible WHERE token = ?').pluck(),
  };
  stmtCache.set(db, s);
  return s;
}

// Record one (token, party) in token_holders_seen and count a new
// recipient. A handful of primary-key operations, so it is cheap enough for
// the live path. Returns true when the token is eligible.
function notePair(s, token, holder, recv, block) {
  if (s.seenNew.run(token, holder, recv, block).changes > 0) {
    if (recv) s.countRecipient.run(token);
  } else if (recv && s.seenRecv.run(block, token, holder).changes > 0) {
    s.countRecipient.run(token);
  } else {
    s.seenBlock.run(block, token, holder, block);
  }
}

// Record both parties of the token transfers in `rows` ({kind, token, from,
// to} as the indexer writes them, or transfers rows), and queue them for a
// balance read when the token is eligible. Runs inside the caller's
// transaction.
export function markTransfersDirty(db, blockNum, rows) {
  if (!rows || rows.length === 0) return;
  const s = stmts(db);
  for (const r of rows) {
    if (r.kind !== 'token' || !r.token) continue;
    const token = hexOf(r.token);
    if (!token || !ADDR_RE.test(token)) continue;
    const eligible = !!s.isEligible.get(token);
    const parties = [[r.from ?? r.from_addr, 0], [r.to ?? r.to_addr, 1]];
    for (const [raw, recv] of parties) {
      const h = hexOf(raw);
      if (!h || h === HOLDER_ZERO || !ADDR_RE.test(h)) continue;
      notePair(s, token, h, recv, blockNum);
      if (eligible) s.markDirty.run(token, h, blockNum);
    }
  }
}

// One seeding step: record every (token, party) of the stored token
// transfers with rowid in (lo, hi], for tokens known to be ARC-20, in
// token_holders_seen (and the recipient counts). The read runs outside any
// write transaction and the write is one short transaction, so the live
// indexer never waits long. Nothing is queued here: refreshEligible() queues
// the pairs of the tokens that qualify. Safe to repeat (a pair already seen
// is not counted twice).
export function seedHoldersBatch(db, lo, hi) {
  const rows = db.prepare(`
    SELECT t.token, t.from_addr, t.to_addr, t.block_number FROM transfers t
    JOIN tokens tk ON tk.address = t.token AND tk.is_token = 1
    WHERE t.rowid > ? AND t.rowid <= ? AND t.kind = 'token' AND t.token IS NOT NULL
  `).all(lo, hi);
  const pairs = new Map(); // "token holder" -> { block, recv }
  for (const r of rows) {
    for (const [h, recv] of [[r.from_addr, 0], [r.to_addr, 1]]) {
      if (!h || h === HOLDER_ZERO || !ADDR_RE.test(h)) continue;
      const k = `${r.token} ${h}`;
      const p = pairs.get(k);
      if (!p) pairs.set(k, { block: r.block_number, recv });
      else { p.block = Math.max(p.block, r.block_number); p.recv = p.recv || recv; }
    }
  }
  const s = stmts(db);
  db.transaction(() => {
    for (const [k, p] of pairs) {
      const [token, holder] = k.split(' ');
      notePair(s, token, holder, p.recv, p.block);
    }
  })();
  return { scanned: rows.length, pairs: pairs.size };
}

// Bring token_holders_eligible in line with the recipient counts: promote
// ARC-20 tokens that reached `min` (queueing every seen pair of each, one
// short transaction per token), and demote tokens below it (after
// TOKEN_HOLDERS_MIN was raised), dropping their queue. Smallest first: the
// worker drains in queue order, so the ~1,900 tokens with under 5,000
// recipients are complete within hours and the few giant airdrops come last. Reads only the small
// per-token tables, so it is cheap to run hourly.
export function refreshEligible(db, min = minHolders()) {
  const now = Date.now();
  const fresh = db.prepare(`
    SELECT r.token, r.recipients FROM token_holders_recipients r
    JOIN tokens tk ON tk.address = r.token AND tk.is_token = 1
    LEFT JOIN token_holders_eligible e ON e.token = r.token
    WHERE r.recipients >= ? AND e.token IS NULL
    ORDER BY r.recipients
  `).all(min);
  const s = stmts(db);
  const addElig = db.prepare('INSERT OR REPLACE INTO token_holders_eligible (token, recipients, computed_at) VALUES (?, ?, ?)');
  const pairsOf = db.prepare('SELECT holder, block FROM token_holders_seen WHERE token = ?');
  let queued = 0;
  for (const t of fresh) {
    db.transaction(() => {
      addElig.run(t.token, t.recipients, now);
      for (const p of pairsOf.all(t.token)) queued += s.seedDirty.run(t.token, p.holder, p.block).changes;
    })();
  }
  const gone = db.prepare(`
    SELECT e.token FROM token_holders_eligible e
    LEFT JOIN token_holders_recipients r ON r.token = e.token
    LEFT JOIN tokens tk ON tk.address = e.token
    WHERE COALESCE(r.recipients, 0) < ? OR COALESCE(tk.is_token, 1) = 0
  `).pluck().all(min);
  for (const token of gone) {
    db.transaction(() => {
      db.prepare('DELETE FROM token_holders_eligible WHERE token = ?').run(token);
      s.dropDirtyToken.run(token);
    })();
  }
  db.prepare(`
    UPDATE token_holders_eligible SET recipients = COALESCE((SELECT recipients FROM token_holders_recipients r WHERE r.token = token_holders_eligible.token), recipients), computed_at = ?
  `).run(now);
  return { promoted: fresh.length, demoted: gone.length, queued };
}

export function isEligibleToken(db, token) {
  return !!stmts(db).isEligible.get(token);
}

// Pairs the worker may ask about now: rowid order (oldest first), only those
// whose newest transfer is at or below maxBlock. is_token is null while the
// token's metadata is still being fetched.
export function dueHolders(db, afterRowid, maxBlock, limit) {
  return db.prepare(`
    SELECT d.rowid AS rid, d.token, d.holder, d.block, d.bumps, tk.is_token, (e.token IS NOT NULL) AS eligible
    FROM token_holders_dirty d LEFT JOIN tokens tk ON tk.address = d.token
    LEFT JOIN token_holders_eligible e ON e.token = d.token
    WHERE d.rowid > ? AND d.block <= ?
    ORDER BY d.rowid LIMIT ?
  `).all(afterRowid, maxBlock, limit);
}

// Store what balanceOf said (balance null: the contract would not answer,
// treated as no balance) and clear the pair unless it was touched again.
export function settleHolder(db, d, balance, checkedBlock) {
  const s = stmts(db);
  const sort = balance == null ? null : balSort(balance);
  db.transaction(() => {
    if (sort && /[1-9]/.test(sort)) s.putHolder.run(d.token, d.holder, sort.replace(/^0+(?=\d)/, ''), sort, checkedBlock);
    else s.delHolder.run(d.token, d.holder);
    s.clearDirty.run(d.token, d.holder, d.bumps);
  })();
}

// A queued token that turned out not to be ARC-20 (or is not eligible).
export function dropDirtyToken(db, token) {
  return stmts(db).dropDirtyToken.run(token).changes;
}

// ---- reads for the API ---------------------------------------------------------

// Holder count and the sum of known balances, kept for a short while: the
// sum walks every holder row (50k for AURA) and the first page of a popular
// token is asked for often.
const TOTALS_TTL_MS = 30_000;
const totalsCache = new Map(); // token -> { at, total, sum }
export function holderTotals(db, token) {
  const hit = totalsCache.get(token);
  if (hit && Date.now() - hit.at < TOTALS_TTL_MS) return hit;
  let sum = 0n;
  let total = 0;
  for (const r of db.prepare('SELECT balance FROM token_holders WHERE token = ?').iterate(token)) {
    sum += BigInt(r.balance);
    total++;
  }
  const v = { at: Date.now(), total, sum };
  totalsCache.set(token, v);
  if (totalsCache.size > 500) totalsCache.delete(totalsCache.keys().next().value);
  return v;
}

export function tokenHolders(db, token, { page = 1, size = 25 } = {}) {
  const { total, sum } = holderTotals(db, token);
  const rows = db.prepare(`
    SELECT holder, balance FROM token_holders WHERE token = ?
    ORDER BY bal_sort DESC LIMIT ? OFFSET ?
  `).all(token, size, (Math.max(1, page) - 1) * size);
  const pending = db.prepare('SELECT COUNT(*) AS n FROM token_holders_dirty WHERE token = ?').get(token).n;
  return {
    rows: rows.map((r) => ({ holder: hexToAse1(r.holder), balance: r.balance, pct: pctOf(r.balance, sum) })),
    total,
    page,
    size,
    pending,
  };
}

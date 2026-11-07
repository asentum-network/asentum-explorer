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
  `);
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
  };
  stmtCache.set(db, s);
  return s;
}

// Queue both parties of the token transfers in `rows` ({kind, token, from,
// to} as the indexer writes them, or transfers rows). Runs inside the
// caller's transaction.
export function markTransfersDirty(db, blockNum, rows) {
  if (!rows || rows.length === 0) return;
  const s = stmts(db);
  for (const r of rows) {
    if (r.kind !== 'token' || !r.token) continue;
    const token = hexOf(r.token);
    if (!token || !ADDR_RE.test(token)) continue;
    for (const raw of [r.from ?? r.from_addr, r.to ?? r.to_addr]) {
      const h = hexOf(raw);
      if (!h || h === HOLDER_ZERO || !ADDR_RE.test(h)) continue;
      s.markDirty.run(token, h, blockNum);
    }
  }
}

// One seeding step: queue every (token, party) of the stored token
// transfers with rowid in (lo, hi], for tokens known to be ARC-20. The read
// runs outside any write transaction and the write is one short
// transaction, so the live indexer never waits long. INSERT OR IGNORE: a
// pair the live path queued already keeps its block and bumps.
export function seedHoldersBatch(db, lo, hi) {
  const rows = db.prepare(`
    SELECT t.token, t.from_addr, t.to_addr, t.block_number FROM transfers t
    JOIN tokens tk ON tk.address = t.token AND tk.is_token = 1
    WHERE t.rowid > ? AND t.rowid <= ? AND t.kind = 'token' AND t.token IS NOT NULL
  `).all(lo, hi);
  const pairs = new Map(); // "token holder" -> block
  for (const r of rows) {
    for (const h of [r.from_addr, r.to_addr]) {
      if (!h || h === HOLDER_ZERO || !ADDR_RE.test(h)) continue;
      const k = `${r.token} ${h}`;
      const b = pairs.get(k);
      if (b == null || r.block_number > b) pairs.set(k, r.block_number);
    }
  }
  const s = stmts(db);
  let queued = 0;
  db.transaction(() => {
    for (const [k, b] of pairs) {
      const [token, holder] = k.split(' ');
      queued += s.seedDirty.run(token, holder, b).changes;
    }
  })();
  return { scanned: rows.length, pairs: pairs.size, queued };
}

// Pairs the worker may ask about now: rowid order (oldest first), only those
// whose newest transfer is at or below maxBlock. is_token is null while the
// token's metadata is still being fetched.
export function dueHolders(db, afterRowid, maxBlock, limit) {
  return db.prepare(`
    SELECT d.rowid AS rid, d.token, d.holder, d.block, d.bumps, tk.is_token
    FROM token_holders_dirty d LEFT JOIN tokens tk ON tk.address = d.token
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

// A queued token that turned out not to be ARC-20.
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

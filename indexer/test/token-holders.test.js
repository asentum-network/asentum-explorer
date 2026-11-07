// node --test test/   (no network, temp sqlite files only)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, insertBlockTxs, recordBlock, putToken, setMeta, rollbackBlock } from '../src/db.js';
import {
  balSort, pctOf, markTransfersDirty, seedHoldersBatch, dueHolders, settleHolder, tokenHolders, holderTotals, HOLDER_ZERO,
} from '../src/token-holders-db.js';
import { hexToAse1 } from '../src/addr-util.mjs';

process.env.TOKEN_HOLDERS_RPS = '50';
process.env.TOKEN_HOLDERS_IDLE_MS = '20';
process.env.TOKEN_HOLDERS_LAG_BLOCKS = '0';
const { nextDelayMs, startTokenHoldersWorker } = await import('../src/token-holders-worker.js');

const TOK = '0x' + 'aa'.repeat(20);
const NOT_TOK = '0x' + 'bb'.repeat(20);
const UNKNOWN = '0x' + 'cc'.repeat(20);
const A = '0x' + 'a1'.repeat(20);
const B = '0x' + 'b2'.repeat(20);
const C = '0x' + 'c3'.repeat(20);

function freshDb() {
  const dir = mkdtempSync(join(tmpdir(), 'holders-test-'));
  const db = openDb(join(dir, 'index.db'));
  return { db, done: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

const dirty = (db) => db.prepare('SELECT token, holder, block, bumps FROM token_holders_dirty ORDER BY rowid').all();

let txn = 0;
function writeBlock(db, n, transfers) {
  const hash = '0x' + (++txn).toString(16).padStart(64, '0');
  const b = {
    number: '0x' + n.toString(16), hash: '0x' + n.toString(16).padStart(64, 'f'), parentHash: '0x' + (n - 1).toString(16).padStart(64, 'f'),
    timestamp: '0x' + (1_700_000_000_000 + n * 5000).toString(16), miner: A,
    transactions: [{ hash, from: A, to: TOK, value: '0x0', input: '0x7b7d' }],
  };
  recordBlock(db, b);
  insertBlockTxs(db, b, { [hash]: { status: '0x1' } }, transfers.map((t, i) => ({ txHash: hash, logIndex: i, value: '1', ...t })));
}

test('bal_sort: 78-digit padding, string order is numeric order', () => {
  assert.equal(balSort('0'), '0'.repeat(78));
  assert.equal(balSort('007'), '7'.padStart(78, '0'));
  assert.equal(balSort('1'.repeat(78)).length, 78);
  assert.equal(balSort('1'.repeat(79)), null);
  assert.equal(balSort('-1'), null);
  assert.equal(balSort('1.5'), null);
  assert.equal(balSort(null), null);
  const vals = ['0', '9', '10', '99', '100', '1000000000000000000', '999999999999999999', (2n ** 256n - 1n).toString()];
  const byString = [...vals].sort((x, y) => (balSort(x) < balSort(y) ? -1 : 1));
  const byNumber = [...vals].sort((x, y) => (BigInt(x) < BigInt(y) ? -1 : 1));
  assert.deepEqual(byString, byNumber);
});

test('pct: BigInt share of the known sum, cut to 4 places', () => {
  assert.equal(pctOf('1', '3'), '33.3333');
  assert.equal(pctOf('2', '3'), '66.6666');
  assert.equal(pctOf('5', '5'), '100.0000');
  assert.equal(pctOf('0', '5'), '0.0000');
  assert.equal(pctOf('5', '0'), '0.0000');
  assert.equal(pctOf('1', '3', 0), '33');
  const big = 10n ** 30n;
  assert.equal(pctOf((big / 4n).toString(), big.toString()), '25.0000');
  assert.equal(pctOf('1', (10n ** 30n).toString()), '0.0000');
});

test('live path queues both parties in the block transaction, never the zero address', () => {
  const { db, done } = freshDb();
  try {
    writeBlock(db, 10, [
      { kind: 'token', token: TOK, from: HOLDER_ZERO, to: A }, // mint
      { kind: 'token', token: TOK, from: A, to: B },
      { kind: 'native', token: null, from: A, to: C },
      { kind: 'token', token: null, from: A, to: C }, // token not worked out
    ]);
    assert.deepEqual(dirty(db).map((d) => [d.holder, d.block, d.bumps]), [[A, 10, 1], [B, 10, 0]]);
    writeBlock(db, 12, [{ kind: 'token', token: TOK, from: B, to: A }]);
    const d = dirty(db);
    assert.deepEqual(d.map((x) => [x.holder, x.block, x.bumps]), [[A, 12, 2], [B, 12, 1]]);
    // A rolled-back block re-queues its parties too.
    db.prepare('DELETE FROM token_holders_dirty').run();
    rollbackBlock(db, 12);
    assert.deepEqual(dirty(db).map((x) => x.holder).sort(), [A, B].sort());
    // ase1 forms are normalised, junk is skipped.
    db.prepare('DELETE FROM token_holders_dirty').run();
    db.transaction(() => markTransfersDirty(db, 20, [{ kind: 'token', token: TOK, from: hexToAse1(C), to: 'nonsense' }]))();
    assert.deepEqual(dirty(db).map((x) => x.holder), [C]);
  } finally { done(); }
});

test('seeding: batches by rowid, ARC-20 tokens only, idempotent, keeps live entries', () => {
  const { db, done } = freshDb();
  try {
    putToken(db, TOK, { symbol: 'TOK', name: 'Token', decimals: 18 });
    putToken(db, NOT_TOK, null);
    const ins = db.prepare(`INSERT INTO transfers (tx_hash, log_index, block_number, timestamp, kind, token, from_addr, to_addr, value)
      VALUES (?, ?, ?, 0, ?, ?, ?, ?, '1')`);
    const rows = [
      ['token', TOK, HOLDER_ZERO, A, 5],
      ['token', TOK, A, B, 6],
      ['token', NOT_TOK, A, C, 7],
      ['token', UNKNOWN, A, C, 8],
      ['native', null, A, C, 9],
      ['token', TOK, B, C, 9],
      ['token', TOK, A, B, 11],
    ];
    rows.forEach(([k, t, f, to, bn], i) => ins.run('0x' + String(i).padStart(64, '0'), 0, bn, k, t, f, to));
    // The live path queued A before the seed ran (block 50, one bump).
    db.transaction(() => markTransfersDirty(db, 50, [{ kind: 'token', token: TOK, from: A, to: HOLDER_ZERO }]))();
    db.transaction(() => markTransfersDirty(db, 51, [{ kind: 'token', token: TOK, from: A, to: HOLDER_ZERO }]))();

    let total = 0;
    for (let lo = 0; lo < 7; lo += 3) total += seedHoldersBatch(db, lo, Math.min(7, lo + 3)).queued;
    assert.equal(total, 2); // B and C; A was queued already
    const d = new Map(dirty(db).map((x) => [x.holder, x]));
    assert.deepEqual([...d.keys()].sort(), [A, B, C].sort());
    assert.equal(d.get(A).block, 51);
    assert.equal(d.get(A).bumps, 1);
    assert.equal(d.get(B).block, 6); // newest within its own batch (rows 1-3)
    assert.equal(d.get(C).block, 9);
    assert.ok(dirty(db).every((x) => x.token === TOK));
    // Second run changes nothing.
    assert.equal(seedHoldersBatch(db, 0, 7).queued, 0);
    assert.equal(dirty(db).length, 3);
  } finally { done(); }
});

test('settle: stores the balance, deletes zero, keeps a pair touched mid-flight', () => {
  const { db, done } = freshDb();
  try {
    putToken(db, TOK, { symbol: 'TOK', name: 'Token', decimals: 18 });
    db.transaction(() => markTransfersDirty(db, 5, [{ kind: 'token', token: TOK, from: A, to: B }]))();
    const [da, db2] = dueHolders(db, 0, 100, 10);
    assert.equal(da.is_token, 1);
    assert.equal(dueHolders(db, 0, 4, 10).length, 0); // too fresh for maxBlock 4
    // B is touched again while its balanceOf is in flight.
    db.transaction(() => markTransfersDirty(db, 6, [{ kind: 'token', token: TOK, from: C, to: B }]))();
    settleHolder(db, da, '300', 5);
    settleHolder(db, db2, '100', 5);
    const left = dirty(db).map((x) => x.holder).sort();
    assert.deepEqual(left, [B, C].sort());
    const h = db.prepare('SELECT holder, balance, bal_sort, checked_block FROM token_holders ORDER BY holder').all();
    assert.equal(h.length, 2);
    assert.equal(h.find((x) => x.holder === A).bal_sort, balSort('300'));
    // A goes to zero: the row disappears.
    db.transaction(() => markTransfersDirty(db, 7, [{ kind: 'token', token: TOK, from: A, to: C }]))();
    const a2 = dueHolders(db, 0, 100, 10).find((x) => x.holder === A);
    settleHolder(db, a2, '0', 7);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM token_holders WHERE holder = ?').get(A).n, 0);
    // A contract error (null) also removes it.
    settleHolder(db, dueHolders(db, 0, 100, 10).find((x) => x.holder === B), null, 7);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM token_holders WHERE holder = ?').get(B).n, 0);
  } finally { done(); }
});

test('holders list: balance order, total, pct, pending, ase1 out', () => {
  const { db, done } = freshDb();
  try {
    const put = db.prepare('INSERT INTO token_holders (token, holder, balance, bal_sort, checked_block) VALUES (?, ?, ?, ?, 1)');
    put.run(TOK, A, '50', balSort('50'));
    put.run(TOK, B, '1000000000000000000000', balSort('1000000000000000000000'));
    put.run(TOK, C, '150', balSort('150'));
    put.run(NOT_TOK, A, '999', balSort('999'));
    db.transaction(() => markTransfersDirty(db, 3, [{ kind: 'token', token: TOK, from: A, to: C }]))();
    const r = tokenHolders(db, TOK, { page: 1, size: 2 });
    assert.equal(r.total, 3);
    assert.equal(r.pending, 2);
    assert.deepEqual(r.rows.map((x) => x.holder), [hexToAse1(B), hexToAse1(C)]);
    const sum = 1000000000000000000000n + 200n;
    assert.equal(r.rows[0].pct, pctOf('1000000000000000000000', sum));
    assert.equal(holderTotals(db, TOK).sum, sum);
    const p2 = tokenHolders(db, TOK, { page: 2, size: 2 });
    assert.deepEqual(p2.rows.map((x) => [x.holder, x.balance]), [[hexToAse1(A), '50']]);
  } finally { done(); }
});

test('worker: rate gap and capped exponential backoff', () => {
  assert.equal(nextDelayMs(4, 0), 250);
  assert.equal(nextDelayMs(4, 1), 2000);
  assert.equal(nextDelayMs(4, 3), 8000);
  assert.equal(nextDelayMs(4, 20), 60000);
  assert.equal(nextDelayMs(0.5, 0), 2000);
});

test('worker: drains the queue through balanceOf, drops non-tokens, retries network errors', async () => {
  const { db, done } = freshDb();
  try {
    putToken(db, TOK, { symbol: 'TOK', name: 'Token', decimals: 18 });
    putToken(db, NOT_TOK, null);
    setMeta(db, 'last_indexed_block', 100);
    db.transaction(() => {
      markTransfersDirty(db, 10, [{ kind: 'token', token: TOK, from: A, to: B }]);
      markTransfersDirty(db, 10, [{ kind: 'token', token: NOT_TOK, from: A, to: C }]);
      markTransfersDirty(db, 10, [{ kind: 'token', token: UNKNOWN, from: A, to: C }]);
    })();
    const calls = [];
    let failOnce = true;
    const view = async (c, m, args) => {
      calls.push([c, m, args[0]]);
      if (failOnce && args[0] === B) { failOnce = false; const e = new Error('down'); e.network = true; throw e; }
      return args[0] === A ? '7' : '0';
    };
    const w = startTokenHoldersWorker({ db, view });
    const until = Date.now() + 8000;
    while (Date.now() < until && dirty(db).some((x) => x.token === TOK)) await new Promise((r) => setTimeout(r, 50));
    w.stop();
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(dirty(db).map((x) => x.token), [UNKNOWN, UNKNOWN]); // waits for its metadata
    assert.deepEqual(db.prepare('SELECT holder, balance FROM token_holders').all(), [{ holder: A, balance: '7' }]);
    assert.ok(calls.every(([c, m]) => c === TOK && m === 'balanceOf'));
    assert.equal(calls.filter((x) => x[2] === B).length, 2); // retried after the backoff
  } finally { done(); }
});

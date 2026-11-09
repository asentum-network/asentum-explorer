// Late receipts (2026-11-09): a block whose receipts failed is queued and
// filled in later, through the live path's writers, idempotently.
//
// Fixtures are two real blocks with their receipts:
//   1211643  wallet 0xff1b…2d99 registers @slut (primary set to slut)
//   1211969  the same wallet calls setPrimary("aseking") twice; 243 txs
// Run: node --test test/*.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';

import { openDb, rollbackBlock } from '../src/db.js';
import { writeBlock, fetchReceipts } from '../src/indexer.js';
import { reprocessBlock, retryDue } from '../src/receipts-retry.js';
import { makeRpc } from '../src/rpc.js';

const WALLET = '0xff1b86c9c39a5a9fe9dc937b7658703417a62d99';
const fx = (n) => JSON.parse(readFileSync(new URL(`./fixtures/block-${n}.json`, import.meta.url)));
const B1 = fx(1211643);
const B2 = fx(1211969);
const BLOCKS = new Map([[1211643, B1], [1211969, B2]]);
const quiet = { log() {}, warn() {}, error() {} };

// A node: serves the fixtures; receipts can be made to fail.
function fakeRpc({ failReceipts = false, nullReceipts = false } = {}) {
  const st = { failReceipts, nullReceipts, receiptCalls: 0 };
  return {
    st,
    async batch(calls) {
      if (calls.length > 100) throw new Error('batch too large');
      return calls.map((c) => {
        if (c.method === 'eth_getTransactionReceipt') {
          st.receiptCalls++;
          if (st.failReceipts) throw new Error('RPC HTTP 502');
          if (st.nullReceipts) return null;
          for (const f of BLOCKS.values()) if (f.receipts[c.params[0]]) return f.receipts[c.params[0]];
          return null;
        }
        throw new Error('unexpected ' + c.method);
      });
    },
    async getBlockByNumber(n) { return BLOCKS.get(n)?.block ?? null; },
    async getBlockNumber() { return 1211969; },
  };
}
// Token metadata: every contract asked is a token.
const view = async (_c, m) => {
  if (m === 'symbol') return 'TKN';
  if (m === 'name') return 'Token';
  if (m === 'decimals') return '18';
  throw new Error('no such method');
};

function freshDb() {
  const dir = mkdtempSync(join(tmpdir(), 'rcpt-'));
  return { db: openDb(join(dir, 'index.db')), dir };
}
const one = (db, sql, ...a) => db.prepare(sql).get(...a);
const counts = (db) => ({
  txs: one(db, 'SELECT COUNT(*) n FROM txs').n,
  nulls: one(db, 'SELECT COUNT(*) n FROM txs WHERE status IS NULL').n,
  addr: one(db, 'SELECT COUNT(*) n FROM address_txs').n,
  transfers: one(db, 'SELECT COUNT(*) n FROM transfers').n,
  nameEvents: one(db, 'SELECT COUNT(*) n FROM name_events').n,
  nft: one(db, 'SELECT COUNT(*) n FROM nft_transfers').n,
  dirty: one(db, 'SELECT COUNT(*) n FROM token_holders_dirty').n,
  pending: one(db, 'SELECT COUNT(*) n FROM receipts_pending').n,
});
const primary = (db) => one(db, 'SELECT name FROM name_primary WHERE address = ?', WALLET)?.name ?? null;

// The two blocks indexed the way the live indexer saw them: the first fine,
// the second with every receipt batch failing (RPC 502).
async function indexWithFailure(db) {
  const ok = fakeRpc();
  await writeBlock(db, view, B1.block, await fetchReceipts(ok, B1.block, '', { tries: 1 }));
  const bad = fakeRpc({ failReceipts: true });
  const errLog = console.error; console.error = () => {};
  const r = await fetchReceipts(bad, B2.block, '', { tries: 2, backoffMs: 1 });
  console.error = errLog;
  const missing = await writeBlock(db, view, B2.block, r);
  return { missing, r };
}

test('a failed receipt batch leaves the block queued, not forgotten', async () => {
  const { db, dir } = freshDb();
  const { missing, r } = await indexWithFailure(db);
  assert.equal(missing, 243);
  assert.equal(r.lastError, 'RPC HTTP 502');
  assert.equal(primary(db), 'slut');
  const p = one(db, 'SELECT * FROM receipts_pending WHERE block_number = 1211969');
  assert.equal(p.missing, 243);
  assert.equal(one(db, 'SELECT COUNT(*) n FROM txs WHERE block_number = 1211969 AND status IS NULL').n, 243);
  db.close(); rmSync(dir, { recursive: true });
});

test('late receipts fill the block like the live path: name_primary becomes aseking', async () => {
  const { db, dir } = freshDb();
  await indexWithFailure(db);
  // The same block indexed cleanly, for comparison.
  const { db: ref, dir: refDir } = freshDb();
  const ok = fakeRpc();
  await writeBlock(ref, view, B1.block, await fetchReceipts(ok, B1.block));
  await writeBlock(ref, view, B2.block, await fetchReceipts(ok, B2.block));

  // Due now.
  db.prepare('UPDATE receipts_pending SET next_at = 0').run();
  const res = await retryDue(db, fakeRpc(), view, { gapMs: 0, log: quiet });
  assert.deepEqual(res, { tried: 1, fixed: 1 });
  assert.equal(primary(db), 'aseking');
  const evs = db.prepare("SELECT tx_hash, kind, name FROM name_events WHERE addr1 = ? AND kind = 'PrimarySet' ORDER BY block_number, log_index").all(WALLET);
  assert.deepEqual(evs.filter((e) => e.name === 'aseking').map((e) => e.tx_hash.slice(0, 10)), ['0xf2a35cea', '0xf819cd9e']);
  assert.deepEqual(counts(db), counts(ref));
  const c = counts(db);
  assert.ok(c.transfers > 100 && c.nameEvents >= 3, JSON.stringify(c));
  // Same rows, not just same counts.
  const dump = (d, t, k) => d.prepare(`SELECT * FROM ${t} ORDER BY ${k}`).all();
  for (const [t, k] of [['txs', 'hash'], ['transfers', 'tx_hash, log_index'], ['name_events', 'tx_hash, log_index'], ['address_txs', 'address, tx_hash, role'], ['names', 'name'], ['name_primary', 'address'], ['nft_transfers', 'tx_hash, log_index']]) {
    assert.deepEqual(dump(db, t, k), dump(ref, t, k), t);
  }
  db.close(); ref.close(); rmSync(dir, { recursive: true }); rmSync(refDir, { recursive: true });
});

test('writing the same late receipts again changes nothing', async () => {
  const { db, dir } = freshDb();
  await indexWithFailure(db);
  const rpc = fakeRpc();
  assert.equal((await reprocessBlock(db, rpc, view, 1211969)).status, 'ok');
  const after = counts(db);
  // Nothing left to do: no RPC call at all.
  const calls = rpc.st.receiptCalls;
  assert.equal((await reprocessBlock(db, rpc, view, 1211969)).status, 'none');
  assert.equal(rpc.st.receiptCalls, calls);
  // Force a full second write of every receipt of the block.
  db.prepare('UPDATE txs SET status = NULL WHERE block_number = 1211969').run();
  assert.equal((await reprocessBlock(db, rpc, view, 1211969)).status, 'ok');
  assert.deepEqual(counts(db), { ...after, dirty: counts(db).dirty });
  assert.equal(counts(db).dirty, after.dirty); // holders queue keyed (token, holder)
  assert.equal(primary(db), 'aseking');
  db.close(); rmSync(dir, { recursive: true });
});

test('partial receipts: only those txs are written, the rest stay queued', async () => {
  const { db, dir } = freshDb();
  await indexWithFailure(db);
  const all = B2.block.transactions.map((t) => t.hash.toLowerCase());
  const keep = new Set(all.slice(0, 150));
  const rpc = fakeRpc();
  const inner = rpc.batch;
  rpc.batch = async (calls) => (await inner(calls)).map((r, i) => (keep.has(calls[i].params[0]) ? r : null));
  const res = await reprocessBlock(db, rpc, view, 1211969, { tries: 1 });
  assert.equal(res.status, 'partial');
  assert.equal(res.remaining, 93);
  assert.equal(one(db, 'SELECT missing FROM receipts_pending WHERE block_number = 1211969').missing, 93);
  // A later try with a healthy node finishes it.
  assert.equal((await reprocessBlock(db, fakeRpc(), view, 1211969)).status, 'ok');
  assert.equal(counts(db).pending, 0);
  assert.equal(primary(db), 'aseking');
  db.close(); rmSync(dir, { recursive: true });
});

test('a block the chain replaced is never written; an unwound block leaves the queue', async () => {
  const { db, dir } = freshDb();
  await indexWithFailure(db);
  db.prepare("UPDATE blocks SET hash = '0xdead' WHERE number = 1211969").run();
  const r = await reprocessBlock(db, fakeRpc(), view, 1211969);
  assert.equal(r.status, 'mismatch');
  assert.equal(primary(db), 'slut');
  assert.equal(counts(db).pending, 1);
  rollbackBlock(db, 1211969);
  assert.equal(counts(db).pending, 0);
  db.close(); rmSync(dir, { recursive: true });
});

test('retry backs off on failure and gives up after the max attempts', async () => {
  const { db, dir } = freshDb();
  await indexWithFailure(db);
  db.prepare('UPDATE receipts_pending SET next_at = 0').run();
  const bad = fakeRpc({ nullReceipts: true });
  const errLog = console.error; console.error = () => {};
  await retryDue(db, bad, view, { gapMs: 0, maxAttempts: 2, log: quiet });
  let p = one(db, 'SELECT * FROM receipts_pending');
  assert.equal(p.attempts, 1);
  assert.ok(p.next_at > Date.now() + 50_000);
  db.prepare('UPDATE receipts_pending SET next_at = 0').run();
  await retryDue(db, bad, view, { gapMs: 0, maxAttempts: 2, log: quiet });
  console.error = errLog;
  p = one(db, 'SELECT * FROM receipts_pending');
  assert.equal(p.attempts, 2);
  assert.equal(p.next_at, null);
  db.close(); rmSync(dir, { recursive: true });
});

// The node rejects a batch over 100 calls with ONE error object (no array).
// The old client read that as 243 empty answers.
function capServer({ pruned = false } = {}) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const j = JSON.parse(body);
        res.setHeader('content-type', 'application/json');
        const reply = (calls) => calls.map((c) => {
          let result = null;
          if (c.method === 'eth_getTransactionReceipt') {
            for (const f of BLOCKS.values()) if (f.receipts[c.params[0]]) result = f.receipts[c.params[0]];
          } else if (c.method === 'eth_getBlockByNumber') {
            result = pruned ? null : BLOCKS.get(parseInt(c.params[0], 16))?.block ?? null;
          } else if (c.method === 'eth_blockNumber') {
            result = '0x127e41';
          }
          return { jsonrpc: '2.0', id: c.id, result };
        });
        if (Array.isArray(j) && j.length > 100) {
          return res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: `batch too large: ${j.length} calls, at most 100 per batch` } }));
        }
        res.end(JSON.stringify(Array.isArray(j) ? reply(j) : reply([j])[0]));
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

test('rpc.batch splits batches over 100 and throws on a whole-batch error', async () => {
  const srv = await capServer();
  const url = `http://127.0.0.1:${srv.address().port}`;
  const rpc = makeRpc(url);
  const r = await fetchReceipts(rpc, B2.block, '', { tries: 1 });
  assert.equal(Object.keys(r).length, 243);
  const raw = makeRpc(url, { maxBatch: 1000 });
  await assert.rejects(raw.batch(new Array(101).fill({ method: 'eth_blockNumber' })), /batch too large/);
  srv.close();
});

test('backfill job: dry run writes nothing, real run fixes the block and resumes from its cursor', async () => {
  const { db, dir } = freshDb();
  await indexWithFailure(db);
  // As before the fix: no queue row for the broken block.
  db.prepare('DELETE FROM receipts_pending').run();
  db.prepare("INSERT INTO meta (key, value) VALUES ('last_indexed_block', '1211969')").run();
  db.close();
  const srv = await capServer();
  const env = { ...process.env, DB_PATH: join(dir, 'index.db'), RPC_URL: `http://127.0.0.1:${srv.address().port}`, TRANSFERS: '0', MAX_RPS: '50', SCAN_BLOCKS: '100', SCAN_PAUSE_MS: '0' };
  const run = (args) => new Promise((resolve) => {
    import('node:child_process').then(({ spawn }) => {
      const p = spawn(process.execPath, ['src/backfill-receipts.js', ...args], { cwd: new URL('..', import.meta.url).pathname, env });
      let out = '';
      p.stdout.on('data', (d) => { out += d; });
      p.stderr.on('data', (d) => { out += d; });
      p.on('close', (code) => resolve({ code, out }));
    });
  });
  const dry = await run(['--dry-run']);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.out, /1 blocks, 243 txs with status NULL/);
  let d2 = openDb(join(dir, 'index.db'));
  assert.equal(primary(d2), 'slut');
  d2.close();

  const real = await run([]);
  assert.equal(real.code, 0, real.out);
  assert.match(real.out, /243 receipts written/);
  d2 = openDb(join(dir, 'index.db'));
  assert.equal(primary(d2), 'aseking');
  assert.equal(one(d2, 'SELECT COUNT(*) n FROM txs WHERE status IS NULL').n, 0);
  assert.equal(one(d2, "SELECT value FROM meta WHERE key = 'receipts_backfill_cursor'").value, '1211969');
  d2.close();
  const again = await run([]);
  assert.match(again.out, /nothing to do/);
  srv.close();
  rmSync(dir, { recursive: true });
});

test('backfill job: a block the first node pruned is read from FALLBACK_RPC_URL; a range run resumes from its own cursor', async () => {
  const { db, dir } = freshDb();
  await indexWithFailure(db);
  db.prepare('DELETE FROM receipts_pending').run();
  db.close();
  const pruned = await capServer({ pruned: true });
  const archive = await capServer();
  const env = { ...process.env, DB_PATH: join(dir, 'index.db'), RPC_URL: `http://127.0.0.1:${pruned.address().port}`, FALLBACK_RPC_URL: `http://127.0.0.1:${archive.address().port}`, TRANSFERS: '0', MAX_RPS: '50', SCAN_PAUSE_MS: '0' };
  const { spawn } = await import('node:child_process');
  const run = (args) => new Promise((resolve) => {
    const p = spawn(process.execPath, ['src/backfill-receipts.js', ...args], { cwd: new URL('..', import.meta.url).pathname, env });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    p.on('close', (code) => resolve({ code, out }));
  });
  const r = await run(['--from', '1211900', '--to', '1211999']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /\(1 via fallback\)/);
  const d2 = openDb(join(dir, 'index.db'));
  assert.equal(primary(d2), 'aseking');
  assert.equal(one(d2, "SELECT value FROM meta WHERE key = 'receipts_backfill_cursor:1211900-1211999'").value, '1211999');
  d2.close();
  const again = await run(['--from', '1211900', '--to', '1211999']);
  assert.match(again.out, /nothing to do/);
  pruned.close(); archive.close();
  rmSync(dir, { recursive: true });
});

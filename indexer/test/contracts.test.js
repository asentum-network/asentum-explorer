// Contracts list (2026-12-06): the worker copies deploys from txs into the
// contracts table (newest first, then new blocks), and /contracts reads one
// page at a time with capped counts.
// Run: node --test test/*.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';

import { openDb, listContracts, setMeta, getMeta, rollbackBlock } from '../src/db.js';

const hex = (n) => '0x' + n.toString(16).padStart(40, '0');

function seed(db, blocks) {
  const tx = db.prepare(`INSERT INTO txs(hash, block_number, block_hash, timestamp, from_addr, to_addr, value, contract_created)
    VALUES (?, ?, 'bh', ?, ?, NULL, '0', ?)`);
  const at = db.prepare(`INSERT INTO address_txs(address, tx_hash, block_number, role) VALUES (?, ?, ?, ?)`);
  db.transaction(() => {
    for (let b = 1; b <= blocks; b++) {
      tx.run('0xd' + b, b, b * 1000, hex(1), b % 3 === 0 ? hex(1000 + b) : null);
      if (b % 3 === 0) at.run(hex(1000 + b), '0xd' + b, b, 'created');
    }
    // contract at block 3 gets 5 calls
    for (let i = 0; i < 5; i++) at.run(hex(1003), '0xc' + i, 100 + i, 'to');
  })();
  setMeta(db, 'last_indexed_block', blocks);
}

async function runWorker(dbPath, ms) {
  process.env.CONTRACTS_CHUNK = '7';
  process.env.CONTRACTS_PAUSE_MS = '1';
  process.env.CONTRACTS_IDLE_MS = '20';
  const w = new Worker(new URL('../src/contracts-worker.js', import.meta.url), { workerData: { dbPath } });
  const errors = [];
  w.on('message', (m) => m.error && errors.push(m.error));
  await new Promise((r) => setTimeout(r, ms));
  await w.terminate();
  return errors;
}

test('worker copies every deploy, newest first, then follows new blocks', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'contracts-'));
  try {
    const path = join(dir, 'index.db');
    const db = openDb(path);
    seed(db, 60);
    assert.deepEqual(await runWorker(path, 400), []);
    assert.equal(getMeta(db, 'contracts_low'), '0');
    let r = listContracts(db, { page: 1, size: 5 });
    assert.equal(r.total, 20);
    assert.equal(r.complete, true);
    assert.deepEqual(r.contracts.map((c) => c.deployBlock), [60, 57, 54, 51, 48]);

    // the contract from block 3: its created row plus 5 calls
    r = listContracts(db, { page: 4, size: 5 });
    const c3 = r.contracts.find((c) => c.deployBlock === 3);
    assert.equal(c3.txCount, 6);
    assert.equal(c3.txCountCapped, false);

    // new blocks after the history is done
    db.prepare(`INSERT INTO txs(hash, block_number, block_hash, timestamp, from_addr, to_addr, value, contract_created)
      VALUES ('0xnew', 61, 'bh', 61000, ?, NULL, '0', ?)`).run(hex(1), hex(9999));
    setMeta(db, 'last_indexed_block', 61);
    assert.deepEqual(await runWorker(path, 200), []);
    r = listContracts(db, { page: 1, size: 1 });
    assert.equal(r.total, 21);
    assert.equal(r.contracts[0].deployBlock, 61);

    // a rolled-back block takes its deploy with it
    rollbackBlock(db, 61);
    assert.equal(listContracts(db).total, 20);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('deep pages stop at the offset limit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'contracts-'));
  try {
    const db = openDb(join(dir, 'index.db'));
    const r = listContracts(db, { page: 1000, size: 25 });
    assert.equal(r.beyondLimit, true);
    assert.deepEqual(r.contracts, []);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

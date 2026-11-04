// node --test test/   (no network, temp sqlite files only)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, insertBlockTxs, recordBlock, rollbackBlock } from '../src/db.js';
import { blockNameEvents } from '../src/indexer.js';
import { primaryNames, nameInfo, nameHistory, namesOfAddress, pendingNameEvents, settleNameEvent } from '../src/names-db.js';
import { NAME_TOPICS, NAME_REGISTRY_HEX, checkName, nameFeeWei, readNameEvents, readNameEventsNative } from '../../lib/names.mjs';

const A = '0x' + 'a1'.repeat(20);
const B = '0x' + 'b2'.repeat(20);
const C = '0x' + 'c3'.repeat(20);
const OTHER = '0x' + 'dd'.repeat(20);

const hexJson = (o) => '0x' + Buffer.from(JSON.stringify(o), 'utf8').toString('hex');
let txn = 0;
function tx(to, events, { status = '0x1' } = {}) {
  const hash = '0x' + (++txn).toString(16).padStart(64, '0');
  return {
    tx: { hash, from: A, to, value: '0x0', input: hexJson({ method: 'x', args: [] }) },
    receipt: { status, to, logs: events.map(([kind, data], i) => ({ topics: [NAME_TOPICS[kind]], data: hexJson(data), logIndex: '0x' + i.toString(16) })) },
  };
}
function block(n, txs) {
  const b = {
    number: '0x' + n.toString(16), hash: '0x' + n.toString(16).padStart(64, 'f'), parentHash: '0x' + (n - 1).toString(16).padStart(64, 'f'),
    timestamp: '0x' + (1_700_000_000_000 + n * 5000).toString(16), miner: A, transactions: txs.map((t) => t.tx),
  };
  const receipts = Object.fromEntries(txs.map((t) => [t.tx.hash, t.receipt]));
  return { b, receipts };
}
function write(db, n, txs) {
  const { b, receipts } = block(n, txs);
  recordBlock(db, b);
  insertBlockTxs(db, b, receipts, [], [], blockNameEvents(b, receipts));
}

function freshDb() {
  const dir = mkdtempSync(join(tmpdir(), 'names-test-'));
  const db = openDb(join(dir, 'index.db'));
  return { db, done: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('name rules and fees mirror the contract', () => {
  assert.deepEqual(checkName('@Milkie'), { ok: true, name: 'milkie' });
  assert.equal(checkName('ab').ok, false);
  assert.equal(checkName('-abc').ok, false);
  assert.equal(checkName('a--b').ok, false);
  assert.equal(checkName('0xabc').ok, false);
  assert.equal(checkName('ase1abc').ok, false);
  assert.equal(checkName('héllo').ok, false);
  assert.equal(checkName('a'.repeat(25)).ok, false);
  assert.equal(nameFeeWei('abc'), 500n * 10n ** 18n);
  assert.equal(nameFeeWei('abcd'), 100n * 10n ** 18n);
  assert.equal(nameFeeWei('abcde'), 50n * 10n ** 18n);
  assert.equal(nameFeeWei('abcdef'), 10n * 10n ** 18n);
});

test('readNameEvents: direct only for the registry, failed txs ignored, malformed dropped', () => {
  const t1 = tx(NAME_REGISTRY_HEX, [['Registered', { name: 'milkie', owner: A, fee: '10', via: 'fee' }], ['Registered', { name: 'BAD NAME', owner: A }]]);
  const r1 = readNameEvents(t1.tx, t1.receipt);
  assert.equal(r1.length, 1);
  assert.equal(r1[0].direct, 1);
  const t2 = tx(OTHER, [['Registered', { name: 'milkie', owner: OTHER }]]);
  assert.equal(readNameEvents(t2.tx, t2.receipt)[0].direct, 0);
  const t3 = tx(NAME_REGISTRY_HEX, [['Registered', { name: 'milkie', owner: A }]], { status: '0x0' });
  assert.equal(readNameEvents(t3.tx, t3.receipt).length, 0);
  const native = readNameEventsNative({ kind: 'call', recipient: NAME_REGISTRY_HEX, success: true, events: [{ name: 'PrimarySet', data: { address: A, name: 'milkie' } }] }, 4);
  assert.deepEqual(native.map((r) => [r.kind, r.logIndex, r.direct]), [['PrimarySet', 4, 1]]);
});

test('register, primary, records, transfer, then unwind', () => {
  const { db, done } = freshDb();
  try {
    write(db, 1_200_001, [tx(NAME_REGISTRY_HEX, [
      ['Registered', { name: 'milkie', owner: A, fee: '10000000000000000000', via: 'fee' }],
      ['PrimarySet', { address: A, name: 'milkie' }],
    ])]);
    write(db, 1_200_002, [
      tx(NAME_REGISTRY_HEX, [['Registered', { name: 'second', owner: A, fee: '10', via: 'fee' }]]),
      tx(NAME_REGISTRY_HEX, [['RecordSet', { name: 'milkie', key: 'x', value: 'milkie_ase' }]]),
    ]);
    assert.equal(primaryNames(db, [A]).get(A), 'milkie');
    let info = nameInfo(db, 'milkie');
    assert.equal(info.owner, A);
    assert.equal(info.primary, true);
    assert.deepEqual(info.records, { x: 'milkie_ase' });
    assert.equal(namesOfAddress(db, A).total, 2);

    // Transfer: primary cleared for A, records cleared, B owns it.
    write(db, 1_200_003, [tx(NAME_REGISTRY_HEX, [
      ['PrimaryCleared', { address: A, name: 'milkie' }],
      ['Transferred', { name: 'milkie', from: A, to: B }],
    ])]);
    info = nameInfo(db, 'milkie');
    assert.equal(info.owner, B);
    assert.equal(info.primary, false);
    assert.deepEqual(info.records, {});
    assert.equal(primaryNames(db, [A]).size, 0);
    assert.equal(namesOfAddress(db, A).total, 1);
    assert.equal(nameHistory(db, 'milkie').length, 5);

    // The chain replaced block 1,200,003: everything goes back.
    rollbackBlock(db, 1_200_003);
    info = nameInfo(db, 'milkie');
    assert.equal(info.owner, A);
    assert.deepEqual(info.records, { x: 'milkie_ase' });
    assert.equal(primaryNames(db, [A]).get(A), 'milkie');

    // Re-indexing the same block twice gives the same answer.
    write(db, 1_200_002, [tx(NAME_REGISTRY_HEX, [['RecordSet', { name: 'milkie', key: 'x', value: '' }]])]);
    assert.deepEqual(nameInfo(db, 'milkie').records, {});
    rollbackBlock(db, 1_200_001);
    assert.equal(nameInfo(db, 'milkie'), null);
    assert.equal(primaryNames(db, [A]).size, 0);
  } finally { done(); }
});

test('indirect events count only once the worker confirms them', () => {
  const { db, done } = freshDb();
  try {
    write(db, 1_200_010, [tx(OTHER, [
      ['Registered', { name: 'fakename', owner: C, fee: '0', via: 'fee' }],
      ['PrimarySet', { address: C, name: 'fakename' }],
    ])]);
    assert.equal(nameInfo(db, 'fakename'), null);
    assert.equal(primaryNames(db, [C]).size, 0);
    const pend = pendingNameEvents(db);
    assert.equal(pend.length, 2);
    settleNameEvent(db, pend[0], true);
    settleNameEvent(db, pend[1], false);
    assert.equal(nameInfo(db, 'fakename').owner, C);
    assert.equal(primaryNames(db, [C]).size, 0);
    assert.equal(pendingNameEvents(db).length, 0);
  } finally { done(); }
});

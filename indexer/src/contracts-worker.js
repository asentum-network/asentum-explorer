// asentum-indexer · Deployed contracts list, built off the main thread.
//
// Copies every contract deploy (txs.contract_created) into the contracts table
// so /contracts can be served a page at a time (see listContracts in db.js).
// Runs in a worker thread with its own connection, so the indexing loop and
// the API never wait on it.
//
// Two cursors in meta:
//   contracts_high  everything up to here is copied; each pass moves it up to
//                   the newest indexed block, so new deploys show within a
//                   minute.
//   contracts_low   the first pass walks down from contracts_high to block 0
//                   in CHUNK-block steps (newest first, so page 1 is right
//                   straight away). 0 means the history is complete.
// The walk reads txs through idx_txs_block one chunk at a time and writes in
// short transactions, pausing between chunks so it never hogs the disk.
//
// milkie · 2026

import { parentPort, workerData } from 'node:worker_threads';
import Database from 'better-sqlite3';

const db = new Database(workerData.dbPath, { fileMustExist: true });
db.pragma('busy_timeout = 10000');

const CHUNK = Number(process.env.CONTRACTS_CHUNK || 20_000);
const PAUSE_MS = Number(process.env.CONTRACTS_PAUSE_MS || 250);
const IDLE_MS = Number(process.env.CONTRACTS_IDLE_MS || 30_000);

const getMeta = db.prepare('SELECT value FROM meta WHERE key = ?');
const putMeta = db.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
const lastIndexed = () => Number(getMeta.get('last_indexed_block')?.value ?? -1);
const meta = (k) => { const v = getMeta.get(k)?.value; return v == null ? null : Number(v); };
const deploys = db.prepare(`
  SELECT contract_created AS address, from_addr AS deployer, block_number, hash, timestamp
  FROM txs WHERE block_number > ? AND block_number <= ? AND contract_created IS NOT NULL`);
const put = db.prepare(`
  INSERT INTO contracts(address, deployer, block_number, tx_hash, timestamp) VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(address) DO UPDATE SET deployer = excluded.deployer, block_number = excluded.block_number,
    tx_hash = excluded.tx_hash, timestamp = excluded.timestamp`);

// Copy the deploys in (from, to] and move one cursor, in one transaction.
const copy = (from, to, key, value) => {
  const rows = deploys.all(from, to);
  db.transaction(() => {
    for (const r of rows) put.run(String(r.address).toLowerCase(), r.deployer, r.block_number, r.hash, r.timestamp);
    putMeta.run(key, String(value));
  })();
  return rows.length;
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (msg) => parentPort.postMessage({ log: msg });

let high = meta('contracts_high');
let low = meta('contracts_low');
if (high == null) {
  high = lastIndexed();
  low = high;
  db.transaction(() => { putMeta.run('contracts_high', String(high)); putMeta.run('contracts_low', String(low)); })();
  say(`first run: copying deploys from block ${high} down to 0`);
}

let copiedDown = 0;
let lastReport = Date.now();
for (;;) {
  try {
    // New blocks first, so the newest deploys are never waiting on the history.
    const top = lastIndexed();
    if (top > high) { copy(high, top, 'contracts_high', top); high = top; }

    if (low > 0) {
      const from = Math.max(0, low - CHUNK);
      copiedDown += copy(from, low, 'contracts_low', from);
      low = from;
      if (low === 0) say(`history complete: ${copiedDown} deploys copied`);
      else if (Date.now() - lastReport > 10 * 60_000) { lastReport = Date.now(); say(`walking down: at block ${low}, ${copiedDown} deploys copied`); }
      await sleep(PAUSE_MS);
      continue;
    }
  } catch (err) {
    parentPort.postMessage({ error: err.message });
    await sleep(5_000);
    continue;
  }
  await sleep(IDLE_MS);
}

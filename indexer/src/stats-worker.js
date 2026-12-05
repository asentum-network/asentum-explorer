// asentum-indexer · Whole-table counts, off the main thread.
//
// /health and /stats used to run COUNT(*) over txs and COUNT(DISTINCT) over
// address_txs on every request. At 12M txs / 25M address rows one /health took
// 133 s, and better-sqlite3 is synchronous, so the indexing loop sat frozen
// behind them: the index fell 2,000+ blocks behind on 24 Oct 2026. This
// worker counts on its own read-only connection and posts the totals to the
// main thread, which serves them from memory.
//
// 2026-12-05: the full count reached 47 min a run at 35M txs / 1M addresses and
// ran back to back, so it kept the disk busy all day. Now it counts in full
// once (or once a day, to correct any drift from blocks re-indexed in place),
// saves the totals and the block they cover next to the database, and every
// minute only adds the blocks indexed since: new txs read through
// idx_txs_block, and an address is new when idx_addr_block has no earlier row.
//
// milkie · 2026

import { parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import Database from 'better-sqlite3';

const db = new Database(workerData.dbPath, { readonly: true, fileMustExist: true });
db.pragma('busy_timeout = 10000');
const stepMs = Number(process.env.STATS_STEP_MS || 60_000);
const fullEveryMs = Number(process.env.STATS_FULL_EVERY_MS || 24 * 3600_000);
const stateFile = workerData.dbPath + '.stats.json';

const maxBlock = db.prepare('SELECT MAX(block_number) AS b FROM txs');
const newTxs = db.prepare(
  'SELECT block_number, from_addr, to_addr, contract_created FROM txs WHERE block_number > ? AND block_number <= ?');
const seenBefore = db.prepare('SELECT 1 FROM address_txs WHERE address = ? AND block_number <= ? LIMIT 1');

function load() {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    if (Number.isInteger(s.upTo) && Number.isFinite(s.fullAt)) return s;
  } catch {}
  return null;
}
function save(s) {
  try { fs.writeFileSync(stateFile + '.tmp', JSON.stringify(s)); fs.renameSync(stateFile + '.tmp', stateFile); }
  catch (err) { parentPort.postMessage({ error: 'saving stats state: ' + err.message }); }
}
const post = (s, t0, mode) => parentPort.postMessage({
  totalTxs: s.totalTxs, distinctAddresses: s.distinctAddresses, contractsCreated: s.contractsCreated,
  blocksWithTxs: s.blocksWithTxs, tookMs: Date.now() - t0, mode, upTo: s.upTo });

const full = db.transaction(() => {
  const upTo = maxBlock.get().b ?? 0;
  return {
    upTo,
    totalTxs: db.prepare('SELECT COUNT(*) AS n FROM txs WHERE block_number <= ?').get(upTo).n,
    distinctAddresses: db.prepare('SELECT COUNT(DISTINCT address) AS n FROM address_txs WHERE block_number <= ?').get(upTo).n,
    contractsCreated: db.prepare("SELECT COUNT(*) AS n FROM address_txs WHERE role = 'created' AND block_number <= ?").get(upTo).n,
    blocksWithTxs: db.prepare('SELECT COUNT(DISTINCT block_number) AS n FROM txs WHERE block_number <= ?').get(upTo).n,
    fullAt: Date.now(),
  };
});

const step = db.transaction((s) => {
  const upTo = maxBlock.get().b ?? s.upTo;
  if (upTo <= s.upTo) return s;
  const rows = newTxs.all(s.upTo, upTo);
  const blocks = new Set();
  const addrs = new Set();
  let created = 0;
  for (const r of rows) {
    blocks.add(r.block_number);
    addrs.add(r.from_addr);
    if (r.to_addr) addrs.add(r.to_addr);
    if (r.contract_created) { addrs.add(r.contract_created); created++; }
  }
  let fresh = 0;
  for (const a of addrs) if (!seenBefore.get(a, s.upTo)) fresh++;
  return {
    ...s, upTo,
    totalTxs: s.totalTxs + rows.length,
    distinctAddresses: s.distinctAddresses + fresh,
    contractsCreated: s.contractsCreated + created,
    blocksWithTxs: s.blocksWithTxs + blocks.size,
  };
});

let s = load();
if (s) post(s, Date.now(), 'saved');
for (;;) {
  const t0 = Date.now();
  try {
    if (!s || Date.now() - s.fullAt > fullEveryMs) { s = full(); save(s); post(s, t0, 'full'); }
    else { s = step(s); save(s); post(s, t0, 'step'); }
  } catch (err) { parentPort.postMessage({ error: err.message }); }
  await new Promise((r) => setTimeout(r, stepMs));
}

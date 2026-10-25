// asentum-indexer · Whole-table counts, off the main thread.
//
// /health and /stats used to run COUNT(*) over txs and COUNT(DISTINCT) over
// address_txs on every request. At 12M txs / 25M address rows one /health took
// 133 s, and better-sqlite3 is synchronous, so the indexing loop sat frozen
// behind them: the index fell 2,000+ blocks behind on 24 Oct 2026. This
// worker counts on its own read-only connection every few minutes and posts
// the totals to the main thread, which serves them from memory.
//
// milkie · 2026

import { parentPort, workerData } from 'node:worker_threads';
import Database from 'better-sqlite3';

const db = new Database(workerData.dbPath, { readonly: true, fileMustExist: true });
db.pragma('busy_timeout = 10000');
const everyMs = workerData.everyMs || 10 * 60 * 1000;

function count() {
  const t0 = Date.now();
  const totalTxs = db.prepare('SELECT COUNT(*) AS n FROM txs').get().n;
  const distinctAddresses = db.prepare('SELECT COUNT(DISTINCT address) AS n FROM address_txs').get().n;
  const contractsCreated = db.prepare("SELECT COUNT(*) AS n FROM address_txs WHERE role = 'created'").get().n;
  const blocksWithTxs = db.prepare('SELECT COUNT(DISTINCT block_number) AS n FROM txs').get().n;
  parentPort.postMessage({ totalTxs, distinctAddresses, contractsCreated, blocksWithTxs, tookMs: Date.now() - t0 });
}

for (;;) {
  try { count(); } catch (err) { parentPort.postMessage({ error: err.message }); }
  await new Promise((r) => setTimeout(r, everyMs));
}

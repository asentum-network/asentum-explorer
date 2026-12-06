// asentum-indexer · Entrypoint. Boots the SQLite store, starts the HTTP
// API, and runs the indexing loop until SIGTERM.
//
// milkie · 2026

import { Worker } from 'node:worker_threads';
import { openDb, setCachedCounts } from './db.js';
import { makeRpc } from './rpc.js';
import { runIndexer } from './indexer.js';
import { startApi } from './api.js';
import { makeView } from './transfers.js';
import { startNftWorker } from './nft-worker.js';
import { startNamesWorker } from './names-worker.js';
import { startTokenHoldersWorker } from './token-holders-worker.js';
import { startReceiptsRetry } from './receipts-retry.js';

const RPC_URL = process.env.RPC_URL || 'https://testnet.asentum.com';
const DB_PATH = process.env.DB_PATH || './data/index.db';
const PORT = parseInt(process.env.PORT || '3002', 10);
const HOST = process.env.HOST || '127.0.0.1';
const POLL_MS = parseInt(process.env.POLL_MS || '3000', 10);
const BATCH_SIZE = parseInt(process.env.BATCH_SIZE || '25', 10);
const START_FROM = process.env.START_FROM || '0';
// Contract reads (token symbol/decimals/balanceOf, AMM getPool) go to the
// node's POST /view. Same node as RPC_URL unless set. TRANSFERS=0 turns off
// transfer indexing.
const VIEW_RPC_URL = process.env.VIEW_RPC_URL || RPC_URL;
const TRANSFERS = process.env.TRANSFERS !== '0';

console.log('[boot] asentum-indexer');
console.log(`[boot] rpc      = ${RPC_URL}`);
console.log(`[boot] db       = ${DB_PATH}`);
console.log(`[boot] api      = http://${HOST}:${PORT}`);
console.log(`[boot] view     = ${VIEW_RPC_URL}${TRANSFERS ? '' : ' (transfer indexing off)'}`);

const db = openDb(DB_PATH);
const rpc = makeRpc(RPC_URL);
const view = makeView(VIEW_RPC_URL);

startApi({ db, rpc, view, port: PORT, host: HOST });

// Whole-table counts run in a worker so they never block indexing (see
// src/stats-worker.js). Restarted after a minute if it dies.
function startStatsWorker() {
  const w = new Worker(new URL('./stats-worker.js', import.meta.url), { workerData: { dbPath: DB_PATH } });
  w.on('message', (m) => {
    if (m.error) return console.error('[stats] count failed:', m.error);
    setCachedCounts(m);
    if (m.mode !== 'step') console.log(`[stats] counts refreshed (${m.mode}) in ${m.tookMs} ms: ${m.totalTxs} txs, ${m.distinctAddresses} addresses`);
  });
  w.on('error', (err) => console.error('[stats] worker error:', err.message));
  w.on('exit', (code) => { console.error(`[stats] worker exited (${code}), restarting in 60 s`); setTimeout(startStatsWorker, 60_000); });
}
startStatsWorker();

// Deployed contracts list for /contracts, copied from txs in the background
// (src/contracts-worker.js). Restarted after a minute if it dies.
function startContractsWorker() {
  const w = new Worker(new URL('./contracts-worker.js', import.meta.url), { workerData: { dbPath: DB_PATH } });
  w.on('message', (m) => (m.error ? console.error('[contracts] ' + m.error) : console.log('[contracts] ' + m.log)));
  w.on('error', (err) => console.error('[contracts] worker error:', err.message));
  w.on('exit', (code) => { console.error(`[contracts] worker exited (${code}), restarting in 60 s`); setTimeout(startContractsWorker, 60_000); });
}
if (process.env.CONTRACTS_WORKER !== '0') startContractsWorker();

// ARC-721 verification, supply and metadata fetching (src/nft-worker.js).
// NFT_WORKER=0 turns it off (the indexing loop still records NFT transfers).
if (process.env.NFTS !== '0' && process.env.NFT_WORKER !== '0') startNftWorker({ db, view });

// Native @usernames: node status probe and checks of indirect registry
// events (src/names-worker.js). NAMES=0 turns names off.
if (process.env.NAMES !== '0') startNamesWorker({ db, view, viewUrl: VIEW_RPC_URL });

// ARC-20 holders: balanceOf for every queued (token, holder), rate capped
// (src/token-holders-worker.js). TOKEN_HOLDERS=0 turns the worker off; the
// indexing loop still queues the pairs.
if (process.env.TOKEN_HOLDERS !== '0') startTokenHoldersWorker({ db, view });

// Receipts that did not arrive with their block (RPC errors) are retried
// from receipts_pending (src/receipts-retry.js). RECEIPTS_RETRY=0 turns it off.
startReceiptsRetry({ db, rpc, view: TRANSFERS ? view : null });

runIndexer({
  db,
  rpc,
  view: TRANSFERS ? view : null,
  batchSize: BATCH_SIZE,
  pollMs: POLL_MS,
  startFrom: START_FROM,
}).catch((err) => {
  console.error('[indexer] fatal:', err);
  process.exit(1);
});

// Graceful shutdown.
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    console.log(`[boot] received ${sig}, closing db`);
    db.close();
    process.exit(0);
  });
}

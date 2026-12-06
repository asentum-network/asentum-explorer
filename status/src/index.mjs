// asentum-status · Entry point. Runs every check once a minute, records the
// results (store.mjs) and serves them read-only (server.mjs).
//
// Env: STATUS_DB (default ./data/status.db), STATUS_PORT (3003),
// STATUS_INTERVAL_MS (60000), plus the STATUS_* endpoints in checks.mjs.
//
// milkie · 2026

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { runChecks, COMPONENTS } from './checks.mjs';
import { openStore, record } from './store.mjs';
import { startServer } from './server.mjs';

const DB = process.env.STATUS_DB || './data/status.db';
const PORT = parseInt(process.env.STATUS_PORT || '3003', 10);
const EVERY = parseInt(process.env.STATUS_INTERVAL_MS || '60000', 10);

mkdirSync(dirname(DB), { recursive: true });
const db = openStore(DB);
startServer({ db, components: COMPONENTS, port: PORT, host: '127.0.0.1' });
console.log(`[status] ${COMPONENTS.length} components, every ${EVERY / 1000} s, api http://127.0.0.1:${PORT}`);

let last = {};
async function tick() {
  const ts = Date.now();
  try {
    const results = await runChecks(ts);
    record(db, ts, results);
    for (const [id, r] of Object.entries(results)) {
      if (last[id] && last[id] !== r.state) console.log(`[status] ${id}: ${last[id]} -> ${r.state} (${r.detail})`);
      last[id] = r.state;
    }
  } catch (err) {
    console.error('[status] round failed:', err.message);
  }
  setTimeout(tick, Math.max(1000, EVERY - (Date.now() - ts)));
}
tick();
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { db.close(); process.exit(0); });

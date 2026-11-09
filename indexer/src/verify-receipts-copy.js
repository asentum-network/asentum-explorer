// asentum-indexer · Check the late-receipts path on a small copy (2026-11-09).
//
// Copies, read-only and through indexes, what one block and one address need
// from the live index into a new small SQLite file, then runs reprocessBlock
// on the copy against the real node. The live file is only read.
//
//   LIVE_DB=./data/index.db COPY_DB=/tmp/rcpt-verify.db RPC_URL=... \
//     node src/verify-receipts-copy.js --block 1211969 --address 0xff1b…
//
// milkie · 2026

import Database from 'better-sqlite3';
import { rmSync } from 'node:fs';
import { openDb } from './db.js';
import { makeRpc } from './rpc.js';
import { makeView } from './transfers.js';
import { reprocessBlock } from './receipts-retry.js';

function arg(name, def = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? def : process.argv[i + 1];
}
const LIVE_DB = process.env.LIVE_DB || './data/index.db';
const COPY_DB = process.env.COPY_DB || '/tmp/rcpt-verify.db';
const RPC_URL = process.env.RPC_URL || 'https://testnet.asentum.com';
const n = parseInt(arg('block', '1211969'), 10);
const address = String(arg('address', '0xff1b86c9c39a5a9fe9dc937b7658703417a62d99')).toLowerCase();

const live = new Database(LIVE_DB, { readonly: true, fileMustExist: true });
for (const s of ['', '-wal', '-shm']) rmSync(COPY_DB + s, { force: true });
const copy = openDb(COPY_DB);

function cp(table, where, ...params) {
  const rows = live.prepare(`SELECT * FROM ${table} WHERE ${where}`).all(...params);
  if (!rows.length) return 0;
  const cols = Object.keys(rows[0]);
  const ins = copy.prepare(`INSERT OR REPLACE INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`);
  copy.transaction(() => { for (const r of rows) ins.run(...cols.map((c) => r[c])); })();
  return rows.length;
}

// Every name the address ever touched, and every event of those names.
cp('blocks', 'number = ?', n);
cp('txs', 'block_number = ?', n);
cp('address_txs', 'address = ? AND block_number = ?', address, n);
cp('name_events', 'addr1 = ?', address);
cp('name_events', 'addr2 = ?', address);
const names = copy.prepare('SELECT DISTINCT name FROM name_events').all().map((r) => r.name);
for (const nm of names) { cp('name_events', 'name = ?', nm); cp('names', 'name = ?', nm); }
cp('name_primary', 'address = ?', address);
live.close();

const q = (sql, ...a) => copy.prepare(sql).get(...a);
const show = (label) => console.log(`${label}: name_primary(${address}) = ${q('SELECT name FROM name_primary WHERE address = ?', address)?.name ?? '(none)'} · block ${n}: ${q('SELECT COUNT(*) c FROM txs WHERE block_number = ? AND status IS NULL', n).c} of ${q('SELECT COUNT(*) c FROM txs WHERE block_number = ?', n).c} txs with status NULL · PrimarySet events for the address ${q("SELECT COUNT(*) c FROM name_events WHERE addr1 = ? AND kind = 'PrimarySet'", address).c} · transfers in block ${q('SELECT COUNT(*) c FROM transfers WHERE block_number = ?', n).c}`);

show('before');
const rpc = makeRpc(RPC_URL);
const view = makeView(process.env.VIEW_RPC_URL || RPC_URL);
const res = await reprocessBlock(copy, rpc, view, n);
console.log('reprocessBlock:', JSON.stringify(res));
show('after ');
const again = await reprocessBlock(copy, rpc, view, n);
console.log('second run:', JSON.stringify(again));
copy.close();

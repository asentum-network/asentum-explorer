// asentum-indexer · Run the schema migrations (db.js migrate) and list the
// NFT, @username and token holder tables. The indexer runs them on boot too; this lets a deploy check
// them first.   node src/migrate.js
//
// milkie · 2026

import { openDb } from './db.js';

const db = openDb(process.env.DB_PATH || './data/index.db');
const tables = db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','index') AND name LIKE '%nft%' ORDER BY name").all();
console.log('[migrate] ok; NFT tables and indexes:', tables.map((t) => t.name).join(', '));
const nameTables = db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','index') AND (name LIKE 'name%' OR name LIKE 'idx_name%') ORDER BY name").all();
console.log('[migrate] @username tables and indexes:', nameTables.map((t) => t.name).join(', '));
const holderTables = db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','index') AND name LIKE '%token_holders%' ORDER BY name").all();
console.log('[migrate] token holder tables and indexes:', holderTables.map((t) => t.name).join(', '));
db.close();

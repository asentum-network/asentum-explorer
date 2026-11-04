// asentum-indexer · Native @usernames: tables, writes and queries.
//
// Every registry event is kept in name_events (the history). The current
// state (owner, records, primary name per address) is not updated in place:
// after a block's events are written, or a block is unwound, the state of
// every name and address it touched is worked out again from that name's or
// address's own events. A name has a handful of events, so this is a few
// index reads, and it makes writes, rewinds and re-runs give the same
// answer in any order.
//
// trust on name_events:
//    1  the transaction called the registry (its events can only be the
//       registry's own)
//    0  same event names in a transaction to another contract: a claim,
//       waiting for the names worker to check it against the registry
//    2  checked and true
//   -1  checked and false (ignored)
// Only trust > 0 counts toward the state.
//
// Names start at the flag day (block 1,200,000), so these are new, empty
// tables: the migration is instant and nothing needs a reindex.
//
// milkie · 2026

export function migrateNames(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS name_events (
      tx_hash TEXT NOT NULL,
      log_index INTEGER NOT NULL,
      block_number INTEGER NOT NULL,
      timestamp INTEGER NOT NULL,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      addr1 TEXT,
      addr2 TEXT,
      data TEXT,
      trust INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (tx_hash, log_index)
    );
    CREATE INDEX IF NOT EXISTS idx_name_events_name ON name_events(name, block_number, log_index);
    CREATE INDEX IF NOT EXISTS idx_name_events_addr1 ON name_events(addr1, block_number DESC) WHERE addr1 IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_name_events_addr2 ON name_events(addr2, block_number DESC) WHERE addr2 IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_name_events_block ON name_events(block_number);
    CREATE INDEX IF NOT EXISTS idx_name_events_pending ON name_events(trust) WHERE trust = 0;

    CREATE TABLE IF NOT EXISTS names (
      name TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      registered_block INTEGER NOT NULL,
      registered_tx TEXT,
      registered_at INTEGER,
      fee TEXT,
      via TEXT,
      updated_block INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_names_owner ON names(owner, name);
    CREATE INDEX IF NOT EXISTS idx_names_registered ON names(registered_block DESC);

    CREATE TABLE IF NOT EXISTS name_records (
      name TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      PRIMARY KEY (name, key)
    );

    CREATE TABLE IF NOT EXISTS name_primary (
      address TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      block_number INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_name_primary_name ON name_primary(name);
  `);
}

const cache = new WeakMap();
function st(db) {
  let s = cache.get(db);
  if (s) return s;
  s = {
    insEvent: db.prepare(`
      INSERT INTO name_events (tx_hash, log_index, block_number, timestamp, kind, name, addr1, addr2, data, trust)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(tx_hash, log_index) DO UPDATE SET
        block_number = excluded.block_number, timestamp = excluded.timestamp, kind = excluded.kind,
        name = excluded.name, addr1 = excluded.addr1, addr2 = excluded.addr2, data = excluded.data,
        trust = CASE WHEN excluded.trust = 1 THEN 1 WHEN name_events.trust IN (2, -1) AND name_events.name = excluded.name AND name_events.kind = excluded.kind THEN name_events.trust ELSE excluded.trust END
    `),
    nameEvents: db.prepare(`
      SELECT * FROM name_events WHERE name = ? AND trust > 0
        AND kind IN ('Registered', 'Transferred', 'RecordSet')
      ORDER BY block_number, log_index
    `),
    lastPrimaryEvent: db.prepare(`
      SELECT * FROM name_events WHERE addr1 = ? AND trust > 0 AND kind IN ('PrimarySet', 'PrimaryCleared')
      ORDER BY block_number DESC, log_index DESC LIMIT 1
    `),
    blockTouched: db.prepare('SELECT name, kind, addr1, addr2 FROM name_events WHERE block_number = ?'),
    delBlock: db.prepare('DELETE FROM name_events WHERE block_number = ?'),
    upsertName: db.prepare(`
      INSERT INTO names (name, owner, registered_block, registered_tx, registered_at, fee, via, updated_block)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET
        owner = excluded.owner, registered_block = excluded.registered_block, registered_tx = excluded.registered_tx,
        registered_at = excluded.registered_at, fee = excluded.fee, via = excluded.via, updated_block = excluded.updated_block
    `),
    delName: db.prepare('DELETE FROM names WHERE name = ?'),
    delRecords: db.prepare('DELETE FROM name_records WHERE name = ?'),
    insRecord: db.prepare('INSERT OR REPLACE INTO name_records (name, key, value) VALUES (?, ?, ?)'),
    setPrimary: db.prepare('INSERT OR REPLACE INTO name_primary (address, name, block_number) VALUES (?, ?, ?)'),
    delPrimary: db.prepare('DELETE FROM name_primary WHERE address = ?'),
    pending: db.prepare('SELECT * FROM name_events WHERE trust = 0 ORDER BY block_number LIMIT ?'),
    setTrust: db.prepare('UPDATE name_events SET trust = ? WHERE tx_hash = ? AND log_index = ?'),

    getName: db.prepare('SELECT * FROM names WHERE name = ?'),
    getRecords: db.prepare('SELECT key, value FROM name_records WHERE name = ?'),
    getPrimary: db.prepare('SELECT name FROM name_primary WHERE address = ?'),
    ownedBy: db.prepare('SELECT * FROM names WHERE owner = ? ORDER BY name LIMIT ?'),
    ownedCount: db.prepare('SELECT COUNT(*) AS n FROM names WHERE owner = ?'),
    historyOfName: db.prepare(`
      SELECT * FROM name_events WHERE name = ? AND trust >= 0
      ORDER BY block_number DESC, log_index DESC LIMIT ?
    `),
    historyOfAddr: db.prepare(`
      SELECT * FROM (
        SELECT * FROM name_events WHERE addr1 = ? AND trust >= 0
        UNION
        SELECT * FROM name_events WHERE addr2 = ? AND trust >= 0
      ) ORDER BY block_number DESC, log_index DESC LIMIT ?
    `),
    recent: db.prepare('SELECT * FROM names ORDER BY registered_block DESC, name LIMIT ?'),
    total: db.prepare('SELECT COUNT(*) AS n FROM names'),
    firstEvent: db.prepare('SELECT MIN(block_number) AS n FROM name_events'),
  };
  cache.set(db, s);
  return s;
}

function parseData(v) {
  if (!v) return {};
  try { return JSON.parse(v); } catch { return {}; }
}

// Work out a name's owner and records again from its events.
export function recomputeName(db, name) {
  const s = st(db);
  const evs = s.nameEvents.all(name);
  let cur = null;
  let records = new Map();
  for (const e of evs) {
    const d = parseData(e.data);
    if (e.kind === 'Registered') {
      cur = { owner: e.addr1, registered_block: e.block_number, registered_tx: e.tx_hash, registered_at: e.timestamp, fee: d.fee ?? null, via: d.via ?? null, updated_block: e.block_number };
      records = new Map();
    } else if (!cur) {
      continue;
    } else if (e.kind === 'Transferred') {
      cur.owner = e.addr2;
      cur.updated_block = e.block_number;
      records = new Map();
    } else if (e.kind === 'RecordSet') {
      if (d.value) records.set(d.key, d.value);
      else records.delete(d.key);
      cur.updated_block = e.block_number;
    }
  }
  s.delRecords.run(name);
  if (!cur) {
    s.delName.run(name);
    return;
  }
  s.upsertName.run(name, cur.owner, cur.registered_block, cur.registered_tx, cur.registered_at, cur.fee, cur.via, cur.updated_block);
  for (const [k, v] of records) s.insRecord.run(name, k, v);
}

// Work out an address's primary name again from its events.
export function recomputePrimary(db, address) {
  const s = st(db);
  const e = s.lastPrimaryEvent.get(address);
  if (e && e.kind === 'PrimarySet') s.setPrimary.run(address, e.name, e.block_number);
  else s.delPrimary.run(address);
}

function touchedOf(rows) {
  const names = new Set();
  const addrs = new Set();
  for (const r of rows) {
    names.add(r.name);
    if ((r.kind === 'PrimarySet' || r.kind === 'PrimaryCleared') && r.addr1) addrs.add(r.addr1);
  }
  return { names, addrs };
}

function recomputeTouched(db, { names, addrs }) {
  for (const n of names) recomputeName(db, n);
  for (const a of addrs) recomputePrimary(db, a);
}

/**
 * Write the registry rows of one block (lib/names.mjs readNameEvents, with
 * txHash) and refresh what they touched. Runs inside the caller's
 * transaction. Returns true when any row needs the worker's check.
 */
export function applyNameEvents(db, blockNum, timestamp, rows) {
  if (!rows || rows.length === 0) return false;
  const s = st(db);
  let pending = false;
  for (const r of rows) {
    const trust = r.direct ? 1 : 0;
    if (!trust) pending = true;
    s.insEvent.run(r.txHash, r.logIndex, blockNum, timestamp, r.kind, r.name, r.addr1, r.addr2, JSON.stringify(r.data || {}), trust);
  }
  recomputeTouched(db, touchedOf(rows));
  return pending;
}

/** Undo the registry rows of one block (db.js rollbackBlock). In the caller's transaction. */
export function rollbackNameBlock(db, number) {
  const s = st(db);
  const rows = s.blockTouched.all(number);
  if (rows.length === 0) return;
  s.delBlock.run(number);
  recomputeTouched(db, touchedOf(rows));
}

// ---- names worker (indirect events) -----------------------------------------

export function pendingNameEvents(db, limit = 20) {
  return st(db).pending.all(limit);
}

/** Record the worker's verdict on one indirect event and refresh its state. */
export function settleNameEvent(db, e, ok) {
  const s = st(db);
  db.transaction(() => {
    s.setTrust.run(ok ? 2 : -1, e.tx_hash, e.log_index);
    if (ok) recomputeTouched(db, touchedOf([e]));
  })();
}

// ---- queries ---------------------------------------------------------------

export function primaryNames(db, addresses) {
  const s = st(db);
  const out = new Map();
  for (const a of addresses) {
    const r = s.getPrimary.get(a);
    if (r) out.set(a, r.name);
  }
  return out;
}

export function nameInfo(db, name) {
  const s = st(db);
  const n = s.getName.get(name);
  if (!n) return null;
  const records = {};
  for (const r of s.getRecords.all(name)) records[r.key] = r.value;
  const p = s.getPrimary.get(n.owner);
  return { ...n, records, primary: !!p && p.name === name };
}

export function nameHistory(db, name, limit = 100) {
  return st(db).historyOfName.all(name, limit).map((e) => ({ ...e, data: parseData(e.data) }));
}

export function namesOfAddress(db, address, limit = 100) {
  const s = st(db);
  const p = s.getPrimary.get(address);
  return {
    primary: p ? p.name : null,
    names: s.ownedBy.all(address, limit),
    total: s.ownedCount.get(address).n,
  };
}

export function addressNameHistory(db, address, limit = 50) {
  return st(db).historyOfAddr.all(address, address, limit).map((e) => ({ ...e, data: parseData(e.data) }));
}

export function recentNames(db, limit = 20) {
  return st(db).recent.all(limit);
}

export function namesTotals(db) {
  const s = st(db);
  return { total: s.total.get().n, firstEventBlock: s.firstEvent.get().n ?? null };
}

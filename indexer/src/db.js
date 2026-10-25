// asentum-indexer · SQLite schema, migrations, and query helpers.
//
// milkie · 2026

import Database from 'better-sqlite3';
import { ase1ToHex, addrForms } from './addr-util.mjs';

// Addresses are stored as lowercase 0x hex. The node returns a tx sender in
// ase1 form and the recipient in 0x form, and both were stored as given, so an
// address page (queried in one form) showed only half its history: a wallet
// with 606 sent txs listed its 10 received ones (2026-09-28). New rows are
// normalised here; lookups also match the ase1 form for older rows.
export function normAddr(a) {
  if (!a) return a;
  const s = String(a).toLowerCase();
  if (s.startsWith('ase1')) return ase1ToHex(s) || s;
  return s;
}

// The contract method a tx called, like Etherscan's Method column. Asentum
// call data is UTF-8 JSON {"method": ..., "args": [...]}; a tx with no data is
// a transfer and one with no recipient is a deploy.
export function decodeMethod(input, to) {
  if (!to) return 'deploy';
  if (!input || input === '0x') return 'transfer';
  try {
    const hex = input.startsWith('0x') ? input.slice(2) : input;
    const j = JSON.parse(Buffer.from(hex, 'hex').toString('utf8'));
    if (j && typeof j.method === 'string' && j.method.length <= 64) return j.method;
  } catch { /* not JSON */ }
  return 'call';
}
import { dirname } from 'node:path';
import { mkdirSync } from 'node:fs';

export function openDb(path) {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  // The backfill and repair scripts write while the indexer runs; wait for
  // the other writer instead of failing with SQLITE_BUSY.
  db.pragma('busy_timeout = 10000');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  migrate(db);
  return db;
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS txs (
      hash TEXT PRIMARY KEY,
      block_number INTEGER NOT NULL,
      block_hash TEXT NOT NULL,
      timestamp INTEGER NOT NULL,
      from_addr TEXT NOT NULL,
      to_addr TEXT,
      value TEXT NOT NULL,
      gas_used INTEGER,
      status INTEGER,
      has_input INTEGER NOT NULL DEFAULT 0,
      contract_created TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_txs_block ON txs(block_number DESC);

    CREATE TABLE IF NOT EXISTS address_txs (
      address TEXT NOT NULL,
      tx_hash TEXT NOT NULL,
      block_number INTEGER NOT NULL,
      role TEXT NOT NULL,
      PRIMARY KEY (address, tx_hash, role)
    );
    CREATE INDEX IF NOT EXISTS idx_addr_block ON address_txs(address, block_number DESC);

    CREATE TABLE IF NOT EXISTS blocks (
      number INTEGER PRIMARY KEY,
      hash TEXT NOT NULL,
      proposer TEXT,
      timestamp INTEGER NOT NULL,
      tx_count INTEGER NOT NULL DEFAULT 0,
      gas_used INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_blocks_proposer ON blocks(proposer);

    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
  if (!db.prepare('PRAGMA table_info(txs)').all().some((c) => c.name === 'method')) {
    db.exec('ALTER TABLE txs ADD COLUMN method TEXT');
  }
  if (!db.prepare('PRAGMA table_info(blocks)').all().some((c) => c.name === 'parent_hash')) {
    db.exec('ALTER TABLE blocks ADD COLUMN parent_hash TEXT');
  }

  // Value moved inside a transaction (2026-10-17): native ASE paid out by
  // contracts and ARC-20 token transfers, read from receipt events. A swap
  // used to show only the top-level call, so its payout "didn't show up".
  // kind = 'native' | 'token'; token is null for native and for a token
  // transfer whose token could not be worked out.
  db.exec(`
    CREATE TABLE IF NOT EXISTS transfers (
      tx_hash TEXT NOT NULL,
      log_index INTEGER NOT NULL,
      block_number INTEGER NOT NULL,
      timestamp INTEGER NOT NULL,
      kind TEXT NOT NULL,
      token TEXT,
      from_addr TEXT NOT NULL,
      to_addr TEXT NOT NULL,
      value TEXT NOT NULL,
      PRIMARY KEY (tx_hash, log_index)
    );
    CREATE INDEX IF NOT EXISTS idx_transfers_from ON transfers(from_addr, block_number DESC);
    CREATE INDEX IF NOT EXISTS idx_transfers_to ON transfers(to_addr, block_number DESC);
    CREATE INDEX IF NOT EXISTS idx_transfers_token ON transfers(token, block_number DESC);

    CREATE TABLE IF NOT EXISTS tokens (
      address TEXT PRIMARY KEY,
      is_token INTEGER NOT NULL,
      symbol TEXT,
      name TEXT,
      decimals INTEGER,
      checked_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pools (
      contract TEXT NOT NULL,
      pool_id TEXT NOT NULL,
      token0 TEXT,
      token1 TEXT,
      PRIMARY KEY (contract, pool_id)
    );
  `);
}

export function getMeta(db, key) {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
  return row ? row.value : null;
}

export function setMeta(db, key, value) {
  db.prepare(
    'INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, String(value));
}

export function recordBlock(db, block) {
  const number = parseInt(block.number, 16);
  const proposer = block.miner ? block.miner.toLowerCase() : null;
  const timestamp = parseInt(block.timestamp, 16);
  const txCount = (block.transactions || []).length;
  const gasUsed = block.gasUsed ? parseInt(block.gasUsed, 16) : null;
  const parentHash = block.parentHash ? block.parentHash.toLowerCase() : null;
  db.prepare(`
    INSERT INTO blocks (number, hash, proposer, timestamp, tx_count, gas_used, parent_hash)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(number) DO UPDATE SET
      hash = excluded.hash,
      proposer = excluded.proposer,
      timestamp = excluded.timestamp,
      tx_count = excluded.tx_count,
      gas_used = excluded.gas_used,
      parent_hash = excluded.parent_hash
  `).run(number, block.hash.toLowerCase(), proposer, timestamp, txCount, gasUsed, parentHash);
}

export function blockHashAt(db, number) {
  const row = db.prepare('SELECT hash FROM blocks WHERE number = ?').get(number);
  return row ? row.hash : null;
}

// Remove everything indexed for one block, so it can be indexed again from
// the canonical chain. Used when a block the indexer stored was replaced
// (a rewind like the one after the 306,001 fork left ~160 dead-fork blocks
// in the index, and the real blocks at those heights were never indexed).
// address_txs rows are found through the tx's own addresses, both forms,
// so this stays on primary-key lookups.
export function rollbackBlock(db, number) {
  const txs = db.prepare('SELECT hash, from_addr, to_addr, contract_created FROM txs WHERE block_number = ?').all(number);
  const delAddr = db.prepare('DELETE FROM address_txs WHERE address = ? AND tx_hash = ?');
  const delTransfers = db.prepare('DELETE FROM transfers WHERE tx_hash = ?');
  const trx = db.transaction(() => {
    for (const t of txs) {
      const addrs = new Set();
      for (const a of [t.from_addr, t.to_addr, t.contract_created]) {
        if (!a) continue;
        for (const f of addrForms(a)) addrs.add(f);
      }
      for (const a of addrs) delAddr.run(a, t.hash);
      delTransfers.run(t.hash);
    }
    db.prepare('DELETE FROM txs WHERE block_number = ?').run(number);
    db.prepare('DELETE FROM blocks WHERE number = ?').run(number);
  });
  trx();
  return txs.length;
}

export function blockCount(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM blocks').get().n;
}

// Aggregate proposer activity. Recent window defaults to the last 30 blocks
// (matches the chain's liveness-aware committee filter).
const proposerMemo = new Map();
export function proposerStats(db, recentWindow = 30) {
  const hit = proposerMemo.get(recentWindow);
  if (hit && Date.now() - hit.at < 30 * 1000) return hit.value;
  const value = proposerStatsUncached(db, recentWindow);
  if (proposerMemo.size > 50) proposerMemo.clear();
  proposerMemo.set(recentWindow, { at: Date.now(), value });
  return value;
}

function proposerStatsUncached(db, recentWindow) {
  const headRow = db.prepare('SELECT MAX(number) AS n FROM blocks').get();
  const head = headRow.n || 0;
  const recentFrom = Math.max(0, head - recentWindow + 1);

  const overall = db.prepare(`
    SELECT proposer, COUNT(*) AS blocks
    FROM blocks
    WHERE proposer IS NOT NULL
    GROUP BY proposer
  `).all();

  const recent = db.prepare(`
    SELECT proposer, COUNT(*) AS blocks
    FROM blocks
    WHERE proposer IS NOT NULL AND number >= ?
    GROUP BY proposer
  `).all(recentFrom);

  const overallByAddr = new Map(overall.map((r) => [r.proposer, r.blocks]));
  const recentByAddr = new Map(recent.map((r) => [r.proposer, r.blocks]));

  return {
    head,
    recentWindow,
    recentFrom,
    totalBlocksIndexed: overall.reduce((s, r) => s + r.blocks, 0),
    recentProposerCount: recent.length,
    perValidator: Array.from(overallByAddr.keys()).reduce((acc, addr) => {
      acc[addr] = {
        totalBlocks: overallByAddr.get(addr) || 0,
        recentBlocks: recentByAddr.get(addr) || 0,
      };
      return acc;
    }, {}),
  };
}

export function insertBlockTxs(db, block, receipts, transfers = []) {
  // Atomic. All txs for one block commit in a single SQLite transaction.
  const insertTx = db.prepare(`
    INSERT OR REPLACE INTO txs
      (hash, block_number, block_hash, timestamp, from_addr, to_addr, value, gas_used, status, has_input, contract_created, method)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  // OR REPLACE: a tx indexed in a block that was later replaced, then
  // included again at another height, gets its block number corrected.
  const insertAddrTx = db.prepare(`
    INSERT OR REPLACE INTO address_txs (address, tx_hash, block_number, role)
    VALUES (?, ?, ?, ?)
  `);
  const insertTransfer = db.prepare(`
    INSERT OR REPLACE INTO transfers
      (tx_hash, log_index, block_number, timestamp, kind, token, from_addr, to_addr, value)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const blockNum = parseInt(block.number, 16);
  const timestamp = parseInt(block.timestamp, 16);

  const trx = db.transaction(() => {
    for (const tx of block.transactions || []) {
      const receipt = receipts[tx.hash.toLowerCase()] || null;
      const status = receipt ? parseInt(receipt.status, 16) : null;
      const gasUsed = receipt?.gasUsed ? parseInt(receipt.gasUsed, 16) : null;
      const contractCreated = receipt?.contractAddress
        ? normAddr(receipt.contractAddress)
        : null;
      const fromAddr = normAddr(tx.from);
      const toAddr = tx.to ? normAddr(tx.to) : null;
      const value = BigInt(tx.value || '0x0').toString(10);
      const hasInput = tx.input && tx.input !== '0x' ? 1 : 0;

      insertTx.run(
        tx.hash.toLowerCase(),
        blockNum,
        block.hash.toLowerCase(),
        timestamp,
        fromAddr,
        toAddr,
        value,
        gasUsed,
        status,
        hasInput,
        contractCreated,
        decodeMethod(tx.input, tx.to),
      );

      insertAddrTx.run(fromAddr, tx.hash.toLowerCase(), blockNum, 'from');
      if (toAddr) insertAddrTx.run(toAddr, tx.hash.toLowerCase(), blockNum, 'to');
      if (contractCreated) {
        insertAddrTx.run(contractCreated, tx.hash.toLowerCase(), blockNum, 'created');
      }
    }
    for (const t of transfers) {
      insertTransfer.run(t.txHash, t.logIndex, blockNum, timestamp, t.kind, t.token, t.from, t.to, t.value);
    }
  });
  trx();
}

// Transfers of one already-indexed tx, replacing any stored before (the
// backfill path; the live path writes them with the block).
export function replaceTxTransfers(db, txHash, blockNum, timestamp, transfers) {
  const del = db.prepare('DELETE FROM transfers WHERE tx_hash = ?');
  const ins = db.prepare(`
    INSERT OR REPLACE INTO transfers
      (tx_hash, log_index, block_number, timestamp, kind, token, from_addr, to_addr, value)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  del.run(txHash);
  for (const t of transfers) ins.run(txHash, t.logIndex, blockNum, timestamp, t.kind, t.token, t.from, t.to, t.value);
}

export function getToken(db, address) {
  return db.prepare('SELECT * FROM tokens WHERE address = ?').get(address) || null;
}

export function putToken(db, address, meta) {
  db.prepare(`
    INSERT INTO tokens (address, is_token, symbol, name, decimals, checked_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(address) DO UPDATE SET
      is_token = excluded.is_token, symbol = excluded.symbol, name = excluded.name,
      decimals = excluded.decimals, checked_at = excluded.checked_at
  `).run(address, meta ? 1 : 0, meta?.symbol ?? null, meta?.name ?? null, meta?.decimals ?? null, Date.now());
}

export function getPoolTokens(db, contract, poolId) {
  const row = db.prepare('SELECT token0, token1 FROM pools WHERE contract = ? AND pool_id = ?').get(contract, poolId);
  return row || null;
}

export function putPoolTokens(db, contract, poolId, p) {
  db.prepare('INSERT OR REPLACE INTO pools (contract, pool_id, token0, token1) VALUES (?, ?, ?, ?)')
    .run(contract, poolId, p.token0 ?? null, p.token1 ?? null);
}

// Native ASE and token transfers that touch an address, newest first, with
// the token's symbol and decimals. kind filters to 'native' or 'token'.
export function transfersForAddress(db, address, { page = 1, size = 25, kind = null } = {}) {
  const [a1, a2] = addrForms(address);
  const hex = a1.startsWith('0x') ? a1 : a2;
  const offset = (Math.max(1, page) - 1) * size;
  const kindSql = kind ? 'AND kind = ?' : '';
  const kp = kind ? [kind] : [];
  // Two index range scans joined with UNION, not an OR (which scans).
  const rows = db.prepare(`
    SELECT x.*, tk.symbol, tk.name AS token_name, tk.decimals FROM (
      SELECT * FROM transfers WHERE from_addr = ? ${kindSql}
      UNION
      SELECT * FROM transfers WHERE to_addr = ? ${kindSql}
    ) x
    LEFT JOIN tokens tk ON tk.address = x.token
    ORDER BY x.block_number DESC, x.log_index DESC
    LIMIT ? OFFSET ?
  `).all(hex, ...kp, hex, ...kp, size, offset);
  const total = db.prepare(`
    SELECT COUNT(*) AS n FROM (
      SELECT tx_hash, log_index FROM transfers WHERE from_addr = ? ${kindSql}
      UNION
      SELECT tx_hash, log_index FROM transfers WHERE to_addr = ? ${kindSql}
    )
  `).get(hex, ...kp, hex, ...kp).n;
  return { rows, total, page, size };
}

// Tokens an address has sent or received, with metadata when known (a
// token whose metadata is still being fetched has symbol null).
export function tokensForAddress(db, address, limit = 100) {
  const [a1, a2] = addrForms(address);
  const hex = a1.startsWith('0x') ? a1 : a2;
  return db.prepare(`
    SELECT x.token AS address, tk.symbol, tk.name, tk.decimals FROM (
      SELECT DISTINCT token FROM transfers WHERE from_addr = ? AND token IS NOT NULL
      UNION
      SELECT DISTINCT token FROM transfers WHERE to_addr = ? AND token IS NOT NULL
    ) x LEFT JOIN tokens tk ON tk.address = x.token
    WHERE tk.is_token IS NULL OR tk.is_token = 1
    LIMIT ?
  `).all(hex, hex, limit);
}

export function transfersForTx(db, hash) {
  return db.prepare(`
    SELECT t.*, tk.symbol, tk.name AS token_name, tk.decimals
    FROM transfers t LEFT JOIN tokens tk ON tk.address = t.token
    WHERE t.tx_hash = ? ORDER BY t.log_index
  `).all(String(hash).toLowerCase());
}

export function txsForAddress(db, address, { page = 1, size = 25, role = null } = {}) {
  const [a1, a2] = addrForms(address);
  const offset = (Math.max(1, page) - 1) * size;
  const where = role ? 'WHERE at.address IN (?, ?) AND at.role = ?' : 'WHERE at.address IN (?, ?)';
  const params = role ? [a1, a2, role, size, offset] : [a1, a2, size, offset];

  const rows = db.prepare(`
    SELECT t.*, at.role
    FROM address_txs at
    JOIN txs t ON t.hash = at.tx_hash
    ${where}
    ORDER BY at.block_number DESC, t.hash DESC
    LIMIT ? OFFSET ?
  `).all(...params);

  const totalRow = db.prepare(`
    SELECT COUNT(*) AS n FROM address_txs at ${where}
  `).get(...(role ? [a1, a2, role] : [a1, a2]));

  return { rows, total: totalRow.n, page, size };
}

export function statsForAddress(db, address) {
  const [a1, a2] = addrForms(address);
  const q = db.prepare('SELECT COUNT(*) AS n FROM address_txs WHERE address IN (?, ?) AND role = ?');
  const sent = q.get(a1, a2, 'from').n;
  const received = q.get(a1, a2, 'to').n;
  const created = q.get(a1, a2, 'created').n;
  return { sent, received, contractsCreated: created };
}

export function recentTxs(db, limit = 25) {
  const n = Math.min(100, Math.max(1, limit));
  return db.prepare(`
    SELECT * FROM txs
    ORDER BY block_number DESC, hash DESC
    LIMIT ?
  `).all(n);
}

// Whole-table totals come from stats-worker.js (see there for why); until its
// first pass lands, totalTxs is the rowid high-water mark (cheap, close) and
// the rest read null.
let cachedCounts = null;
export function setCachedCounts(c) { cachedCounts = { ...c, countedAt: Date.now() }; }

function counts(db) {
  if (cachedCounts) return cachedCounts;
  const approx = db.prepare('SELECT MAX(rowid) AS n FROM txs').get().n || 0;
  return { totalTxs: approx, distinctAddresses: null, contractsCreated: null, blocksWithTxs: null, approximate: true };
}

export function globalStats(db) {
  const { totalTxs, distinctAddresses, contractsCreated, blocksWithTxs } = counts(db);
  return { totalTxs, distinctAddresses, contractsCreated, blocksWithTxs };
}

// All deployed contracts: every tx whose receipt yielded a created contract
// address. Detection is dynamic (receipt.contractAddress), so community
// contracts deployed via the IDE show up automatically alongside the
// ecosystem ones. txCount = calls made TO the contract (role='to').
const contractsMemo = { at: 0, rows: null };
export function listContracts(db) {
  if (contractsMemo.rows && Date.now() - contractsMemo.at < 5 * 60 * 1000) return contractsMemo.rows;
  contractsMemo.rows = listContractsUncached(db);
  contractsMemo.at = Date.now();
  return contractsMemo.rows;
}

function listContractsUncached(db) {
  const rows = db.prepare(`
    SELECT contract_created AS address, from_addr AS deployer,
           block_number AS deployBlock, hash AS deployTx, timestamp
    FROM txs
    WHERE contract_created IS NOT NULL
    ORDER BY block_number ASC, hash ASC
  `).all();
  const countStmt = db.prepare(
    "SELECT COUNT(*) AS n FROM address_txs WHERE address = ? AND role = 'to'"
  );
  return rows.map((r) => ({ ...r, txCount: countStmt.get(r.address).n }));
}

export function indexHealth(db) {
  const lastIndexed = parseInt(getMeta(db, 'last_indexed_block') || '-1', 10);
  const { totalTxs, distinctAddresses } = counts(db);
  return { lastIndexedBlock: lastIndexed, totalTxs, distinctAddresses };
}

export function setTxMethod(db, hash, method) {
  db.prepare('UPDATE txs SET method = ? WHERE hash = ?').run(method, hash);
}

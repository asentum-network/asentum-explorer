// asentum-indexer · SQLite schema, migrations, and query helpers.
//
// milkie · 2026

import Database from 'better-sqlite3';
import { ase1ToHex, addrForms } from './addr-util.mjs';
import { migrateNames, applyNameEvents, rollbackNameBlock } from './names-db.js';
import { migrateTokenHolders, markTransfersDirty } from './token-holders-db.js';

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

    -- Deployed contracts, filled from txs by src/contracts-worker.js
    -- (2026-12-06). The Contracts page reads it a page at a time.
    CREATE TABLE IF NOT EXISTS contracts (
      address TEXT PRIMARY KEY,
      deployer TEXT,
      block_number INTEGER NOT NULL,
      tx_hash TEXT NOT NULL,
      timestamp INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_contracts_block ON contracts(block_number DESC, address);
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
  migrateNft(db);
  migrateNames(db);
  migrateTokenHolders(db);
  migrateReceiptsPending(db);
}

// Blocks indexed with receipts missing (2026-11-09). A receipt batch that
// failed (502/504 from the node, a timeout) used to be logged and dropped:
// the block was stored with status NULL on every tx, its transfers, NFT and
// name events were never read, and last_indexed_block moved on, so nothing
// ever looked at it again (~86k txs since block 1,150,000). Now the block is
// still written (indexing never stalls on a receipt), and its number goes on
// this queue in the same transaction. src/receipts-retry.js re-reads the
// missing receipts and writes them the way the live path does; the row is
// deleted once no tx of the block has status NULL. New table, instant.
//
//   missing   txs of the block still without a receipt
//   attempts  retries so far; next_at NULL = gave up (see receipts-retry.js)
function migrateReceiptsPending(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS receipts_pending (
      block_number INTEGER PRIMARY KEY,
      missing INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      next_at INTEGER,
      last_error TEXT,
      added_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_receipts_pending_due ON receipts_pending(next_at) WHERE next_at IS NOT NULL;
  `);
}

// Queue (missing > 0) or clear (missing = 0) one block. Runs inside the
// caller's transaction. A block already queued keeps its attempts.
export function setReceiptsPending(db, blockNum, missing, firstRetryAt = Date.now() + 60_000) {
  if (missing > 0) {
    db.prepare(`
      INSERT INTO receipts_pending (block_number, missing, attempts, next_at, added_at)
      VALUES (?, ?, 0, ?, ?)
      ON CONFLICT(block_number) DO UPDATE SET missing = excluded.missing
    `).run(blockNum, missing, firstRetryAt, Date.now());
  } else {
    db.prepare('DELETE FROM receipts_pending WHERE block_number = ?').run(blockNum);
  }
}

// Txs of one block still without a receipt (idx_txs_block, one block).
export function nullStatusTxs(db, blockNum) {
  return db.prepare('SELECT hash FROM txs WHERE block_number = ? AND status IS NULL').all(blockNum).map((r) => r.hash);
}

// ARC-721 NFTs (2026-10-25). Collections, tokens and their transfers, read
// from Transfer {from, to, tokenId, collection} events (see lib/nft.mjs).
// All new tables, so the migration is instant on the 15 GB index.
//
//   nft_collections  one row per address an ARC-721 Transfer named. is_nft is
//                    NULL until the background worker has asked standard(),
//                    then 1 (ARC-721) or 0; the API shows only is_nft = 1.
//   nft_tokens       current owner per token (burned = 1 after a burn), the
//                    tokenURI and the metadata fields, fetched off the
//                    indexing path (meta_next_at = when to try next).
//   nft_transfers    every Transfer, keyed like transfers (tx, log index).
// Every API query reads through one of the indexes below.
function migrateNft(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS nft_collections (
      address TEXT PRIMARY KEY,
      is_nft INTEGER,
      name TEXT,
      symbol TEXT,
      total_supply TEXT,
      total_minted TEXT,
      max_supply TEXT,
      contract_owner TEXT,
      first_block INTEGER,
      first_tx TEXT,
      preview_image TEXT,
      meta_uri TEXT,
      meta_json TEXT,
      checked_at INTEGER,
      check_next_at INTEGER,
      check_attempts INTEGER NOT NULL DEFAULT 0,
      check_error TEXT,
      supply_stale INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_nft_coll_list ON nft_collections(is_nft, first_block DESC);
    CREATE INDEX IF NOT EXISTS idx_nft_coll_due ON nft_collections(check_next_at) WHERE check_next_at IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_nft_coll_stale ON nft_collections(supply_stale) WHERE supply_stale = 1;

    CREATE TABLE IF NOT EXISTS nft_tokens (
      collection TEXT NOT NULL,
      token_id TEXT NOT NULL,
      id_sort TEXT NOT NULL,
      owner TEXT,
      burned INTEGER NOT NULL DEFAULT 0,
      minted_block INTEGER,
      last_block INTEGER NOT NULL,
      last_log INTEGER NOT NULL,
      last_tx TEXT,
      token_uri TEXT,
      meta_name TEXT,
      meta_description TEXT,
      meta_image TEXT,
      meta_attributes TEXT,
      meta_fetched_at INTEGER,
      meta_error TEXT,
      meta_attempts INTEGER NOT NULL DEFAULT 0,
      meta_next_at INTEGER,
      owner_check INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (collection, token_id)
    );
    CREATE INDEX IF NOT EXISTS idx_nft_tokens_coll ON nft_tokens(collection, burned, id_sort);
    CREATE INDEX IF NOT EXISTS idx_nft_tokens_owner ON nft_tokens(owner, burned, collection, id_sort);
    CREATE INDEX IF NOT EXISTS idx_nft_tokens_meta_due ON nft_tokens(meta_next_at) WHERE meta_next_at IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_nft_tokens_owner_check ON nft_tokens(owner_check) WHERE owner_check = 1;

    CREATE TABLE IF NOT EXISTS nft_transfers (
      tx_hash TEXT NOT NULL,
      log_index INTEGER NOT NULL,
      block_number INTEGER NOT NULL,
      timestamp INTEGER NOT NULL,
      collection TEXT NOT NULL,
      token_id TEXT NOT NULL,
      from_addr TEXT NOT NULL,
      to_addr TEXT NOT NULL,
      direct INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (tx_hash, log_index)
    );
    CREATE INDEX IF NOT EXISTS idx_nft_transfers_token ON nft_transfers(collection, token_id, block_number DESC, log_index DESC);
    CREATE INDEX IF NOT EXISTS idx_nft_transfers_coll ON nft_transfers(collection, block_number DESC, log_index DESC);
    CREATE INDEX IF NOT EXISTS idx_nft_transfers_from ON nft_transfers(from_addr, block_number DESC);
    CREATE INDEX IF NOT EXISTS idx_nft_transfers_to ON nft_transfers(to_addr, block_number DESC);
    CREATE INDEX IF NOT EXISTS idx_nft_transfers_block ON nft_transfers(block_number);
  `);
}

const NFT_ZERO = '0x0000000000000000000000000000000000000000';

// Write the ARC-721 rows of one block (from lib/nft.mjs readNftEvents). Runs
// inside the caller's transaction. Safe to run twice and in any order (the
// backfill can run while the live indexer does): a token's owner only moves
// forward in (block, log index).
export function applyNftEvents(db, blockNum, timestamp, rows) {
  if (!rows || rows.length === 0) return;
  const now = Date.now();
  const s = nftStmts(db);
  for (const r of rows) {
    if (r.type === 'transfer') {
      s.insTransfer.run(r.txHash, r.logIndex, blockNum, timestamp, r.collection, r.tokenId, r.from, r.to, r.direct ? 1 : 0);
      s.insCollection.run(r.collection, blockNum, r.txHash, now);
      s.firstSeen.run(blockNum, r.txHash, r.collection, blockNum);
      if (r.from === NFT_ZERO || r.to === NFT_ZERO) s.supplyStale.run(r.collection);
      const burned = r.to === NFT_ZERO ? 1 : 0;
      s.upsertToken.run(
        r.collection, r.tokenId, r.idSort, r.to, burned,
        r.from === NFT_ZERO ? blockNum : null, blockNum, r.logIndex, r.txHash,
        burned ? null : now, r.direct ? 0 : 1,
      );
      if (r.from === NFT_ZERO) s.minted.run(blockNum, r.collection, r.tokenId, blockNum);
    } else if (r.type === 'uri') {
      s.requeueToken.run(now, r.collection, r.tokenId);
    } else if (r.type === 'baseuri') {
      s.requeueCollection.run(now, r.collection);
    }
  }
}

const nftStmtCache = new WeakMap();
function nftStmts(db) {
  let s = nftStmtCache.get(db);
  if (s) return s;
  s = {
    insTransfer: db.prepare(`
      INSERT OR REPLACE INTO nft_transfers
        (tx_hash, log_index, block_number, timestamp, collection, token_id, from_addr, to_addr, direct)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    insCollection: db.prepare(`
      INSERT OR IGNORE INTO nft_collections (address, first_block, first_tx, check_next_at)
      VALUES (?, ?, ?, ?)
    `),
    firstSeen: db.prepare('UPDATE nft_collections SET first_block = ?, first_tx = ? WHERE address = ? AND first_block > ?'),
    supplyStale: db.prepare('UPDATE nft_collections SET supply_stale = 1 WHERE address = ? AND supply_stale = 0'),
    // The WHERE on the upsert keeps the newest (block, log) owner, so an
    // older transfer written later (backfill) never rolls an owner back.
    upsertToken: db.prepare(`
      INSERT INTO nft_tokens
        (collection, token_id, id_sort, owner, burned, minted_block, last_block, last_log, last_tx, meta_next_at, owner_check)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(collection, token_id) DO UPDATE SET
        owner = excluded.owner,
        burned = excluded.burned,
        last_block = excluded.last_block,
        last_log = excluded.last_log,
        last_tx = excluded.last_tx,
        owner_check = excluded.owner_check
      WHERE excluded.last_block > nft_tokens.last_block
         OR (excluded.last_block = nft_tokens.last_block AND excluded.last_log >= nft_tokens.last_log)
    `),
    minted: db.prepare('UPDATE nft_tokens SET minted_block = ? WHERE collection = ? AND token_id = ? AND (minted_block IS NULL OR minted_block > ?)'),
    requeueToken: db.prepare('UPDATE nft_tokens SET meta_next_at = ?, meta_attempts = 0 WHERE collection = ? AND token_id = ?'),
    requeueCollection: db.prepare('UPDATE nft_tokens SET meta_next_at = ?, meta_attempts = 0 WHERE collection = ? AND burned = 0'),
  };
  nftStmtCache.set(db, s);
  return s;
}

// Undo the NFT rows of one block (rollbackBlock), then put each touched
// token back to its newest remaining transfer, or drop it if none is left.
function rollbackNftBlock(db, number) {
  const touched = db.prepare('SELECT DISTINCT collection, token_id FROM nft_transfers WHERE block_number = ?').all(number);
  if (touched.length === 0) return;
  db.prepare('DELETE FROM nft_transfers WHERE block_number = ?').run(number);
  const latest = db.prepare(`
    SELECT * FROM nft_transfers WHERE collection = ? AND token_id = ?
    ORDER BY block_number DESC, log_index DESC LIMIT 1
  `);
  const del = db.prepare('DELETE FROM nft_tokens WHERE collection = ? AND token_id = ?');
  const set = db.prepare(`
    UPDATE nft_tokens SET owner = ?, burned = ?, last_block = ?, last_log = ?, last_tx = ?, owner_check = ?
    WHERE collection = ? AND token_id = ?
  `);
  for (const t of touched) {
    const l = latest.get(t.collection, t.token_id);
    if (!l) { del.run(t.collection, t.token_id); continue; }
    set.run(l.to_addr, l.to_addr === NFT_ZERO ? 1 : 0, l.block_number, l.log_index, l.tx_hash, l.direct ? 0 : 1, t.collection, t.token_id);
  }
  const stale = db.prepare('UPDATE nft_collections SET supply_stale = 1 WHERE address = ?');
  for (const c of new Set(touched.map((t) => t.collection))) stale.run(c);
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
  const txTokenTransfers = db.prepare("SELECT kind, token, from_addr, to_addr FROM transfers WHERE tx_hash = ? AND kind = 'token'");
  const trx = db.transaction(() => {
    for (const t of txs) {
      // 2026-11-07: the parties of a dropped token transfer get their
      // balance read again (token-holders-db.js).
      markTransfersDirty(db, number, txTokenTransfers.all(t.hash));
      const addrs = new Set();
      for (const a of [t.from_addr, t.to_addr, t.contract_created]) {
        if (!a) continue;
        for (const f of addrForms(a)) addrs.add(f);
      }
      for (const a of addrs) delAddr.run(a, t.hash);
      delTransfers.run(t.hash);
    }
    rollbackNftBlock(db, number);
    rollbackNameBlock(db, number);
    // The block is indexed again from the chain, with its own receipts.
    db.prepare('DELETE FROM receipts_pending WHERE block_number = ?').run(number);
    db.prepare('DELETE FROM contracts WHERE block_number = ?').run(number);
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

export function insertBlockTxs(db, block, receipts, transfers = [], nfts = [], names = []) {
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
    // 2026-11-07: both parties of every token transfer go on the holders
    // queue in the same transaction, so a crash can never index a transfer
    // and forget to re-read its balances.
    markTransfersDirty(db, blockNum, transfers);
    applyNftEvents(db, blockNum, timestamp, nfts);
    applyNameEvents(db, blockNum, timestamp, names);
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
  // 2026-11-07: queue the parties of the rows being replaced and of the new
  // ones for a balance re-read (token-holders-db.js).
  markTransfersDirty(db, blockNum, db.prepare("SELECT kind, token, from_addr, to_addr FROM transfers WHERE tx_hash = ? AND kind = 'token'").all(txHash));
  del.run(txHash);
  for (const t of transfers) ins.run(txHash, t.logIndex, blockNum, timestamp, t.kind, t.token, t.from, t.to, t.value);
  markTransfersDirty(db, blockNum, transfers);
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
// Busy addresses (DEX routers, the faucet, spam targets) have hundreds of
// thousands to millions of rows, and the API runs these queries on the main
// thread: on 5 Dec 2026 one /tokens took 507 s and one /txs 463 s, freezing
// indexing and every other request. So nothing here reads an address's whole
// history any more: lists read only the rows they show, counts stop at
// COUNT_CAP (the API says "capped"), pages stop at MAX_TX_OFFSET, the
// sent/received split is only counted up to SPLIT_CAP rows (role is not in
// the index, so each row is a table read), and the token list comes from the
// most recent TOKEN_SCAN transfers each way.
export const COUNT_CAP = 100_000;
const TOKEN_SCAN = 5_000;
const MAX_TX_OFFSET = 5_000;
const SPLIT_CAP = 10_000;

function cappedCount(db, sql, params) {
  const n = db.prepare(`SELECT COUNT(*) AS n FROM (${sql} LIMIT ${COUNT_CAP + 1})`).get(...params).n;
  return n > COUNT_CAP ? { n: COUNT_CAP, capped: true } : { n, capped: false };
}

export function tokensForAddress(db, address, limit = 100) {
  const [a1, a2] = addrForms(address);
  const hex = a1.startsWith('0x') ? a1 : a2;
  return db.prepare(`
    SELECT x.token AS address, tk.symbol, tk.name, tk.decimals FROM (
      SELECT token FROM (SELECT token FROM transfers WHERE from_addr = ? AND token IS NOT NULL ORDER BY block_number DESC LIMIT ${TOKEN_SCAN})
      UNION
      SELECT token FROM (SELECT token FROM transfers WHERE to_addr = ? AND token IS NOT NULL ORDER BY block_number DESC LIMIT ${TOKEN_SCAN})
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
  if (offset > MAX_TX_OFFSET) return { rows: [], total: 0, totalCapped: true, beyondLimit: true, page, size };
  const need = offset + size;
  const roleSql = role ? 'AND role = ?' : '';
  // Each address form walks idx_addr_block newest first and stops after the
  // rows this page needs; only those are joined to txs and sorted.
  const part = `SELECT * FROM (SELECT tx_hash, block_number, role FROM address_txs WHERE address = ? ${roleSql} ORDER BY block_number DESC LIMIT ?)`;
  const pp = (a) => (role ? [a, role, need] : [a, need]);
  const rows = db.prepare(`
    SELECT t.*, at.role
    FROM (${part} UNION ALL ${part}) at
    JOIN txs t ON t.hash = at.tx_hash
    ORDER BY at.block_number DESC, t.hash DESC
    LIMIT ? OFFSET ?
  `).all(...pp(a1), ...pp(a2), size, offset);
  const total = cappedCount(db, `SELECT 1 FROM address_txs WHERE address IN (?, ?) ${roleSql}`, role ? [a1, a2, role] : [a1, a2]);
  return { rows, total: total.n, totalCapped: total.capped, page, size };
}

export function statsForAddress(db, address) {
  const [a1, a2] = addrForms(address);
  // The total is a covering-index count (cheap); the split by role reads rows.
  const total = cappedCount(db, 'SELECT 1 FROM address_txs WHERE address IN (?, ?)', [a1, a2]);
  if (total.capped || total.n > SPLIT_CAP) {
    return { sent: null, received: null, contractsCreated: null, total: total.n, capped: true };
  }
  const q = db.prepare('SELECT COUNT(*) AS n FROM address_txs WHERE address IN (?, ?) AND role = ?');
  return {
    sent: q.get(a1, a2, 'from').n,
    received: q.get(a1, a2, 'to').n,
    contractsCreated: q.get(a1, a2, 'created').n,
    total: total.n,
    capped: false,
  };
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
// address, so IDE deploys show up next to the ecosystem ones.
//
// 2026-12-06: this used to read every tx (35M) for the deploys and then count
// the calls of every contract (242k of them) in one synchronous request. It
// took 46 min and froze the indexer each time someone opened the page (the
// health bot's "indexer behind"). Now src/contracts-worker.js copies deploys
// into the contracts table in the background, the page is read 25 at a time
// newest first, and only the rows shown are counted, from the address index,
// stopping at CONTRACT_COUNT_CAP.
export const CONTRACT_COUNT_CAP = 10_000;
const MAX_CONTRACT_OFFSET = 10_000;

export function listContracts(db, { page = 1, size = 25 } = {}) {
  const offset = (Math.max(1, page) - 1) * size;
  const total = db.prepare('SELECT COUNT(*) AS n FROM contracts').get().n;
  const progress = {
    low: Number(getMeta(db, 'contracts_low') ?? NaN),
    high: Number(getMeta(db, 'contracts_high') ?? NaN),
  };
  const complete = progress.low === 0;
  const base = { total, page, size, complete, scannedFrom: Number.isFinite(progress.low) ? progress.low : null };
  if (offset > MAX_CONTRACT_OFFSET) return { ...base, contracts: [], beyondLimit: true };
  const rows = db.prepare(`
    SELECT address, deployer, block_number AS deployBlock, tx_hash AS deployTx, timestamp
    FROM contracts ORDER BY block_number DESC, address DESC LIMIT ? OFFSET ?
  `).all(size, offset);
  const count = db.prepare(
    `SELECT COUNT(*) AS n FROM (SELECT 1 FROM address_txs WHERE address IN (?, ?) LIMIT ${CONTRACT_COUNT_CAP + 1})`);
  const contracts = rows.map((r) => {
    const [a1, a2] = addrForms(r.address);
    const n = count.get(a1, a2).n;
    return { ...r, txCount: Math.min(n, CONTRACT_COUNT_CAP), txCountCapped: n > CONTRACT_COUNT_CAP };
  });
  return { ...base, contracts };
}

export function indexHealth(db) {
  const lastIndexed = parseInt(getMeta(db, 'last_indexed_block') || '-1', 10);
  const { totalTxs, distinctAddresses } = counts(db);
  return { lastIndexedBlock: lastIndexed, totalTxs, distinctAddresses };
}

export function setTxMethod(db, hash, method) {
  db.prepare('UPDATE txs SET method = ? WHERE hash = ?').run(method, hash);
}

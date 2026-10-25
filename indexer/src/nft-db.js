// asentum-indexer · ARC-721 queries for the API and the background worker.
// Every query here reads through an index from migrateNft() in db.js; none
// scans a whole table. Addresses are lowercase 0x hex in the tables.
//
// milkie · 2026

const ZERO = '0x0000000000000000000000000000000000000000';
const cache = new WeakMap();
function st(db) {
  let s = cache.get(db);
  if (s) return s;
  const TOKEN_COLS = `t.collection, t.token_id, t.owner, t.burned, t.minted_block, t.last_block, t.last_tx,
    t.token_uri, t.meta_name, t.meta_description, t.meta_image, t.meta_attributes,
    t.meta_fetched_at, t.meta_error, t.meta_next_at`;
  s = {
    collections: db.prepare(`
      SELECT * FROM nft_collections WHERE is_nft = 1
      ORDER BY first_block DESC LIMIT ? OFFSET ?
    `),
    collectionsTotal: db.prepare('SELECT COUNT(*) AS n FROM nft_collections WHERE is_nft = 1'),
    collection: db.prepare('SELECT * FROM nft_collections WHERE address = ?'),
    liveCount: db.prepare('SELECT COUNT(*) AS n FROM nft_tokens WHERE collection = ? AND burned = 0'),
    burnedCount: db.prepare('SELECT COUNT(*) AS n FROM nft_tokens WHERE collection = ? AND burned = 1'),
    holders: db.prepare('SELECT COUNT(DISTINCT owner) AS n FROM nft_tokens WHERE collection = ? AND burned = 0'),
    collectionTokens: db.prepare(`
      SELECT ${TOKEN_COLS} FROM nft_tokens t
      WHERE t.collection = ? AND t.burned = 0
      ORDER BY t.id_sort LIMIT ? OFFSET ?
    `),
    token: db.prepare(`SELECT ${TOKEN_COLS} FROM nft_tokens t WHERE t.collection = ? AND t.token_id = ?`),
    tokenTransfers: db.prepare(`
      SELECT * FROM nft_transfers WHERE collection = ? AND token_id = ?
      ORDER BY block_number DESC, log_index DESC LIMIT ?
    `),
    collectionTransfers: db.prepare(`
      SELECT * FROM nft_transfers WHERE collection = ?
      ORDER BY block_number DESC, log_index DESC LIMIT ? OFFSET ?
    `),
    collectionTransfersTotal: db.prepare('SELECT COUNT(*) AS n FROM nft_transfers WHERE collection = ?'),
    owned: db.prepare(`
      SELECT ${TOKEN_COLS}, c.name AS collection_name, c.symbol AS collection_symbol
      FROM nft_tokens t JOIN nft_collections c ON c.address = t.collection
      WHERE t.owner = ? AND t.burned = 0 AND c.is_nft = 1
      ORDER BY t.collection, t.id_sort LIMIT ? OFFSET ?
    `),
    ownedTotal: db.prepare(`
      SELECT COUNT(*) AS n FROM nft_tokens t JOIN nft_collections c ON c.address = t.collection
      WHERE t.owner = ? AND t.burned = 0 AND c.is_nft = 1
    `),
    addrTransfers: db.prepare(`
      SELECT x.*, c.name AS collection_name, c.symbol AS collection_symbol, tk.meta_name, tk.meta_image FROM (
        SELECT * FROM nft_transfers WHERE from_addr = ?
        UNION
        SELECT * FROM nft_transfers WHERE to_addr = ?
      ) x
      JOIN nft_collections c ON c.address = x.collection AND c.is_nft = 1
      LEFT JOIN nft_tokens tk ON tk.collection = x.collection AND tk.token_id = x.token_id
      ORDER BY x.block_number DESC, x.log_index DESC
      LIMIT ? OFFSET ?
    `),
    addrTransfersTotal: db.prepare(`
      SELECT COUNT(*) AS n FROM (
        SELECT tx_hash, log_index, collection FROM nft_transfers WHERE from_addr = ?
        UNION
        SELECT tx_hash, log_index, collection FROM nft_transfers WHERE to_addr = ?
      ) x JOIN nft_collections c ON c.address = x.collection AND c.is_nft = 1
    `),
    txTransfers: db.prepare(`
      SELECT x.*, c.name AS collection_name, c.symbol AS collection_symbol, tk.meta_name, tk.meta_image
      FROM nft_transfers x
      JOIN nft_collections c ON c.address = x.collection AND c.is_nft = 1
      LEFT JOIN nft_tokens tk ON tk.collection = x.collection AND tk.token_id = x.token_id
      WHERE x.tx_hash = ? ORDER BY x.log_index
    `),

    // Background worker.
    dueCollections: db.prepare('SELECT * FROM nft_collections WHERE check_next_at IS NOT NULL AND check_next_at <= ? ORDER BY check_next_at LIMIT ?'),
    staleCollections: db.prepare('SELECT * FROM nft_collections WHERE supply_stale = 1 AND is_nft = 1 LIMIT ?'),
    dueTokens: db.prepare(`
      SELECT collection, token_id, burned, meta_attempts, token_uri FROM nft_tokens
      WHERE meta_next_at IS NOT NULL AND meta_next_at <= ?
      ORDER BY meta_next_at LIMIT ?
    `),
    ownerChecks: db.prepare('SELECT collection, token_id, owner, burned, last_block, last_log FROM nft_tokens WHERE owner_check = 1 LIMIT ?'),
  };
  cache.set(db, s);
  return s;
}

function paging(page, size) {
  const p = Math.max(1, page | 0);
  const z = Math.min(100, Math.max(1, size | 0));
  return { page: p, size: z, offset: (p - 1) * z };
}

// Counts per collection, kept a minute (a COUNT over one collection's index
// range is cheap, but the list page asks for many at once).
const countMemo = new Map();
export function collectionCounts(db, address) {
  const hit = countMemo.get(address);
  if (hit && Date.now() - hit.at < 60_000) return hit.v;
  const s = st(db);
  const v = {
    tokens: s.liveCount.get(address).n,
    burned: s.burnedCount.get(address).n,
    holders: s.holders.get(address).n,
  };
  if (countMemo.size > 5000) countMemo.clear();
  countMemo.set(address, { at: Date.now(), v });
  return v;
}

export function listCollections(db, page, size) {
  const g = paging(page, size);
  const s = st(db);
  return { ...g, total: s.collectionsTotal.get().n, rows: s.collections.all(g.size, g.offset) };
}

export function getCollection(db, address) {
  return st(db).collection.get(address) || null;
}

export function collectionTokens(db, address, page, size) {
  const g = paging(page, size);
  return { ...g, rows: st(db).collectionTokens.all(address, g.size, g.offset) };
}

export function getToken(db, collection, tokenId) {
  return st(db).token.get(collection, tokenId) || null;
}

export function tokenTransfers(db, collection, tokenId, limit = 100) {
  return st(db).tokenTransfers.all(collection, tokenId, limit);
}

export function collectionTransfers(db, address, page, size) {
  const g = paging(page, size);
  const s = st(db);
  return { ...g, total: s.collectionTransfersTotal.get(address).n, rows: s.collectionTransfers.all(address, g.size, g.offset) };
}

export function nftsOwnedBy(db, owner, page, size) {
  const g = paging(page, size);
  const s = st(db);
  return { ...g, total: s.ownedTotal.get(owner).n, rows: s.owned.all(owner, g.size, g.offset) };
}

export function nftTransfersForAddress(db, address, page, size) {
  const g = paging(page, size);
  const s = st(db);
  return { ...g, total: s.addrTransfersTotal.get(address, address).n, rows: s.addrTransfers.all(address, address, g.size, g.offset) };
}

export function nftTransfersForTx(db, hash) {
  return st(db).txTransfers.all(String(hash).toLowerCase());
}

// ---- worker side -------------------------------------------------------

export function dueCollections(db, now, limit) { return st(db).dueCollections.all(now, limit); }
export function staleCollections(db, limit) { return st(db).staleCollections.all(limit); }
export function dueTokens(db, now, limit) { return st(db).dueTokens.all(now, limit); }
export function ownerChecks(db, limit) { return st(db).ownerChecks.all(limit); }

export function updateCollection(db, address, fields) {
  const keys = Object.keys(fields);
  if (keys.length === 0) return;
  db.prepare(`UPDATE nft_collections SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE address = @address`)
    .run({ ...fields, address });
  countMemo.delete(address);
}

export function updateToken(db, collection, tokenId, fields) {
  const keys = Object.keys(fields);
  if (keys.length === 0) return;
  db.prepare(`UPDATE nft_tokens SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE collection = @collection AND token_id = @token_id`)
    .run({ ...fields, collection, token_id: tokenId });
}

// Tokens of a collection the worker gave up on because the collection was
// not verified yet are picked up again once it is.
export function isNftCollection(db, address) {
  const row = st(db).collection.get(address);
  return row ? row.is_nft : undefined;
}

export { ZERO as NFT_ZERO };

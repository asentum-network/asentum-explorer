// asentum-indexer · Background work for ARC-721, off the indexing path.
//
// The indexing loop only writes what the receipts say (transfers, owners).
// Everything that needs the network happens here, a few items per tick:
//
//   1. Verify new collections: standard() must answer "ARC-721". Until then
//      the API shows nothing of it. Name, symbol, supply and owner are read
//      at the same time.
//   2. Refresh totalSupply / totalMinted after a mint or a burn.
//   3. Re-read ownerOf for tokens moved by an indirect Transfer (one whose
//      collection was not the contract the tx called), so a contract that
//      makes up Transfer events for someone else's collection cannot change
//      the owner the explorer shows.
//   4. Read tokenURI and fetch the metadata JSON (https, or ipfs through the
//      gateway; see safe-fetch.js), with backoff on failure.
//
// A /view that cannot reach the node is retried later and never cached as
// an answer. Errors never reach the indexing loop.
//
// milkie · 2026

import { resolveNftUri, parseNftMetadata, nftAddr, DEFAULT_IPFS_GATEWAY } from '../../lib/nft.mjs';
import { fetchJson } from './safe-fetch.js';
import {
  dueCollections, staleCollections, dueTokens, ownerChecks, updateCollection, updateToken, NFT_ZERO,
} from './nft-db.js';

const TICK_MS = parseInt(process.env.NFT_TICK_MS || '2000', 10);
const META_CONCURRENCY = parseInt(process.env.NFT_META_CONCURRENCY || '4', 10);
const META_PER_TICK = parseInt(process.env.NFT_META_PER_TICK || '8', 10);
const MAX_META_ATTEMPTS = parseInt(process.env.NFT_META_MAX_ATTEMPTS || '8', 10);
const MAX_META_BYTES = parseInt(process.env.NFT_META_MAX_BYTES || String(256 * 1024), 10);
const IPFS_GATEWAY = process.env.IPFS_GATEWAY || DEFAULT_IPFS_GATEWAY;

const str = (v, max = 200) => (typeof v === 'string' ? v.slice(0, max) : v == null ? null : String(v).slice(0, max));
const backoff = (attempts, base, cap) => Math.min(cap, base * 2 ** Math.max(0, attempts - 1));

async function viewOrNull(view, c, m, a = []) {
  try { return { ok: true, value: await view(c, m, a) }; } catch (err) {
    return { ok: false, network: !!err.network || err.name === 'TimeoutError', error: err.message };
  }
}

async function verifyCollection(db, view, c) {
  const now = Date.now();
  const std = await viewOrNull(view, c.address, 'standard');
  if (!std.ok && std.network) {
    const attempts = c.check_attempts + 1;
    updateCollection(db, c.address, { check_attempts: attempts, check_error: std.error, check_next_at: now + backoff(attempts, 15_000, 3_600_000) });
    return;
  }
  if (!std.ok || std.value !== 'ARC-721') {
    updateCollection(db, c.address, { is_nft: 0, checked_at: now, check_next_at: null, check_error: std.ok ? `standard() is ${str(JSON.stringify(std.value), 40)}` : std.error });
    return;
  }
  const fields = await readCollectionFields(view, c.address);
  updateCollection(db, c.address, { is_nft: 1, ...fields, checked_at: now, check_next_at: null, check_attempts: 0, check_error: null, supply_stale: 0 });
  console.log(`[nft] verified ARC-721 collection ${c.address} (${fields.name ?? '?'} / ${fields.symbol ?? '?'})`);
  // Collection-level metadata, for collections that offer contractURI().
  const cu = await viewOrNull(view, c.address, 'contractURI');
  if (cu.ok && typeof cu.value === 'string' && cu.value) {
    try {
      const url = /^data:/i.test(cu.value) ? cu.value : resolveNftUri(cu.value, IPFS_GATEWAY);
      if (url) {
        const meta = parseNftMetadata(await fetchJson(url, { maxBytes: MAX_META_BYTES }));
        if (meta) updateCollection(db, c.address, { meta_uri: str(cu.value, 2048), meta_json: JSON.stringify(meta), ...(meta.image ? { preview_image: meta.image } : {}) });
      }
    } catch { /* optional */ }
  }
}

async function readCollectionFields(view, address) {
  const [name, symbol, supply, minted, max, owner] = await Promise.all(
    ['name', 'symbol', 'totalSupply', 'totalMinted', 'maxSupply', 'owner'].map((m) => viewOrNull(view, address, m)),
  );
  const num = (r) => (r.ok && /^\d{1,80}$/.test(String(r.value)) ? String(r.value) : null);
  return {
    name: name.ok ? str(name.value, 100) : null,
    symbol: symbol.ok ? str(symbol.value, 32) : null,
    total_supply: num(supply),
    total_minted: num(minted),
    max_supply: num(max),
    contract_owner: owner.ok ? nftAddr(String(owner.value)) : null,
  };
}

async function refreshSupply(db, view, c) {
  const fields = await readCollectionFields(view, c.address);
  if (fields.total_supply == null && fields.name == null) return; // node unreachable; stays stale
  const keep = Object.fromEntries(Object.entries(fields).filter(([, v]) => v != null));
  updateCollection(db, c.address, { ...keep, supply_stale: 0 });
}

async function checkOwner(db, view, t) {
  const r = await viewOrNull(view, t.collection, 'ownerOf', [t.token_id]);
  if (!r.ok && r.network) return; // try again next tick
  if (r.ok) {
    const owner = nftAddr(String(r.value));
    if (owner && owner !== t.owner) {
      console.warn(`[nft] ${t.collection} #${t.token_id}: chain says owner ${owner}, events said ${t.owner}; using the chain`);
      updateToken(db, t.collection, t.token_id, { owner, burned: 0, owner_check: 0 });
      return;
    }
    updateToken(db, t.collection, t.token_id, { owner_check: 0 });
    return;
  }
  // ownerOf failed on chain: the token does not exist (burned, or never
  // minted by the collection at all).
  updateToken(db, t.collection, t.token_id, { burned: 1, owner: t.owner === NFT_ZERO ? NFT_ZERO : t.owner, owner_check: 0 });
}

async function fetchTokenMeta(db, view, t, collectionState) {
  const now = Date.now();
  const coll = collectionState(t.collection);
  if (coll === undefined || coll === null) {
    // Not verified yet: look again shortly.
    updateToken(db, t.collection, t.token_id, { meta_next_at: now + 30_000 });
    return;
  }
  if (coll === 0) {
    updateToken(db, t.collection, t.token_id, { meta_next_at: null });
    return;
  }
  const attempts = t.meta_attempts + 1;
  const fail = (msg, retry = true) => updateToken(db, t.collection, t.token_id, {
    meta_error: str(msg, 300),
    meta_attempts: attempts,
    meta_next_at: retry && attempts < MAX_META_ATTEMPTS ? now + backoff(attempts, 60_000, 6 * 3_600_000) : null,
  });

  const r = await viewOrNull(view, t.collection, 'tokenURI', [t.token_id]);
  if (!r.ok) {
    if (r.network) return fail(`tokenURI unreachable: ${r.error}`);
    // A burned token has no tokenURI any more; keep what was fetched before.
    return fail(t.burned ? 'burned' : `tokenURI failed: ${r.error}`, false);
  }
  const uri = typeof r.value === 'string' ? r.value.trim() : '';
  if (!uri) {
    updateToken(db, t.collection, t.token_id, { token_uri: '', meta_error: 'no tokenURI', meta_next_at: null, meta_attempts: attempts });
    return;
  }
  updateToken(db, t.collection, t.token_id, { token_uri: str(uri, 2048) });
  const url = /^data:application\/json/i.test(uri) ? uri : resolveNftUri(uri, IPFS_GATEWAY);
  if (!url) return fail('tokenURI is not https, ipfs or data:application/json', false);
  let meta;
  try {
    meta = parseNftMetadata(await fetchJson(url, { maxBytes: MAX_META_BYTES }));
  } catch (err) {
    return fail(err.message);
  }
  if (!meta) return fail('metadata is not a JSON object', false);
  updateToken(db, t.collection, t.token_id, {
    meta_name: meta.name,
    meta_description: meta.description,
    meta_image: meta.image,
    meta_attributes: meta.attributes.length ? JSON.stringify(meta.attributes) : null,
    meta_fetched_at: now,
    meta_error: null,
    meta_attempts: 0,
    meta_next_at: null,
  });
  if (meta.image) {
    db.prepare('UPDATE nft_collections SET preview_image = ? WHERE address = ? AND preview_image IS NULL').run(meta.image, t.collection);
  }
}

async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const item = items[i++];
      try { await fn(item); } catch (err) { console.error('[nft] worker item failed:', err.message); }
    }
  }));
}

export function startNftWorker({ db, view }) {
  let stopped = false;
  const isNft = db.prepare('SELECT is_nft FROM nft_collections WHERE address = ?');
  const collectionState = (a) => { const r = isNft.get(a); return r ? r.is_nft : undefined; };

  async function tick() {
    const now = Date.now();
    await pool(dueCollections(db, now, 5), 2, (c) => verifyCollection(db, view, c));
    await pool(staleCollections(db, 5), 2, (c) => refreshSupply(db, view, c));
    await pool(ownerChecks(db, 10), 3, (t) => checkOwner(db, view, t));
    await pool(dueTokens(db, now, META_PER_TICK), META_CONCURRENCY, (t) => fetchTokenMeta(db, view, t, collectionState));
  }

  (async () => {
    console.log(`[nft] worker started (ipfs gateway ${IPFS_GATEWAY})`);
    while (!stopped) {
      try { await tick(); } catch (err) { console.error('[nft] tick failed:', err.message); }
      await new Promise((r) => setTimeout(r, TICK_MS));
    }
  })();
  return { stop() { stopped = true; } };
}

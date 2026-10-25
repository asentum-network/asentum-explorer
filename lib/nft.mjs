// asentum-explorer · ARC-721 (NFT) helpers shared by the indexer and the
// explorer pages. Pure: no I/O here.
//
// An ARC-721 collection answers the view standard() with "ARC-721" and emits
//   Transfer       {from, to, tokenId, collection}   (from = zero on mint, to = zero on burn)
//   Approval       {owner, approved, tokenId, collection}
//   ApprovalForAll {owner, operator, approved, collection}
// A Transfer carrying tokenId is ARC-721, one carrying value is ARC-20 and
// one carrying amount is native ASE (see lib/transfers.mjs).
//
// Logs are attributed to the contract the transaction CALLED, not the one
// that emitted the event, so the collection always comes from the event's
// own collection field. That field is only a claim: the indexer checks
// standard() on it before showing anything, and a transfer whose collection
// is not the called contract (a marketplace calling transferFrom, or a
// contract making the claim up) is marked indirect and its token's owner is
// re-read from the chain.
//
// milkie · 2026

import { decodeJsonHex } from './transfers.mjs';

export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

// blake3(name) of the events an ARC-721 collection emits.
export const NFT_TOPICS = {
  Transfer: '0x81d0fb6aba18eb38f50c7301578cf6521aa9b049f0cd2ce926ffb8f51653727b',
  Approval: '0x7537b2c29d16344e2efa786a6f803e028b1ff871f7fc97afdb60001400a06cdc',
  ApprovalForAll: '0x6771a92682cc5f58589eab262a2723696a5bb719df0fd028f96bc2249cbb8928',
  TokenURISet: '0x2eed47b6165418e7fd81fa9be0169628d0db7e10dd62051cb6a91e36feed77b5',
  BaseURISet: '0x1bc236b9bcdc0935733d0fade7efe2461b3e52e31875ebaf22dbd2be9b6a8d95',
  MetadataFrozen: '0xb54f8830c376937f6a5c159d27cb308cbd5d48be6740acc626adc82d3b695da1',
  OwnershipTransferred: '0x527e489362c9451989cb8aed3652616d70d25f1d10047e4c2f8fda8c8e8c62f0',
};
const TOPIC_NAMES = Object.fromEntries(Object.entries(NFT_TOPICS).map(([k, v]) => [v, k]));

// Token ids are whole numbers, as decimal strings (the reference contract
// allows up to 30 digits).
const TOKEN_ID = /^[0-9]{1,78}$/;

// ---- addresses (ase1 or 0x in, lowercase 0x out) -------------------------

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
function polymod(values) {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i];
  }
  return chk;
}
function ase1ToHexAddr(s) {
  if (s.length !== 42 || !s.startsWith('ase1')) return null;
  const data = [];
  for (const c of s.slice(4)) {
    const v = CHARSET.indexOf(c);
    if (v < 0) return null;
    data.push(v);
  }
  if (polymod([3, 3, 3, 0, 1, 19, 5].concat(data)) !== 1) return null;
  let acc = 0;
  let bits = 0;
  let hex = '0x';
  for (const v of data.slice(0, -6)) {
    acc = (acc << 5) | v;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      hex += ((acc >>> bits) & 0xff).toString(16).padStart(2, '0');
    }
  }
  return hex.length === 42 ? hex : null;
}

/** Lowercase 0x form of an ase1 or 0x address, or null. */
export function nftAddr(a) {
  if (typeof a !== 'string') return null;
  const s = a.trim().toLowerCase();
  if (/^0x[0-9a-f]{40}$/.test(s)) return s;
  if (s.startsWith('ase1')) return ase1ToHexAddr(s);
  return null;
}

/** Canonical token id string ("007" -> "7"), or null. */
export function tokenIdStr(v) {
  const s = typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? String(v) : typeof v === 'string' ? v.trim() : '';
  if (!TOKEN_ID.test(s)) return null;
  return s.replace(/^0+(?=\d)/, '');
}

/** Sort key for a token id: numeric order as a fixed-width string. */
export function tokenSortKey(id) {
  return String(id).padStart(80, '0');
}

/** True when an event payload is an ARC-721 Transfer (tokenId, no value/amount). */
export function isNftTransferData(d) {
  return !!d && typeof d === 'object' && !Array.isArray(d)
    && d.tokenId != null && d.value === undefined && d.amount === undefined;
}

function nftEventRow(name, d, logIndex, calledHex) {
  if (name === 'Transfer') {
    if (!isNftTransferData(d)) return null;
    const from = nftAddr(d.from);
    const to = nftAddr(d.to);
    const tokenId = tokenIdStr(d.tokenId);
    // The collection field is what the standard requires. Without it, fall
    // back to the called contract (a pre-standard collection); standard()
    // still has to confirm it.
    const collection = nftAddr(d.collection) || calledHex;
    if (!from || !to || !tokenId || !collection || from === to && from === ZERO_ADDRESS) return null;
    return { type: 'transfer', logIndex, collection, tokenId, from, to, direct: collection === calledHex ? 1 : 0 };
  }
  // Metadata changes (reference contract: owner-only, called directly).
  if (name === 'TokenURISet' && calledHex) {
    const tokenId = tokenIdStr(d?.tokenId);
    return tokenId ? { type: 'uri', logIndex, collection: calledHex, tokenId } : null;
  }
  if (name === 'BaseURISet' && calledHex) return { type: 'baseuri', logIndex, collection: calledHex };
  return null;
}

/**
 * ARC-721 rows of one transaction from its eth_getTransactionReceipt-shaped
 * receipt (logs[] with topics and hex JSON data). Failed transactions emit
 * nothing.
 *   [{ type: 'transfer', logIndex, collection, tokenId, from, to, direct }
 *    | { type: 'uri', logIndex, collection, tokenId }
 *    | { type: 'baseuri', logIndex, collection }]
 */
export function readNftEvents(tx, receipt) {
  if (!receipt || !Array.isArray(receipt.logs)) return [];
  if (receipt.status != null && parseInt(receipt.status, 16) === 0) return [];
  const calledHex = nftAddr(tx?.to) || nftAddr(receipt.to) || null;
  const out = [];
  receipt.logs.forEach((log, i) => {
    const name = TOPIC_NAMES[String(log.topics?.[0] || '').toLowerCase()];
    if (name !== 'Transfer' && name !== 'TokenURISet' && name !== 'BaseURISet') return;
    const d = decodeJsonHex(log.data);
    const logIndex = log.logIndex != null ? parseInt(log.logIndex, 16) : i;
    const row = nftEventRow(name, d, logIndex, calledHex);
    if (row) out.push(row);
  });
  return out;
}

/**
 * The same, from a receipt of the node's GET /block/:n/receipts (events as
 * {name, data} with data already parsed). firstLogIndex is the number of
 * events in the block's earlier receipts, which is how the node numbers
 * logIndex for eth_getTransactionReceipt.
 */
export function readNftEventsNative(receipt, firstLogIndex = 0) {
  if (!receipt || receipt.success === false || !Array.isArray(receipt.events)) return [];
  const calledHex = receipt.kind === 'call' ? nftAddr(receipt.recipient) : null;
  const out = [];
  receipt.events.forEach((ev, i) => {
    let d = ev?.data;
    if (typeof d === 'string') { try { d = JSON.parse(d); } catch { return; } }
    const row = nftEventRow(ev?.name, d, firstLogIndex + i, calledHex);
    if (row) out.push(row);
  });
  return out;
}

// ---- URIs ----------------------------------------------------------------

export const DEFAULT_IPFS_GATEWAY = 'https://ipfs.io/ipfs/';

/**
 * A metadata or image URI as an https URL to fetch or show, or null.
 * https:// is kept, ipfs:// (and ipfs://ipfs/) goes through the gateway,
 * a bare /ipfs/<cid> path too. Everything else (http, data:, javascript:,
 * ar://, relative paths) is refused.
 */
export function resolveNftUri(uri, gateway = DEFAULT_IPFS_GATEWAY) {
  if (typeof uri !== 'string') return null;
  const s = uri.trim();
  if (!s || s.length > 2048) return null;
  const gw = gateway.endsWith('/') ? gateway : `${gateway}/`;
  if (/^ipfs:\/\//i.test(s)) {
    const path = s.slice(7).replace(/^ipfs\//i, '').replace(/^\/+/, '');
    if (!path || !/^[A-Za-z0-9][A-Za-z0-9._~\-/%?=&]*$/.test(path)) return null;
    return gw + path;
  }
  if (/^https:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      if (u.protocol !== 'https:' || u.username || u.password) return null;
      return u.toString();
    } catch { return null; }
  }
  return null;
}

/** An image URL that is safe to put in <img src>: http(s) only, ipfs resolved. */
export function safeImageUrl(uri, gateway = DEFAULT_IPFS_GATEWAY) {
  if (typeof uri !== 'string') return null;
  const s = uri.trim();
  if (/^http:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      return u.protocol === 'http:' && !u.username && !u.password ? u.toString() : null;
    } catch { return null; }
  }
  return resolveNftUri(s, gateway);
}

function cleanText(v, max) {
  if (typeof v === 'number' || typeof v === 'boolean') v = String(v);
  if (typeof v !== 'string') return null;
  // Drop control characters except newlines and tabs.
  const t = v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  return t ? t.slice(0, max) : null;
}

/**
 * The fields of an NFT metadata JSON the explorer keeps, cleaned:
 *   { name, description, image, attributes: [{ trait_type, value, display_type? }] }
 * image is kept as written (resolved for display later); only https, http
 * and ipfs image URIs are kept at all.
 */
export function parseNftMetadata(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
  const name = cleanText(json.name, 200);
  const description = cleanText(json.description, 5000);
  let image = null;
  for (const k of ['image', 'image_url', 'imageUrl']) {
    const v = typeof json[k] === 'string' ? json[k].trim() : '';
    if (v && v.length <= 2048 && /^(https?|ipfs):\/\//i.test(v)) { image = v; break; }
  }
  const attributes = [];
  if (Array.isArray(json.attributes)) {
    for (const a of json.attributes.slice(0, 100)) {
      if (!a || typeof a !== 'object') continue;
      const trait = cleanText(a.trait_type ?? a.name ?? a.key, 100);
      const value = cleanText(a.value, 200);
      if (value == null) continue;
      const row = { trait_type: trait, value };
      const dt = cleanText(a.display_type, 40);
      if (dt) row.display_type = dt;
      attributes.push(row);
    }
  }
  return { name, description, image, attributes };
}

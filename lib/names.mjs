// asentum-explorer · Native @usernames (the NameRegistry system contract on
// ase1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqty736ey). Shared by the indexer and the
// explorer pages. Pure: no I/O here.
//
// A name is a pointer to an address; the address stays the account. Names
// are shown as @name, with the ase1 address next to them or a click away.
// The registry exists from the names flag day (block 1,200,000 on chain
// 1423). Before that every lookup answers { active: false }, and a node older
// than 0.9.0 answers 404: both mean "no names", and nothing is shown.
//
// The registry emits
//   Registered       { name, owner, fee, via }      via = 'fee' | 'registrar'
//   Transferred      { name, from, to }             clears the name's records
//   PrimarySet       { address, name }
//   PrimaryCleared   { address, name }
//   RecordSet        { name, key, value }           value '' removes the key
//   ReservedReleased { name, to }
//   ReservedAdded    { name }
//   ReservedRemoved  { name }
// Logs are attributed to the contract the transaction CALLED. A transaction
// sent straight to the registry can only carry the registry's own events (it
// calls no other contract), so those are trusted as they are. The same event
// names in a transaction sent to any other contract are only a claim, which
// the indexer checks against the registry's views before using it.
//
// milkie · 2026

import { nftAddr } from './nft.mjs';

export const NAME_REGISTRY_ASE1 = 'ase1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqty736ey';
// Internal only (indexer queries, /view calls). Never shown.
export const NAME_REGISTRY_HEX = '0x000000000000000000000000000000000000000b';

// The names flag day on chain 1423 (FLAGDAY_090_FROM). The node reports the
// real height as activatesAt; this is the fallback for the countdown.
export const NAMES_ACTIVATION_BLOCK = 1_200_000;

// blake3(name) of the registry's events (topics[0] of their logs).
export const NAME_TOPICS = {
  Registered: '0x92aeebc3bc792ef367722d5bd4d302afe47f7b61e4b9f3916f92f7cf59391fac',
  Transferred: '0x439987717eb8fa9cc6f7ed22b21badec33d58c5d2cc8caf9038a7fcee0b75620',
  PrimarySet: '0x71abb6b4aea9ffa278bfbd7d0af9798e729ffff14f0824eb9c70ffd3f09fc521',
  PrimaryCleared: '0x9939d507cab74c47996013b70e8cdbc14e50dee70bd9b4d7348866ec6a1b9b99',
  RecordSet: '0x62ab39b6fabf3708826dd291e38fb1fa53e4bff9184a1b2b14d5081c9491722d',
  ReservedReleased: '0xf3874559adfaf76be09ed564887c1caf4b412d4ce882023bcdf0fbde1692cb36',
  ReservedAdded: '0xf9dcb8a9e58f3e14c651e65ae17d45a4bb5b28fbd6ea7734251dc9eeadf727f4',
  ReservedRemoved: '0xe532199b086320e7902257c230f081c2343767c54d9cd1a8dfdddd21f7c696af',
};
const TOPIC_TO_NAME = Object.fromEntries(Object.entries(NAME_TOPICS).map(([k, v]) => [v, k]));

// ---- fees and rules (mirror chain/name-registry.ts) -----------------------

const ONE_ASE = 10n ** 18n;
export const NAME_FEES_ASE = { 3: 500, 4: 100, 5: 50, long: 10 };
export const NAME_CAP_PER_WINDOW = 5;
export const NAME_CAP_WINDOW_BLOCKS = 43_200;
export const NAME_RECORD_KEYS = ['avatar', 'x', 'url', 'description'];

/** Registration fee in wei for a valid, lowercase name. */
export function nameFeeWei(name) {
  const n = String(name || '').length;
  const ase = n === 3 ? NAME_FEES_ASE[3] : n === 4 ? NAME_FEES_ASE[4] : n === 5 ? NAME_FEES_ASE[5] : NAME_FEES_ASE.long;
  return BigInt(ase) * ONE_ASE;
}

/**
 * The contract's name rules, for instant feedback while typing. The chain's
 * isAvailable() is still the answer that counts.
 *   { ok: true, name } | { ok: false, reason }
 */
export function checkName(raw) {
  if (typeof raw !== 'string') return { ok: false, reason: 'name must be a string' };
  let s = raw.trim();
  if (s.charAt(0) === '@') s = s.slice(1);
  if (!/^[\x21-\x7e]*$/.test(s)) return { ok: false, reason: 'only ASCII letters, digits and hyphens' };
  s = s.toLowerCase();
  if (s.length < 3 || s.length > 24) return { ok: false, reason: 'names are 3 to 24 characters' };
  if (!/^[a-z0-9][a-z0-9-]{1,22}[a-z0-9]$/.test(s)) return { ok: false, reason: 'only a-z, 0-9 and hyphens, not starting or ending with a hyphen' };
  if (s.includes('--')) return { ok: false, reason: 'no double hyphens' };
  if (s.startsWith('0x') || s.startsWith('ase1')) return { ok: false, reason: 'names cannot look like an address' };
  return { ok: true, name: s };
}

/** Lowercase name or null. Accepts a leading @. */
export function normalizeName(raw) {
  const v = checkName(raw);
  return v.ok ? v.name : null;
}

// ---- events ---------------------------------------------------------------

function str(v, max) {
  if (typeof v !== 'string') return null;
  return v.slice(0, max);
}

/**
 * One registry event as an index row, or null when it is malformed.
 *   { kind, name, addr1, addr2, data }
 * addr1 / addr2 are the addresses the event is about (lowercase 0x), so an
 * address page can find it: Registered owner; Transferred from, to;
 * PrimarySet / PrimaryCleared address; ReservedReleased to.
 */
export function nameEventRow(kind, d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
  const name = normalizeName(typeof d.name === 'string' ? d.name : '');
  if (!name) return null;
  switch (kind) {
    case 'Registered': {
      const owner = nftAddr(d.owner);
      if (!owner) return null;
      const fee = typeof d.fee === 'string' && /^\d{1,40}$/.test(d.fee) ? d.fee : '0';
      const via = d.via === 'registrar' ? 'registrar' : 'fee';
      return { kind, name, addr1: owner, addr2: null, data: { fee, via } };
    }
    case 'Transferred': {
      const from = nftAddr(d.from);
      const to = nftAddr(d.to);
      if (!from || !to) return null;
      return { kind, name, addr1: from, addr2: to, data: {} };
    }
    case 'PrimarySet':
    case 'PrimaryCleared': {
      const a = nftAddr(d.address);
      if (!a) return null;
      return { kind, name, addr1: a, addr2: null, data: {} };
    }
    case 'RecordSet': {
      if (!NAME_RECORD_KEYS.includes(d.key)) return null;
      const value = str(d.value == null ? '' : d.value, 300);
      if (value == null) return null;
      return { kind, name, addr1: null, addr2: null, data: { key: d.key, value } };
    }
    case 'ReservedReleased': {
      const to = nftAddr(d.to);
      if (!to) return null;
      return { kind, name, addr1: to, addr2: null, data: {} };
    }
    case 'ReservedAdded':
    case 'ReservedRemoved':
      return { kind, name, addr1: null, addr2: null, data: {} };
    default:
      return null;
  }
}

function hexToText(hex) {
  if (typeof hex !== 'string') return null;
  const h = hex.startsWith('0x') ? hex.slice(2) : hex;
  if (h.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(h)) return null;
  const bytes = new Uint8Array(h.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(h.substr(i * 2, 2), 16);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return null; }
}

function jsonOf(v) {
  if (v && typeof v === 'object') return v;
  if (typeof v !== 'string') return null;
  try { return JSON.parse(v); } catch { return null; }
}

/**
 * Registry rows of one transaction from its eth_getTransactionReceipt-shaped
 * receipt. Failed transactions emit nothing. direct = 1 when the transaction
 * called the registry itself.
 *   [{ kind, name, addr1, addr2, data, logIndex, direct }]
 */
export function readNameEvents(tx, receipt) {
  if (!receipt || !Array.isArray(receipt.logs)) return [];
  if (receipt.status != null && parseInt(receipt.status, 16) === 0) return [];
  const called = nftAddr(tx?.to) || nftAddr(receipt.to) || null;
  const direct = called === NAME_REGISTRY_HEX ? 1 : 0;
  const out = [];
  receipt.logs.forEach((log, i) => {
    const kind = TOPIC_TO_NAME[String(log.topics?.[0] || '').toLowerCase()];
    if (!kind) return;
    const row = nameEventRow(kind, jsonOf(hexToText(log.data)));
    if (!row) return;
    const logIndex = log.logIndex != null ? parseInt(log.logIndex, 16) : i;
    out.push({ ...row, logIndex, direct });
  });
  return out;
}

/**
 * The same from a receipt of the node's GET /block/:n/receipts (events as
 * {name, data}). firstLogIndex numbers the logs like eth_getTransactionReceipt.
 */
export function readNameEventsNative(receipt, firstLogIndex = 0) {
  if (!receipt || receipt.success === false || !Array.isArray(receipt.events)) return [];
  const called = receipt.kind === 'call' ? nftAddr(receipt.recipient) : null;
  const direct = called === NAME_REGISTRY_HEX ? 1 : 0;
  const out = [];
  receipt.events.forEach((ev, i) => {
    if (!Object.prototype.hasOwnProperty.call(NAME_TOPICS, ev?.name)) return;
    const row = nameEventRow(ev.name, jsonOf(ev.data));
    if (row) out.push({ ...row, logIndex: firstLogIndex + i, direct });
  });
  return out;
}

// ---- display --------------------------------------------------------------

/**
 * A record value as something safe to show or link. Records are printable
 * ASCII on chain, but they are written by the name's owner, so they are
 * still shown as plain text and links are only made from https:// URLs.
 */
export function recordLink(key, value) {
  if (typeof value !== 'string' || !value) return null;
  if (key === 'x' && /^[A-Za-z0-9_]{1,15}$/.test(value)) return `https://x.com/${value}`;
  if (key === 'url' && /^https:\/\//i.test(value)) {
    try {
      const u = new URL(value);
      return u.protocol === 'https:' && !u.username && !u.password ? u.toString() : null;
    } catch { return null; }
  }
  return null;
}

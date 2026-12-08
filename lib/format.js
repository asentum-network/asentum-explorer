// asentum-explorer · Formatting helpers. wei to ASE, hex to number,
// timestamps to relative strings, identifier shape detection.
//
// milkie · 2026

const ONE_ASE = 10n ** 18n;

export function hexToBigInt(hex) {
  if (hex == null) return 0n;
  if (typeof hex === 'bigint') return hex;
  if (typeof hex === 'number') return BigInt(hex);
  if (typeof hex !== 'string') return 0n;
  return BigInt(hex);
}

export function hexToNumber(hex) {
  if (hex == null) return 0;
  if (typeof hex === 'number') return hex;
  return parseInt(hex, 16);
}

export function formatAse(wei, maxFrac = 4) {
  const n = hexToBigInt(wei);
  const whole = n / ONE_ASE;
  const frac = n % ONE_ASE;
  if (frac === 0n) return whole.toLocaleString();
  let fracStr = frac.toString().padStart(18, '0').slice(0, maxFrac).replace(/0+$/, '');
  if (!fracStr) return whole.toLocaleString();
  return `${whole.toLocaleString()}.${fracStr}`;
}

// Wei to ASE rounded half-up to `decimals` places, thousands separated and
// zero-padded: 271008946118269780427498 -> "271,008.95".
export function formatAseFixed(wei, decimals = 2) {
  const n = hexToBigInt(wei);
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const scale = 10n ** BigInt(18 - decimals);
  const rounded = (abs + scale / 2n) / scale;
  const unit = 10n ** BigInt(decimals);
  const whole = (rounded / unit).toLocaleString('en-US');
  const frac = decimals > 0 ? '.' + (rounded % unit).toString().padStart(decimals, '0') : '';
  return `${neg ? '-' : ''}${whole}${frac}`;
}

// Exact wei amount in ASE with every significant decimal, for tooltips.
export function formatAseExact(wei) {
  const n = hexToBigInt(wei);
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const whole = (abs / ONE_ASE).toLocaleString('en-US');
  const frac = (abs % ONE_ASE).toString().padStart(18, '0').replace(/0+$/, '');
  return `${neg ? '-' : ''}${whole}${frac ? '.' + frac : ''}`;
}

export function formatGwei(wei) {
  const n = hexToBigInt(wei);
  const gwei = n / 1_000_000_000n;
  const remainder = n % 1_000_000_000n;
  if (remainder === 0n) return gwei.toString();
  return `${gwei}.${remainder.toString().padStart(9, '0').replace(/0+$/, '')}`;
}

export function shortHash(h, head = 6, tail = 4) {
  if (!h) return '';
  if (h.length <= head + tail + 2) return h;
  return `${h.slice(0, head)}…${h.slice(-tail)}`;
}

export function isHash(s) { return typeof s === 'string' && /^0x[0-9a-fA-F]{64}$/.test(s); }
export function isAddress(s) { return typeof s === 'string' && /^0x[0-9a-fA-F]{40}$/.test(s); }
export function isBlockNumber(s) { return typeof s === 'string' && /^\d+$/.test(s); }

// Normalize any block/tx timestamp to an epoch-milliseconds number.
// The Asentum node emits block.timestamp in MILLISECONDS (13-digit, e.g.
// 1784985046000), NOT Ethereum's seconds convention, so callers were doing
// `Date.now()/1000 - ms`, going hugely negative, and every row rendered as
// "just now". We accept either shape: hex strings (RPC, e.g. "0x19f9…") and
// plain numbers (indexer). Anything below 1e11 is treated as unix SECONDS
// (legacy / non-Asentum sources) and scaled up; at/above is already ms.
function toEpochMs(ts) {
  if (ts == null || ts === '') return NaN;
  const n = typeof ts === 'string' ? parseInt(ts, 16) : Number(ts);
  if (!Number.isFinite(n) || n <= 0) return NaN;
  return n < 1e11 ? n * 1000 : n;
}

// Offset (ms) between the server clock and this browser's clock, learned
// from the Date header of same-origin responses. A browser clock running
// behind the validators made every block look like it came from the future,
// and those all rendered as "just now".
let clockOffsetMs = 0;

export function noteServerDate(dateHeader) {
  if (!dateHeader) return;
  const server = Date.parse(dateHeader);
  if (!Number.isFinite(server)) return;
  const off = server - Date.now();
  // The header has one second resolution; ignore differences inside that.
  clockOffsetMs = Math.abs(off) > 1500 ? off : 0;
}

export function nowMs() {
  return Date.now() + clockOffsetMs;
}

export function relativeTime(ts, now = nowMs()) {
  const ms = toEpochMs(ts);
  if (!ms) return '';
  const diff = Math.max(0, Math.floor((now - ms) / 1000));
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) {
    const m = Math.floor(diff / 60);
    const s = diff % 60;
    return m < 10 && s ? `${m}m ${s}s ago` : `${m}m ago`;
  }
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

export function absTime(ts) {
  const ms = toEpochMs(ts);
  if (!ms) return '';
  return new Date(ms).toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC');
}

// bech32 ase1 encoder (self-contained, BIP-173) for rendering 20-byte hex
// addresses coming from RPC endpoints that still return hex (e.g. /consensus/state)
const BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const BECH32_GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function bech32Polymod(values) {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= BECH32_GEN[i];
  }
  return chk;
}
function bech32HrpExpand(hrp) {
  const ret = [];
  for (let i = 0; i < hrp.length; i++) ret.push(hrp.charCodeAt(i) >>> 5);
  ret.push(0);
  for (let i = 0; i < hrp.length; i++) ret.push(hrp.charCodeAt(i) & 31);
  return ret;
}
function bech32Checksum(hrp, data) {
  const values = bech32HrpExpand(hrp).concat(data).concat([0,0,0,0,0,0]);
  const mod = bech32Polymod(values) ^ 1;
  const ret = [];
  for (let p = 0; p < 6; p++) ret.push((mod >>> (5 * (5 - p))) & 31);
  return ret;
}
function convertBits(data, fromBits, toBits, pad) {
  let acc = 0, bits = 0;
  const ret = [];
  const maxv = (1 << toBits) - 1;
  for (const value of data) {
    if (value < 0 || (value >>> fromBits) !== 0) return null;
    acc = (acc << fromBits) | value;
    bits += fromBits;
    while (bits >= toBits) { bits -= toBits; ret.push((acc >>> bits) & maxv); }
  }
  if (pad) { if (bits > 0) ret.push((acc << (toBits - bits)) & maxv); }
  else if (bits >= fromBits || ((acc << (toBits - bits)) & maxv)) return null;
  return ret;
}
export function hexToAse1(hex) {
  if (typeof hex !== "string") return hex;
  const clean = hex.startsWith("0x") || hex.startsWith("0X") ? hex.slice(2) : hex;
  if (!/^[0-9a-fA-F]{40}$/.test(clean)) return hex;
  const bytes = [];
  for (let i = 0; i < clean.length; i += 2) bytes.push(parseInt(clean.substring(i, i + 2), 16));
  const converted = convertBits(bytes, 8, 5, true);
  if (!converted) return hex;
  const combined = converted.concat(bech32Checksum("ase", converted));
  return "ase1" + combined.map((c) => BECH32_CHARSET.charAt(c)).join("");
}

// Public name for the ase1 encoder. Takes a 0x-prefixed 20-byte hex string and
// returns the canonical ase1... bech32 form. Cross-checked against the live
// chain: 0x72f14d1509758fEb87fDeb875d7255871D0329D3 encodes to
// ase1wtc569gfwk87hplaawr46uj4suwsx2wndgf8ue. Identical to hexToAse1 above.
export function hexToBech32(hex0x) {
  return hexToAse1(hex0x);
}

// Known system / precompile contracts. These live at low, all-zero-prefix
// addresses. They are shown by name with their ase1 form underneath; users
// never see the hex form of any address.
const SYSTEM_ADDRESSES = {
  "0x0000000000000000000000000000000000000001": "Staking contract",
  "0x0000000000000000000000000000000000000003": "Governance contract",
  "0x0000000000000000000000000000000000000006": "Cron registry",
  "0x0000000000000000000000000000000000000008": "Vault",
  "0x0000000000000000000000000000000000000009": "Worker registry",
  "0x000000000000000000000000000000000000000b": "Name registry",
};

// Friendly name for a system contract (accepts 0x or ase1), or null.
export function systemName(addr) {
  const hex = toHexAddress(addr);
  return hex ? SYSTEM_ADDRESSES[hex] || null : null;
}

// Display-layer address normalizer. Any 20-byte address (0x hex or ase1) is
// returned in canonical lowercase ase1 form, including system contracts.
// Anything else (null, empty, wrong length) is returned untouched so callers
// can safely wrap any value.
export function formatAddress(addr) {
  if (typeof addr !== "string") return addr;
  if (/^0x[0-9a-fA-F]{40}$/.test(addr)) return hexToAse1(addr.toLowerCase());
  if (/^ase1/i.test(addr)) return addr.toLowerCase();
  return addr;
}

// Canonical ase1 for any accepted address form, or null when it is not a
// valid address (bad checksum, wrong length).
export function toAse1(addr) {
  const hex = toHexAddress(typeof addr === "string" ? addr.trim() : addr);
  return hex ? hexToAse1(hex) : null;
}

// Explorer route for an address. Always the ase1 form.
export function addressPath(addr) {
  return `/address/${toAse1(addr) || formatAddress(addr) || ""}`;
}

// Name for system contracts, otherwise the ase1 form shortened.
export function addressLabel(addr, head = 10, tail = 6) {
  return systemName(addr) || shortHash(formatAddress(addr), head, tail);
}

// Rewrite any 0x + 40-hex address inside free text (error messages from the
// node or indexer) to ase1, so no hex address ever reaches the screen.
export function scrubAddresses(text) {
  if (typeof text !== "string") return text;
  return text.replace(/0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g, (m) => hexToAse1(m.toLowerCase()));
}

// Deep-copy a JSON-ish value, rewriting every 0x + 40-hex string (an address)
// to ase1. Used for raw/JSON views of tx args, logs and receipts. 32-byte
// hashes are left alone.
export function ase1ifyDeep(value) {
  if (typeof value === "string") {
    return /^0x[0-9a-fA-F]{40}$/.test(value) ? hexToAse1(value.toLowerCase()) : value;
  }
  if (Array.isArray(value)) return value.map(ase1ifyDeep);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = ase1ifyDeep(v);
    return out;
  }
  return value;
}

// bech32 ase1 DECODER (inverse of hexToAse1); the indexer stores 0x hex, so
// ase1 route params must be normalized to hex before querying it.
export function ase1ToHex(addr) {
  if (typeof addr !== "string") return null;
  addr = addr.toLowerCase();
  if (!addr.startsWith("ase1")) return null;
  const body = addr.slice(4);
  const data = [];
  for (const ch of body) {
    const v = BECH32_CHARSET.indexOf(ch);
    if (v === -1) return null;
    data.push(v);
  }
  if (data.length < 7) return null;
  if (bech32Polymod(bech32HrpExpand("ase").concat(data)) !== 1) return null;
  const payload = data.slice(0, data.length - 6); // drop 6-char checksum
  let acc = 0, bits = 0; const out = [];
  for (const v of payload) { acc = (acc << 5) | v; bits += 5; while (bits >= 8) { bits -= 8; out.push((acc >> bits) & 255); } }
  if (out.length !== 20) return null;
  return "0x" + out.slice(0, 20).map((x) => x.toString(16).padStart(2, "0")).join("");
}

// Normalize any address form (0x or ase1) to lowercase 0x hex, or null.
export function toHexAddress(addr) {
  if (typeof addr !== "string") return null;
  if (/^0x[0-9a-fA-F]{40}$/.test(addr)) return addr.toLowerCase();
  if (/^ase1/i.test(addr)) return ase1ToHex(addr);
  return null;
}

// Decode contract input/code hex to UTF-8 (Asentum contract code + calldata are
// UTF-8 JS/JSON, not ABI bytecode). Returns null if not valid UTF-8.
export function hexToUtf8Str(hex) {
  const clean = hex && hex.startsWith("0x") ? hex.slice(2) : hex || "";
  if (!clean || clean.length % 2 !== 0) return null;
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(clean.substr(i * 2, 2), 16);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return null; }
}

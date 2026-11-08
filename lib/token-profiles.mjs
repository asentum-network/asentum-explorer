// asentum-explorer · Verified token profiles from the Console
// (developers.asentum.com), shared by the /api/token-profiles route and the
// browser. Pure functions, no network, so they run under node --test.
//
// A profile is what a token's team entered in the Console: a logo, a short
// description, a website and an X account. Anything missing or malformed
// means "no profile" and the explorer looks exactly as it did before. Text
// is shown as plain text only. Images load only from the Console's media
// store; any other URL is dropped.
//
// milkie · 2026

export const CONSOLE_API = 'https://developers.asentum.com/api/capi';
export const CONSOLE_MEDIA_PREFIX = 'https://developers.asentum.com/api/capi/public/media/';
export const TOKEN_EDITOR_URL = 'https://developers.asentum.com/tokens/';
export const MAX_ADDRESSES = 100;

const HEX = /^0x[0-9a-f]{40}$/;

/** The URL when it is an image in the Console media store, else null. */
export function safeMediaUrl(url) {
  if (typeof url !== 'string') return null;
  const u = url.trim();
  if (!u.startsWith(CONSOLE_MEDIA_PREFIX) || u.length > 512) return null;
  // No path tricks, quotes, spaces or control characters.
  if (/[\s"'<>\\`]|\.\.|[\u0000-\u001f]/.test(u.slice(CONSOLE_MEDIA_PREFIX.length))) return null;
  try {
    const parsed = new URL(u);
    if (parsed.protocol !== 'https:' || parsed.host !== 'developers.asentum.com') return null;
    return parsed.href.startsWith(CONSOLE_MEDIA_PREFIX) ? parsed.href : null;
  } catch {
    return null;
  }
}

/** An https link for a website field, else null. */
export function safeLink(url) {
  if (typeof url !== 'string') return null;
  const u = url.trim();
  if (!u || u.length > 300) return null;
  try {
    const parsed = new URL(u);
    return parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

/** An X handle or x.com / twitter.com URL as https://x.com/<handle>, else null. */
export function xLink(v) {
  if (typeof v !== 'string') return null;
  let s = v.trim();
  const m = s.match(/^https:\/\/(?:www\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/?$/);
  if (m) s = m[1];
  s = s.replace(/^@/, '');
  return /^[A-Za-z0-9_]{1,15}$/.test(s) ? `https://x.com/${s}` : null;
}

function text(v, max) {
  if (typeof v !== 'string') return null;
  // Plain text only: drop control characters, collapse runs of spaces.
  const t = v.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(/[ \t]+/g, ' ').trim();
  if (!t) return null;
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/**
 * A Console TokenProfile reduced to what the explorer shows, or null when it
 * is not a verified profile.
 */
export function normalizeProfile(raw) {
  if (!raw || typeof raw !== 'object' || raw.verified !== true) return null;
  const p = {
    name: text(raw.name, 64),
    symbol: text(raw.symbol, 32),
    logoUrl: safeMediaUrl(raw.logoUrl),
    description: text(raw.description, 600),
    website: safeLink(raw.website),
    x: xLink(raw.x),
    verified: true,
  };
  return p;
}

/**
 * Lowercase 0x addresses from a comma list (0x only; the route converts
 * ase1 first), deduplicated, at most MAX_ADDRESSES.
 */
export function parseHexList(list) {
  const out = [];
  const seen = new Set();
  for (const s of list) {
    const a = String(s || '').trim().toLowerCase();
    if (!HEX.test(a) || seen.has(a)) continue;
    seen.add(a);
    out.push(a);
    if (out.length >= MAX_ADDRESSES) break;
  }
  return out;
}

/**
 * The tokens map of a Console batch answer ({ ok, tokens: { "0x..": TokenProfile } }),
 * normalized and limited to the asked addresses. Anything unexpected is {}.
 */
export function profilesFromBatch(body, asked) {
  const out = {};
  const tokens = body && typeof body === 'object' && body.tokens && typeof body.tokens === 'object' ? body.tokens : null;
  if (!tokens) return out;
  const want = new Set(asked);
  for (const [k, v] of Object.entries(tokens)) {
    const key = String(k).toLowerCase();
    if (!want.has(key)) continue;
    const p = normalizeProfile(v);
    if (p) out[key] = p;
  }
  return out;
}

/**
 * Batch fetcher with a per-address cache (positive and negative), used by the
 * route. `fetchBatch(addrs)` returns the Console's JSON body or throws.
 * A failure caches "no profile" for the same TTL so a Console outage is
 * not hammered.
 */
export function createProfileCache({ fetchBatch, ttlMs = 60_000, maxEntries = 20_000, now = () => Date.now() }) {
  const cache = new Map(); // 0x -> { at, profile | null }
  let lastOk = false;

  async function get(addrs) {
    const t = now();
    const result = {};
    const missing = [];
    for (const a of addrs) {
      const hit = cache.get(a);
      if (hit && t - hit.at < ttlMs) { if (hit.profile) result[a] = hit.profile; }
      else missing.push(a);
    }
    if (missing.length) {
      let got = {};
      let ok = false;
      try {
        const body = await fetchBatch(missing);
        ok = !!(body && body.ok === true);
        got = ok ? profilesFromBatch(body, missing) : {};
      } catch {
        got = {};
      }
      lastOk = ok;
      const at = now();
      for (const a of missing) {
        const profile = got[a] || null;
        cache.set(a, { at, profile });
        if (profile) result[a] = profile;
      }
      if (cache.size > maxEntries) {
        for (const k of [...cache.keys()].slice(0, cache.size - maxEntries)) cache.delete(k);
      }
    }
    return { tokens: result, available: lastOk };
  }

  return { get, get available() { return lastOk; }, _cache: cache };
}

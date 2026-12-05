// asentum-explorer · /api/prices?tokens=0x...,0x...
// 2026-11-07: prices for wallets (Quantrix) in one small request, instead of
// every wallet downloading the full Auras pairs list (~2 MB, ~10,000 pairs).
//
// ASE has one assigned dollar price (ASE_USD_PRICE, default 0.001), not a
// market price: the USD-named tokens on Auras are community tokens with
// meaningless prices. A token's price is its ASE price from its deepest
// token/ASE pool on Auras (AuraSwap or AseDEX), so its dollar value is
// priceAse x ase.usd. Tokens without a token/ASE pool are left out.
//
// Response: { ase: { usd, change24 }, tokens: { "0x...": { symbol, priceAse, change24 } } }
// change24 is the pool's 24h price change as a fraction (0.05 = +5%).
//
// AuraSwap v2 (Nov 2026): v1 and v2 pools both come from the Auras pairs
// list (each row carries its router in "amm"), and the deepest pool wins
// whichever router it is on. AURAS_PAIRS_URL may be a comma list if v2 pairs
// are ever served from a separate URL; the lists are merged. The unbacked v1
// pools (auras-finance lib/hidden-pools) are never used for a price: their
// TVL is fake, so they would otherwise win "deepest". Ids are chain pool ids
// on the v1 router only (v2 ids restart at 1), overridable with
// AURAS_V1_HIDDEN_POOLS.

const AURAS_PAIRS_URLS = (process.env.AURAS_PAIRS_URL || 'https://auras.asentum.com/api/pairs')
  .split(',').map((s) => s.trim()).filter(Boolean);
const AURAS_V1 = (process.env.AURAS_V1_ADDR || '0x63f640a9b98b6f28e06cb5cc0fce5d72b6c0eabd').toLowerCase();
const AURAS_V1_HIDDEN = new Set(
  (process.env.AURAS_V1_HIDDEN_POOLS || '6,11,12,25,51,52,53,54,55,56,57,63,80,81,82,143,213,214,290,316')
    .split(',').map((s) => s.trim()).filter(Boolean),
);
const NATIVE = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
const PAIRS_TTL_MS = 60_000;
const MAX_TOKENS = 100;

let cache = { at: 0, byToken: null, loading: null };

function aseUsd() {
  const v = Number(process.env.ASE_USD_PRICE ?? '0.001');
  return Number.isFinite(v) && v > 0 ? v : null;
}

function isHiddenPool(p) {
  if (String(p.amm || '').toLowerCase() !== AURAS_V1) return false;
  return AURAS_V1_HIDDEN.has(String(p.chainPoolId ?? p.poolId ?? ''));
}

async function fetchPairs(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`auras pairs -> HTTP ${res.status}`);
  const body = await res.json();
  return body.pairs ?? [];
}

async function loadPairs() {
  const lists = await Promise.all(AURAS_PAIRS_URLS.map(fetchPairs));
  // token -> its deepest token/ASE pool, on any router
  const byToken = new Map();
  for (const p of lists.flat()) {
    if (isHiddenPool(p)) continue;
    const t0 = String(p.token0 || '').toLowerCase();
    const t1 = String(p.token1 || '').toLowerCase();
    if (t1 !== NATIVE || !/^0x[0-9a-f]{40}$/.test(t0)) continue;
    const price = Number(p.price);
    const tvl = Number(p.tvlQuote) || 0;
    if (!Number.isFinite(price) || price <= 0) continue;
    const prev = byToken.get(t0);
    if (!prev || tvl > prev.tvl) {
      const change = Number(p.change24);
      byToken.set(t0, { symbol: p.base ?? null, priceAse: price, change24: Number.isFinite(change) ? change : null, tvl });
    }
  }
  return byToken;
}

async function pairsByToken() {
  if (cache.byToken && Date.now() - cache.at < PAIRS_TTL_MS) return cache.byToken;
  if (!cache.loading) {
    cache.loading = loadPairs()
      .then((byToken) => {
        cache = { at: Date.now(), byToken, loading: null };
        return byToken;
      })
      .catch((err) => {
        cache.loading = null;
        // Serve the last good list over an error, if there is one.
        if (cache.byToken) return cache.byToken;
        throw err;
      });
  }
  return cache.loading;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return res.status(405).json({ error: 'method not allowed' });
  }
  const raw = String(req.query.tokens ?? '').toLowerCase();
  const asked = [...new Set(raw.split(',').map((s) => s.trim()).filter((s) => /^0x[0-9a-f]{40}$/.test(s)))].slice(0, MAX_TOKENS);
  const ase = { usd: aseUsd(), change24: 0 };
  const tokens = {};
  try {
    const byToken = asked.length ? await pairsByToken() : null;
    for (const t of asked) {
      const p = byToken?.get(t);
      if (p) tokens[t] = { symbol: p.symbol, priceAse: p.priceAse, change24: p.change24 };
    }
  } catch (err) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(502).json({ ase, tokens: {}, error: 'prices unavailable' });
  }
  res.setHeader('Cache-Control', 'public, s-maxage=30, max-age=30');
  return res.status(200).json({ ase, tokens });
}

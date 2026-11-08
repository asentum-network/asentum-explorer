// asentum-explorer · /api/token-profiles?addresses=a,b,...
// 2026-11-08: verified token profiles (logo, description, links) from the
// Console, for the explorer pages and for wallets (Quantrix), so browsers do
// not ask the Console once per token. Up to 100 addresses, ase1 or 0x.
// Each address is cached here for 60 s, a miss and a Console error included.
//
// Response: { available, tokens: { "0x...": { name, symbol, logoUrl, description, website, x, verified } } }
// available is true when the Console answered the last batch; while the
// Console API does not exist it is false and tokens is always {}.
//
// Env: TOKEN_PROFILES_URL (Console API base, default the public one),
//      TOKEN_PROFILES=0 turns the lookups off.

import { toHexAddress } from '@/lib/format';
import { CONSOLE_API, MAX_ADDRESSES, createProfileCache, parseHexList } from '@/lib/token-profiles.mjs';

const BASE = (process.env.TOKEN_PROFILES_URL || CONSOLE_API).replace(/\/+$/, '');
const ENABLED = process.env.TOKEN_PROFILES !== '0';

async function fetchBatch(addrs) {
  const r = await fetch(`${BASE}/public/tokens?addresses=${addrs.join(',')}`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(3000),
  });
  if (!r.ok) throw new Error(`console -> HTTP ${r.status}`);
  return r.json();
}

const profiles = createProfileCache({ fetchBatch, ttlMs: 60_000 });

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return res.status(405).json({ error: 'method not allowed' });
  }
  const raw = String(req.query.addresses ?? req.query.tokens ?? '');
  const parts = raw.split(',').slice(0, MAX_ADDRESSES * 2).map((s) => toHexAddress(s.trim()));
  const asked = parseHexList(parts);
  if (!ENABLED || asked.length === 0) {
    res.setHeader('Cache-Control', 'public, s-maxage=60, max-age=60');
    return res.status(200).json({ available: false, tokens: {} });
  }
  const { tokens, available } = await profiles.get(asked);
  res.setHeader('Cache-Control', 'public, s-maxage=60, max-age=60');
  return res.status(200).json({ available, tokens });
}

// asentum-explorer · Everything the /validators page shows, built once every
// 30 seconds on the server and served to every viewer from memory.
//
// 2026-10-11: the page used to poll the node itself every 5 s, including one
// eth_getBalance per validator (684 of them), so each open tab sent ~137 RPC
// calls a second and tripped the per-IP cap. Now the node sees one refresh
// per 30 s no matter how many people have the page open.

import { RPC_URL } from '@/lib/rpc';
import { toHexAddress } from '@/lib/format';

const INDEXER_URL = process.env.INDEXER_URL || 'http://127.0.0.1:3002';
const BASE = RPC_URL.replace(/\/+$/, '');
const TTL_MS = 30_000;
const LOOKBACK = 200;
const BALANCE_BATCH = 250;

let cached = null; // { at, body }
let inflight = null;

// Seats since the committee lottery: the top STABLE_CORE stakes are "core"
// seats, the rest of the 100 are drawn by lottery. /v3/committee lists the
// seated committee in canonical order (stake desc) but does not say which
// seats are which, so the core set comes from the staking contract's
// getEpochCandidates(epoch), exactly the list the node seats its core from.
// Under the Shannon liveness rule a dormant core member gives up its seat to
// the draw, so "core" is the committee members that are in that list.
// The reply carries every candidate's public key (MBs), so it is read once
// per epoch and only the core addresses are kept.
const STAKING = '0x0000000000000000000000000000000000000001';
const STABLE_CORE = 50;
let coreCache = null; // { epoch, core: Set<hex> }

async function coreForEpoch(epoch) {
  if (epoch == null) return null;
  if (coreCache && coreCache.epoch === String(epoch)) return coreCache.core;
  const r = await fetch(`${BASE}/view`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ contract: STAKING, method: 'getEpochCandidates', args: [String(epoch)] }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const j = await r.json();
  if (!j.ok) throw new Error(j.reason || 'view failed');
  const rv = typeof j.returnValue === 'string' ? JSON.parse(j.returnValue) : j.returnValue;
  const core = new Set((Array.isArray(rv?.core) ? rv.core : []).map((v) => String(v.address || '').toLowerCase()).filter(Boolean));
  if (core.size === 0) throw new Error('no core candidates');
  coreCache = { epoch: String(epoch), core };
  return core;
}

// The node's consecutiveMisses is a per-node, in-memory counter that goes up
// once per block the node applies (siblings and re-applied blocks included),
// only counts a vote when it made it into that block's certificate (a cert
// needs a quorum, not everyone, so a validator that signed on time can be
// left out of a few in a row), and freezes while the validator is not
// seated. Behind a failover pool, two refreshes can come from two nodes. So
// the number jumps 0, 9, 17, 31, 0 for validators that are signing fine.
// Shown instead: blocks since the validator's last counted vote, from block
// heights, with a grace window for the cert lag, and only for seated
// validators (the others have no seat to miss on).
const MISS_GRACE_BLOCKS = 10;

function missedBlocks(v, tip, seated) {
  if (!seated || tip == null) return null;
  const last = v.lastVotedHeight != null ? parseInt(v.lastVotedHeight, 10) : NaN;
  if (!Number.isFinite(last) || last <= 0) return null;
  const gap = tip - last;
  return gap <= MISS_GRACE_BLOCKS ? 0 : gap;
}

async function getJson(url, init) {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

const rpcBody = (calls) => JSON.stringify(calls.map((c, i) => ({ jsonrpc: '2.0', id: i + 1, method: c.method, params: c.params })));

async function rpcBatch(calls) {
  const data = await getJson(BASE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: rpcBody(calls) });
  const arr = Array.isArray(data) ? data : [data];
  const byId = new Map(arr.map((r) => [r.id, r.error ? null : r.result]));
  return calls.map((_, i) => byId.get(i + 1) ?? null);
}

async function build() {
  const [validators, participation, heads, latest, proposerStats, committee] = await Promise.all([
    getJson(`${BASE}/validators`),
    getJson(`${BASE}/participation?lookback=${LOOKBACK}`).catch(() => null),
    getJson(`${BASE}/v3/heads`).catch(() => null),
    rpcBatch([{ method: 'eth_getBlockByNumber', params: ['latest', false] }]).then((r) => r[0]).catch(() => null),
    getJson(`${INDEXER_URL}/validators/proposer-stats?window=200`).catch(() => null),
    // The current epoch's seated committee (100 seats since the lottery).
    getJson(`${BASE}/v3/committee`).catch(() => null),
  ]);

  // Rewards accrue to each validator's liquid balance, fetched in batches.
  const addrs = (Array.isArray(validators?.validators) ? validators.validators : [])
    .map((v) => String(v.address || '').toLowerCase())
    .filter(Boolean);
  const balances = {};
  for (let i = 0; i < addrs.length; i += BALANCE_BATCH) {
    const chunk = addrs.slice(i, i + BALANCE_BATCH);
    const res = await rpcBatch(chunk.map((a) => ({ method: 'eth_getBalance', params: [a, 'latest'] }))).catch(() => []);
    chunk.forEach((a, j) => {
      if (res[j] != null) balances[a] = BigInt(res[j]).toString();
    });
  }

  // Core vs lottery seats for the current committee.
  const members = Array.isArray(committee?.committee) ? committee.committee.map((a) => String(a).toLowerCase()) : null;
  let coreSeats = null;
  let coreSource = null;
  if (members && committee?.lottery === true) {
    try {
      const core = await coreForEpoch(committee.epoch);
      coreSeats = members.filter((a) => core.has(a));
      coreSource = 'staking';
    } catch {
      // Fallback: the committee is core first (canonical order), so the first
      // STABLE_CORE seats are core unless a core member sat out as dormant.
      coreSeats = members.slice(0, STABLE_CORE);
      coreSource = 'position';
    }
  }

  // Smoothed misses (see missedBlocks). The raw counter stays available.
  const tip = heads?.tip != null ? parseInt(heads.tip, 10) : null;
  const seatedHex = new Set(members || []);
  if (Array.isArray(validators?.validators)) {
    for (const v of validators.validators) {
      const hex = toHexAddress(String(v.address || ''));
      v.consecutiveMissesRaw = v.consecutiveMisses;
      v.consecutiveMisses = missedBlocks(v, Number.isFinite(tip) ? tip : null, !!hex && seatedHex.has(hex));
    }
  }

  return {
    builtAt: Date.now(),
    validators,
    participation,
    consensus: {
      height: heads?.tip ?? null,
      finalized: heads?.finalized ?? null,
      round: null,
      phase: 'aura',
      proposer: latest?.miner || null,
    },
    produced: proposerStats?.perValidator || {},
    committee: members
      ? { epoch: committee.epoch ?? null, lottery: committee.lottery === true, members, core: coreSeats, coreSource }
      : null,
    balances,
  };
}

async function snapshot() {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.body;
  if (!inflight) {
    inflight = build()
      .then((body) => {
        // 2026-10-26: the committee read goes through the public RPC pool, and when
        // that one call failed (pool 502s) the snapshot was cached with no
        // committee, so every validator showed as plain "active" instead of
        // SEATED until the next refresh. Keep the last good committee instead; it
        // is at most one refresh old and the epoch is 300 blocks long.
        if (!body.committee && cached?.body?.committee) body.committee = cached.body.committee;
        // Same for block-production counts: a failed proposer-stats call used to cache
        // an empty map, so the Produced column showed 0 for everyone (29 Oct).
        if ((!body.produced || Object.keys(body.produced).length === 0) && cached?.body?.produced && Object.keys(cached.body.produced).length) body.produced = cached.body.produced;
        cached = { at: Date.now(), body };
        return body;
      })
      .finally(() => {
        inflight = null;
      });
  }
  try {
    return await inflight;
  } catch (err) {
    // Serve the last good copy rather than an error when one refresh fails.
    if (cached) return cached.body;
    throw err;
  }
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return res.status(405).json({ error: 'method not allowed' });
  }
  try {
    const body = await snapshot();
    res.setHeader('Cache-Control', 'public, max-age=10');
    return res.status(200).json(body);
  } catch (err) {
    return res.status(502).json({ error: 'validator data is unavailable right now, try again shortly' });
  }
}

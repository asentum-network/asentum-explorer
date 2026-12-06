// asentum-status · The checks. Each returns { state, value, detail } where
// state is ok | degraded | down, value is the one number worth charting
// (blocks behind, ms, hours) and detail is a short public sentence.
//
// Public on purpose: nothing here names a box, an IP or a disk. The health
// bot keeps the private detail; this is what the status page may say.
//
// milkie · 2026

import { statSync } from 'node:fs';

// Server addresses come from the environment (/etc/asentum-status.env on the
// gateway, see status/asentum-status.env.example); none are kept in the code.
const env = (k, def) => process.env[k] || def;
const CHAIN_RPC = env('STATUS_CHAIN_RPC', 'https://testnet.asentum.com');
const VOTE_TIMING_RPC = env('STATUS_VOTE_TIMING_RPC', CHAIN_RPC);
const INDEXER_URL = process.env.STATUS_INDEXER_URL || 'http://127.0.0.1:3002';
const FAUCET_URL = process.env.STATUS_FAUCET_URL || 'http://127.0.0.1:3020/stats';
const SNAPSHOT_MANIFEST = process.env.STATUS_SNAPSHOT_MANIFEST || '/var/www/install/chain-snapshot-light.json';

// Same lists and limits as the health bot (asentum-healthcheck/bot.mjs).
const BAKED = [
  'ase1n2kslv6ra3nkgxec2u9vntvzcrkrlpcwp6yl3a',
  'ase1rj67vhy98wxlunpjq2nj3kzwjqkyy6neax9n3y',
  'ase1w2eqvnxafspwy9th7g46actxufm2la0j8jgr6d',
  'ase1smmzakvpxgm5hkx5c8r2cw04tagz89znedq55p',
];
// Comma-separated node RPC base URLs, e.g. http://host:8545
const RPC_NODES = env('STATUS_RPC_NODES', '').split(',').map((x) => x.trim()).filter(Boolean);
const VOTE_LAG_DOWN = 40;
const NODE_LAG = 50;

const SITES = [
  { id: 'web.asentum', name: 'asentum.com', url: 'https://www.asentum.com/' },
  { id: 'web.explorer', name: 'Explorer', url: 'https://explorer.asentum.com/' },
  { id: 'web.auras', name: 'Auras', url: 'https://www.auras.finance/' },
  { id: 'web.airdrop', name: 'Airdrop', url: 'https://airdrop.asentum.com/' },
  { id: 'web.ide', name: 'IDE', url: 'https://ide.asentum.com/' },
  { id: 'web.developers', name: 'Developer Console', url: 'https://developers.asentum.com/' },
  { id: 'web.support', name: 'Support', url: 'https://support.asentum.com/' },
];

// What the page lists, in order, with a group and a plain description.
export const COMPONENTS = [
  { id: 'chain.blocks', group: 'Network', name: 'Block production', desc: 'New blocks on chain 1423' },
  { id: 'chain.finality', group: 'Network', name: 'Finality', desc: 'Blocks become final' },
  { id: 'validators.core', group: 'Network', name: 'Foundation validators', desc: 'The four foundation validators are voting' },
  { id: 'validators.community', group: 'Network', name: 'Community validators', desc: 'Share of community stake voting on time' },
  { id: 'rpc.public', group: 'Access', name: 'Public RPC', desc: 'testnet.asentum.com JSON-RPC' },
  { id: 'rpc.nodes', group: 'Access', name: 'RPC nodes', desc: 'Nodes behind the public RPC are in sync' },
  { id: 'explorer.indexer', group: 'Access', name: 'Explorer index', desc: 'Explorer data is up to date' },
  { id: 'faucet', group: 'Access', name: 'Faucet', desc: 'Testnet ASE faucet' },
  { id: 'operator.snapshot', group: 'Access', name: 'Node snapshot', desc: 'Fast sync snapshot for new nodes' },
  ...SITES.map((s) => ({ id: s.id, group: 'Apps', name: s.name, desc: s.url.replace(/^https:\/\/(www\.)?|\/$/g, '') })),
];

const timed = async (url, opts = {}, ms = 8000) => {
  const t0 = Date.now();
  const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(ms), redirect: 'follow' });
  return { r, ms: Date.now() - t0 };
};
const json = async (url, ms) => {
  const { r, ms: took } = await timed(url, {}, ms);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return { body: await r.json(), ms: took };
};
const n = (x) => Number(x).toLocaleString('en-US');
const down = (detail) => ({ state: 'down', value: null, detail });

// Block production keeps the last head between runs to see if it moved.
const memo = { tip: null, tipAt: 0 };

async function chain(now) {
  const { body } = await json(`${CHAIN_RPC}/v3/heads`, 8000);
  const tip = Number(body.tip), fin = Number(body.finalized);
  if (memo.tip == null || tip > memo.tip) { memo.tip = tip; memo.tipAt = now; }
  const still = Math.round((now - memo.tipAt) / 1000);
  const blocks = still > 300 ? down(`No new block for ${still} s`)
    : still > 30 ? { state: 'degraded', value: still, detail: `No new block for ${still} s` }
    : { state: 'ok', value: still, detail: `At block ${n(tip)}` };
  const lag = tip - fin;
  const finality = lag > 60 ? { state: 'down', value: lag, detail: `Finality ${lag} blocks behind` }
    : lag > 20 ? { state: 'degraded', value: lag, detail: `Finality ${lag} blocks behind` }
    : { state: 'ok', value: lag, detail: `Finalized ${n(fin)}` };
  return { tip, blocks, finality };
}

async function coreValidators(tip) {
  const { body } = await json(`${CHAIN_RPC}/validators`, 15000);
  const up = BAKED.filter((a) => {
    const v = body.validators.find((x) => x.address === a);
    return v && tip - Number(v.lastVotedHeight || 0) <= VOTE_LAG_DOWN;
  }).length;
  // Finality needs 2/3 of committee stake, and the four hold most of it.
  const state = up === 4 ? 'ok' : up === 3 ? 'degraded' : 'down';
  return { state, value: up, detail: `${up} of 4 voting` };
}

// External stake that prevotes in most rounds (the decentralisation goal is
// 2/3, so the foundation validators can step back). Informational: below the
// goal is not an outage, so this only reads degraded when nobody votes.
async function communityValidators() {
  const { body } = await json(`${VOTE_TIMING_RPC}/v3/vote-timing`, 20000);
  const ext = body.perVoter.filter((v) => !v.excluded && v.rounds > 0);
  const total = ext.reduce((s, v) => s + Number(BigInt(v.stake) / 10n ** 18n), 0);
  const on = ext.filter((v) => v.prevotes > 0.5 * v.rounds).reduce((s, v) => s + Number(BigInt(v.stake) / 10n ** 18n), 0);
  const pct = total ? Math.round((1000 * on) / total) / 10 : 0;
  return { state: pct > 0 ? 'ok' : 'degraded', value: pct, detail: `${pct}% of community stake voting on time (goal 66.7%)` };
}

async function publicRpc() {
  const { r, ms } = await timed('https://testnet.asentum.com/', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }),
  });
  if (!r.ok) return down('HTTP ' + r.status);
  const j = await r.json();
  if (!j.result) return down('No block number in the answer');
  return { state: ms > 2000 ? 'degraded' : 'ok', value: ms, detail: `Answered in ${ms} ms` };
}

async function rpcNodes(tip) {
  const lags = await Promise.all(RPC_NODES.map((ip) =>
    json(`${ip}/v3/heads`, 5000).then(({ body }) => tip - Number(body.tip)).catch(() => null)));
  const ok = lags.filter((l) => l != null && l <= NODE_LAG).length;
  if (!RPC_NODES.length) return { state: 'degraded', value: 0, detail: 'No RPC nodes configured' };
  const state = ok === RPC_NODES.length ? 'ok' : ok >= 2 ? 'degraded' : 'down';
  return { state, value: ok, detail: `${ok} of ${RPC_NODES.length} in sync` };
}

async function indexer() {
  const { body } = await json(`${INDEXER_URL}/health`, 10000);
  const lag = Number(body.lag);
  const state = lag > 600 ? 'down' : lag > 100 ? 'degraded' : 'ok';
  return { state, value: lag, detail: lag > 100 ? `${n(lag)} blocks behind, catching up` : 'Up to date' };
}

async function faucet() {
  const { body, ms } = await json(FAUCET_URL, 5000);
  return body.ok ? { state: 'ok', value: ms, detail: 'Dripping' } : { state: 'degraded', value: ms, detail: 'Not dripping' };
}

function snapshot(now) {
  const h = (now - statSync(SNAPSHOT_MANIFEST).mtimeMs) / 3600_000;
  const r = Math.round(h * 10) / 10;
  const state = h > 24 ? 'down' : h > 6 ? 'degraded' : 'ok';
  return { state, value: r, detail: `Refreshed ${r} h ago` };
}

async function site(s) {
  const { r, ms } = await timed(s.url, {}, 10000);
  if (r.status >= 500 || r.status === 404) return down('HTTP ' + r.status);
  return { state: ms > 4000 ? 'degraded' : 'ok', value: ms, detail: `Loaded in ${ms} ms` };
}

const guard = (p) => p.catch((err) => down(String(err?.message || err).split('\n')[0].slice(0, 120)));

/** Run every check once. Returns { [componentId]: { state, value, detail } }. */
export async function runChecks(now = Date.now()) {
  const out = {};
  let tip = null;
  try {
    const c = await chain(now);
    tip = c.tip;
    out['chain.blocks'] = c.blocks;
    out['chain.finality'] = c.finality;
  } catch (err) {
    out['chain.blocks'] = out['chain.finality'] = down('Chain not answering');
  }
  const jobs = {
    'validators.core': tip != null ? coreValidators(tip) : Promise.resolve(down('Chain not answering')),
    'validators.community': communityValidators(),
    'rpc.public': publicRpc(),
    'rpc.nodes': tip != null ? rpcNodes(tip) : Promise.resolve(down('Chain not answering')),
    'explorer.indexer': indexer(),
    faucet: faucet(),
    'operator.snapshot': Promise.resolve().then(() => snapshot(now)),
    ...Object.fromEntries(SITES.map((s) => [s.id, site(s)])),
  };
  const ids = Object.keys(jobs);
  const res = await Promise.all(ids.map((id) => guard(jobs[id])));
  ids.forEach((id, i) => { out[id] = res[i]; });
  return out;
}

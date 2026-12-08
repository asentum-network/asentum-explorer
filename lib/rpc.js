// asentum-explorer · Ethereum-style JSON-RPC client used by every page
// for live chain reads. Endpoint resolves from NEXT_PUBLIC_RPC_URL.
//
// milkie · 2026

export const RPC_URL = process.env.NEXT_PUBLIC_RPC_URL || 'https://testnet.asentum.com';
export const CHAIN_ID = process.env.NEXT_PUBLIC_CHAIN_ID || '1337';
export const CHAIN_NAME = process.env.NEXT_PUBLIC_CHAIN_NAME || 'Testnet';

import { noteServerDate } from './format';

let rpcId = 1;

export async function rpc(method, params = []) {
  const res = await fetch(RPC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method, params }),
  });
  if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
  noteServerDate(res.headers.get('date'));
  const data = await res.json();
  if (data.error) throw new Error(data.error.message || 'rpc error');
  return data.result;
}

export async function rpcBatch(calls) {
  // calls: [{ method, params }, ...]
  const body = calls.map((c, i) => ({
    jsonrpc: '2.0',
    id: i + 1,
    method: c.method,
    params: c.params || [],
  }));
  const res = await fetch(RPC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
  noteServerDate(res.headers.get('date'));
  const data = await res.json();
  // Some servers respond to batch with single object; normalize.
  const arr = Array.isArray(data) ? data : [data];
  const byId = new Map(arr.map((r) => [r.id, r]));
  return body.map((c) => {
    const r = byId.get(c.id);
    return r && !r.error ? r.result : null;
  });
}

// Hit a non-RPC endpoint on the node (e.g. /validators, /metadata).
export async function rpcGet(path) {
  const base = RPC_URL.replace(/\/+$/, '');
  const res = await fetch(`${base}${path}`);
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}`);
  return res.json();
}

// Convenience wrappers.
export const getBlockNumber = async () => parseInt(await rpc('eth_blockNumber'), 16);
export const getBlockByNumber = (n, full = true) =>
  rpc('eth_getBlockByNumber', [typeof n === 'string' ? n : '0x' + n.toString(16), full]);

// Several blocks by height in one batch request, so every height is answered
// by the same pool node. Separate requests could land on followers at
// different heights; the lagging ones answered null for the newest heights
// and those rows silently dropped out of the lists. Heights that still come
// back empty are asked for once more. Returns a Map of height -> block.
export async function getBlocksByNumbers(numbers, full = false) {
  const out = new Map();
  let todo = [...new Set(numbers)].filter((n) => Number.isInteger(n) && n >= 0);
  for (let attempt = 0; attempt < 2 && todo.length; attempt++) {
    let results;
    try {
      results = await rpcBatch(todo.map((n) => ({ method: 'eth_getBlockByNumber', params: ['0x' + n.toString(16), full] })));
    } catch {
      results = await Promise.all(todo.map((n) => getBlockByNumber(n, full).catch(() => null)));
    }
    const missing = [];
    todo.forEach((n, i) => {
      const b = results[i];
      if (b && parseInt(b.number, 16) === n) out.set(n, b);
      else missing.push(n);
    });
    todo = missing;
  }
  return out;
}
export const getBlockByHash = (h, full = true) => rpc('eth_getBlockByHash', [h, full]);
export const getTx = (h) => rpc('eth_getTransactionByHash', [h]);
export const getReceipt = (h) => rpc('eth_getTransactionReceipt', [h]);
export const getBalance = async (a) => BigInt(await rpc('eth_getBalance', [a, 'latest']));
export const getCode = (a) => rpc('eth_getCode', [a, 'latest']);
export const getTxCount = async (a) => parseInt(await rpc('eth_getTransactionCount', [a, 'latest']), 16);
export const getValidators = () => rpcGet('/validators');
export const getParticipation = (lookback = 200) => rpcGet(`/participation?lookback=${lookback}`);
export const getConsensusState = async () => {
  // v3 (Aura+GRANDPA): the legacy /consensus/state endpoint is a frozen
  // pre-v3 BFT snapshot. Synthesize the panel data from live v3 heads and
  // the latest block, whose miner is the actual most-recent proposer.
  const [heads, blk] = await Promise.all([
    rpcGet('/v3/heads'),
    rpc('eth_getBlockByNumber', ['latest', false]),
  ]);
  return {
    height: heads?.tip ?? null,
    finalized: heads?.finalized ?? null,
    round: null,
    phase: 'aura',
    proposer: blk?.miner || null,
  };
};
export const getChainInfo = () => rpcGet('/metadata').catch(() => null);

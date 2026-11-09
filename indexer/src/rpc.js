// asentum-indexer · JSON-RPC client with batch support. No deps, pure fetch.
//
// milkie · 2026

let id = 1;

// The node answers a batch of more than ASENTUM_RPC_MAX_BATCH calls (default
// 100, node 2026-11-07) with ONE error object instead of an array. batch()
// used to read that as "every call returned nothing", so a block of 240 txs
// would have been indexed with no receipts at all and no log line. Batches
// are now sent in chunks of at most RPC_BATCH_MAX calls, one after another.
export const RPC_BATCH_MAX = Math.max(1, Math.min(100, parseInt(process.env.RPC_BATCH_MAX || '100', 10) || 100));
// A request that hangs used to hold the indexing loop for as long as the
// socket stayed open. 30 s is far above a healthy 100-receipt batch.
const RPC_TIMEOUT_MS = parseInt(process.env.RPC_TIMEOUT_MS || '30000', 10);

export function makeRpc(url, { timeoutMs = RPC_TIMEOUT_MS, maxBatch = RPC_BATCH_MAX } = {}) {
  async function post(body) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
    return res.json();
  }

  async function call(method, params = []) {
    const data = await post({ jsonrpc: '2.0', id: id++, method, params });
    if (data.error) throw new Error(data.error.message || 'rpc error');
    return data.result;
  }

  async function batchChunk(calls) {
    const body = calls.map((c, i) => ({
      jsonrpc: '2.0', id: i + 1, method: c.method, params: c.params || [],
    }));
    const data = await post(body);
    // A whole-batch error ("batch too large", "parse error") comes back as a
    // single object with id null. That is a failed request, not N empty
    // answers: throw so the caller retries instead of storing nothing.
    if (!Array.isArray(data)) {
      throw new Error(`RPC batch rejected: ${data?.error?.message || 'non-array response'}`);
    }

    // Resolve responses by id, not by array position. Some RPC servers
    // silently drop entries from batched responses (return a shorter
    // array than calls.length); the previous "sort+map" approach
    // assumed 1:1 positional alignment and would map shifted entries
    // to the wrong call slot. The indexer's loop then attributed
    // results to the wrong block number and advanced last_indexed_block
    // past blocks that were never recorded — the 4k-block gap discovered
    // 2026-06-07. Building an id→response map and materialising a fixed
    // calls.length-sized array (null at dropped positions) restores
    // strict positional alignment; the caller's existing null-handling
    // then triggers a clean retry on the next tick.
    const byId = new Map();
    for (const r of data) if (r && typeof r.id === 'number') byId.set(r.id, r);
    const out = new Array(calls.length).fill(null);
    for (let i = 0; i < calls.length; i++) {
      const r = byId.get(i + 1);
      if (r && !r.error) out[i] = r.result;
    }
    return out;
  }

  async function batch(calls) {
    // calls: [{ method, params }, ...]
    if (calls.length === 0) return [];
    if (calls.length <= maxBatch) return batchChunk(calls);
    const out = [];
    for (let i = 0; i < calls.length; i += maxBatch) {
      out.push(...(await batchChunk(calls.slice(i, i + maxBatch))));
    }
    return out;
  }

  const getBlockNumber = async () => parseInt(await call('eth_blockNumber'), 16);
  const getBlockByNumber = (n, full = true) =>
    call('eth_getBlockByNumber', [typeof n === 'string' ? n : '0x' + n.toString(16), full]);
  const getReceipt = (h) => call('eth_getTransactionReceipt', [h]);

  return { call, batch, getBlockNumber, getBlockByNumber, getReceipt };
}

// asentum-indexer · Block scanner. Backfills from genesis (or START_FROM)
// then tails the head, writing block + tx rows into SQLite.
//
// milkie · 2026

import { getMeta, setMeta, insertBlockTxs, recordBlock, blockCount, blockHashAt, rollbackBlock, setReceiptsPending, nullStatusTxs } from './db.js';
import { blockTransfers } from './transfers.js';
import { readNftEvents, tokenSortKey } from '../../lib/nft.mjs';
import { readNameEvents } from '../../lib/names.mjs';

// NFTS=0 turns ARC-721 indexing off.
const NFTS = process.env.NFTS !== '0';

// ARC-721 rows of a block, straight from the receipts (no network). Kept
// apart from the ARC-20 decoding so a bad NFT event can never cost a block
// its other rows.
export function blockNftEvents(block, receiptsByHash) {
  if (!NFTS) return [];
  const out = [];
  for (const tx of block.transactions || []) {
    if (!tx || typeof tx !== 'object' || !tx.input || tx.input === '0x') continue;
    const hash = String(tx.hash).toLowerCase();
    try {
      for (const r of readNftEvents(tx, receiptsByHash[hash])) {
        out.push({ ...r, txHash: hash, idSort: r.tokenId != null ? tokenSortKey(r.tokenId) : null });
      }
    } catch (err) {
      console.error(`[nft] tx ${hash} skipped:`, err.message);
    }
  }
  return out;
}

// Native @username rows of a block (lib/names.mjs), straight from the
// receipts. NAMES=0 turns it off. Like the NFT rows, a bad event never costs
// the block its other rows.
const NAMES = process.env.NAMES !== '0';
export function blockNameEvents(block, receiptsByHash) {
  if (!NAMES) return [];
  const out = [];
  for (const tx of block.transactions || []) {
    if (!tx || typeof tx !== 'object' || !tx.input || tx.input === '0x') continue;
    const hash = String(tx.hash).toLowerCase();
    try {
      for (const r of readNameEvents(tx, receiptsByHash[hash])) out.push({ ...r, txHash: hash });
    } catch (err) {
      console.error(`[names] tx ${hash} skipped:`, err.message);
    }
  }
  return out;
}

// How far back the indexer will unwind on its own when the chain it reads no
// longer contains a block it stored. Deeper than this needs a person: run
// src/repair-blocks.js over the range instead.
const MAX_REWIND = parseInt(process.env.MAX_REWIND || '2000', 10);

// Receipts for a block's txs, keyed by lowercase tx hash.
//
// 2026-11-09: a failed receipt batch (RPC 502/504, a timeout) used to be
// logged and the block written with no receipts at all, for good: status
// NULL on every tx and no transfers, NFT or name events (the names index
// kept a primary name the chain had replaced). Now each chunk of at most 100
// calls is tried RECEIPT_TRIES times with a short backoff, and a receipt
// still missing after that is left to the retry queue (receipts_pending,
// src/receipts-retry.js) instead of being forgotten.
//
// hashes: only these txs (default: every tx of the block).
const RECEIPT_TRIES = Math.max(1, parseInt(process.env.RECEIPT_TRIES || '3', 10));
const RECEIPT_BACKOFF_MS = parseInt(process.env.RECEIPT_BACKOFF_MS || '1000', 10);

export async function fetchReceipts(rpc, block, label = '', { hashes = null, tries = RECEIPT_TRIES, backoffMs = RECEIPT_BACKOFF_MS } = {}) {
  const out = {};
  let todo = hashes
    ? hashes.map((h) => String(h).toLowerCase())
    : (block.transactions || []).filter((t) => t && t.hash).map((t) => String(t.hash).toLowerCase());
  if (todo.length === 0) return out;
  const blockHash = block.hash ? String(block.hash).toLowerCase() : null;
  const total = todo.length;
  let lastErr = null;
  for (let attempt = 0; attempt < tries && todo.length > 0; attempt++) {
    if (attempt > 0) await sleep(backoffMs * 2 ** (attempt - 1));
    const left = [];
    // rpc.batch splits into chunks of at most 100 calls; a failed chunk
    // throws the whole call, so chunk here too and keep what did arrive.
    for (let i = 0; i < todo.length; i += 100) {
      const part = todo.slice(i, i + 100);
      let res;
      try {
        res = await rpc.batch(part.map((h) => ({ method: 'eth_getTransactionReceipt', params: [h] })));
      } catch (err) {
        lastErr = err.message;
        left.push(...part);
        continue;
      }
      for (let j = 0; j < part.length; j++) {
        const r = res[j];
        // A receipt from another block (a tx re-included after a rewind) is
        // not this block's: leave it missing.
        if (r && (!blockHash || !r.blockHash || String(r.blockHash).toLowerCase() === blockHash)) out[part[j]] = r;
        else left.push(part[j]);
      }
    }
    todo = left;
  }
  // Why receipts are missing, for callers that care (receipts-retry.js):
  // an RPC error, or the node answering null. Not enumerable, so the
  // receipts map stays a plain hash -> receipt map.
  if (todo.length > 0 && lastErr) Object.defineProperty(out, 'lastError', { value: lastErr, enumerable: false });
  if (todo.length > 0) {
    console.error(`[indexer] block ${label || parseInt(block.number, 16)}: ${todo.length}/${total} receipts missing after ${tries} tries${lastErr ? ` (${lastErr})` : ''}; queued for retry`);
  }
  return out;
}

// Txs of a block (or of a subset) with no receipt in receiptsByHash.
export function missingReceipts(block, receiptsByHash) {
  return (block.transactions || [])
    .filter((t) => t && t.hash && !receiptsByHash[String(t.hash).toLowerCase()])
    .map((t) => String(t.hash).toLowerCase());
}

// Write one full block (txs, receipts, transfers) to the index. One
// transaction: the block, its rows and its place on the receipts retry queue
// (receipts_pending) commit together, so a block can never be stored with
// missing receipts and not be queued.
export async function writeBlock(db, view, block, receiptsByHash) {
  const transfers = view ? await blockTransfers(db, view, block, receiptsByHash) : [];
  const nfts = blockNftEvents(block, receiptsByHash);
  const names = blockNameEvents(block, receiptsByHash);
  const missing = missingReceipts(block, receiptsByHash).length;
  const blockNum = parseInt(block.number, 16);
  db.transaction(() => {
    recordBlock(db, block);
    insertBlockTxs(db, block, receiptsByHash, transfers, nfts, names);
    setReceiptsPending(db, blockNum, missing);
  }).immediate();
  return missing;
}

// Write receipts that arrived late for txs of an already indexed block
// (src/receipts-retry.js, src/backfill-receipts.js). Only the txs that now
// have a receipt are written, through the same code as the live path
// (insertBlockTxs + the transfer/NFT/name decoders), so the rows are the
// same as if the receipt had come the first time. Every write is an upsert
// keyed like the live path (tx hash, (tx hash, log index), ...), and names
// and NFT owners are worked out again from their events, so writing the same
// receipt twice changes nothing.
//
// storedHash: the block hash in the index. Checked again inside the write
// transaction, so a block unwound meanwhile (by the live loop, which runs in
// the same process, or by repair-blocks.js) is never written back.
// Returns { written, remaining } or null when the stored block changed.
export async function writeLateReceipts(db, view, block, receiptsByHash, storedHash) {
  const blockNum = parseInt(block.number, 16);
  const sub = {
    ...block,
    transactions: (block.transactions || []).filter((t) => t && t.hash && receiptsByHash[String(t.hash).toLowerCase()]),
  };
  const transfers = view && sub.transactions.length ? await blockTransfers(db, view, sub, receiptsByHash) : [];
  const nfts = blockNftEvents(sub, receiptsByHash);
  const names = blockNameEvents(sub, receiptsByHash);
  return db.transaction(() => {
    if (blockHashAt(db, blockNum) !== storedHash) return null;
    if (sub.transactions.length) insertBlockTxs(db, sub, receiptsByHash, transfers, nfts, names);
    const remaining = nullStatusTxs(db, blockNum).length;
    setReceiptsPending(db, blockNum, remaining);
    return { written: sub.transactions.length, remaining };
  }).immediate();
}

// Idempotent. INSERT OR REPLACE keys on tx hash, so re-running over already
// indexed blocks just rewrites the same rows.
export async function runIndexer({ db, rpc, view = null, batchSize = 25, pollMs = 3000, startFrom = 0 }) {
  let nextBlock = (() => {
    const stored = getMeta(db, 'last_indexed_block');
    if (stored !== null) return parseInt(stored, 10) + 1;
    if (startFrom === 'latest') return null; // resolved on first tick
    return Math.max(0, parseInt(String(startFrom), 10));
  })();

  console.log(`[indexer] starting; next block = ${nextBlock === null ? 'latest' : nextBlock}`);
  let rewound = 0; // consecutive blocks unwound by the parent-hash check

  // Resolve 'latest' once.
  if (nextBlock === null) {
    const head = await rpc.getBlockNumber();
    nextBlock = head + 1;
    console.log(`[indexer] start_from=latest resolved to block ${nextBlock}`);
  }

  // Backfill the blocks table for any block already past in last_indexed_block
  // but missing from blocks (typical when upgrading an existing db).
  // A db started with START_FROM > 0 begins at its first stored block, not
  // at 0 (it used to walk every header from genesis on each restart).
  const lastIndexed = parseInt(getMeta(db, 'last_indexed_block') || '-1', 10);
  const haveBlocks = blockCount(db);
  const firstBlock = db.prepare('SELECT MIN(number) AS n FROM blocks').get().n ?? 0;
  if (lastIndexed >= 0 && haveBlocks < lastIndexed + 1 - firstBlock) {
    console.log(`[indexer] backfilling blocks table: have ${haveBlocks}, need ${lastIndexed + 1 - firstBlock}`);
    await backfillBlocks({ db, rpc, from: firstBlock, to: lastIndexed, batchSize });
    console.log(`[indexer] blocks-table backfill complete`);
  }

  while (true) {
    let head;
    try {
      head = await rpc.getBlockNumber();
    } catch (err) {
      console.error('[indexer] head fetch failed:', err.message);
      await sleep(pollMs);
      continue;
    }

    if (nextBlock > head) {
      // Caught up. Wait for new blocks.
      await sleep(pollMs);
      continue;
    }

    // Build a batch of block-fetches.
    const end = Math.min(head, nextBlock + batchSize - 1);
    const calls = [];
    for (let n = nextBlock; n <= end; n++) {
      calls.push({ method: 'eth_getBlockByNumber', params: ['0x' + n.toString(16), true] });
    }

    let blocks;
    try {
      blocks = await rpc.batch(calls);
    } catch (err) {
      console.error('[indexer] block batch failed:', err.message);
      await sleep(pollMs);
      continue;
    }

    // nextBlock advances inside the loop, so number the batch from where it
    // started. (It used to be nextBlock + i, which skipped ahead by one more
    // every block, tripped the alignment check on the second block of every
    // batch and threw the rest of the batch away.)
    const batchStart = nextBlock;
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i];
      const expectedBlockNum = batchStart + i;
      if (!block) {
        console.error(`[indexer] block ${expectedBlockNum} returned null, retrying next tick`);
        break;
      }

      // Belt-and-suspenders alignment check: the rpc.batch fix returns
      // positional null on dropped entries, but a buggy upstream RPC
      // could also return the wrong block in the wrong slot. Verify
      // block.number matches expectedBlockNum; on mismatch, abort the
      // batch and let the next tick refetch from the correct height.
      const actualBlockNum = parseInt(block.number, 16);
      if (actualBlockNum !== expectedBlockNum) {
        console.error(`[indexer] block alignment mismatch: expected ${expectedBlockNum}, got ${actualBlockNum}; aborting batch`);
        break;
      }

      // Parent-hash check. If the block we stored at the previous height is
      // not this block's parent, the chain was rewound or reorganised after
      // we indexed it. Unwind one block and let the next tick refetch it, so
      // dead-fork txs leave the index and the real ones come in. Before
      // this, a rewind left the dead blocks indexed for good and the real
      // txs at those heights were never seen (sent txs missing from address
      // pages, 2026-10-17).
      const prevHash = expectedBlockNum > 0 ? blockHashAt(db, expectedBlockNum - 1) : null;
      if (prevHash && block.parentHash && block.parentHash.toLowerCase() !== prevHash) {
        if (rewound >= MAX_REWIND) {
          console.error(`[indexer] block ${expectedBlockNum} does not follow the stored block ${expectedBlockNum - 1}, and ${rewound} blocks were already unwound; not unwinding further. Run src/repair-blocks.js over this range.`);
          rewound = 0;
        } else {
          const n = rollbackBlock(db, expectedBlockNum - 1);
          setMeta(db, 'last_indexed_block', expectedBlockNum - 2);
          rewound++;
          console.warn(`[indexer] block ${expectedBlockNum - 1} was replaced on chain; unwound it (${n} txs) to re-index`);
          nextBlock = expectedBlockNum - 1;
          break;
        }
      }

      // Fetch receipts. gasUsed + status come from the receipt, not the tx body.
      const txs = block.transactions || [];
      const receiptsByHash = await fetchReceipts(rpc, block, expectedBlockNum);

      try {
        await writeBlock(db, view, block, receiptsByHash);
        setMeta(db, 'last_indexed_block', expectedBlockNum);
        if (rewound > 0 && expectedBlockNum > 0) rewound = Math.max(0, rewound - 1);
        if (getMeta(db, 'transfers_from_block') === null && view) setMeta(db, 'transfers_from_block', expectedBlockNum);
        if (txs.length > 0) {
          console.log(`[indexer] block ${expectedBlockNum} · ${txs.length} tx${txs.length === 1 ? '' : 's'}`);
        }
        nextBlock = expectedBlockNum + 1;
      } catch (err) {
        console.error(`[indexer] write failed for block ${expectedBlockNum}:`, err.message);
        await sleep(pollMs);
        break;
      }
    }
  }
}

// One-shot historical scan of headers only. Cheap compared to the full
// indexer (no receipts, no tx body bodies) but still gives us proposer +
// timestamp + tx count per block.
async function backfillBlocks({ db, rpc, from, to, batchSize }) {
  let cursor = from;
  while (cursor <= to) {
    const end = Math.min(to, cursor + batchSize - 1);
    const calls = [];
    for (let n = cursor; n <= end; n++) {
      calls.push({ method: 'eth_getBlockByNumber', params: ['0x' + n.toString(16), false] });
    }
    let blocks;
    try {
      blocks = await rpc.batch(calls);
    } catch (err) {
      console.error(`[backfill] batch failed at ${cursor}, retrying:`, err.message);
      await sleep(1500);
      continue;
    }
    const trx = db.transaction((rows) => {
      for (const b of rows) if (b) recordBlock(db, b);
    });
    trx(blocks);
    if (cursor % 5000 === 0 || end === to) {
      console.log(`[backfill] blocks ${cursor}-${end}`);
    }
    cursor = end + 1;
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

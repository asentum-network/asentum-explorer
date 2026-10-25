// asentum-indexer · Block scanner. Backfills from genesis (or START_FROM)
// then tails the head, writing block + tx rows into SQLite.
//
// milkie · 2026

import { getMeta, setMeta, insertBlockTxs, recordBlock, blockCount, blockHashAt, rollbackBlock } from './db.js';
import { blockTransfers } from './transfers.js';

// How far back the indexer will unwind on its own when the chain it reads no
// longer contains a block it stored. Deeper than this needs a person: run
// src/repair-blocks.js over the range instead.
const MAX_REWIND = parseInt(process.env.MAX_REWIND || '2000', 10);

// Receipts for a block's txs, keyed by lowercase tx hash.
export async function fetchReceipts(rpc, block, label = '') {
  const txs = block.transactions || [];
  const out = {};
  if (txs.length === 0) return out;
  try {
    const receipts = await rpc.batch(
      txs.map((tx) => ({ method: 'eth_getTransactionReceipt', params: [tx.hash] })),
    );
    for (let j = 0; j < txs.length; j++) {
      if (receipts[j]) out[txs[j].hash.toLowerCase()] = receipts[j];
    }
  } catch (err) {
    console.error(`[indexer] receipt batch failed for block ${label || parseInt(block.number, 16)}:`, err.message);
    // Continue without receipts. Partial index beats stalling on a transient RPC blip.
  }
  return out;
}

// Write one full block (txs, receipts, transfers) to the index.
export async function writeBlock(db, view, block, receiptsByHash) {
  const transfers = view ? await blockTransfers(db, view, block, receiptsByHash) : [];
  recordBlock(db, block);
  insertBlockTxs(db, block, receiptsByHash, transfers);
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
  const lastIndexed = parseInt(getMeta(db, 'last_indexed_block') || '-1', 10);
  const haveBlocks = blockCount(db);
  if (lastIndexed >= 0 && haveBlocks < lastIndexed + 1) {
    console.log(`[indexer] backfilling blocks table: have ${haveBlocks}, need ${lastIndexed + 1}`);
    await backfillBlocks({ db, rpc, from: 0, to: lastIndexed, batchSize });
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

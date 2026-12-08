// asentum-explorer · Homepage. Live chain stats sourced from RPC + the
// /validators node endpoint + the local indexer, plus side-by-side feeds
// of recent blocks and recent transactions.
//
// milkie · 2026

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import Layout from '@/components/Layout';
import { getBlockNumber, getBlocksByNumbers, getValidators, getChainInfo, CHAIN_NAME, CHAIN_ID } from '@/lib/rpc';
import { hexToNumber, formatAse, shortHash, relativeTime, formatAddress, addressPath, addressLabel, scrubAddresses } from '@/lib/format';
import { NameLabel } from '@/components/NameTag';
import SearchBar from '@/components/SearchBar';
import { useNow } from '@/lib/use-now';
import { Box, ArrowLeftRight } from 'lucide-react';

function Stat({ label, value, sub, color }) {
  return (
    <div className="rounded-[28px] md:rounded-[32px] bg-[#F3F5F9] p-7 md:p-8 min-w-0">
      <div className="text-[15px] md:text-[16px] font-semibold text-[#6A6A66]">{label}</div>
      <div className="fig mt-2 text-[34px] md:text-[44px] font-bold tabular-nums leading-tight truncate" style={{ color: color || 'var(--x-323232)' }}>{value}</div>
      {sub && <div className="mt-1 text-[14px] md:text-[15px] font-semibold text-[#6A6A66] truncate">{sub}</div>}
    </div>
  );
}

function Row({ href, icon: Icon, a, b, c, pill, pillGreen, right }) {
  return (
    <Link href={href} className="flex items-center gap-3 md:gap-4 border-b border-[#EFEDE8] px-4 md:px-6 py-4 last:border-b-0 hover:bg-[#FAFAF8] transition-colors">
      <span className="flex h-10 w-10 md:h-11 md:w-11 shrink-0 items-center justify-center rounded-[14px] bg-[#F3F5F9] text-[#4949DF]"><Icon size={18} /></span>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2 min-w-0"><span className="fig text-[16px] md:text-[17px] font-semibold tabular-nums truncate">{a}</span><span className="text-[13px] md:text-[14px] text-[#6A6A66] whitespace-nowrap">{b}</span></div>
        <div className="font-dm-mono truncate text-[12px] md:text-[13px] text-[#6A6A66]">{c}</div>
      </div>
      <div className="text-right flex-shrink-0">
        <span className={`inline-block rounded-full px-2.5 py-1 text-[12px] md:text-[13px] font-bold whitespace-nowrap ${pillGreen ? 'bg-[#E6F7EB] text-[#29995C]' : 'bg-[#F3F5F9] text-[#4949DF]'}`}>{pill}</span>
        <div className="mt-1.5 text-[12px] md:text-[13px] text-[#6A6A66] whitespace-nowrap">{right}</div>
      </div>
    </Link>
  );
}

const PILLS = [
  ['Blocks', '/blocks'], ['Validators', '/validators'], ['Governance', '/governance'],
  ['Names', '/names'], ['NFTs', '/nfts'], ['Contracts', '/contracts'], ['Status', '/status'],
];

const RECENT_BLOCKS = 8;
const RECENT_TXS = 8;
const ONE_ASE = 10n ** 18n;

export default function Home() {
  const [latest, setLatest] = useState(null);
  const [blocks, setBlocks] = useState([]);
  const [validators, setValidators] = useState(null);
  const [validatorMeta, setValidatorMeta] = useState({});
  const [chainMeta, setChainMeta] = useState(null);
  const [indexerStats, setIndexerStats] = useState(null);
  const [indexerHealth, setIndexerHealth] = useState(null);
  const [recentTxs, setRecentTxs] = useState(null);
  const [error, setError] = useState(null);
  const now = useNow(1000);
  // Blocks already fetched, by height, and the highest head seen. The RPC
  // pool's followers sit a block or two apart, so a later poll can report a
  // lower head than an earlier one; the list never steps back.
  const blockCache = useRef(new Map());
  const headSeen = useRef(0);

  useEffect(() => {
    let cancelled = false;
    let running = false;
    let interval;

    const refresh = async () => {
      if (running) return;
      running = true;
      try { await refreshAll(); } finally { running = false; }
    };

    const refreshAll = async () => {
      // Chain stats from RPC.
      try {
        const head = Math.max(await getBlockNumber(), headSeen.current);
        if (cancelled) return;
        headSeen.current = head;
        setLatest(head);
        const wanted = [];
        for (let n = head; n >= Math.max(0, head - RECENT_BLOCKS + 1); n--) wanted.push(n);
        const cache = blockCache.current;
        const fetched = await getBlocksByNumbers(wanted.filter((n) => !cache.has(n)), false);
        if (cancelled) return;
        for (const [n, b] of fetched) cache.set(n, b);
        for (const n of [...cache.keys()]) if (n < wanted[wanted.length - 1]) cache.delete(n);
        // Strictly descending, one row per height. A height that did not
        // load is asked for again on the next poll.
        setBlocks(wanted.map((n) => cache.get(n)).filter(Boolean));
        setError(null);
      } catch (err) {
        if (!cancelled) setError(err.message);
      }

      // Validators (count, bonded total).
      try {
        const v = await getValidators();
        if (cancelled) return;
        const list = Array.isArray(v?.validators) ? v.validators : Array.isArray(v) ? v : [];
        setValidators(list);
        let totalBonded = 0n;
        for (const x of list) {
          const stake = x.stake || x.bondedStake || x.amount || '0';
          try { totalBonded += BigInt(stake); } catch {}
        }
        setValidatorMeta({
          count: v?.count ?? list.length,
          stakingContract: v?.stakingContract,
          totalBondedWei: totalBonded.toString(),
        });
      } catch { /* optional endpoint */ }

      // Chain metadata.
      try {
        const m = await getChainInfo();
        if (!cancelled && m) setChainMeta(m);
      } catch { /* optional */ }

      // Indexer-sourced data.
      try {
        const [statsRes, txsRes, healthRes] = await Promise.all([
          fetch('/api/indexer/stats').then((r) => r.ok ? r.json() : null),
          fetch(`/api/indexer/txs/recent?limit=${RECENT_TXS}`).then((r) => r.ok ? r.json() : null),
          fetch('/api/indexer/health').then((r) => r.ok ? r.json() : null),
        ]);
        if (cancelled) return;
        if (statsRes) setIndexerStats(statsRes);
        if (txsRes) setRecentTxs(txsRes.rows || []);
        if (healthRes) setIndexerHealth(healthRes);
      } catch { /* indexer optional */ }
    };

    refresh();
    interval = setInterval(refresh, 6000);
    return () => { cancelled = true; clearInterval(interval); };
  }, []);

  const validatorCount = validatorMeta.count ?? (validators ? validators.length : null);
  const totalBondedAse = validatorMeta.totalBondedWei
    ? (BigInt(validatorMeta.totalBondedWei) / ONE_ASE).toString()
    : null;


  return (
    <Layout title="Home" description="Live blocks, transactions, validators, and indexed network stats on the Asentum chain.">
      <section className="px-[6%] pt-14 md:pt-20 text-center">
        <span className="inline-flex items-center gap-2 rounded-full bg-[#E6F7EB] px-3.5 py-1.5 text-[14px] font-semibold text-[#29995C]">
          <span className="relative flex h-2 w-2"><span className="absolute inset-0 rounded-full bg-[#29995C]" style={{ animation: 'ex-ping 1.6s ease-out infinite' }} /><span className="relative h-2 w-2 rounded-full bg-[#29995C]" /></span>
          {CHAIN_NAME} · Live
        </span>
        <h1 className="fig mt-6 text-[46px] sm:text-[64px] md:text-[96px] font-semibold leading-none tracking-[-0.02em]">
          <span className="text-[#6A6A6A]">Asentum</span> Explorer.
        </h1>
        <p className="mx-auto mt-6 max-w-[640px] text-[17px] md:text-[20px] font-medium text-[#6A6A66]">
          Every block, vote and transaction on Asentum, signed with Dilithium3.
        </p>
        <div className="mx-auto mt-10 max-w-[820px]">
          <SearchBar variant="hero" />
        </div>
        <div className="mt-6 flex flex-wrap justify-center gap-2.5">
          {PILLS.map(([l, h]) => (
            <Link key={l} href={h} className="rounded-full bg-[#F3F5F9] px-[18px] py-2.5 text-[15px] md:text-[16px] font-medium text-[#323232] hover:bg-[#E9ECF4] transition-colors">{l}</Link>
          ))}
        </div>
      </section>

      <section className="px-[6%] mt-16 grid gap-4 md:gap-5 sm:grid-cols-2 lg:grid-cols-3">
        <Stat label="Latest block" value={latest != null ? `#${latest.toLocaleString()}` : '…'} color="var(--x-4949DF)" sub={`${chainMeta?.chainName || `Asentum ${CHAIN_NAME}`} · live`} />
        <Stat label="Transactions" value={indexerStats ? indexerStats.totalTxs.toLocaleString() : '…'} sub="All-time, indexed" />
        <Stat label="Addresses" value={indexerStats ? indexerStats.distinctAddresses.toLocaleString() : '…'} sub="Seen on-chain" />
        <Stat label="Contracts" value={indexerStats ? indexerStats.contractsCreated.toLocaleString() : '…'} sub="Deployed" />
        <Stat label="Validators" value={validatorCount != null ? validatorCount.toLocaleString() : '…'} sub={totalBondedAse ? `${Number(totalBondedAse).toLocaleString()} ASE bonded` : 'Bonded validators'} />
        <Stat label="Signatures" value="Dilithium3" color="var(--x-4949DF)" sub="ML-DSA-65 · 3,309 bytes" />
      </section>

      {(indexerHealth?.lag > 5 || error) && (
        <div className="px-[6%] mt-4">
          <div className="rounded-[20px] bg-[#FDF3ED] px-5 py-3 text-[14px] font-medium">
            {indexerHealth?.lag > 5 && <p className="text-[#C4622D]">Indexer is {indexerHealth.lag} blocks behind. Catching up…</p>}
            {error && <p className="text-[#C0504D]">RPC error: {scrubAddresses(error)}</p>}
          </div>
        </div>
      )}

      <section className="px-[6%] mt-16 grid grid-cols-1 lg:grid-cols-2 gap-10 lg:gap-6">
        <div className="min-w-0">
          <div className="mb-4 flex items-center justify-between gap-4">
            <h2 className="fig text-[26px] md:text-[32px] font-semibold">Recent blocks</h2>
            <Link href="/blocks" className="fig text-[15px] md:text-[16px] font-semibold text-[#4949DF] whitespace-nowrap">All blocks →</Link>
          </div>
          <div className="overflow-hidden rounded-[28px] border border-[#EFEDE8] bg-white">
            {blocks.length === 0 ? (
              <p className="px-6 py-5 text-[15px] text-[#6A6A66]">Loading…</p>
            ) : blocks.map((b) => {
              const n = hexToNumber(b.number);
              const txCount = (b.transactions || []).length;
              return (
                <Row
                  key={n}
                  href={`/block/${n}`}
                  icon={Box}
                  a={`#${n.toLocaleString()}`}
                  b={relativeTime(b.timestamp, now)}
                  c={<>{b.hash && <span title={b.hash}>{shortHash(b.hash, 8, 6)} · </span>}{b.miner ? <>Proposer <span className="text-[#4949DF]"><NameLabel addr={b.miner}>{addressLabel(b.miner, 10, 6)}</NameLabel></span></> : 'Proposer unknown'}</>}
                  pill={`${txCount} tx${txCount === 1 ? '' : 's'}`}
                  pillGreen={txCount > 0}
                  right={b.gasUsed ? `${hexToNumber(b.gasUsed).toLocaleString()} gas` : ''}
                />
              );
            })}
          </div>
        </div>

        <div className="min-w-0">
          <div className="mb-4 flex items-center justify-between gap-4">
            <h2 className="fig text-[26px] md:text-[32px] font-semibold">Recent transactions</h2>
            <Link href="/blocks" className="fig text-[15px] md:text-[16px] font-semibold text-[#4949DF] whitespace-nowrap">All activity →</Link>
          </div>
          <div className="overflow-hidden rounded-[28px] border border-[#EFEDE8] bg-white">
            {recentTxs === null ? (
              <p className="px-6 py-5 text-[15px] text-[#6A6A66]">Loading…</p>
            ) : recentTxs.length === 0 ? (
              <p className="px-6 py-5 text-[15px] text-[#6A6A66]">No transactions indexed yet.</p>
            ) : recentTxs.map((tx) => (
              <Row
                key={tx.hash}
                href={`/tx/${tx.hash}`}
                icon={ArrowLeftRight}
                a={shortHash(tx.hash, 6, 4)}
                b={relativeTime(tx.timestamp, now)}
                c={<><NameLabel addr={tx.from_addr}>{addressLabel(tx.from_addr, 8, 4)}</NameLabel>{' → '}{tx.to_addr ? <NameLabel addr={tx.to_addr}>{addressLabel(tx.to_addr, 8, 4)}</NameLabel> : 'new contract'}</>}
                pill={`${formatAse(tx.value)} ASE`}
                pillGreen={false}
                right={`Block #${tx.block_number.toLocaleString()}`}
              />
            ))}
          </div>
        </div>
      </section>

      <section className="px-[3%] md:px-[6%] mt-16">
        <div className="rounded-[32px] md:rounded-[44px] bg-[#F3F5F9] px-6 py-12 md:px-16 md:py-16 flex flex-col gap-8 md:flex-row md:items-center md:justify-between">
          <div className="max-w-[620px]">
            <h2 className="fig text-[36px] md:text-[56px] font-semibold leading-none">Validators</h2>
            <p className="mt-4 text-[17px] md:text-[18px] font-medium text-[#6A6A66]">
              Live heartbeat over the last 200 blocks. See who is actually signing, not just who is bonded.
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <Link href="/validators" className="fig rounded-full bg-[#4949DF] px-6 py-3.5 text-[16px] md:text-[17px] font-semibold text-white hover:bg-[#3D3DC9] transition-colors">See all validators</Link>
            <Link href="/status" className="fig rounded-full bg-white px-6 py-3.5 text-[16px] md:text-[17px] font-semibold text-[#323232] hover:bg-[#FAFAF8] transition-colors">Network status</Link>
          </div>
        </div>
      </section>
    </Layout>
  );
}

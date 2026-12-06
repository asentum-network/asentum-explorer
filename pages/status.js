// asentum-explorer · /status. Live network health, moved here from the
// asentum.com redesign preview (Dec 2026). Everything on this page is real:
// block production comes from the latest blocks, RPC from timed calls made
// by this browser, the indexer from /api/indexer/health and validators from
// the shared /api/validators-snapshot. There is no stored uptime history, so
// the bars show the last 60 blocks and the checks made since the page opened.
//
// milkie · 2026

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Check, AlertTriangle, X as XIcon } from 'lucide-react';
import Layout from '@/components/Layout';
import { getBlockNumber, getBlockByNumber, CHAIN_NAME, RPC_URL } from '@/lib/rpc';
import { hexToNumber } from '@/lib/format';

const POLL_MS = 6000;
const BARS = 60;
const SLOW_BLOCK_S = 6;     // a block interval above this counts as slow
const STALL_S = 30;         // no new block for this long counts as down

const STATE = {
  ok: { label: 'Operational', dot: 'var(--x-29995C)', pill: 'bg-[#E6F7EB] text-[#29995C]', bar: '#5CC780' },
  slow: { label: 'Degraded', dot: '#D97726', pill: 'bg-[#FDF3ED] text-[#C4622D]', bar: '#F2AD33' },
  down: { label: 'Down', dot: 'var(--x-C0504D)', pill: 'bg-[#FBE9E8] text-[#C0504D]', bar: '#E07A77' },
  wait: { label: 'Checking', dot: 'var(--x-B4B4AE)', pill: 'bg-[#F3F5F9] text-[#6A6A66]', bar: 'var(--x-E8E6E1)' },
};

// Block timestamps on Asentum are milliseconds; older nodes used seconds.
const toSec = (t) => (t > 1e12 ? t / 1000 : t);
const fmt = (n) => (n == null || Number.isNaN(n) ? '…' : Number(n).toLocaleString());

function Bars({ items, empty }) {
  // items: array of state keys, oldest first. Pads on the left with empties.
  const pad = Math.max(0, BARS - items.length);
  const all = [...Array(pad).fill(null), ...items.slice(-BARS)];
  return (
    <div className="mt-4 flex h-8 gap-[2px] md:gap-[3px]">
      {all.map((k, i) => (
        <span key={i} className="flex-1 rounded-[3px]" style={{ background: k ? STATE[k].bar : empty }} />
      ))}
    </div>
  );
}

function Component({ name, desc, state, detail, bars, left, right }) {
  const st = STATE[state] || STATE.wait;
  return (
    <div className="border-b border-[#EFEDE8] px-5 md:px-8 py-6 last:border-b-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="h-2.5 w-2.5 rounded-full" style={{ background: st.dot }} />
        <span className="fig text-[18px] md:text-[20px] font-semibold">{name}</span>
        <span className="hidden sm:block flex-1 text-[15px] font-medium text-[#6A6A66] truncate">{desc}</span>
        <span className={`ml-auto rounded-full px-3 py-1 text-[13px] font-bold ${st.pill}`}>{st.label}</span>
      </div>
      <div className="sm:hidden mt-1 text-[14px] font-medium text-[#6A6A66]">{desc}</div>
      {bars && <Bars items={bars} empty="var(--x-F0EFEB)" />}
      <div className="mt-2 flex justify-between gap-3 text-[13px] font-medium text-[#6A6A66]">
        <span>{left}</span>
        <span className="font-bold text-[#323232] text-center">{detail}</span>
        <span>{right}</span>
      </div>
    </div>
  );
}

export default function StatusPage() {
  const [head, setHead] = useState(null);
  const [intervals, setIntervals] = useState([]);   // seconds between the last 60 blocks, oldest first
  const [headSeenAt, setHeadSeenAt] = useState(null); // local time the head last moved
  const [now, setNow] = useState(() => Date.now() / 1000);
  const [rpcChecks, setRpcChecks] = useState([]);   // { ok, ms }
  const [idxChecks, setIdxChecks] = useState([]);   // { ok, lag }
  const [snap, setSnap] = useState(null);
  const [snapErr, setSnapErr] = useState(false);
  const blockCache = useRef(new Map());

  // Head, block intervals and RPC latency.
  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      const t0 = performance.now();
      let n;
      try {
        n = await getBlockNumber();
      } catch {
        if (!cancelled) setRpcChecks((c) => [...c, { ok: false }].slice(-BARS));
        return;
      }
      const ms = Math.round(performance.now() - t0);
      if (cancelled) return;
      setRpcChecks((c) => [...c, { ok: true, ms }].slice(-BARS));
      setHead((prev) => { if (prev !== n) setHeadSeenAt(Date.now() / 1000); return n; });
      const want = [];
      for (let k = n; k > n - (BARS + 1) && k >= 0; k--) if (!blockCache.current.has(k)) want.push(k);
      // Fetch only what is new; the first load pulls 61 headers once.
      const got = await Promise.all(want.map((k) => getBlockByNumber(k, false).catch(() => null)));
      got.forEach((b) => { if (b) blockCache.current.set(hexToNumber(b.number), toSec(hexToNumber(b.timestamp))); });
      for (const k of [...blockCache.current.keys()]) if (k < n - BARS - 1) blockCache.current.delete(k);
      const iv = [];
      for (let k = n - BARS + 1; k <= n; k++) {
        const a = blockCache.current.get(k - 1); const b = blockCache.current.get(k);
        if (a != null && b != null) iv.push(Math.max(0, b - a));
      }
      if (cancelled) return;
      setIntervals(iv);
    };
    tick();
    const id = setInterval(tick, POLL_MS);
    const clock = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => { cancelled = true; clearInterval(id); clearInterval(clock); };
  }, []);

  // Indexer health.
  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      try {
        const r = await fetch('/api/indexer/health');
        const j = r.ok ? await r.json() : null;
        if (!cancelled) setIdxChecks((c) => [...c, { ok: !!j, lag: j?.lag ?? null }].slice(-BARS));
      } catch {
        if (!cancelled) setIdxChecks((c) => [...c, { ok: false }].slice(-BARS));
      }
    };
    tick();
    const id = setInterval(tick, POLL_MS);
    return () => { cancelled = true; clearInterval(id); };
  }, []);

  // Validator set (shared 30 s server snapshot).
  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      try {
        const r = await fetch('/api/validators-snapshot');
        const j = await r.json();
        if (!r.ok) throw new Error();
        if (!cancelled) { setSnap(j); setSnapErr(false); }
      } catch {
        if (!cancelled) setSnapErr(true);
      }
    };
    tick();
    const id = setInterval(tick, 30_000);
    return () => { cancelled = true; clearInterval(id); };
  }, []);

  // ── Derived state ────────────────────────────────────────────────────
  const recent = intervals.slice(-20);
  const blockTime = recent.length ? recent.reduce((a, b) => a + b, 0) / recent.length : null;
  // Measured against this browser's clock, so validator clock skew does not matter.
  const sinceLast = headSeenAt != null ? Math.max(0, Math.round(now - headSeenAt)) : null;
  const blockBars = intervals.map((s) => (s > SLOW_BLOCK_S * 3 ? 'down' : s > SLOW_BLOCK_S ? 'slow' : 'ok'));
  const blockState = head == null ? (rpcChecks.length && !rpcChecks.at(-1).ok ? 'down' : 'wait')
    : sinceLast != null && sinceLast > STALL_S ? 'down'
    : blockTime != null && blockTime > SLOW_BLOCK_S ? 'slow' : 'ok';

  const rpcBars = rpcChecks.map((c) => (!c.ok ? 'down' : c.ms > 1500 ? 'slow' : 'ok'));
  const lastRpc = rpcChecks.at(-1);
  const rpcState = !lastRpc ? 'wait' : !lastRpc.ok ? 'down' : lastRpc.ms > 1500 ? 'slow' : 'ok';
  const rpcOkPct = rpcChecks.length ? (rpcChecks.filter((c) => c.ok).length / rpcChecks.length) * 100 : null;

  const idxBars = idxChecks.map((c) => (!c.ok ? 'down' : c.lag > 20 ? 'slow' : 'ok'));
  const lastIdx = idxChecks.at(-1);
  const idxState = !lastIdx ? 'wait' : !lastIdx.ok ? 'down' : lastIdx.lag > 20 ? 'slow' : 'ok';

  const vals = Array.isArray(snap?.validators) ? snap.validators : Array.isArray(snap?.validators?.validators) ? snap.validators.validators : [];
  const signing = vals.length ? vals.filter((v) => v.committeeState === 'signing').length : null;
  const finalized = snap?.consensus?.finalized != null ? Number(snap.consensus.finalized) : null;
  const finalityGap = finalized != null && head != null ? Math.max(0, head - finalized) : null;
  const consState = snapErr && !snap ? 'down' : !snap ? 'wait' : finalityGap != null && finalityGap > 50 ? 'slow' : 'ok';

  const states = [blockState, rpcState, idxState, consState];
  const overall = states.includes('down') ? 'down' : states.includes('slow') ? 'slow' : states.every((s) => s === 'wait') ? 'wait' : 'ok';
  const HEAD = {
    ok: ['All systems operational', 'bg-[#E6F7EB]', 'var(--x-29995C)', Check],
    slow: ['Some systems degraded', 'bg-[#FDF3ED]', '#D97726', AlertTriangle],
    down: ['Partial outage', 'bg-[#FBE9E8]', 'var(--x-C0504D)', XIcon],
    wait: ['Checking the network…', 'bg-[#F3F5F9]', 'var(--x-B4B4AE)', Check],
  }[overall];
  const HeadIcon = HEAD[3];
  const rpcHost = RPC_URL.replace(/^https?:\/\//, '').replace(/\/+$/, '');

  return (
    <Layout title="Status" description="Live health of the Asentum chain, RPC, indexer and validators.">
      <section className="px-[6%] pt-14 md:pt-20 text-center">
        <h1 className="fig text-[46px] sm:text-[64px] md:text-[96px] font-semibold leading-none tracking-[-0.02em]">
          <span className="text-[#6A6A6A]">Asentum</span> Status.
        </h1>
        <p className="mx-auto mt-6 max-w-[640px] text-[17px] md:text-[20px] font-medium text-[#6A6A66]">
          Live health of the chain, RPC and explorer. Updated every few seconds.
        </p>
      </section>

      <section className="px-[6%] mt-12">
        <div className={`flex flex-col items-start gap-5 rounded-[28px] md:rounded-[32px] px-6 py-7 sm:flex-row sm:items-center md:px-10 md:py-8 ${HEAD[1]}`}>
          <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full text-white" style={{ background: HEAD[2] }}><HeadIcon size={28} /></span>
          <div className="flex-1 min-w-0">
            <div className="fig text-[26px] md:text-[32px] font-semibold">{HEAD[0]}</div>
            <div className="text-[16px] font-medium text-[#6A6A66]">
              Asentum {CHAIN_NAME} · {head != null ? `block #${fmt(head)}` : 'checking…'}{sinceLast != null && sinceLast > POLL_MS / 1000 * 2 ? ` · no new block for ${sinceLast}s` : ''}
            </div>
          </div>
          <a href="https://t.me/asentum" className="fig rounded-full bg-white px-6 py-3.5 text-[16px] md:text-[17px] font-semibold text-[#323232] hover:bg-[#FAFAF8] transition-colors">Updates on Telegram</a>
        </div>

        <div className="mt-4 md:mt-5 grid grid-cols-2 gap-4 md:gap-5 lg:grid-cols-4">
          {[
            ['Block height', head != null ? fmt(head) : '…', finalized != null ? `Finalized #${fmt(finalized)}` : 'Live', 'var(--x-4949DF)'],
            ['Block time', blockTime != null ? `${blockTime.toFixed(1)}s` : '…', 'Average, last 20 blocks'],
            ['Validators signing', signing != null ? fmt(signing) : '…', vals.length ? `of ${fmt(vals.length)} bonded` : 'Live'],
            ['RPC latency', lastRpc?.ok ? `${lastRpc.ms}ms` : '…', 'From your browser'],
          ].map(([l, v, s, c]) => (
            <div key={l} className="rounded-[24px] md:rounded-[28px] bg-[#F3F5F9] p-5 md:p-7 min-w-0">
              <div className="text-[14px] md:text-[15px] font-semibold text-[#6A6A66]">{l}</div>
              <div className="fig mt-1 text-[26px] md:text-[40px] font-bold tabular-nums truncate" style={{ color: c || 'var(--x-323232)' }}>{v}</div>
              <div className="text-[13px] md:text-[14px] font-semibold text-[#6A6A66] truncate">{s}</div>
            </div>
          ))}
        </div>
      </section>

      <section className="px-[6%] mt-16 md:mt-20">
        <div className="mb-6 flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
          <h2 className="fig text-[32px] md:text-[40px] font-semibold">Components</h2>
          <span className="text-[15px] md:text-[16px] font-medium text-[#6A6A66]">Live checks, refreshed every {POLL_MS / 1000}s</span>
        </div>
        <div className="space-y-5 md:space-y-6">
          <div className="overflow-hidden rounded-[28px] border border-[#EFEDE8] bg-white">
            <div className="px-5 md:px-8 py-4 text-[13px] font-semibold uppercase tracking-[0.08em] text-[#6A6A66] bg-[#F3F5F9]/60">Network</div>
            <Component
              name="Block production"
              desc="One bar per block, coloured by the gap since the block before"
              state={blockState}
              bars={blockBars}
              left={`Block #${head != null ? fmt(head - BARS + 1) : '…'}`}
              detail={blockTime != null ? `~${blockTime.toFixed(1)}s per block` : '…'}
              right="Latest"
            />
            <Component
              name="Finality"
              desc="Validators signing and finalising blocks"
              state={consState}
              left={finalized != null ? `Finalized #${fmt(finalized)}` : '…'}
              detail={finalityGap != null ? `${fmt(finalityGap)} block${finalityGap === 1 ? '' : 's'} behind head` : '…'}
              right={signing != null ? `${fmt(signing)} signing` : ''}
            />
          </div>

          <div className="overflow-hidden rounded-[28px] border border-[#EFEDE8] bg-white">
            <div className="px-5 md:px-8 py-4 text-[13px] font-semibold uppercase tracking-[0.08em] text-[#6A6A66] bg-[#F3F5F9]/60">Access</div>
            <Component
              name="Public RPC"
              desc={rpcHost}
              state={rpcState}
              bars={rpcBars}
              left="Since you opened this page"
              detail={rpcOkPct != null ? `${rpcOkPct.toFixed(rpcOkPct === 100 ? 0 : 1)}% of ${rpcChecks.length} checks ok` : '…'}
              right="Now"
            />
            <Component
              name="Explorer indexer"
              desc="Transactions, addresses, names and tokens"
              state={idxState}
              bars={idxBars}
              left="Since you opened this page"
              detail={lastIdx?.ok ? (lastIdx.lag != null ? `${fmt(lastIdx.lag)} block${lastIdx.lag === 1 ? '' : 's'} behind` : 'In sync') : lastIdx ? 'Not responding' : '…'}
              right="Now"
            />
          </div>
        </div>
        <p className="mt-6 text-[14px] font-medium text-[#6A6A66]">
          Something looks off? Tell us on <a href="https://t.me/asentum" className="text-[#4949DF] hover:underline">Telegram</a>, or check the <Link href="/validators" className="text-[#4949DF] hover:underline">validators page</Link> for who is signing.
        </p>
      </section>
    </Layout>
  );
}

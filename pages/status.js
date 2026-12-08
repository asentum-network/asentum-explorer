// asentum-explorer · /status. Health of the chain and every public Asentum
// service. The banner, components, uptime bars, charts and incidents come
// from the status collector (status/, proxied at /api/status), which checks
// everything once a minute and keeps the history. The four tiles on top are
// measured live by this browser (head, block time, signing set, RPC time).
//
// The collector went live on 6 Dec 2026, so the window is labelled from its
// first check, never as a longer period than there is data for.
//
// milkie · 2026

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Check, AlertTriangle, X as XIcon } from 'lucide-react';
import Layout from '@/components/Layout';
import { UptimeBar, LineChart, STATE_COLOR, groupIncidents, duration, utcStamp, utcDay } from '@/components/StatusHistory';
import { getBlockNumber, getBlockByNumber, CHAIN_NAME } from '@/lib/rpc';
import { hexToNumber } from '@/lib/format';
import { useNow } from '@/lib/use-now';

const POLL_MS = 6000;
const HISTORY_MS = 60_000;
const WINDOW_HOURS = 168;   // ask for a week; the collector trims to its first check
const BLOCKS = 20;          // live block time, averaged over this many blocks
const GROUPS = ['Network', 'Access', 'Apps'];
const INCIDENTS_SHOWN = 12;

const STATE = {
  ok: { label: 'Operational', dot: 'var(--x-29995C)', pill: 'bg-[#E6F7EB] text-[#29995C]' },
  degraded: { label: 'Degraded', dot: '#D97726', pill: 'bg-[#FDF3ED] text-[#C4622D]' },
  down: { label: 'Down', dot: 'var(--x-C0504D)', pill: 'bg-[#FBE9E8] text-[#C0504D]' },
  unknown: { label: 'Checking', dot: 'var(--x-B4B4AE)', pill: 'bg-[#F3F5F9] text-[#6A6A66]' },
};

const toSec = (t) => (t > 1e12 ? t / 1000 : t);
const fmt = (n) => (n == null || Number.isNaN(n) ? '…' : Number(n).toLocaleString('en-US'));
// Never round 99.996% up to 100%: only a clean record reads 100%.
const pct = (x) => (x == null ? '…' : x >= 1 ? '100%' : `${(Math.floor(x * 10000) / 100).toFixed(2)}%`);
const ago = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 90 ? `${s} s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
};
const per = (min) => (min >= 60 ? `${min / 60} h` : `${min} min`);

async function getJson(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(String(r.status));
  return r.json();
}

function ComponentRow({ c, hist, from, bucketMs, windowLabel }) {
  const st = STATE[c.state] || STATE.unknown;
  return (
    <div className="border-b border-[#EFEDE8] px-5 md:px-8 py-6 last:border-b-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: st.dot }} />
        <span className="fig text-[18px] md:text-[20px] font-semibold">{c.name}</span>
        <span className="hidden sm:block min-w-0 flex-1 text-[15px] font-medium text-[#6A6A66] truncate">{c.desc}</span>
        <span className={`ml-auto rounded-full px-3 py-1 text-[13px] font-bold ${st.pill}`}>{st.label}</span>
      </div>
      <div className="sm:hidden mt-1 text-[14px] font-medium text-[#6A6A66]">{c.desc}</div>
      {hist ? <UptimeBar states={hist.states} bad={hist.bad} from={from} bucketMs={bucketMs} /> : <div className="mt-4 h-8 rounded-[3px] bg-[#F3F5F9]" />}
      <div className="mt-2 flex items-start justify-between gap-3 text-[13px] font-medium text-[#6A6A66]">
        <span className="shrink-0">{windowLabel}</span>
        <span className="min-w-0 text-center font-bold text-[#323232]">{c.detail || '…'}</span>
        <span className="shrink-0 text-right">{hist?.up != null ? `${pct(hist.up)} up` : 'Now'}</span>
      </div>
    </div>
  );
}

export default function StatusPage() {
  const now = useNow(1000);
  const [summary, setSummary] = useState(null);
  const [hist, setHist] = useState(null);
  const [histErr, setHistErr] = useState(false);
  const [allIncidents, setAllIncidents] = useState(false);

  // Live, from this browser.
  const [head, setHead] = useState(null);
  const [intervals, setIntervals] = useState([]);
  const [rpcMs, setRpcMs] = useState(null);
  const [snap, setSnap] = useState(null);
  const blockCache = useRef(new Map());

  // Collector: current state and bucketed history.
  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      const [s, h] = await Promise.allSettled([
        getJson('/api/status/summary'),
        getJson(`/api/status/history?hours=${WINDOW_HOURS}`),
      ]);
      if (cancelled) return;
      if (s.status === 'fulfilled') setSummary(s.value);
      if (h.status === 'fulfilled') { setHist(h.value); setHistErr(false); } else setHistErr(true);
    };
    tick();
    const id = setInterval(tick, HISTORY_MS);
    return () => { cancelled = true; clearInterval(id); };
  }, []);

  // Head, block time and RPC answer time.
  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      const t0 = performance.now();
      let n;
      try { n = await getBlockNumber(); } catch { if (!cancelled) setRpcMs(null); return; }
      if (cancelled) return;
      setRpcMs(Math.round(performance.now() - t0));
      setHead(n);
      const want = [];
      for (let k = n; k > n - (BLOCKS + 1) && k >= 0; k--) if (!blockCache.current.has(k)) want.push(k);
      const got = await Promise.all(want.map((k) => getBlockByNumber(k, false).catch(() => null)));
      got.forEach((b) => { if (b) blockCache.current.set(hexToNumber(b.number), toSec(hexToNumber(b.timestamp))); });
      for (const k of [...blockCache.current.keys()]) if (k < n - BLOCKS - 1) blockCache.current.delete(k);
      const iv = [];
      for (let k = n - BLOCKS + 1; k <= n; k++) {
        const a = blockCache.current.get(k - 1), b = blockCache.current.get(k);
        if (a != null && b != null) iv.push(Math.max(0, b - a));
      }
      if (!cancelled) setIntervals(iv);
    };
    tick();
    const id = setInterval(tick, POLL_MS);
    return () => { cancelled = true; clearInterval(id); };
  }, []);

  // Validator set (shared 30 s server snapshot).
  useEffect(() => {
    let cancelled = false;
    const tick = () => getJson('/api/validators-snapshot').then((j) => { if (!cancelled) setSnap(j); }).catch(() => {});
    tick();
    const id = setInterval(tick, 30_000);
    return () => { cancelled = true; clearInterval(id); };
  }, []);

  // ── Derived ──────────────────────────────────────────────────────────
  const blockTime = intervals.length ? intervals.reduce((a, b) => a + b, 0) / intervals.length : null;
  const vals = Array.isArray(snap?.validators) ? snap.validators : Array.isArray(snap?.validators?.validators) ? snap.validators.validators : [];
  const signing = vals.length ? vals.filter((v) => v.committeeState === 'signing').length : null;
  const finalized = snap?.consensus?.finalized != null ? Number(snap.consensus.finalized) : null;

  const comps = summary?.components || [];
  const byId = Object.fromEntries(comps.map((c) => [c.id, c]));
  const names = Object.fromEntries(comps.map((c) => [c.id, c.name]));
  const stale = summary?.checkedAt != null && now - summary.checkedAt > 5 * 60_000;
  const coreDown = ['chain.blocks', 'chain.finality'].some((id) => byId[id]?.state === 'down');
  const overall = !summary ? 'wait' : stale ? 'stale' : summary.overall === 'down' ? (coreDown ? 'major' : 'down') : summary.overall;
  const HEADS = {
    ok: ['All systems operational', 'bg-[#E6F7EB]', 'var(--x-29995C)', Check],
    degraded: ['Some systems degraded', 'bg-[#FDF3ED]', '#D97726', AlertTriangle],
    down: ['Partial outage', 'bg-[#FBE9E8]', 'var(--x-C0504D)', XIcon],
    major: ['Major outage', 'bg-[#FBE9E8]', 'var(--x-C0504D)', XIcon],
    stale: ['Status checks are delayed', 'bg-[#F3F5F9]', 'var(--x-B4B4AE)', AlertTriangle],
    wait: ['Checking the network…', 'bg-[#F3F5F9]', 'var(--x-B4B4AE)', Check],
  };
  const HEAD = HEADS[overall] || HEADS.wait;
  const HeadIcon = HEAD[3];
  const notOk = comps.filter((c) => c.state === 'degraded' || c.state === 'down');

  const bucketMs = hist ? hist.bucketMin * 60_000 : 0;
  const trimmed = !!hist && hist.since != null && hist.since > hist.to - WINDOW_HOURS * 3600_000;
  const days = Math.round(WINDOW_HOURS / 24);
  const windowLabel = !hist ? '…' : trimmed ? `Since ${utcDay(hist.since)}` : `${days} days ago`;
  const windowLong = !hist ? '' : trimmed
    ? `Since checks began, ${utcStamp(hist.since)} · ${per(hist.bucketMin)} per bar`
    : `Last ${days} days · ${per(hist.bucketMin)} per bar`;
  const sr = hist?.series;
  const incidents = hist ? groupIncidents(hist.incidents || [], names) : [];

  return (
    <Layout title="Status" description="Health and uptime history of the Asentum chain, RPC, explorer and apps.">
      <section className="px-[6%] pt-14 md:pt-20 text-center">
        <h1 className="fig text-[46px] sm:text-[64px] md:text-[96px] font-semibold leading-none tracking-[-0.02em]">
          <span className="text-[#6A6A6A]">Asentum</span> Status.
        </h1>
        <p className="mx-auto mt-6 max-w-[640px] text-[17px] md:text-[20px] font-medium text-[#6A6A66]">
          Health of the chain, RPC, explorer and apps. Checked every minute, with the history kept.
        </p>
      </section>

      <section className="px-[6%] mt-12">
        <div className={`flex flex-col items-start gap-5 rounded-[28px] md:rounded-[32px] px-6 py-7 sm:flex-row sm:items-center md:px-10 md:py-8 ${HEAD[1]}`}>
          <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full text-white" style={{ background: HEAD[2] }}><HeadIcon size={28} /></span>
          <div className="flex-1 min-w-0">
            <div className="fig text-[26px] md:text-[32px] font-semibold">{HEAD[0]}</div>
            <div className="text-[16px] font-medium text-[#6A6A66]">
              Asentum {CHAIN_NAME}
              {summary?.checkedAt ? ` · last checked ${ago(now - summary.checkedAt)}` : ''}
              {notOk.length > 0 && ` · ${notOk.map((c) => c.name).join(', ')}`}
            </div>
          </div>
          <a href="https://t.me/asentum" className="fig rounded-full bg-white px-6 py-3.5 text-[16px] md:text-[17px] font-semibold text-[#323232] hover:bg-[#FAFAF8] transition-colors">Updates on Telegram</a>
        </div>

        <div className="mt-4 md:mt-5 grid grid-cols-2 gap-4 md:gap-5 lg:grid-cols-4">
          {[
            ['Block height', head != null ? fmt(head) : '…', finalized != null ? `Finalized #${fmt(finalized)}` : 'Live', 'var(--x-4949DF)'],
            ['Block time', blockTime != null ? `${blockTime.toFixed(1)}s` : '…', `Average, last ${BLOCKS} blocks`],
            ['Validators signing', signing != null ? fmt(signing) : '…', vals.length ? `of ${fmt(vals.length)} bonded` : 'Live'],
            ['RPC latency', rpcMs != null ? `${rpcMs}ms` : '…', 'From your browser'],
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
          <span className="text-[15px] md:text-[16px] font-medium text-[#6A6A66]">{windowLong}</span>
        </div>
        {histErr && !hist && (
          <div className="mb-5 rounded-[20px] bg-[#F3F5F9] px-5 py-4 text-[14px] font-medium text-[#6A6A66]">History is not loading right now. The current state below still updates.</div>
        )}
        <div className="space-y-5 md:space-y-6">
          {GROUPS.map((g) => {
            const list = comps.filter((c) => c.group === g);
            if (!list.length && summary) return null;
            return (
              <div key={g} className="overflow-hidden rounded-[28px] border border-[#EFEDE8] bg-white">
                <div className="px-5 md:px-8 py-4 text-[13px] font-semibold uppercase tracking-[0.08em] text-[#6A6A66] bg-[#F3F5F9]/60">{g}</div>
                {list.length ? list.map((c) => (
                  <ComponentRow key={c.id} c={c} hist={hist?.components?.[c.id]} from={hist?.from} bucketMs={bucketMs} windowLabel={windowLabel} />
                )) : <div className="px-5 md:px-8 py-6 text-[14px] font-medium text-[#6A6A66]">Loading…</div>}
              </div>
            );
          })}
        </div>
        <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-[13px] font-medium text-[#6A6A66]">
          {[['o', 'Operational'], ['d', 'Degraded'], ['x', 'Down'], ['-', 'No checks']].map(([k, l]) => (
            <span key={k} className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-[2px]" style={{ background: STATE_COLOR[k] }} />{l}</span>
          ))}
          <span>Each bar shows the worst check in its period; hover or tap for detail. Uptime counts degraded as up.</span>
        </div>
      </section>

      {sr && (
        <section className="px-[6%] mt-16 md:mt-20">
          <div className="mb-6 flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
            <h2 className="fig text-[32px] md:text-[40px] font-semibold">Network</h2>
            <span className="text-[15px] md:text-[16px] font-medium text-[#6A6A66]">Average per bar from the minute checks · times in UTC</span>
          </div>
          <div className="grid gap-4 md:gap-5 lg:grid-cols-2">
            <LineChart title="Block time" sub="Seconds per block, from the head height between checks" main={sr.blockTime} from={hist.from} bucketMs={bucketMs} unit=" s" digits={2} />
            <LineChart title="Finality lag" sub="Blocks between the newest block and the finalized one"
              main={sr.finality.map((v) => v?.[0] ?? null)} peak={sr.finality.map((v) => v?.[1] ?? null)}
              from={hist.from} bucketMs={bucketMs} unit=" blocks" digits={1} />
            <LineChart title="Community validators" sub="Share of community stake voting on time"
              main={sr.community} from={hist.from} bucketMs={bucketMs} unit="%" digits={1} fixedTop={100}
              goal={66.7} goalLabel="Goal 66.7%" mainLabel="On time" />
            <LineChart title="Public RPC" sub="Answer time of eth_blockNumber, measured from the explorer"
              main={sr.rpc.map((v) => v?.[0] ?? null)} peak={sr.rpc.map((v) => v?.[1] ?? null)}
              from={hist.from} bucketMs={bucketMs} unit=" ms" />
          </div>
        </section>
      )}

      <section className="px-[6%] mt-16 md:mt-20">
        <div className="mb-6 flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
          <h2 className="fig text-[32px] md:text-[40px] font-semibold">Incidents</h2>
          <span className="text-[15px] md:text-[16px] font-medium text-[#6A6A66]">Opened after 3 failed checks in a row, closed after 3 good ones</span>
        </div>
        <div className="overflow-hidden rounded-[28px] border border-[#EFEDE8] bg-white">
          {!hist ? (
            <div className="px-5 md:px-8 py-6 text-[14px] font-medium text-[#6A6A66]">{histErr ? 'Incident history is not loading right now.' : 'Loading…'}</div>
          ) : incidents.length === 0 ? (
            <div className="px-5 md:px-8 py-6 text-[15px] font-medium text-[#6A6A66]">No incidents {trimmed ? `since ${utcDay(hist.since)}` : 'in this period'}.</div>
          ) : (allIncidents ? incidents : incidents.slice(0, INCIDENTS_SHOWN)).map((r) => {
            const st = STATE[r.worst] || STATE.down;
            const open = r.ended == null;
            return (
              <div key={r.id} className="border-b border-[#EFEDE8] px-5 md:px-8 py-5 last:border-b-0">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className={`rounded-full px-3 py-1 text-[12px] font-bold ${open ? st.pill : 'bg-[#F3F5F9] text-[#6A6A66]'}`}>{open ? 'Ongoing' : 'Resolved'}</span>
                  <span className="fig min-w-0 text-[17px] font-semibold">{r.names.join(', ')}</span>
                  <span className="flex items-center gap-1.5 text-[13px] font-semibold text-[#6A6A66]">
                    <span className="h-2 w-2 rounded-full" style={{ background: st.dot }} />{st.label}
                  </span>
                </div>
                <div className="mt-1.5 text-[14px] font-medium text-[#323232]">{r.detail || 'No detail'}</div>
                {r.note && <div className="mt-1 text-[14px] font-medium text-[#4949DF]">{r.note}</div>}
                <div className="mt-1 text-[13px] font-medium text-[#6A6A66]">
                  {utcStamp(r.started)} · {open ? `for ${duration(now - r.started)} so far` : `lasted ${duration(r.ended - r.started)}`}
                </div>
              </div>
            );
          })}
          {!allIncidents && incidents.length > INCIDENTS_SHOWN && (
            <button type="button" onClick={() => setAllIncidents(true)} className="w-full px-5 md:px-8 py-4 text-left text-[14px] font-semibold text-[#4949DF] hover:bg-[#F3F5F9]">
              Show all {incidents.length} incidents
            </button>
          )}
        </div>
        <p className="mt-6 text-[14px] font-medium text-[#6A6A66]">
          Something looks off? Tell us on <a href="https://t.me/asentum" className="text-[#4949DF] hover:underline">Telegram</a>, or check the <Link href="/validators" className="text-[#4949DF] hover:underline">validators page</Link> for who is signing.
        </p>
      </section>
    </Layout>
  );
}

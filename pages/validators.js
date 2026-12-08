// asentum-explorer · Validators page. Since 2026-10-11 it reads one shared
// snapshot (/api/validators-snapshot, rebuilt every 30 s on the server) that
// bundles these node endpoints plus balances and proposer stats:
//   /validators         full bonded set (stake, status, participation)
//   /participation      per-validator heartbeat over a sliding window
//                         (signedBlocks, participationRatio, last seen)
//   /consensus/state    current scheduled proposer (height/round/proposer)
//
// Replaces the older "recent proposers via indexer" flow; those counts
// were a proxy for liveness. Phase B's heartbeat data is the ground truth.
//
// milkie · 2026

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import Layout from '@/components/Layout';
import { formatAddress, hexToAse1, toAse1, toHexAddress, addressPath, scrubAddresses, formatAseFixed, formatAseExact } from '@/lib/format';
import { NameLabel } from '@/components/NameTag';
import { ChevronLeft, ChevronRight } from 'lucide-react';

// Shorten an ase1 address for the table: ase1 + 4, then the last 4.
function shortAse1(addr) {
  const d = formatAddress(addr);
  if (typeof d === 'string' && d.startsWith('ase1') && d.length > 16) return `${d.slice(0, 8)}…${d.slice(-4)}`;
  return d;
}

const ONE_ASE = 10n ** 18n;

function weiToBig(w) {
  try { return BigInt(w || '0'); } catch { return 0n; }
}
const PAGE_SIZE = 50;
// Heartbeat window. 200 blocks at ~4-5s = ~15 minutes, long enough for a
// briefly-restarted validator not to look dormant, short enough that real
// outages surface quickly.
const HEARTBEAT_LOOKBACK = 200;
// Dormancy cap. A validator that has not signed for more than this many
// blocks behind the head is hidden from the list and the stats. A validator
// that has never signed is hidden once it has been bonded for longer than
// this. Anyone currently in the signing committee is always shown.
const DORMANT_HIDE_AFTER_BLOCKS = 5000;

function toHeight(x) {
  if (x == null || x === '') return null;
  const n = parseInt(x, 10);
  return Number.isFinite(n) ? n : null;
}

// True when the validator should be hidden under the dormancy cap. Uses
// lastVotedHeight from the node's /validators, which persists across
// heartbeat windows, and falls back to the bond height for validators that
// have never signed.
function isHiddenDormant(v, head, seated) {
  if (seated) return false;
  if (head == null) return false;
  if (v.committeeState === 'signing') return false;
  const lastVoted = toHeight(v.lastVotedHeight);
  if (lastVoted != null && lastVoted > 0) {
    return head - lastVoted > DORMANT_HIDE_AFTER_BLOCKS;
  }
  // Never signed. Give it the cap window from its bond height; with no bond
  // height at all, being outside the committee is enough to hide it.
  const bondedAt = toHeight(v.bondedAt);
  if (bondedAt != null) return head - bondedAt > DORMANT_HIDE_AFTER_BLOCKS;
  return true;
}

function Stat({ label, value, sub, color }) {
  return (
    <div className="rounded-[24px] md:rounded-[28px] bg-[#F3F5F9] p-6 md:p-7 min-w-0">
      <p className="text-[14px] md:text-[15px] font-semibold text-[#6A6A66]">{label}</p>
      <p className="fig mt-1 text-[30px] md:text-[40px] font-bold tabular-nums leading-tight" style={{ color: color || 'var(--x-323232)' }}>{value}</p>
      {sub && <p className="text-[13px] md:text-[14px] font-semibold text-[#6A6A66] mt-0.5">{sub}</p>}
    </div>
  );
}

// Committee-state palette. Signing = in the active committee and voting.
// waiting_epoch_entry = bonded but sitting outside the active committee
// until the next epoch entry window; will auto-join. dormant = was in the
// committee, missed enough blocks to be dropped, will re-join at next
// epoch entry. pending_bond = bond tx accepted, activation delay pending.
// tombstoned = slashed out.
const STATUS_STYLE = {
  // seated = holds a seat in the current epoch's committee (/v3/committee).
  // Since the committee lottery a seat is either a core seat (top stakes)
  // or a lottery seat (drawn by stake from the rest).
  seated:               { label: 'SEATED',        color: 'var(--x-29995C)', bg: 'var(--x-EEF8F1)', border: 'var(--x-CDEBD6)' },
  core:                 { label: 'Seated · Core',    color: 'var(--x-29995C)', bg: 'var(--x-EEF8F1)', border: 'var(--x-CDEBD6)' },
  lottery:              { label: 'Seated · Lottery', color: '#1F9E8E', bg: 'var(--x-EAF7F5)', border: 'var(--x-CDEDE8)' },
  // signing = signed recently, but not necessarily seated this epoch.
  signing:              { label: 'Active',        color: '#2B7FD9', bg: 'var(--x-EBF4FC)', border: 'var(--x-CFE3F7)' },
  waiting_epoch_entry:  { label: 'Waiting epoch', color: 'var(--x-4949DF)', bg: 'var(--x-F1F0FF)', border: 'var(--x-DCD9F7)' },
  dormant:              { label: 'Dormant',       color: 'var(--x-C4622D)', bg: 'var(--x-FDF3ED)', border: 'var(--x-F5D3BE)' },
  pending_bond:         { label: 'Pending bond',  color: 'var(--x-6A6A66)', bg: 'var(--x-F3F5F9)', border: 'var(--x-DCD9D3)' },
  tombstoned:           { label: 'Tombstoned',    color: 'var(--x-C0504D)', bg: 'var(--x-FBE9E8)', border: 'var(--x-F0C6C4)' },
  // Legacy fallback labels used before committeeState existed.
  idle:                 { label: 'Idle',          color: 'var(--x-C4622D)', bg: 'var(--x-FDF3ED)', border: 'var(--x-F5D3BE)' },
};
const STATUS_RANK = {
  core: 0,
  lottery: 0,
  seated: 0,
  signing: 1,
  waiting_epoch_entry: 2,
  idle: 2,
  dormant: 3,
  pending_bond: 4,
  pending: 4,
  tombstoned: 5,
};

// Table columns: key, label, alignment, tooltip, first-click direction.
const COLUMNS = [
  { key: 'address', label: 'Address', align: 'left', dir: 'asc' },
  { key: 'bonded', label: 'Bonded', align: 'right', dir: 'desc', title: 'ASE bonded' },
  { key: 'produced', label: 'Produced', align: 'right', dir: 'desc', title: 'Blocks this validator has proposed (all-time indexed)' },
  { key: 'rewards', label: 'Rewards', align: 'right', dir: 'desc', title: 'Liquid balance in ASE. Rewards accrue here, so this approximates rewards earned' },
  { key: 'status', label: 'Status', align: 'left', dir: 'asc', title: 'Seated = holds a seat in this epoch\'s committee' },
  { key: 'participation', label: 'Participation', align: 'right', dir: 'desc', title: 'Share of the last 200 blocks this validator signed' },
  { key: 'missed', label: 'Missed', align: 'right', dir: 'desc', title: 'Seated validators: blocks since its last vote counted in a finality certificate (0 within a 10 block grace window)' },
  { key: 'lastSeen', label: 'Last seen', align: 'right', dir: 'desc', title: 'Last block the validator\'s signature appeared in' },
  { key: 'bondedAt', label: 'Bonded at', align: 'right', dir: 'desc' },
];

const SNAPSHOT_POLL_MS = 15_000;

export default function ValidatorsPage() {
  const [data, setData] = useState(null);
  const [participation, setParticipation] = useState(null);
  const [consensus, setConsensus] = useState(null);
  const [produced, setProduced] = useState({});   // addr -> { totalBlocks } (blocks proposed)
  const [balances, setBalances] = useState({});    // addr -> wei string (liquid ~= rewards earned)
  const [error, setError] = useState(null);
  const [committee, setCommittee] = useState(null); // { epoch, lottery, members: [0x…] }
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState({ key: 'status', dir: 'asc' });
  const [page, setPage] = useState(0);
  const [names, setNames] = useState(null); // ase1 -> primary name, loaded on first search

  useEffect(() => {
    // One shared server-side snapshot, rebuilt every 30 s for all viewers
    // (pages/api/validators-snapshot.js). Polling faster gains nothing.
    let cancelled = false;
    const fetchOnce = async () => {
      try {
        const r = await fetch('/api/validators-snapshot');
        const s = await r.json();
        if (!r.ok) throw new Error(s?.error || `HTTP ${r.status}`);
        if (cancelled) return;
        setData(s.validators);
        setParticipation(s.participation);
        setConsensus(s.consensus);
        setProduced(s.produced || {});
        setBalances(s.balances || {});
        setCommittee(s.committee || null);
        setError(null);
      } catch (err) {
        if (!cancelled) setError(err.message);
      }
    };
    fetchOnce();
    const timer = setInterval(fetchOnce, SNAPSHOT_POLL_MS);
    return () => { cancelled = true; clearInterval(timer); };
  }, []);

  const allValidators = Array.isArray(data?.validators) ? data.validators : [];

  // Primary @names of every validator, fetched once the first time someone
  // searches, so a search can match a name as well as an address.
  const searching = query.trim() !== '';
  const haveValidators = allValidators.length > 0;
  useEffect(() => {
    if (!searching || names || !haveValidators) return undefined;
    let cancelled = false;
    (async () => {
      const addrs = [...new Set(allValidators.map((v) => toAse1(v.address || '')).filter(Boolean))];
      const out = {};
      for (let i = 0; i < addrs.length; i += 100) {
        const qs = addrs.slice(i, i + 100).map((a) => `a=${encodeURIComponent(a)}`).join('&');
        try {
          const r = await fetch(`/api/indexer/names/primary?${qs}`);
          const j = r.ok ? await r.json() : null;
          if (j?.names && typeof j.names === 'object') {
            for (const [a, n] of Object.entries(j.names)) if (typeof n === 'string' && n) out[a.toLowerCase()] = n.toLowerCase();
          }
        } catch { /* names are optional for search */ }
        if (cancelled) return;
      }
      if (!cancelled) setNames(out);
    })();
    return () => { cancelled = true; };
    // allValidators is read once when the first search starts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searching, names, haveValidators]);

  // Back to the first page whenever the search or the sort changes.
  useEffect(() => { setPage(0); }, [query, sort]);
  // Head for the dormancy cap. /validators reports its own head under epoch;
  // fall back to the heartbeat head if that is missing.
  const capHead = toHeight(data?.epoch?.head) ?? toHeight(participation?.head);
  const seatedSet = useMemo(() => new Set(Array.isArray(committee?.members) ? committee.members : []), [committee]);
  // Core seats (top stakes) vs lottery seats (drawn). Null before the lottery.
  const coreSet = useMemo(() => (Array.isArray(committee?.core) ? new Set(committee.core) : null), [committee]);
  const coreCount = coreSet ? coreSet.size : null;
  const lotteryCount = coreSet ? Math.max(0, seatedSet.size - coreSet.size) : null;
  const seatKind = (v) => {
    if (!coreSet) return 'seated';
    const hex = toHexAddress(v.address || '');
    return hex && coreSet.has(hex.toLowerCase()) ? 'core' : 'lottery';
  };
  const isSeated = (v) => {
    const hex = toHexAddress(v.address || '');
    return !!hex && seatedSet.has(hex.toLowerCase());
  };
  const validators = allValidators.filter((v) => !isHiddenDormant(v, capHead, isSeated(v)));
  const hiddenCount = allValidators.length - validators.length;
  const total = validators.length;
  let totalBondedWei = 0n;
  for (const v of validators) {
    try { totalBondedWei += BigInt(v.stake || '0'); } catch {}
  }
  const totalBondedAse = (totalBondedWei / ONE_ASE).toString();

  // Heartbeat lookup keyed by address.
  const partByAddr = {};
  if (Array.isArray(participation?.validators)) {
    for (const p of participation.validators) {
      if (!p.address) continue;
      const raw = p.address.toLowerCase();
      partByAddr[raw] = p;
      // /participation returns 0x addresses but /validators returns ase1, so
      // key by the ase1 form too or the join misses and participation +
      // last-seen render blank for every row.
      if (/^0x[0-9a-f]{40}$/.test(raw)) {
        try { partByAddr[hexToAse1(raw).toLowerCase()] = p; } catch (e) {}
      }
    }
  }
  // Prefer /validators committeeState counts as the authoritative status
  // source (from task #345). Fall back to /participation for older nodes.
  const hasCommitteeState = validators.some((v) => v.committeeState);
  let signingCount = null;
  let waitingCount = null;
  let dormantCount = null;
  if (hasCommitteeState) {
    signingCount = 0; waitingCount = 0; dormantCount = 0;
    for (const v of validators) {
      if (v.committeeState === 'signing') signingCount++;
      else if (v.committeeState === 'waiting_epoch_entry' || v.committeeState === 'pending_bond') waitingCount++;
      else if (v.committeeState === 'dormant') dormantCount++;
    }
  } else if (participation) {
    // Legacy nodes: count from the heartbeat status of the listed validators
    // only, so hidden validators stay out of the stats here too.
    signingCount = 0; waitingCount = 0; dormantCount = 0;
    for (const v of validators) {
      const st = partByAddr[(v.address || '').toLowerCase()]?.status;
      if (st === 'signing') signingCount++;
      else if (st === 'idle') waitingCount++;
      else if (st === 'dormant') dormantCount++;
    }
  }
  const heartbeatHead = participation?.head ? parseInt(participation.head, 10) : null;
  const heartbeatFrom = participation?.scannedFrom ? parseInt(participation.scannedFrom, 10) : null;

  // Currently-scheduled proposer (next-block leader from BFT engine).
  // /consensus/state returns hex; normalise to ase1 so it matches the
  // /validators rows and never renders as hex.
  const scheduledProposer = consensus?.proposer ? (toAse1(consensus.proposer) || null) : null;
  const consensusHeight = consensus?.height ? parseInt(consensus.height, 10) : null;
  const consensusRound = consensus?.round ? parseInt(consensus.round, 10) : null;

  // Table rows. A search looks through every validator, including the ones
  // hidden for not signing recently; without one, hidden validators stay out.
  const q = query.trim().toLowerCase();
  const qName = q.replace(/^@/, '');
  const source = q
    ? allValidators.filter((v) => {
        const a = (formatAddress(v.address || '') || '').toLowerCase();
        if (a.includes(q) || (a.startsWith('ase1') && a.slice(4).includes(q.replace(/^ase1/, '')))) return true;
        const name = names && qName ? names[toAse1(v.address || '') || ''] : null;
        return !!name && name.includes(qName);
      })
    : validators;
  const rows = source.map((v) => {
    const addr = (v.address || '').toLowerCase();
    const p = partByAddr[addr];
    const seated = isSeated(v);
    const status = seated ? seatKind(v) : (v.committeeState || p?.status || 'pending');
    const lastSigned = p?.lastSignedBlock ? parseInt(p.lastSignedBlock, 10) : null;
    return {
      addr,
      status,
      stake: v.stake || '0',
      produced: produced[addr]?.totalBlocks || 0,
      balance: balances[addr] ?? null,
      ratio: typeof p?.participationRatio === 'number' ? p.participationRatio : null,
      signedBlocks: p?.signedBlocks ?? null,
      lastSigned,
      blocksSince: lastSigned != null && heartbeatHead != null ? heartbeatHead - lastSigned : null,
      bondedAt: v.bondedAt ? parseInt(v.bondedAt, 10) : null,
      // Smoothed on the server (validators-snapshot): null when not seated.
      missed: typeof v.consecutiveMisses === 'number' && seated ? v.consecutiveMisses : null,
      isScheduled: !!scheduledProposer && toAse1(addr) === scheduledProposer,
    };
  });
  const cmpBig = (x, y) => { const a = weiToBig(x); const b = weiToBig(y); return a === b ? 0 : a < b ? -1 : 1; };
  const cmpNum = (x, y) => (x ?? -1) - (y ?? -1);
  const byKey = {
    address: (a, b) => (formatAddress(a.addr) || '').localeCompare(formatAddress(b.addr) || ''),
    bonded: (a, b) => cmpBig(a.stake, b.stake),
    produced: (a, b) => cmpNum(a.produced, b.produced),
    rewards: (a, b) => cmpBig(a.balance, b.balance),
    status: (a, b) => (STATUS_RANK[a.status] ?? 99) - (STATUS_RANK[b.status] ?? 99),
    participation: (a, b) => cmpNum(a.ratio, b.ratio),
    missed: (a, b) => cmpNum(a.missed, b.missed),
    lastSeen: (a, b) => cmpNum(a.lastSigned, b.lastSigned),
    bondedAt: (a, b) => cmpNum(a.bondedAt, b.bondedAt),
  };
  const sign = sort.dir === 'asc' ? 1 : -1;
  rows.sort((a, b) => {
    const c = (byKey[sort.key] || byKey.status)(a, b) * sign;
    // Ties: largest stake first.
    return c !== 0 ? c : -cmpBig(a.stake, b.stake);
  });
  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const curPage = Math.min(page, pageCount - 1);
  const firstIndex = curPage * PAGE_SIZE;
  const pageRows = rows.slice(firstIndex, firstIndex + PAGE_SIZE);

  return (
    <Layout title="Validators">
      <section className="px-[6%] py-8 md:py-10">
        <div className="w-full">
          <h1 className="fig text-[38px] md:text-[56px] font-semibold leading-[1.05] tracking-[-0.02em] text-[#323232] mb-2">Validators</h1>
          <p className="mt-3 max-w-[720px] text-[17px] md:text-[18px] font-medium text-[#6A6A66]">
            Live heartbeat over the last {HEARTBEAT_LOOKBACK} blocks
            {heartbeatFrom != null && heartbeatHead != null
              ? <> (#{heartbeatFrom.toLocaleString()} → #{heartbeatHead.toLocaleString()})</>
              : null}.
            Status reflects who is actually signing, not just who is bonded.
          </p>
        </div>
      </section>

      {/* Stats band */}
      <section className="px-[6%]">
        <div className="w-full grid grid-cols-2 lg:grid-cols-3 gap-4 md:gap-5">
          <Stat
            label="Seated"
            value={committee ? seatedSet.size : '-'}
            sub={
              coreCount != null
                ? `${coreCount} core · ${lotteryCount} lottery · epoch ${Number(committee.epoch).toLocaleString()}`
                : committee?.epoch ? `in the epoch ${Number(committee.epoch).toLocaleString()} committee` : 'in the current committee'
            }
            color="var(--x-29995C)"
          />
          <Stat
            label="Active"
            value={signingCount != null ? signingCount : '-'}
            sub="signed recently · not all hold a seat this epoch"
            color="var(--x-2B7FD9)"
          />
          <Stat
            label="Dormant"
            value={dormantCount != null ? dormantCount : '-'}
            sub="not signing · back in the draw after an epoch entry"
            color="var(--x-C4622D)"
          />
          <Stat
            label="Total bonded"
            value={total != null ? total : '-'}
            sub={`${Number(totalBondedAse).toLocaleString()} ASE bonded by listed validators`}
          />
          <Stat
            label="Min self-bond"
            value="500"
            sub="ASE per validator (chain-enforced)"
          />
          <Stat
            label="Reward cap"
            value="10%"
            sub="per-block, anti-concentration"
            color="var(--x-C4622D)"
          />
        </div>
        {hiddenCount > 0 && (
          <div className="pt-4">
            <p className="w-full text-[14px] font-medium text-[#6A6A66]">
              Hiding {hiddenCount} validator{hiddenCount === 1 ? '' : 's'} that {hiddenCount === 1 ? 'has' : 'have'} not signed in the last {DORMANT_HIDE_AFTER_BLOCKS.toLocaleString()} blocks.
            </p>
          </div>
        )}
      </section>

      {/* Currently scheduled */}
      {scheduledProposer && (
        <section className="px-[6%] py-5">
          <div className="w-full flex flex-col md:flex-row md:items-center gap-3 md:gap-4 rounded-[24px] border border-[#EFEDE8] bg-white px-6 md:px-7 py-5">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 min-w-0 flex-1">
              <span className="flex items-center gap-2.5 font-bold"><span className="h-2.5 w-2.5 rounded-full bg-[#29995C]" />Currently proposing</span>
              <Link
                href={addressPath(scheduledProposer)}
                className="font-dm-mono text-[14px] text-[#4949DF] hover:underline break-all"
              >
                {scheduledProposer}
              </Link>
            </div>
            <div className="font-dm-mono text-[11px] text-[#6A6A66] tabular-nums">
              h={consensusHeight ?? '-'} · r={consensusRound ?? '-'} · phase={consensus?.phase || '-'}
            </div>
          </div>
        </section>
      )}

      {error && (
        <section className="px-[6%] py-4">
          <p className="text-[14px] text-[#C0504D] leading-relaxed font-medium">{scrubAddresses(error)}</p>
        </section>
      )}

      {/* Validator table */}
      <section className="px-[6%] py-8 md:py-10">
        <div className="w-full">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 mb-4">
            <h2 className="fig font-semibold text-[#323232] text-[28px] md:text-[36px]">All validators</h2>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by address (ase1…) or @name"
              spellCheck={false}
              className="w-full md:w-[340px] h-11 rounded-full bg-[#F3F5F9] border border-transparent focus:bg-white focus:border-[#4949DF]/40 outline-none px-5 text-[14px] font-medium text-[#323232] transition"
            />
          </div>
          {query.trim() && (
            <p className="text-[13px] text-[#8E8E88] mb-3 leading-relaxed font-medium">
              {rows.length} match{rows.length === 1 ? '' : 'es'}, including validators normally hidden for not signing recently.{!names && ' Loading names…'}
            </p>
          )}
          <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden overflow-x-auto">
            <table className="w-full min-w-[1000px] text-[14px]">
              <thead className="bg-[#F3F5F9]/70">
                <tr>
                  <th className="text-left px-4 py-3.5 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold">#</th>
                  {COLUMNS.map((c) => (
                    <th
                      key={c.key}
                      title={c.title}
                      onClick={() => setSort((cur) => (cur.key === c.key ? { key: c.key, dir: cur.dir === 'asc' ? 'desc' : 'asc' } : { key: c.key, dir: c.dir }))}
                      className={`${c.align === 'right' ? 'text-right' : 'text-left'} px-4 py-3.5 text-[12px] uppercase tracking-[0.08em] cursor-pointer select-none whitespace-nowrap ${sort.key === c.key ? 'text-[#4949DF]' : 'text-[#6A6A66] hover:text-[#323232]'} font-semibold`}
                    >
                      {c.label}
                      <span className="ml-1 text-[#8E8E88]">{sort.key === c.key ? (sort.dir === 'asc' ? '▲' : '▼') : ''}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && (
                  <tr><td colSpan={COLUMNS.length + 1} className="px-4 py-6 font-dm-mono text-[12px] text-[#8E8E88] text-center">{!data ? 'Loading…' : query.trim() ? 'No validator matches that address or name.' : 'No validators to show.'}</td></tr>
                )}
                {pageRows.map((r, idx) => {
                  const i = firstIndex + idx;
                  const style = STATUS_STYLE[r.status] || STATUS_STYLE.dormant;
                  return (
                    <tr
                      key={r.addr || i}
                      className="border-b border-[#EFEDE8] hover:bg-[#FAFAF8] last:border-b-0"
                      style={r.isScheduled ? { backgroundColor: 'var(--x-F1F0FF)' } : null}
                    >
                      <td className="px-4 py-3.5 text-[#8E8E88] tabular-nums">
                        {i + 1}
                        {r.isScheduled && <span className="ml-2 text-[#4949DF]" title="Currently scheduled proposer">●</span>}
                      </td>
                      <td className="px-4 py-3.5">
                        {r.addr ? (
                          <Link href={addressPath(r.addr)} title={formatAddress(r.addr)} className="font-dm-mono text-[13px] text-[#4949DF] hover:underline whitespace-nowrap">
                            <NameLabel addr={r.addr}>{shortAse1(r.addr)}</NameLabel>
                          </Link>
                        ) : <span className="text-[#8E8E88]">-</span>}
                      </td>
                      <td className="px-4 py-3.5 text-right font-bold text-[#323232] tabular-nums whitespace-nowrap" title={`${formatAseExact(r.stake)} ASE`}>
                        {formatAseFixed(r.stake, 2)}
                      </td>
                      <td className="px-4 py-3.5 text-right tabular-nums" style={{ color: r.produced > 0 ? 'var(--x-4949DF)' : 'var(--x-8E8E88)' }}>
                        {r.produced.toLocaleString()}
                      </td>
                      <td className="px-4 py-3.5 text-right text-[#29995C] tabular-nums whitespace-nowrap" title={r.balance != null ? `${formatAseExact(r.balance)} ASE` : undefined}>
                        {r.balance != null ? formatAseFixed(r.balance, 2) : '-'}
                      </td>
                      <td className="px-4 py-3.5">
                        <span
                          className="inline-block rounded-full text-[13px] px-3 py-1 whitespace-nowrap font-bold"
                          style={{ color: style.color, backgroundColor: style.bg }}
                        >
                          {style.label}
                        </span>
                      </td>
                      <td className="px-4 py-3.5">
                        {r.ratio == null ? <span className="text-[#8E8E88]">-</span> : (() => {
                          const c = r.ratio >= 0.9 ? 'var(--x-29995C)' : r.ratio > 0 ? '#D97726' : 'var(--x-C0504D)';
                          return (
                            <div className="flex items-center justify-end gap-2.5 whitespace-nowrap">
                              <div className="h-1.5 w-16 overflow-hidden rounded-full bg-[#F3F5F9]"><div className="h-full rounded-full" style={{ width: `${Math.round(r.ratio * 100)}%`, background: c }} /></div>
                              <span className="font-bold tabular-nums w-10 text-right" style={{ color: c }}>{(r.ratio * 100).toFixed(0)}%</span>
                              {r.signedBlocks != null && <span className="text-[#8E8E88] tabular-nums text-[13px]">{r.signedBlocks}/{HEARTBEAT_LOOKBACK}</span>}
                            </div>
                          );
                        })()}
                      </td>
                      <td className="px-4 py-3.5 text-right font-bold tabular-nums" style={{ color: r.missed == null ? 'var(--x-8E8E88)' : r.missed === 0 ? 'var(--x-29995C)' : r.missed < 100 ? 'var(--x-C4622D)' : 'var(--x-C0504D)' }}>
                        {r.missed == null ? '-' : r.missed.toLocaleString()}
                      </td>
                      <td className="px-4 py-3.5 text-right text-[#45453F] tabular-nums whitespace-nowrap">
                        {r.lastSigned != null ? (
                          <>
                            #{r.lastSigned.toLocaleString()}
                            {r.blocksSince != null && r.blocksSince > 0 && (
                              <span className="text-[#8E8E88] ml-1">(−{r.blocksSince})</span>
                            )}
                          </>
                        ) : '-'}
                      </td>
                      <td className="px-4 py-3.5 text-right text-[#6A6A66] tabular-nums whitespace-nowrap">
                        {r.bondedAt != null ? `#${r.bondedAt.toLocaleString()}` : '-'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {pageCount > 1 && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
              <p className="text-[13px] text-[#6A6A66] font-medium tabular-nums">
                {(firstIndex + 1).toLocaleString()}-{Math.min(firstIndex + PAGE_SIZE, rows.length).toLocaleString()} of {rows.length.toLocaleString()}
              </p>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setPage(Math.max(0, curPage - 1))}
                  disabled={curPage === 0}
                  className="px-4 py-2 rounded-full bg-[#F3F5F9] hover:bg-[#E9ECF4] transition-colors disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1 text-[13px] font-bold text-[#323232]"
                >
                  <ChevronLeft className="w-3 h-3" /> Prev
                </button>
                <span className="text-[13px] text-[#6A6A66] font-medium tabular-nums">Page {curPage + 1} of {pageCount}</span>
                <button
                  onClick={() => setPage(Math.min(pageCount - 1, curPage + 1))}
                  disabled={curPage >= pageCount - 1}
                  className="px-4 py-2 rounded-full bg-[#F3F5F9] hover:bg-[#E9ECF4] transition-colors disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1 text-[13px] font-bold text-[#323232]"
                >
                  Next <ChevronRight className="w-3 h-3" />
                </button>
              </div>
            </div>
          )}
          {data?.stakingContract && (
            <p className="text-[13px] text-[#8E8E88] mt-3 leading-relaxed font-medium">
              Staking contract:{' '}
              <Link href={addressPath(data.stakingContract)} className="text-[#4949DF] hover:text-[#4949DF] hover:underline">
                {formatAddress(data.stakingContract)}
              </Link>
            </p>
          )}
        </div>
      </section>
    </Layout>
  );
}

// asentum-explorer · Validators page. Since 2026-10-11 it reads one shared
// snapshot (/api/validators-snapshot, rebuilt every 30 s on the server) that
// bundles these node endpoints plus balances and proposer stats:
//   /validators         — full bonded set (stake, status, participation)
//   /participation      — per-validator heartbeat over a sliding window
//                         (signedBlocks, participationRatio, last seen)
//   /consensus/state    — current scheduled proposer (height/round/proposer)
//
// Replaces the older "recent proposers via indexer" flow — those counts
// were a proxy for liveness. Phase B's heartbeat data is the ground truth.
//
// milkie · 2026

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import Layout from '@/components/Layout';
import { formatAddress, hexToAse1, toAse1, toHexAddress, addressPath, scrubAddresses } from '@/lib/format';
import { NameLabel } from '@/components/NameTag';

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
// Whole ASE with thousands separators, no decimals: 4,587.9035 -> 4,587.
function wholeAse(wei) {
  return (weiToBig(wei) / ONE_ASE).toLocaleString();
}
// Compact whole ASE, cut (not rounded) to one decimal: 100,666 -> 100.6k.
function compactAse(wei) {
  const n = Number(weiToBig(wei) / ONE_ASE);
  const cut = (x) => (Math.floor(x * 10) / 10).toString();
  if (n >= 1e6) return `${cut(n / 1e6)}M`;
  if (n >= 1e3) return `${cut(n / 1e3)}k`;
  return n.toLocaleString();
}
// Heartbeat window. 200 blocks at ~4–5s = ~15 minutes — long enough for a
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

function Stat({ label, value, sub, color, top, right }) {
  let lineClass = '';
  if (top && right) lineClass = 'dash-t-and-r-desktop';
  else if (top) lineClass = 'dash-border-t';
  else if (right) lineClass = 'dash-sep-r-desktop';
  const classes = [
    'flex flex-col items-center justify-center text-center px-6 py-10 min-h-[160px]',
    lineClass,
  ].filter(Boolean).join(' ');
  return (
    <div className={classes}>
      <p className="font-dm-mono text-[10px] uppercase tracking-[0.15em] text-[#5A5A5A] mb-3">{label}</p>
      <p
        className="font-plus text-[26px] md:text-[32px] font-bold tabular-nums leading-none"
        style={{ color: color || '#FFFFFF' }}
      >
        {value}
      </p>
      {sub && <p className="font-dm-mono text-[11px] text-[#7D7D7D] mt-2 leading-relaxed">{sub}</p>}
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
  seated:               { label: 'SEATED',        color: '#4ADE80', bg: '#0A1408', border: '#1A3A1A' },
  core:                 { label: 'SEATED · CORE',    color: '#4ADE80', bg: '#0A1408', border: '#1A3A1A' },
  lottery:              { label: 'SEATED · LOTTERY', color: '#2DD4BF', bg: '#06171A', border: '#123A3A' },
  // signing = signed recently, but not necessarily seated this epoch.
  signing:              { label: 'ACTIVE',        color: '#2DAEFF', bg: '#081720', border: '#12324A' },
  waiting_epoch_entry:  { label: 'WAITING EPOCH', color: '#A6A6FF', bg: '#0A0A20', border: '#1A1A3A' },
  dormant:              { label: 'DORMANT',       color: '#F29751', bg: '#231409', border: '#4A2911' },
  pending_bond:         { label: 'PENDING BOND',  color: '#7D7D7D', bg: '#141414', border: '#2A2A2A' },
  tombstoned:           { label: 'TOMBSTONED',    color: '#F87171', bg: '#200A0A', border: '#3A1A1A' },
  // Legacy fallback labels used before committeeState existed.
  idle:                 { label: 'IDLE',          color: '#F29751', bg: '#231409', border: '#4A2911' },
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
  const source = q
    ? allValidators.filter((v) => {
        const a = (formatAddress(v.address || '') || '').toLowerCase();
        return a.includes(q) || (a.startsWith('ase1') && a.slice(4).includes(q.replace(/^ase1/, '')));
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

  return (
    <Layout title="Validators">
      <section className="dash-border-t px-[4%] py-10">
        <div className="max-w-6xl mx-auto">
          <h1 className="font-plus text-[28px] md:text-[36px] font-bold text-white mb-2">Validators</h1>
          <p className="font-dm-mono text-[12px] text-[#7D7D7D]">
            Live Phase B heartbeat over the last {HEARTBEAT_LOOKBACK} blocks
            {heartbeatFrom != null && heartbeatHead != null
              ? <> (#{heartbeatFrom.toLocaleString()} → #{heartbeatHead.toLocaleString()})</>
              : null}.
            Status reflects who is actually signing, not just who is bonded.
          </p>
        </div>
      </section>

      {/* Stats band */}
      <section className="dash-border-t">
        <div className="grid grid-cols-1 md:grid-cols-3">
          <Stat
            label="Seated"
            value={committee ? seatedSet.size : '-'}
            sub={
              coreCount != null
                ? `${coreCount} core · ${lotteryCount} lottery · epoch ${Number(committee.epoch).toLocaleString()}`
                : committee?.epoch ? `in the epoch ${Number(committee.epoch).toLocaleString()} committee` : 'in the current committee'
            }
            color="#4ADE80"
            right
          />
          <Stat
            label="Active"
            value={signingCount != null ? signingCount : '-'}
            sub="signed recently · not all hold a seat this epoch"
            color="#2DAEFF"
            right
          />
          <Stat
            label="Dormant"
            value={dormantCount != null ? dormantCount : '-'}
            sub="not signing · back in the draw after an epoch entry"
            color="#F29751"
          />
          <Stat
            label="Total bonded"
            value={total != null ? total : '-'}
            sub={`${Number(totalBondedAse).toLocaleString()} ASE bonded by listed validators`}
            top
            right
          />
          <Stat
            label="Min self-bond"
            value="500"
            sub="ASE per validator (chain-enforced)"
            top
            right
          />
          <Stat
            label="Reward cap"
            value="10%"
            sub="per-block, anti-concentration"
            color="#F29751"
            top
          />
        </div>
        {hiddenCount > 0 && (
          <div className="px-[4%] py-3 dash-border-t">
            <p className="max-w-6xl mx-auto font-dm-mono text-[11px] text-[#5A5A5A]">
              Hiding {hiddenCount} validator{hiddenCount === 1 ? '' : 's'} that {hiddenCount === 1 ? 'has' : 'have'} not signed in the last {DORMANT_HIDE_AFTER_BLOCKS.toLocaleString()} blocks.
            </p>
          </div>
        )}
      </section>

      {/* Currently scheduled */}
      {scheduledProposer && (
        <section className="dash-border-t px-[4%] py-6">
          <div className="max-w-6xl mx-auto flex flex-col md:flex-row md:items-center md:justify-between gap-3">
            <div>
              <p className="font-dm-mono text-[10px] uppercase tracking-[0.15em] text-[#5A5A5A] mb-1">Currently proposing</p>
              <Link
                href={addressPath(scheduledProposer)}
                className="font-dm-mono text-[14px] text-[#A6A6FF] hover:text-white"
              >
                {scheduledProposer}
              </Link>
            </div>
            <div className="font-dm-mono text-[11px] text-[#7D7D7D] tabular-nums">
              h={consensusHeight ?? '-'} · r={consensusRound ?? '-'} · phase={consensus?.phase || '-'}
            </div>
          </div>
        </section>
      )}

      {error && (
        <section className="dash-border-t px-[4%] py-4">
          <p className="font-dm-mono text-[12px] text-[#F87171]">{scrubAddresses(error)}</p>
        </section>
      )}

      {/* Validator table */}
      <section className="dash-border-t px-[4%] py-10">
        <div className="max-w-6xl mx-auto">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 mb-4">
            <h2 className="font-plus font-bold text-white text-[18px]">All validators</h2>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by address (ase1…)"
              spellCheck={false}
              className="w-full md:w-[340px] bg-[#0A0A0A] border border-[#1F1F1F] focus:border-[#3A3A3A] outline-none px-3 py-2 font-dm-mono text-[12px] text-white"
            />
          </div>
          {query.trim() && (
            <p className="font-dm-mono text-[11px] text-[#5A5A5A] mb-3">
              {rows.length} match{rows.length === 1 ? '' : 'es'}, including validators normally hidden for not signing recently.
            </p>
          )}
          <div className="border border-[#1F1F1F] bg-[#0A0A0A] overflow-x-auto">
            <table className="w-full text-[12px]">
              <thead className="bg-[#0F0F0F] border-b border-[#1F1F1F]">
                <tr>
                  <th className="text-left px-4 py-3 font-dm-mono text-[10px] uppercase tracking-[0.1em] text-[#7D7D7D]">#</th>
                  {COLUMNS.map((c) => (
                    <th
                      key={c.key}
                      title={c.title}
                      onClick={() => setSort((cur) => (cur.key === c.key ? { key: c.key, dir: cur.dir === 'asc' ? 'desc' : 'asc' } : { key: c.key, dir: c.dir }))}
                      className={`${c.align === 'right' ? 'text-right' : 'text-left'} px-4 py-3 font-dm-mono text-[10px] uppercase tracking-[0.1em] cursor-pointer select-none whitespace-nowrap ${sort.key === c.key ? 'text-white' : 'text-[#7D7D7D] hover:text-[#BABABA]'}`}
                    >
                      {c.label}
                      <span className="ml-1 text-[#5A5A5A]">{sort.key === c.key ? (sort.dir === 'asc' ? '▲' : '▼') : ''}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && (
                  <tr><td colSpan={COLUMNS.length + 1} className="px-4 py-6 font-dm-mono text-[12px] text-[#5A5A5A] text-center">{!data ? 'Loading…' : query.trim() ? 'No validator matches that address.' : 'No validators to show.'}</td></tr>
                )}
                {rows.map((r, i) => {
                  const style = STATUS_STYLE[r.status] || STATUS_STYLE.dormant;
                  return (
                    <tr
                      key={r.addr || i}
                      className="border-b border-[#1A1A1A] hover:bg-[#0F0F0F]"
                      style={r.isScheduled ? { backgroundColor: '#080A14' } : null}
                    >
                      <td className="px-4 py-3 font-dm-mono text-[#5A5A5A] tabular-nums">
                        {i + 1}
                        {r.isScheduled && <span className="ml-2 text-[#A6A6FF]" title="Currently scheduled proposer">●</span>}
                      </td>
                      <td className="px-4 py-3">
                        {r.addr ? (
                          <Link href={addressPath(r.addr)} title={formatAddress(r.addr)} className="font-dm-mono text-[#A6A6FF] hover:text-white">
                            <NameLabel addr={r.addr}>{shortAse1(r.addr)}</NameLabel>
                          </Link>
                        ) : <span className="text-[#5A5A5A]">-</span>}
                      </td>
                      <td className="px-4 py-3 text-right font-dm-mono text-white tabular-nums" title={`${wholeAse(r.stake)} ASE`}>
                        {compactAse(r.stake)}
                      </td>
                      <td className="px-4 py-3 text-right font-dm-mono tabular-nums" style={{ color: r.produced > 0 ? '#A6A6FF' : '#5A5A5A' }}>
                        {r.produced.toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-right font-dm-mono text-[#4ADE80] tabular-nums">
                        {r.balance != null ? wholeAse(r.balance) : '-'}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className="inline-block font-dm-mono text-[10px] tracking-[0.1em] uppercase px-2 py-1 whitespace-nowrap"
                          style={{ color: style.color, backgroundColor: style.bg, border: `1px solid ${style.border}` }}
                        >
                          {style.label}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-dm-mono tabular-nums" style={{ color: r.ratio == null ? '#5A5A5A' : r.ratio >= 0.9 ? '#4ADE80' : r.ratio >= 0.5 ? '#F29751' : '#7D7D7D' }}>
                        {r.ratio == null ? '-' : `${(r.ratio * 100).toFixed(0)}%`}
                        {r.signedBlocks != null && (
                          <span className="text-[#5A5A5A] ml-1">({r.signedBlocks}/{HEARTBEAT_LOOKBACK})</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-dm-mono tabular-nums" style={{ color: r.missed == null ? '#5A5A5A' : r.missed === 0 ? '#4ADE80' : r.missed < 100 ? '#F29751' : '#F87171' }}>
                        {r.missed == null ? '-' : r.missed.toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-right font-dm-mono text-[#CACACA] tabular-nums">
                        {r.lastSigned != null ? (
                          <>
                            #{r.lastSigned.toLocaleString()}
                            {r.blocksSince != null && r.blocksSince > 0 && (
                              <span className="text-[#5A5A5A] ml-1">(−{r.blocksSince})</span>
                            )}
                          </>
                        ) : '-'}
                      </td>
                      <td className="px-4 py-3 text-right font-dm-mono text-[#7D7D7D] tabular-nums">
                        {r.bondedAt != null ? `#${r.bondedAt.toLocaleString()}` : '-'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {data?.stakingContract && (
            <p className="font-dm-mono text-[11px] text-[#5A5A5A] mt-3">
              Staking contract:{' '}
              <Link href={addressPath(data.stakingContract)} className="text-[#A6A6FF] hover:text-white underline">
                {formatAddress(data.stakingContract)}
              </Link>
            </p>
          )}
        </div>
      </section>
    </Layout>
  );
}

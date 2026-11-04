// asentum-explorer · Shared pieces for the @name pages.
//
// milkie · 2026

import Link from 'next/link';
import { relativeTime, shortHash, formatAddress, addressPath, formatAse } from '@/lib/format';

const KIND_STYLE = {
  Registered: { label: 'Registered', color: '#4ADE80', bg: '#0A1408', border: '#1A3A1A' },
  ReservedReleased: { label: 'Released', color: '#4ADE80', bg: '#0A1408', border: '#1A3A1A' },
  Transferred: { label: 'Transferred', color: '#F29751', bg: '#231409', border: '#4A2911' },
  PrimarySet: { label: 'Primary set', color: '#C4B5FD', bg: '#150D20', border: '#2A1845' },
  PrimaryCleared: { label: 'Primary cleared', color: '#7D7D7D', bg: '#141414', border: '#262626' },
  RecordSet: { label: 'Record', color: '#A1A1A6', bg: '#141414', border: '#262626' },
  ReservedAdded: { label: 'Reserved', color: '#7D7D7D', bg: '#141414', border: '#262626' },
  ReservedRemoved: { label: 'Unreserved', color: '#7D7D7D', bg: '#141414', border: '#262626' },
};

export function KindPill({ kind }) {
  const k = KIND_STYLE[kind] || { label: kind, color: '#A1A1A6', bg: '#141414', border: '#262626' };
  return (
    <span
      className="inline-block font-dm-mono text-[9px] tracking-[0.1em] uppercase px-1.5 py-0.5 whitespace-nowrap"
      style={{ color: k.color, backgroundColor: k.bg, border: `1px solid ${k.border}` }}
    >
      {k.label}
    </span>
  );
}

export function ShortAddr({ addr }) {
  if (!addr) return <span className="text-[#5A5A5A]">-</span>;
  return (
    <Link href={addressPath(addr)} title={formatAddress(addr)} className="font-dm-mono text-[#A6A6FF] hover:text-white">
      {shortHash(formatAddress(addr), 10, 6)}
    </Link>
  );
}

function detail(e) {
  const d = e.data || {};
  switch (e.kind) {
    case 'Registered':
      return <>by <ShortAddr addr={e.address} />{d.via === 'registrar' ? ' (released by the registrar)' : d.fee ? ` for ${formatAse(d.fee)} ASE` : ''}</>;
    case 'ReservedReleased':
      return <>to <ShortAddr addr={e.address} /></>;
    case 'Transferred':
      return <><ShortAddr addr={e.address} /> to <ShortAddr addr={e.to} /></>;
    case 'PrimarySet':
    case 'PrimaryCleared':
      return <>for <ShortAddr addr={e.address} /></>;
    case 'RecordSet':
      return d.value
        ? <>{String(d.key)} set to <span className="text-white break-all">{String(d.value)}</span></>
        : <>{String(d.key)} removed</>;
    default:
      return null;
  }
}

/** One history row. Values are owner-written text and rendered as text. */
export function NameEventLine({ e, showName = false }) {
  return (
    <div className="px-4 py-2.5 flex items-center gap-3 flex-wrap font-dm-mono text-[11px] text-[#A1A1A6]">
      <KindPill kind={e.kind} />
      {showName && (
        <Link href={`/name/${encodeURIComponent(e.name)}`} className="text-[#C4B5FD] hover:text-white">@{e.name}</Link>
      )}
      <span className="min-w-0">{detail(e)}</span>
      {!e.verified && <span className="text-[#F29751]" title="Emitted inside a call to another contract; being checked against the registry">(checking)</span>}
      <span className="ml-auto flex items-center gap-3">
        <Link href={`/block/${e.blockNumber}`} className="text-[#A6A6FF] hover:text-white tabular-nums">#{Number(e.blockNumber).toLocaleString()}</Link>
        <Link href={`/tx/${e.txHash}`} className="text-[#A6A6FF] hover:text-white">{shortHash(e.txHash, 8, 4)}</Link>
        <span className="text-[#5A5A5A]">{relativeTime(e.timestamp)}</span>
      </span>
    </div>
  );
}

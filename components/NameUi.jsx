// asentum-explorer · Shared pieces for the @name pages.
//
// milkie · 2026

import Link from 'next/link';
import { relativeTime, shortHash, formatAddress, addressPath, formatAse } from '@/lib/format';

const KIND_STYLE = {
  Registered: { label: 'Registered', color: 'var(--x-29995C)', bg: 'var(--x-EEF8F1)', border: 'var(--x-CDEBD6)' },
  ReservedReleased: { label: 'Released', color: 'var(--x-29995C)', bg: 'var(--x-EEF8F1)', border: 'var(--x-CDEBD6)' },
  Transferred: { label: 'Transferred', color: 'var(--x-C4622D)', bg: 'var(--x-FDF3ED)', border: 'var(--x-F5D3BE)' },
  PrimarySet: { label: 'Primary set', color: 'var(--x-6C5CE0)', bg: 'var(--x-F1F0FF)', border: 'var(--x-DCD9F7)' },
  PrimaryCleared: { label: 'Primary cleared', color: 'var(--x-6A6A66)', bg: 'var(--x-F3F5F9)', border: 'var(--x-E2DFD9)' },
  RecordSet: { label: 'Record', color: 'var(--x-55554F)', bg: 'var(--x-F3F5F9)', border: 'var(--x-E2DFD9)' },
  ReservedAdded: { label: 'Reserved', color: 'var(--x-6A6A66)', bg: 'var(--x-F3F5F9)', border: 'var(--x-E2DFD9)' },
  ReservedRemoved: { label: 'Unreserved', color: 'var(--x-6A6A66)', bg: 'var(--x-F3F5F9)', border: 'var(--x-E2DFD9)' },
};

export function KindPill({ kind }) {
  const k = KIND_STYLE[kind] || { label: kind, color: 'var(--x-55554F)', bg: 'var(--x-F3F5F9)', border: 'var(--x-E2DFD9)' };
  return (
    <span
      className="inline-block text-[12px] px-2.5 py-1 whitespace-nowrap font-bold rounded-full"
      style={{ color: k.color, backgroundColor: k.bg, border: `1px solid ${k.border}` }}
    >
      {k.label}
    </span>
  );
}

export function ShortAddr({ addr }) {
  if (!addr) return <span className="text-[#8E8E88]">-</span>;
  return (
    <Link href={addressPath(addr)} title={formatAddress(addr)} className="font-dm-mono text-[#4949DF] hover:text-[#4949DF]">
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
        ? <>{String(d.key)} set to <span className="text-[#323232] break-all">{String(d.value)}</span></>
        : <>{String(d.key)} removed</>;
    default:
      return null;
  }
}

/** One history row. Values are owner-written text and rendered as text. */
export function NameEventLine({ e, showName = false }) {
  return (
    <div className="px-4 py-2.5 flex items-center gap-3 flex-wrap text-[13px] text-[#55554F] leading-relaxed font-medium">
      <KindPill kind={e.kind} />
      {showName && (
        <Link href={`/name/${encodeURIComponent(e.name)}`} className="text-[#6C5CE0] hover:text-[#4949DF]">@{e.name}</Link>
      )}
      <span className="min-w-0">{detail(e)}</span>
      {!e.verified && <span className="text-[#C4622D]" title="Emitted inside a call to another contract; being checked against the registry">(checking)</span>}
      <span className="ml-auto flex items-center gap-3">
        <Link href={`/block/${e.blockNumber}`} className="text-[#4949DF] hover:text-[#4949DF] tabular-nums">#{Number(e.blockNumber).toLocaleString()}</Link>
        <Link href={`/tx/${e.txHash}`} className="text-[#4949DF] hover:text-[#4949DF]">{shortHash(e.txHash, 8, 4)}</Link>
        <span className="text-[#8E8E88]">{relativeTime(e.timestamp)}</span>
      </span>
    </div>
  );
}

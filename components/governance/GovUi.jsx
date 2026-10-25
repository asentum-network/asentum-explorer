// asentum-explorer · Small shared pieces for the governance pages: status and
// category badges, the for/against tally, a tx result line, the paused note,
// and an address link rendered through the explorer's ase1 formatter.

import Link from 'next/link';
import { formatAddress, addressPath, systemName, scrubAddresses } from '@/lib/format';
import { fmtAse, toBigWei, pctOf, txPath } from '@/lib/governance-client';

const STATUS_STYLE = {
  active:    { label: 'Active',    color: '#A6A6FF', bg: '#0A0A20', border: '#1A1A3A' },
  passed:    { label: 'Passed',    color: '#4ADE80', bg: '#0A1408', border: '#1A3A1A' },
  rejected:  { label: 'Rejected',  color: '#7D7D7D', bg: '#141414', border: '#2A2A2A' },
  no_quorum: { label: 'No quorum', color: '#F29751', bg: '#231409', border: '#4A2911' },
};

const CATEGORY_STYLE = {
  aip:       { label: 'AIP',       color: '#A6A6FF', bg: '#0A0A20', border: '#1A1A3A' },
  parameter: { label: 'Parameter', color: '#F29751', bg: '#231409', border: '#4A2911' },
  library:   { label: 'Library',   color: '#4ADE80', bg: '#0A1408', border: '#1A3A1A' },
  general:   { label: 'General',   color: '#BABABA', bg: '#141414', border: '#2A2A2A' },
};

function Badge({ s }) {
  return (
    <span
      className="inline-block font-dm-mono text-[10px] tracking-[0.1em] uppercase px-2 py-0.5 border whitespace-nowrap"
      style={{ color: s.color, backgroundColor: s.bg, borderColor: s.border }}
    >
      {s.label}
    </span>
  );
}

export function StatusBadge({ status }) {
  const s = STATUS_STYLE[status] || { ...STATUS_STYLE.active, label: String(status || 'active').replace('_', ' ') };
  return <Badge s={s} />;
}

export function CategoryBadge({ category }) {
  const s = CATEGORY_STYLE[category] || { ...CATEGORY_STYLE.general, label: String(category || 'general') };
  return <Badge s={s} />;
}

// Address for display, always ase1 (system contracts by name when short).
export function displayAddr(addr, short = true) {
  const d = formatAddress(addr);
  if (!short) return d;
  const name = systemName(addr);
  if (name) return name;
  if (typeof d === 'string' && d.startsWith('ase1') && d.length > 20) return `${d.slice(0, 12)}...${d.slice(-6)}`;
  return d;
}

export function AddrLink({ addr, short = true, className = 'font-dm-mono text-[#A6A6FF] hover:text-white' }) {
  if (!addr) return <span className="text-[#5A5A5A]">unknown</span>;
  return (
    <Link href={addressPath(addr)} className={className} title={formatAddress(addr)}>
      {displayAddr(addr, short)}
    </Link>
  );
}

export function Tally({ votesFor, votesAgainst, small = false }) {
  const f = toBigWei(votesFor);
  const a = toBigWei(votesAgainst);
  const total = f + a;
  const pctFor = pctOf(f, total);
  const text = small ? 'text-[10px]' : 'text-[11px]';
  return (
    <>
      <div className="flex flex-wrap justify-between items-center gap-x-4 gap-y-1 mb-2">
        <span className={`font-dm-mono ${text} text-[#4ADE80] tabular-nums`}>For: {fmtAse(f)} ASE ({pctFor}%)</span>
        <span className={`font-dm-mono ${text} text-[#F87171] tabular-nums`}>Against: {fmtAse(a)} ASE ({total > 0n ? 100 - pctFor : 0}%)</span>
      </div>
      <div className={`${small ? 'h-1' : 'h-1.5'} overflow-hidden flex bg-[#1A1A1A]`}>
        {total > 0n && (
          <>
            <div style={{ width: `${pctFor}%`, backgroundColor: '#4ADE80' }} />
            <div style={{ width: `${100 - pctFor}%`, backgroundColor: '#F87171' }} />
          </>
        )}
      </div>
    </>
  );
}

export function TxResult({ result, center = false }) {
  if (!result) return null;
  return (
    <div className={`space-y-1 ${center ? 'text-center' : ''}`}>
      <p className={`font-dm-mono text-[11px] leading-relaxed ${result.ok ? 'text-[#4ADE80]' : 'text-[#F87171]'}`}>{scrubAddresses(result.text)}</p>
      {result.txHash && (
        <Link href={txPath(result.txHash)} className="inline-block font-dm-mono text-[11px] text-[#A6A6FF] hover:text-white underline">
          View transaction →
        </Link>
      )}
    </div>
  );
}

export function PausedNote({ children }) {
  return (
    <div className="border border-[#4A2911] bg-[#140F05] px-4 py-3">
      <p className="font-dm-mono text-[12px] text-[#F29751] leading-relaxed">{children}</p>
    </div>
  );
}

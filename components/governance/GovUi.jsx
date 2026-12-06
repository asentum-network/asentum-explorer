// asentum-explorer · Small shared pieces for the governance pages: status and
// category badges, the for/against tally, a tx result line, the paused note,
// and an address link rendered through the explorer's ase1 formatter.

import Link from 'next/link';
import { formatAddress, addressPath, systemName, scrubAddresses } from '@/lib/format';
import { fmtAse, toBigWei, pctOf, txPath } from '@/lib/governance-client';

const STATUS_STYLE = {
  active:    { label: 'Active',    color: 'var(--x-4949DF)', bg: 'var(--x-F1F0FF)', border: 'var(--x-DCD9F7)' },
  passed:    { label: 'Passed',    color: 'var(--x-29995C)', bg: 'var(--x-EEF8F1)', border: 'var(--x-CDEBD6)' },
  rejected:  { label: 'Rejected',  color: 'var(--x-6A6A66)', bg: 'var(--x-F3F5F9)', border: 'var(--x-DCD9D3)' },
  no_quorum: { label: 'No quorum', color: 'var(--x-C4622D)', bg: 'var(--x-FDF3ED)', border: 'var(--x-F5D3BE)' },
};

const CATEGORY_STYLE = {
  aip:       { label: 'AIP',       color: 'var(--x-4949DF)', bg: 'var(--x-F1F0FF)', border: 'var(--x-DCD9F7)' },
  parameter: { label: 'Parameter', color: 'var(--x-C4622D)', bg: 'var(--x-FDF3ED)', border: 'var(--x-F5D3BE)' },
  library:   { label: 'Library',   color: 'var(--x-29995C)', bg: 'var(--x-EEF8F1)', border: 'var(--x-CDEBD6)' },
  general:   { label: 'General',   color: 'var(--x-4F4F4A)', bg: 'var(--x-F3F5F9)', border: 'var(--x-DCD9D3)' },
};

function Badge({ s }) {
  return (
    <span
      className="inline-block text-[12px] px-2.5 py-1 border whitespace-nowrap font-bold rounded-full"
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

export function AddrLink({ addr, short = true, className = 'font-dm-mono text-[#4949DF] hover:text-[#4949DF]' }) {
  if (!addr) return <span className="text-[#8E8E88]">unknown</span>;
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
        <span className={`font-dm-mono ${text} text-[#29995C] tabular-nums`}>For: {fmtAse(f)} ASE ({pctFor}%)</span>
        <span className={`font-dm-mono ${text} text-[#C0504D] tabular-nums`}>Against: {fmtAse(a)} ASE ({total > 0n ? 100 - pctFor : 0}%)</span>
      </div>
      <div className={`${small ? 'h-1' : 'h-1.5'} overflow-hidden flex bg-[#EFEDE8]`}>
        {total > 0n && (
          <>
            <div style={{ width: `${pctFor}%`, backgroundColor: 'var(--x-29995C)' }} />
            <div style={{ width: `${100 - pctFor}%`, backgroundColor: 'var(--x-C0504D)' }} />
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
      <p className={`font-dm-mono text-[11px] leading-relaxed ${result.ok ? 'text-[#29995C]' : 'text-[#C0504D]'}`}>{scrubAddresses(result.text)}</p>
      {result.txHash && (
        <Link href={txPath(result.txHash)} className="inline-block font-dm-mono text-[11px] text-[#4949DF] hover:text-[#4949DF] hover:underline">
          View transaction →
        </Link>
      )}
    </div>
  );
}

export function PausedNote({ children }) {
  return (
    <div className="border border-[#F5D3BE] bg-[#FDF6E8] px-4 py-3">
      <p className="text-[14px] text-[#C4622D] leading-relaxed font-medium">{children}</p>
    </div>
  );
}

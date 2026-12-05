// asentum-explorer · Holders tab of an ARC-20 token's address page
// (2026-11-07). Balances come from the token contract (balanceOf), read by
// the indexer's holders worker, not summed from transfers: transfers are
// only indexed from block 306,001, so a sum would be wrong for early holders.
// The share is of the balances counted so far.
//
// milkie · 2026

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ChevronLeft, ChevronRight, AlertTriangle } from 'lucide-react';
import { shortHash, formatAddress, addressPath, systemName, scrubAddresses } from '@/lib/format';
import { formatUnits } from '@/lib/transfers.mjs';
import { NameLabel } from '@/components/NameTag';
import { TokenLogo, TokenCheck } from '@/components/TokenMark';

const PAGE_SIZE = 25;

const th = 'text-left px-4 py-3 text-[12px] uppercase tracking-[0.06em] text-[#6A6A66] font-bold';

function AddrCell({ addr }) {
  if (!addr) return <span className="text-[#8E8E88]">-</span>;
  const name = systemName(addr);
  return (
    <Link href={addressPath(addr)} title={formatAddress(addr)} className="font-dm-mono text-[#4949DF] hover:text-[#4949DF]">
      {name || <NameLabel addr={addr}>{shortHash(formatAddress(addr), 10, 6)}</NameLabel>}
    </Link>
  );
}

// "12.3456" -> "12.35%", and a tiny share as "<0.01%".
function pctLabel(p) {
  const n = Number(p);
  if (!Number.isFinite(n)) return '-';
  if (n > 0 && n < 0.01) return '<0.01%';
  return `${n.toFixed(2)}%`;
}

export default function AddressHolders({ hexAddr }) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => { setPage(1); }, [hexAddr]);

  useEffect(() => {
    if (!hexAddr) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetch(`/api/indexer/token/${hexAddr}/holders?page=${page}&size=${PAGE_SIZE}`)
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || 'indexer error');
        if (!cancelled) setData(j);
      })
      .catch((err) => { if (!cancelled) { setData(null); setError(err.message); } })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [hexAddr, page]);

  const rows = data?.rows || [];
  const total = data?.total || 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const decimals = data?.token?.decimals ?? 18;
  const symbol = data?.token?.symbol || '';
  const pending = data?.pending || 0;

  return (
    <div>
      <div className="px-5 py-4 border-b border-[#E8E6E1] flex items-center justify-between flex-wrap gap-3">
        <h2 className="fig font-bold text-[#323232] text-[14px] flex items-center gap-1.5">
          <TokenLogo addr={hexAddr} size={16} />
          Holders
          <TokenCheck addr={hexAddr} size={13} />
          {total > 0 && <span className="text-[#6A6A66] font-normal text-[12px] ml-1">({total.toLocaleString()})</span>}
        </h2>
        {totalPages > 1 && (
          <div className="flex items-center gap-2">
            <button
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={page <= 1 || loading}
              className="px-2 py-1 border border-[#E8E6E1] hover:border-[#DCD9D3] disabled:opacity-40 disabled:cursor-not-allowed font-dm-mono text-[12px] text-[#55554F] flex items-center gap-1"
            >
              <ChevronLeft className="w-3 h-3" /> Prev
            </button>
            <span className="font-dm-mono text-[12px] text-[#6A6A66]">Page {page} of {totalPages}</span>
            <button
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              disabled={page >= totalPages || loading}
              className="px-2 py-1 border border-[#E8E6E1] hover:border-[#DCD9D3] disabled:opacity-40 disabled:cursor-not-allowed font-dm-mono text-[12px] text-[#55554F] flex items-center gap-1"
            >
              Next <ChevronRight className="w-3 h-3" />
            </button>
          </div>
        )}
      </div>

      {error && (
        <div className="p-4 flex items-start gap-3">
          <AlertTriangle className="w-4 h-4 text-[#C4622D] mt-0.5" />
          <div className="text-[13px] text-[#C4622D] leading-relaxed font-medium">
            Holders are unavailable right now.
            <div className="text-[#6A6A66] mt-1">{scrubAddresses(error)}</div>
          </div>
        </div>
      )}

      {!error && loading && !data && <p className="text-[14px] text-[#8E8E88] p-4 leading-relaxed font-medium">Loading…</p>}

      {!error && data && rows.length === 0 && (
        <p className="text-[14px] text-[#8E8E88] p-4 leading-relaxed font-medium">
          {pending > 0 ? 'No holder balances counted yet.' : 'No holders found for this token.'}
        </p>
      )}

      {!error && rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-[14px]">
            <thead className="bg-[#F3F5F9]/70">
              <tr>
                <th className={th}>Rank</th>
                <th className={th}>Holder</th>
                <th className={`${th} text-right`}>Balance</th>
                <th className={`${th} text-right`}>Share</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((h, i) => (
                <tr key={h.holder} className="border-b border-[#EFEDE8] hover:bg-[#FAFAF8] last:border-b-0">
                  <td className="px-4 py-2 font-dm-mono text-[#6A6A66] tabular-nums">{((page - 1) * PAGE_SIZE + i + 1).toLocaleString()}</td>
                  <td className="px-4 py-2"><AddrCell addr={h.holder} /></td>
                  <td className="px-4 py-2 text-right font-dm-mono tabular-nums text-[#323232] whitespace-nowrap">
                    {formatUnits(h.balance, decimals)}{symbol && <span className="text-[#6A6A66]"> {symbol}</span>}
                  </td>
                  <td className="px-4 py-2 text-right font-dm-mono tabular-nums text-[#55554F]">{pctLabel(h.pct)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data && pending > 0 && (
        <p className="text-[14px] text-[#8E8E88] px-5 py-4 border-t border-[#EFEDE8] leading-relaxed font-medium">
          Holder balances are still being counted ({pending.toLocaleString()} left to check), so the list and shares can still change.
        </p>
      )}
    </div>
  );
}

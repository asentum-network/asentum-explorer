// asentum-explorer · Transfers tab of the address page. Native ASE paid out
// by contracts and ARC-20 token transfers that touch the address, read from
// receipt events by the indexer. A swap pays out here, not in the top-level
// transaction, which is why swaps looked like they "didn't show up".
//
// milkie · 2026

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ChevronLeft, ChevronRight, AlertTriangle } from 'lucide-react';
import { shortHash, relativeTime, formatAddress, addressPath, systemName, scrubAddresses } from '@/lib/format';
import { formatUnits } from '@/lib/transfers.mjs';
import { NameLabel } from '@/components/NameTag';
import { TokenLogo, TokenCheck } from '@/components/TokenMark';

const PAGE_SIZE = 25;
const KINDS = [
  { key: null, label: 'All' },
  { key: 'native', label: 'ASE payouts' },
  { key: 'token', label: 'Tokens' },
];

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

export default function AddressTransfers({ hexAddr }) {
  const [kind, setKind] = useState(null);
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => { setPage(1); }, [hexAddr, kind]);

  useEffect(() => {
    if (!hexAddr) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    const qs = new URLSearchParams({ page: String(page), size: String(PAGE_SIZE) });
    if (kind) qs.set('kind', kind);
    fetch(`/api/indexer/address/${hexAddr}/transfers?${qs}`)
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || 'indexer error');
        if (!cancelled) setData(j);
      })
      .catch((err) => { if (!cancelled) { setData(null); setError(err.message); } })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [hexAddr, kind, page]);

  const rows = data?.rows || [];
  const total = data?.total || 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const self = (hexAddr || '').toLowerCase();

  return (
    <div>
      <div className="px-5 py-4 border-b border-[#E8E6E1] flex items-center justify-between flex-wrap gap-3">
        <div className="flex gap-1">
          {KINDS.map((k) => (
            <button
              key={k.label}
              onClick={() => setKind(k.key)}
              className={`text-[12px] uppercase tracking-[0.06em] px-2 py-1 border transition-colors ${kind === k.key ? 'border-[#4949DF] text-[#4949DF]' : 'border-[#E8E6E1] text-[#6A6A66] hover:text-[#4949DF]'} font-bold`}
            >
              {k.label}
            </button>
          ))}
        </div>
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
            Transfers are unavailable right now.
            <div className="text-[#6A6A66] mt-1">{scrubAddresses(error)}</div>
          </div>
        </div>
      )}

      {!error && loading && !data && <p className="text-[14px] text-[#8E8E88] p-4 leading-relaxed font-medium">Loading…</p>}

      {!error && data && rows.length === 0 && (
        <p className="text-[14px] text-[#8E8E88] p-4 leading-relaxed font-medium">No transfers found for this address.</p>
      )}

      {!error && rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-[14px]">
            <thead className="bg-[#F3F5F9]/70">
              <tr>
                <th className={th}>Tx</th>
                <th className={th}>Block</th>
                <th className={th}>Age</th>
                <th className={th}>Direction</th>
                <th className={th}>From</th>
                <th className={th}>To</th>
                <th className={`${th} text-right`}>Amount</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => {
                const out = t.from_addr === self;
                const into = t.to_addr === self;
                return (
                  <tr key={`${t.tx_hash}:${t.log_index}`} className="border-b border-[#EFEDE8] hover:bg-[#FAFAF8] last:border-b-0">
                    <td className="px-4 py-2">
                      <Link href={`/tx/${t.tx_hash}`} className="font-dm-mono text-[#4949DF] hover:text-[#4949DF]">
                        {shortHash(t.tx_hash, 8, 6)}
                      </Link>
                    </td>
                    <td className="px-4 py-2">
                      <Link href={`/block/${t.block_number}`} className="font-dm-mono text-[#4949DF] hover:text-[#4949DF] tabular-nums">
                        #{Number(t.block_number).toLocaleString()}
                      </Link>
                    </td>
                    <td className="px-4 py-2 font-dm-mono text-[#55554F]">{relativeTime(t.timestamp)}</td>
                    <td className="px-4 py-2">
                      <span
                        className="inline-block text-[12px] px-2.5 py-1 font-bold rounded-full"
                        style={out && !into
                          ? { color: 'var(--x-C4622D)', backgroundColor: 'var(--x-FDF3ED)', border: '1px solid #F5D3BE' }
                          : { color: 'var(--x-29995C)', backgroundColor: 'var(--x-EEF8F1)', border: '1px solid #CDEBD6' }}
                      >
                        {out && into ? 'Self' : out ? 'Out' : 'In'}
                      </span>
                    </td>
                    <td className="px-4 py-2"><AddrCell addr={t.from_addr} /></td>
                    <td className="px-4 py-2"><AddrCell addr={t.to_addr} /></td>
                    <td className="px-4 py-2 text-right font-dm-mono tabular-nums text-[#323232] whitespace-nowrap">
                      {formatUnits(t.value, t.kind === 'native' ? 18 : t.decimals ?? 18)}{' '}
                      {t.kind === 'native' ? (
                        <span className="text-[#29995C]">ASE</span>
                      ) : t.token ? (
                        <span className="inline-flex items-center gap-1 align-middle">
                          <TokenLogo addr={t.token} size={14} />
                          <Link href={addressPath(t.token)} title={t.token_name || formatAddress(t.token)} className="text-[#4949DF] hover:text-[#4949DF] hover:underline">
                            {t.symbol || shortHash(formatAddress(t.token), 8, 4)}
                          </Link>
                          <TokenCheck addr={t.token} size={12} />
                        </span>
                      ) : (
                        <span className="text-[#6A6A66]" title="The token could not be worked out from this transaction's events">unknown token</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {data?.indexedFrom != null && data.indexedFrom > 0 && (
        <p className="text-[14px] text-[#8E8E88] px-5 py-4 border-t border-[#EFEDE8] leading-relaxed font-medium">
          Transfers are listed from block #{Number(data.indexedFrom).toLocaleString()} on. Older ones are still being added.
        </p>
      )}
    </div>
  );
}

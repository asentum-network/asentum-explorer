// asentum-explorer · Token holdings on the address page: every ARC-20 token
// the address has sent or received, with its current balanceOf. The list of
// tokens comes from the indexer's transfers; balances are read live.
//
// milkie · 2026

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Coins } from 'lucide-react';
import { shortHash, formatAddress, addressPath } from '@/lib/format';
import { formatUnits } from '@/lib/transfers.mjs';
import { TokenLogo, TokenCheck } from '@/components/TokenMark';

export default function TokenHoldings({ hexAddr }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!hexAddr) return;
    let cancelled = false;
    setData(null);
    setError(false);
    fetch(`/api/indexer/address/${hexAddr}/tokens`)
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || 'indexer error');
        if (!cancelled) setData(j);
      })
      .catch(() => { if (!cancelled) setError(true); });
    return () => { cancelled = true; };
  }, [hexAddr]);

  if (error || !data) return null;
  const all = Array.isArray(data.tokens) ? data.tokens : [];
  if (all.length === 0) return null;
  const held = all
    .filter((t) => { try { return BigInt(t.balance || '0') > 0n; } catch { return false; } })
    .sort((a, b) => String(a.symbol || '').localeCompare(String(b.symbol || '')));
  const unknown = all.filter((t) => t.balance == null).length;
  const empty = all.length - held.length - unknown;

  return (
    <div className="border border-[#1F1F1F] bg-[#0A0A0A] mb-6">
      <div className="px-4 py-3 border-b border-[#1F1F1F] flex items-center justify-between flex-wrap gap-2">
        <h2 className="font-plus font-bold text-white text-[14px] flex items-center gap-2">
          <Coins className="w-4 h-4 text-[#A6A6FF]" /> Token holdings
          <span className="text-[#7D7D7D] font-normal text-[12px]">({held.length})</span>
        </h2>
        <span className="font-dm-mono text-[10px] text-[#5A5A5A]">
          ARC-20 tokens this address has sent or received
          {empty > 0 ? ` · ${empty} with a zero balance not shown` : ''}
        </span>
      </div>
      {held.length === 0 ? (
        <p className="font-dm-mono text-[12px] text-[#5A5A5A] p-4">No token balance right now.</p>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
          {held.map((t) => (
            <Link
              key={t.address}
              href={addressPath(t.address)}
              title={formatAddress(t.address)}
              className="flex items-center justify-between gap-3 px-4 py-3 border-b border-[#1A1A1A] hover:bg-[#0F0F0F]"
            >
              <span className="min-w-0 flex items-center gap-2">
                <TokenLogo addr={t.address} size={20} />
                <span className="min-w-0">
                  <span className="flex items-center gap-1 font-dm-mono text-[12px] text-[#A6A6FF] min-w-0">
                    <span className="truncate">{t.symbol || shortHash(formatAddress(t.address), 8, 4)}</span>
                    <TokenCheck addr={t.address} size={12} />
                  </span>
                  {t.name && <span className="block font-dm-mono text-[10px] text-[#5A5A5A] truncate">{t.name}</span>}
                </span>
              </span>
              <span className="font-dm-mono text-[12px] text-white tabular-nums whitespace-nowrap">
                {formatUnits(t.balance, t.decimals ?? 18)}
              </span>
            </Link>
          ))}
        </div>
      )}
      {all.length >= (data.limit || Infinity) && (
        <p className="font-dm-mono text-[10px] text-[#5A5A5A] px-4 py-3">Showing the first {data.limit} tokens this address has used.</p>
      )}
    </div>
  );
}

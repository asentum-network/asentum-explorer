// asentum-explorer · Address page "Names" section: the address's primary
// @name, every name it owns, and its name history. Hidden until names are
// live (the indexer answers active:false before the flag day).
//
// milkie · 2026

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { AtSign } from 'lucide-react';
import { NameEventLine } from '@/components/NameUi';

export default function AddressNames({ hexAddr }) {
  const [data, setData] = useState(null);

  useEffect(() => {
    setData(null);
    if (!hexAddr) return undefined;
    let cancelled = false;
    fetch(`/api/indexer/names/address/${hexAddr}`)
      .then(async (r) => { if (!r.ok) return; const j = await r.json(); if (!cancelled) setData(j); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [hexAddr]);

  if (!data || data.active !== true) return null;
  const names = Array.isArray(data.names) ? data.names : [];
  const history = Array.isArray(data.history) ? data.history : [];

  return (
    <div className="border border-[#1F1F1F] bg-[#0A0A0A] mb-6">
      <div className="px-4 py-3 border-b border-[#1F1F1F] flex items-center justify-between flex-wrap gap-2">
        <h2 className="font-plus font-bold text-white text-[14px] flex items-center gap-2">
          <AtSign className="w-4 h-4 text-[#C4B5FD]" /> Names
          {data.total > 0 && <span className="text-[#7D7D7D] font-normal text-[12px]">({data.total})</span>}
        </h2>
        <Link href="/names" className="font-dm-mono text-[10px] uppercase tracking-[0.1em] text-[#C4B5FD] hover:text-white">
          Get an @name
        </Link>
      </div>
      {names.length === 0 ? (
        <p className="font-dm-mono text-[12px] text-[#5A5A5A] p-4">This address owns no names.</p>
      ) : (
        <div className="flex flex-wrap gap-2 p-4">
          {names.map((n) => (
            <Link
              key={n.name}
              href={`/name/${encodeURIComponent(n.name)}`}
              className="inline-flex items-center gap-2 font-dm-mono text-[12px] px-2 py-1 border border-[#2A1845] bg-[#150D20] text-[#C4B5FD] hover:border-[#A6A6FF]"
              title={`Registered at block ${n.registeredBlock.toLocaleString()}`}
            >
              @{n.name}
              {data.primary === n.name && (
                <span className="font-dm-mono text-[9px] uppercase tracking-[0.1em] px-1 py-0.5 text-[#4ADE80] bg-[#0A1408] border border-[#1A3A1A]">Primary</span>
              )}
            </Link>
          ))}
        </div>
      )}
      {history.length > 0 && (
        <div className="border-t border-[#1F1F1F]">
          <p className="px-4 pt-3 font-dm-mono text-[10px] uppercase tracking-[0.15em] text-[#7D7D7D]">Name history</p>
          <div className="divide-y divide-[#1A1A1A]">
            {history.slice(0, 20).map((e) => <NameEventLine key={`${e.txHash}-${e.logIndex}`} e={e} showName />)}
          </div>
        </div>
      )}
    </div>
  );
}

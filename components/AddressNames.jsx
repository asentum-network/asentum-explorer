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
    <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden mb-6">
      <div className="px-5 py-4 border-b border-[#E8E6E1] flex items-center justify-between flex-wrap gap-2">
        <h2 className="fig font-bold text-[#323232] text-[14px] flex items-center gap-2">
          <AtSign className="w-4 h-4 text-[#6C5CE0]" /> Names
          {data.total > 0 && <span className="text-[#6A6A66] font-normal text-[12px]">({data.total})</span>}
        </h2>
        <Link href="/names" className="text-[12px] uppercase tracking-[0.06em] text-[#6C5CE0] hover:text-[#4949DF] font-bold">
          Get an @name
        </Link>
      </div>
      {names.length === 0 ? (
        <p className="text-[14px] text-[#8E8E88] p-4 leading-relaxed font-medium">This address owns no names.</p>
      ) : (
        <div className="flex flex-wrap gap-2 p-4">
          {names.map((n) => (
            <Link
              key={n.name}
              href={`/name/${encodeURIComponent(n.name)}`}
              className="inline-flex items-center gap-2 font-dm-mono text-[12px] px-2 py-1 border border-[#DCD9F7] bg-[#F1F0FF] text-[#6C5CE0] hover:border-[#4949DF]"
              title={`Registered at block ${n.registeredBlock.toLocaleString()}`}
            >
              @{n.name}
              {data.primary === n.name && (
                <span className="text-[12px] px-2.5 py-1 text-[#29995C] bg-[#EEF8F1] font-bold rounded-full">Primary</span>
              )}
            </Link>
          ))}
        </div>
      )}
      {history.length > 0 && (
        <div className="border-t border-[#E8E6E1]">
          <p className="px-4 pt-3 text-[12px] text-[#6A6A66] font-bold rounded-full">Name history</p>
          <div className="divide-y divide-[#EFEDE8]">
            {history.slice(0, 20).map((e) => <NameEventLine key={`${e.txHash}-${e.logIndex}`} e={e} showName />)}
          </div>
        </div>
      )}
    </div>
  );
}

// asentum-explorer · NFT collections. Every ARC-721 collection the indexer
// has seen a Transfer for and confirmed with standard(), newest first.
// Sourced from the indexer (/nft/collections).
//
// milkie · 2026

import { useEffect, useState } from 'react';
import Link from 'next/link';
import Layout from '@/components/Layout';
import { NftImage, Pager, nftPath } from '@/components/NftUi';
import { shortHash, formatAddress, scrubAddresses } from '@/lib/format';

const PAGE_SIZE = 24;

export default function NftCollections() {
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetch(`/api/indexer/nft/collections?page=${page}&size=${PAGE_SIZE}`)
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || `indexer HTTP ${r.status}`);
        if (!cancelled) setData(j);
      })
      .catch((err) => { if (!cancelled) setError(err.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [page]);

  const rows = data?.rows || [];
  const total = data?.total || 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const items = rows.reduce((s, c) => s + (c.tokens || 0), 0);

  return (
    <Layout title="NFTs" description="ARC-721 NFT collections on the Asentum testnet.">
      <section className="dash-border-t px-[4%] py-10">
        <div className="max-w-6xl mx-auto">
          <h1 className="font-plus text-[28px] md:text-[36px] font-bold text-white mb-2">NFT Collections</h1>
          <p className="font-dm-mono text-[12px] text-[#7D7D7D]">
            Every ARC-721 collection on the chain, found from its Transfer events and confirmed with{' '}
            <span className="text-[#CACACA]">standard()</span>. New collections appear here after their first mint.
          </p>
        </div>
      </section>

      {/* Stats band */}
      <section className="dash-border-t">
        <div className="grid grid-cols-1 md:grid-cols-2">
          <div className="flex flex-col items-center justify-center text-center px-6 py-8 min-h-[120px] dash-sep-r-desktop">
            <p className="font-dm-mono text-[10px] uppercase tracking-[0.15em] text-[#5A5A5A] mb-3">Collections</p>
            <p className="font-plus text-[26px] md:text-[32px] font-bold tabular-nums leading-none text-white">
              {data == null ? '-' : total.toLocaleString()}
            </p>
          </div>
          <div className="flex flex-col items-center justify-center text-center px-6 py-8 min-h-[120px]">
            <p className="font-dm-mono text-[10px] uppercase tracking-[0.15em] text-[#5A5A5A] mb-3">Items{totalPages > 1 ? ' on this page' : ''}</p>
            <p className="font-plus text-[26px] md:text-[32px] font-bold tabular-nums leading-none" style={{ color: '#A6A6FF' }}>
              {data == null ? '-' : items.toLocaleString()}
            </p>
          </div>
        </div>
      </section>

      {error && (
        <section className="dash-border-t px-[4%] py-4">
          <p className="font-dm-mono text-[12px] text-[#F87171]">{scrubAddresses(error)}</p>
        </section>
      )}

      <section className="dash-border-t px-[4%] py-10">
        <div className="max-w-6xl mx-auto">
          <div className="flex items-center justify-between flex-wrap gap-3 mb-3">
            <p className="font-dm-mono text-[10px] uppercase tracking-[0.15em] text-[#7D7D7D]">ARC-721</p>
            <Pager page={page} totalPages={totalPages} loading={loading} onPage={setPage} />
          </div>

          {loading && data == null && <p className="font-dm-mono text-[12px] text-[#5A5A5A]">Loading…</p>}
          {!loading && !error && rows.length === 0 && (
            <div className="border border-[#1F1F1F] bg-[#0A0A0A] p-6">
              <p className="font-dm-mono text-[12px] text-[#5A5A5A]">No NFT collections indexed yet.</p>
            </div>
          )}

          {rows.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {rows.map((c) => (
                <Link
                  key={c.address}
                  href={nftPath(c.address)}
                  className="group flex gap-4 border border-[#1F1F1F] bg-[#0A0A0A] hover:border-[#2A2A2A] transition-colors p-3"
                >
                  <NftImage src={c.image} alt={c.name || ''} className="w-20 h-20 flex-shrink-0 border border-[#1F1F1F]" />
                  <div className="min-w-0 flex-1">
                    <p className="font-plus font-bold text-[15px] text-white truncate group-hover:text-[#A6A6FF]">{c.name || 'Unnamed collection'}</p>
                    <p className="font-dm-mono text-[10px] text-[#7D7D7D] truncate mb-2">
                      {c.symbol || '-'} · {shortHash(formatAddress(c.address), 10, 6)}
                    </p>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 font-dm-mono text-[10px] text-[#5A5A5A]">
                      <span><span className="text-[#CACACA] tabular-nums">{c.totalSupply ?? c.tokens ?? '-'}</span> items</span>
                      <span><span className="text-[#CACACA] tabular-nums">{c.holders ?? '-'}</span> holders</span>
                      <span>since #{Number(c.firstBlock).toLocaleString()}</span>
                    </div>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </div>
      </section>
    </Layout>
  );
}

// asentum-explorer · NFT collection page: name, symbol, supply and contract,
// then the collection's tokens as a grid of cards, and its transfers.
// Sourced from the indexer (/nft/collection/:addr).
//
// milkie · 2026

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import Layout from '@/components/Layout';
import StatCard from '@/components/StatCard';
import { NftImage, NftCard, Pager, NftTransfersTable } from '@/components/NftUi';
import { formatAddress, toAse1, addressPath, shortHash, scrubAddresses } from '@/lib/format';
import { AlertTriangle } from 'lucide-react';

const PAGE_SIZE = 24;
const TX_PAGE_SIZE = 25;

function Field({ label, children }) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-[200px_1fr] gap-1 md:gap-4 py-3 border-b border-[#1A1A1A] last:border-b-0">
      <p className="font-dm-mono text-[10px] uppercase tracking-[0.15em] text-[#7D7D7D] md:pt-1">{label}</p>
      <div className="font-dm-mono text-[12px] text-white break-all">{children}</div>
    </div>
  );
}

export default function NftCollection() {
  const router = useRouter();
  const { address } = router.query;
  const canonical = typeof address === 'string' ? toAse1(address) : null;
  const invalid = typeof address === 'string' && !canonical;

  const [tab, setTab] = useState('items');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [txPage, setTxPage] = useState(1);
  const [txs, setTxs] = useState(null);
  const [txLoading, setTxLoading] = useState(false);

  // Canonical URL is /nft/<ase1>.
  useEffect(() => {
    if (!router.isReady || typeof address !== 'string' || !canonical) return;
    if (address !== canonical) router.replace(`/nft/${canonical}`);
  }, [router, address, canonical]);

  useEffect(() => {
    if (!canonical) { if (invalid) setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetch(`/api/indexer/nft/collection/${canonical}?page=${page}&size=${PAGE_SIZE}`)
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || `indexer HTTP ${r.status}`);
        if (!cancelled) setData(j);
      })
      .catch((err) => { if (!cancelled) setError(err.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [canonical, invalid, page]);

  useEffect(() => {
    if (!canonical || tab !== 'transfers') return;
    let cancelled = false;
    setTxLoading(true);
    fetch(`/api/indexer/nft/collection/${canonical}/transfers?page=${txPage}&size=${TX_PAGE_SIZE}`)
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || 'indexer error');
        if (!cancelled) setTxs(j);
      })
      .catch(() => { if (!cancelled) setTxs({ rows: [], total: 0, failed: true }); })
      .finally(() => { if (!cancelled) setTxLoading(false); });
    return () => { cancelled = true; };
  }, [canonical, tab, txPage]);

  const c = data?.collection;
  const tokens = data?.tokens?.rows || [];
  const totalTokens = data?.tokens?.total || 0;
  const totalPages = Math.max(1, Math.ceil(totalTokens / PAGE_SIZE));
  const txTotalPages = Math.max(1, Math.ceil((txs?.total || 0) / TX_PAGE_SIZE));

  return (
    <Layout title={c?.name ? `${c.name} (NFT)` : 'NFT collection'}>
      <section className="dash-border-t px-[4%] py-12">
        <div className="max-w-6xl mx-auto">
          <p className="font-dm-mono text-[10px] uppercase tracking-[0.15em] text-[#7D7D7D] mb-1">
            <Link href="/nfts" className="hover:text-white">NFT collections</Link> · ARC-721
          </p>

          {invalid && <h1 className="font-plus text-[22px] font-bold text-white mb-4">Invalid address</h1>}
          {loading && !data && !invalid && <p className="font-dm-mono text-[12px] text-[#5A5A5A]">Loading…</p>}
          {error && (
            <div className="border border-[#1F1F1F] bg-[#0A0A0A] p-4 flex items-start gap-3 mt-4">
              <AlertTriangle className="w-4 h-4 text-[#F29751] mt-0.5" />
              <div className="font-dm-mono text-[11px] text-[#F29751]">
                {/not verified|not an indexed/.test(error)
                  ? 'This address is not an indexed ARC-721 collection.'
                  : 'The NFT index is unavailable right now.'}
                <div className="text-[#7D7D7D] mt-1">{scrubAddresses(error)}</div>
                {canonical && (
                  <Link href={addressPath(canonical)} className="inline-block mt-2 text-[#A6A6FF] hover:text-white underline">View the address</Link>
                )}
              </div>
            </div>
          )}

          {c && (
            <>
              <div className="flex flex-col sm:flex-row gap-5 mb-6 mt-2">
                <NftImage src={c.image} alt={c.name || ''} className="w-28 h-28 flex-shrink-0 border border-[#1F1F1F]" iconSize="w-8 h-8" />
                <div className="min-w-0">
                  <h1 className="font-plus text-[24px] md:text-[32px] font-bold text-white break-words leading-tight">{c.name || 'Unnamed collection'}</h1>
                  <p className="font-dm-mono text-[12px] text-[#A6A6FF] mt-1">{c.symbol || '-'}</p>
                  {c.description && (
                    <p className="font-dm-mono text-[12px] text-[#A1A1A6] mt-3 max-w-3xl whitespace-pre-wrap break-words">{c.description}</p>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-6">
                <StatCard label="Items" value={c.totalSupply ?? c.tokens ?? '-'} sub={c.totalMinted ? `${c.totalMinted} minted · ${c.burned || 0} burned` : null} color="#A6A6FF" />
                <StatCard label="Holders" value={c.holders ?? '-'} />
                <StatCard label="Max supply" value={c.maxSupply && c.maxSupply !== '0' ? c.maxSupply : 'No cap'} />
                <StatCard label="Standard" value="ARC-721" color="#26CC6B" />
              </div>

              <div className="border border-[#1F1F1F] bg-[#0A0A0A] px-4 py-2 mb-6">
                <Field label="Contract">
                  <Link href={addressPath(c.address)} className="text-[#A6A6FF] hover:text-white underline">{formatAddress(c.address)}</Link>
                </Field>
                {c.owner && (
                  <Field label="Collection owner">
                    <Link href={addressPath(c.owner)} className="text-[#A6A6FF] hover:text-white underline">{formatAddress(c.owner)}</Link>
                  </Field>
                )}
                <Field label="First mint">
                  {c.firstTx ? (
                    <Link href={`/tx/${c.firstTx}`} className="text-[#A6A6FF] hover:text-white underline tabular-nums">#{Number(c.firstBlock).toLocaleString()}</Link>
                  ) : `#${Number(c.firstBlock).toLocaleString()}`}
                  <span className="text-[#5A5A5A]"> · {shortHash(c.firstTx || '', 8, 6)}</span>
                </Field>
              </div>

              <div className="flex gap-1 mb-2">
                {[{ key: 'items', label: `Items (${totalTokens})` }, { key: 'transfers', label: 'Transfers' }].map((t) => (
                  <button
                    key={t.key}
                    onClick={() => setTab(t.key)}
                    className={`font-dm-mono text-[10px] uppercase tracking-[0.1em] px-3 py-1.5 border transition-colors ${tab === t.key ? 'border-[#A6A6FF] text-[#A6A6FF] bg-[#0A0A0A]' : 'border-[#1F1F1F] text-[#7D7D7D] hover:text-white'}`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {tab === 'items' && (
                <div className="border border-[#1F1F1F] bg-[#0A0A0A]">
                  <div className="px-4 py-3 border-b border-[#1F1F1F] flex items-center justify-between flex-wrap gap-3">
                    <h2 className="font-plus font-bold text-white text-[14px]">Items</h2>
                    <Pager page={page} totalPages={totalPages} loading={loading} onPage={setPage} />
                  </div>
                  {tokens.length === 0 ? (
                    <p className="font-dm-mono text-[12px] text-[#5A5A5A] p-4">No tokens in this collection right now.</p>
                  ) : (
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3 p-4">
                      {tokens.map((t) => <NftCard key={t.tokenId} token={t} />)}
                    </div>
                  )}
                </div>
              )}

              {tab === 'transfers' && (
                <div className="border border-[#1F1F1F] bg-[#0A0A0A]">
                  <div className="px-4 py-3 border-b border-[#1F1F1F] flex items-center justify-between flex-wrap gap-3">
                    <h2 className="font-plus font-bold text-white text-[14px]">
                      Transfers {txs?.total > 0 && <span className="text-[#7D7D7D] font-normal text-[12px] ml-1">({txs.total.toLocaleString()})</span>}
                    </h2>
                    <Pager page={txPage} totalPages={txTotalPages} loading={txLoading} onPage={setTxPage} />
                  </div>
                  {txLoading && !txs && <p className="font-dm-mono text-[12px] text-[#5A5A5A] p-4">Loading…</p>}
                  {txs?.failed && <p className="font-dm-mono text-[11px] text-[#F29751] p-4">Transfers are unavailable right now.</p>}
                  {txs && !txs.failed && txs.rows.length === 0 && <p className="font-dm-mono text-[12px] text-[#5A5A5A] p-4">No transfers yet.</p>}
                  {txs?.rows?.length > 0 && <NftTransfersTable rows={txs.rows} />}
                </div>
              )}
            </>
          )}
        </div>
      </section>
    </Layout>
  );
}

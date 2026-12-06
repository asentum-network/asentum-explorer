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
    <div className="grid grid-cols-1 md:grid-cols-[200px_1fr] gap-1 md:gap-4 py-3 border-b border-[#EFEDE8] last:border-b-0">
      <p className="text-[12px] uppercase tracking-[0.06em] text-[#6A6A66] md:pt-1 font-bold">{label}</p>
      <div className="font-dm-mono text-[12px] text-[#323232] break-all">{children}</div>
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
      <section className="px-[6%] py-10 md:py-14">
        <div className="w-full">
          <p className="text-[12px] uppercase tracking-[0.06em] text-[#6A6A66] mb-1 font-bold">
            <Link href="/nfts" className="hover:text-[#4949DF]">NFT collections</Link> · ARC-721
          </p>

          {invalid && <h1 className="fig text-[30px] md:text-[40px] font-semibold tracking-[-0.02em] text-[#323232] mb-4">Invalid address</h1>}
          {loading && !data && !invalid && <p className="text-[14px] text-[#8E8E88] leading-relaxed font-medium">Loading…</p>}
          {error && (
            <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden p-4 flex items-start gap-3 mt-4">
              <AlertTriangle className="w-4 h-4 text-[#C4622D] mt-0.5" />
              <div className="text-[13px] text-[#C4622D] leading-relaxed font-medium">
                {/not verified|not an indexed/.test(error)
                  ? 'This address is not an indexed ARC-721 collection.'
                  : 'The NFT index is unavailable right now.'}
                <div className="text-[#6A6A66] mt-1">{scrubAddresses(error)}</div>
                {canonical && (
                  <Link href={addressPath(canonical)} className="inline-block mt-2 text-[#4949DF] hover:text-[#4949DF] hover:underline">View the address</Link>
                )}
              </div>
            </div>
          )}

          {c && (
            <>
              <div className="flex flex-col sm:flex-row gap-5 mb-6 mt-2">
                <NftImage src={c.image} alt={c.name || ''} className="w-28 h-28 flex-shrink-0 border border-[#E8E6E1]" iconSize="w-8 h-8" />
                <div className="min-w-0">
                  <h1 className="fig text-[30px] md:text-[44px] font-semibold tracking-[-0.02em] text-[#323232] break-words leading-tight">{c.name || 'Unnamed collection'}</h1>
                  <p className="text-[14px] text-[#4949DF] mt-1 leading-relaxed font-medium">{c.symbol || '-'}</p>
                  {c.description && (
                    <p className="text-[14px] text-[#55554F] mt-3 max-w-3xl whitespace-pre-wrap break-words leading-relaxed font-medium">{c.description}</p>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-6">
                <StatCard label="Items" value={c.totalSupply ?? c.tokens ?? '-'} sub={c.totalMinted ? `${c.totalMinted} minted · ${c.burned || 0} burned` : null} color="var(--x-4949DF)" />
                <StatCard label="Holders" value={c.holders ?? '-'} />
                <StatCard label="Max supply" value={c.maxSupply && c.maxSupply !== '0' ? c.maxSupply : 'No cap'} />
                <StatCard label="Standard" value="ARC-721" color="var(--x-29995C)" />
              </div>

              <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden px-4 py-2 mb-6">
                <Field label="Contract">
                  <Link href={addressPath(c.address)} className="text-[#4949DF] hover:text-[#4949DF] hover:underline">{formatAddress(c.address)}</Link>
                </Field>
                {c.owner && (
                  <Field label="Collection owner">
                    <Link href={addressPath(c.owner)} className="text-[#4949DF] hover:text-[#4949DF] hover:underline">{formatAddress(c.owner)}</Link>
                  </Field>
                )}
                <Field label="First mint">
                  {c.firstTx ? (
                    <Link href={`/tx/${c.firstTx}`} className="text-[#4949DF] hover:text-[#4949DF] hover:underline tabular-nums">#{Number(c.firstBlock).toLocaleString()}</Link>
                  ) : `#${Number(c.firstBlock).toLocaleString()}`}
                  <span className="text-[#8E8E88]"> · {shortHash(c.firstTx || '', 8, 6)}</span>
                </Field>
              </div>

              <div className="flex gap-1 mb-2">
                {[{ key: 'items', label: `Items (${totalTokens})` }, { key: 'transfers', label: 'Transfers' }].map((t) => (
                  <button
                    key={t.key}
                    onClick={() => setTab(t.key)}
                    className={`rounded-full text-[13px] font-bold px-4 py-2 border transition-colors ${tab === t.key ? 'border-[#4949DF] text-[#4949DF] bg-[#F1F0FF]' : 'border-[#E8E6E1] text-[#6A6A66] hover:text-[#4949DF]'}`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {tab === 'items' && (
                <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden">
                  <div className="px-5 py-4 border-b border-[#E8E6E1] flex items-center justify-between flex-wrap gap-3">
                    <h2 className="fig font-bold text-[#323232] text-[14px]">Items</h2>
                    <Pager page={page} totalPages={totalPages} loading={loading} onPage={setPage} />
                  </div>
                  {tokens.length === 0 ? (
                    <p className="text-[14px] text-[#8E8E88] p-4 leading-relaxed font-medium">No tokens in this collection right now.</p>
                  ) : (
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3 p-4">
                      {tokens.map((t) => <NftCard key={t.tokenId} token={t} />)}
                    </div>
                  )}
                </div>
              )}

              {tab === 'transfers' && (
                <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden">
                  <div className="px-5 py-4 border-b border-[#E8E6E1] flex items-center justify-between flex-wrap gap-3">
                    <h2 className="fig font-bold text-[#323232] text-[14px]">
                      Transfers {txs?.total > 0 && <span className="text-[#6A6A66] font-normal text-[12px] ml-1">({txs.total.toLocaleString()})</span>}
                    </h2>
                    <Pager page={txPage} totalPages={txTotalPages} loading={txLoading} onPage={setTxPage} />
                  </div>
                  {txLoading && !txs && <p className="text-[14px] text-[#8E8E88] p-4 leading-relaxed font-medium">Loading…</p>}
                  {txs?.failed && <p className="text-[13px] text-[#C4622D] p-4 leading-relaxed font-medium">Transfers are unavailable right now.</p>}
                  {txs && !txs.failed && txs.rows.length === 0 && <p className="text-[14px] text-[#8E8E88] p-4 leading-relaxed font-medium">No transfers yet.</p>}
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

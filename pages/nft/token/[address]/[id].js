// asentum-explorer · NFT token page (/nft/token/<collection>/<id>): the image, name, description and
// attributes from the token's metadata, its owner and collection, and every
// transfer of it. Sourced from the indexer (/nft/token/:addr/:id).
//
// Metadata is written by the collection's deployer: it is shown as plain
// text only, and the image only through <img>.
//
// milkie · 2026

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import Layout from '@/components/Layout';
import { NftImage, NftTransfersTable, nftPath, tokenTitle } from '@/components/NftUi';
import { formatAddress, toAse1, addressPath, relativeTime, absTime, scrubAddresses } from '@/lib/format';
import { AlertTriangle, Flame } from 'lucide-react';

function Field({ label, children }) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-[160px_1fr] gap-1 md:gap-4 py-3 border-b border-[#1A1A1A] last:border-b-0">
      <p className="font-dm-mono text-[10px] uppercase tracking-[0.15em] text-[#7D7D7D] md:pt-1">{label}</p>
      <div className="font-dm-mono text-[12px] text-white break-all">{children}</div>
    </div>
  );
}

// Only http(s) links are ever made clickable; the raw URI is shown as text.
function UriText({ uri, resolved }) {
  if (!uri) return <span className="text-[#5A5A5A]">-</span>;
  if (resolved && /^https?:\/\//i.test(resolved)) {
    return <a href={resolved} target="_blank" rel="noopener noreferrer nofollow" className="text-[#A6A6FF] hover:text-white underline">{uri}</a>;
  }
  return <span className="text-[#A1A1A6]">{uri.length > 300 ? `${uri.slice(0, 300)}…` : uri}</span>;
}

export default function NftToken() {
  const router = useRouter();
  const { address, id } = router.query;
  const canonical = typeof address === 'string' ? toAse1(address) : null;
  const tokenId = typeof id === 'string' && /^[0-9]{1,78}$/.test(id) ? id.replace(/^0+(?=\d)/, '') : null;
  const invalid = router.isReady && (!canonical || !tokenId);

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!router.isReady || !canonical || !tokenId) return;
    if (address !== canonical || id !== tokenId || router.pathname !== '/nft/token/[address]/[id]') {
      router.replace(nftPath(canonical, tokenId));
    }
  }, [router, address, id, canonical, tokenId]);

  useEffect(() => {
    if (!canonical || !tokenId) { if (invalid) setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetch(`/api/indexer/nft/token/${canonical}/${tokenId}`)
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || `indexer HTTP ${r.status}`);
        if (!cancelled) setData(j);
      })
      .catch((err) => { if (!cancelled) setError(err.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [canonical, tokenId, invalid]);

  const t = data?.token;
  const c = data?.collection;
  const transfers = data?.transfers || [];
  const mint = transfers.find((x) => x.kind === 'mint');
  const title = t ? tokenTitle(t) : tokenId ? `#${tokenId}` : 'NFT';

  return (
    <Layout title={t ? `${title} · ${c?.name || 'NFT'}` : 'NFT'}>
      <section className="dash-border-t px-[4%] py-12">
        <div className="max-w-6xl mx-auto">
          <p className="font-dm-mono text-[10px] uppercase tracking-[0.15em] text-[#7D7D7D] mb-4">
            <Link href="/nfts" className="hover:text-white">NFT collections</Link>
            {canonical && (
              <> · <Link href={nftPath(canonical)} className="hover:text-white">{c?.name || 'Collection'}</Link></>
            )}
            {tokenId && <> · #{tokenId}</>}
          </p>

          {invalid && <h1 className="font-plus text-[22px] font-bold text-white">Invalid NFT link</h1>}
          {loading && !data && !invalid && <p className="font-dm-mono text-[12px] text-[#5A5A5A]">Loading…</p>}
          {error && (
            <div className="border border-[#1F1F1F] bg-[#0A0A0A] p-4 flex items-start gap-3">
              <AlertTriangle className="w-4 h-4 text-[#F29751] mt-0.5" />
              <div className="font-dm-mono text-[11px] text-[#F29751]">
                {/token not found/.test(error) ? 'This token has not been indexed.' : /not an indexed/.test(error) ? 'This address is not an indexed ARC-721 collection.' : 'The NFT index is unavailable right now.'}
                <div className="text-[#7D7D7D] mt-1">{scrubAddresses(error)}</div>
              </div>
            </div>
          )}

          {t && (
            <>
              <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] gap-6 mb-6">
                <div>
                  <NftImage src={t.image} alt={title} className="aspect-square w-full border border-[#1F1F1F]" iconSize="w-12 h-12" />
                  {t.burned && (
                    <p className="font-dm-mono text-[11px] text-[#F87171] mt-2 flex items-center gap-1.5"><Flame className="w-3.5 h-3.5" /> This token was burned.</p>
                  )}
                </div>

                <div className="min-w-0">
                  <Link href={nftPath(t.collection)} className="font-dm-mono text-[12px] text-[#A6A6FF] hover:text-white">
                    {c?.name || 'Collection'}{c?.symbol ? ` · ${c.symbol}` : ''}
                  </Link>
                  <h1 className="font-plus text-[24px] md:text-[32px] font-bold text-white break-words leading-tight mt-1 mb-3">{title}</h1>
                  {t.description && (
                    <p className="font-dm-mono text-[12px] text-[#A1A1A6] whitespace-pre-wrap break-words mb-4">{t.description}</p>
                  )}
                  {t.metadataStatus === 'pending' && !t.name && (
                    <p className="font-dm-mono text-[11px] text-[#7D7D7D] mb-4">Metadata is being fetched.</p>
                  )}
                  {t.metadataStatus === 'error' && t.metadataError && t.metadataError !== 'burned' && (
                    <p className="font-dm-mono text-[11px] text-[#F29751] mb-4">Metadata could not be loaded: {scrubAddresses(t.metadataError)}</p>
                  )}

                  <div className="border border-[#1F1F1F] bg-[#0A0A0A] px-4 py-2 mb-4">
                    <Field label="Owner">
                      {t.burned ? <span className="text-[#F87171]">Burned</span> : t.owner ? (
                        <Link href={addressPath(t.owner)} className="text-[#A6A6FF] hover:text-white underline">{formatAddress(t.owner)}</Link>
                      ) : '-'}
                    </Field>
                    <Field label="Token ID">{t.tokenId}</Field>
                    <Field label="Collection">
                      <Link href={nftPath(t.collection)} className="text-[#A6A6FF] hover:text-white underline">{formatAddress(t.collection)}</Link>
                    </Field>
                    <Field label="Minted">
                      {mint ? (
                        <>
                          <Link href={`/tx/${mint.txHash}`} className="text-[#A6A6FF] hover:text-white underline tabular-nums">#{Number(mint.blockNumber).toLocaleString()}</Link>
                          <span className="text-[#7D7D7D] ml-3">{absTime(mint.timestamp)} ({relativeTime(mint.timestamp)})</span>
                        </>
                      ) : t.mintedBlock ? `#${Number(t.mintedBlock).toLocaleString()}` : '-'}
                    </Field>
                    <Field label="Token URI"><UriText uri={t.tokenURI} resolved={t.tokenURIResolved} /></Field>
                  </div>

                  {t.attributes?.length > 0 && (
                    <div>
                      <p className="font-dm-mono text-[10px] uppercase tracking-[0.15em] text-[#7D7D7D] mb-2">Attributes</p>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        {t.attributes.map((a, i) => (
                          <div key={i} className="border border-[#1F1F1F] bg-[#0A0A0A] px-3 py-2 min-w-0">
                            <p className="font-dm-mono text-[9px] uppercase tracking-[0.1em] text-[#7D7D7D] truncate">{a.trait_type || 'Trait'}</p>
                            <p className="font-dm-mono text-[12px] text-white break-words">{a.value}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="border border-[#1F1F1F] bg-[#0A0A0A]">
                <div className="px-4 py-3 border-b border-[#1F1F1F]">
                  <h2 className="font-plus font-bold text-white text-[14px]">
                    Transfer history <span className="text-[#7D7D7D] font-normal text-[12px] ml-1">({transfers.length})</span>
                  </h2>
                </div>
                {transfers.length === 0 ? (
                  <p className="font-dm-mono text-[12px] text-[#5A5A5A] p-4">No transfers indexed.</p>
                ) : (
                  <NftTransfersTable rows={transfers} showToken={false} />
                )}
              </div>
            </>
          )}
        </div>
      </section>
    </Layout>
  );
}

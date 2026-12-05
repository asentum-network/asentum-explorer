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
    <div className="grid grid-cols-1 md:grid-cols-[160px_1fr] gap-1 md:gap-4 py-3 border-b border-[#EFEDE8] last:border-b-0">
      <p className="text-[12px] uppercase tracking-[0.06em] text-[#6A6A66] md:pt-1 font-bold">{label}</p>
      <div className="font-dm-mono text-[12px] text-[#323232] break-all">{children}</div>
    </div>
  );
}

// Only http(s) links are ever made clickable; the raw URI is shown as text.
function UriText({ uri, resolved }) {
  if (!uri) return <span className="text-[#8E8E88]">-</span>;
  if (resolved && /^https?:\/\//i.test(resolved)) {
    return <a href={resolved} target="_blank" rel="noopener noreferrer nofollow" className="text-[#4949DF] hover:text-[#4949DF] hover:underline">{uri}</a>;
  }
  return <span className="text-[#55554F]">{uri.length > 300 ? `${uri.slice(0, 300)}…` : uri}</span>;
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
      <section className="px-[6%] py-10 md:py-14">
        <div className="w-full">
          <p className="text-[12px] uppercase tracking-[0.06em] text-[#6A6A66] mb-4 font-bold">
            <Link href="/nfts" className="hover:text-[#4949DF]">NFT collections</Link>
            {canonical && (
              <> · <Link href={nftPath(canonical)} className="hover:text-[#4949DF]">{c?.name || 'Collection'}</Link></>
            )}
            {tokenId && <> · #{tokenId}</>}
          </p>

          {invalid && <h1 className="fig text-[30px] md:text-[40px] font-semibold tracking-[-0.02em] text-[#323232]">Invalid NFT link</h1>}
          {loading && !data && !invalid && <p className="text-[14px] text-[#8E8E88] leading-relaxed font-medium">Loading…</p>}
          {error && (
            <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden p-4 flex items-start gap-3">
              <AlertTriangle className="w-4 h-4 text-[#C4622D] mt-0.5" />
              <div className="text-[13px] text-[#C4622D] leading-relaxed font-medium">
                {/token not found/.test(error) ? 'This token has not been indexed.' : /not an indexed/.test(error) ? 'This address is not an indexed ARC-721 collection.' : 'The NFT index is unavailable right now.'}
                <div className="text-[#6A6A66] mt-1">{scrubAddresses(error)}</div>
              </div>
            </div>
          )}

          {t && (
            <>
              <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] gap-6 mb-6">
                <div>
                  <NftImage src={t.image} alt={title} className="aspect-square w-full border border-[#E8E6E1]" iconSize="w-12 h-12" />
                  {t.burned && (
                    <p className="text-[13px] text-[#C0504D] mt-2 flex items-center gap-1.5 leading-relaxed font-medium"><Flame className="w-3.5 h-3.5" /> This token was burned.</p>
                  )}
                </div>

                <div className="min-w-0">
                  <Link href={nftPath(t.collection)} className="font-dm-mono text-[12px] text-[#4949DF] hover:text-[#4949DF]">
                    {c?.name || 'Collection'}{c?.symbol ? ` · ${c.symbol}` : ''}
                  </Link>
                  <h1 className="fig text-[30px] md:text-[44px] font-semibold tracking-[-0.02em] text-[#323232] break-words leading-tight mt-1 mb-3">{title}</h1>
                  {t.description && (
                    <p className="text-[14px] text-[#55554F] whitespace-pre-wrap break-words mb-4 leading-relaxed font-medium">{t.description}</p>
                  )}
                  {t.metadataStatus === 'pending' && !t.name && (
                    <p className="text-[13px] text-[#6A6A66] mb-4 leading-relaxed font-medium">Metadata is being fetched.</p>
                  )}
                  {t.metadataStatus === 'error' && t.metadataError && t.metadataError !== 'burned' && (
                    <p className="text-[13px] text-[#C4622D] mb-4 leading-relaxed font-medium">Metadata could not be loaded: {scrubAddresses(t.metadataError)}</p>
                  )}

                  <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden px-4 py-2 mb-4">
                    <Field label="Owner">
                      {t.burned ? <span className="text-[#C0504D]">Burned</span> : t.owner ? (
                        <Link href={addressPath(t.owner)} className="text-[#4949DF] hover:text-[#4949DF] hover:underline">{formatAddress(t.owner)}</Link>
                      ) : '-'}
                    </Field>
                    <Field label="Token ID">{t.tokenId}</Field>
                    <Field label="Collection">
                      <Link href={nftPath(t.collection)} className="text-[#4949DF] hover:text-[#4949DF] hover:underline">{formatAddress(t.collection)}</Link>
                    </Field>
                    <Field label="Minted">
                      {mint ? (
                        <>
                          <Link href={`/tx/${mint.txHash}`} className="text-[#4949DF] hover:text-[#4949DF] hover:underline tabular-nums">#{Number(mint.blockNumber).toLocaleString()}</Link>
                          <span className="text-[#6A6A66] ml-3">{absTime(mint.timestamp)} ({relativeTime(mint.timestamp)})</span>
                        </>
                      ) : t.mintedBlock ? `#${Number(t.mintedBlock).toLocaleString()}` : '-'}
                    </Field>
                    <Field label="Token URI"><UriText uri={t.tokenURI} resolved={t.tokenURIResolved} /></Field>
                  </div>

                  {t.attributes?.length > 0 && (
                    <div>
                      <p className="text-[12px] uppercase tracking-[0.06em] text-[#6A6A66] mb-2 font-bold">Attributes</p>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        {t.attributes.map((a, i) => (
                          <div key={i} className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden px-3 py-2 min-w-0">
                            <p className="text-[11px] uppercase tracking-[0.06em] text-[#6A6A66] truncate font-bold">{a.trait_type || 'Trait'}</p>
                            <p className="text-[14px] text-[#323232] break-words leading-relaxed font-medium">{a.value}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden">
                <div className="px-5 py-4 border-b border-[#E8E6E1]">
                  <h2 className="fig font-bold text-[#323232] text-[14px]">
                    Transfer history <span className="text-[#6A6A66] font-normal text-[12px] ml-1">({transfers.length})</span>
                  </h2>
                </div>
                {transfers.length === 0 ? (
                  <p className="text-[14px] text-[#8E8E88] p-4 leading-relaxed font-medium">No transfers indexed.</p>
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

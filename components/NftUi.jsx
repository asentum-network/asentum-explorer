// asentum-explorer · Shared pieces of the NFT pages: the token image, the
// token card, the pager and the NFT transfers table.
//
// Metadata comes from whoever deployed the collection, so it is only ever
// rendered as text (React escapes it) and images only through <img>, never
// inline: an SVG shown by <img> cannot run script. Image URLs must be http(s)
// (ipfs:// goes through the gateway); anything else shows the placeholder.
//
// milkie · 2026

import { useState } from 'react';
import Link from 'next/link';
import { ImageOff, ChevronLeft, ChevronRight, ArrowRight } from 'lucide-react';
import { safeImageUrl } from '@/lib/nft.mjs';
import { shortHash, relativeTime, formatAddress, addressPath, systemName } from '@/lib/format';
import { NameLabel } from '@/components/NameTag';

export function nftPath(collection, tokenId) {
  const c = formatAddress(collection);
  return tokenId == null ? `/nft/${c}` : `/nft/token/${c}/${encodeURIComponent(String(tokenId))}`;
}

// Token name for display: the metadata name, else "SYMBOL #id".
export function tokenTitle(t) {
  if (t?.name) return t.name;
  const sym = t?.collectionSymbol || t?.collectionName;
  return `${sym ? `${sym} ` : ''}#${t?.tokenId ?? '?'}`;
}

export function NftImage({ src, alt = '', className = '', iconSize = 'w-6 h-6' }) {
  const url = safeImageUrl(src || '');
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  return (
    <div className={`relative bg-[#F3F5F9] overflow-hidden ${className}`}>
      {(!url || failed || !loaded) && (
        <div className="absolute inset-0 flex items-center justify-center text-[#DCD9D3]">
          <ImageOff className={iconSize} />
        </div>
      )}
      {url && !failed && (
        <img
          src={url}
          alt={alt}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          draggable={false}
          ref={(el) => { if (el && el.complete && el.naturalWidth > 0 && !loaded) setLoaded(true); }}
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          className={`absolute inset-0 w-full h-full object-contain transition-opacity ${loaded ? 'opacity-100' : 'opacity-0'}`}
        />
      )}
    </div>
  );
}

export function NftCard({ token, showCollection = false }) {
  return (
    <Link
      href={nftPath(token.collection, token.tokenId)}
      className="group block border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden hover:border-[#DCD9D3] transition-colors"
    >
      <NftImage src={token.image} alt={tokenTitle(token)} className="aspect-square border-b border-[#E8E6E1]" />
      <div className="px-3 py-2.5 min-w-0">
        <p className="fig font-bold text-[13px] text-[#323232] truncate group-hover:text-[#4949DF]" title={tokenTitle(token)}>
          {tokenTitle(token)}
        </p>
        <p className="font-dm-mono text-[12px] text-[#6A6A66] truncate">
          {showCollection && (token.collectionName || token.collectionSymbol)
            ? `${token.collectionName || token.collectionSymbol} · #${token.tokenId}`
            : `#${token.tokenId}`}
        </p>
      </div>
    </Link>
  );
}

export function Pager({ page, totalPages, loading, onPage }) {
  if (totalPages <= 1) return null;
  const btn = 'px-2 py-1 border border-[#E8E6E1] hover:border-[#DCD9D3] disabled:opacity-40 disabled:cursor-not-allowed font-dm-mono text-[12px] text-[#55554F] flex items-center gap-1';
  return (
    <div className="flex items-center gap-2">
      <button onClick={() => onPage(Math.max(1, page - 1))} disabled={page <= 1 || loading} className={btn}>
        <ChevronLeft className="w-3 h-3" /> Prev
      </button>
      <span className="font-dm-mono text-[12px] text-[#6A6A66]">Page {page} of {totalPages}</span>
      <button onClick={() => onPage(Math.min(totalPages, page + 1))} disabled={page >= totalPages || loading} className={btn}>
        Next <ChevronRight className="w-3 h-3" />
      </button>
    </div>
  );
}

const ZERO_ASE1 = 'ase1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq5eqqfx';

function AddrCell({ addr }) {
  if (!addr || addr === ZERO_ASE1) return <span className="text-[#8E8E88]">-</span>;
  const name = systemName(addr);
  return (
    <Link href={addressPath(addr)} title={formatAddress(addr)} className="font-dm-mono text-[#4949DF] hover:text-[#4949DF]">
      {name || <NameLabel addr={addr}>{shortHash(formatAddress(addr), 10, 6)}</NameLabel>}
    </Link>
  );
}

const KIND_STYLE = {
  mint: { color: 'var(--x-29995C)', backgroundColor: 'var(--x-EEF8F1)', border: '1px solid #CDEBD6' },
  burn: { color: 'var(--x-C0504D)', backgroundColor: 'var(--x-FBE9E8)', border: '1px solid #F0C6C4' },
  transfer: { color: 'var(--x-4949DF)', backgroundColor: 'var(--x-F1F0FF)', border: '1px solid #DCD9F7' },
};

export function KindBadge({ kind }) {
  return (
    <span className="inline-block text-[12px] px-2.5 py-1 font-bold rounded-full" style={KIND_STYLE[kind] || KIND_STYLE.transfer}>
      {kind === 'mint' ? 'Mint' : kind === 'burn' ? 'Burn' : 'Transfer'}
    </span>
  );
}

const th = 'text-left px-4 py-3 text-[12px] uppercase tracking-[0.06em] text-[#6A6A66] font-bold';

// NFT transfers as a table. showToken adds the token column (collection and
// address views); the token page leaves it out.
export function NftTransfersTable({ rows, showToken = true, self = null }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[14px]">
        <thead className="bg-[#F3F5F9]/70">
          <tr>
            <th className={th}>Tx</th>
            <th className={th}>Block</th>
            <th className={th}>Age</th>
            <th className={th}>Event</th>
            {showToken && <th className={th}>Token</th>}
            <th className={th}>From</th>
            <th className={th}>To</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => (
            <tr key={`${t.txHash}:${t.logIndex}`} className="border-b border-[#EFEDE8] hover:bg-[#FAFAF8] last:border-b-0">
              <td className="px-4 py-2">
                <Link href={`/tx/${t.txHash}`} className="font-dm-mono text-[#4949DF] hover:text-[#4949DF]">{shortHash(t.txHash, 8, 6)}</Link>
              </td>
              <td className="px-4 py-2">
                <Link href={`/block/${t.blockNumber}`} className="font-dm-mono text-[#4949DF] hover:text-[#4949DF] tabular-nums">
                  #{Number(t.blockNumber).toLocaleString()}
                </Link>
              </td>
              <td className="px-4 py-2 font-dm-mono text-[#55554F] whitespace-nowrap">{relativeTime(t.timestamp)}</td>
              <td className="px-4 py-2">
                <KindBadge kind={t.kind} />
                {self && t.kind === 'transfer' && (
                  <span className="font-dm-mono text-[11px] text-[#8E8E88] ml-1.5">{t.from === self ? 'out' : t.to === self ? 'in' : ''}</span>
                )}
              </td>
              {showToken && (
                <td className="px-4 py-2">
                  <Link href={nftPath(t.collection, t.tokenId)} className="font-dm-mono text-[#4949DF] hover:text-[#4949DF] inline-flex items-center gap-2 max-w-[220px]">
                    <NftImage src={t.image} className="w-6 h-6 flex-shrink-0 border border-[#E8E6E1]" iconSize="w-3 h-3" />
                    <span className="truncate">{t.tokenName || `${t.collectionSymbol || 'NFT'} #${t.tokenId}`}</span>
                  </Link>
                </td>
              )}
              <td className="px-4 py-2"><AddrCell addr={t.from} /></td>
              <td className="px-4 py-2"><AddrCell addr={t.to} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// One-line NFT transfer for the tx page, in the style of its Transfers panel.
export function NftTransferLine({ t }) {
  return (
    <div className="px-5 py-4 flex flex-col md:flex-row md:items-center gap-2 md:gap-3 text-[13px] leading-relaxed font-medium">
      <KindBadge kind={t.kind} />
      <Link href={nftPath(t.collection, t.tokenId)} className="flex items-center gap-2 min-w-0 text-[#4949DF] hover:text-[#4949DF]">
        <NftImage src={t.image} className="w-8 h-8 flex-shrink-0 border border-[#E8E6E1]" iconSize="w-3.5 h-3.5" />
        <span className="truncate">{t.tokenName || `${t.collectionSymbol || 'NFT'} #${t.tokenId}`}</span>
        <span className="text-[#8E8E88] whitespace-nowrap">#{t.tokenId}</span>
      </Link>
      <span className="flex items-center gap-2 min-w-0 flex-wrap md:ml-auto">
        {t.kind === 'mint' ? <span className="text-[#8E8E88]">minted</span> : <AddrCell addr={t.from} />}
        <ArrowRight className="w-3 h-3 text-[#8E8E88] shrink-0" />
        {t.kind === 'burn' ? <span className="text-[#8E8E88]">burned</span> : <AddrCell addr={t.to} />}
      </span>
    </div>
  );
}

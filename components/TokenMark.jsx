// asentum-explorer · Verified token marks, wherever a token symbol shows.
//
//   <VerifiedCheck />         the blue check (the same one as the Social
//                             site's premium badge)
//   <TokenLogo addr={a} />    the token's logo, a small round image, or nothing
//   <TokenCheck addr={a} />   the blue check when the token has a verified
//                             Console profile, or nothing
//
// Without a profile they render nothing, so the page looks as it did. Logos
// load only from the Console media store (lib/token-profiles.mjs).
//
// milkie · 2026

import { useState } from 'react';
import { useTokenProfile } from '@/lib/token-profiles-client';
import { safeMediaUrl } from '@/lib/token-profiles.mjs';

export function VerifiedCheck({ size = 13, className = '', title = 'Verified token profile' }) {
  return (
    <span
      className={`inline-flex items-center justify-center align-middle shrink-0 ${className}`}
      style={{ lineHeight: 0 }}
      title={title}
      aria-label={title}
    >
      <svg width={size} height={size} viewBox="0 0 22 22" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path
          d="M11 1.5l2.6 1.4 2.94-.5.5 2.94L19.44 8 18 10.5l1.44 2.5-2.4 1.66-.5 2.94-2.94-.5L11 18.5l-2.6-1.4-2.94.5-.5-2.94L2.56 13 4 10.5 2.56 8 4.96 6.34l.5-2.94 2.94.5L11 1.5z"
          fill="#3da9fc"
          stroke="#3da9fc"
        />
        <path d="M7.4 11.4l2.5 2.5 5-5.4" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      </svg>
    </span>
  );
}

export function TokenLogoImage({ src, size = 16, className = '' }) {
  const [failed, setFailed] = useState(false);
  const url = safeMediaUrl(src);
  if (!url || failed) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={url}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`inline-block rounded-full object-cover shrink-0 bg-[#141414] align-middle ${className}`}
      style={{ width: size, height: size }}
    />
  );
}

export function TokenLogo({ addr, size = 16, className = '' }) {
  const p = useTokenProfile(addr);
  if (!p?.logoUrl) return null;
  return <TokenLogoImage src={p.logoUrl} size={size} className={className} />;
}

export function TokenCheck({ addr, size = 13, className = '' }) {
  const p = useTokenProfile(addr);
  if (!p) return null;
  return <VerifiedCheck size={size} className={className} />;
}

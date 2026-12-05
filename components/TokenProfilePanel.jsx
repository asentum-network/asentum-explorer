// asentum-explorer · A token's verified Console profile on its address page:
// logo, name, the blue check, the description and links, and a subtle
// "Update token info" link to the Console editor (like Etherscan's).
//
// Without a profile only the "Update token info" link can show, and only for
// a known token while the Console's token API answers. Without the Console
// nothing renders. Text is plain text; links are https only.
//
// milkie · 2026

import { Globe, Pencil } from 'lucide-react';
import { toAse1 } from '@/lib/format';
import { useTokenProfile, useTokenProfilesAvailable } from '@/lib/token-profiles-client';
import { TOKEN_EDITOR_URL } from '@/lib/token-profiles.mjs';
import { TokenLogoImage, VerifiedCheck } from '@/components/TokenMark';

export function UpdateTokenInfoLink({ addr, className = '' }) {
  const ase1 = toAse1(addr);
  if (!ase1) return null;
  return (
    <a
      href={`${TOKEN_EDITOR_URL}${ase1}`}
      target="_blank"
      rel="noopener noreferrer"
      title="Token teams can add a logo, description and links in the Asentum Console"
      className={`inline-flex items-center gap-1 text-[12px] tracking-[0.06em] uppercase px-2 py-1 text-[#6A6A66] border border-[#E8E6E1] hover:text-[#4949DF] hover:border-[#DCD9D3] transition-colors ${className} font-bold`}
    >
      <Pencil className="w-3 h-3" /> Update token info
    </a>
  );
}

export default function TokenProfilePanel({ addr, isToken }) {
  const p = useTokenProfile(addr);
  const available = useTokenProfilesAvailable();
  if (!p) {
    if (!isToken || !available) return null;
    return (
      <div className="flex justify-end mb-4">
        <UpdateTokenInfoLink addr={addr} />
      </div>
    );
  }
  const title = p.name || p.symbol;
  return (
    <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden px-4 py-3 mb-6 flex items-start gap-3">
      <TokenLogoImage src={p.logoUrl} size={40} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 flex-wrap">
          {title && <span className="fig font-bold text-[#323232] text-[15px]">{title}</span>}
          {p.symbol && p.name && <span className="font-dm-mono text-[12px] text-[#6A6A66]">({p.symbol})</span>}
          <VerifiedCheck size={15} />
          <span className="font-dm-mono text-[12px] text-[#8E8E88] ml-1">Verified profile</span>
        </div>
        {p.description && (
          <p className="text-[13px] leading-[1.6] text-[#55554F] mt-1 whitespace-pre-line break-words font-medium">{p.description}</p>
        )}
        {(p.website || p.x) && (
          <div className="flex items-center gap-3 mt-2 flex-wrap">
            {p.website && (
              <a href={p.website} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 font-dm-mono text-[11px] text-[#4949DF] hover:text-[#4949DF]">
                <Globe className="w-3 h-3" /> {p.website.replace(/^https:\/\//, '').replace(/\/$/, '')}
              </a>
            )}
            {p.x && (
              <a href={p.x} target="_blank" rel="noopener noreferrer nofollow" className="font-dm-mono text-[11px] text-[#4949DF] hover:text-[#4949DF]">
                X @{p.x.replace('https://x.com/', '')}
              </a>
            )}
          </div>
        )}
      </div>
      <UpdateTokenInfoLink addr={addr} className="shrink-0" />
    </div>
  );
}

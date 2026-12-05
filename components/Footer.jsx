// asentum-explorer · Page footer, matching the asentum.com redesign.
//
// milkie · 2026

import Link from 'next/link';
import { RPC_URL, CHAIN_NAME, CHAIN_ID } from '@/lib/rpc';

const COLS = {
  Explorer: [
    ['Blocks', '/blocks'],
    ['Validators', '/validators'],
    ['Governance', '/governance'],
    ['Names', '/names'],
    ['NFTs', '/nfts'],
    ['Contracts', '/contracts'],
  ],
  Network: [
    ['Network status', '/status'],
    ['Build with AI', '/ask'],
    ['Run a node', 'https://asentum.com/nodes'],
  ],
  Asentum: [
    ['asentum.com', 'https://asentum.com'],
    ['Docs', 'https://asentum.com/docs'],
    ['X', 'https://x.com/asentum'],
    ['Telegram', 'https://t.me/asentum'],
  ],
};

export default function Footer() {
  return (
    <footer className="px-[6%] pb-14 pt-24">
      <div className="flex flex-col justify-between gap-12 md:flex-row">
        <div className="space-y-4 max-w-[340px]">
          <Link href="/" className="flex items-center gap-2.5">
            <img src="/images/asentum-icon.svg" alt="" className="h-7 w-7" />
            <span className="fig text-[18px] font-semibold text-[#6A6A6A]">Asentum</span>
          </Link>
          <p className="text-[16px] text-[#6A6A66]">Every block, vote and transaction on Asentum, signed with Dilithium3.</p>
          <div className="rounded-[20px] bg-[#F3F5F9] px-5 py-4 text-[14px] text-[#6A6A66] space-y-1">
            <div><span className="font-bold text-[#323232]">{CHAIN_NAME}</span> · Chain ID <span className="font-dm-mono text-[#323232]">{CHAIN_ID}</span></div>
            <a href={RPC_URL} className="block font-dm-mono text-[12px] text-[#4949DF] break-all hover:underline">{RPC_URL}</a>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-10 sm:grid-cols-3 md:gap-16">
          {Object.entries(COLS).map(([h, items]) => (
            <div key={h} className="space-y-3.5">
              <div className="fig text-[16px] font-semibold text-[#323232]">{h}</div>
              {items.map(([l, href]) =>
                href.startsWith('/') ? (
                  <Link key={l} href={href} className="block text-[16px] text-[#6A6A66] hover:text-[#323232]">{l}</Link>
                ) : (
                  <a key={l} href={href} className="block text-[16px] text-[#6A6A66] hover:text-[#323232]">{l}</a>
                )
              )}
            </div>
          ))}
        </div>
      </div>
      <div className="mt-14 flex flex-col justify-between gap-3 border-t border-[#EFEDE8] pt-6 text-[14px] text-[#6A6A66] sm:flex-row">
        <span>© {new Date().getUTCFullYear()} Asentum</span>
        <span>Secured by Dilithium3 (NIST ML-DSA-65)</span>
      </div>
    </footer>
  );
}

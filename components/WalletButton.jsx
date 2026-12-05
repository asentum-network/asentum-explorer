// asentum-explorer · Header wallet control built on @asentum/connect.
//
// This is a custom trigger rather than the kit's <ConnectButton />: the
// header renders one control for desktop and one inside the mobile menu,
// and each <ConnectButton /> mounts its own <ConnectModal />, so two of them
// would open two stacked modals. A single <ConnectModal /> is mounted once in
// pages/_app.js instead, which also keeps the session-expired reconnect
// prompt working while a wallet is connected.
//
// SSR-safe: the kit restores a remembered address in an effect, so the
// server render and the first client render both show "Connect Wallet".

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useWallet } from '@asentum/connect';
import { formatAddress, addressPath } from '@/lib/format';

function shortAse1(addr) {
  const d = formatAddress(addr);
  if (typeof d === 'string' && d.startsWith('ase1') && d.length > 16) return `${d.slice(0, 8)}...${d.slice(-4)}`;
  return d || '';
}

export default function WalletButton({ variant = 'desktop', onNavigate }) {
  const { address, connected, connecting, openConnect, disconnect } = useWallet();
  const [menuOpen, setMenuOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const wrapRef = useRef(null);

  // Close the menu on an outside click.
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [menuOpen]);

  const mobile = variant === 'mobile';
  const base = mobile
    ? 'w-full justify-center fig text-[15px] font-bold rounded-full px-4 py-3'
    : 'fig text-[14px] font-bold rounded-full px-4 py-2.5';

  if (!connected) {
    return (
      <button
        type="button"
        onClick={() => { openConnect(); if (onNavigate) onNavigate(); }}
        disabled={connecting}
        className={`${base} inline-flex items-center gap-2 flex-shrink-0 bg-[#4949DF] text-white hover:bg-[#3B3BC4] transition-colors disabled:opacity-50 cursor-pointer`}
      >
        {connecting ? 'Connecting...' : 'Connect Wallet'}
      </button>
    );
  }

  const full = formatAddress(address);

  const copy = () => {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return;
    navigator.clipboard.writeText(full || '').then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }).catch(() => {});
  };

  if (mobile) {
    return (
      <div className="flex flex-col gap-1">
        <Link
          href={addressPath(address)}
          onClick={onNavigate}
          className="flex items-center gap-2 rounded-full px-4 py-3 bg-[#F3F5F9] mono text-[13px] text-[#323232]"
        >
          <span className="w-1.5 h-1.5 rounded-full bg-[#29995C] flex-shrink-0" />
          <span className="truncate">{shortAse1(address)}</span>
        </Link>
        <div className="flex gap-1">
          <button type="button" onClick={copy} className="flex-1 rounded-full text-[14px] font-bold px-3 py-2.5 text-[#323232] border border-[#E8E6E1] cursor-pointer">
            {copied ? 'Copied' : 'Copy address'}
          </button>
          <button type="button" onClick={() => { disconnect(); if (onNavigate) onNavigate(); }} className="flex-1 rounded-full text-[14px] font-bold px-3 py-2.5 text-[#C0504D] border border-[#E8E6E1] cursor-pointer">
            Disconnect
          </button>
        </div>
      </div>
    );
  }

  return (
    <div ref={wrapRef} className="relative flex-shrink-0">
      <button
        type="button"
        onClick={() => setMenuOpen((o) => !o)}
        aria-expanded={menuOpen}
        className={`${base} inline-flex items-center gap-2 bg-[#F3F5F9] hover:bg-[#E9ECF4] text-[#323232] transition-colors cursor-pointer`}
      >
        <span className="w-1.5 h-1.5 rounded-full bg-[#29995C] flex-shrink-0" />
        <span className="tabular-nums">{shortAse1(address)}</span>
      </button>
      {menuOpen && (
        <div className="absolute right-0 top-[calc(100%+6px)] z-[60] min-w-[200px] border border-[#E8E6E1] bg-white rounded-[18px] overflow-hidden shadow-[0_18px_40px_-16px_rgba(10,10,10,0.25)]">
          <Link
            href={addressPath(address)}
            onClick={() => setMenuOpen(false)}
            className="block px-4 py-2.5 text-[14px] font-bold text-[#323232] hover:text-[#4949DF] hover:bg-[#FAFAF8]"
          >
            View address
          </Link>
          <button
            type="button"
            onClick={copy}
            className="block w-full text-left px-4 py-2.5 text-[14px] font-bold text-[#323232] hover:text-[#4949DF] hover:bg-[#F3F5F9] cursor-pointer"
          >
            {copied ? 'Copied' : 'Copy address'}
          </button>
          <button
            type="button"
            onClick={() => { setMenuOpen(false); disconnect(); }}
            className="block w-full text-left px-4 py-2.5 text-[14px] font-bold text-[#C0504D] hover:bg-[#FBE9E8] border-t border-[#EFEDE8] cursor-pointer"
          >
            Disconnect
          </button>
        </div>
      )}
    </div>
  );
}

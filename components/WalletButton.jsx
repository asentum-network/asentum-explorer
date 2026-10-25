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
    ? 'w-full justify-center font-dm-mono text-[12px] tracking-[0.1em] uppercase px-3 py-2.5'
    : 'font-dm-mono text-[11px] tracking-[0.1em] uppercase px-3 py-1.5';

  if (!connected) {
    return (
      <button
        type="button"
        onClick={() => { openConnect(); if (onNavigate) onNavigate(); }}
        disabled={connecting}
        className={`${base} inline-flex items-center gap-2 flex-shrink-0 border border-[#1A3A1A] bg-[#0A1408] text-[#4ADE80] hover:border-[#2A5A2A] transition-colors disabled:opacity-50 cursor-pointer`}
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
          className="flex items-center gap-2 px-3 py-2.5 border border-[#1F1F1F] font-dm-mono text-[12px] text-white hover:bg-[#0F0F0F]"
        >
          <span className="w-1.5 h-1.5 rounded-full bg-[#26CC6B] flex-shrink-0" />
          <span className="truncate">{shortAse1(address)}</span>
        </Link>
        <div className="flex gap-1">
          <button type="button" onClick={copy} className="flex-1 font-dm-mono text-[11px] uppercase tracking-[0.1em] px-3 py-2 text-[#A1A1A6] hover:text-white border border-[#1F1F1F] cursor-pointer">
            {copied ? 'Copied' : 'Copy address'}
          </button>
          <button type="button" onClick={() => { disconnect(); if (onNavigate) onNavigate(); }} className="flex-1 font-dm-mono text-[11px] uppercase tracking-[0.1em] px-3 py-2 text-[#F87171] hover:text-white border border-[#1F1F1F] cursor-pointer">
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
        className={`${base} inline-flex items-center gap-2 border border-[#1F1F1F] hover:border-[#2A2A2A] text-white normal-case tracking-normal transition-colors cursor-pointer`}
      >
        <span className="w-1.5 h-1.5 rounded-full bg-[#26CC6B] flex-shrink-0" />
        <span className="tabular-nums">{shortAse1(address)}</span>
      </button>
      {menuOpen && (
        <div className="absolute right-0 top-[calc(100%+6px)] z-[60] min-w-[180px] border border-[#1F1F1F] bg-[#0A0A0A] shadow-lg">
          <Link
            href={addressPath(address)}
            onClick={() => setMenuOpen(false)}
            className="block px-4 py-2.5 font-dm-mono text-[12px] text-[#A1A1A6] hover:text-white hover:bg-[#0F0F0F]"
          >
            View address
          </Link>
          <button
            type="button"
            onClick={copy}
            className="block w-full text-left px-4 py-2.5 font-dm-mono text-[12px] text-[#A1A1A6] hover:text-white hover:bg-[#0F0F0F] cursor-pointer"
          >
            {copied ? 'Copied' : 'Copy address'}
          </button>
          <button
            type="button"
            onClick={() => { setMenuOpen(false); disconnect(); }}
            className="block w-full text-left px-4 py-2.5 font-dm-mono text-[12px] text-[#F87171] hover:text-white hover:bg-[#0F0F0F] border-t border-[#1A1A1A] cursor-pointer"
          >
            Disconnect
          </button>
        </div>
      )}
    </div>
  );
}

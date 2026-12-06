// asentum-explorer · Sticky page header. Logo, primary nav, universal
// search, and a live block badge that polls the RPC every 6 seconds.
//
// On screens below `lg`, the nav collapses into a hamburger dropdown
// so the row only carries the logo, search, and toggle. The block
// badge and the wallet control move inside the dropdown.
//
// milkie · 2026

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { Menu, X } from 'lucide-react';
import SearchBar from './SearchBar';
import WalletButton from './WalletButton';
import { getBlockNumber, CHAIN_NAME } from '@/lib/rpc';

function BlockBadge({ className = 'hidden sm:flex' }) {
  const [block, setBlock] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let timer;
    const fetchBlock = async () => {
      try {
        const n = await getBlockNumber();
        if (cancelled) return;
        setBlock(n);
        setFailed(false);
      } catch {
        if (!cancelled) setFailed(true);
      }
    };
    fetchBlock();
    timer = setInterval(fetchBlock, 6000);
    return () => { cancelled = true; clearInterval(timer); };
  }, []);

  return (
    <Link
      href="/status"
      className={`${className} items-center gap-2 rounded-full bg-[#E6F7EB] px-3.5 py-2 transition-opacity hover:opacity-80`}
      title="Network status"
    >
      <span className="relative flex h-2 w-2 flex-shrink-0">
        {!failed && <span className="absolute inset-0 rounded-full bg-[#29995C]" style={{ animation: 'ex-ping 1.6s ease-out infinite' }} />}
        <span className="relative h-2 w-2 rounded-full" style={{ backgroundColor: failed ? 'var(--x-C0504D)' : 'var(--x-29995C)' }} />
      </span>
      <span className="text-[13px] font-bold text-[#29995C]">{CHAIN_NAME}</span>
      <span className="font-dm-mono text-[12px] tabular-nums text-[#323232]">
        {block !== null ? `#${block.toLocaleString()}` : '…'}
      </span>
    </Link>
  );
}

const NAV_ITEMS = [
  { label: 'Blocks', href: '/blocks' },
  { label: 'Validators', href: '/validators' },
  { label: 'Governance', href: '/governance' },
  { label: 'Names', href: '/names' },
  { label: 'Status', href: '/status' },
];

export default function Header() {
  const router = useRouter();
  const [mobileOpen, setMobileOpen] = useState(false);
  const closeMobile = () => setMobileOpen(false);
  const isActive = (href) => router.pathname === href || router.pathname.startsWith(`${href}/`)
    || (href === '/blocks' && router.pathname.startsWith('/block/'))
    || (href === '/names' && router.pathname.startsWith('/name/'));
  // The home page has its own big search, so the header search hides there.
  const showSearch = router.pathname !== '/';

  return (
    <header className="sticky top-0 z-50 bg-white/85 backdrop-blur-md">
      <div className="px-[6%] h-[72px] flex items-center gap-3 md:gap-5">
        <Link href="/" className="flex items-center gap-2.5 flex-shrink-0" onClick={closeMobile}>
          <img src="/images/asentum-icon.svg" alt="" className="h-7 w-7" />
          <span className="fig text-[18px] font-semibold text-[#6A6A6A]">Asentum</span>
          <span className="hidden sm:inline-flex rounded-full bg-[#F3F5F9] px-2.5 py-1 text-[12px] font-bold text-[#4949DF]">Explorer</span>
        </Link>

        <nav className="hidden xl:flex items-center gap-1 ml-2">
          {NAV_ITEMS.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={`whitespace-nowrap rounded-full px-3.5 py-2 text-[15px] font-bold transition-colors ${
                isActive(item.href) ? 'bg-[#F3F5F9] text-[#4949DF]' : 'text-[#323232] hover:text-[#4949DF]'
              }`}
            >
              {item.label}
            </Link>
          ))}
        </nav>

        <div className="flex-1 min-w-0 flex justify-end">
          {showSearch && <div className="w-full max-w-[420px] hidden sm:block"><SearchBar /></div>}
        </div>

        <BlockBadge className="hidden md:flex flex-shrink-0" />

        <div className="hidden xl:block flex-shrink-0">
          <WalletButton variant="desktop" />
        </div>

        <button
          type="button"
          onClick={() => setMobileOpen((v) => !v)}
          className="xl:hidden flex h-10 w-10 items-center justify-center rounded-full bg-[#F3F5F9] text-[#323232] flex-shrink-0"
          aria-label="Toggle menu"
          aria-expanded={mobileOpen}
        >
          {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
        </button>
      </div>

      {showSearch && (
        <div className="sm:hidden px-[6%] pb-3"><SearchBar /></div>
      )}

      <div
        className={`xl:hidden overflow-hidden transition-all duration-200 ${
          mobileOpen ? 'max-h-[640px] opacity-100' : 'max-h-0 opacity-0'
        }`}
      >
        <div className="px-[6%] pb-5 pt-1">
          <div className="rounded-[24px] bg-[#F3F5F9] p-3 flex flex-col gap-1">
            <div className="md:hidden px-1 pb-2">
              <BlockBadge className="inline-flex" />
            </div>
            {NAV_ITEMS.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                onClick={closeMobile}
                className={`rounded-full px-4 py-3 text-[16px] font-bold transition-colors ${
                  isActive(item.href) ? 'bg-white text-[#4949DF]' : 'text-[#323232] hover:bg-white'
                }`}
              >
                {item.label}
              </Link>
            ))}
            <div className="mt-2 pt-3 border-t border-[#E3E6EE] px-1">
              <WalletButton variant="mobile" onNavigate={closeMobile} />
            </div>
          </div>
        </div>
      </div>
    </header>
  );
}

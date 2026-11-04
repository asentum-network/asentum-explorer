// asentum-explorer · Primary @name of an address, wherever an address shows.
//
//   <NameLabel addr={a}>{fallback}</NameLabel>
//       "@name" when the address has a primary name, else the fallback. Plain
//       text, so it can sit inside an existing address <Link> (the link and
//       its title keep the ase1 address).
//   <NameBadge addr={a} />
//       a small "@name" pill linking to /name/<name>, for next to a full
//       address. Renders nothing without a name. Never put it inside a <Link>.
//
// Nothing renders before names are live (lib/names-client.js). Names come
// from the chain and are shown as text only.
//
// milkie · 2026

import Link from 'next/link';
import { usePrimaryName } from '@/lib/names-client';

export function NameLabel({ addr, children }) {
  const name = usePrimaryName(addr);
  if (!name) return <>{children}</>;
  return <span className="text-[#C4B5FD]">@{name}</span>;
}

export function NameBadge({ addr, className = '' }) {
  const name = usePrimaryName(addr);
  if (!name) return null;
  return (
    <Link
      href={`/name/${encodeURIComponent(name)}`}
      title={`@${name} is this address's primary name`}
      className={`inline-flex items-center font-dm-mono text-[11px] px-1.5 py-0.5 text-[#C4B5FD] bg-[#150D20] border border-[#2A1845] hover:border-[#A6A6FF] transition-colors no-underline ${className}`}
    >
      @{name}
    </Link>
  );
}

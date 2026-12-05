// asentum-explorer · Contracts page. Lists every deployed contract on the
// chain, detected dynamically from tx receipts (any tx that created a
// contract), so community contracts deployed via the IDE appear alongside
// the core ecosystem ones. Sourced from the local indexer (/contracts).
//
// milkie · 2026

import { useEffect, useState } from 'react';
import Link from 'next/link';
import Layout from '@/components/Layout';
import { formatAddress, shortHash, relativeTime, addressPath, systemName, scrubAddresses } from '@/lib/format';

// Friendly labels for the known ecosystem contracts. Anything not listed
// still shows up (detection is dynamic); it just renders without a label.
// AuraSwap v2 and its DCA contract come from the build env (empty = no label):
// NEXT_PUBLIC_AURAS_V2_ADDR, NEXT_PUBLIC_AURAS_DCA_V3_ADDR (0x hex).
const envAddr = (v) => {
  const a = String(v || '').trim().toLowerCase();
  return /^0x[0-9a-f]{40}$/.test(a) ? a : null;
};
const AURAS_V2 = envAddr(process.env.NEXT_PUBLIC_AURAS_V2_ADDR);
const AURAS_DCA_V3 = envAddr(process.env.NEXT_PUBLIC_AURAS_DCA_V3_ADDR);

const KNOWN_LABELS = {
  '0x0000000000000000000000000000000000000001': 'Staking',
  '0x63f640a9b98b6f28e06cb5cc0fce5d72b6c0eabd': 'AuraSwap v1',
  '0xa0081bced0018bbe4d08957417cb303737c54bc2': 'AurasDCA v1',
  '0x8afe866989eadca8a0bf743277455e82b12eacc1': 'AurasDCA v2',
  ...(AURAS_V2 ? { [AURAS_V2]: 'AuraSwap v2' } : {}),
  ...(AURAS_DCA_V3 ? { [AURAS_DCA_V3]: 'AurasDCA v3' } : {}),
  '0xc24044dccea3ba8b362e1c85fa16ddc658022269': 'AURA token',
  '0x7083f7ea9f27dbab9ecbbe5de9623be351ca3968': 'Social · Profile',
  '0xd3c0957099ebab9337e5b0cd9a703dbd234d9ad0': 'Social · Posts',
  '0xd8b04b8f1669a2611f2dcfa24b7ec652cd5fd3bf': 'Social · Follow',
  '0x386e07e44ad5405f174201fc2b0f25ffb4ea2fe5': 'Social · Gallery',
  '0xbac90895179d3f0403309e95e939e5668e236a69': 'Social · Votes',
  '0x18e0af7c834387228c6d4d98e1c1613117a688e9': 'Social · Comments',
};

// Shorten an address for table display, always in ase1 form.
function shortAddr(addr) {
  const display = formatAddress(addr);
  if (typeof display === 'string' && display.startsWith('ase1') && display.length > 20) {
    return `${display.slice(0, 12)}…${display.slice(-6)}`;
  }
  return display;
}

export default function ContractsPage() {
  const [contracts, setContracts] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch('/api/indexer/contracts');
        if (!r.ok) throw new Error(`indexer HTTP ${r.status}`);
        const data = await r.json();
        if (!cancelled) setContracts(Array.isArray(data?.contracts) ? data.contracts : []);
      } catch (err) {
        if (!cancelled) setError(err.message);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const list = contracts || [];
  const labelled = list.filter((c) => KNOWN_LABELS[(c.address || '').toLowerCase()]).length;

  return (
    <Layout title="Contracts">
      <section className="dash-border-t px-[4%] py-10">
        <div className="max-w-6xl mx-auto">
          <h1 className="font-plus text-[28px] md:text-[36px] font-bold text-white mb-2">Contracts</h1>
          <p className="font-dm-mono text-[12px] text-[#7D7D7D]">
            Every contract deployed on the chain, detected from deploy receipts. Community contracts
            deployed through the IDE appear here automatically.
          </p>
        </div>
      </section>

      {/* Stats band */}
      <section className="dash-border-t">
        <div className="grid grid-cols-1 md:grid-cols-2">
          <div className="flex flex-col items-center justify-center text-center px-6 py-8 min-h-[120px] dash-sep-r-desktop">
            <p className="font-dm-mono text-[10px] uppercase tracking-[0.15em] text-[#5A5A5A] mb-3">Total deployed</p>
            <p className="font-plus text-[26px] md:text-[32px] font-bold tabular-nums leading-none text-white">
              {contracts == null ? '-' : list.length}
            </p>
          </div>
          <div className="flex flex-col items-center justify-center text-center px-6 py-8 min-h-[120px]">
            <p className="font-dm-mono text-[10px] uppercase tracking-[0.15em] text-[#5A5A5A] mb-3">Ecosystem</p>
            <p className="font-plus text-[26px] md:text-[32px] font-bold tabular-nums leading-none" style={{ color: '#A6A6FF' }}>
              {contracts == null ? '-' : labelled}
            </p>
          </div>
        </div>
      </section>

      {error && (
        <section className="dash-border-t px-[4%] py-4">
          <p className="font-dm-mono text-[12px] text-[#F87171]">{scrubAddresses(error)}</p>
        </section>
      )}

      {/* Contracts table */}
      <section className="dash-border-t px-[4%] py-10">
        <div className="max-w-6xl mx-auto">
          <div className="border border-[#1F1F1F] bg-[#0A0A0A] overflow-x-auto">
            <table className="w-full text-[12px]">
              <thead className="bg-[#0F0F0F] border-b border-[#1F1F1F]">
                <tr>
                  <th className="text-left px-4 py-3 font-dm-mono text-[10px] uppercase tracking-[0.1em] text-[#7D7D7D]">Contract</th>
                  <th className="text-left px-4 py-3 font-dm-mono text-[10px] uppercase tracking-[0.1em] text-[#7D7D7D]">Label</th>
                  <th className="text-left px-4 py-3 font-dm-mono text-[10px] uppercase tracking-[0.1em] text-[#7D7D7D]">Deployer</th>
                  <th className="text-right px-4 py-3 font-dm-mono text-[10px] uppercase tracking-[0.1em] text-[#7D7D7D]">Calls</th>
                  <th className="text-right px-4 py-3 font-dm-mono text-[10px] uppercase tracking-[0.1em] text-[#7D7D7D]">Deployed</th>
                </tr>
              </thead>
              <tbody>
                {contracts == null && (
                  <tr><td colSpan={5} className="px-4 py-6 font-dm-mono text-[12px] text-[#5A5A5A] text-center">Loading…</td></tr>
                )}
                {contracts != null && list.length === 0 && (
                  <tr><td colSpan={5} className="px-4 py-6 font-dm-mono text-[12px] text-[#5A5A5A] text-center">No contracts indexed yet.</td></tr>
                )}
                {list.map((c) => {
                  const addr = (c.address || '');
                  const label = KNOWN_LABELS[addr.toLowerCase()] || systemName(addr) || null;
                  return (
                    <tr key={addr} className="border-b border-[#1A1A1A] hover:bg-[#0F0F0F]">
                      <td className="px-4 py-3">
                        <Link href={addressPath(addr)} className="font-dm-mono text-[#A6A6FF] hover:text-white">
                          {shortAddr(addr)}
                        </Link>
                      </td>
                      <td className="px-4 py-3 font-dm-mono text-[12px]" style={{ color: label ? '#CACACA' : '#5A5A5A' }}>
                        {label || '-'}
                      </td>
                      <td className="px-4 py-3">
                        {c.deployer ? (
                          <Link href={addressPath(c.deployer)} className="font-dm-mono text-[11px] text-[#7D7D7D] hover:text-white">
                            {shortAddr(c.deployer)}
                          </Link>
                        ) : <span className="text-[#5A5A5A]">-</span>}
                      </td>
                      <td className="px-4 py-3 text-right font-dm-mono text-[#CACACA] tabular-nums">
                        {typeof c.txCount === 'number' ? c.txCount.toLocaleString() : '-'}
                      </td>
                      <td className="px-4 py-3 text-right font-dm-mono text-[#7D7D7D] tabular-nums">
                        {c.deployTx ? (
                          <Link href={`/tx/${c.deployTx}`} className="text-[#7D7D7D] hover:text-white" title={c.timestamp ? relativeTime(c.timestamp) : ''}>
                            #{Number(c.deployBlock).toLocaleString()}
                          </Link>
                        ) : `#${Number(c.deployBlock).toLocaleString()}`}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </Layout>
  );
}

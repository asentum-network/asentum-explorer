// asentum-explorer · Contracts page. Lists every deployed contract on the
// chain, detected dynamically from tx receipts (any tx that created a
// contract), so community contracts deployed via the IDE appear alongside
// the core ecosystem ones. Sourced from the local indexer (/contracts), a
// page at a time, newest first (there are 240k+ of them).
//
// milkie · 2026

import { useEffect, useState } from 'react';
import Link from 'next/link';
import Layout from '@/components/Layout';
import { Pager } from '@/components/NftUi';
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

const PAGE_SIZE = 25;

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
  const [meta, setMeta] = useState(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        const r = await fetch(`/api/indexer/contracts?page=${page}&size=${PAGE_SIZE}`);
        if (!r.ok) throw new Error(`indexer HTTP ${r.status}`);
        const data = await r.json();
        if (cancelled) return;
        setContracts(Array.isArray(data?.contracts) ? data.contracts : []);
        setMeta({ total: data?.total ?? null, complete: data?.complete !== false });
        setError(null);
      } catch (err) {
        if (!cancelled) setError(err.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [page]);

  const list = contracts || [];
  const total = meta?.total;
  // The API serves the newest 10,000 (400 pages of 25).
  const totalPages = total ? Math.min(Math.ceil(total / PAGE_SIZE), 400) : 1;
  const labelled = Object.keys(KNOWN_LABELS).length;

  return (
    <Layout title="Contracts">
      <section className="px-[6%] py-8 md:py-10">
        <div className="w-full">
          <h1 className="fig text-[38px] md:text-[56px] font-semibold leading-[1.05] tracking-[-0.02em] text-[#323232] mb-2">Contracts</h1>
          <p className="text-[14px] text-[#6A6A66] leading-relaxed font-medium">
            Every contract deployed on the chain, detected from deploy receipts. Community contracts
            deployed through the IDE appear here automatically.
          </p>
        </div>
      </section>

      {/* Stats band */}
      <section className="dash-border-t">
        <div className="grid grid-cols-1 md:grid-cols-2">
          <div className="flex flex-col items-center justify-center text-center px-6 py-8 min-h-[120px] dash-sep-r-desktop">
            <p className="text-[12px] uppercase tracking-[0.06em] text-[#8E8E88] mb-3 font-bold">Total deployed</p>
            <p className="fig text-[26px] md:text-[32px] font-bold tabular-nums leading-none text-[#323232]">
              {total == null ? '-' : total.toLocaleString() + (meta?.complete ? '' : '+')}
            </p>
          </div>
          <div className="flex flex-col items-center justify-center text-center px-6 py-8 min-h-[120px]">
            <p className="text-[12px] uppercase tracking-[0.06em] text-[#8E8E88] mb-3 font-bold">Ecosystem</p>
            <p className="fig text-[26px] md:text-[32px] font-bold tabular-nums leading-none" style={{ color: 'var(--x-4949DF)' }}>
              {labelled}
            </p>
          </div>
        </div>
      </section>

      {error && (
        <section className="px-[6%] py-4">
          <p className="text-[14px] text-[#C0504D] leading-relaxed font-medium">{scrubAddresses(error)}</p>
        </section>
      )}

      {/* Contracts table */}
      <section className="px-[6%] py-8 md:py-10">
        <div className="w-full">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <p className="text-[13px] text-[#6A6A66] font-medium">
              Newest first.{meta && !meta.complete ? ' Older contracts are still being added to this list.' : ''}
            </p>
            <Pager page={page} totalPages={totalPages} loading={loading} onPage={setPage} />
          </div>
          <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden overflow-x-auto">
            <table className="w-full text-[14px]">
              <thead className="bg-[#F3F5F9]/70">
                <tr>
                  <th className="text-left px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold">Contract</th>
                  <th className="text-left px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold">Label</th>
                  <th className="text-left px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold">Deployer</th>
                  <th className="text-right px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold">Txs</th>
                  <th className="text-right px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold">Deployed</th>
                </tr>
              </thead>
              <tbody>
                {contracts == null && (
                  <tr><td colSpan={5} className="px-4 py-6 font-dm-mono text-[12px] text-[#8E8E88] text-center">Loading…</td></tr>
                )}
                {contracts != null && list.length === 0 && (
                  <tr><td colSpan={5} className="px-4 py-6 font-dm-mono text-[12px] text-[#8E8E88] text-center">No contracts indexed yet.</td></tr>
                )}
                {list.map((c) => {
                  const addr = (c.address || '');
                  const label = KNOWN_LABELS[addr.toLowerCase()] || systemName(addr) || null;
                  return (
                    <tr key={addr} className="border-b border-[#EFEDE8] hover:bg-[#FAFAF8] last:border-b-0">
                      <td className="px-5 py-4">
                        <Link href={addressPath(addr)} className="font-dm-mono text-[#4949DF] hover:text-[#4949DF]">
                          {shortAddr(addr)}
                        </Link>
                      </td>
                      <td className="px-5 py-4 font-dm-mono text-[12px]" style={{ color: label ? 'var(--x-45453F)' : 'var(--x-8E8E88)' }}>
                        {label || '-'}
                      </td>
                      <td className="px-5 py-4">
                        {c.deployer ? (
                          <Link href={addressPath(c.deployer)} className="font-dm-mono text-[11px] text-[#6A6A66] hover:text-[#4949DF]">
                            {shortAddr(c.deployer)}
                          </Link>
                        ) : <span className="text-[#8E8E88]">-</span>}
                      </td>
                      <td className="px-5 py-4 text-right font-dm-mono text-[#45453F] tabular-nums">
                        {typeof c.txCount === 'number' ? c.txCount.toLocaleString() + (c.txCountCapped ? '+' : '') : '-'}
                      </td>
                      <td className="px-5 py-4 text-right font-dm-mono text-[#6A6A66] tabular-nums">
                        {c.deployTx ? (
                          <Link href={`/tx/${c.deployTx}`} className="text-[#6A6A66] hover:text-[#4949DF]" title={c.timestamp ? relativeTime(c.timestamp) : ''}>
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

// asentum-explorer · Block detail page. Accepts a decimal block number,
// a hex block number, or a 64-char block hash in the route segment.
//
// milkie · 2026

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import Layout from '@/components/Layout';
import { getBlockByNumber, getBlockByHash } from '@/lib/rpc';
import { hexToNumber, hexToBigInt, formatAse, shortHash, relativeTime, absTime, formatAddress, addressPath, addressLabel, scrubAddresses } from '@/lib/format';
import { ChevronLeft, ChevronRight, ExternalLink } from 'lucide-react';
import { NameBadge, NameLabel } from '@/components/NameTag';

function Field({ label, children }) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-[200px_1fr] gap-1 md:gap-6 px-5 md:px-7 py-4 border-b border-[#EFEDE8] last:border-b-0">
      <p className="text-[15px] font-medium text-[#6A6A66] md:pt-0.5">{label}</p>
      <div className="font-dm-mono text-[13px] md:text-[14px] text-[#323232] break-all min-w-0">{children}</div>
    </div>
  );
}

export default function BlockDetail() {
  const router = useRouter();
  const { number } = router.query;
  const [block, setBlock] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!number) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const raw = String(number);
        let b;
        if (/^0x[0-9a-fA-F]{64}$/.test(raw)) {
          b = await getBlockByHash(raw, true);
        } else if (/^\d+$/.test(raw)) {
          b = await getBlockByNumber(parseInt(raw, 10), true);
        } else if (/^0x[0-9a-fA-F]+$/.test(raw)) {
          b = await getBlockByNumber(raw, true);
        } else {
          throw new Error('Invalid block identifier');
        }
        if (!cancelled) setBlock(b);
      } catch (err) {
        if (!cancelled) setError(err.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [number]);

  const n = block ? hexToNumber(block.number) : null;
  const txs = block?.transactions || [];

  return (
    <Layout title={block ? `Block #${n}` : 'Block'}>
      <section className="px-[6%] py-10 md:py-14">
        <div className="w-full">
          <div className="flex items-end justify-between mb-6 flex-wrap gap-3">
            <div>
              <p className="text-[12px] uppercase tracking-[0.06em] text-[#6A6A66] mb-1 font-bold">Block</p>
              <h1 className="fig text-[38px] md:text-[56px] font-semibold leading-[1.05] tracking-[-0.02em] text-[#323232]">
                {block ? `#${n.toLocaleString()}` : (loading ? 'Loading…' : '-')}
              </h1>
            </div>
            {block && n != null && (
              <div className="flex gap-2">
                <Link
                  href={`/block/${n - 1}`}
                  className={`px-3 py-2 border border-[#E8E6E1] hover:border-[#DCD9D3] flex items-center gap-1 font-dm-mono text-[11px] text-[#55554F] ${n === 0 ? 'opacity-40 pointer-events-none' : ''}`}
                >
                  <ChevronLeft className="w-3 h-3" /> Prev
                </Link>
                <Link
                  href={`/block/${n + 1}`}
                  className="px-4 py-2 rounded-full bg-[#F3F5F9] hover:bg-[#E9ECF4] transition-colors flex items-center gap-1 text-[13px] font-bold text-[#323232]"
                >
                  Next <ChevronRight className="w-3 h-3" />
                </Link>
              </div>
            )}
          </div>

          {error && <p className="text-[14px] text-[#C0504D] mb-4 leading-relaxed font-medium">{scrubAddresses(error)}</p>}

          {block && (
            <>
              <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden mb-6">
                <Field label="Hash">
                  <span className="text-[#323232]">{block.hash}</span>
                </Field>
                <Field label="Parent hash">
                  {block.parentHash && (
                    <Link href={`/block/${block.parentHash}`} className="text-[#4949DF] hover:text-[#4949DF] hover:underline break-all">
                      {block.parentHash}
                    </Link>
                  )}
                </Field>
                <Field label="Timestamp">
                  <span className="text-[#323232]">{absTime(block.timestamp)}</span>
                  <span className="text-[#6A6A66] ml-2">({relativeTime(block.timestamp)})</span>
                </Field>
                <Field label="Proposer">
                  {block.miner ? (
                    <>
                      <Link href={addressPath(block.miner)} className="text-[#4949DF] hover:text-[#4949DF] hover:underline">
                        {formatAddress(block.miner)}
                      </Link>
                      <NameBadge addr={block.miner} className="ml-2 align-middle" />
                    </>
                  ) : <span className="text-[#8E8E88]">-</span>}
                </Field>
                <Field label="Transactions">
                  <span className="text-[#29995C] font-bold">{txs.length}</span>
                </Field>
                <Field label="Gas used">
                  {block.gasUsed ? hexToNumber(block.gasUsed).toLocaleString() : '0'}
                  {block.gasLimit ? <span className="text-[#8E8E88]"> / {hexToNumber(block.gasLimit).toLocaleString()}</span> : null}
                </Field>
                <Field label="Size">
                  {block.size ? `${hexToNumber(block.size).toLocaleString()} bytes` : '-'}
                </Field>
                <Field label="State root">
                  <span className="text-[#323232]">{block.stateRoot}</span>
                </Field>
                {block.extraData && block.extraData !== '0x' && (
                  <Field label="Extra data"><span className="text-[#55554F]">{block.extraData}</span></Field>
                )}
              </div>

              <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden">
                <div className="px-5 py-4 border-b border-[#E8E6E1]">
                  <h2 className="fig font-bold text-[#323232] text-[14px]">Transactions ({txs.length})</h2>
                </div>
                {txs.length === 0 ? (
                  <p className="text-[14px] text-[#8E8E88] p-4 leading-relaxed font-medium">No transactions in this block.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-[14px]">
                      <thead className="bg-[#F3F5F9]/70">
                        <tr>
                          <th className="text-left px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold">Hash</th>
                          <th className="text-left px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold">From</th>
                          <th className="text-left px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold">To</th>
                          <th className="text-right px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold">Value</th>
                        </tr>
                      </thead>
                      <tbody>
                        {txs.map((tx) => (
                          <tr key={tx.hash} className="border-b border-[#EFEDE8] hover:bg-[#FAFAF8] last:border-b-0">
                            <td className="px-4 py-2">
                              <Link href={`/tx/${tx.hash}`} className="font-dm-mono text-[#4949DF] hover:text-[#4949DF]">
                                {shortHash(tx.hash, 8, 6)}
                              </Link>
                            </td>
                            <td className="px-4 py-2">
                              {tx.from ? (
                                <Link href={addressPath(tx.from)} className="font-dm-mono text-[#4949DF] hover:text-[#4949DF]">
                                  <NameLabel addr={tx.from}>{addressLabel(tx.from, 10, 4)}</NameLabel>
                                </Link>
                              ) : <span className="text-[#8E8E88]">-</span>}
                            </td>
                            <td className="px-4 py-2">
                              {tx.to ? (
                                <Link href={addressPath(tx.to)} className="font-dm-mono text-[#4949DF] hover:text-[#4949DF]">
                                  <NameLabel addr={tx.to}>{addressLabel(tx.to, 10, 4)}</NameLabel>
                                </Link>
                              ) : <span className="font-dm-mono text-[#C4622D]">Contract creation</span>}
                            </td>
                            <td className="px-4 py-2 text-right font-dm-mono text-[#29995C] tabular-nums">
                              {formatAse(tx.value)} ASE
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </section>
    </Layout>
  );
}

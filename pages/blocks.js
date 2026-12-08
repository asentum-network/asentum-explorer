// asentum-explorer · Paginated block list. Default head-anchored; pass
// ?start=<n> to anchor anywhere in chain history.
//
// milkie · 2026

import { useEffect, useState, useCallback } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import Layout from '@/components/Layout';
import { getBlockNumber, getBlocksByNumbers } from '@/lib/rpc';
import { useNow } from '@/lib/use-now';
import { hexToNumber, shortHash, relativeTime, absTime, addressPath, addressLabel, scrubAddresses } from '@/lib/format';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { NameLabel } from '@/components/NameTag';

const PAGE_SIZE = 25;

export default function Blocks() {
  const router = useRouter();
  const startQuery = router.query.start ? parseInt(router.query.start, 10) : null;

  const [head, setHead] = useState(null);
  const [blocks, setBlocks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const now = useNow(1000);

  const startFrom = startQuery != null ? startQuery : head;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const h = await getBlockNumber();
      setHead(h);
      const top = startQuery != null ? Math.min(startQuery, h) : h;
      const numbers = [];
      for (let i = 0; i < PAGE_SIZE && top - i >= 0; i++) numbers.push(top - i);
      // One batch, answered by a single pool node, in height order. Rows that
      // still did not load are left out rather than shown out of place.
      const fetched = await getBlocksByNumbers(numbers, false);
      setBlocks(numbers.map((n) => fetched.get(n)).filter(Boolean));
      if (fetched.size < numbers.length) setError(`${numbers.length - fetched.size} of ${numbers.length} blocks did not load. Refresh to try again.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [startQuery]);

  useEffect(() => { load(); }, [load]);

  const goOlder = () => {
    if (startFrom == null) return;
    const next = Math.max(0, startFrom - PAGE_SIZE);
    router.push(`/blocks?start=${next}`);
  };
  const goNewer = () => {
    if (head == null || startFrom == null) return;
    const next = Math.min(head, startFrom + PAGE_SIZE);
    router.push(next === head ? '/blocks' : `/blocks?start=${next}`);
  };

  return (
    <Layout title="Blocks">
      <section className="px-[6%] py-10 md:py-14">
        <div className="w-full">
          <div className="flex items-end justify-between mb-6">
            <div>
              <h1 className="fig text-[38px] md:text-[56px] font-semibold leading-[1.05] tracking-[-0.02em] text-[#323232]">Blocks</h1>
              {head != null && (
                <p className="text-[14px] text-[#6A6A66] mt-1 leading-relaxed font-medium">
                  Head: <span className="text-[#323232]">#{head.toLocaleString()}</span>
                  {startFrom != null && startFrom !== head && (
                    <span> · Showing from #{startFrom.toLocaleString()}</span>
                  )}
                </p>
              )}
            </div>
            <div className="flex gap-2">
              <button
                onClick={goNewer}
                disabled={head == null || startFrom == null || startFrom >= head}
                className="px-4 py-2 rounded-full bg-[#F3F5F9] hover:bg-[#E9ECF4] transition-colors disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1 text-[13px] font-bold text-[#323232]"
              >
                <ChevronLeft className="w-3 h-3" /> Newer
              </button>
              <button
                onClick={goOlder}
                disabled={startFrom == null || startFrom <= 0}
                className="px-4 py-2 rounded-full bg-[#F3F5F9] hover:bg-[#E9ECF4] transition-colors disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1 text-[13px] font-bold text-[#323232]"
              >
                Older <ChevronRight className="w-3 h-3" />
              </button>
            </div>
          </div>

          {error && <p className="text-[14px] text-[#C0504D] mb-4 leading-relaxed font-medium">{scrubAddresses(error)}</p>}

          <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden overflow-x-auto">
            <table className="w-full text-[14px]">
              <thead className="bg-[#F3F5F9]/70">
                <tr>
                  <th className="text-left px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold">Block</th>
                  <th className="text-left px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold">Hash</th>
                  <th className="text-left px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold">Time</th>
                  <th className="text-left px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold">Proposer</th>
                  <th className="text-right px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold">Txs</th>
                  <th className="text-right px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold">Gas used</th>
                </tr>
              </thead>
              <tbody>
                {loading && blocks.length === 0 && (
                  <tr><td colSpan={6} className="px-4 py-6 font-dm-mono text-[12px] text-[#8E8E88] text-center">Loading…</td></tr>
                )}
                {blocks.map((b) => {
                  const n = hexToNumber(b.number);
                  const txCount = (b.transactions || []).length;
                  return (
                    <tr key={n} className="border-b border-[#EFEDE8] hover:bg-[#FAFAF8] last:border-b-0">
                      <td className="px-5 py-4">
                        <Link href={`/block/${n}`} className="font-dm-mono text-[#323232] hover:text-[#4949DF] tabular-nums">
                          #{n.toLocaleString()}
                        </Link>
                      </td>
                      <td className="px-5 py-4">
                        {b.hash ? (
                          <Link href={`/block/${n}`} title={b.hash} className="font-dm-mono text-[#4949DF] hover:underline whitespace-nowrap">
                            {shortHash(b.hash, 10, 6)}
                          </Link>
                        ) : <span className="text-[#8E8E88]">-</span>}
                      </td>
                      <td className="px-5 py-4 font-dm-mono text-[#55554F] whitespace-nowrap" title={absTime(b.timestamp)}>{relativeTime(b.timestamp, now)}</td>
                      <td className="px-5 py-4">
                        {b.miner ? (
                          <Link href={addressPath(b.miner)} className="font-dm-mono text-[#4949DF] hover:text-[#4949DF]">
                            <NameLabel addr={b.miner}>{addressLabel(b.miner, 10, 6)}</NameLabel>
                          </Link>
                        ) : <span className="text-[#8E8E88]">-</span>}
                      </td>
                      <td className="px-5 py-4 text-right font-dm-mono tabular-nums" style={{ color: txCount > 0 ? 'var(--x-29995C)' : 'var(--x-8E8E88)' }}>
                        {txCount}
                      </td>
                      <td className="px-5 py-4 text-right font-dm-mono text-[#55554F] tabular-nums">
                        {b.gasUsed ? hexToNumber(b.gasUsed).toLocaleString() : '-'}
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

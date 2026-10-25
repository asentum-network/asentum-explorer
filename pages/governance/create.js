// asentum-explorer · Create a governance proposal. Sends propose() with the
// 100 ASE bond through the connected wallet and links to the new proposal.

import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { ChevronLeft } from 'lucide-react';
import { useWallet, useAsentum } from '@asentum/connect';
import Layout from '@/components/Layout';
import { scrubAddresses } from '@/lib/format';
import { PausedNote, displayAddr } from '@/components/governance/GovUi';
import { governanceOpen, governancePausedNote } from '@/lib/governance-status';
import { BOND_WEI, fetchChainHeight, sendGovTx, txPath } from '@/lib/governance-client';

const VOTING_PERIODS = ['2160', '21600', '43200', '302400', '604800'];

const CATEGORIES = [
  { id: 'general', label: 'General', desc: 'Open discussion or signalling' },
  { id: 'parameter', label: 'Parameter', desc: 'Change a network parameter' },
  { id: 'aip', label: 'AIP', desc: 'Asentum improvement proposal' },
];

const INPUT = 'w-full px-3 py-2.5 bg-[#050505] border border-[#1F1F1F] text-white placeholder:text-[#3A3A3A] focus:outline-none focus:border-[#3A3A3A] transition-colors font-dm-mono text-[13px]';
const LABEL = 'block font-dm-mono text-[10px] text-[#7D7D7D] tracking-[0.15em] uppercase mb-2';

export default function CreateProposal() {
  const client = useAsentum();
  const { address, connected, openConnect } = useWallet();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('general');
  const [votingPeriod, setVotingPeriod] = useState('43200');
  const [submitting, setSubmitting] = useState(false);
  const [txHash, setTxHash] = useState(null);
  const [newId, setNewId] = useState(null);
  const [error, setError] = useState(null);
  const [errorTx, setErrorTx] = useState(null);
  const [chainHeight, setChainHeight] = useState(null);
  const [heightFailed, setHeightFailed] = useState(false);

  useEffect(() => {
    let stop = false;
    const tick = () =>
      fetchChainHeight()
        .then((h) => { if (!stop) { setChainHeight(h); setHeightFailed(false); } })
        .catch(() => { if (!stop) setHeightFailed(true); });
    tick();
    const t = setInterval(tick, 20000);
    return () => { stop = true; clearInterval(t); };
  }, []);

  const open = governanceOpen(chainHeight);

  const handleSubmit = useCallback(async (e) => {
    e.preventDefault();
    if (!governanceOpen(chainHeight)) return;
    if (submitting) return;
    if (!connected || !address) return;
    const t = title.trim();
    const d = description.trim();
    if (!t || !d) {
      setError('A title and a description are both required.');
      return;
    }
    if (!['general', 'parameter', 'aip'].includes(category) || !VOTING_PERIODS.includes(votingPeriod)) {
      setError('Pick a category and a voting period.');
      return;
    }
    setSubmitting(true);
    setError(null);
    setErrorTx(null);
    setTxHash(null);
    setNewId(null);
    try {
      const { txHash: hash, receipt } = await sendGovTx({
        client,
        from: address,
        method: 'propose',
        args: [t, d, category, parseInt(votingPeriod, 10)],
        value: BOND_WEI,
      });
      const rv = receipt?.returnValue;
      if (rv != null && /^\d+$/.test(String(rv))) setNewId(String(rv));
      setTxHash(hash);
    } catch (err) {
      setError(err.message || 'Failed to create proposal');
      setErrorTx(err.txHash || null);
    } finally {
      setSubmitting(false);
    }
  }, [chainHeight, submitting, connected, address, title, description, category, votingPeriod, client]);

  return (
    <Layout title="Create proposal">
      <section className="dash-border-t px-[4%] py-12">
        <div className="max-w-3xl mx-auto">
          <Link href="/governance" className="inline-flex items-center gap-1 font-dm-mono text-[11px] uppercase tracking-[0.1em] text-[#7D7D7D] hover:text-white mb-4">
            <ChevronLeft className="w-3.5 h-3.5" /> Governance
          </Link>

          <h1 className="font-plus text-[28px] md:text-[36px] font-bold text-white mb-2">Create proposal</h1>
          <p className="font-dm-mono text-[12px] text-[#7D7D7D] leading-relaxed mb-8">
            Requires a 100 ASE bond. If the proposal reaches quorum (1,000 ASE of votes, not counting your own vote),
            the bond is returned when it is executed, whatever the outcome. Without quorum the bond is forfeited.
          </p>

          {!open ? (
            chainHeight == null && !heightFailed ? (
              <p className="font-dm-mono text-[12px] text-[#5A5A5A]">Loading...</p>
            ) : (
              <PausedNote>{governancePausedNote(chainHeight, heightFailed)}</PausedNote>
            )
          ) : !connected ? (
            <div className="border border-[#1F1F1F] bg-[#0A0A0A] p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <p className="font-dm-mono text-[12px] text-[#7D7D7D]">Connect your Asentum wallet to create a proposal.</p>
              <button
                type="button"
                onClick={openConnect}
                className="flex-shrink-0 px-4 py-2.5 font-dm-mono text-[11px] tracking-[0.1em] uppercase border border-[#1A3A1A] bg-[#0A1408] text-[#4ADE80] hover:border-[#2A5A2A] transition-colors cursor-pointer"
              >
                Connect wallet
              </button>
            </div>
          ) : txHash ? (
            <div className="border border-[#1A3A1A] bg-[#0A1408] p-6 space-y-3">
              <p className="font-plus font-bold text-[18px] text-[#4ADE80]">
                Proposal created{newId != null ? ` (#${newId})` : ''}
              </p>
              <div className="flex flex-col gap-2 font-dm-mono text-[12px]">
                {newId != null && (
                  <Link href={`/governance/${newId}`} className="text-[#A6A6FF] hover:text-white">Open the proposal →</Link>
                )}
                <Link href={txPath(txHash)} className="text-[#A6A6FF] hover:text-white">View transaction →</Link>
                <Link href="/governance" className="text-[#A1A1A6] hover:text-white">Back to governance →</Link>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="border border-[#1F1F1F] bg-[#0A0A0A] p-5 md:p-6 space-y-6">
              <div className="flex items-center gap-2 font-dm-mono text-[11px] text-[#7D7D7D]">
                <span className="w-1.5 h-1.5 rounded-full bg-[#26CC6B]" />
                Proposing as {displayAddr(address)}
              </div>

              <div>
                <label htmlFor="gov-title" className={LABEL}>Title</label>
                <input
                  id="gov-title"
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  maxLength={200}
                  required
                  placeholder="Short, descriptive title"
                  className={INPUT}
                />
              </div>

              <div>
                <p className={LABEL}>Category</p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {CATEGORIES.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setCategory(c.id)}
                      aria-pressed={category === c.id}
                      className={`text-left p-3 border transition-colors cursor-pointer ${category === c.id ? 'border-[#1A1A3A] bg-[#0A0A20]' : 'border-[#1F1F1F] bg-[#050505] hover:border-[#2A2A2A]'}`}
                    >
                      <p className={`font-plus font-semibold text-[13px] ${category === c.id ? 'text-[#A6A6FF]' : 'text-[#BABABA]'}`}>{c.label}</p>
                      <p className="font-dm-mono text-[10px] text-[#5A5A5A] mt-0.5">{c.desc}</p>
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label htmlFor="gov-description" className={LABEL}>Description</label>
                <textarea
                  id="gov-description"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  maxLength={10000}
                  required
                  rows={8}
                  placeholder="Describe the proposal in detail"
                  className={`${INPUT} resize-y`}
                />
              </div>

              <div>
                <label htmlFor="gov-period" className={LABEL}>Voting period (blocks)</label>
                <select
                  id="gov-period"
                  value={votingPeriod}
                  onChange={(e) => setVotingPeriod(e.target.value)}
                  className={INPUT}
                >
                  <option value="2160">2,160 blocks (~72 min)</option>
                  <option value="21600">21,600 blocks (~12 hours)</option>
                  <option value="43200">43,200 blocks (~24 hours)</option>
                  <option value="302400">302,400 blocks (~7 days)</option>
                  <option value="604800">604,800 blocks (~14 days)</option>
                </select>
              </div>

              <div className="pt-2">
                <button
                  type="submit"
                  disabled={submitting || !title.trim() || !description.trim()}
                  className="w-full py-3 font-dm-mono text-[12px] tracking-[0.1em] uppercase border border-[#1A3A1A] bg-[#0A1408] text-[#4ADE80] hover:border-[#2A5A2A] transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  {submitting ? 'Waiting for confirmation...' : 'Submit proposal (100 ASE bond)'}
                </button>

                {error && <p className="font-dm-mono text-[12px] text-[#F87171] mt-4">{scrubAddresses(error)}</p>}
                {errorTx && (
                  <p className="mt-2">
                    <Link href={txPath(errorTx)} className="font-dm-mono text-[11px] text-[#A6A6FF] hover:text-white underline">
                      View transaction →
                    </Link>
                  </p>
                )}
              </div>
            </form>
          )}
        </div>
      </section>
    </Layout>
  );
}

// asentum-explorer · Governance proposal detail. Reads the proposal and its
// amendments from /governance/proposal/<id>, and lets a connected wallet
// vote (ASE locked until voting ends) or execute once the delay has passed.

import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/router';
import Link from 'next/link';
import { ChevronLeft } from 'lucide-react';
import { useWallet, useAsentum } from '@asentum/connect';
import Layout from '@/components/Layout';
import { scrubAddresses } from '@/lib/format';
import MyGovernance from '@/components/governance/MyGovernance';
import { StatusBadge, CategoryBadge, Tally, TxResult, AddrLink, PausedNote, displayAddr } from '@/components/governance/GovUi';
import { governanceOpen, governancePausedNote } from '@/lib/governance-status';
import {
  EXECUTION_DELAY,
  GOV_ADDR,
  fmtAse,
  parseAseToWei,
  fetchChainHeight,
  fetchProposal,
  sendGovTx,
} from '@/lib/governance-client';

function Field({ label, children }) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-[180px_1fr] gap-1 md:gap-4 py-3 border-b border-[#1A1A1A] last:border-b-0">
      <p className="font-dm-mono text-[10px] uppercase tracking-[0.15em] text-[#7D7D7D] md:pt-0.5">{label}</p>
      <div className="font-dm-mono text-[12px] text-white break-all">{children}</div>
    </div>
  );
}

function BackLink() {
  return (
    <Link href="/governance" className="inline-flex items-center gap-1 font-dm-mono text-[11px] uppercase tracking-[0.1em] text-[#7D7D7D] hover:text-white mb-4">
      <ChevronLeft className="w-3.5 h-3.5" /> Governance
    </Link>
  );
}

export default function GovernanceProposal() {
  const router = useRouter();
  const { id } = router.query;
  const client = useAsentum();
  const { address, connected, openConnect, hasWallet } = useWallet();
  const [proposal, setProposal] = useState(null);
  const [amendments, setAmendments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [chainHeight, setChainHeight] = useState(null);
  const [heightFailed, setHeightFailed] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  // Vote state
  const [support, setSupport] = useState(true);
  const [voteAmount, setVoteAmount] = useState('');
  const [voting, setVoting] = useState(false);
  const [voteResult, setVoteResult] = useState(null);

  // Execute state
  const [executing, setExecuting] = useState(false);
  const [executeResult, setExecuteResult] = useState(null);

  const loadProposal = useCallback(async () => {
    if (id == null) return;
    const data = await fetchProposal(id);
    setProposal(data.proposal || null);
    setAmendments(Array.isArray(data.amendments) ? data.amendments : []);
  }, [id]);

  const refreshHeight = useCallback(async () => {
    try {
      setChainHeight(await fetchChainHeight());
      setHeightFailed(false);
    } catch {
      setHeightFailed(true);
    }
  }, []);

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    Promise.all([loadProposal().catch(() => {}), refreshHeight()]).finally(() => setLoading(false));
    const t = setInterval(refreshHeight, 15000);
    return () => clearInterval(t);
  }, [id, loadProposal, refreshHeight]);

  // Re-read everything once a tx is mined.
  const afterMined = useCallback(async () => {
    await Promise.all([loadProposal().catch(() => {}), refreshHeight()]);
    setRefreshKey((k) => k + 1);
  }, [loadProposal, refreshHeight]);

  const open = governanceOpen(chainHeight);
  const p = proposal;
  const isActive = p?.status === 'active';
  const endsAt = p?.votingEndsAt != null ? Number(p.votingEndsAt) : null;
  const heightKnown = typeof chainHeight === 'number';
  const votingOpen = isActive && heightKnown && endsAt != null && chainHeight <= endsAt;
  const votingEnded = isActive && heightKnown && endsAt != null && chainHeight > endsAt;
  const executeAt = endsAt != null ? endsAt + EXECUTION_DELAY + 1 : null;
  const canExecute = votingEnded && chainHeight >= executeAt;
  const voteWei = parseAseToWei(voteAmount);
  const voteAmountBad = voteAmount.trim() !== '' && (voteWei == null || voteWei <= 0n);

  const handleVote = useCallback(async () => {
    if (!governanceOpen(chainHeight) || voting) return;
    if (!connected || !address || id == null) return;
    if (!votingOpen) return;
    const value = parseAseToWei(voteAmount);
    if (value == null || value <= 0n) {
      setVoteResult({ ok: false, text: 'Enter an ASE amount like 10 or 2.5 (at most 18 decimals).' });
      return;
    }
    const pid = parseInt(String(id), 10);
    if (!Number.isInteger(pid) || pid < 0) return;
    setVoting(true);
    setVoteResult(null);
    try {
      const { txHash } = await sendGovTx({
        client,
        from: address,
        method: 'vote',
        args: [pid, support === true],
        value,
      });
      setVoteResult({ ok: true, text: `Vote recorded: ${fmtAse(value)} ASE ${support ? 'for' : 'against'}.`, txHash });
      setVoteAmount('');
      await afterMined();
    } catch (err) {
      setVoteResult({ ok: false, text: err.message || 'Vote failed', txHash: err.txHash });
    } finally {
      setVoting(false);
    }
  }, [chainHeight, voting, connected, address, id, votingOpen, voteAmount, support, client, afterMined]);

  const handleExecute = useCallback(async () => {
    if (!governanceOpen(chainHeight) || executing) return;
    if (!connected || !address || id == null) return;
    if (!canExecute) return;
    const pid = parseInt(String(id), 10);
    if (!Number.isInteger(pid) || pid < 0) return;
    setExecuting(true);
    setExecuteResult(null);
    try {
      const { txHash, receipt } = await sendGovTx({ client, from: address, method: 'execute', args: [pid] });
      const outcome = typeof receipt?.returnValue === 'string' ? receipt.returnValue.replace('_', ' ') : null;
      setExecuteResult({ ok: true, text: outcome ? `Proposal executed. Result: ${outcome}.` : 'Proposal executed.', txHash });
      await afterMined();
    } catch (err) {
      setExecuteResult({ ok: false, text: err.message || 'Execute failed', txHash: err.txHash });
    } finally {
      setExecuting(false);
    }
  }, [chainHeight, executing, connected, address, id, canExecute, client, afterMined]);

  if (loading || !router.isReady) {
    return (
      <Layout title="Proposal">
        <section className="dash-border-t px-[4%] py-12">
          <div className="max-w-6xl mx-auto">
            <BackLink />
            <p className="font-dm-mono text-[12px] text-[#5A5A5A]">Loading...</p>
          </div>
        </section>
      </Layout>
    );
  }

  if (!p) {
    return (
      <Layout title="Proposal not found">
        <section className="dash-border-t px-[4%] py-12">
          <div className="max-w-6xl mx-auto">
            <BackLink />
            <p className="font-dm-mono text-[12px] text-[#F87171]">Proposal #{String(id)} not found.</p>
          </div>
        </section>
      </Layout>
    );
  }

  const blocksLeft = heightKnown && endsAt != null ? endsAt - chainHeight : null;
  const bondNote = p.bondReturned
    ? 'Returned to the proposer'
    : p.bondForfeited
      ? 'Forfeited (no quorum)'
      : null;

  const panelTitle = votingOpen ? 'Cast your vote' : votingEnded ? 'Voting ended' : isActive ? 'Voting' : 'Voting closed';

  return (
    <Layout title={`Proposal #${p.id}`} description={p.title ? `Governance proposal: ${p.title}` : undefined}>
      <section className="dash-border-t px-[4%] py-12">
        <div className="max-w-6xl mx-auto">
          <BackLink />

          <p className="font-dm-mono text-[10px] uppercase tracking-[0.15em] text-[#7D7D7D] mb-1">Proposal #{p.id}</p>
          <h1 className="font-plus text-[22px] md:text-[30px] font-bold text-white break-words mb-3">{p.title || 'Untitled'}</h1>
          <div className="flex items-center gap-2 flex-wrap mb-8">
            <CategoryBadge category={p.category} />
            <StatusBadge status={p.status} />
            {votingOpen && blocksLeft !== null && (
              <span className="font-dm-mono text-[11px] text-[#7D7D7D]">{blocksLeft.toLocaleString()} blocks remaining</span>
            )}
            {votingEnded && <span className="font-dm-mono text-[11px] text-[#7D7D7D]">Voting ended</span>}
          </div>

          <div className="flex flex-col lg:flex-row gap-6">
            {/* Left: proposal content */}
            <div className="flex-1 min-w-0 space-y-6">
              <div className="border border-[#1F1F1F] bg-[#0A0A0A] p-5">
                <Tally votesFor={p.votesFor} votesAgainst={p.votesAgainst} />
              </div>

              <div className="border border-[#1F1F1F] bg-[#0A0A0A] px-4 py-2">
                <Field label="Proposer">
                  <AddrLink addr={p.proposer} short={false} className="text-[#A6A6FF] hover:text-white" />
                </Field>
                <Field label="Created at">
                  {p.createdAt != null ? (
                    <Link href={`/block/${p.createdAt}`} className="text-[#A6A6FF] hover:text-white">#{Number(p.createdAt).toLocaleString()}</Link>
                  ) : '...'}
                </Field>
                <Field label="Voting ends at">
                  {endsAt != null ? (
                    <Link href={`/block/${endsAt}`} className="text-[#A6A6FF] hover:text-white">#{endsAt.toLocaleString()}</Link>
                  ) : '...'}
                </Field>
                <Field label="Total weight">{fmtAse(p.totalVoteWeight)} ASE</Field>
                <Field label="Quorum">1,000 ASE, not counting the proposer&apos;s own vote</Field>
                {(p.bond != null || bondNote) && (
                  <Field label="Bond">
                    {p.bond != null ? `${fmtAse(p.bond)} ASE` : null}
                    {p.bond != null && bondNote ? <span className="text-[#7D7D7D]"> · </span> : null}
                    {bondNote && <span className="text-[#7D7D7D]">{bondNote}</span>}
                  </Field>
                )}
                <Field label="Contract">
                  <Link href={`/address/${GOV_ADDR}`} className="text-[#A6A6FF] hover:text-white">
                    Governance contract <span className="text-[#7D7D7D]">({GOV_ADDR})</span>
                  </Link>
                </Field>
              </div>

              {p.description && (
                <div>
                  <h2 className="font-plus font-bold text-white text-[14px] mb-3">Description</h2>
                  <div className="border border-[#1F1F1F] bg-[#0A0A0A] p-5 text-[14px] text-[#CACACA] leading-[1.7] whitespace-pre-wrap break-words">
                    {scrubAddresses(p.description)}
                  </div>
                </div>
              )}

              {/* Older library proposals: show the name only */}
              {p.libraryName && (
                <div className="border border-[#1F1F1F] bg-[#0A0A0A] p-4">
                  <p className="font-dm-mono text-[10px] text-[#7D7D7D] tracking-[0.15em] uppercase mb-2">Library: {p.libraryName}</p>
                  <p className="font-dm-mono text-[11px] text-[#5A5A5A]">Library proposals are disabled. This library is not loaded into contracts.</p>
                </div>
              )}

              {/* Amendments (read only) */}
              {amendments.length > 0 && (
                <div>
                  <h2 className="font-plus font-bold text-white text-[14px] mb-3">
                    Amendments <span className="font-dm-mono font-normal text-[11px] text-[#5A5A5A]">{amendments.length}</span>
                  </h2>
                  <div className="space-y-2">
                    {amendments.map((a) => {
                      const aEnds = a.votingEndsAt != null ? Number(a.votingEndsAt) : null;
                      const aEnded = a.status === 'active' && heightKnown && aEnds != null && chainHeight > aEnds;
                      return (
                        <div key={a.id} className="border border-[#1F1F1F] bg-[#0A0A0A] p-4">
                          <div className="flex items-center gap-2 flex-wrap mb-2">
                            <span className="font-dm-mono text-[11px] text-[#5A5A5A]">#{a.id}</span>
                            <span className="font-plus text-[14px] font-semibold text-white break-words">{a.title || `Amendment #${a.id}`}</span>
                            <StatusBadge status={a.status} />
                            {aEnded && <span className="font-dm-mono text-[10px] text-[#7D7D7D]">Voting ended</span>}
                          </div>
                          {a.description && (
                            <p className="text-[13px] text-[#A1A1A6] leading-relaxed mb-3 whitespace-pre-wrap break-words">
                              {scrubAddresses(a.description.slice(0, 300))}{a.description.length > 300 ? '...' : ''}
                            </p>
                          )}
                          <Tally votesFor={a.votesFor} votesAgainst={a.votesAgainst} small />
                          <p className="font-dm-mono text-[10px] text-[#5A5A5A] mt-2 break-all">
                            By <AddrLink addr={a.proposer} className="text-[#7D7D7D] hover:text-white" />
                            {aEnds != null && <> · Voting ends at block #{aEnds.toLocaleString()}</>}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Right: vote panel */}
            <div className="w-full lg:w-[340px] flex-shrink-0 space-y-4 lg:sticky lg:top-20 lg:self-start">
              <div className="border border-[#1F1F1F] bg-[#0A0A0A]">
                <div className="px-5 py-3 bg-[#0F0F0F] border-b border-[#1F1F1F]">
                  <span className="font-dm-mono text-[10px] tracking-[0.15em] text-[#7D7D7D] uppercase">{panelTitle}</span>
                </div>

                <div className="px-5 py-5 space-y-4">
                  {!open ? (
                    chainHeight == null && !heightFailed ? (
                      <p className="font-dm-mono text-[12px] text-[#5A5A5A]">Loading block height...</p>
                    ) : (
                      <PausedNote>{governancePausedNote(chainHeight, heightFailed)}</PausedNote>
                    )
                  ) : !connected ? (
                    <>
                      <p className="font-dm-mono text-[12px] text-[#7D7D7D] leading-relaxed">
                        {votingOpen
                          ? 'Connect your Asentum wallet to vote on this proposal.'
                          : canExecute
                            ? 'Voting has ended. Connect your Asentum wallet to execute this proposal.'
                            : 'Connect your Asentum wallet to see your locked and withdrawable ASE.'}
                      </p>
                      <button
                        type="button"
                        onClick={openConnect}
                        className="w-full py-2.5 font-dm-mono text-[11px] tracking-[0.1em] uppercase border border-[#1A3A1A] bg-[#0A1408] text-[#4ADE80] hover:border-[#2A5A2A] transition-colors cursor-pointer"
                      >
                        {hasWallet ? 'Connect wallet' : 'Connect or install wallet'}
                      </button>
                    </>
                  ) : (
                    <>
                      <div className="flex items-center gap-2">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#26CC6B]" />
                        <span className="font-dm-mono text-[11px] text-[#7D7D7D]">{displayAddr(address)}</span>
                      </div>

                      {votingOpen ? (
                        <>
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={() => setSupport(true)}
                              className="flex-1 py-2.5 font-dm-mono text-[11px] tracking-[0.1em] uppercase border transition-colors cursor-pointer"
                              style={{
                                backgroundColor: support ? '#0A1408' : '#0F0F0F',
                                color: support ? '#4ADE80' : '#5A5A5A',
                                borderColor: support ? '#1A3A1A' : '#1F1F1F',
                              }}
                            >
                              For
                            </button>
                            <button
                              type="button"
                              onClick={() => setSupport(false)}
                              className="flex-1 py-2.5 font-dm-mono text-[11px] tracking-[0.1em] uppercase border transition-colors cursor-pointer"
                              style={{
                                backgroundColor: !support ? '#200A0A' : '#0F0F0F',
                                color: !support ? '#F87171' : '#5A5A5A',
                                borderColor: !support ? '#3A1A1A' : '#1F1F1F',
                              }}
                            >
                              Against
                            </button>
                          </div>

                          <div>
                            <label htmlFor="vote-amount" className="block font-dm-mono text-[10px] text-[#7D7D7D] uppercase tracking-[0.1em] mb-2">
                              Vote weight (ASE)
                            </label>
                            <input
                              id="vote-amount"
                              type="text"
                              inputMode="decimal"
                              autoComplete="off"
                              value={voteAmount}
                              onChange={(e) => setVoteAmount(e.target.value)}
                              placeholder="100"
                              className="w-full bg-[#050505] border border-[#1F1F1F] px-3 py-2.5 text-white font-dm-mono text-[14px] outline-none focus:border-[#3A3A3A] transition-colors placeholder:text-[#3A3A3A]"
                            />
                            {voteAmountBad && (
                              <p className="font-dm-mono text-[10px] text-[#F87171] mt-1">Enter a positive amount like 10 or 2.5 (at most 18 decimals).</p>
                            )}
                            <p className="font-dm-mono text-[10px] text-[#5A5A5A] mt-2 leading-relaxed">
                              The ASE you vote with is locked until voting on this proposal ends, then you can withdraw it. One vote per wallet.
                            </p>
                          </div>

                          <button
                            type="button"
                            onClick={handleVote}
                            disabled={voting || voteWei == null || voteWei <= 0n}
                            className="w-full py-3 font-dm-mono text-[12px] tracking-[0.1em] uppercase border transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                            style={{
                              backgroundColor: support ? '#0A1408' : '#200A0A',
                              color: support ? '#4ADE80' : '#F87171',
                              borderColor: support ? '#1A3A1A' : '#3A1A1A',
                            }}
                          >
                            {voting ? 'Waiting for confirmation...' : `Vote ${support ? 'for' : 'against'}`}
                          </button>
                          <TxResult result={voteResult} />
                        </>
                      ) : votingEnded ? (
                        <>
                          <p className="font-dm-mono text-[12px] text-[#A1A1A6] leading-relaxed">
                            Voting ended at block #{endsAt.toLocaleString()}.{' '}
                            {canExecute
                              ? 'Anyone can now execute the proposal to record the result and settle the bond.'
                              : `It can be executed from block #${executeAt.toLocaleString()} (${(executeAt - chainHeight).toLocaleString()} blocks from now).`}
                          </p>
                          <TxResult result={voteResult} />
                        </>
                      ) : !isActive ? (
                        <>
                          <p className="font-dm-mono text-[12px] text-[#7D7D7D]">
                            This proposal is concluded: {String(p.status || '').replace('_', ' ')}.
                          </p>
                          <TxResult result={voteResult} />
                        </>
                      ) : (
                        <p className="font-dm-mono text-[12px] text-[#5A5A5A]">Loading block height...</p>
                      )}

                      {/* Execute: any connected wallet, once the delay has passed */}
                      {(canExecute || executeResult) && (
                        <div className="border-t border-[#1F1F1F] pt-4 space-y-2">
                          {canExecute && (
                            <button
                              type="button"
                              onClick={handleExecute}
                              disabled={executing}
                              className="w-full py-2.5 font-dm-mono text-[11px] tracking-[0.1em] uppercase border border-[#2A2A2A] bg-[#1A1A1A] text-[#BABABA] hover:text-white transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                            >
                              {executing ? 'Waiting for confirmation...' : 'Execute proposal'}
                            </button>
                          )}
                          <TxResult result={executeResult} />
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>

              {connected && address && (
                <MyGovernance compact address={address} open={open} proposals={[p]} refreshKey={refreshKey} onChanged={afterMined} />
              )}
            </div>
          </div>
        </div>
      </section>
    </Layout>
  );
}

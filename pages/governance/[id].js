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
    <div className="grid grid-cols-1 md:grid-cols-[180px_1fr] gap-1 md:gap-4 py-3 border-b border-[#EFEDE8] last:border-b-0">
      <p className="text-[12px] uppercase tracking-[0.06em] text-[#6A6A66] md:pt-0.5 font-bold">{label}</p>
      <div className="font-dm-mono text-[12px] text-[#323232] break-all">{children}</div>
    </div>
  );
}

function BackLink() {
  return (
    <Link href="/governance" className="inline-flex items-center gap-1 text-[12px] uppercase tracking-[0.06em] text-[#6A6A66] hover:text-[#4949DF] mb-4 font-bold">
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
        <section className="px-[6%] py-10 md:py-14">
          <div className="w-full">
            <BackLink />
            <p className="text-[14px] text-[#8E8E88] leading-relaxed font-medium">Loading...</p>
          </div>
        </section>
      </Layout>
    );
  }

  if (!p) {
    return (
      <Layout title="Proposal not found">
        <section className="px-[6%] py-10 md:py-14">
          <div className="w-full">
            <BackLink />
            <p className="text-[14px] text-[#C0504D] leading-relaxed font-medium">Proposal #{String(id)} not found.</p>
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
      <section className="px-[6%] py-10 md:py-14">
        <div className="w-full">
          <BackLink />

          <p className="text-[12px] uppercase tracking-[0.06em] text-[#6A6A66] mb-1 font-bold">Proposal #{p.id}</p>
          <h1 className="fig text-[30px] md:text-[44px] font-semibold tracking-[-0.02em] text-[#323232] break-words mb-3">{p.title || 'Untitled'}</h1>
          <div className="flex items-center gap-2 flex-wrap mb-8">
            <CategoryBadge category={p.category} />
            <StatusBadge status={p.status} />
            {votingOpen && blocksLeft !== null && (
              <span className="font-dm-mono text-[11px] text-[#6A6A66]">{blocksLeft.toLocaleString()} blocks remaining</span>
            )}
            {votingEnded && <span className="font-dm-mono text-[11px] text-[#6A6A66]">Voting ended</span>}
          </div>

          <div className="flex flex-col lg:flex-row gap-6">
            {/* Left: proposal content */}
            <div className="flex-1 min-w-0 space-y-6">
              <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden p-5">
                <Tally votesFor={p.votesFor} votesAgainst={p.votesAgainst} />
              </div>

              <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden px-4 py-2">
                <Field label="Proposer">
                  <AddrLink addr={p.proposer} short={false} className="text-[#4949DF] hover:text-[#4949DF]" />
                </Field>
                <Field label="Created at">
                  {p.createdAt != null ? (
                    <Link href={`/block/${p.createdAt}`} className="text-[#4949DF] hover:text-[#4949DF]">#{Number(p.createdAt).toLocaleString()}</Link>
                  ) : '...'}
                </Field>
                <Field label="Voting ends at">
                  {endsAt != null ? (
                    <Link href={`/block/${endsAt}`} className="text-[#4949DF] hover:text-[#4949DF]">#{endsAt.toLocaleString()}</Link>
                  ) : '...'}
                </Field>
                <Field label="Total weight">{fmtAse(p.totalVoteWeight)} ASE</Field>
                <Field label="Quorum">1,000 ASE, not counting the proposer&apos;s own vote</Field>
                {(p.bond != null || bondNote) && (
                  <Field label="Bond">
                    {p.bond != null ? `${fmtAse(p.bond)} ASE` : null}
                    {p.bond != null && bondNote ? <span className="text-[#6A6A66]"> · </span> : null}
                    {bondNote && <span className="text-[#6A6A66]">{bondNote}</span>}
                  </Field>
                )}
                <Field label="Contract">
                  <Link href={`/address/${GOV_ADDR}`} className="text-[#4949DF] hover:text-[#4949DF]">
                    Governance contract <span className="text-[#6A6A66]">({GOV_ADDR})</span>
                  </Link>
                </Field>
              </div>

              {p.description && (
                <div>
                  <h2 className="fig font-bold text-[#323232] text-[14px] mb-3">Description</h2>
                  <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden p-5 text-[14px] text-[#45453F] leading-[1.7] whitespace-pre-wrap break-words">
                    {scrubAddresses(p.description)}
                  </div>
                </div>
              )}

              {/* Older library proposals: show the name only */}
              {p.libraryName && (
                <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden p-4">
                  <p className="text-[12px] text-[#6A6A66] tracking-[0.06em] uppercase mb-2 font-bold">Library: {p.libraryName}</p>
                  <p className="text-[13px] text-[#8E8E88] leading-relaxed font-medium">Library proposals are disabled. This library is not loaded into contracts.</p>
                </div>
              )}

              {/* Amendments (read only) */}
              {amendments.length > 0 && (
                <div>
                  <h2 className="fig font-bold text-[#323232] text-[14px] mb-3">
                    Amendments <span className="font-dm-mono font-normal text-[11px] text-[#8E8E88]">{amendments.length}</span>
                  </h2>
                  <div className="space-y-2">
                    {amendments.map((a) => {
                      const aEnds = a.votingEndsAt != null ? Number(a.votingEndsAt) : null;
                      const aEnded = a.status === 'active' && heightKnown && aEnds != null && chainHeight > aEnds;
                      return (
                        <div key={a.id} className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden p-4">
                          <div className="flex items-center gap-2 flex-wrap mb-2">
                            <span className="font-dm-mono text-[11px] text-[#8E8E88]">#{a.id}</span>
                            <span className="fig text-[14px] font-semibold text-[#323232] break-words">{a.title || `Amendment #${a.id}`}</span>
                            <StatusBadge status={a.status} />
                            {aEnded && <span className="font-dm-mono text-[12px] text-[#6A6A66]">Voting ended</span>}
                          </div>
                          {a.description && (
                            <p className="text-[13px] text-[#55554F] leading-relaxed mb-3 whitespace-pre-wrap break-words">
                              {scrubAddresses(a.description.slice(0, 300))}{a.description.length > 300 ? '...' : ''}
                            </p>
                          )}
                          <Tally votesFor={a.votesFor} votesAgainst={a.votesAgainst} small />
                          <p className="font-dm-mono text-[12px] text-[#8E8E88] mt-2 break-all">
                            By <AddrLink addr={a.proposer} className="text-[#6A6A66] hover:text-[#4949DF]" />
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
              <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden">
                <div className="px-5 py-3 bg-[#F3F5F9] border-b border-[#E8E6E1]">
                  <span className="text-[12px] tracking-[0.06em] text-[#6A6A66] uppercase font-bold">{panelTitle}</span>
                </div>

                <div className="px-5 py-5 space-y-4">
                  {!open ? (
                    chainHeight == null && !heightFailed ? (
                      <p className="text-[14px] text-[#8E8E88] leading-relaxed font-medium">Loading block height...</p>
                    ) : (
                      <PausedNote>{governancePausedNote(chainHeight, heightFailed)}</PausedNote>
                    )
                  ) : !connected ? (
                    <>
                      <p className="text-[14px] text-[#6A6A66] leading-relaxed font-medium">
                        {votingOpen
                          ? 'Connect your Asentum wallet to vote on this proposal.'
                          : canExecute
                            ? 'Voting has ended. Connect your Asentum wallet to execute this proposal.'
                            : 'Connect your Asentum wallet to see your locked and withdrawable ASE.'}
                      </p>
                      <button
                        type="button"
                        onClick={openConnect}
                        className="w-full py-2.5 text-[12px] tracking-[0.06em] uppercase border border-[#CDEBD6] bg-[#EEF8F1] text-[#29995C] hover:border-[#BFE6CC] transition-colors cursor-pointer font-bold"
                      >
                        {hasWallet ? 'Connect wallet' : 'Connect or install wallet'}
                      </button>
                    </>
                  ) : (
                    <>
                      <div className="flex items-center gap-2">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#29995C]" />
                        <span className="font-dm-mono text-[11px] text-[#6A6A66]">{displayAddr(address)}</span>
                      </div>

                      {votingOpen ? (
                        <>
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={() => setSupport(true)}
                              className="flex-1 py-2.5 text-[12px] tracking-[0.06em] uppercase border transition-colors cursor-pointer font-bold"
                              style={{
                                backgroundColor: support ? 'var(--x-EEF8F1)' : 'var(--x-F3F5F9)',
                                color: support ? 'var(--x-29995C)' : 'var(--x-8E8E88)',
                                borderColor: support ? 'var(--x-CDEBD6)' : 'var(--x-E8E6E1)',
                              }}
                            >
                              For
                            </button>
                            <button
                              type="button"
                              onClick={() => setSupport(false)}
                              className="flex-1 py-2.5 text-[12px] tracking-[0.06em] uppercase border transition-colors cursor-pointer font-bold"
                              style={{
                                backgroundColor: !support ? 'var(--x-FBE9E8)' : 'var(--x-F3F5F9)',
                                color: !support ? 'var(--x-C0504D)' : 'var(--x-8E8E88)',
                                borderColor: !support ? 'var(--x-F0C6C4)' : 'var(--x-E8E6E1)',
                              }}
                            >
                              Against
                            </button>
                          </div>

                          <div>
                            <label htmlFor="vote-amount" className="block text-[12px] text-[#6A6A66] uppercase tracking-[0.06em] mb-2 font-bold">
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
                              className="w-full rounded-full bg-[#F3F5F9] border border-transparent px-5 py-3 text-[#323232] font-dm-mono text-[14px] outline-none focus:bg-white focus:border-[#4949DF]/40 transition placeholder:text-[#9A9A96]"
                            />
                            {voteAmountBad && (
                              <p className="text-[14px] text-[#C0504D] mt-1 leading-relaxed font-medium">Enter a positive amount like 10 or 2.5 (at most 18 decimals).</p>
                            )}
                            <p className="text-[14px] text-[#8E8E88] mt-2 leading-relaxed font-medium">
                              The ASE you vote with is locked until voting on this proposal ends, then you can withdraw it. One vote per wallet.
                            </p>
                          </div>

                          <button
                            type="button"
                            onClick={handleVote}
                            disabled={voting || voteWei == null || voteWei <= 0n}
                            className="w-full py-3 text-[12px] tracking-[0.06em] uppercase border transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer font-bold"
                            style={{
                              backgroundColor: support ? 'var(--x-EEF8F1)' : 'var(--x-FBE9E8)',
                              color: support ? 'var(--x-29995C)' : 'var(--x-C0504D)',
                              borderColor: support ? 'var(--x-CDEBD6)' : 'var(--x-F0C6C4)',
                            }}
                          >
                            {voting ? 'Waiting for confirmation...' : `Vote ${support ? 'for' : 'against'}`}
                          </button>
                          <TxResult result={voteResult} />
                        </>
                      ) : votingEnded ? (
                        <>
                          <p className="text-[14px] text-[#55554F] leading-relaxed font-medium">
                            Voting ended at block #{endsAt.toLocaleString()}.{' '}
                            {canExecute
                              ? 'Anyone can now execute the proposal to record the result and settle the bond.'
                              : `It can be executed from block #${executeAt.toLocaleString()} (${(executeAt - chainHeight).toLocaleString()} blocks from now).`}
                          </p>
                          <TxResult result={voteResult} />
                        </>
                      ) : !isActive ? (
                        <>
                          <p className="text-[14px] text-[#6A6A66] leading-relaxed font-medium">
                            This proposal is concluded: {String(p.status || '').replace('_', ' ')}.
                          </p>
                          <TxResult result={voteResult} />
                        </>
                      ) : (
                        <p className="text-[14px] text-[#8E8E88] leading-relaxed font-medium">Loading block height...</p>
                      )}

                      {/* Execute: any connected wallet, once the delay has passed */}
                      {(canExecute || executeResult) && (
                        <div className="border-t border-[#E8E6E1] pt-4 space-y-2">
                          {canExecute && (
                            <button
                              type="button"
                              onClick={handleExecute}
                              disabled={executing}
                              className="w-full py-2.5 text-[12px] tracking-[0.06em] uppercase border border-[#DCD9D3] bg-[#EFEDE8] text-[#4F4F4A] hover:text-[#4949DF] transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer font-bold"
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

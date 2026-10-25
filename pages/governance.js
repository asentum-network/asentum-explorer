// asentum-explorer · Governance overview. Lists on-chain proposals from the
// node's /governance/proposals (governance contract at 0x...03), shows the
// connected wallet's locked and withdrawable ASE, and links to voting and
// proposal creation. Writes open only once governance v2 is live, see
// lib/governance-status.js.

import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { useWallet } from '@asentum/connect';
import Layout from '@/components/Layout';
import StatCard from '@/components/StatCard';
import { scrubAddresses } from '@/lib/format';
import MyGovernance from '@/components/governance/MyGovernance';
import { StatusBadge, CategoryBadge, AddrLink, PausedNote } from '@/components/governance/GovUi';
import { governanceOpen, governancePausedNote } from '@/lib/governance-status';
import { fmtAse, toBigWei, pctOf, fetchChainHeight, fetchProposals, GOV_ADDR } from '@/lib/governance-client';

const PAGE_SIZE = 50; // getProposals returns at most 50, newest first

function MiniBar({ votesFor, votesAgainst }) {
  const total = toBigWei(votesFor) + toBigWei(votesAgainst);
  const pct = pctOf(votesFor, total);
  return (
    <div className="h-1 w-24 overflow-hidden flex bg-[#1A1A1A]">
      {total > 0n && (
        <>
          <div style={{ width: `${pct}%`, backgroundColor: '#4ADE80' }} />
          <div style={{ width: `${100 - pct}%`, backgroundColor: '#F87171' }} />
        </>
      )}
    </div>
  );
}

function ProposalTable({ rows, chainHeight, emptyText }) {
  const th = 'px-4 py-3 font-dm-mono text-[10px] uppercase tracking-[0.1em] text-[#7D7D7D]';
  return (
    <div className="border border-[#1F1F1F] bg-[#0A0A0A] overflow-x-auto">
      <table className="w-full text-[12px]">
        <thead className="bg-[#0F0F0F] border-b border-[#1F1F1F]">
          <tr>
            <th className={`text-left ${th}`}>#</th>
            <th className={`text-left ${th}`}>Proposal</th>
            <th className={`text-left ${th}`}>Status</th>
            <th className={`text-right ${th}`}>For</th>
            <th className={`text-right ${th}`}>Against</th>
            <th className={`text-left ${th}`}>Proposer</th>
            <th className={`text-right ${th}`}>Voting ends</th>
          </tr>
        </thead>
        <tbody>
          {rows === null && (
            <tr><td colSpan={7} className="px-4 py-6 font-dm-mono text-[12px] text-[#5A5A5A] text-center">Loading...</td></tr>
          )}
          {rows !== null && rows.length === 0 && (
            <tr><td colSpan={7} className="px-4 py-6 font-dm-mono text-[12px] text-[#5A5A5A] text-center">{emptyText}</td></tr>
          )}
          {(rows || []).map((p) => {
            const endsAt = p.votingEndsAt != null ? Number(p.votingEndsAt) : null;
            const blocksLeft = chainHeight != null && endsAt != null ? endsAt - chainHeight : null;
            const isActive = p.status === 'active';
            return (
              <tr key={p.id} className="border-b border-[#1A1A1A] hover:bg-[#0F0F0F]">
                <td className="px-4 py-3 font-dm-mono text-[#5A5A5A] tabular-nums align-top">
                  <Link href={`/governance/${p.id}`} className="hover:text-white">{p.id}</Link>
                </td>
                <td className="px-4 py-3 align-top min-w-[240px]">
                  <Link href={`/governance/${p.id}`} className="font-plus font-semibold text-[13px] text-white hover:text-[#A6A6FF] break-words">
                    {p.title || 'Untitled'}
                  </Link>
                  <div className="mt-1.5 flex items-center gap-2">
                    <CategoryBadge category={p.category} />
                    <MiniBar votesFor={p.votesFor} votesAgainst={p.votesAgainst} />
                  </div>
                </td>
                <td className="px-4 py-3 align-top"><StatusBadge status={p.status} /></td>
                <td className="px-4 py-3 text-right font-dm-mono text-[#4ADE80] tabular-nums align-top whitespace-nowrap">{fmtAse(p.votesFor)} ASE</td>
                <td className="px-4 py-3 text-right font-dm-mono text-[#F87171] tabular-nums align-top whitespace-nowrap">{fmtAse(p.votesAgainst)} ASE</td>
                <td className="px-4 py-3 align-top whitespace-nowrap">
                  <AddrLink addr={p.proposer} className="font-dm-mono text-[11px] text-[#7D7D7D] hover:text-white" />
                </td>
                <td className="px-4 py-3 text-right font-dm-mono text-[#7D7D7D] tabular-nums align-top whitespace-nowrap">
                  {endsAt != null ? (
                    <Link href={`/block/${endsAt}`} className="hover:text-white">#{endsAt.toLocaleString()}</Link>
                  ) : '...'}
                  {isActive && blocksLeft !== null && (
                    <p className="text-[10px] text-[#5A5A5A] mt-0.5">
                      {blocksLeft >= 0 ? `${blocksLeft.toLocaleString()} blocks left` : 'Voting ended'}
                    </p>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export default function GovernancePage() {
  const { address, connected, openConnect } = useWallet();
  const [proposals, setProposals] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [chainHeight, setChainHeight] = useState(null);
  const [heightFailed, setHeightFailed] = useState(false);

  const loadProposals = useCallback(() => {
    return fetchProposals()
      .then((d) => {
        const list = Array.isArray(d.proposals) ? d.proposals.filter(Boolean) : [];
        // The contract returns newest first; sort anyway so display order
        // never depends on it.
        list.sort((a, b) => Number(b.id) - Number(a.id));
        setProposals(list);
        setLoadError(null);
      })
      .catch((err) => {
        setProposals([]);
        setLoadError(err?.message || 'Could not load proposals.');
      });
  }, []);

  useEffect(() => {
    loadProposals();
    let stop = false;
    const tick = () =>
      fetchChainHeight()
        .then((h) => { if (!stop) { setChainHeight(h); setHeightFailed(false); } })
        .catch(() => { if (!stop) setHeightFailed(true); });
    tick();
    const t = setInterval(tick, 20000);
    return () => { stop = true; clearInterval(t); };
  }, [loadProposals]);

  const open = governanceOpen(chainHeight);
  const pausedNote = governancePausedNote(chainHeight, heightFailed);

  const active = proposals?.filter((p) => p.status === 'active') ?? null;
  const concluded = proposals?.filter((p) => p.status !== 'active') ?? null;

  return (
    <Layout
      title="Governance"
      description="On-chain Asentum governance proposals. Vote with ASE, create proposals, and track results."
    >
      <section className="dash-border-t px-[4%] py-10">
        <div className="max-w-6xl mx-auto flex flex-col md:flex-row md:items-end md:justify-between gap-6">
          <div>
            <h1 className="font-plus text-[28px] md:text-[36px] font-bold text-white mb-2">Governance</h1>
            <p className="font-dm-mono text-[12px] text-[#7D7D7D] max-w-2xl leading-relaxed">
              Proposals are created and voted on directly on chain. Your voting weight is the ASE you commit to a
              vote, and you can withdraw it once voting on that proposal ends.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 flex-shrink-0">
            {open && (
              <Link
                href="/governance/create"
                className="font-dm-mono text-[11px] tracking-[0.1em] uppercase px-4 py-2 border border-[#2A2A2A] bg-[#1A1A1A] text-[#BABABA] hover:text-white hover:border-[#3A3A3A] transition-colors"
              >
                Create proposal
              </Link>
            )}
            {!connected && (
              <button
                type="button"
                onClick={openConnect}
                className="font-dm-mono text-[11px] tracking-[0.1em] uppercase px-4 py-2 border border-[#1A3A1A] bg-[#0A1408] text-[#4ADE80] hover:border-[#2A5A2A] transition-colors cursor-pointer"
              >
                Connect wallet to vote
              </button>
            )}
          </div>
        </div>
      </section>

      <section className="dash-border-t px-[4%] py-8">
        <div className="max-w-6xl mx-auto">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <StatCard label="Active" value={active == null ? '...' : active.length} color="#A6A6FF" sub="proposals open for votes" />
            <StatCard
              label="Proposals"
              value={proposals == null ? '...' : proposals.length}
              sub={proposals && proposals.length >= PAGE_SIZE ? `latest ${PAGE_SIZE} shown` : 'all time'}
            />
            <StatCard label="Quorum" value="1,000" sub="ASE of votes, proposer's own vote excluded" />
            <StatCard
              label="Voting"
              value={open ? 'Open' : chainHeight == null && !heightFailed ? '...' : 'Paused'}
              color={open ? '#4ADE80' : '#F29751'}
              sub={chainHeight != null ? `chain height #${chainHeight.toLocaleString()}` : null}
            />
          </div>

          {!open && (chainHeight != null || heightFailed) && (
            <div className="mt-6"><PausedNote>{pausedNote}</PausedNote></div>
          )}

          {connected && address && (
            <div className="mt-6">
              <MyGovernance address={address} open={open} proposals={proposals || []} onChanged={loadProposals} />
            </div>
          )}

          {loadError && (
            <p className="mt-6 font-dm-mono text-[12px] text-[#F87171]">{scrubAddresses(loadError)}</p>
          )}
        </div>
      </section>

      <section className="dash-border-t px-[4%] py-10">
        <div className="max-w-6xl mx-auto">
          <h2 className="font-plus font-bold text-white text-[18px] mb-4">
            Active proposals
            {active != null && <span className="ml-2 font-dm-mono font-normal text-[12px] text-[#5A5A5A]">{active.length}</span>}
          </h2>
          <ProposalTable
            rows={active}
            chainHeight={chainHeight}
            emptyText="No active proposals. Anyone can create one by bonding 100 ASE."
          />
        </div>
      </section>

      {concluded != null && concluded.length > 0 && (
        <section className="dash-border-t px-[4%] py-10">
          <div className="max-w-6xl mx-auto">
            <h2 className="font-plus font-bold text-white text-[18px] mb-4">
              Concluded
              <span className="ml-2 font-dm-mono font-normal text-[12px] text-[#5A5A5A]">{concluded.length}</span>
            </h2>
            {proposals && proposals.length >= PAGE_SIZE && (
              <p className="font-dm-mono text-[11px] text-[#5A5A5A] mb-4">Showing the {PAGE_SIZE} most recent proposals.</p>
            )}
            <ProposalTable rows={concluded} chainHeight={chainHeight} emptyText="" />
          </div>
        </section>
      )}

      <section className="dash-border-t px-[4%] py-10">
        <div className="max-w-6xl mx-auto grid grid-cols-1 md:grid-cols-[1fr_auto] gap-6 md:items-center">
          <div>
            <h2 className="font-plus font-bold text-white text-[16px] mb-2">How it works</h2>
            <p className="font-dm-mono text-[12px] text-[#7D7D7D] leading-relaxed max-w-3xl">
              {open
                ? 'Any ASE holder can create a proposal by bonding 100 ASE. If quorum is met, the bond is returned when the proposal is executed, whatever the outcome. Without quorum the bond is forfeited. Quorum is 1,000 ASE of votes, not counting the proposer\'s own vote.'
                : pausedNote}
            </p>
          </div>
          <div className="flex flex-col gap-2 font-dm-mono text-[12px]">
            <Link href={`/address/${GOV_ADDR}`} className="text-[#A6A6FF] hover:text-white">
              Governance contract →
            </Link>
            <a href="https://asentum.com/docs/concepts/governance" className="text-[#A1A1A6] hover:text-white">
              Governance docs →
            </a>
          </div>
        </div>
      </section>
    </Layout>
  );
}

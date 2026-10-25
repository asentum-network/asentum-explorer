// asentum-explorer · "My governance" panel: ASE locked in votes, ASE ready to
// withdraw, and bonds the connected wallet can claim. Hidden when the node
// does not serve /governance/withdrawable (nodes older than 0.6.79) or the
// read fails.
//
// Props:
//   address     connected wallet address (ase1 or 0x)
//   open        governanceOpen(chainHeight); writes are hidden when false
//   proposals   proposals to look for unclaimed bonds in (optional)
//   compact     smaller version for the proposal page
//   refreshKey  change it to force a re-read (after a vote, for example)
//   onChanged   called after a withdraw or claim is mined

import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { useAsentum } from '@asentum/connect';
import { fetchWithdrawable, sendGovTx, fmtAse, sameAddr } from '@/lib/governance-client';
import { TxResult } from '@/components/governance/GovUi';

export default function MyGovernance({ address, open, proposals = [], compact = false, refreshKey = 0, onChanged }) {
  const client = useAsentum();
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(null); // 'withdraw' | `bond:<id>`
  const [msg, setMsg] = useState(null); // { ok, text, txHash }

  const load = useCallback(async () => {
    if (!address) return;
    setData(await fetchWithdrawable(address));
  }, [address]);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  const claimable = (proposals || []).filter(
    (p) =>
      p &&
      sameAddr(p.proposer, address) &&
      p.status &&
      p.status !== 'active' &&
      p.status !== 'no_quorum' &&
      !p.bondReturned &&
      !p.bondForfeited,
  );

  const run = useCallback(
    async (key, method, args, okText) => {
      if (!open || busy) return;
      setBusy(key);
      setMsg(null);
      try {
        const { txHash } = await sendGovTx({ client, from: address, method, args });
        setMsg({ ok: true, text: okText, txHash });
        await load();
        if (onChanged) onChanged();
      } catch (err) {
        setMsg({ ok: false, text: err.message || 'Transaction failed', txHash: err.txHash });
      } finally {
        setBusy(null);
      }
    },
    [open, busy, client, address, load, onChanged],
  );

  if (!address || !data) return null;
  const nothing = data.locked === 0n && data.withdrawable === 0n && claimable.length === 0;
  if (compact && nothing && !msg) return null;

  return (
    <div className={`border border-[#1F1F1F] bg-[#0A0A0A] ${compact ? 'p-4' : 'p-5'}`}>
      <p className="font-dm-mono text-[10px] text-[#5A5A5A] tracking-[0.15em] uppercase mb-4">My governance</p>

      <div className={`grid grid-cols-2 ${compact ? '' : 'md:max-w-md'} gap-4 mb-4`}>
        <div>
          <p className="font-dm-mono text-[10px] text-[#7D7D7D] uppercase tracking-[0.1em] mb-1">Locked in open votes</p>
          <p className={`font-plus font-bold text-white tabular-nums ${compact ? 'text-[15px]' : 'text-[20px]'}`}>{fmtAse(data.locked)} ASE</p>
        </div>
        <div>
          <p className="font-dm-mono text-[10px] text-[#7D7D7D] uppercase tracking-[0.1em] mb-1">Ready to withdraw</p>
          <p className={`font-plus font-bold tabular-nums ${data.withdrawable > 0n ? 'text-[#4ADE80]' : 'text-white'} ${compact ? 'text-[15px]' : 'text-[20px]'}`}>
            {fmtAse(data.withdrawable)} ASE
          </p>
        </div>
      </div>

      {data.locked > 0n && (
        <p className="font-dm-mono text-[10px] text-[#5A5A5A] leading-relaxed mb-4">
          Locked ASE becomes withdrawable once voting on that proposal ends.
        </p>
      )}

      {open && data.withdrawable > 0n && (
        <button
          type="button"
          onClick={() => run('withdraw', 'withdraw', [], `Withdrew ${fmtAse(data.withdrawable)} ASE.`)}
          disabled={!!busy}
          className="w-full md:w-auto md:px-6 py-2.5 mb-4 font-dm-mono text-[11px] tracking-[0.1em] uppercase border border-[#1A3A1A] bg-[#0A1408] text-[#4ADE80] hover:border-[#2A5A2A] transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
        >
          {busy === 'withdraw' ? 'Waiting for confirmation...' : `Withdraw ${fmtAse(data.withdrawable)} ASE`}
        </button>
      )}

      {open && claimable.length > 0 && (
        <div className="space-y-2 mb-2">
          {claimable.map((p) => (
            <div key={p.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border border-[#1F1F1F] bg-[#050505] px-3 py-2.5">
              <span className="font-dm-mono text-[11px] text-[#BABABA] min-w-0 truncate">
                Bond for{' '}
                <Link href={`/governance/${p.id}`} className="text-[#A6A6FF] hover:text-white">
                  #{p.id}
                </Link>{' '}
                ({fmtAse(p.bond || '0')} ASE)
              </span>
              <button
                type="button"
                onClick={() => run(`bond:${p.id}`, 'claimBond', [Number(p.id)], `Bond for proposal #${p.id} claimed.`)}
                disabled={!!busy}
                className="flex-shrink-0 px-4 py-2 font-dm-mono text-[10px] tracking-[0.1em] uppercase border border-[#2A2A2A] bg-[#1A1A1A] text-[#BABABA] hover:text-white transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                {busy === `bond:${p.id}` ? 'Waiting...' : 'Claim bond'}
              </button>
            </div>
          ))}
        </div>
      )}

      {msg && (
        <div className="mt-2">
          <TxResult result={msg} />
        </div>
      )}
    </div>
  );
}

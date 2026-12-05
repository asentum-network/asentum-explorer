// asentum-explorer · "Get your @name": search a native @username, see if it
// is free, its exact fee and why not when it is not, register it with the
// Asentum extension or the Telegram wallet, and pick a primary name.
//
// Before the names flag day the page counts down to the activation block
// from the live height, and nothing can be sent. Every action re-reads the
// chain first (resolve at action time): availability right before
// register, ownership right before setPrimary.
//
// milkie · 2026

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useWallet, useAsentum } from '@asentum/connect';
import { AtSign, Check, X, Loader2, AlertTriangle, Clock3 } from 'lucide-react';
import Layout from '@/components/Layout';
import { getBlockNumber, getBlockByNumber } from '@/lib/rpc';
import { formatAddress, addressPath, scrubAddresses, toAse1, toHexAddress, shortHash, relativeTime } from '@/lib/format';
import { checkName, nameFeeWei, NAME_FEES_ASE, NAME_REGISTRY_ASE1, NAME_CAP_PER_WINDOW } from '@/lib/names.mjs';
import { useNamesStatus, registryView, forgetPrimaryName } from '@/lib/names-client';
import { sendGovTx, fmtAse, txPath } from '@/lib/governance-client';

const card = 'border border-[#EFEDE8] bg-white rounded-[24px]';
const label = 'text-[12px] uppercase tracking-[0.06em] text-[#6A6A66] font-bold';

function fmtDuration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return 'any moment now';
  const m = Math.round(ms / 60000);
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  const mm = m % 60;
  if (d > 0) return `about ${d}d ${h}h`;
  if (h > 0) return `about ${h}h ${mm}m`;
  return `about ${Math.max(1, mm)}m`;
}

// Live height, plus the recent average block time for the countdown.
function useHeight(pollMs = 6000) {
  const [height, setHeight] = useState(null);
  const [blockMs, setBlockMs] = useState(null);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try { const h = await getBlockNumber(); if (alive) setHeight(h); } catch { /* keep the last */ }
    };
    load();
    const iv = setInterval(load, pollMs);
    (async () => {
      try {
        const head = await getBlockNumber();
        const span = 600;
        const [a, b] = await Promise.all([getBlockByNumber(head, false), getBlockByNumber(Math.max(1, head - span), false)]);
        const ta = parseInt(a?.timestamp, 16);
        const tb = parseInt(b?.timestamp, 16);
        if (alive && ta > tb) {
          const ms = (ta - tb) / span;
          // The node gives ms timestamps; treat small values as seconds.
          setBlockMs(ms < 100 ? ms * 1000 : ms);
        }
      } catch { /* no estimate */ }
    })();
    return () => { alive = false; clearInterval(iv); };
  }, [pollMs]);
  return { height, blockMs };
}

function Countdown({ status, height, blockMs }) {
  const at = status?.activatesAt;
  const left = at != null && height != null ? Math.max(0, at - height) : null;
  const eta = left != null && blockMs ? new Date(Date.now() + left * blockMs) : null;
  return (
    <div className={`${card} p-5 mb-6`}>
      <div className="flex items-center gap-2 mb-3">
        <Clock3 className="w-4 h-4 text-[#C4622D]" />
        <p className="fig font-bold text-[#323232] text-[15px]">@names go live at block {at != null ? Number(at).toLocaleString() : '-'}</p>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <p className={label}>Current block</p>
          <p className="fig text-[22px] font-bold tabular-nums text-[#323232]">{height != null ? height.toLocaleString() : '-'}</p>
        </div>
        <div>
          <p className={label}>Blocks to go</p>
          <p className="fig text-[22px] font-bold tabular-nums text-[#C4622D]">{left != null ? left.toLocaleString() : '-'}</p>
        </div>
        <div>
          <p className={label}>Estimated</p>
          <p className="fig text-[16px] font-bold text-[#323232] mt-1">{eta ? fmtDuration(eta - Date.now()) : '-'}</p>
          {eta && <p className="text-[14px] text-[#8E8E88] leading-relaxed font-medium">{eta.toISOString().replace('T', ' ').slice(0, 16)} UTC, from the recent block time</p>}
        </div>
      </div>
      {status?.supported === false && (
        <p className="text-[13px] text-[#6A6A66] mt-4 leading-relaxed font-medium">
          The node behind this explorer does not serve names yet (it needs release 0.9.0). Everything here switches on once it does.
        </p>
      )}
      <p className="text-[13px] text-[#6A6A66] mt-4 leading-relaxed font-medium">
        You can check names now. Registering opens at the activation block.
      </p>
    </div>
  );
}

function FeeTable() {
  return (
    <div className={`${card} p-5`}>
      <p className={`${label} mb-3`}>Fees (one time, testnet: no expiry)</p>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {[['3 characters', NAME_FEES_ASE[3]], ['4 characters', NAME_FEES_ASE[4]], ['5 characters', NAME_FEES_ASE[5]], ['6 to 24', NAME_FEES_ASE.long]].map(([k, v]) => (
          <div key={k} className="bg-[#F3F5F9] px-4 py-3 rounded-[16px]">
            <p className="text-[14px] text-[#6A6A66] leading-relaxed font-medium">{k}</p>
            <p className="fig font-bold text-[#323232] text-[16px] tabular-nums">{v} ASE</p>
          </div>
        ))}
      </div>
      <ul className="text-[13px] text-[#6A6A66] mt-4 space-y-1 list-disc pl-4 leading-relaxed font-medium">
        <li>3 to 24 characters: a to z, 0 to 9 and hyphens. No hyphen at the start or end, no double hyphen.</li>
        <li>Half of each fee is burned and half goes to the treasury.</li>
        <li>A name points to your address. Your address stays your account; wallets show both before you sign.</li>
        <li>Your first name becomes your primary name: the one shown next to your address.</li>
        <li>Up to {NAME_CAP_PER_WINDOW} registrations per address per day (43,200 blocks).</li>
        <li>Testnet names do not carry over to mainnet.</li>
      </ul>
      <p className="text-[14px] text-[#8E8E88] mt-3 leading-relaxed font-medium">
        Registry contract: <Link href={addressPath(NAME_REGISTRY_ASE1)} className="text-[#4949DF] hover:text-[#4949DF]">{NAME_REGISTRY_ASE1}</Link>
      </p>
    </div>
  );
}

export default function NamesPage() {
  const router = useRouter();
  const status = useNamesStatus(30_000);
  const active = status?.active === true;
  const { height, blockMs } = useHeight();
  const { address, connected, openConnect } = useWallet();
  const client = useAsentum();
  const myHex = address ? toHexAddress(formatAddress(address)) : null;
  const myAse1 = address ? toAse1(address) : null;

  const [q, setQ] = useState('');
  const [avail, setAvail] = useState(null); // { name, available, reason, fee } from the chain
  const [checking, setChecking] = useState(false);
  const [checkErr, setCheckErr] = useState(null);
  const [busy, setBusy] = useState(null); // 'register' | 'primary:<name>'
  const [txMsg, setTxMsg] = useState(null); // { ok, text, txHash }
  const [mine, setMine] = useState(null); // indexer /names/address
  const [livePrimary, setLivePrimary] = useState(undefined);
  const [cap, setCap] = useState(null);
  const [refresh, setRefresh] = useState(0);

  // ?name= prefills the search (links from /name/<name>).
  useEffect(() => {
    const n = router.query.name;
    if (typeof n === 'string' && n && !q) setQ(n.slice(0, 30));
  }, [router.query.name]); // eslint-disable-line react-hooks/exhaustive-deps

  const local = useMemo(() => (q.trim() ? checkName(q) : null), [q]);

  // Availability from the chain, debounced.
  useEffect(() => {
    setAvail(null);
    setCheckErr(null);
    if (!local?.ok || !active) { setChecking(false); return undefined; }
    let cancelled = false;
    setChecking(true);
    const t = setTimeout(async () => {
      try {
        const r = await registryView('isAvailable', [local.name]);
        if (!cancelled) setAvail(r && typeof r === 'object' ? r : null);
      } catch (err) {
        if (!cancelled) setCheckErr(err.message);
      } finally {
        if (!cancelled) setChecking(false);
      }
    }, 300);
    return () => { cancelled = true; clearTimeout(t); };
  }, [local?.ok, local?.name, active, refresh]); // eslint-disable-line react-hooks/exhaustive-deps

  // The connected wallet's names, primary name and registration cap.
  useEffect(() => {
    setMine(null);
    setLivePrimary(undefined);
    setCap(null);
    if (!active || !myHex) return undefined;
    let cancelled = false;
    fetch(`/api/indexer/names/address/${myHex}`)
      .then(async (r) => { if (r.ok) { const j = await r.json(); if (!cancelled) setMine(j); } })
      .catch(() => {});
    registryView('primaryOf', [myHex]).then((p) => { if (!cancelled) setLivePrimary(typeof p === 'string' ? p : null); }).catch(() => {});
    registryView('capOf', [myHex]).then((c) => { if (!cancelled) setCap(c && typeof c === 'object' ? c : null); }).catch(() => {});
    return () => { cancelled = true; };
  }, [active, myHex, refresh]);

  const feeWei = useMemo(() => {
    if (avail?.fee && /^\d+$/.test(String(avail.fee))) return BigInt(avail.fee);
    return local?.ok ? nameFeeWei(local.name) : null;
  }, [avail, local]);

  const fail = (err) => {
    setTxMsg({ ok: false, text: scrubAddresses(err?.message || String(err)), txHash: err?.txHash || null });
  };

  const register = useCallback(async () => {
    if (!local?.ok || !active) return;
    if (!connected) { openConnect(); return; }
    setBusy('register');
    setTxMsg(null);
    try {
      // Resolve at action time: the chain's answer now, not the one on screen.
      const now = await registryView('isAvailable', [local.name]);
      if (!now?.available) throw new Error(now?.reason === 'taken' ? `@${local.name} was just taken.` : now?.reason === 'reserved' ? `@${local.name} is reserved.` : `@${local.name} cannot be registered: ${now?.reason || 'unknown reason'}.`);
      const fee = /^\d+$/.test(String(now.fee)) ? BigInt(now.fee) : nameFeeWei(local.name);
      const { txHash } = await sendGovTx({ client, from: address, method: 'register', args: [local.name], value: fee, to: NAME_REGISTRY_ASE1, gasLimit: 300000 });
      setTxMsg({ ok: true, text: `@${local.name} is yours.`, txHash });
      forgetPrimaryName(address);
      setRefresh((x) => x + 1);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  }, [local, active, connected, openConnect, client, address]);

  const makePrimary = useCallback(async (name) => {
    if (!connected || !myHex) { openConnect(); return; }
    setBusy(`primary:${name}`);
    setTxMsg(null);
    try {
      const rec = await registryView('get', [name]);
      if (!rec || String(rec.owner).toLowerCase() !== myHex) throw new Error(`Your wallet does not own @${name} (any more).`);
      const { txHash } = await sendGovTx({ client, from: address, method: 'setPrimary', args: [name], value: 0n, to: NAME_REGISTRY_ASE1 });
      setTxMsg({ ok: true, text: `@${name} is now your primary name.`, txHash });
      forgetPrimaryName(address);
      setRefresh((x) => x + 1);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  }, [connected, myHex, openConnect, client, address]);

  const myNames = Array.isArray(mine?.names) ? mine.names : [];
  const primary = livePrimary !== undefined ? livePrimary : mine?.primary ?? null;
  const capFull = cap && Number(cap.used) >= Number(cap.limit);

  return (
    <Layout title="Get your @name" description="Register a native @username on Asentum.">
      <section className="px-[6%] py-8 md:py-10">
        <div className="max-w-4xl mx-auto">
          <div className="text-center pt-6 md:pt-10">
            <h1 className="fig text-[46px] sm:text-[64px] md:text-[88px] font-semibold leading-none tracking-[-0.02em] text-[#323232]">
              <span className="text-[#6A6A6A]">Get your</span> @name.
            </h1>
            <p className="mx-auto mt-6 max-w-[620px] text-[17px] md:text-[20px] font-medium text-[#6A6A66]">
              Native usernames on Asentum. Send to @name instead of a 42-character address: every wallet and app reads the same registry on chain.
            </p>
          </div>
        </div>
      </section>

      <section className="px-[6%] py-6 md:py-8">
        <div className="max-w-4xl mx-auto">
          {status && !active && <Countdown status={status} height={height} blockMs={blockMs} />}

          {/* Search */}
          <div className={`${card} p-5 mb-6`}>
            <p className={`${label} mb-2`}>Search a name</p>
            <div className="flex items-center border border-[rgba(50,50,50,0.12)] focus-within:border-[#4949DF]/50 bg-white rounded-full overflow-hidden shadow-[0_8px_24px_rgba(0,0,0,0.06)]">
              <span className="pl-6 fig text-[20px] font-semibold text-[#4949DF]">@</span>
              <input
                type="text"
                value={q}
                onChange={(e) => { setQ(e.target.value.slice(0, 30)); setTxMsg(null); }}
                placeholder="yourname"
                spellCheck="false"
                autoComplete="off"
                autoCapitalize="off"
                className="flex-1 min-w-0 px-2 h-[60px] bg-transparent outline-none text-[18px] font-medium text-[#323232] placeholder-[#9A9A96]"
              />
              {checking && <Loader2 className="w-4 h-4 mr-3 text-[#8E8E88] animate-spin" />}
            </div>

            {local && !local.ok && (
              <p className="text-[14px] text-[#C0504D] mt-3 flex items-center gap-2 leading-relaxed font-medium"><X className="w-3.5 h-3.5" /> {local.reason}</p>
            )}

            {local?.ok && (
              <div className="mt-4">
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="fig font-bold text-[#323232] text-[20px] break-all">@{local.name}</span>
                  {active && avail && (avail.available ? (
                    <span className="inline-flex items-center gap-1 text-[12px] px-2.5 py-1 text-[#29995C] bg-[#EEF8F1] font-bold rounded-full"><Check className="w-3 h-3" /> Available</span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-[12px] px-2.5 py-1 text-[#C0504D] bg-[#FBE9E8] font-bold rounded-full"><X className="w-3 h-3" /> {avail.reason === 'taken' ? 'Taken' : avail.reason === 'reserved' ? 'Reserved' : 'Not available'}</span>
                  ))}
                  {feeWei != null && (
                    <span className="font-dm-mono text-[12px] text-[#45453F]">Fee {fmtAse(feeWei)} ASE{local.name.length >= 6 ? '' : ` (${local.name.length}-character name)`}</span>
                  )}
                </div>

                {active && avail && !avail.available && (
                  <p className="text-[13px] text-[#6A6A66] mt-2 leading-relaxed font-medium">
                    {avail.reason === 'taken' ? (
                      <>Someone owns it. <Link href={`/name/${local.name}`} className="text-[#4949DF] hover:text-[#4949DF]">See @{local.name}</Link></>
                    ) : avail.reason === 'reserved' ? (
                      'Reserved names can only be released by the registrar.'
                    ) : (
                      scrubAddresses(String(avail.reason || ''))
                    )}
                  </p>
                )}
                {checkErr && <p className="text-[13px] text-[#C4622D] mt-2 leading-relaxed font-medium">{scrubAddresses(checkErr)}</p>}

                {active && avail?.available && (
                  <div className="mt-4 flex items-center gap-3 flex-wrap">
                    <button
                      type="button"
                      onClick={register}
                      disabled={!!busy || capFull}
                      className="inline-flex items-center gap-2 disabled:opacity-50 cursor-pointer rounded-full bg-[#4949DF] text-white hover:bg-[#3D3DC9] px-5 py-3 text-[15px] font-bold transition-colors"
                    >
                      {busy === 'register' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      {!connected ? 'Connect wallet to register' : `Register @${local.name} for ${fmtAse(feeWei)} ASE`}
                    </button>
                    {busy === 'register' && <span className="font-dm-mono text-[11px] text-[#6A6A66]">Approve it in your wallet, then wait for the block.</span>}
                    {capFull && <span className="font-dm-mono text-[11px] text-[#C4622D]">Daily limit reached ({cap.used} of {cap.limit}). It resets at block {Number(cap.windowEndsAt).toLocaleString()}.</span>}
                  </div>
                )}
                {!active && (
                  <p className="text-[13px] text-[#6A6A66] mt-3 leading-relaxed font-medium">Availability is checked on chain once names are live.</p>
                )}
              </div>
            )}

            {txMsg && (
              <div className={`mt-4 px-3 py-2 border font-dm-mono text-[12px] ${txMsg.ok ? 'border-[#CDEBD6] bg-[#EEF8F1] text-[#29995C]' : 'border-[#F0C6C4] bg-[#FBE9E8] text-[#C0504D]'}`}>
                {!txMsg.ok && <AlertTriangle className="w-3.5 h-3.5 inline mr-2 -mt-0.5" />}
                {txMsg.text}
                {txMsg.txHash && <> <Link href={txPath(txMsg.txHash)} className="underline hover:text-[#4949DF]">View transaction</Link></>}
              </div>
            )}
          </div>

          {/* The connected wallet's names */}
          {active && connected && (
            <div className={`${card} mb-6`}>
              <div className="px-5 py-3 border-b border-[#E8E6E1] flex items-center justify-between flex-wrap gap-2">
                <h2 className="fig font-bold text-[#323232] text-[14px]">Your names</h2>
                <span className="font-dm-mono text-[12px] text-[#6A6A66]">
                  <Link href={addressPath(myAse1)} className="text-[#4949DF] hover:text-[#4949DF]">{shortHash(myAse1 || '', 10, 6)}</Link>
                  {cap && <> · {cap.used} of {cap.limit} registrations used today</>}
                </span>
              </div>
              {mine == null ? (
                <p className="text-[14px] text-[#8E8E88] p-5 leading-relaxed font-medium">Loading…</p>
              ) : myNames.length === 0 ? (
                <p className="text-[14px] text-[#8E8E88] p-5 leading-relaxed font-medium">No names yet. Search one above.</p>
              ) : (
                <div className="divide-y divide-[#EFEDE8]">
                  {myNames.map((n) => (
                    <div key={n.name} className="px-5 py-3 flex items-center gap-3 flex-wrap">
                      <Link href={`/name/${n.name}`} className="fig font-bold text-[#6C5CE0] hover:text-[#4949DF] text-[15px]">@{n.name}</Link>
                      <span className="font-dm-mono text-[12px] text-[#8E8E88]">since block {Number(n.registeredBlock).toLocaleString()}{n.registeredAt ? `, ${relativeTime(n.registeredAt)}` : ''}</span>
                      <span className="ml-auto">
                        {primary === n.name ? (
                          <span className="text-[12px] px-2.5 py-1 text-[#29995C] bg-[#EEF8F1] font-bold rounded-full">Primary</span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => makePrimary(n.name)}
                            disabled={!!busy}
                            className="inline-flex items-center gap-1.5 text-[12px] uppercase tracking-[0.06em] px-2 py-1 border border-[#E8E6E1] text-[#55554F] hover:text-[#4949DF] hover:border-[#DCD9D3] disabled:opacity-50 cursor-pointer font-bold"
                          >
                            {busy === `primary:${n.name}` && <Loader2 className="w-3 h-3 animate-spin" />}
                            Set as primary
                          </button>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <p className="text-[14px] text-[#8E8E88] px-5 py-3 border-t border-[#EFEDE8] leading-relaxed font-medium">
                The list comes from the explorer index and can trail the chain by a few blocks.
              </p>
            </div>
          )}

          <FeeTable />
        </div>
      </section>
    </Layout>
  );
}

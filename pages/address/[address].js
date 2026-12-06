// asentum-explorer · Address detail page. Live balance / nonce / code
// pulled from RPC, paginated tx history pulled from the local indexer.
// Contract addresses also show on-chain JS source + cron/vault badges.
//
// milkie · 2026

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import Layout from '@/components/Layout';
import StatCard from '@/components/StatCard';
import TokenHoldings from '@/components/TokenHoldings';
import AddressTransfers from '@/components/AddressTransfers';
import AddressNfts from '@/components/AddressNfts';
import AddressHolders from '@/components/AddressHolders';
import AddressNames from '@/components/AddressNames';
import { NameBadge, NameLabel } from '@/components/NameTag';
import TokenProfilePanel from '@/components/TokenProfilePanel';
import { getBalance, getCode, getTxCount } from '@/lib/rpc';
import { formatAse, shortHash, relativeTime, formatAddress, toHexAddress, toAse1, addressPath, systemName, scrubAddresses, hexToUtf8Str } from '@/lib/format';
import { ChevronLeft, ChevronRight, AlertTriangle, Clock3, KeyRound, FileCode2, Images, Copy, Check } from 'lucide-react';

const PAGE_SIZE = 25;

// ase1 + first 4 … last 6, so a full address fits on one line on phones.
function midTrim(a) {
  if (!a) return '';
  const pre = a.startsWith('ase1') ? 4 : a.startsWith('0x') ? 2 : 0;
  return a.length > pre + 12 ? `${a.slice(0, pre + 4)}…${a.slice(-6)}` : a;
}

function Field({ label, children }) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-[200px_1fr] gap-1 md:gap-6 px-5 md:px-7 py-4 border-b border-[#EFEDE8] last:border-b-0">
      <p className="text-[15px] font-medium text-[#6A6A66] md:pt-0.5">{label}</p>
      <div className="font-dm-mono text-[13px] md:text-[14px] text-[#323232] break-all min-w-0">{children}</div>
    </div>
  );
}

export default function AddressDetail() {
  const router = useRouter();
  const { address } = router.query;
  const [balance, setBalance] = useState(null);
  const [code, setCode] = useState(null);
  const [nonce, setNonce] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [copied, setCopied] = useState(false);

  // Indexer-sourced tx history.
  const [stats, setStats] = useState(null);
  const [txs, setTxs] = useState(null);
  const [txsTotal, setTxsTotal] = useState(0);
  const [txsCapped, setTxsCapped] = useState(false);
  const [txsPage, setTxsPage] = useState(1);
  const [txsLoading, setTxsLoading] = useState(false);
  const [txsError, setTxsError] = useState(null);
  const [tab, setTab] = useState('txs');

  // Contract introspection (source, cron, vault).
  const [info, setInfo] = useState(null);
  // ARC-721 collection info when this contract is one (indexer).
  const [nftCollection, setNftCollection] = useState(null);
  // ARC-20 token info when this contract is one (indexer), for the Holders tab.
  const [tokenInfo, setTokenInfo] = useState(null);
  const [tokenChecked, setTokenChecked] = useState(false);
  const [showSource, setShowSource] = useState(false);

  // Indexer stores 0x hex; route param is ase1. Normalize for its queries.
  const hexAddr = typeof address === 'string' ? toHexAddress(address) : null;
  const canonical = typeof address === 'string' ? toAse1(address) : null;
  const invalid = typeof address === 'string' && !canonical;

  // Canonical URL is /address/<ase1>. Old 0x links (or mixed-case ase1) are
  // replaced in place so they still land on the right page.
  useEffect(() => {
    if (!router.isReady || typeof address !== 'string' || !canonical) return;
    if (address !== canonical) router.replace(`/address/${canonical}`, undefined, { shallow: false });
  }, [router, address, canonical]);

  useEffect(() => {
    if (!address || typeof address !== 'string') return;
    if (!hexAddr) { setLoading(false); setError('Not a valid address. Enter an ase1 address.'); return; }
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const [b, c, n] = await Promise.all([
          getBalance(hexAddr),
          getCode(hexAddr).catch(() => '0x'),
          getTxCount(hexAddr).catch(() => 0),
        ]);
        if (cancelled) return;
        setBalance(b);
        setCode(c);
        setNonce(n);
      } catch (err) {
        if (!cancelled) setError(err.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [address, hexAddr]);

  // Contract features (server-side: source via getCode, cron via registry).
  useEffect(() => {
    if (!hexAddr) return;
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch(`/api/contract-info?address=${hexAddr}`);
        if (!r.ok) return;
        const data = await r.json();
        if (!cancelled) setInfo(data);
      } catch {}
    })();
    return () => { cancelled = true; };
  }, [hexAddr]);

  // ?tab=nfts (or transfers, holders) opens that tab, so NFT links can land on it.
  useEffect(() => {
    const q = router.query.tab;
    if (q === 'nfts' || q === 'transfers' || q === 'txs' || q === 'holders') setTab(q);
  }, [router.query.tab]);

  // Is this contract an indexed ARC-721 collection? Only asked for contracts.
  const codeIsContract = !!code && code !== '0x' && code !== '0x0';
  useEffect(() => {
    setNftCollection(null);
    if (!hexAddr || !codeIsContract) return;
    let cancelled = false;
    fetch(`/api/indexer/nft/collection/${hexAddr}?size=1`)
      .then(async (r) => { if (!r.ok) return; const j = await r.json(); if (!cancelled) setNftCollection(j.collection || null); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [hexAddr, codeIsContract]);

  // 2026-11-07: is this contract an indexed ARC-20 token? The holders
  // endpoint answers 404 for anything else, so one small page of it is the
  // check and also carries the symbol and decimals.
  useEffect(() => {
    setTokenInfo(null);
    setTokenChecked(false);
    if (!hexAddr || code == null) return;
    if (!codeIsContract) { setTokenChecked(true); return; }
    let cancelled = false;
    fetch(`/api/indexer/token/${hexAddr}/holders?size=1`)
      .then(async (r) => { if (!r.ok) return; const j = await r.json(); if (!cancelled) setTokenInfo(j.token || null); })
      .catch(() => {})
      .finally(() => { if (!cancelled) setTokenChecked(true); });
    return () => { cancelled = true; };
  }, [hexAddr, code, codeIsContract]);

  // A ?tab=holders link to something that is not a token shows its transactions.
  useEffect(() => {
    if (tab === 'holders' && tokenChecked && !tokenInfo) setTab('txs');
  }, [tab, tokenChecked, tokenInfo]);

  // Load indexer-aggregated counts once per address.
  useEffect(() => {
    if (!hexAddr) return;
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch(`/api/indexer/address/${hexAddr}/stats`);
        if (!r.ok) return;
        const data = await r.json();
        if (!cancelled) setStats(data);
      } catch {}
    })();
    return () => { cancelled = true; };
  }, [hexAddr]);

  // Reload the tx table whenever the page index changes.
  useEffect(() => {
    if (!hexAddr) return;
    let cancelled = false;
    setTxsLoading(true);
    setTxsError(null);
    (async () => {
      try {
        const r = await fetch(`/api/indexer/address/${hexAddr}/txs?page=${txsPage}&size=${PAGE_SIZE}`);
        const data = await r.json();
        if (!r.ok) throw new Error(data.error || 'indexer error');
        if (cancelled) return;
        setTxs(data.rows || []);
        if (data.beyondLimit) { setTxs([]); return; }
        setTxsTotal(data.total || 0);
        setTxsCapped(!!data.totalCapped);
      } catch (err) {
        if (!cancelled) {
          setTxs(null);
          setTxsError(err.message);
        }
      } finally {
        if (!cancelled) setTxsLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [hexAddr, txsPage]);

  const isContract = !!code && code !== '0x' && code !== '0x0';
  const addrStr = typeof address === 'string' ? address : '';
  const displayAddr = canonical || '';
  const sysName = systemName(addrStr);
  // The indexer serves the newest 5,000 transactions of an address page by page.
  const totalPages = Math.min(Math.max(1, Math.ceil(txsTotal / PAGE_SIZE)), Math.floor(5000 / PAGE_SIZE) + 1);
  const source = info?.source || (isContract && code ? hexToUtf8Str(code) : null);
  const cron = info?.cron || null;
  const usesVault = !!info?.usesVault;

  const copyAddress = () => {
    if (typeof navigator === 'undefined' || !displayAddr) return;
    navigator.clipboard.writeText(displayAddr).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <Layout title={displayAddr ? `Address ${shortHash(displayAddr, 10, 6)}` : 'Address'}>
      <section className="px-[6%] py-10 md:py-14">
        <div className="w-full">
          <p className="text-[12px] uppercase tracking-[0.06em] text-[#6A6A66] mb-1 font-bold">
            {sysName || (isContract ? 'Contract' : 'Address')}
          </p>
          <div className="flex items-center gap-3 mb-4 min-w-0">
            <h1 className="fig text-[22px] md:text-[32px] font-semibold tracking-[-0.02em] text-[#323232] min-w-0 md:break-all" title={displayAddr || undefined}>
              {invalid ? 'Invalid address' : (
                <>
                  <span className="md:hidden whitespace-nowrap">{midTrim(displayAddr)}</span>
                  <span className="hidden md:inline">{displayAddr}</span>
                </>
              )}
            </h1>
            {!invalid && <button
              onClick={copyAddress}
              className={`ml-auto md:ml-0 shrink-0 inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-[14px] font-bold transition-colors ${copied ? 'bg-[#E6F7EB] text-[#29995C]' : 'bg-[#F3F5F9] text-[#323232] hover:bg-[#E9ECF4]'}`}
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copied' : 'Copy'}
            </button>}
          </div>
          <div className="flex flex-wrap gap-2 -mt-2 mb-4">
            {!invalid && <NameBadge addr={displayAddr} className="text-[13px] px-2 py-1" />}
          </div>

          {/* Capability badges (cron / vault), computed from on-chain state */}
          {isContract && (cron || usesVault) && (
            <div className="flex flex-wrap gap-2 mb-6">
              {cron && (
                <span className="inline-flex items-center gap-1.5 text-[12px] px-2.5 py-1 text-[#C4622D] bg-[#FDF3ED] font-bold rounded-full">
                  <Clock3 className="w-3 h-3" /> Cron · {cron.method}() every {Math.round(Number(cron.intervalMs) / 1000)}s
                </span>
              )}
              {usesVault && (
                <span className="inline-flex items-center gap-1.5 text-[12px] px-2.5 py-1 text-[#4949DF] bg-[#F1F0FF] font-bold rounded-full">
                  <KeyRound className="w-3 h-3" /> Reads Vault secrets
                </span>
              )}
            </div>
          )}

          {nftCollection && (
            <Link
              href={`/nft/${toAse1(nftCollection.address) || ''}`}
              className="flex items-center gap-2 mb-6 px-3 py-2 border border-[#DCD9F7] bg-[#F1F0FF] hover:border-[#4949DF] transition-colors w-fit"
            >
              <Images className="w-3.5 h-3.5 text-[#4949DF]" />
              <span className="font-dm-mono text-[11px] text-[#4949DF]">
                ARC-721 collection · {nftCollection.name || 'NFT'}{nftCollection.symbol ? ` (${nftCollection.symbol})` : ''} · {nftCollection.totalSupply ?? nftCollection.tokens} items · View collection
              </span>
            </Link>
          )}

          {isContract && <TokenProfilePanel addr={hexAddr} isToken={!!tokenInfo} />}

          {loading && <p className="text-[14px] text-[#8E8E88] leading-relaxed font-medium">Loading…</p>}
          {error && <p className="text-[14px] text-[#C0504D] mb-4 leading-relaxed font-medium">{scrubAddresses(error)}</p>}

          {!loading && !error && balance != null && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 mb-6">
                <StatCard label="Balance" value={`${formatAse(balance.toString())} ASE`} color="var(--x-29995C)" />
                <StatCard label="Nonce" value={nonce ?? 0} sub="outgoing tx count" />
                <StatCard label="Type" value={isContract ? 'Contract' : 'EOA'} color={isContract ? 'var(--x-4949DF)' : 'var(--x-323232)'} />
                <StatCard
                  label="Indexed txs"
                  value={stats ? (stats.capped ? `${Number(stats.total).toLocaleString()}+` : stats.sent + stats.received + stats.contractsCreated) : '-'}
                  sub={stats ? (stats.capped ? 'busy address, too many to split' : `${stats.sent} sent · ${stats.received} received`) : null}
                />
              </div>

              <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden mb-6">
                <Field label="Address"><span className="text-[#323232]">{displayAddr}</span></Field>
                <Field label="Balance (wei)">{balance.toString()}</Field>
                {isContract && (
                  <Field label="Code size">{Math.floor((code.length - 2) / 2).toLocaleString()} bytes</Field>
                )}
              </div>

              {/* Contract source: eth_getCode returns the readable JS on Asentum */}
              {isContract && source && (
                <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden mb-6">
                  <button
                    onClick={() => setShowSource((s) => !s)}
                    className="w-full px-4 py-3 border-b border-[#E8E6E1] flex items-center justify-between hover:bg-[#FAFAF8]"
                  >
                    <h2 className="fig font-bold text-[#323232] text-[14px] flex items-center gap-2">
                      <FileCode2 className="w-4 h-4 text-[#4949DF]" /> Source Code
                      <span className="font-dm-mono font-normal text-[12px] text-[#6A6A66]">· JavaScript · read directly from chain, no verification</span>
                    </h2>
                    <span className="text-[12px] uppercase tracking-[0.06em] text-[#4949DF] font-bold">{showSource ? 'Hide' : 'Show'}</span>
                  </button>
                  {showSource && (
                    <pre className="bg-[#F6F6F3] p-4 text-[11px] leading-[1.6] text-[#323232] overflow-x-auto whitespace-pre">
                      {source}
                    </pre>
                  )}
                </div>
              )}

              <AddressNames hexAddr={hexAddr} />

              <TokenHoldings hexAddr={hexAddr} />

              {/* Transactions sent/received, and value moved inside txs */}
              <div className="flex gap-1 mb-2">
                {[
                  { key: 'txs', label: 'Transactions' },
                  { key: 'transfers', label: 'Transfers' },
                  { key: 'nfts', label: 'NFTs' },
                  ...(tokenInfo ? [{ key: 'holders', label: 'Holders' }] : []),
                ].map((t) => (
                  <button
                    key={t.key}
                    onClick={() => setTab(t.key)}
                    className={`rounded-full text-[13px] font-bold px-4 py-2 border transition-colors ${tab === t.key ? 'border-[#4949DF] text-[#4949DF] bg-[#F1F0FF]' : 'border-[#E8E6E1] text-[#6A6A66] hover:text-[#4949DF]'}`}
                  >
                    {t.label}
                  </button>
                ))}
                <span className="font-dm-mono text-[12px] text-[#8E8E88] self-center ml-2 hidden md:inline">
                  {tab === 'transfers' ? 'ASE and tokens moved inside transactions, like swap payouts' : tab === 'nfts' ? 'ARC-721 NFTs this address holds, and its NFT transfers' : tab === 'holders' ? `Addresses holding ${tokenInfo?.symbol || 'this token'}, by balance` : 'Transactions this address sent or received'}
                </span>
              </div>

              {tab === 'transfers' && (
                <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden">
                  <AddressTransfers hexAddr={hexAddr} />
                </div>
              )}

              {tab === 'nfts' && (
                <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden">
                  <AddressNfts hexAddr={hexAddr} />
                </div>
              )}

              {tab === 'holders' && tokenInfo && (
                <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden">
                  <AddressHolders hexAddr={hexAddr} />
                </div>
              )}

              {/* Tx history (indexer) */}
              {tab === 'txs' && (
              <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden">
                <div className="px-5 py-4 border-b border-[#E8E6E1] flex items-center justify-between flex-wrap gap-3">
                  <h2 className="fig font-bold text-[#323232] text-[14px]">
                    Transactions {txsTotal > 0 && <span className="text-[#6A6A66] font-normal text-[12px] ml-1">({txsTotal.toLocaleString()}{txsCapped ? '+' : ''})</span>}
                  </h2>
                  {totalPages > 1 && (
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => setTxsPage((p) => Math.max(1, p - 1))}
                        disabled={txsPage <= 1 || txsLoading}
                        className="rounded-full bg-[#F3F5F9] hover:bg-[#E9ECF4] px-3.5 py-2 disabled:opacity-40 disabled:cursor-not-allowed text-[13px] font-bold text-[#323232] flex items-center gap-1 transition-colors"
                      >
                        <ChevronLeft className="w-3 h-3" /> Prev
                      </button>
                      <span className="text-[13px] font-semibold text-[#6A6A66] whitespace-nowrap">
                        Page {txsPage} of {totalPages}
                      </span>
                      <button
                        onClick={() => setTxsPage((p) => Math.min(totalPages, p + 1))}
                        disabled={txsPage >= totalPages || txsLoading}
                        className="rounded-full bg-[#F3F5F9] hover:bg-[#E9ECF4] px-3.5 py-2 disabled:opacity-40 disabled:cursor-not-allowed text-[13px] font-bold text-[#323232] flex items-center gap-1 transition-colors"
                      >
                        Next <ChevronRight className="w-3 h-3" />
                      </button>
                    </div>
                  )}
                </div>

                {txsError && (
                  <div className="p-4 flex items-start gap-3">
                    <AlertTriangle className="w-4 h-4 text-[#C4622D] mt-0.5" />
                    <div className="text-[13px] text-[#C4622D] leading-relaxed font-medium">
                      Indexer unreachable. Tx history is unavailable until the indexer is running.
                      <div className="text-[#6A6A66] mt-1">{scrubAddresses(txsError)}</div>
                    </div>
                  </div>
                )}

                {!txsError && txsLoading && txs == null && (
                  <p className="text-[14px] text-[#8E8E88] p-4 leading-relaxed font-medium">Loading…</p>
                )}

                {!txsError && txs && txs.length === 0 && (
                  <p className="text-[14px] text-[#8E8E88] p-4 leading-relaxed font-medium">No transactions found for this address.</p>
                )}

                {!txsError && txs && txs.length > 0 && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-[14px]">
                      <thead className="bg-[#F3F5F9]/70">
                        <tr>
                          <th className="text-left px-4 md:px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold">Hash</th>
                          <th className="text-left px-4 md:px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold hidden md:table-cell">Method</th>
                          <th className="text-left px-4 md:px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold hidden md:table-cell">Block</th>
                          <th className="text-left px-4 md:px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold hidden md:table-cell">Age</th>
                          <th className="text-left px-4 md:px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold hidden md:table-cell">Role</th>
                          <th className="text-left px-4 md:px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold hidden md:table-cell">Counterparty</th>
                          <th className="text-right px-4 md:px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold hidden md:table-cell">Value</th>
                          <th className="text-right px-4 md:px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {txs.map((tx) => {
                          const isFrom = tx.role === 'from';
                          const counterparty = isFrom ? tx.to_addr : tx.from_addr;
                          return (
                            <tr key={tx.hash + tx.role} className="border-b border-[#EFEDE8] hover:bg-[#FAFAF8] last:border-b-0">
                              <td className="px-4 md:px-5 py-3.5">
                                <Link href={`/tx/${tx.hash}`} className="font-dm-mono text-[#4949DF] hover:underline whitespace-nowrap">
                                  <span className="md:hidden">{shortHash(tx.hash, 6, 6)}</span>
                                  <span className="hidden md:inline">{shortHash(tx.hash, 8, 6)}</span>
                                </Link>
                              </td>
                              <td className="px-4 md:px-5 py-3.5 hidden md:table-cell">
                                {tx.method ? (
                                  <span
                                    title={tx.method}
                                    className="inline-block max-w-[150px] truncate align-middle font-dm-mono text-[12px] px-2.5 py-1 rounded-full text-[#45453F] bg-[#F3F5F9]"
                                  >
                                    {tx.method}
                                  </span>
                                ) : (
                                  <span className="text-[#8E8E88]">-</span>
                                )}
                              </td>
                              <td className="px-4 md:px-5 py-3.5 hidden md:table-cell">
                                <Link href={`/block/${tx.block_number}`} className="font-dm-mono text-[#4949DF] hover:text-[#4949DF] tabular-nums">
                                  #{tx.block_number.toLocaleString()}
                                </Link>
                              </td>
                              <td className="px-4 md:px-5 py-3.5 hidden md:table-cell font-dm-mono text-[#55554F]">{relativeTime(tx.timestamp)}</td>
                              <td className="px-4 md:px-5 py-3.5 hidden md:table-cell">
                                <span
                                  className="inline-block text-[12px] px-2.5 py-1 font-bold rounded-full"
                                  style={
                                    tx.role === 'from'
                                      ? { color: 'var(--x-C4622D)', backgroundColor: 'var(--x-FDF3ED)' }
                                      : tx.role === 'created'
                                      ? { color: 'var(--x-4949DF)', backgroundColor: 'var(--x-F1F0FF)' }
                                      : { color: 'var(--x-29995C)', backgroundColor: 'var(--x-EEF8F1)' }
                                  }
                                >
                                  {tx.role === 'from' ? 'Sent' : tx.role === 'created' ? 'Deploy' : 'Received'}
                                </span>
                              </td>
                              <td className="px-4 md:px-5 py-3.5 hidden md:table-cell">
                                {counterparty ? (
                                  <Link href={addressPath(counterparty)} className="font-dm-mono text-[#4949DF] hover:text-[#4949DF]">
                                    <NameLabel addr={counterparty}>{shortHash(formatAddress(counterparty), 10, 6)}</NameLabel>
                                  </Link>
                                ) : tx.contract_created ? (
                                  <Link href={addressPath(tx.contract_created)} className="font-dm-mono text-[#4949DF] hover:text-[#4949DF]">
                                    {shortHash(formatAddress(tx.contract_created), 10, 6)} <span className="text-[#8E8E88]">(new)</span>
                                  </Link>
                                ) : (
                                  <span className="text-[#8E8E88]">-</span>
                                )}
                              </td>
                              <td className="px-4 md:px-5 py-3.5 hidden md:table-cell text-right font-dm-mono text-[#29995C] tabular-nums">
                                {formatAse(tx.value)} ASE
                              </td>
                              <td className="px-4 md:px-5 py-3.5 text-right">
                                {tx.status === 1 ? (
                                  <span className="inline-block rounded-full bg-[#E6F7EB] px-2.5 py-1 text-[12px] font-bold text-[#29995C] whitespace-nowrap">Success</span>
                                ) : tx.status === 0 ? (
                                  <span className="inline-block rounded-full bg-[#FBE9E8] px-2.5 py-1 text-[12px] font-bold text-[#C0504D] whitespace-nowrap">Reverted</span>
                                ) : (
                                  <span className="text-[#8E8E88] text-[12px]">-</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
              )}
            </>
          )}
        </div>
      </section>
    </Layout>
  );
}

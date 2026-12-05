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
import { ChevronLeft, ChevronRight, AlertTriangle, Clock3, KeyRound, FileCode2, Images } from 'lucide-react';

const PAGE_SIZE = 25;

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
        setTxsTotal(data.total || 0);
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
  const totalPages = Math.max(1, Math.ceil(txsTotal / PAGE_SIZE));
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
          <div className="flex items-center flex-wrap gap-3 mb-4">
            <h1 className="fig text-[24px] md:text-[32px] font-semibold tracking-[-0.02em] text-[#323232] break-all">{invalid ? 'Invalid address' : displayAddr}</h1>
            {!invalid && <button
              onClick={copyAddress}
              className="disabled:opacity-50 rounded-full bg-[#F3F5F9] text-[#323232] hover:bg-[#E9ECF4] px-5 py-3 text-[15px] font-bold transition-colors"
              style={{
                color: copied ? '#29995C' : '#4F4F4A',
                backgroundColor: copied ? '#EEF8F1' : '#EFEDE8',
                border: `1px solid ${copied ? '#CDEBD6' : '#DCD9D3'}`,
              }}
            >
              {copied ? '✓ Copied' : 'Copy'}
            </button>}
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
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-6">
                <StatCard label="Balance" value={`${formatAse(balance.toString())} ASE`} color="#29995C" />
                <StatCard label="Nonce" value={nonce ?? 0} sub="outgoing tx count" />
                <StatCard label="Type" value={isContract ? 'Contract' : 'EOA'} color={isContract ? '#4949DF' : '#323232'} />
                <StatCard
                  label="Indexed txs"
                  value={stats ? (stats.sent + stats.received + stats.contractsCreated) : '-'}
                  sub={stats ? `${stats.sent} sent · ${stats.received} received` : null}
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
                    Transactions {txsTotal > 0 && <span className="text-[#6A6A66] font-normal text-[12px] ml-1">({txsTotal.toLocaleString()})</span>}
                  </h2>
                  {totalPages > 1 && (
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => setTxsPage((p) => Math.max(1, p - 1))}
                        disabled={txsPage <= 1 || txsLoading}
                        className="px-2 py-1 border border-[#E8E6E1] hover:border-[#DCD9D3] disabled:opacity-40 disabled:cursor-not-allowed font-dm-mono text-[12px] text-[#55554F] flex items-center gap-1"
                      >
                        <ChevronLeft className="w-3 h-3" /> Prev
                      </button>
                      <span className="font-dm-mono text-[12px] text-[#6A6A66]">
                        Page {txsPage} of {totalPages}
                      </span>
                      <button
                        onClick={() => setTxsPage((p) => Math.min(totalPages, p + 1))}
                        disabled={txsPage >= totalPages || txsLoading}
                        className="px-2 py-1 border border-[#E8E6E1] hover:border-[#DCD9D3] disabled:opacity-40 disabled:cursor-not-allowed font-dm-mono text-[12px] text-[#55554F] flex items-center gap-1"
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
                          <th className="text-left px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold">Hash</th>
                          <th className="text-left px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold">Method</th>
                          <th className="text-left px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold">Block</th>
                          <th className="text-left px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold">Age</th>
                          <th className="text-left px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold">Role</th>
                          <th className="text-left px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold">Counterparty</th>
                          <th className="text-right px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold">Value</th>
                          <th className="text-right px-5 py-4 text-[12px] uppercase tracking-[0.08em] text-[#6A6A66] font-semibold">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {txs.map((tx) => {
                          const isFrom = tx.role === 'from';
                          const counterparty = isFrom ? tx.to_addr : tx.from_addr;
                          return (
                            <tr key={tx.hash + tx.role} className="border-b border-[#EFEDE8] hover:bg-[#FAFAF8] last:border-b-0">
                              <td className="px-4 py-2">
                                <Link href={`/tx/${tx.hash}`} className="font-dm-mono text-[#4949DF] hover:text-[#4949DF]">
                                  {shortHash(tx.hash, 8, 6)}
                                </Link>
                              </td>
                              <td className="px-4 py-2">
                                {tx.method ? (
                                  <span
                                    title={tx.method}
                                    className="inline-block max-w-[150px] truncate align-middle font-dm-mono text-[12px] px-1.5 py-0.5 text-[#45453F] bg-[#F3F5F9] border border-[#E2DFD9]"
                                  >
                                    {tx.method}
                                  </span>
                                ) : (
                                  <span className="text-[#8E8E88]">-</span>
                                )}
                              </td>
                              <td className="px-4 py-2">
                                <Link href={`/block/${tx.block_number}`} className="font-dm-mono text-[#4949DF] hover:text-[#4949DF] tabular-nums">
                                  #{tx.block_number.toLocaleString()}
                                </Link>
                              </td>
                              <td className="px-4 py-2 font-dm-mono text-[#55554F]">{relativeTime(tx.timestamp)}</td>
                              <td className="px-4 py-2">
                                <span
                                  className="inline-block text-[12px] px-2.5 py-1 font-bold rounded-full"
                                  style={
                                    tx.role === 'from'
                                      ? { color: '#C4622D', backgroundColor: '#FDF3ED', border: '1px solid #F5D3BE' }
                                      : tx.role === 'created'
                                      ? { color: '#4949DF', backgroundColor: '#F1F0FF', border: '1px solid #DCD9F7' }
                                      : { color: '#29995C', backgroundColor: '#EEF8F1', border: '1px solid #CDEBD6' }
                                  }
                                >
                                  {tx.role === 'from' ? 'Sent' : tx.role === 'created' ? 'Deploy' : 'Received'}
                                </span>
                              </td>
                              <td className="px-4 py-2">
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
                              <td className="px-4 py-2 text-right font-dm-mono text-[#29995C] tabular-nums">
                                {formatAse(tx.value)} ASE
                              </td>
                              <td className="px-4 py-2 text-right">
                                {tx.status === 1 ? (
                                  <span className="font-dm-mono text-[#29995C] text-[12px]">OK</span>
                                ) : tx.status === 0 ? (
                                  <span className="font-dm-mono text-[#C0504D] text-[12px]">REVERT</span>
                                ) : (
                                  <span className="font-dm-mono text-[#6A6A66] text-[12px]">-</span>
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

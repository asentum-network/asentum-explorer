// asentum-explorer · Transaction detail page. Fetches the tx body, its
// receipt, and the parent block in parallel; renders status, value, gas,
// input data, and any emitted logs.
//
// milkie · 2026

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import Layout from '@/components/Layout';
import { getTx, getReceipt, getBlockByNumber } from '@/lib/rpc';
import { hexToNumber, hexToBigInt, formatAse, formatGwei, shortHash, relativeTime, absTime, formatAddress, addressPath, systemName, ase1ifyDeep, scrubAddresses, hexToAse1 } from '@/lib/format';
import { CheckCircle2, XCircle, Clock, ArrowRight, Copy, Check } from 'lucide-react';
import { eventName, formatUnits } from '@/lib/transfers.mjs';
import { NftTransferLine } from '@/components/NftUi';
import { NameBadge, NameLabel } from '@/components/NameTag';
import { TokenLogo, TokenCheck } from '@/components/TokenMark';

function Field({ label, children }) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-[200px_1fr] gap-1 md:gap-6 px-5 md:px-7 py-4 border-b border-[#EFEDE8] last:border-b-0">
      <p className="text-[15px] font-medium text-[#6A6A66] md:pt-0.5">{label}</p>
      <div className="font-dm-mono text-[13px] md:text-[14px] text-[#323232] break-all min-w-0">{children}</div>
    </div>
  );
}

// Asentum contract calls carry their payload as UTF-8 JSON in the tx input
// (e.g. {"method":"updateMarket","args":[...]}), not ABI-encoded bytes, so
// anyone can read a call without uploading an ABI. Decode hex -> UTF-8 -> JSON.
function hexToUtf8(hex) {
  const clean = hex && hex.startsWith('0x') ? hex.slice(2) : hex || '';
  if (clean.length % 2 !== 0) return null;
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(clean.substr(i * 2, 2), 16);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return null; }
}

function InputData({ input }) {
  const text = hexToUtf8(input);
  let parsed = null;
  if (text) { try { parsed = JSON.parse(text); } catch { parsed = null; } }
  const modes = [parsed && 'Decoded', text && 'UTF-8', 'Hex'].filter(Boolean);
  const [mode, setMode] = useState(parsed ? 'Decoded' : text ? 'UTF-8' : 'Hex');
  const paneClass = 'bg-[#F6F6F3] border border-[#E8E6E1] p-3 text-[10px] text-[#55554F] overflow-x-auto whitespace-pre-wrap break-all';
  return (
    <div>
      <div className="flex gap-1 mb-2">
        {modes.map((m) => (
          <button
            key={m}
            onClick={() => setMode(m)}
            className={`text-[12px] uppercase tracking-[0.06em] px-2 py-1 border transition-colors ${mode === m ? 'border-[#4949DF] text-[#4949DF]' : 'border-[#E8E6E1] text-[#6A6A66] hover:text-[#4949DF]'} font-bold`}
          >
            {m}
          </button>
        ))}
      </div>
      {mode === 'Decoded' && parsed && (
        <div className="bg-[#F6F6F3] border border-[#E8E6E1] p-3 rounded-[16px]">
          {parsed.method != null && (
            <div className="text-[13px] mb-2 leading-relaxed font-medium">
              <span className="text-[#8E8E88]">method: </span>
              <span className="text-[#29995C]">{String(parsed.method)}</span>
            </div>
          )}
          <pre className="text-[10px] text-[#55554F] overflow-x-auto whitespace-pre-wrap break-all">
            {JSON.stringify(ase1ifyDeep(parsed.args !== undefined ? parsed.args : parsed), null, 2)}
          </pre>
        </div>
      )}
      {mode === 'UTF-8' && <pre className={paneClass}>{text ? scrubAddresses(text) : '(not valid UTF-8)'}</pre>}
      {mode === 'Hex' && <pre className={paneClass}>{input}</pre>}
    </div>
  );
}

// Address link shown in ase1 form, with the contract name for system
// contracts.
function AddrLink({ addr }) {
  const name = systemName(addr);
  return (
    <>
      <Link href={addressPath(addr)} className="text-[#4949DF] hover:text-[#4949DF] hover:underline">
        {name ? <>{name} <span className="text-[#6A6A66]">({formatAddress(addr)})</span></> : formatAddress(addr)}
      </Link>
      <NameBadge addr={addr} className="ml-2 align-middle" />
    </>
  );
}

// A 32-byte topic that is a left-padded 20-byte address is shown as ase1.
function topicDisplay(t, j) {
  if (j > 0 && typeof t === 'string' && /^0x0{24}[0-9a-fA-F]{40}$/.test(t) && !/^0x0{64}$/.test(t)) {
    const a = hexToAse1('0x' + t.slice(26));
    return <Link href={`/address/${a}`} className="text-[#4949DF] hover:text-[#4949DF] hover:underline">{a}</Link>;
  }
  return t;
}

// Value moved inside the tx: native ASE paid out by contracts and token
// transfers, read from the receipt's events by /api/tx-transfers. A swap's
// payout lives here, not in the top-level Value.
function TransfersPanel({ hash, receipt }) {
  const [state, setState] = useState({ loading: true, rows: null, error: null });
  const hasLogs = (receipt?.logs?.length || 0) > 0;
  useEffect(() => {
    if (!hash || !hasLogs) { setState({ loading: false, rows: [], error: null }); return; }
    let cancelled = false;
    setState({ loading: true, rows: null, error: null });
    fetch(`/api/tx-transfers?hash=${hash}`)
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
        if (!cancelled) setState({ loading: false, rows: j.transfers || [], error: null });
      })
      .catch((err) => { if (!cancelled) setState({ loading: false, rows: null, error: err.message }); });
    return () => { cancelled = true; };
  }, [hash, hasLogs]);

  if (!hasLogs) return null;
  const rows = state.rows || [];
  if (!state.loading && !state.error && rows.length === 0) return null;
  const native = rows.filter((r) => r.kind === 'native');
  const tokens = rows.filter((r) => r.kind === 'token');
  return (
    <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden mt-6">
      <div className="px-5 py-4 border-b border-[#E8E6E1] flex items-center justify-between flex-wrap gap-2">
        <h2 className="fig font-bold text-[#323232] text-[14px]">
          Transfers in this transaction {rows.length > 0 && <span className="text-[#6A6A66] font-normal text-[12px] ml-1">({rows.length})</span>}
        </h2>
        {rows.length > 0 && (
          <span className="font-dm-mono text-[12px] text-[#8E8E88]">
            {native.length} ASE payout{native.length === 1 ? '' : 's'} · {tokens.length} token transfer{tokens.length === 1 ? '' : 's'}
          </span>
        )}
      </div>
      {state.loading && <p className="text-[14px] text-[#8E8E88] p-4 leading-relaxed font-medium">Loading…</p>}
      {state.error && <p className="text-[13px] text-[#C4622D] p-4 leading-relaxed font-medium">Transfers are unavailable right now. The raw logs are below.</p>}
      {rows.length > 0 && (
        <div className="divide-y divide-[#EFEDE8]">
          {rows.map((t) => (
            <div key={t.logIndex} className="px-5 py-4 flex flex-col md:flex-row md:items-center gap-1 md:gap-3 text-[13px] leading-relaxed font-medium">
              <span
                className="inline-block w-fit text-[9px] tracking-[0.1em] uppercase px-1.5 py-0.5"
                style={t.kind === 'native'
                  ? { color: 'var(--x-29995C)', backgroundColor: 'var(--x-EEF8F1)', border: '1px solid #CDEBD6' }
                  : { color: 'var(--x-4949DF)', backgroundColor: 'var(--x-F1F0FF)', border: '1px solid #DCD9F7' }}
              >
                {t.kind === 'native' ? 'ASE' : 'Token'}
              </span>
              <span className="flex items-center gap-2 min-w-0 flex-wrap">
                <AddrShort addr={t.from} />
                <ArrowRight className="w-3 h-3 text-[#8E8E88] shrink-0" />
                <AddrShort addr={t.to} />
              </span>
              <span className="md:ml-auto tabular-nums text-[#323232]">
                {formatUnits(t.value, t.decimals ?? 18)}{' '}
                {t.kind === 'native' ? (
                  <span className="text-[#29995C]">ASE</span>
                ) : t.token ? (
                  <span className="inline-flex items-center gap-1 align-middle">
                    <TokenLogo addr={t.token} size={14} />
                    <Link href={addressPath(t.token)} className="text-[#4949DF] hover:text-[#4949DF] hover:underline" title={t.name || formatAddress(t.token)}>
                      {t.symbol || shortHash(formatAddress(t.token), 8, 4)}
                    </Link>
                    <TokenCheck addr={t.token} size={12} />
                  </span>
                ) : (
                  <span className="text-[#6A6A66]" title="The token could not be worked out from this transaction's events">unknown token</span>
                )}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ARC-721 tokens moved by the tx (mints, transfers, burns), from the indexer,
// which only lists collections confirmed with standard().
function NftTransfersPanel({ hash, receipt }) {
  const [rows, setRows] = useState(null);
  const hasLogs = (receipt?.logs?.length || 0) > 0;
  useEffect(() => {
    setRows(null);
    if (!hash || !hasLogs) return;
    let cancelled = false;
    fetch(`/api/indexer/tx/${hash}/nfts`)
      .then(async (r) => { if (!r.ok) return; const j = await r.json(); if (!cancelled) setRows(j.rows || []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [hash, hasLogs]);
  if (!rows || rows.length === 0) return null;
  return (
    <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden mt-6">
      <div className="px-5 py-4 border-b border-[#E8E6E1] flex items-center justify-between flex-wrap gap-2">
        <h2 className="fig font-bold text-[#323232] text-[14px]">
          NFTs in this transaction <span className="text-[#6A6A66] font-normal text-[12px] ml-1">({rows.length})</span>
        </h2>
        <span className="font-dm-mono text-[12px] text-[#8E8E88]">ARC-721</span>
      </div>
      <div className="divide-y divide-[#EFEDE8]">
        {rows.map((t) => <NftTransferLine key={t.logIndex} t={t} />)}
      </div>
    </div>
  );
}

// Short ase1 address link, with the system contract name when there is one.
function AddrShort({ addr }) {
  const name = systemName(addr);
  return (
    <Link href={addressPath(addr)} title={formatAddress(addr)} className="text-[#4949DF] hover:text-[#4949DF]">
      {name || <NameLabel addr={addr}>{shortHash(formatAddress(addr), 10, 6)}</NameLabel>}
    </Link>
  );
}

export default function TxDetail() {
  const router = useRouter();
  const { hash } = router.query;
  const [copied, setCopied] = useState(false);
  const [tx, setTx] = useState(null);
  const [receipt, setReceipt] = useState(null);
  const [block, setBlock] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!hash) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const [t, r] = await Promise.all([getTx(hash), getReceipt(hash).catch(() => null)]);
        if (cancelled) return;
        if (!t) throw new Error('Transaction not found.');
        setTx(t);
        setReceipt(r);
        if (t.blockNumber) {
          const b = await getBlockByNumber(t.blockNumber, false).catch(() => null);
          if (!cancelled) setBlock(b);
        }
      } catch (err) {
        if (!cancelled) setError(err.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [hash]);

  const status = receipt ? hexToNumber(receipt.status) : null;
  const isSuccess = status === 1;
  const isPending = !tx?.blockNumber;

  return (
    <Layout title={tx ? `Tx ${shortHash(tx.hash, 6, 4)}` : 'Transaction'}>
      <section className="px-[6%] py-10 md:py-14">
        <div className="w-full">
          <h1 className="fig text-[38px] md:text-[56px] font-semibold leading-[1.05] tracking-[-0.02em] text-[#323232]">Transaction</h1>
          <div className="mt-3 mb-8 flex items-center gap-3 min-w-0">
            <p className="font-dm-mono text-[15px] text-[#6A6A66] min-w-0 md:break-all" title={tx?.hash || hash || undefined}>
              <span className="md:hidden whitespace-nowrap">{shortHash(tx?.hash || hash || '', 6, 6) || '-'}</span>
              <span className="hidden md:inline">{tx?.hash || hash || '-'}</span>
            </p>
            {(tx?.hash || hash) && (
              <button
                onClick={() => {
                  navigator.clipboard?.writeText(tx?.hash || hash).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); });
                }}
                className={`ml-auto md:ml-0 shrink-0 inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-[14px] font-bold transition-colors ${copied ? 'bg-[#E6F7EB] text-[#29995C]' : 'bg-[#F3F5F9] text-[#323232] hover:bg-[#E9ECF4]'}`}
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? 'Copied' : 'Copy'}
              </button>
            )}
          </div>

          {loading && <p className="text-[14px] text-[#8E8E88] leading-relaxed font-medium">Loading…</p>}
          {error && <p className="text-[14px] text-[#C0504D] mb-4 leading-relaxed font-medium">{scrubAddresses(error)}</p>}

          {tx && (
            <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden">
              <Field label="Status">
                {isPending ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-[#FDF3ED] px-3 py-1 font-sans text-[13px] font-bold text-[#C4622D]"><Clock className="w-3.5 h-3.5" /> Pending</span>
                ) : isSuccess ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-[#E6F7EB] px-3 py-1 font-sans text-[13px] font-bold text-[#29995C]"><CheckCircle2 className="w-3.5 h-3.5" /> Success</span>
                ) : status === 0 ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-[#FBE9E8] px-3 py-1 font-sans text-[13px] font-bold text-[#C0504D]"><XCircle className="w-3.5 h-3.5" /> Reverted</span>
                ) : (
                  <span className="text-[#6A6A66]">Unknown</span>
                )}
              </Field>
              <Field label="Block">
                {tx.blockNumber ? (
                  <Link href={`/block/${hexToNumber(tx.blockNumber)}`} className="text-[#4949DF] hover:text-[#4949DF] hover:underline tabular-nums">
                    #{hexToNumber(tx.blockNumber).toLocaleString()}
                  </Link>
                ) : <span className="text-[#C4622D]">Pending</span>}
                {block?.timestamp && (
                  <span className="text-[#6A6A66] ml-3">{absTime(block.timestamp)} ({relativeTime(block.timestamp)})</span>
                )}
              </Field>
              <Field label="From">
                <AddrLink addr={tx.from} />
              </Field>
              <Field label="To">
                {tx.to ? (
                  <AddrLink addr={tx.to} />
                ) : receipt?.contractAddress ? (
                  <>
                    <span className="text-[#C4622D]">Contract creation: </span>
                    <AddrLink addr={receipt.contractAddress} />
                  </>
                ) : <span className="text-[#C4622D]">Contract creation</span>}
              </Field>
              <Field label="Value"><span className="text-[#29995C] font-bold">{formatAse(tx.value)} ASE</span></Field>
              <Field label="Gas price">{tx.gasPrice ? `${formatGwei(tx.gasPrice)} Gwei` : '-'}</Field>
              <Field label="Gas limit">{tx.gas ? hexToNumber(tx.gas).toLocaleString() : '-'}</Field>
              {receipt && (
                <Field label="Gas used">
                  {receipt.gasUsed ? hexToNumber(receipt.gasUsed).toLocaleString() : '-'}
                </Field>
              )}
              <Field label="Nonce">{tx.nonce != null ? hexToNumber(tx.nonce) : '-'}</Field>
              {tx.input && tx.input !== '0x' && (
                <Field label="Input data">
                  <InputData input={tx.input} />
                </Field>
              )}
            </div>
          )}

          {tx && receipt && <TransfersPanel hash={tx.hash} receipt={receipt} />}
          {tx && receipt && <NftTransfersPanel hash={tx.hash} receipt={receipt} />}

          {receipt?.logs?.length > 0 && (
            <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden mt-6">
              <div className="px-5 py-4 border-b border-[#E8E6E1]">
                <h2 className="fig font-bold text-[#323232] text-[14px]">Logs ({receipt.logs.length})</h2>
              </div>
              <div className="divide-y divide-[#EFEDE8]">
                {receipt.logs.map((log, i) => (
                  <div key={i} className="p-4">
                    <div className="text-[13px] text-[#6A6A66] mb-2 leading-relaxed font-medium">
                      <span className="text-[#8E8E88]">#{i} · </span>
                      {eventName(log.topics?.[0]) && (
                        <span className="text-[#29995C] mr-2">{eventName(log.topics[0])}</span>
                      )}
                      <span className="text-[#8E8E88]" title="Asentum logs every event under the contract the transaction called">via </span>
                      <AddrLink addr={log.address} />
                    </div>
                    {log.topics?.map((t, j) => (
                      <div key={j} className="font-dm-mono text-[12px] text-[#55554F] mb-1 break-all">
                        <span className="text-[#8E8E88]">topic[{j}]: </span>{topicDisplay(t, j)}
                      </div>
                    ))}
                    {log.data && log.data !== '0x' && (
                      <div className="font-dm-mono text-[12px] text-[#55554F] mt-2 break-all">
                        <span className="text-[#8E8E88] block mb-1">data: </span>
                        <InputData input={log.data} />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>
    </Layout>
  );
}

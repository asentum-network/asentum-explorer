// asentum-explorer · Universal search box with realtime preview dropdown.
// Detects the entity type from the input shape (block number, tx hash,
// block hash, address) and fetches a tight preview before the user
// commits to navigation. Click a result or hit Enter to navigate.
//
// milkie · 2026

import { useEffect, useRef, useState, useCallback } from 'react';
import { useRouter } from 'next/router';
import { Search, Loader2, Cuboid, ArrowRight, User, FileText, AtSign } from 'lucide-react';
import { rpc, getBlockByNumber, getBlockByHash, getTx, getReceipt, getBalance, getCode } from '@/lib/rpc';
import { hexToNumber, hexToBigInt, formatAse, shortHash, relativeTime, formatAddress, toAse1, toHexAddress } from '@/lib/format';
import { checkName } from '@/lib/names.mjs';
import { fetchNamesStatus, resolveNameNow } from '@/lib/names-client';

// Resolve a raw query into a preview. Returns one of:
//   { kind: 'block', path, data: { number, miner, txCount, timestamp } }
//   { kind: 'tx', path, data: { hash, from, to, value, status, blockNumber, timestamp } }
//   { kind: 'address', path, data: { address, balance, isContract, codeSize } }
//   { kind: 'name', path, data: { name, address | null } }
//   { kind: 'miss', path: null, message }
//   null  (query is too short / malformed to even try)
async function resolveQuery(raw) {
  const q = raw.trim();
  if (!q) return null;

  // Block number (decimal).
  if (/^\d+$/.test(q)) {
    try {
      const block = await getBlockByNumber(parseInt(q, 10), false);
      if (!block) return { kind: 'miss', path: null, message: `Block #${q} not found.` };
      return {
        kind: 'block',
        path: `/block/${parseInt(q, 10)}`,
        data: {
          number: hexToNumber(block.number),
          miner: block.miner,
          txCount: Array.isArray(block.transactions) ? block.transactions.length : 0,
          timestamp: block.timestamp,
          gasUsed: block.gasUsed,
        },
      };
    } catch {
      return { kind: 'miss', path: null, message: `Block #${q} not found.` };
    }
  }

  // Address. ase1 is the documented form; a pasted 0x address is converted
  // silently and routed to its ase1 URL. The preview never shows hex.
  if (/^ase1/i.test(q) || /^0x[0-9a-fA-F]{40}$/.test(q)) {
    const ase1 = toAse1(q);
    const hex = toHexAddress(q);
    if (!ase1 || !hex) {
      if (/^ase1/i.test(q) && q.length < 42) return { kind: 'partial', path: null, message: 'Keep typing, an ase1 address is 42 characters.' };
      return { kind: 'miss', path: null, message: 'Not a valid ase1 address. Check it for typos.' };
    }
    try {
      const [bal, code] = await Promise.all([
        getBalance(hex),
        getCode(hex).catch(() => '0x'),
      ]);
      const isContract = !!code && code !== '0x' && code !== '0x0';
      return {
        kind: 'address',
        path: `/address/${ase1}`,
        data: {
          address: ase1,
          balance: bal.toString(),
          isContract,
          codeSize: isContract ? Math.floor((code.length - 2) / 2) : 0,
        },
      };
    } catch (err) {
      return { kind: 'miss', path: null, message: 'Could not load address.' };
    }
  }

  if (/^0x[0-9a-fA-F]{64}$/.test(q)) {
    // Race tx vs block-hash. Take the first non-null. Tx is more common so
    // it gets the visible priority on tie.
    try {
      const [tx, blockByHash] = await Promise.all([
        getTx(q).catch(() => null),
        getBlockByHash(q, false).catch(() => null),
      ]);
      if (tx) {
        const receipt = tx.blockNumber ? await getReceipt(q).catch(() => null) : null;
        return {
          kind: 'tx',
          path: `/tx/${q}`,
          data: {
            hash: q,
            from: tx.from,
            to: tx.to,
            value: tx.value,
            blockNumber: tx.blockNumber ? hexToNumber(tx.blockNumber) : null,
            status: receipt ? hexToNumber(receipt.status) : null,
            contractCreated: receipt?.contractAddress || null,
          },
        };
      }
      if (blockByHash) {
        return {
          kind: 'block',
          path: `/block/${hexToNumber(blockByHash.number)}`,
          data: {
            number: hexToNumber(blockByHash.number),
            miner: blockByHash.miner,
            txCount: Array.isArray(blockByHash.transactions) ? blockByHash.transactions.length : 0,
            timestamp: blockByHash.timestamp,
            gasUsed: blockByHash.gasUsed,
            isBlockHash: true,
          },
        };
      }
      return { kind: 'miss', path: null, message: 'Hash not found on-chain.' };
    } catch {
      return { kind: 'miss', path: null, message: 'Lookup failed.' };
    }
  }

  // @name (or a bare word shaped like a name). Resolved by the node, so a
  // name only shows once names are live.
  if (q.startsWith('@') || /^[a-zA-Z0-9-]{3,24}$/.test(q)) {
    const v = checkName(q);
    if (!v.ok) {
      if (q.startsWith('@')) return { kind: 'partial', path: null, message: q.length < 4 ? 'Keep typing a name.' : `Not a valid name: ${v.reason}.` };
    } else {
      const st = await fetchNamesStatus();
      if (!st.active) {
        if (q.startsWith('@')) return { kind: 'partial', path: '/names', message: `@names go live at block ${Number(st.activatesAt).toLocaleString()}.` };
      } else {
        try {
          const r = await resolveNameNow(v.name);
          if (r.active) return { kind: 'name', path: `/name/${v.name}`, data: { name: v.name, address: r.address } };
        } catch {
          return { kind: 'miss', path: null, message: 'Name lookup failed.' };
        }
      }
    }
  }

  // Hex that doesn't match either length (too short or too long).
  if (/^0x[0-9a-fA-F]+$/.test(q)) {
    return { kind: 'partial', path: null, message: 'Keep typing, a tx or block hash is 64 hex characters.' };
  }

  return { kind: 'partial', path: null, message: 'Enter a block number, tx hash, ase1 address or @name.' };
}

function PreviewCard({ result }) {
  if (!result) return null;
  if (result.kind === 'partial' || result.kind === 'miss') {
    return (
      <div className="px-5 py-4 font-dm-mono text-[11px]" style={{ color: result.kind === 'miss' ? 'var(--x-C0504D)' : 'var(--x-6A6A66)' }}>
        {result.message}
      </div>
    );
  }
  if (result.kind === 'block') {
    const d = result.data;
    return (
      <div className="px-5 py-4 flex items-start gap-3">
        <Cuboid className="w-4 h-4 text-[#29995C] mt-0.5 flex-shrink-0" />
        <div className="flex-1 min-w-0">
          <div className="flex items-baseline gap-2 flex-wrap">
            <span className="fig font-bold text-[#323232] text-[14px] tabular-nums">Block #{d.number.toLocaleString()}</span>
            <span className="font-dm-mono text-[12px] text-[#6A6A66]">{relativeTime(d.timestamp)}</span>
            {d.isBlockHash && (
              <span className="text-[11px] tracking-[0.06em] uppercase px-2.5 py-1 text-[#4949DF] bg-[#F1F0FF] border border-[#DCD9F7] font-bold rounded-full">
                matched by hash
              </span>
            )}
          </div>
          <p className="font-dm-mono text-[12px] text-[#6A6A66] mt-1 truncate">
            <span className="text-[#8E8E88]">Proposer </span>
            {d.miner ? <span className="text-[#4949DF]">{shortHash(formatAddress(d.miner), 10, 6)}</span> : <span className="text-[#8E8E88]">unknown</span>}
            <span className="text-[#DCD9D3] mx-2">·</span>
            <span className="text-[#29995C]">{d.txCount} tx</span>
            {d.gasUsed && (
              <>
                <span className="text-[#DCD9D3] mx-2">·</span>
                <span className="text-[#6A6A66]">{hexToNumber(d.gasUsed).toLocaleString()} gas</span>
              </>
            )}
          </p>
        </div>
        <ArrowRight className="w-3.5 h-3.5 text-[#8E8E88] mt-1 flex-shrink-0" />
      </div>
    );
  }
  if (result.kind === 'tx') {
    const d = result.data;
    const isPending = !d.blockNumber;
    const isSuccess = d.status === 1;
    return (
      <div className="px-5 py-4 flex items-start gap-3">
        <FileText className="w-4 h-4 text-[#4949DF] mt-0.5 flex-shrink-0" />
        <div className="flex-1 min-w-0">
          <div className="flex items-baseline gap-2 flex-wrap">
            <span className="fig font-bold text-[#323232] text-[14px]">Transaction</span>
            <span className="font-dm-mono text-[12px] text-[#4949DF]">{shortHash(d.hash, 8, 6)}</span>
            <span
              className="text-[11px] tracking-[0.06em] uppercase px-2.5 py-1 font-bold rounded-full"
              style={
                isPending
                  ? { color: 'var(--x-C4622D)', backgroundColor: 'var(--x-FDF3ED)', border: '1px solid #F5D3BE' }
                  : isSuccess
                  ? { color: 'var(--x-29995C)', backgroundColor: 'var(--x-EEF8F1)', border: '1px solid #CDEBD6' }
                  : { color: 'var(--x-C0504D)', backgroundColor: 'var(--x-FBE9E8)', border: '1px solid #F0C6C4' }
              }
            >
              {isPending ? 'Pending' : isSuccess ? 'Success' : 'Reverted'}
            </span>
          </div>
          <p className="font-dm-mono text-[12px] text-[#6A6A66] mt-1 truncate">
            <span className="text-[#323232]">{d.from ? shortHash(formatAddress(d.from), 10, 4) : '-'}</span>
            <span className="mx-1">→</span>
            {d.to ? <span className="text-[#323232]">{shortHash(formatAddress(d.to), 10, 4)}</span> : d.contractCreated ? <span className="text-[#4949DF]">deployed contract</span> : <span className="text-[#C4622D]">contract creation</span>}
            <span className="text-[#DCD9D3] mx-2">·</span>
            <span className="text-[#29995C]">{formatAse(d.value)} ASE</span>
            {d.blockNumber != null && (
              <>
                <span className="text-[#DCD9D3] mx-2">·</span>
                <span className="text-[#6A6A66]">block #{d.blockNumber.toLocaleString()}</span>
              </>
            )}
          </p>
        </div>
        <ArrowRight className="w-3.5 h-3.5 text-[#8E8E88] mt-1 flex-shrink-0" />
      </div>
    );
  }
  if (result.kind === 'name') {
    const d = result.data;
    return (
      <div className="px-5 py-4 flex items-start gap-3">
        <AtSign className="w-4 h-4 text-[#6C5CE0] mt-0.5 flex-shrink-0" />
        <div className="flex-1 min-w-0">
          <div className="flex items-baseline gap-2 flex-wrap">
            <span className="fig font-bold text-[#323232] text-[14px]">@{d.name}</span>
            {!d.address && (
              <span className="text-[11px] tracking-[0.06em] uppercase px-2.5 py-1 text-[#29995C] bg-[#EEF8F1] border border-[#CDEBD6] font-bold rounded-full">not registered</span>
            )}
          </div>
          <p className="font-dm-mono text-[12px] text-[#6A6A66] mt-1 truncate">
            {d.address ? <span className="text-[#4949DF]">{shortHash(formatAddress(d.address), 12, 6)}</span> : 'See if you can register it'}
          </p>
        </div>
        <ArrowRight className="w-3.5 h-3.5 text-[#8E8E88] mt-1 flex-shrink-0" />
      </div>
    );
  }
  if (result.kind === 'address') {
    const d = result.data;
    return (
      <div className="px-5 py-4 flex items-start gap-3">
        <User className="w-4 h-4 text-[#C4622D] mt-0.5 flex-shrink-0" />
        <div className="flex-1 min-w-0">
          <div className="flex items-baseline gap-2 flex-wrap">
            <span className="fig font-bold text-[#323232] text-[14px]">{d.isContract ? 'Contract' : 'Address'}</span>
            <span className="font-dm-mono text-[12px] text-[#4949DF]">{shortHash(formatAddress(d.address), 12, 6)}</span>
          </div>
          <p className="font-dm-mono text-[12px] text-[#6A6A66] mt-1 truncate">
            <span className="text-[#29995C]">{formatAse(d.balance)} ASE</span>
            {d.isContract && (
              <>
                <span className="text-[#DCD9D3] mx-2">·</span>
                <span className="text-[#6A6A66]">{d.codeSize.toLocaleString()} bytes deployed</span>
              </>
            )}
          </p>
        </div>
        <ArrowRight className="w-3.5 h-3.5 text-[#8E8E88] mt-1 flex-shrink-0" />
      </div>
    );
  }
  return null;
}

export default function SearchBar({ variant = 'compact' }) {
  const hero = variant === 'hero';
  const router = useRouter();
  const [q, setQ] = useState('');
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef(null);
  const inputRef = useRef(null);

  // Debounced lookup.
  useEffect(() => {
    const raw = q.trim();
    if (!raw) {
      setResult(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    const handle = setTimeout(async () => {
      const r = await resolveQuery(raw);
      // Drop the result if the user has typed past it.
      setResult((prev) => (raw === q.trim() ? r : prev));
      setLoading(false);
    }, 250);
    return () => clearTimeout(handle);
  }, [q]);

  // Close on outside click.
  useEffect(() => {
    const onClick = (e) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, []);

  // Clear preview on route change so it doesn't linger after navigation.
  useEffect(() => {
    const reset = () => { setQ(''); setResult(null); setOpen(false); };
    router.events?.on('routeChangeStart', reset);
    return () => router.events?.off('routeChangeStart', reset);
  }, [router]);

  const commit = useCallback(() => {
    if (result?.path) {
      router.push(result.path);
      return;
    }
    // Fallback: try a best-effort routing based on raw shape.
    const raw = q.trim();
    if (/^\d+$/.test(raw)) router.push(`/block/${raw}`);
    else if (toAse1(raw)) router.push(`/address/${toAse1(raw)}`);
    else if (/^0x[0-9a-fA-F]{64}$/.test(raw)) router.push(`/tx/${raw}`);
    else if (raw.startsWith('@') && checkName(raw).ok) router.push(`/name/${checkName(raw).name}`);
  }, [router, result, q]);

  const onKeyDown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commit();
    } else if (e.key === 'Escape') {
      setOpen(false);
      inputRef.current?.blur();
    }
  };

  return (
    <div ref={wrapperRef} className="relative w-full text-left">
      <Search className={`absolute top-1/2 -translate-y-1/2 text-[#6A6A66] pointer-events-none ${hero ? 'left-7 w-[19px] h-[19px]' : 'left-4 w-4 h-4'}`} />
      <input
        ref={inputRef}
        type="text"
        value={q}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        placeholder={hero ? 'Search by block, tx hash, ase1 address or @name' : 'Search'}
        className={hero
          ? 'w-full h-[68px] pl-[60px] pr-[132px] rounded-full bg-white border border-[rgba(50,50,50,0.12)] shadow-[0_8px_24px_rgba(0,0,0,0.06)] focus:border-[#4949DF]/50 transition outline-none text-[16px] md:text-[17px] font-medium text-[#323232] placeholder-[#8E8E88]'
          : 'w-full h-11 pl-11 pr-10 rounded-full bg-[#F3F5F9] border border-transparent focus:bg-white focus:border-[#4949DF]/40 focus:shadow-[0_6px_20px_rgba(73,73,223,0.08)] transition outline-none text-[14px] font-medium text-[#323232] placeholder-[#8E8E88]'}
        spellCheck="false"
        autoComplete="off"
      />
      {hero && (
        <button
          type="button"
          onClick={commit}
          className="fig absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-[#4949DF] px-5 md:px-6 py-3 md:py-3.5 text-[16px] md:text-[17px] font-semibold text-white hover:bg-[#3D3DC9] transition-colors"
        >
          {loading ? <Loader2 className="w-5 h-5 animate-spin" /> : 'Search'}
        </button>
      )}
      {loading && !hero && (
        <Loader2 className="absolute right-4 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[#8E8E88] animate-spin" />
      )}

      {open && q.trim() && (result || loading) && (
        <div className="absolute top-full left-0 right-0 mt-2 z-50 bg-white rounded-[20px] overflow-hidden border border-[#EFEDE8] shadow-[0_16px_40px_rgba(0,0,0,0.08)] ex-in">
          {result?.path ? (
            <button
              type="button"
              onClick={() => { commit(); setOpen(false); }}
              className="block w-full text-left hover:bg-[#F3F5F9] transition-colors"
            >
              <PreviewCard result={result} />
            </button>
          ) : result ? (
            <PreviewCard result={result} />
          ) : (
            <div className="px-5 py-4 font-dm-mono text-[11px] text-[#8E8E88] flex items-center gap-2">
              <Loader2 className="w-3 h-3 animate-spin" /> looking up…
            </div>
          )}
        </div>
      )}
    </div>
  );
}

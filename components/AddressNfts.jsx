// asentum-explorer · NFTs tab of the address page: the ARC-721 tokens the
// address holds now (cards with images) and its NFT transfers. Both from the
// indexer (/address/:addr/nfts and /address/:addr/nft-transfers).
//
// milkie · 2026

import { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { NftCard, Pager, NftTransfersTable } from '@/components/NftUi';
import { scrubAddresses, toAse1 } from '@/lib/format';

const PAGE_SIZE = 24;
const TX_PAGE_SIZE = 25;

function useIndexer(url) {
  const [state, setState] = useState({ data: null, loading: true, error: null });
  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    setState((s) => ({ ...s, loading: true, error: null }));
    fetch(url)
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || 'indexer error');
        if (!cancelled) setState({ data: j, loading: false, error: null });
      })
      .catch((err) => { if (!cancelled) setState({ data: null, loading: false, error: err.message }); });
    return () => { cancelled = true; };
  }, [url]);
  return state;
}

export default function AddressNfts({ hexAddr }) {
  const [view, setView] = useState('held');
  const [page, setPage] = useState(1);
  const [txPage, setTxPage] = useState(1);
  useEffect(() => { setPage(1); setTxPage(1); }, [hexAddr]);

  const held = useIndexer(hexAddr && view === 'held' ? `/api/indexer/address/${hexAddr}/nfts?page=${page}&size=${PAGE_SIZE}` : null);
  const moves = useIndexer(hexAddr && view === 'transfers' ? `/api/indexer/address/${hexAddr}/nft-transfers?page=${txPage}&size=${TX_PAGE_SIZE}` : null);
  const cur = view === 'held' ? held : moves;
  const total = cur.data?.total || 0;
  const totalPages = Math.max(1, Math.ceil(total / (view === 'held' ? PAGE_SIZE : TX_PAGE_SIZE)));

  return (
    <div>
      <div className="px-4 py-3 border-b border-[#1F1F1F] flex items-center justify-between flex-wrap gap-3">
        <div className="flex gap-1">
          {[{ key: 'held', label: 'Held' }, { key: 'transfers', label: 'NFT transfers' }].map((k) => (
            <button
              key={k.key}
              onClick={() => setView(k.key)}
              className={`font-dm-mono text-[10px] uppercase tracking-[0.1em] px-2 py-1 border transition-colors ${view === k.key ? 'border-[#A6A6FF] text-[#A6A6FF]' : 'border-[#1F1F1F] text-[#7D7D7D] hover:text-white'}`}
            >
              {k.label}{view === k.key && cur.data ? ` (${total.toLocaleString()})` : ''}
            </button>
          ))}
        </div>
        <Pager
          page={view === 'held' ? page : txPage}
          totalPages={totalPages}
          loading={cur.loading}
          onPage={view === 'held' ? setPage : setTxPage}
        />
      </div>

      {cur.error && (
        <div className="p-4 flex items-start gap-3">
          <AlertTriangle className="w-4 h-4 text-[#F29751] mt-0.5" />
          <div className="font-dm-mono text-[11px] text-[#F29751]">
            NFTs are unavailable right now.
            <div className="text-[#7D7D7D] mt-1">{scrubAddresses(cur.error)}</div>
          </div>
        </div>
      )}
      {!cur.error && cur.loading && !cur.data && <p className="font-dm-mono text-[12px] text-[#5A5A5A] p-4">Loading…</p>}

      {view === 'held' && held.data && (
        held.data.rows.length === 0 ? (
          <p className="font-dm-mono text-[12px] text-[#5A5A5A] p-4">This address holds no NFTs.</p>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3 p-4">
            {held.data.rows.map((t) => <NftCard key={`${t.collection}:${t.tokenId}`} token={t} showCollection />)}
          </div>
        )
      )}

      {view === 'transfers' && moves.data && (
        moves.data.rows.length === 0 ? (
          <p className="font-dm-mono text-[12px] text-[#5A5A5A] p-4">No NFT transfers for this address.</p>
        ) : (
          <NftTransfersTable rows={moves.data.rows} self={toAse1(hexAddr)} />
        )
      )}
    </div>
  );
}

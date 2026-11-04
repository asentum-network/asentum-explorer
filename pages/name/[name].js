// asentum-explorer · One @name: its owner (ase1), whether it is the owner's
// primary name, its records and its history. The owner and records are read
// from the chain (registry get()), the history from the indexer. A name
// nobody owns shows whether it can be registered, with a link to /names.
//
// Records are written by the name's owner: shown as text, and only https
// URLs and X handles become links.
//
// milkie · 2026

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { AtSign, Copy, Check } from 'lucide-react';
import Layout from '@/components/Layout';
import { NameEventLine } from '@/components/NameUi';
import { formatAddress, addressPath, scrubAddresses, toAse1 } from '@/lib/format';
import { checkName, nameFeeWei, recordLink, NAME_RECORD_KEYS } from '@/lib/names.mjs';
import { safeImageUrl } from '@/lib/nft.mjs';
import { useNamesStatus, registryView } from '@/lib/names-client';
import { fmtAse } from '@/lib/governance-client';

function Field({ label, children }) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-[180px_1fr] gap-1 md:gap-4 py-3 border-b border-[#1A1A1A] last:border-b-0">
      <p className="font-dm-mono text-[10px] uppercase tracking-[0.15em] text-[#7D7D7D] md:pt-1">{label}</p>
      <div className="font-dm-mono text-[12px] text-white break-all">{children}</div>
    </div>
  );
}

const RECORD_LABEL = { avatar: 'Avatar', x: 'X', url: 'Website', description: 'Description' };

export default function NamePage() {
  const router = useRouter();
  const raw = typeof router.query.name === 'string' ? router.query.name : null;
  const v = raw != null ? checkName(raw) : null;
  const name = v?.ok ? v.name : null;
  const status = useNamesStatus();
  const active = status?.active === true;

  const [chain, setChain] = useState(undefined); // registry get(): object, null (not registered)
  const [avail, setAvail] = useState(null);
  const [idx, setIdx] = useState(null); // indexer /names/name
  const [error, setError] = useState(null);
  const [copied, setCopied] = useState(false);

  // Canonical URL is the lowercase name without @.
  useEffect(() => {
    if (router.isReady && raw && name && raw !== name) router.replace(`/name/${name}`);
  }, [router, raw, name]);

  useEffect(() => {
    setChain(undefined);
    setAvail(null);
    setIdx(null);
    setError(null);
    if (!name || !active) return undefined;
    let cancelled = false;
    registryView('get', [name])
      .then(async (g) => {
        if (cancelled) return;
        setChain(g && typeof g === 'object' ? g : null);
        if (!g) {
          const a = await registryView('isAvailable', [name]).catch(() => null);
          if (!cancelled) setAvail(a);
        }
      })
      .catch((err) => { if (!cancelled) { setChain(null); setError(err.message); } });
    fetch(`/api/indexer/names/name/${encodeURIComponent(name)}`)
      .then(async (r) => { const j = await r.json().catch(() => null); if (!cancelled && j) setIdx(j); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [name, active]);

  const owner = chain?.owner ? toAse1(chain.owner) : null;
  const records = chain?.records && typeof chain.records === 'object' ? chain.records : {};
  const history = Array.isArray(idx?.history) ? idx.history : [];
  const avatar = typeof records.avatar === 'string' ? safeImageUrl(records.avatar) : null;

  const copy = () => {
    if (!owner || typeof navigator === 'undefined' || !navigator.clipboard) return;
    navigator.clipboard.writeText(owner).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {});
  };

  return (
    <Layout title={name ? `@${name}` : 'Name'}>
      <section className="dash-border-t px-[4%] py-12">
        <div className="max-w-5xl mx-auto">
          <p className="font-dm-mono text-[10px] uppercase tracking-[0.15em] text-[#7D7D7D] mb-1">Name</p>
          <div className="flex items-center gap-4 mb-6 flex-wrap">
            {avatar && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={avatar} alt="" referrerPolicy="no-referrer" className="w-14 h-14 object-cover border border-[#1F1F1F] bg-[#0A0A0A]" onError={(e) => { e.currentTarget.style.display = 'none'; }} />
            )}
            <h1 className="font-plus text-[24px] md:text-[32px] font-bold text-white break-all flex items-center gap-2">
              <AtSign className="w-6 h-6 text-[#C4B5FD]" />
              {name || (raw ? 'Invalid name' : '')}
            </h1>
            {chain?.primary && (
              <span className="font-dm-mono text-[10px] uppercase tracking-[0.1em] px-2 py-1 text-[#4ADE80] bg-[#0A1408] border border-[#1A3A1A]">Primary name of its owner</span>
            )}
          </div>

          {raw != null && !name && <p className="font-dm-mono text-[12px] text-[#F87171]">Not a valid name: {v?.reason}.</p>}

          {name && status && !active && (
            <div className="border border-[#1F1F1F] bg-[#0A0A0A] p-5">
              <p className="font-dm-mono text-[12px] text-[#CACACA]">
                @names go live at block {Number(status.activatesAt).toLocaleString()}.{' '}
                <Link href={`/names?name=${name}`} className="text-[#C4B5FD] hover:text-white">See the countdown</Link>
              </p>
            </div>
          )}

          {name && active && chain === undefined && <p className="font-dm-mono text-[12px] text-[#5A5A5A]">Loading…</p>}
          {error && <p className="font-dm-mono text-[12px] text-[#F87171] mb-4">{scrubAddresses(error)}</p>}

          {name && active && chain === null && !error && (
            <div className="border border-[#1F1F1F] bg-[#0A0A0A] p-5 mb-6">
              <p className="font-plus font-bold text-white text-[15px] mb-1">@{name} is not registered</p>
              {avail && !avail.available ? (
                <p className="font-dm-mono text-[12px] text-[#7D7D7D]">
                  {avail.reason === 'reserved' ? 'It is reserved. Reserved names can only be released by the registrar.' : scrubAddresses(String(avail.reason || 'It cannot be registered.'))}
                </p>
              ) : (
                <>
                  <p className="font-dm-mono text-[12px] text-[#7D7D7D] mb-4">
                    It is free to register for {fmtAse(avail?.fee && /^\d+$/.test(String(avail.fee)) ? BigInt(avail.fee) : nameFeeWei(name))} ASE.
                  </p>
                  <Link
                    href={`/names?name=${name}`}
                    className="inline-flex items-center gap-2 font-dm-mono text-[12px] uppercase tracking-[0.1em] px-4 py-2.5 border border-[#2A1845] bg-[#150D20] text-[#C4B5FD] hover:border-[#A6A6FF]"
                  >
                    Register @{name}
                  </Link>
                </>
              )}
            </div>
          )}

          {name && active && chain && (
            <div className="border border-[#1F1F1F] bg-[#0A0A0A] px-4 py-2 mb-6">
              <Field label="Points to">
                <Link href={addressPath(owner)} className="text-[#A6A6FF] hover:text-white underline">{formatAddress(owner)}</Link>
                <button type="button" onClick={copy} className="ml-3 inline-flex items-center gap-1 align-middle font-dm-mono text-[10px] uppercase tracking-[0.1em] px-1.5 py-0.5 text-[#BABABA] bg-[#1A1A1A] border border-[#2A2A2A] cursor-pointer">
                  {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />} {copied ? 'Copied' : 'Copy'}
                </button>
              </Field>
              <Field label="Registered">
                block <Link href={`/block/${chain.registeredAt}`} className="text-[#A6A6FF] hover:text-white">#{Number(chain.registeredAt).toLocaleString()}</Link>
                {idx?.info?.via === 'registrar' && <span className="text-[#7D7D7D]"> · released by the registrar</span>}
                {idx?.info?.fee && idx.info.via !== 'registrar' && <span className="text-[#7D7D7D]"> · fee {fmtAse(idx.info.fee)} ASE</span>}
              </Field>
              <Field label="Primary">{chain.primary ? 'Yes, shown next to the owner\'s address' : 'No'}</Field>
              {NAME_RECORD_KEYS.filter((k) => typeof records[k] === 'string' && records[k]).map((k) => {
                const href = recordLink(k, records[k]);
                return (
                  <Field key={k} label={RECORD_LABEL[k] || k}>
                    {href ? (
                      <a href={href} target="_blank" rel="noopener noreferrer nofollow ugc" className="text-[#A6A6FF] hover:text-white underline">
                        {k === 'x' ? `@${records[k]}` : records[k]}
                      </a>
                    ) : (
                      <span className="text-[#CACACA] whitespace-pre-wrap">{records[k]}</span>
                    )}
                  </Field>
                );
              })}
            </div>
          )}

          {name && active && history.length > 0 && (
            <div className="border border-[#1F1F1F] bg-[#0A0A0A]">
              <div className="px-4 py-3 border-b border-[#1F1F1F]">
                <h2 className="font-plus font-bold text-white text-[14px]">History</h2>
              </div>
              <div className="divide-y divide-[#1A1A1A]">
                {history.map((e) => <NameEventLine key={`${e.txHash}-${e.logIndex}`} e={e} />)}
              </div>
            </div>
          )}
        </div>
      </section>
    </Layout>
  );
}

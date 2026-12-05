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
    <div className="grid grid-cols-1 md:grid-cols-[180px_1fr] gap-1 md:gap-4 py-3 border-b border-[#EFEDE8] last:border-b-0">
      <p className="text-[12px] uppercase tracking-[0.06em] text-[#6A6A66] md:pt-1 font-bold">{label}</p>
      <div className="font-dm-mono text-[12px] text-[#323232] break-all">{children}</div>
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
      <section className="px-[6%] py-10 md:py-14">
        <div className="w-full">
          <p className="text-[12px] uppercase tracking-[0.06em] text-[#6A6A66] mb-1 font-bold">Name</p>
          <div className="flex items-center gap-4 mb-6 flex-wrap">
            {avatar && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={avatar} alt="" referrerPolicy="no-referrer" className="w-14 h-14 object-cover border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden" onError={(e) => { e.currentTarget.style.display = 'none'; }} />
            )}
            <h1 className="fig text-[30px] md:text-[44px] font-semibold tracking-[-0.02em] text-[#323232] break-all flex items-center gap-2">
              <AtSign className="w-6 h-6 text-[#6C5CE0]" />
              {name || (raw ? 'Invalid name' : '')}
            </h1>
            {chain?.primary && (
              <span className="text-[12px] px-2.5 py-1 text-[#29995C] bg-[#EEF8F1] font-bold rounded-full">Primary name of its owner</span>
            )}
          </div>

          {raw != null && !name && <p className="text-[14px] text-[#C0504D] leading-relaxed font-medium">Not a valid name: {v?.reason}.</p>}

          {name && status && !active && (
            <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden p-5">
              <p className="text-[14px] text-[#45453F] leading-relaxed font-medium">
                @names go live at block {Number(status.activatesAt).toLocaleString()}.{' '}
                <Link href={`/names?name=${name}`} className="text-[#6C5CE0] hover:text-[#4949DF]">See the countdown</Link>
              </p>
            </div>
          )}

          {name && active && chain === undefined && <p className="text-[14px] text-[#8E8E88] leading-relaxed font-medium">Loading…</p>}
          {error && <p className="text-[14px] text-[#C0504D] mb-4 leading-relaxed font-medium">{scrubAddresses(error)}</p>}

          {name && active && chain === null && !error && (
            <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden p-5 mb-6">
              <p className="fig font-bold text-[#323232] text-[15px] mb-1">@{name} is not registered</p>
              {avail && !avail.available ? (
                <p className="text-[14px] text-[#6A6A66] leading-relaxed font-medium">
                  {avail.reason === 'reserved' ? 'It is reserved. Reserved names can only be released by the registrar.' : scrubAddresses(String(avail.reason || 'It cannot be registered.'))}
                </p>
              ) : (
                <>
                  <p className="text-[14px] text-[#6A6A66] mb-4 leading-relaxed font-medium">
                    It is free to register for {fmtAse(avail?.fee && /^\d+$/.test(String(avail.fee)) ? BigInt(avail.fee) : nameFeeWei(name))} ASE.
                  </p>
                  <Link
                    href={`/names?name=${name}`}
                    className="inline-flex items-center gap-2 disabled:opacity-50 rounded-full bg-[#4949DF] text-white hover:bg-[#3D3DC9] px-5 py-3 text-[15px] font-bold transition-colors"
                  >
                    Register @{name}
                  </Link>
                </>
              )}
            </div>
          )}

          {name && active && chain && (
            <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden px-4 py-2 mb-6">
              <Field label="Points to">
                <Link href={addressPath(owner)} className="text-[#4949DF] hover:text-[#4949DF] hover:underline">{formatAddress(owner)}</Link>
                <button type="button" onClick={copy} className="ml-3 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 rounded-full bg-[#F3F5F9] text-[#323232] hover:bg-[#E9ECF4] px-5 py-3 text-[15px] font-bold transition-colors">
                  {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />} {copied ? 'Copied' : 'Copy'}
                </button>
              </Field>
              <Field label="Registered">
                block <Link href={`/block/${chain.registeredAt}`} className="text-[#4949DF] hover:text-[#4949DF]">#{Number(chain.registeredAt).toLocaleString()}</Link>
                {idx?.info?.via === 'registrar' && <span className="text-[#6A6A66]"> · released by the registrar</span>}
                {idx?.info?.fee && idx.info.via !== 'registrar' && <span className="text-[#6A6A66]"> · fee {fmtAse(idx.info.fee)} ASE</span>}
              </Field>
              <Field label="Primary">{chain.primary ? 'Yes, shown next to the owner\'s address' : 'No'}</Field>
              {NAME_RECORD_KEYS.filter((k) => typeof records[k] === 'string' && records[k]).map((k) => {
                const href = recordLink(k, records[k]);
                return (
                  <Field key={k} label={RECORD_LABEL[k] || k}>
                    {href ? (
                      <a href={href} target="_blank" rel="noopener noreferrer nofollow ugc" className="text-[#4949DF] hover:text-[#4949DF] hover:underline">
                        {k === 'x' ? `@${records[k]}` : records[k]}
                      </a>
                    ) : (
                      <span className="text-[#45453F] whitespace-pre-wrap">{records[k]}</span>
                    )}
                  </Field>
                );
              })}
            </div>
          )}

          {name && active && history.length > 0 && (
            <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden">
              <div className="px-5 py-4 border-b border-[#E8E6E1]">
                <h2 className="fig font-bold text-[#323232] text-[14px]">History</h2>
              </div>
              <div className="divide-y divide-[#EFEDE8]">
                {history.map((e) => <NameEventLine key={`${e.txHash}-${e.logIndex}`} e={e} />)}
              </div>
            </div>
          )}
        </div>
      </section>
    </Layout>
  );
}

// asentum-explorer · /ask: "Ask the AI" live demo plus the build guide for it.
// A contract takes a question and an ASE fee, asks the Vault to have the
// hosted Worker call OpenRouter with a key nobody can read, and the chain
// cron tidies up after it. Everything on this page is read from the chain.
//
// Not linked from the nav yet (2026-10-11).

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useWallet, useAsentum } from '@asentum/connect';
import Layout from '@/components/Layout';
import CornerBrackets from '@/components/CornerBrackets';
import { RPC_URL } from '@/lib/rpc';
import { toAse1, toHexAddress, scrubAddresses, shortHash } from '@/lib/format';
import { sendGovTx, fmtAse, txPath } from '@/lib/governance-client';

const RPC = RPC_URL.replace(/\/+$/, '');
const ASK_AI = 'ase1dfamz0rg97g2pctpz5yfktkta27x0hppr9vwlq';
const VAULT = 'ase1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqg2dyvhm';
const MAX_QUESTION = 280;
const STALE_MS = 10 * 60 * 1000;
const MODEL_NAMES = { 'google/gemini-2.5-flash-lite': 'Google Gemini 2.5 Flash Lite' };

async function view(contract, method, args = []) {
  const r = await fetch(`${RPC}/view`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ contract: toHexAddress(contract), method, args }),
  }).then((x) => x.json());
  if (!r.ok) throw new Error(r.reason || 'view failed');
  return r.returnValue;
}

// The Worker hands back the first 1,024 characters of OpenRouter's JSON. Pull
// the assistant's text out of it, even when the tail was cut off.
function answerFrom(job) {
  if (!job) return null;
  const m = String(job.body || '').match(/"content"\s*:\s*"((?:[^"\\]|\\.)*)("|$)/);
  if (!m) return null;
  try {
    return JSON.parse(`"${m[1]}"`);
  } catch {
    return m[1].replace(/\\n/g, '\n').replace(/\\"/g, '"');
  }
}

const shortAse1 = (a) => {
  const s = toAse1(a) || '';
  return s ? `${s.slice(0, 10)}…${s.slice(-6)}` : '';
};

const utc = (ms) => new Date(Number(ms)).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

// ---------------------------------------------------------------------------
// Guide content. The code is the IDE's "Ask the AI" template, verbatim.
// ---------------------------------------------------------------------------

const IDE_TEMPLATE_URL = 'https://ide.asentum.com/?template=ask-ai';
const IDE_VAULT_URL = 'https://ide.asentum.com/vault';
const IDE_CRON_URL = 'https://ide.asentum.com/cron';

const CODE_ASK = `ask(question) {
  const q = String(question == null ? '' : question).trim();
  assert(storage.get('owner'), 'not set up yet: call init first');
  assert(q.length >= 3, 'question too short');
  assert(q.length <= MAX_QUESTION, 'question too long (max 280 characters)');
  assert(BigInt(msg.value) === BigInt(storage.get('fee')), 'send exactly the fee with your question');
  const asker = lower(msg.sender);
  assert(Number(storage.get('pending:' + asker) || '0') < MAX_PENDING,
    'you already have questions waiting, try again in a few minutes');

  const id = storage.get('nextId');
  storage.set('nextId', String(BigInt(id) + 1n));
  const jobId = jobIdFor(id);

  // The request the Worker will make. The API key is not in it: the Worker
  // decrypts it and puts it in the Authorization header for us.
  const payload = JSON.stringify({
    url: OPENROUTER_URL,
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: {
      model: storage.get('model'),
      max_tokens: Number(storage.get('maxTokens')),
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: q },
      ],
    },
    secretAs: { kind: 'header', name: 'Authorization' },
    resultMode: 'body',
  });
  E(storage.get('vault')).requestDecryption(storage.get('sid'), jobId, payload);

  writeJson('q:' + id, { id, asker, question: q, jobId, askedAt: String(chain.blockTimestamp), status: 'asked' });
  bumpPending(asker, 1);
  pushCapped('mine:' + asker, id);
  pushCapped('recent', id);
  const open = readJson('open', []);
  open.push(id);
  writeJson('open', open);
  emit('Asked', { id, asker, jobId });
  return id;
},`;

const CODE_SWEEP = `// Run by the Cron every few minutes (anyone may call it). Closes questions
// older than 10 minutes so their askers can ask again.
sweep() {
  const now = BigInt(chain.blockTimestamp);
  const open = readJson('open', []);
  const keep = [];
  let closed = 0;
  for (const id of open) {
    const rec = readJson('q:' + id, null);
    if (!rec) continue;
    if (closed < 50 && rec.status === 'asked' && now - BigInt(rec.askedAt) >= BigInt(EXPIRE_MS)) {
      rec.status = 'closed';
      writeJson('q:' + id, rec);
      bumpPending(rec.asker, -1);
      closed++;
    } else if (rec.status === 'asked') {
      keep.push(id);
    }
  }
  writeJson('open', keep);
  if (closed > 0) emit('Swept', { closed: String(closed) });
  return closed;
},`;

const CODE_REFUND = `// Fee back when the AI call failed, or never came back within 10 minutes.
refund(id) {
  const rec = readJson('q:' + String(id), null);
  assert(rec, 'unknown question');
  assert(lower(msg.sender) === rec.asker, 'only the asker can get a refund');
  assert(rec.status === 'asked' || rec.status === 'closed', 'already refunded');
  const job = E(storage.get('vault')).getJob(rec.jobId);
  const failed = job && job.status === 'error';
  const late = job && job.status === 'pending' &&
    BigInt(chain.blockTimestamp) - BigInt(rec.askedAt) >= BigInt(EXPIRE_MS);
  assert(failed || late, 'this question was answered or is still within its window');
  if (rec.status === 'asked') bumpPending(rec.asker, -1);
  rec.status = 'refunded';
  writeJson('q:' + String(id), rec);
  transfer(rec.asker, BigInt(storage.get('fee')));
  emit('Refunded', { id: String(id), asker: rec.asker });
  return true;
},`;

// ---------------------------------------------------------------------------
// Small pieces
// ---------------------------------------------------------------------------

function Code({ code, file }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }).catch(() => {});
  };
  return (
    <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden my-5">
      <div className="flex items-center justify-between px-4 py-2 border-b border-[#E8E6E1]">
        <span className="text-[12px] uppercase tracking-[0.06em] text-[#8E8E88] font-bold">{file || 'code'}</span>
        <button onClick={copy} className="text-[12px] uppercase tracking-[0.06em] text-[#6A6A66] hover:text-[#4949DF] transition-colors font-bold">
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="overflow-x-auto p-4 text-[12px] leading-[1.65] font-dm-mono text-[#323232]"><code>{code}</code></pre>
    </div>
  );
}

function Step({ id, n, title, children }) {
  return (
    <section id={id} className="scroll-mt-24 pt-12 first:pt-0">
      <p className="text-[12px] uppercase tracking-[0.06em] text-[#29995C] mb-2 font-bold">Step {n}</p>
      <h2 className="fig font-bold text-[22px] md:text-[28px] text-[#323232] tracking-tight mb-4">{title}</h2>
      <div className="space-y-4 text-[14px] leading-[1.75] text-[#4F4F4A]">{children}</div>
    </section>
  );
}

const C = ({ children }) => (
  <code className="font-dm-mono text-[12.5px] text-[#323232] bg-[#F3F5F9] border border-[#E8E6E1] px-1.5 py-0.5 rounded-[16px]">{children}</code>
);

function Piece({ name, role, children }) {
  return (
    <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden p-5">
      <p className="text-[12px] uppercase tracking-[0.06em] text-[#8E8E88] mb-1 font-bold">{role}</p>
      <p className="fig font-bold text-[#323232] text-[16px] mb-2">{name}</p>
      <p className="text-[13px] leading-[1.65] text-[#77776F]">{children}</p>
    </div>
  );
}

// A picture of an IDE form, filled in the way the step says.
function Screen({ place, title, fields, button }) {
  return (
    <div className="border border-[#E8E6E1] bg-[#F6F6F3] my-5">
      <div className="flex items-center justify-between px-4 py-2 border-b border-[#E8E6E1]">
        <span className="text-[12px] uppercase tracking-[0.06em] text-[#8E8E88] font-bold">{place}</span>
        <span className="text-[12px] uppercase tracking-[0.06em] text-[#4949DF] font-bold">{title}</span>
      </div>
      <div className="p-4 space-y-3">
        {fields.map(([label, value, note]) => (
          <div key={label}>
            <p className="text-[12px] uppercase tracking-[0.06em] text-[#6A6A66] mb-1 font-bold">{label}</p>
            <p className="font-dm-mono text-[12px] text-[#323232] bg-[#F3F5F9] border border-[#E8E6E1] px-3 py-2 break-all rounded-[16px]">{value}</p>
            {note && <p className="text-[14px] text-[#8E8E88] mt-1 leading-relaxed font-medium">{note}</p>}
          </div>
        ))}
        {button && (
          <div className="flex justify-end">
            <span className="font-dm-mono text-[11px] px-4 py-2 bg-[#4949DF] text-white rounded-full">{button}</span>
          </div>
        )}
      </div>
    </div>
  );
}

const A = ({ href, children }) => (
  <a href={href} target="_blank" rel="noopener noreferrer" className="underline text-[#323232] hover:text-[#29995C]">{children}</a>
);

const TOC = [
  ['overview', 'What we are building'],
  ['key', 'Get your own API key'],
  ['deploy', 'Deploy from the IDE'],
  ['secret', 'Add your key to the Vault'],
  ['init', 'Set the contract up'],
  ['cron', 'Schedule the sweep'],
  ['try', 'Ask it something'],
  ['code', 'How the code works'],
  ['run', 'Running it'],
]

// ---------------------------------------------------------------------------
// Live demo
// ---------------------------------------------------------------------------

function QuestionCard({ q, job, mine, onRefund, busy }) {
  const text = answerFrom(job);
  const old = Date.now() - Number(q.askedAt) > STALE_MS;
  const failed = job && job.status === 'error';
  const late = job && job.status === 'pending' && old;
  let answer;
  if (q.status === 'refunded') answer = <p className="text-[#6A6A66] italic">Refunded.</p>;
  else if (job && job.status === 'ok' && text) answer = <p className="text-[#323232] whitespace-pre-wrap">{text}</p>;
  else if (failed || (job && job.status === 'ok' && !text)) answer = <p className="text-[#C0504D]">The AI call failed.</p>;
  else answer = <p className="text-[#6A6A66] italic">{old ? 'No answer came back.' : 'Thinking…'}</p>;
  return (
    <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden p-4">
      <div className="flex justify-between gap-3 text-[14px] text-[#8E8E88] mb-2 leading-relaxed font-medium">
        <span>{shortAse1(q.asker)}</span>
        <span>{utc(q.askedAt)}</span>
      </div>
      <p className="text-[13px] text-[#4F4F4A] mb-2">{q.question}</p>
      <div className="text-[13px] leading-[1.6] border-l-2 border-[#CDEBD6] pl-3">{answer}</div>
      {job && job.status !== 'pending' && job.fulfilledAt && (
        <p className="mt-2 text-[14px] text-[#8E8E88] leading-relaxed font-medium">
          Answer written on chain by the Worker in{' '}
          <Link href={`/block/${job.fulfilledAt}`} className="underline hover:text-[#4949DF]">block {Number(job.fulfilledAt).toLocaleString()}</Link>
        </p>
      )}
      {mine && q.status !== 'refunded' && (failed || late) && (
        <button
          onClick={() => onRefund(q.id)}
          disabled={busy}
          className="mt-3 text-[12px] uppercase tracking-[0.06em] text-[#29995C] hover:text-[#4949DF] disabled:opacity-50 font-bold"
        >
          Take my ASE back
        </button>
      )}
    </div>
  );
}

function withJobs(list) {
  return Promise.all(
    (list || []).map(async (q) => ({ q, job: await view(VAULT, 'getJob', [q.jobId]).catch(() => null) })),
  );
}

function Demo() {
  const client = useAsentum();
  const { address, connected, openConnect } = useWallet();
  const [config, setConfig] = useState(null);
  const [recent, setRecent] = useState([]);
  const [mine, setMine] = useState([]);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState(null); // { text, err, txHash }

  const meHex = address ? toHexAddress(address) : null;

  const refresh = useCallback(async () => {
    try {
      const r = await view(ASK_AI, 'recent');
      setRecent(await withJobs((r || []).slice(0, 12)));
      if (meHex) setMine(await withJobs((await view(ASK_AI, 'questionsOf', [meHex])) || []));
      else setMine([]);
    } catch {
      // keep the last render
    }
  }, [meHex]);

  useEffect(() => {
    view(ASK_AI, 'config').then(setConfig).catch(() => {});
  }, []);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 8000);
    return () => clearInterval(t);
  }, [refresh]);

  const fee = config?.fee ? BigInt(config.fee) : null;
  const model = config?.model ? MODEL_NAMES[config.model] || config.model : '…';

  const send = async (method, args, value, okText) => {
    setBusy(true);
    setStatus({ text: 'Confirm in your wallet…' });
    // Once signed, the wait is the chain: say so instead of looking stuck.
    const slow = setTimeout(() => setStatus((cur) => (cur && !cur.err && !cur.txHash
      ? { text: 'Sent. Waiting for it to land in a block, the network is slow right now (about a minute)…' }
      : cur)), 8000);
    try {
      const { txHash } = await sendGovTx({ client, from: address, method, args, value, to: ASK_AI });
      setStatus({ text: okText, txHash });
      refresh();
      return true;
    } catch (err) {
      setStatus({ text: scrubAddresses(err?.message || String(err)), err: true, txHash: err?.txHash });
      return false;
    } finally {
      clearTimeout(slow);
      setBusy(false);
    }
  };

  const ask = async () => {
    const q = question.trim();
    if (q.length < 3) return setStatus({ text: 'Ask something a little longer.', err: true });
    if (fee == null) return setStatus({ text: 'Still loading the fee, try again in a second.', err: true });
    if (await send('ask', [q], fee, 'Asked. The answer shows up below in a few seconds.')) setQuestion('');
  };

  const refund = (id) => send('refund', [id], 0n, 'Refund sent.');

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
      <div>
        <div className="border border-[#EFEDE8] bg-white rounded-[24px] overflow-hidden p-5">
          <label htmlFor="q" className="text-[12px] uppercase tracking-[0.06em] text-[#8E8E88] font-bold">Your question</label>
          <textarea
            id="q"
            value={question}
            maxLength={MAX_QUESTION}
            onChange={(e) => setQuestion(e.target.value)}
            rows={4}
            placeholder="What is a validator, in one sentence?"
            className="mt-2 w-full rounded-[18px] bg-[#F3F5F9] border border-transparent focus:bg-white focus:border-[#4949DF]/40 outline-none p-4 text-[15px] text-[#323232] resize-none transition"
          />
          <div className="flex items-center justify-between mt-2 text-[13px] text-[#8E8E88] leading-relaxed font-medium">
            <span>{question.length}/{MAX_QUESTION}</span>
            <span>{fee != null ? `${fmtAse(fee)} ASE per question` : '…'}</span>
          </div>
          <div className="mt-4">
            {connected ? (
              <button onClick={ask} disabled={busy} className="w-full disabled:opacity-50">
                <CornerBrackets color="#CDEBD6" size={12} thickness={1} className="flex items-center justify-center h-12 px-8 cursor-pointer">
                  <span className="text-[13px] font-medium text-[#29995C] tracking-[0.06em] uppercase">
                    {busy ? 'Working…' : `Ask · ${fee != null ? fmtAse(fee) : '…'} ASE`}
                  </span>
                </CornerBrackets>
              </button>
            ) : (
              <button onClick={openConnect} className="w-full">
                <CornerBrackets color="#C9C5BE" size={12} thickness={1} className="flex items-center justify-center h-12 px-8 cursor-pointer">
                  <span className="text-[13px] font-medium text-[#4F4F4A] tracking-[0.06em] uppercase">Connect wallet to ask</span>
                </CornerBrackets>
              </button>
            )}
          </div>
          {status && (
            <p className={`mt-3 font-dm-mono text-[12px] ${status.err ? 'text-[#C0504D]' : 'text-[#77776F]'}`}>
              {status.text}
              {status.txHash && (
                <>
                  {' '}
                  <Link href={txPath(status.txHash)} className="underline hover:text-[#4949DF]">{shortHash(status.txHash, 8, 6)}</Link>
                </>
              )}
            </p>
          )}
          <dl className="mt-5 pt-4 border-t border-[#E8E6E1] grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 font-dm-mono text-[11px]">
            <dt className="text-[#8E8E88]">Model</dt>
            <dd className="text-[#4F4F4A]">{model}, via Asentum</dd>
            <dt className="text-[#8E8E88]">Contract</dt>
            <dd className="truncate"><Link href={`/address/${ASK_AI}`} className="text-[#4F4F4A] hover:text-[#4949DF] hover:underline">{ASK_AI}</Link></dd>
            <dt className="text-[#8E8E88]">Asked so far</dt>
            <dd className="text-[#4F4F4A]">{config?.asked ?? '…'}</dd>
          </dl>
          <p className="mt-4 text-[12px] leading-[1.6] text-[#6A6A66]">
            Testnet ASE only. Your question goes on chain in your transaction, then the Worker writes the
            answer on chain in its own transaction a little later. Both are public. If the AI fails or
            doesn&apos;t answer within 10 minutes, a button appears to take your ASE back.
          </p>
        </div>

        {connected && (
          <div className="mt-8">
            <p className="text-[12px] uppercase tracking-[0.06em] text-[#6A6A66] mb-3 font-bold">Your questions</p>
            <div className="space-y-3">
              {mine.length === 0 && <p className="text-[13px] text-[#8E8E88]">No questions yet.</p>}
              {mine.map(({ q, job }) => (
                <QuestionCard key={q.id} q={q} job={job} mine onRefund={refund} busy={busy} />
              ))}
            </div>
          </div>
        )}
      </div>

      <div>
        <p className="text-[12px] uppercase tracking-[0.06em] text-[#6A6A66] mb-3 font-bold">Recent questions</p>
        <div className="space-y-3">
          {recent.length === 0 && <p className="text-[13px] text-[#8E8E88]">No questions yet. Be the first.</p>}
          {recent.map(({ q, job }) => (
            <QuestionCard key={q.id} q={q} job={job} />
          ))}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default function AskPage() {
  return (
    <Layout
      title="Build an on-chain AI app"
      description="Ask the AI, live on Asentum, and a step by step guide to building your own API-wrapper app in the Asentum IDE with Vault secrets and the chain cron, hosted entirely on chain."
    >
      {/* Hero: same split layout as the asentum.com homepage */}
      <section className="relative min-h-[90vh] flex items-center px-[4%] md:py-20 overflow-hidden hero-bg">
        <div className="w-full w-full flex items-end min-h-[70vh]">
          <div className="w-full lg:w-[55%] space-y-4 md:space-y-8 text-center lg:text-left pb-0">
            <p className="text-[12px] tracking-[0.06em] uppercase text-[#29995C] font-bold">Build guide · Cron + Vault</p>
            <h1 className="text-[28px] md:text-[48px] font-bold tracking-tight leading-[1.15] fig">
              <span className="text-[#6A6A6A]">Build an AI app that calls a paid API, </span>
              <span className="text-[#323232]">hosted entirely on chain.</span>
            </h1>
            <p className="text-sm text-[#4F4F4A] leading-relaxed max-w-xl md:px-0 px-4 mx-auto lg:mx-0 font-medium">
              Ask the AI is one contract. It takes a question and a fee, has the Vault call OpenRouter
              with an API key nobody can read, and lets the chain cron clean up after it. No server, no
              backend, no key in your code. Try it below, then build your own in the IDE in about ten minutes.
            </p>
            <div className="flex flex-col sm:flex-row items-center justify-center lg:justify-start md:gap-8 gap-4">
              <a href="#try">
                <CornerBrackets color="#C9C5BE" size={12} thickness={1} className="flex items-center justify-center h-12 px-8 cursor-pointer">
                  <span className="text-[13px] font-medium text-[#4F4F4A] tracking-[0.06em] uppercase">Try it live</span>
                </CornerBrackets>
              </a>
              <a href="#walkthrough">
                <CornerBrackets color="#CDEBD6" size={12} thickness={1} className="flex items-center justify-center h-12 px-8 cursor-pointer">
                  <span className="text-[13px] font-medium text-[#29995C] tracking-[0.06em] uppercase">Read the guide</span>
                </CornerBrackets>
              </a>
              <a href={IDE_TEMPLATE_URL} target="_blank" rel="noopener noreferrer" className="font-dm-mono text-[13px] font-medium text-[#77776F] hover:text-[#4949DF] tracking-[0.15em] hover:underline transition-colors">
                Open the IDE
              </a>
            </div>
          </div>
        </div>
      </section>

      {/* Live demo */}
      <section id="try" className="scroll-mt-20 px-[4%] py-16 border-t border-[#EFEDE8]">
        <div className="w-full">
          <p className="text-[12px] uppercase tracking-[0.06em] text-[#29995C] mb-2 font-bold">Live on testnet</p>
          <h2 className="fig font-bold text-[24px] md:text-[32px] text-[#323232] tracking-tight mb-8">Ask the AI</h2>
          <Demo />
        </div>
      </section>

      {/* Walkthrough */}
      <section id="walkthrough" className="scroll-mt-20 px-[4%] py-16 border-t border-[#EFEDE8]">
        <div className="w-full grid grid-cols-1 lg:grid-cols-[220px_1fr] gap-12">
          <aside className="hidden lg:block">
            <nav className="sticky top-24 space-y-2">
              <p className="text-[12px] uppercase tracking-[0.06em] text-[#8E8E88] mb-3 font-bold">On this page</p>
              {TOC.map(([id, label], i) => (
                <a key={id} href={`#${id}`} className="block font-dm-mono text-[12px] text-[#6A6A66] hover:text-[#4949DF] transition-colors">
                  <span className="text-[#C9C5BE] mr-2">{String(i).padStart(2, '0')}</span>{label}
                </a>
              ))}
            </nav>
          </aside>

          <article className="max-w-3xl min-w-0">
            <Step id="overview" n="0" title="What we are building">
              <p>
                An API-wrapper app: people pay a small fee in ASE, and your app calls a paid outside API for them,
                here an AI model on OpenRouter. Normally that needs a server, because the API key has to live
                somewhere secret. On Asentum it doesn&apos;t, and you can build the whole thing in your browser in
                the <A href="https://ide.asentum.com">Asentum IDE</A>, without installing anything.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Piece name="Your contract" role="From the IDE template">
                  Takes the question and the fee, keeps the records, and asks the Vault to make the call.
                </Piece>
                <Piece name="Vault" role="IDE · Vault page">
                  Holds your API key encrypted. Only the contracts you allow can have it used for them.
                </Piece>
                <Piece name="Worker" role="Hosted by Asentum">
                  Unlocks the key in memory, makes the HTTPS call, and writes the response back on chain.
                </Piece>
                <Piece name="Cron" role="IDE · Cron page">
                  Calls your contract on a timer, so the housekeeping happens with nobody pressing a button.
                </Piece>
              </div>
              <p>
                You need a wallet with some testnet ASE (the{' '}
                <A href="https://airdrop.asentum.com">faucet</A> has it) and about ten minutes. The demo above is
                exactly what you&apos;ll end up with.
              </p>
            </Step>

            <Step id="key" n="1" title="Get your own API key">
              <p>
                Your app runs on your key and your credit, so make one for it. Sign in at{' '}
                <A href="https://openrouter.ai">openrouter.ai</A>, add a few dollars of credit, then open{' '}
                <span className="text-[#323232]">Keys</span> and create a key. It starts with <C>sk-or-</C>.
              </p>
              <p>
                A good habit: give this key a monthly spending limit on OpenRouter. Gemini 2.5 Flash Lite, the model
                we use, costs a tiny fraction of a cent per answer, so a few dollars goes a very long way.
              </p>
            </Step>

            <Step id="deploy" n="2" title="Deploy from the IDE">
              <p>
                Open the <A href={IDE_TEMPLATE_URL}>Ask the AI template</A> in the IDE. The whole contract is in the
                editor, ready to go. Connect your wallet in the top right, then press{' '}
                <span className="text-[#323232]">Deploy</span> and confirm in your wallet.
              </p>
              <p>
                When it lands, the IDE switches to your deployed contract. Its address (starting <C>ase1</C>) is at
                the top of the Interact tab and in the console. Copy it, you need it in the next two steps.
              </p>
            </Step>

            <Step id="secret" n="3" title="Add your key to the Vault">
              <p>
                Open the <A href={IDE_VAULT_URL}>Vault page</A> in the IDE and fill in{' '}
                <span className="text-[#323232]">Add a secret</span>. Put the whole header value in, with{' '}
                <C>Bearer</C> and a space in front of the key, because the Worker sends it exactly as you stored it.
              </p>
              <Screen
                place="ide.asentum.com/vault"
                title="Add a secret"
                fields={[
                  ['Name', 'openrouter', 'Just a label for you.'],
                  ['Value', 'Bearer sk-or-••••••••••••', 'Hidden as you type.'],
                  ['Contracts that may use it', 'ase1… (your contract from step 2)'],
                ]}
                button="ADD SECRET"
              />
              <p>
                Your key is encrypted in your browser before anything is sent, so what goes on chain can only be
                opened by the Worker. Only the contracts you list can have it used for them, so nobody else can spend
                your credit. When it&apos;s saved, the page shows a <span className="text-[#323232]">secret id</span>{' '}
                (sid). Copy it. The sid isn&apos;t secret, it just points at your encrypted key.
              </p>
            </Step>

            <Step id="init" n="4" title="Set the contract up">
              <p>
                Back in the IDE, on the Interact tab, open <C>init</C> and fill it in. This runs once and tells your
                contract which secret to use, where the Vault is, what to charge and which model to ask.
              </p>
              <Screen
                place="ide.asentum.com · Interact"
                title="init"
                fields={[
                  ['sid', 'the secret id from step 3'],
                  ['vault', VAULT, 'The Vault itself. Same for everyone.'],
                  ['feeAse', '5', 'What each question costs, in ASE.'],
                  ['model', 'google/gemini-2.5-flash-lite', 'Any OpenRouter model id works.'],
                ]}
                button="RUN"
              />
              <p>
                Whoever runs <C>init</C> becomes the operator: the only wallet that can change the fee or model
                later with <C>setConfig</C>, and take the fees out with <C>withdraw</C>.
              </p>
            </Step>

            <Step id="cron" n="5" title="Schedule the sweep">
              <p>
                Each wallet can have two questions waiting at a time. <C>sweep()</C> closes questions older than 10
                minutes, so people can ask again. Rather than run it yourself, let the chain do it. Open the{' '}
                <A href={IDE_CRON_URL}>Cron page</A> and press <span className="text-[#323232]">New job</span>.
              </p>
              <Screen
                place="ide.asentum.com/cron"
                title="New cron job"
                fields={[
                  ['Contract', 'ase1… (your contract)'],
                  ['Method', 'sweep'],
                  ['Arguments', '[]'],
                  ['Start in (minutes)', '2'],
                  ['Repeat every (minutes)', '5'],
                  ['Max runs', '0', 'Keeps going until the escrow runs out.'],
                  ['Escrow (ASE)', '5', 'Pays each run. Cancel any time and the rest comes back.'],
                ]}
                button="SCHEDULE"
              />
              <p>
                A sweep uses very little gas, so 5 ASE of escrow lasts a very long time. The Cron page shows when it
                runs next and how much escrow is left, and you can top it up or cancel it there.
              </p>
            </Step>

            <Step id="try" n="6" title="Ask it something">
              <p>
                On the Interact tab, open <C>ask</C>, type a question, and put <C>5</C> in the ASE value box (the fee
                has to match exactly). Run it and confirm in your wallet.
              </p>
              <p>
                A few seconds later the answer is on chain. To see it, open the Vault page, pick your job under{' '}
                <span className="text-[#323232]">Recent jobs</span>, and read the{' '}
                <span className="text-[#323232]">Response</span>. Or call the free views <C>recent</C> and{' '}
                <C>question</C> on the Interact tab: each question has a <C>jobId</C>, and the answer sits on that
                Vault job.
              </p>
              <p>
                That&apos;s a working, paid AI app with no server. To put a page in front of it, like the demo at the
                top of this page, read <C>recent()</C> from your contract and each job&apos;s response from the Vault,
                and send <C>ask</C> through the visitor&apos;s wallet.
              </p>
            </Step>

            <Step id="code" n="7" title="How the code works">
              <p>
                Asentum contracts are plain JavaScript. The object at the end of the file is the contract: each
                function is a method. <C>storage</C> keeps data between calls, <C>msg</C> says who called and how
                much ASE they sent, <C>chain</C> gives the block number and time, and <C>assert</C> undoes the whole
                call with a message if something is wrong.
              </p>
              <p>
                <span className="text-[#323232]">Asking.</span> <C>ask()</C> checks the question and the fee, then
                writes out the exact HTTP request it wants made: URL, headers, body. The API key isn&apos;t in it.{' '}
                <C>secretAs</C> tells the Worker to put the key in the <C>Authorization</C> header. <C>E(vault)</C>{' '}
                calls the Vault, and <C>requestDecryption</C> opens the job. The Vault checks your contract is
                allowed to use that secret before anything happens.
              </p>
              <Code code={CODE_ASK} file="ask-ai.js · ask()" />
              <p>
                <span className="text-[#323232]">Cleaning up.</span> <C>sweep()</C> walks the open questions and closes
                the old ones. It only touches the contract&apos;s own storage, which keeps it cheap and safe to run on
                a timer.
              </p>
              <Code code={CODE_SWEEP} file="ask-ai.js · sweep()" />
              <p>
                <span className="text-[#323232]">Refunds.</span> If the AI call failed, or never came back within 10
                minutes, the asker calls <C>refund()</C>. It asks the Vault what happened to the job and sends the fee
                back with <C>transfer</C>. The demo above shows a button for this automatically.
              </p>
              <Code code={CODE_REFUND} file="ask-ai.js · refund()" />
            </Step>

            <Step id="run" n="8" title="Running it">
              <ul className="list-disc pl-5 space-y-2">
                <li>
                  <span className="text-[#323232]">Fees.</span> Fees collect in the contract. Take them out with{' '}
                  <C>withdraw</C> (amount in ASE) to cover your API bill.
                </li>
                <li>
                  <span className="text-[#323232]">Changing the key.</span> On the Vault page, open your secret and use{' '}
                  <span className="text-[#323232]">Replace value</span>. The sid stays the same, so the contract keeps
                  working.
                </li>
                <li>
                  <span className="text-[#323232]">Fee and model.</span> <C>setConfig</C> changes the fee, the model
                  or the answer length, no redeploy needed.
                </li>
                <li>
                  <span className="text-[#323232]">Answer length.</span> The Worker returns the first 1,024 characters
                  of the API&apos;s response, so ask the API for short answers or just the fields you need.
                </li>
                <li>
                  <span className="text-[#323232]">Trust.</span> The Worker is run by Asentum. Your key is never on chain
                  in readable form and only your contracts can use it, but the Worker does see it in memory while it
                  makes the call.
                </li>
                <li>
                  <span className="text-[#323232]">Beyond AI.</span> Nothing here is AI specific. Change the URL, body
                  and header and the same pattern works for any API with a key: weather, prices, search, email,
                  images.
                </li>
              </ul>
              <div className="pt-4">
                <a href={IDE_TEMPLATE_URL} target="_blank" rel="noopener noreferrer" className="inline-block">
                  <CornerBrackets color="#CDEBD6" size={12} thickness={1} className="flex items-center justify-center h-12 px-8 cursor-pointer">
                    <span className="text-[13px] font-medium text-[#29995C] tracking-[0.06em] uppercase">Open the template in the IDE</span>
                  </CornerBrackets>
                </a>
              </div>
            </Step>
          </article>
        </div>
      </section>
    </Layout>
  );
}

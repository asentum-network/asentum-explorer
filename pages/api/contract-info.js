// asentum-explorer · /api/contract-info?address=0x...
// Server-side contract introspection using only existing node RPC — no chain
// changes. Returns: on-chain JS source (eth_getCode is the readable source on
// Asentum), whether a cron job targets it (CronRegistry 0x06), and whether it
// reads Vault secrets (source references the Vault / requestDecryption).

const RPC = process.env.CONTRACT_INFO_RPC || 'http://204.168.132.194:8545';
const CRON = '0x0000000000000000000000000000000000000006';
const VAULT = '0x0000000000000000000000000000000000000008';

async function jsonRpc(method, params) {
  const r = await fetch(RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const j = await r.json();
  return j.result;
}

async function view(contract, method, args) {
  const r = await fetch(`${RPC}/view`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ contract, method, args }),
  });
  const j = await r.json();
  return j.ok ? j.returnValue : null;
}

function hexToUtf8(hex) {
  const clean = hex && hex.startsWith('0x') ? hex.slice(2) : hex || '';
  if (!clean || clean.length % 2 !== 0) return null;
  const buf = Buffer.from(clean, 'hex');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return null; }
}

export default async function handler(req, res) {
  const addr = String(req.query.address || '').toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(addr)) return res.status(400).json({ error: 'bad address' });
  try {
    const code = (await jsonRpc('eth_getCode', [addr, 'latest'])) || '0x';
    const isContract = code && code !== '0x' && code !== '0x0';
    if (!isContract) return res.status(200).json({ isContract: false });

    const source = hexToUtf8(code);
    // Vault usage: the contract's own source references the Vault contract or
    // calls requestDecryption (the on-chain "fetch me a secret" action).
    const usesVault = !!source && (
      source.includes(VAULT) ||
      source.includes('0000000000000000000000000000000000000008') ||
      /requestDecryption/.test(source)
    );

    // Cron: scan the registry for a job whose target is this contract. Jobs are
    // small and id-sequential; stop after a run of misses.
    let cron = null;
    let misses = 0;
    for (let id = 1; id <= 200 && misses < 5; id++) {
      const job = await view(CRON, 'getJob', [String(id)]);
      if (!job) { misses++; continue; }
      misses = 0;
      if (job.target && job.target.toLowerCase() === addr) {
        cron = { id: job.id, method: job.method, intervalMs: job.intervalSec, runsLeft: job.runsLeft, maxRuns: job.maxRuns };
        break;
      }
    }

    res.setHeader('Cache-Control', 's-maxage=15, stale-while-revalidate=60');
    return res.status(200).json({
      isContract: true,
      source,
      codeSize: Math.floor((code.length - 2) / 2),
      usesVault,
      cron,
    });
  } catch (err) {
    return res.status(200).json({ isContract: null, error: String(err && err.message || err) });
  }
}

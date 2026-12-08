// asentum-explorer · Proxy to the status collector (status/, 127.0.0.1:3003).
// Read paths only, GET only, same as the indexer proxy.
//
// milkie · 2026

const STATUS_URL = process.env.STATUS_URL || 'http://127.0.0.1:3003';
const ALLOWED = /^(summary|history|daily|hourly|samples|incidents)$/;
const PARAMS = ['component', 'days', 'hours', 'limit', 'bucket'];

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return res.status(405).json({ error: 'method not allowed' });
  }
  const { path = [], ...query } = req.query;
  const sub = Array.isArray(path) ? path.join('/') : String(path);
  if (!ALLOWED.test(sub)) return res.status(404).json({ error: 'not found' });
  const qs = new URLSearchParams();
  for (const k of PARAMS) if (query[k] != null) qs.set(k, String(query[k]).slice(0, 40));
  try {
    const up = await fetch(`${STATUS_URL}/${sub}${qs.toString() ? `?${qs}` : ''}`, { signal: AbortSignal.timeout(5000) });
    res.status(up.status);
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'public, max-age=30');
    res.send(await up.text());
  } catch {
    res.status(502).json({ error: 'status service unreachable' });
  }
}

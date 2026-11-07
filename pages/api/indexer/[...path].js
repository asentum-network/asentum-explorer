// asentum-explorer · Proxy to the sibling indexer service.
// The indexer binds to 127.0.0.1 only; browsers reach it via this proxy
// on the same origin as the explorer, so no CORS is needed.
//
// 2026-09-20: forwards only the read paths the explorer uses, GET only.
// The old catch-all passed any method, path and body straight through,
// so anything added to the indexer later would have been public at once
// (support ticket e8d782).
//
// milkie · 2026

const INDEXER_URL = process.env.INDEXER_URL || 'http://127.0.0.1:3002';

const ALLOWED = [
  /^health$/,
  /^stats$/,
  /^txs\/recent$/,
  /^contracts$/,
  /^validators\/proposer-stats$/,
  /^address\/[A-Za-z0-9]{1,64}(\/[a-z]{1,20})?$/,
  /^address\/[A-Za-z0-9]{1,64}\/nft-transfers$/,
  /^tx\/0x[0-9a-fA-F]{64}\/(transfers|nfts)$/,
  /^nft\/collections$/,
  /^nft\/collection\/[A-Za-z0-9]{1,64}(\/transfers)?$/,
  /^nft\/token\/[A-Za-z0-9]{1,64}\/[0-9]{1,78}$/,
  /^names\/(status|primary|recent)$/,
  /^names\/name\/@?[A-Za-z0-9-]{1,30}$/,
  /^names\/address\/[A-Za-z0-9]{1,64}$/,
  /^token\/[A-Za-z0-9]{1,64}\/holders$/,
];

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return res.status(405).json({ error: 'method not allowed' });
  }
  const { path = [], ...query } = req.query;
  const subPath = Array.isArray(path) ? path.join('/') : String(path);
  if (!ALLOWED.some((re) => re.test(subPath))) {
    return res.status(404).json({ error: 'not found' });
  }
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v == null) continue;
    if (Array.isArray(v)) v.forEach((x) => qs.append(k, String(x).slice(0, 200)));
    else qs.append(k, String(v).slice(0, 200));
  }
  const url = `${INDEXER_URL}/${subPath}${qs.toString() ? `?${qs}` : ''}`;

  try {
    const upstream = await fetch(url, { method: 'GET' });
    const text = await upstream.text();
    res.status(upstream.status);
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json');
    res.send(text);
  } catch (err) {
    res.status(502).json({ error: 'indexer unreachable', detail: err?.message });
  }
}

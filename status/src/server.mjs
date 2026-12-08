// asentum-status · Read-only HTTP API on loopback. The explorer proxies it at
// /api/status/* (pages/api/status/[...path].js), GET only.
//   /summary                       overall state, every component, uptime 24 h / 90 d
//   /daily?component=&days=90      daily bars (seconds ok / degraded / down)
//   /hourly?component=&hours=48    worst state per hour
//   /samples?component=&hours=24   raw minute samples, for a chart
//   /incidents?component=&limit=20 newest first
//   /history?hours=72&bucket=      every component bucketed (state bars,
//                                  uptime, chart series, incidents) for the
//                                  status page; bucket in minutes, optional
//
// milkie · 2026

import http from 'node:http';
import { summary, dailyBars, hourlyBars, samplesOf, incidents, history } from './store.mjs';

export function startServer({ db, components, port, host }) {
  const known = new Set(components.map((c) => c.id));
  const int = (v, def, max) => Math.min(max, Math.max(1, parseInt(v ?? def, 10) || def));
  // /history scans up to two weeks of samples; one answer per query is
  // reused for 30 s, the same time the explorer proxy lets browsers cache it.
  const cache = new Map();
  const cached = (key, fn) => {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < 30_000) return hit.body;
    const body = fn();
    if (cache.size > 50) cache.clear();
    cache.set(key, { at: Date.now(), body });
    return body;
  };
  const server = http.createServer((req, res) => {
    const send = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'public, max-age=30' });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'GET') return send(405, { error: 'GET only' });
    const u = new URL(req.url, 'http://x');
    const c = u.searchParams.get('component');
    if (c != null && !known.has(c)) return send(404, { error: 'unknown component' });
    try {
      switch (u.pathname) {
        case '/summary': return send(200, summary(db, components));
        case '/daily': return c ? send(200, { component: c, days: dailyBars(db, c, int(u.searchParams.get('days'), 90, 365)) }) : send(400, { error: 'component needed' });
        case '/hourly': return c ? send(200, { component: c, hours: hourlyBars(db, c, int(u.searchParams.get('hours'), 48, 336)) }) : send(400, { error: 'component needed' });
        case '/samples': return c ? send(200, { component: c, samples: samplesOf(db, c, int(u.searchParams.get('hours'), 24, 336)) }) : send(400, { error: 'component needed' });
        case '/history': {
          const hours = int(u.searchParams.get('hours'), 72, 336);
          const bucket = parseInt(u.searchParams.get('bucket') ?? '', 10) || null;
          return send(200, cached(`h${hours}b${bucket}`, () => history(db, components, { hours, bucketMin: bucket })));
        }
        case '/incidents': return send(200, { incidents: incidents(db, { component: c, limit: int(u.searchParams.get('limit'), 20, 200) }) });
        default: return send(404, { error: 'not found' });
      }
    } catch (err) {
      return send(500, { error: 'status store error' });
    }
  });
  server.listen(port, host);
  return server;
}

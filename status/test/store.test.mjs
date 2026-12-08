// Status history: uptime credit, incidents open after 3 bad checks and close
// after 3 good ones, bars fill gaps. Run: node --test test/*.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, record, summary, dailyBars, hourlyBars, incidents, history, publicText } from '../src/store.mjs';

const C = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];
const T0 = Date.UTC(2026, 11, 6, 10, 0, 0);
const MIN = 60_000;

function withStore(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'status-'));
  const db = openStore(join(dir, 's.db'));
  try { fn(db); } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
}

test('incident opens after 3 bad checks, keeps the worst state, closes after 3 good', () => withStore((db) => {
  const seq = ['ok', 'degraded', 'degraded', 'down', 'degraded', 'ok', 'ok', 'ok', 'ok'];
  seq.forEach((s, i) => record(db, T0 + i * MIN, { a: { state: s, value: i, detail: 'd' + i }, b: { state: 'ok' } }));
  const inc = incidents(db);
  assert.equal(inc.length, 1);
  assert.equal(inc[0].component, 'a');
  assert.equal(inc[0].started, T0 + 1 * MIN);
  assert.equal(inc[0].worst, 'down');
  assert.equal(inc[0].detail, 'd3');
  assert.equal(inc[0].ended, T0 + 5 * MIN);
}));

test('one or two bad checks do not open an incident', () => withStore((db) => {
  ['ok', 'down', 'down', 'ok', 'down', 'ok'].forEach((s, i) => record(db, T0 + i * MIN, { a: { state: s } }));
  assert.equal(incidents(db).length, 0);
}));

test('uptime credits the minutes between checks, degraded counts as up, gaps capped at 5 min', () => withStore((db) => {
  record(db, T0, { a: { state: 'ok' } });
  record(db, T0 + MIN, { a: { state: 'ok' } });
  record(db, T0 + 2 * MIN, { a: { state: 'degraded' } });
  record(db, T0 + 3 * MIN, { a: { state: 'down' } });
  record(db, T0 + 63 * MIN, { a: { state: 'down' } }); // collector was off an hour: only 5 min counted
  const bars = dailyBars(db, 'a', 3, T0 + 63 * MIN);
  assert.equal(bars.length, 3);
  assert.deepEqual(bars[0], { day: '2026-12-04', ok_s: 0, degraded_s: 0, down_s: 0 });
  assert.deepEqual({ ...bars[2] }, { day: '2026-12-06', ok_s: 60, degraded_s: 60, down_s: 360 });
  const s = summary(db, C, T0 + 63 * MIN);
  assert.equal(s.overall, 'down');
  const a = s.components.find((c) => c.id === 'a');
  assert.equal(a.state, 'down');
  assert.equal(Math.round(a.uptime90 * 1000), Math.round((120 / 480) * 1000));
  assert.equal(s.components.find((c) => c.id === 'b').state, 'unknown');
}));

test('hourly bars keep the worst state of each hour', () => withStore((db) => {
  record(db, T0 + 5 * MIN, { a: { state: 'ok' } });
  record(db, T0 + 6 * MIN, { a: { state: 'degraded' } });
  record(db, T0 + 65 * MIN, { a: { state: 'ok' } });
  const h = hourlyBars(db, 'a', 3, T0 + 2 * 3600_000);
  assert.deepEqual(h.map((b) => b.state), [null, 'degraded', 'ok']);
}));

test('history buckets states, block time and series from the first sample on', () => withStore((db) => {
  const comps = [{ id: 'chain.blocks' }, { id: 'chain.finality' }, { id: 'rpc.public' }];
  for (let i = 0; i < 90; i++) {
    const t = T0 + i * MIN;
    const down = i === 40;
    record(db, t, {
      'chain.blocks': down ? { state: 'down', detail: 'Chain not answering' } : { state: 'ok', value: 0, detail: `At block ${(1000 + i * 24).toLocaleString('en-US')}` },
      'chain.finality': { state: i >= 70 ? 'degraded' : 'ok', value: i >= 70 ? 30 : 3, detail: 'x' },
      'rpc.public': { state: 'ok', value: 100 + i, detail: 'y' },
    });
  }
  const h = history(db, comps, { hours: 48, bucketMin: 30 }, T0 + 90 * MIN);
  assert.equal(h.from, T0);
  assert.equal(h.count, 3);
  assert.equal(h.components['chain.blocks'].states, 'oxo');
  assert.deepEqual(h.components['chain.blocks'].bad, [[1, 'down', 1, 30, 'Chain not answering']]);
  assert.equal(h.components['chain.finality'].states, 'ood');
  assert.equal(h.components['chain.blocks'].up, Math.round((89 / 90) * 1e5) / 1e5);
  assert.deepEqual(h.series.blockTime, [2.5, 2.5, 2.5]);
  assert.deepEqual(h.series.finality, [[3, 3], [3, 3], [21, 30]]);
  assert.equal(h.series.rpc[0][1], 129);
}));

test('public text never names a server', () => {
  const addr = [203, 0, 113, 9].join('.'); // documentation range, built so the repo holds no address
  assert.equal(publicText(`connect ECONNREFUSED ${addr}:8545`), 'connect ECONNREFUSED a server');
  assert.equal(publicText('GET http://node.internal:8545/v3/heads failed'), 'GET a server failed');
  assert.equal(publicText('At block 2,268,699'), 'At block 2,268,699');
});

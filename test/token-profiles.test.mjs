// node --test test/token-profiles.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { safeMediaUrl, normalizeProfile, parseHexList, profilesFromBatch, createProfileCache, xLink, safeLink } from '../lib/token-profiles.mjs';

const A = '0x' + 'a'.repeat(40);
const B = '0x' + 'b'.repeat(40);
const LOGO = 'https://developers.asentum.com/api/capi/public/media/abc123.png';

test('media allowlist', () => {
  assert.equal(safeMediaUrl(LOGO), LOGO);
  assert.equal(safeMediaUrl('http://developers.asentum.com/api/capi/public/media/x.png'), null);
  assert.equal(safeMediaUrl('https://evil.com/api/capi/public/media/x.png'), null);
  assert.equal(safeMediaUrl('https://developers.asentum.com.evil.com/api/capi/public/media/x.png'), null);
  assert.equal(safeMediaUrl('https://developers.asentum.com/api/capi/public/media/../../x'), null);
  assert.equal(safeMediaUrl('https://developers.asentum.com/api/capi/private/x.png'), null);
  assert.equal(safeMediaUrl('javascript:alert(1)'), null);
  assert.equal(safeMediaUrl(null), null);
  assert.equal(safeMediaUrl('https://developers.asentum.com/api/capi/public/media/a"onerror=x'), null);
});

test('links', () => {
  assert.equal(safeLink('https://example.com'), 'https://example.com/');
  assert.equal(safeLink('http://example.com'), null);
  assert.equal(safeLink('javascript:alert(1)'), null);
  assert.equal(xLink('@asentum'), 'https://x.com/asentum');
  assert.equal(xLink('https://twitter.com/asentum'), 'https://x.com/asentum');
  assert.equal(xLink('bad handle!'), null);
});

test('normalizeProfile', () => {
  assert.equal(normalizeProfile(null), null);
  assert.equal(normalizeProfile({ name: 'X' }), null, 'verified must be true');
  const p = normalizeProfile({ name: ' Aura ', symbol: 'AURA', logoUrl: 'https://cdn.example/x.png', description: '<b>hi</b>', website: 'https://aura.example', x: '@aura', verified: true });
  assert.equal(p.name, 'Aura');
  assert.equal(p.logoUrl, null);
  assert.equal(p.description, '<b>hi</b>', 'kept as text; React escapes it');
  assert.equal(p.x, 'https://x.com/aura');
});

test('parseHexList dedups, filters and caps at 100', () => {
  assert.deepEqual(parseHexList([A, A.toUpperCase().replace('0X', '0x'), 'junk', B]), [A, B]);
  const many = Array.from({ length: 150 }, (_, i) => '0x' + i.toString(16).padStart(40, '0'));
  assert.equal(parseHexList(many).length, 100);
});

test('profilesFromBatch keeps only asked, verified tokens', () => {
  const out = profilesFromBatch({ ok: true, tokens: { [A.toUpperCase().replace('0X', '0x')]: { verified: true, logoUrl: LOGO, symbol: 'A' }, [B]: { verified: false } , ['0x' + 'c'.repeat(40)]: { verified: true } } }, [A, B]);
  assert.deepEqual(Object.keys(out), [A]);
  assert.equal(out[A].logoUrl, LOGO);
  assert.deepEqual(profilesFromBatch('nope', [A]), {});
});

test('cache: one batch for many, hits and misses cached, errors cached', async () => {
  let t = 0;
  const calls = [];
  let mode = 'ok';
  const c = createProfileCache({
    now: () => t,
    ttlMs: 60_000,
    fetchBatch: async (addrs) => {
      calls.push(addrs);
      if (mode === 'down') throw new Error('404');
      return { ok: true, tokens: { [A]: { verified: true, symbol: 'A' } } };
    },
  });
  let r = await c.get([A, B]);
  assert.deepEqual(calls, [[A, B]]);
  assert.deepEqual(Object.keys(r.tokens), [A]);
  assert.equal(r.available, true);
  r = await c.get([A, B]);
  assert.equal(calls.length, 1, 'served from cache');
  t = 61_000;
  mode = 'down';
  r = await c.get([A]);
  assert.equal(calls.length, 2);
  assert.deepEqual(r.tokens, {}, 'console down means no profile');
  assert.equal(r.available, false);
  r = await c.get([A]);
  assert.equal(calls.length, 2, 'a failure is cached too');
});

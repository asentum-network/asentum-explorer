// asentum-explorer · Native @usernames in the browser: is the registry live,
// the primary @name of the addresses on screen, and registry reads.
//
// Names stay hidden until the node says they are live: GET /name-of answers
// { active: false } before the flag day and 404 on a node older than 0.9.0;
// both mean "no names". The primary names of the addresses a page shows come
// from the indexer in one batched request per render, cached for a few
// minutes, so showing @names costs about nothing.
//
// milkie · 2026

import { useEffect, useState } from 'react';
import { RPC_URL } from '@/lib/rpc';
import { toAse1 } from '@/lib/format';
import { NAME_REGISTRY_ASE1, NAME_REGISTRY_HEX, NAMES_ACTIVATION_BLOCK, normalizeName } from '@/lib/names.mjs';

const RPC = RPC_URL.replace(/\/+$/, '');

// ---- status ------------------------------------------------------------------

const STATUS_TTL_MS = 30_000;
let statusCache = null; // { at, value }
let statusInflight = null;

/**
 * { supported, active, activatesAt } from the node. supported is false on a
 * node without names (404), null when the node could not be reached.
 */
export function fetchNamesStatus({ fresh = false } = {}) {
  if (!fresh && statusCache && Date.now() - statusCache.at < STATUS_TTL_MS) return Promise.resolve(statusCache.value);
  if (statusInflight) return statusInflight;
  statusInflight = (async () => {
    let value;
    try {
      const r = await fetch(`${RPC}/name-of/${NAME_REGISTRY_ASE1}`);
      if (r.status === 404) value = { supported: false, active: false, activatesAt: NAMES_ACTIVATION_BLOCK };
      else if (!r.ok) value = statusCache?.value || { supported: null, active: false, activatesAt: NAMES_ACTIVATION_BLOCK };
      else {
        const j = await r.json();
        const at = j?.activatesAt != null && /^\d+$/.test(String(j.activatesAt)) ? Number(j.activatesAt) : NAMES_ACTIVATION_BLOCK;
        value = { supported: true, active: j?.active === true, activatesAt: at };
      }
    } catch {
      value = statusCache?.value || { supported: null, active: false, activatesAt: NAMES_ACTIVATION_BLOCK };
    }
    statusCache = { at: Date.now(), value };
    statusInflight = null;
    return value;
  })();
  return statusInflight;
}

/** The status, re-read every `pollMs` (0 = once). null until the first answer. */
export function useNamesStatus(pollMs = 0) {
  const [s, setS] = useState(statusCache?.value || null);
  useEffect(() => {
    let alive = true;
    const load = (fresh) => fetchNamesStatus({ fresh }).then((v) => { if (alive) setS(v); });
    load(false);
    const iv = pollMs > 0 ? setInterval(() => load(true), pollMs) : null;
    return () => { alive = false; if (iv) clearInterval(iv); };
  }, [pollMs]);
  return s;
}

// ---- primary names of addresses on screen ----------------------------------

const NAME_TTL_MS = 5 * 60_000;
const INACTIVE_TTL_MS = 60_000;
const MAX_CACHE = 5000;
const nameCache = new Map(); // ase1 -> { at, name }
let inactiveUntil = 0;
let queue = new Set();
let flushTimer = null;
const listeners = new Map(); // ase1 -> Set<fn>

function notify(a) {
  const ls = listeners.get(a);
  if (ls) for (const fn of ls) fn();
}

async function flush() {
  flushTimer = null;
  const batch = [...queue];
  queue = new Set();
  if (batch.length === 0) return;
  for (let i = 0; i < batch.length; i += 100) {
    const chunk = batch.slice(i, i + 100);
    let names = {};
    let ok = false;
    try {
      const qs = chunk.map((a) => `a=${encodeURIComponent(a)}`).join('&');
      const r = await fetch(`/api/indexer/names/primary?${qs}`);
      if (r.ok) {
        const j = await r.json();
        ok = j.active === true;
        if (!ok) inactiveUntil = Date.now() + INACTIVE_TTL_MS;
        names = j.names && typeof j.names === 'object' ? j.names : {};
      }
    } catch { /* treated as no names; retried after the TTL */ }
    const now = Date.now();
    for (const a of chunk) {
      const n = typeof names[a] === 'string' ? normalizeName(names[a]) : null;
      // A failed request, or one made before names are live, is cached
      // briefly so the page asks again soon without hammering the indexer.
      nameCache.set(a, { at: ok ? now : now - NAME_TTL_MS + INACTIVE_TTL_MS, name: n });
      notify(a);
    }
    if (nameCache.size > MAX_CACHE) {
      for (const k of [...nameCache.keys()].slice(0, nameCache.size - MAX_CACHE)) nameCache.delete(k);
    }
  }
}

function want(a) {
  queue.add(a);
  if (!flushTimer) flushTimer = setTimeout(flush, 30);
}

function cachedName(a) {
  const hit = nameCache.get(a);
  if (hit && Date.now() - hit.at < NAME_TTL_MS) return { hit: true, name: hit.name };
  return { hit: false, name: hit ? hit.name : null };
}

/** Forget a cached name (after this page changed it). */
export function forgetPrimaryName(addr) {
  const a = toAse1(addr);
  if (!a) return;
  nameCache.delete(a);
  inactiveUntil = 0;
  want(a);
}

/** The primary @name of an address (lowercase, no @), or null. */
export function usePrimaryName(addr) {
  const a = typeof addr === 'string' ? toAse1(addr) : null;
  const [, bump] = useState(0);
  useEffect(() => {
    if (!a) return undefined;
    const fn = () => bump((x) => x + 1);
    let set = listeners.get(a);
    if (!set) { set = new Set(); listeners.set(a, set); }
    set.add(fn);
    const c = cachedName(a);
    if (!c.hit && Date.now() >= inactiveUntil) want(a);
    return () => { set.delete(fn); if (set.size === 0) listeners.delete(a); };
  }, [a]);
  return a ? cachedName(a).name : null;
}

// ---- registry reads (node) ---------------------------------------------------

/** One registry view. Throws with a plain message on failure. */
export async function registryView(method, args = []) {
  const r = await fetch(`${RPC}/view`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ contract: NAME_REGISTRY_HEX, method, args }),
  });
  if (r.status === 429) throw new Error('The node is busy (rate limited). Try again in a few seconds.');
  if (!r.ok) throw new Error(`The node did not answer (HTTP ${r.status}).`);
  const j = await r.json();
  if (!j.ok) {
    if (/not a contract|code not found/i.test(String(j.reason || ''))) throw new Error('Names are not live on this node yet.');
    throw new Error(String(j.reason || 'The registry call failed.'));
  }
  return j.returnValue;
}

/**
 * Resolve @name to its owner now, from the node (never from a cache): use it
 * right before acting on a name. { active, name, address (ase1) | null }.
 */
export async function resolveNameNow(raw) {
  const name = normalizeName(raw);
  if (!name) return { active: true, name: null, address: null, error: 'invalid name' };
  const r = await fetch(`${RPC}/name/${encodeURIComponent(name)}`);
  if (r.status === 404) return { active: false, name, address: null };
  if (!r.ok) throw new Error(`The node did not answer (HTTP ${r.status}).`);
  const j = await r.json();
  if (j.active !== true) return { active: false, name, address: null };
  return { active: true, name, address: j.ase1 || toAse1(j.address) || null };
}

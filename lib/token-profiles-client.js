// asentum-explorer · Verified token profiles in the browser. The tokens a
// page shows are asked for in one batched request to /api/token-profiles
// (which caches the Console), and remembered here for a few minutes. No
// profile, or any error, means the page renders as it always has.
//
// milkie · 2026

import { useEffect, useState } from 'react';
import { toHexAddress } from '@/lib/format';

const TTL_MS = 5 * 60_000;
const ERROR_TTL_MS = 60_000;
const MAX_CACHE = 5000;
const cache = new Map(); // 0x -> { at, profile | null }
const listeners = new Map(); // 0x -> Set<fn>
let queue = new Set();
let flushTimer = null;
let consoleAvailable = false;
const availableListeners = new Set();

function notify(a) {
  const ls = listeners.get(a);
  if (ls) for (const fn of ls) fn();
}

async function flush() {
  flushTimer = null;
  const batch = [...queue];
  queue = new Set();
  for (let i = 0; i < batch.length; i += 100) {
    const chunk = batch.slice(i, i + 100);
    let tokens = {};
    let ok = false;
    try {
      const r = await fetch(`/api/token-profiles?addresses=${chunk.join(',')}`);
      if (r.ok) {
        const j = await r.json();
        ok = true;
        tokens = j && j.tokens && typeof j.tokens === 'object' ? j.tokens : {};
        const avail = j?.available === true;
        if (avail !== consoleAvailable) {
          consoleAvailable = avail;
          for (const fn of availableListeners) fn();
        }
      }
    } catch { /* no profiles; asked again after a short TTL */ }
    const now = Date.now();
    for (const a of chunk) {
      const p = tokens[a];
      const profile = p && typeof p === 'object' && p.verified === true ? p : null;
      cache.set(a, { at: ok ? now : now - TTL_MS + ERROR_TTL_MS, profile });
      notify(a);
    }
    if (cache.size > MAX_CACHE) {
      for (const k of [...cache.keys()].slice(0, cache.size - MAX_CACHE)) cache.delete(k);
    }
  }
}

function want(a) {
  queue.add(a);
  if (!flushTimer) flushTimer = setTimeout(flush, 30);
}

function cached(a) {
  const hit = cache.get(a);
  if (hit && Date.now() - hit.at < TTL_MS) return { hit: true, profile: hit.profile };
  return { hit: false, profile: hit ? hit.profile : null };
}

/** The verified profile of a token (0x or ase1), or null. */
export function useTokenProfile(addr) {
  const a = typeof addr === 'string' ? toHexAddress(addr) : null;
  const [, bump] = useState(0);
  useEffect(() => {
    if (!a) return undefined;
    const fn = () => bump((x) => x + 1);
    let set = listeners.get(a);
    if (!set) { set = new Set(); listeners.set(a, set); }
    set.add(fn);
    if (!cached(a).hit) want(a);
    return () => { set.delete(fn); if (set.size === 0) listeners.delete(a); };
  }, [a]);
  return a ? cached(a).profile : null;
}

/** True once the Console's token profiles API has answered. */
export function useTokenProfilesAvailable() {
  const [, bump] = useState(0);
  useEffect(() => {
    const fn = () => bump((x) => x + 1);
    availableListeners.add(fn);
    return () => { availableListeners.delete(fn); };
  }, []);
  return consoleAvailable;
}

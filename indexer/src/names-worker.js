// asentum-indexer · Native @usernames, off the indexing path.
//
//   1. Status: asks the node's GET /name-of/<registry> once a minute. A node
//      older than 0.9.0 answers 404, one before the flag day { active:false,
//      activatesAt }. The API passes this on so the explorer shows nothing
//      until names are live.
//   2. Checks indirect registry events (trust 0, see names-db.js): the same
//      event names in a transaction sent to some other contract. Each is
//      compared with the registry's views now; true ones count, the rest are
//      ignored. A view that cannot reach the node is retried later.
//
// milkie · 2026

import { NAME_REGISTRY_HEX } from '../../lib/names.mjs';
import { pendingNameEvents, settleNameEvent } from './names-db.js';

const STATUS_MS = parseInt(process.env.NAMES_STATUS_MS || '60000', 10);
const TICK_MS = parseInt(process.env.NAMES_TICK_MS || '15000', 10);

let status = { supported: null, active: false, activatesAt: null, checkedAt: 0 };
export function namesStatus() {
  return status;
}

async function probe(baseUrl) {
  const url = `${String(baseUrl).replace(/\/+$/, '')}/name-of/${NAME_REGISTRY_HEX}`;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(8_000) });
    if (r.status === 404) {
      status = { supported: false, active: false, activatesAt: null, checkedAt: Date.now() };
      return;
    }
    if (!r.ok) return; // keep the last answer through a busy or rate-limited node
    const j = await r.json();
    const was = status.active;
    status = {
      supported: true,
      active: j?.active === true,
      activatesAt: j?.activatesAt != null && /^\d+$/.test(String(j.activatesAt)) ? Number(j.activatesAt) : null,
      checkedAt: Date.now(),
    };
    if (status.active && !was) console.log('[names] registry is active on the node');
  } catch {
    // unreachable: keep the last answer
  }
}

const lower = (v) => (typeof v === 'string' ? v.toLowerCase() : null);

async function check(view, e) {
  let d = {};
  try { d = JSON.parse(e.data || '{}'); } catch { /* empty */ }
  switch (e.kind) {
    case 'Registered':
    case 'ReservedReleased': {
      const g = await view(NAME_REGISTRY_HEX, 'get', [e.name]);
      return !!g && lower(g.owner) === e.addr1;
    }
    case 'Transferred': {
      const g = await view(NAME_REGISTRY_HEX, 'get', [e.name]);
      return !!g && lower(g.owner) === e.addr2;
    }
    case 'PrimarySet':
      return (await view(NAME_REGISTRY_HEX, 'primaryOf', [e.addr1])) === e.name;
    case 'PrimaryCleared':
      return (await view(NAME_REGISTRY_HEX, 'primaryOf', [e.addr1])) !== e.name;
    case 'RecordSet': {
      const g = await view(NAME_REGISTRY_HEX, 'get', [e.name]);
      if (!g) return false;
      const cur = g.records && typeof g.records === 'object' ? g.records[d.key] : undefined;
      return d.value ? cur === d.value : cur === undefined;
    }
    case 'ReservedAdded':
      return (await view(NAME_REGISTRY_HEX, 'isReserved', [e.name])) === true;
    case 'ReservedRemoved':
      return (await view(NAME_REGISTRY_HEX, 'isReserved', [e.name])) === false;
    default:
      return false;
  }
}

export function startNamesWorker({ db, view, viewUrl }) {
  probe(viewUrl);
  setInterval(() => probe(viewUrl), STATUS_MS).unref?.();

  let busy = false;
  const tick = async () => {
    if (busy || !view) return;
    busy = true;
    try {
      for (const e of pendingNameEvents(db, 20)) {
        let ok;
        try {
          ok = await check(view, e);
        } catch (err) {
          if (err.network || err.name === 'TimeoutError') break; // try again next tick
          ok = false;
        }
        settleNameEvent(db, e, ok);
        console.log(`[names] indirect ${e.kind} @${e.name} in ${e.tx_hash}: ${ok ? 'confirmed' : 'not true on chain, ignored'}`);
      }
    } catch (err) {
      console.error('[names] worker tick failed:', err.message);
    } finally {
      busy = false;
    }
  };
  setInterval(tick, TICK_MS).unref?.();
}

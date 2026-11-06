// Shared helpers for the governance pages: node REST reads, exact ASE/wei
// conversion, address normalisation, and sending a governance tx through the
// @asentum/connect client and waiting for its receipt.
//
// Ported from the asentum.com governance pages. Reads go to the same node
// base the rest of the explorer uses (RPC_URL in lib/rpc.js).

import { SessionExpiredError } from '@asentum/connect';
import { RPC_URL } from '@/lib/rpc';
import { GOVERNANCE_V2_BLOCK, governanceV2Confirmed, setGovernanceV2Confirmed } from '@/lib/governance-status';

export const GOVERNANCE_ADDRESS_HEX = '0x0000000000000000000000000000000000000003';
export const RPC = RPC_URL.replace(/\/+$/, '');
export const GOV_ADDR = 'ase1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqr624k8e';

const WEI_PER_ASE = 1000000000000000000n;
export const BOND_WEI = 100n * WEI_PER_ASE; // 100 ASE, PROPOSAL_BOND_WEI in the contract
export const QUORUM_WEI = 1000n * WEI_PER_ASE; // 1,000 ASE, MIN_QUORUM_WEI in the contract
export const GAS_MARGIN_WEI = WEI_PER_ASE / 100n; // 0.01 ASE
export const EXECUTION_DELAY = 100; // blocks after votingEndsAt

// ---------------------------------------------------------------------------
// Amounts
// ---------------------------------------------------------------------------

function toBig(v) {
  try {
    if (v == null || v === '') return 0n;
    return BigInt(String(v));
  } catch {
    return 0n;
  }
}

function group(s) {
  return s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

// Wei (string, number or bigint) to a readable ASE string, exact, up to
// `decimals` fractional digits with trailing zeros removed.
export function fmtAse(wei, decimals = 4) {
  const w = toBig(wei);
  const neg = w < 0n;
  const abs = neg ? -w : w;
  const whole = abs / WEI_PER_ASE;
  let frac = (abs % WEI_PER_ASE).toString().padStart(18, '0').slice(0, decimals).replace(/0+$/, '');
  const out = group(whole.toString()) + (frac ? '.' + frac : '');
  return neg ? '-' + out : out;
}

// Parse a decimal ASE string ("1", "1.5", "0.000000000000000001") into wei
// exactly. Returns null for anything else (empty, signs, exponents, commas,
// more than 18 decimals).
export function parseAseToWei(input) {
  const s = String(input ?? '').trim();
  if (!/^\d+(\.\d{1,18})?$/.test(s)) return null;
  const [whole, frac = ''] = s.split('.');
  return BigInt(whole) * WEI_PER_ASE + BigInt(frac.padEnd(18, '0') || '0');
}

export function toBigWei(v) {
  return toBig(v);
}

// Percent of `part` in `total`, both wei, rounded down. 0 when total is 0.
export function pctOf(part, total) {
  const p = toBig(part);
  const t = toBig(total);
  if (t <= 0n) return 0;
  return Number((p * 100n) / t);
}

// ---------------------------------------------------------------------------
// Addresses. The contract stores msg.sender as lowercase 0x hex, the wallet
// may hand out ase1 (bech32 of the same 20 bytes). This decoder verifies the
// bech32 checksum, so a mistyped ase1 never matches anything.
// ---------------------------------------------------------------------------

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function polymod(values) {
  let chk = 1;
  for (const v of values) {
    const b = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((b >> i) & 1) chk ^= GEN[i];
  }
  return chk;
}

function hrpExpand(hrp) {
  const out = [];
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) >> 5);
  out.push(0);
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) & 31);
  return out;
}

function ase1ToHexChecked(addr) {
  const s = addr.toLowerCase();
  if (!s.startsWith('ase1')) return null;
  const data = [];
  for (const ch of s.slice(4)) {
    const v = CHARSET.indexOf(ch);
    if (v < 0) return null;
    data.push(v);
  }
  if (data.length < 7) return null;
  if (polymod(hrpExpand('ase').concat(data)) !== 1) return null;
  const words = data.slice(0, -6);
  const bytes = [];
  let acc = 0;
  let bits = 0;
  for (const w of words) {
    acc = ((acc << 5) | w) & 0xfff;
    bits += 5;
    while (bits >= 8) {
      bits -= 8;
      bytes.push((acc >> bits) & 0xff);
    }
  }
  if (bytes.length !== 20) return null;
  return '0x' + bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Any accepted address form to lowercase 0x hex, or null.
export function addrToHex(addr) {
  if (!addr || typeof addr !== 'string') return null;
  const a = addr.trim();
  if (/^0x[0-9a-fA-F]{40}$/.test(a)) return a.toLowerCase();
  return ase1ToHexChecked(a);
}

export function sameAddr(a, b) {
  const x = addrToHex(a);
  const y = addrToHex(b);
  return x != null && x === y;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export async function fetchProposals() {
  const r = await fetch(`${RPC}/governance/proposals`);
  if (!r.ok) throw new Error(`proposals request failed (HTTP ${r.status})`);
  return r.json();
}

export async function fetchProposal(id) {
  const r = await fetch(`${RPC}/governance/proposal/${encodeURIComponent(id)}`);
  return r.json();
}

export async function fetchChainHeight() {
  const r = await fetch(`${RPC}/chain`);
  if (!r.ok) throw new Error('chain height request failed');
  const d = await r.json();
  const h = Number(BigInt(d.height));
  if (!Number.isFinite(h)) throw new Error('bad chain height');
  if (h >= GOVERNANCE_V2_BLOCK && !governanceV2Confirmed()) {
    try {
      const v = await fetch(`${RPC}/view`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ contract: GOVERNANCE_ADDRESS_HEX, method: 'getForfeitedBonds', args: [] }),
      }).then((x) => x.json());
      setGovernanceV2Confirmed(v && v.ok === true);
    } catch {
      // stays closed; the next height refresh tries again
    }
  }
  return h;
}

export async function fetchBalanceWei(address) {
  const a = addrToHex(address) || address;
  const r = await fetch(`${RPC}/balance/${a}`);
  if (!r.ok) throw new Error('balance request failed');
  const d = await r.json();
  if (d.error || d.balance == null) throw new Error(d.error || 'balance missing');
  return BigInt(String(d.balance));
}

// { locked, withdrawable, positions } in wei, or null when the node does not
// serve the endpoint (older than 0.6.79) or the contract call fails.
export async function fetchWithdrawable(address) {
  const a = addrToHex(address);
  if (!a) return null;
  try {
    const r = await fetch(`${RPC}/governance/withdrawable/${a}`);
    if (!r.ok) return null;
    const d = await r.json();
    if (!d || d.error || d.locked == null || d.withdrawable == null) return null;
    return {
      locked: toBig(d.locked),
      withdrawable: toBig(d.withdrawable),
      positions: Array.isArray(d.positions) ? d.positions : [],
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

export const RECEIPT_WAIT_MS = 180_000;

export const SESSION_EXPIRED_TEXT = 'Your wallet session has expired. Reconnect your wallet, then try again.';

function errText(err, fallback) {
  if (!err) return fallback;
  if (typeof err === 'string') return err;
  return err.message || fallback;
}

export function isSessionExpired(err) {
  return err instanceof SessionExpiredError || err?.name === 'SessionExpiredError';
}

// Throws when the wallet cannot cover valueWei plus a small gas margin.
export async function ensureBalance(address, valueWei) {
  let bal;
  try {
    bal = await fetchBalanceWei(address);
  } catch {
    // A busy or rate-limited RPC shouldn't block the user: let the wallet
    // and the chain decide whether the balance covers it.
    return;
  }
  const need = valueWei + GAS_MARGIN_WEI;
  if (bal < need) {
    throw new Error(
      valueWei > 0n
        ? `Not enough ASE. This needs ${fmtAse(valueWei)} ASE plus about 0.01 ASE for gas, and your wallet has ${fmtAse(bal)} ASE.`
        : `Not enough ASE for gas. Keep at least 0.01 ASE in your wallet (you have ${fmtAse(bal)} ASE).`,
    );
  }
}

// Sends a call to the governance contract (or `to`, any ase1 contract) through the connect kit client
// (browser extension or paired Telegram wallet), waits for the receipt and
// throws unless it succeeded. Errors carry txHash when one exists and
// `sessionExpired: true` when the wallet has to be reconnected (the provider
// has already cleared the connection and opened the connect modal by then).
// `value` is wei as a bigint; the wallet takes an integer string as wei.
export async function sendGovTx({ client, from, method, args, value = 0n, to = GOV_ADDR, gasLimit }) {
  if (!client) throw new Error('Wallet is not ready. Reload the page and try again.');
  if (!from) throw new Error('Connect your wallet first.');

  // A remembered connection can outlive the wallet session behind it. Check
  // before asking for a signature so the user gets a reconnect prompt, not a
  // confusing wallet error.
  let live = true;
  try {
    live = await client.checkSession();
  } catch {
    live = true;
  }
  if (!live) {
    try {
      client.onSessionExpired?.();
    } catch {
      // the provider handler only updates React state
    }
    const e = new Error(SESSION_EXPIRED_TEXT);
    e.sessionExpired = true;
    throw e;
  }

  await ensureBalance(from, value);

  let txHash;
  try {
    // gasLimit is optional (@asentum/connect 0.2.0+); left out, the wallet picks the gas as before.
    txHash = gasLimit ? await client.call(to, method, args, value.toString(), { gasLimit }) : await client.call(to, method, args, value.toString());
  } catch (err) {
    if (isSessionExpired(err)) {
      const e = new Error(SESSION_EXPIRED_TEXT);
      e.sessionExpired = true;
      throw e;
    }
    throw new Error(errText(err, 'The wallet did not send the transaction.'));
  }
  if (!txHash || txHash === '(unknown)') throw new Error('The wallet did not return a transaction hash.');

  let receipt;
  try {
    // Blocks currently show up about a minute after they are made, so allow
    // three minutes before calling it.
    receipt = await client.waitReceipt(txHash, RECEIPT_WAIT_MS);
  } catch {
    const e = new Error('The transaction was sent but has not shown up in a block after 3 minutes. Check it on its transaction page before trying again.');
    e.pending = true;
    e.txHash = txHash;
    throw e;
  }
  if (receipt.success === false) {
    const reason = receipt.reason ? String(receipt.reason) : null;
    const e = new Error(reason ? `Transaction failed: ${reason}` : 'Transaction failed on chain. The contract rejected it and the gas fee was charged.');
    e.txHash = txHash;
    throw e;
  }
  return { txHash, receipt };
}

export function txPath(txHash) {
  return `/tx/${txHash}`;
}

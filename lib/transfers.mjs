// asentum-explorer · Value movements inside a transaction, read from its
// receipt. Shared by the explorer (tx page) and the indexer (address pages).
//
// Asentum events are {name, data} pairs. The node turns each into an
// Ethereum-style log: topics[0] = blake3(name), data = the JSON payload as
// hex. Two kinds of event move value:
//
//   - Native ASE paid out by a contract (a swap paying ASE back, a reward, a
//     refund). The chain adds a synthetic Transfer {from, to, amount} for
//     every one of these.
//   - ARC-20 token transfers. Token contracts emit Transfer {from, to, value}.
//
// The log `address` is always the contract the transaction called, not the
// contract that emitted the event (a token moved inside a swap is logged
// under the AMM). So the token of a Transfer has to be worked out from the
// rest of the receipt:
//
//   1. Another event in the same receipt pairs the amount with a token, like
//      Swap {tokenIn, amountIn, tokenOut, amountOut}. amountX pairs with
//      tokenX.
//   2. Otherwise, the token contracts the transaction touched (the called
//      contract, contract addresses in the call args and in its events). If
//      exactly one of them is a token, that is the token.
//   3. Otherwise the token is unknown and shown as such.
//
// The caller supplies isToken(address) for step 2, so this file stays pure.
//
// milkie · 2026

export const TOPIC_TRANSFER = '0x81d0fb6aba18eb38f50c7301578cf6521aa9b049f0cd2ce926ffb8f51653727b';

// The AMMs use this address for the native side of a pool. It is not a token.
export const NATIVE_SENTINEL = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
const ZERO = '0x0000000000000000000000000000000000000000';

// blake3(name) for event names in common use, so logs can show a name.
export const EVENT_TOPICS = {
  '0x81d0fb6aba18eb38f50c7301578cf6521aa9b049f0cd2ce926ffb8f51653727b': 'Transfer',
  '0x7537b2c29d16344e2efa786a6f803e028b1ff871f7fc97afdb60001400a06cdc': 'Approval',
  '0x055073c2b735a03c49665d6df1f3c03dbd639aaf4c06fbdb8de121db2a981ab4': 'Swap',
  '0x74c8d8a39e24cb477e69e879d2be81de490bb2582f44f0a93955855c6c40b4bb': 'Sync',
  '0x26b9ffa7910a8485334ad93f6c940bac250d5c9ce9a42719925c6d4d5dc4adce': 'Mint',
  '0x8883eec9db394ffaf1d60f44b9250ee9d64ab2e335acd2b24a0c4ad78d7d7102': 'Burn',
  '0xf6788e333f295f25b1359874d866c6d68d640a28280b75bece6b558f0b400bee': 'Deposit',
  '0xbdc89e5554767a2218786d536a5526fb346fb480369da7ef041f4bc9c21da6ff': 'Withdraw',
  '0x348c5131b0eed8f654e3bc5dde735b19c7f310c8c0ae4a878b3ef18697fdc3df': 'Withdrawal',
  '0x1cb72337b273f90396d093cd3ad83e94cb8cb918fabe76c7341fa31ed22a5cd8': 'AddLiquidity',
  '0x62fd903104dd3572a759ba99e45fef407973612b5df1137a532385068af8a2f7': 'RemoveLiquidity',
  '0x4db0fa7c21e87a4d3c554c230c5f78b881884e614da142a12521449edea32ff4': 'PoolCreated',
  '0xbbcd0232919c2150578c2d64c9eee6ba2b535d63943d71a3222fccb46eb421cd': 'LiquidityAdded',
  '0x970699616abdd602b560343cd6af64fec8f67b036c473e1b7f62fb139f4f2307': 'LiquidityRemoved',
  '0x0a257f403de2e0f762a8e26376cf21163c9add8a23a99dfb61766314755d0189': 'Bonded',
  '0xab9f186b616d60391275c01a0055a2eadc32c67cfbfa29c2df56ceb6bcd92d4c': 'Unbonded',
  '0xeeaafe65b63c31c4fc6c563d436d072180724cd6ab7a53147b022d2b31972c1a': 'EpochEntry',
  '0xf4c459d8023c4b279deb623631e1791408fda446b7c028c5cc1c34d16747b7c6': 'Claimed',
  '0x5f4e20ac10e66bf9bd702bf9bd8e32bf247d39a81a9a9daa5b94eca0a63f75b1': 'RewardClaimed',
  '0xcb52a70ebd1faf35f3424ac01ae2fc4cad3477bc7825fec31f81fcca83b3558d': 'Staked',
  '0xa9e41187c36978c175dfdcb2eb6947cc36215ddbc821bbc4fd5bf76480940b6e': 'Unstaked',
  '0xc54667c5e3e74d84bb613ebb796f71f5138cf79a8eeb1977b6ef186cffea3bdd': 'OrderPlaced',
  '0x695ad5aceaaf56788743c053db03f8c5e1ea57ca8ec26924525cc2c99981cdf0': 'OrderFilled',
  '0x8348720c2b9311e583a96d7b5005133abbc9c73716bec9894466cdd35b8e2a48': 'OrderCancelled',
  '0x39869febfb91e168c642e15dbd780bada7bcec96bc47f886464720cbc52f2e00': 'Trade',
  '0x8458f9d52b4d177a2bf91f3f5e672e6710d6be8f152594e2a0c02dd8cb68204e': 'TokenCreated',
  // ARC-721 (lib/nft.mjs)
  '0x6771a92682cc5f58589eab262a2723696a5bb719df0fd028f96bc2249cbb8928': 'ApprovalForAll',
  '0x2eed47b6165418e7fd81fa9be0169628d0db7e10dd62051cb6a91e36feed77b5': 'TokenURISet',
  '0x1bc236b9bcdc0935733d0fade7efe2461b3e52e31875ebaf22dbd2be9b6a8d95': 'BaseURISet',
  // Native @usernames (lib/names.mjs)
  '0x92aeebc3bc792ef367722d5bd4d302afe47f7b61e4b9f3916f92f7cf59391fac': 'Registered',
  '0x439987717eb8fa9cc6f7ed22b21badec33d58c5d2cc8caf9038a7fcee0b75620': 'Transferred',
  '0x71abb6b4aea9ffa278bfbd7d0af9798e729ffff14f0824eb9c70ffd3f09fc521': 'PrimarySet',
  '0x9939d507cab74c47996013b70e8cdbc14e50dee70bd9b4d7348866ec6a1b9b99': 'PrimaryCleared',
  '0x62ab39b6fabf3708826dd291e38fb1fa53e4bff9184a1b2b14d5081c9491722d': 'RecordSet',
  '0xf3874559adfaf76be09ed564887c1caf4b412d4ce882023bcdf0fbde1692cb36': 'ReservedReleased',
  '0xf9dcb8a9e58f3e14c651e65ae17d45a4bb5b28fbd6ea7734251dc9eeadf727f4': 'ReservedAdded',
  '0xe532199b086320e7902257c230f081c2343767c54d9cd1a8dfdddd21f7c696af': 'ReservedRemoved',
  '0xb54f8830c376937f6a5c159d27cb308cbd5d48be6740acc626adc82d3b695da1': 'MetadataFrozen',
  '0x527e489362c9451989cb8aed3652616d70d25f1d10047e4c2f8fda8c8e8c62f0': 'OwnershipTransferred',
  '0x6788ab463b0c7fdc48be123a56a0b5be3f6c2ef4ddf896f97ef26679a81a95f7': 'PublicMintSet',
  '0x3211a7f08384b8271f6c22ede42abd22fc4e3bb424d37c8040363e4eeca5b046': 'MintPriceSet',
  '0x9ad99e98e66e48055b43d8ce5eed5654064593f6e300620b617f0cd85ceeedf6': 'Withdrawn',
};

export function eventName(topic0) {
  return (topic0 && EVENT_TOPICS[String(topic0).toLowerCase()]) || null;
}

const HEX40 = /^0x[0-9a-fA-F]{40}$/;
const UINT = /^\d{1,80}$/;

function hexToText(hex) {
  const clean = typeof hex === 'string' && hex.startsWith('0x') ? hex.slice(2) : '';
  if (!clean || clean.length % 2 !== 0) return null;
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    const b = parseInt(clean.substr(i * 2, 2), 16);
    if (Number.isNaN(b)) return null;
    bytes[i] = b;
  }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return null; }
}

export function decodeJsonHex(hex) {
  const text = hexToText(hex);
  if (text == null) return null;
  try { return JSON.parse(text); } catch { return null; }
}

function lowerHex(a) {
  return typeof a === 'string' && HEX40.test(a) ? a.toLowerCase() : null;
}

function amountStr(v) {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return String(v);
  if (typeof v === 'string' && UINT.test(v)) return v.replace(/^0+(?=\d)/, '');
  return null;
}

// Every 0x address found anywhere inside a JSON value.
function collectAddresses(value, out, depth = 0) {
  if (depth > 6 || value == null) return;
  if (typeof value === 'string') {
    const a = lowerHex(value);
    if (a) out.add(a);
    return;
  }
  if (Array.isArray(value)) {
    for (const v of value) collectAddresses(v, out, depth + 1);
    return;
  }
  if (typeof value === 'object') {
    for (const v of Object.values(value)) collectAddresses(v, out, depth + 1);
  }
}

// Step 1: a token paired with this amount by another event of the receipt.
function pairedToken(events, selfIndex, value) {
  for (const ev of events) {
    if (ev.index === selfIndex || !ev.data || typeof ev.data !== 'object' || Array.isArray(ev.data)) continue;
    for (const [k, v] of Object.entries(ev.data)) {
      if (!/amount/i.test(k) || amountStr(v) !== value) continue;
      const tokenKey = k.replace(/amount/i, (m) => (m[0] === 'A' ? 'Token' : 'token'));
      const t = lowerHex(ev.data[tokenKey]);
      if (t && t !== NATIVE_SENTINEL && t !== ZERO) return t;
    }
  }
  return null;
}

/**
 * Read the value movements out of one transaction.
 *
 * tx: { to, input } (eth_getTransactionByHash shape; to may be null).
 * receipt: eth_getTransactionReceipt shape (logs[], status).
 *
 * Returns { transfers, candidates, events }:
 *   transfers: [{ logIndex, kind: 'native' | 'token', from, to, value, token, tokenHint }]
 *     token is null until resolveTransferTokens() fills it.
 *   candidates: addresses that may be token contracts (for isToken lookups).
 *   events: every log decoded, [{ index, logIndex, name, data }].
 */
export function readTransfers(tx, receipt) {
  const logs = Array.isArray(receipt?.logs) ? receipt.logs : [];
  if (receipt && receipt.status != null && parseInt(receipt.status, 16) === 0) {
    return { transfers: [], candidates: [], events: [] };
  }
  const events = logs.map((log, i) => ({
    index: i,
    logIndex: log.logIndex != null ? parseInt(log.logIndex, 16) : i,
    name: eventName(log.topics?.[0]),
    data: decodeJsonHex(log.data),
  }));

  const candidates = new Set();
  const to = lowerHex(tx?.to);
  if (to) candidates.add(to);
  const input = decodeJsonHex(tx?.input);
  if (input && typeof input === 'object') collectAddresses(input.args ?? input, candidates);
  for (const ev of events) collectAddresses(ev.data, candidates);
  candidates.delete(NATIVE_SENTINEL);
  candidates.delete(ZERO);

  const transfers = [];
  for (const ev of events) {
    if (ev.name !== 'Transfer' || !ev.data || typeof ev.data !== 'object') continue;
    const from = lowerHex(ev.data.from);
    const dest = lowerHex(ev.data.to);
    if (!from || !dest) continue;
    const native = amountStr(ev.data.amount);
    const token = amountStr(ev.data.value);
    if (native != null && token == null) {
      if (native === '0') continue;
      transfers.push({ logIndex: ev.logIndex, kind: 'native', from, to: dest, value: native, token: null, tokenHint: null });
    } else if (token != null) {
      if (token === '0') continue;
      transfers.push({
        logIndex: ev.logIndex,
        kind: 'token',
        from,
        to: dest,
        value: token,
        token: null,
        tokenHint: pairedToken(events, ev.index, token),
      });
    }
  }
  return { transfers, candidates: [...candidates], events };
}

/**
 * Fill in the token of each token transfer (steps 2 and 3 above). Lookups are
 * async and called only for transfers no other event explains, so a plain
 * swap needs none:
 *
 *   isToken(address)            -> boolean
 *   poolTokens(contract, poolId) -> { token0, token1 } or null (optional).
 *     The AMMs (Auras, AseDex) log liquidity events with a poolId and
 *     amount0 / amount1 but no token address; getPool() names the tokens.
 *
 * The called contract is asked first: when it is a token and the transfer is
 * not to or from itself, an unexplained Transfer in its own call is its own.
 */
export async function resolveTransferTokens(read, lookups, txTo) {
  const isToken = typeof lookups === 'function' ? lookups : lookups?.isToken;
  const poolTokens = typeof lookups === 'object' ? lookups?.poolTokens : null;
  const memo = new Map();
  const check = (a) => {
    if (!memo.has(a)) memo.set(a, Promise.resolve(isToken ? isToken(a) : false).then((v) => !!v, () => false));
    return memo.get(a);
  };
  const poolMemo = new Map();
  const pool = (id) => {
    if (!poolTokens || !to) return Promise.resolve(null);
    if (!poolMemo.has(id)) poolMemo.set(id, Promise.resolve(poolTokens(to, id)).catch(() => null));
    return poolMemo.get(id);
  };
  const to = lowerHex(txTo);
  for (const t of read.transfers) {
    if (t.kind !== 'token') continue;
    if (t.tokenHint) { t.token = t.tokenHint; continue; }
    t.token = null;

    // A pool event: amountN pairs with the pool's tokenN.
    for (const ev of read.events) {
      const d = ev.data;
      if (!d || typeof d !== 'object' || d.poolId == null) continue;
      const p = await pool(String(d.poolId));
      if (!p) continue;
      const t0 = lowerHex(p.token0);
      const t1 = lowerHex(p.token1);
      if (amountStr(d.amount0) === t.value && t0 && t0 !== NATIVE_SENTINEL) t.token = t0;
      else if (amountStr(d.amount1) === t.value && t1 && t1 !== NATIVE_SENTINEL) t.token = t1;
      else {
        const real = [t0, t1].filter((x) => x && x !== NATIVE_SENTINEL);
        if (real.length === 1) t.token = real[0];
      }
      if (t.token) break;
    }
    if (t.token) continue;

    if (to && to !== t.from && to !== t.to && (await check(to))) { t.token = to; continue; }
    const others = read.candidates.filter((a) => a !== to && a !== t.from && a !== t.to);
    const found = [];
    for (const a of others) {
      if (await check(a)) found.push(a);
      if (found.length > 1) break;
    }
    t.token = found.length === 1 ? found[0] : null;
  }
  return read.transfers.map(({ tokenHint, ...rest }) => rest);
}

/** Parse an AMM getPool() return value into { token0, token1 }, or null. */
export function parsePool(raw) {
  let p = raw;
  if (typeof p === 'string') { try { p = JSON.parse(p); } catch { return null; } }
  if (!p || typeof p !== 'object') return null;
  const token0 = lowerHex(p.token0);
  const token1 = lowerHex(p.token1);
  return token0 || token1 ? { token0, token1 } : null;
}

/**
 * Token metadata through a view function, or null when the address is not an
 * ARC-20 token. view(contract, method, args) resolves to the return value and
 * rejects (or returns undefined) when the call fails. A token must answer
 * symbol() with a short string; name and decimals are optional.
 */
export async function readTokenMeta(view, address) {
  let symbol;
  try { symbol = await view(address, 'symbol', []); } catch { return null; }
  if (typeof symbol !== 'string' || !symbol.trim() || symbol.length > 32) return null;
  const [name, decimals] = await Promise.all([
    view(address, 'name', []).catch(() => null),
    view(address, 'decimals', []).catch(() => null),
  ]);
  const d = Number.parseInt(String(decimals ?? '18'), 10);
  return {
    symbol: symbol.trim(),
    name: typeof name === 'string' && name.length <= 64 ? name : null,
    decimals: Number.isInteger(d) && d >= 0 && d <= 36 ? d : 18,
  };
}

// Amount in a token's units, cut (not rounded) to maxFrac decimals.
export function formatUnits(raw, decimals = 18, maxFrac = 4) {
  let n;
  try { n = BigInt(raw); } catch { return String(raw); }
  const base = 10n ** BigInt(decimals);
  const whole = n / base;
  const frac = n % base;
  if (frac === 0n || maxFrac === 0) return whole.toLocaleString('en-US');
  const f = frac.toString().padStart(decimals, '0').slice(0, maxFrac).replace(/0+$/, '');
  if (!f) return whole === 0n ? `<0.${'0'.repeat(maxFrac - 1)}1` : whole.toLocaleString('en-US');
  return `${whole.toLocaleString('en-US')}.${f}`;
}

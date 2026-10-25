// asentum-indexer · Fetching NFT metadata from URLs that anyone can put on
// chain, without letting them point the indexer at the box itself.
//
//   - https only (ipfs:// is turned into the https gateway URL before this).
//   - Port 443 only.
//   - The host name is resolved here and EVERY address it resolves to must be
//     public: loopback, private, link-local, CGNAT, multicast, reserved,
//     IPv6 unique-local and IPv4-in-IPv6 forms are refused. The connection is
//     made to the address that was checked (custom lookup), so a DNS answer
//     that changes between check and connect cannot slip through.
//   - Redirects are followed by hand (at most 3), each one checked again.
//   - A size cap (default 256 KB) and an overall timeout (default 10 s).
//
// milkie · 2026

import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';

// Two lists: a BlockList checks an IPv4 address against IPv6 rules as
// ::ffff:a.b.c.d, so one list with ::ffff:0:0/96 would refuse every IPv4.
const blocked4 = new net.BlockList();
const blocked6 = new net.BlockList();
for (const [a, p] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked4.addSubnet(a, p, 'ipv4');
for (const [a, p] of [
  ['::', 128], ['::1', 128], ['::ffff:0:0', 96], ['::', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48],
  ['100::', 64], ['2001::', 32], ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10],
  ['fec0::', 10], ['ff00::', 8],
]) blocked6.addSubnet(a, p, 'ipv6');

export function isPublicIp(address) {
  const family = net.isIP(address);
  if (family === 4) return !blocked4.check(address, 'ipv4');
  if (family === 6) return !blocked6.check(address, 'ipv6');
  return false;
}

// dns.lookup replacement for https.request: resolves, refuses the whole
// host if any answer is not public, and hands back only checked addresses.
function guardedLookup(hostname, options, callback) {
  if (typeof options === 'function') { callback = options; options = {}; }
  dns.lookup(hostname, { all: true, verbatim: true }, (err, addrs) => {
    if (err) return callback(err);
    if (!addrs || addrs.length === 0) return callback(new Error(`no address for ${hostname}`));
    const bad = addrs.find((a) => !isPublicIp(a.address));
    if (bad) {
      const e = new Error(`refused: ${hostname} resolves to a non-public address`);
      e.code = 'ENOTPUBLIC';
      return callback(e);
    }
    const wanted = options && options.family ? addrs.filter((a) => a.family === options.family) : addrs;
    const list = wanted.length ? wanted : addrs;
    if (options && options.all) return callback(null, list);
    return callback(null, list[0].address, list[0].family);
  });
}

function checkUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { throw new Error('bad URL'); }
  if (u.protocol !== 'https:') throw new Error('only https URLs are fetched');
  if (u.username || u.password) throw new Error('URLs with credentials are refused');
  if (u.port && u.port !== '443') throw new Error('only port 443 is fetched');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('refused host');
  }
  if (net.isIP(host) && !isPublicIp(host)) throw new Error('refused: non-public address');
  return u;
}

function getOnce(u, { maxBytes, deadline, accept }) {
  return new Promise((resolve, reject) => {
    const left = deadline - Date.now();
    if (left <= 0) return reject(new Error('timeout'));
    const req = https.request(u, {
      method: 'GET',
      lookup: guardedLookup,
      agent: false,
      headers: {
        'user-agent': 'AsentumExplorer/1.0 (+https://explorer.asentum.com)',
        accept: accept || 'application/json, */*;q=0.5',
        'accept-encoding': 'identity',
      },
    });
    const timer = setTimeout(() => req.destroy(new Error('timeout')), left);
    req.on('error', (err) => { clearTimeout(timer); reject(err); });
    req.on('response', (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        clearTimeout(timer);
        return resolve({ redirect: res.headers.location, status });
      }
      if (status < 200 || status >= 300) {
        res.resume();
        clearTimeout(timer);
        return reject(new Error(`HTTP ${status}`));
      }
      const len = Number(res.headers['content-length'] || 0);
      if (len > maxBytes) {
        req.destroy();
        clearTimeout(timer);
        return reject(new Error(`too large (${len} bytes)`));
      }
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > maxBytes) {
          req.destroy(new Error(`too large (over ${maxBytes} bytes)`));
          return;
        }
        chunks.push(c);
      });
      res.on('end', () => {
        clearTimeout(timer);
        resolve({ status, contentType: String(res.headers['content-type'] || ''), body: Buffer.concat(chunks) });
      });
      res.on('error', (err) => { clearTimeout(timer); reject(err); });
    });
    req.end();
  });
}

/** GET an https URL under the rules above. Resolves { status, contentType, body: Buffer, url }. */
export async function safeFetch(raw, { maxBytes = 256 * 1024, timeoutMs = 10_000, maxRedirects = 3, accept } = {}) {
  const deadline = Date.now() + timeoutMs;
  let url = raw;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const u = checkUrl(url);
    const r = await getOnce(u, { maxBytes, deadline, accept });
    if (!r.redirect) return { ...r, url: u.toString() };
    url = new URL(r.redirect, u).toString();
  }
  throw new Error('too many redirects');
}

/** Fetch and parse a JSON document (metadata). data:application/json URIs are read inline. */
export async function fetchJson(raw, opts = {}) {
  const maxBytes = opts.maxBytes || 256 * 1024;
  if (/^data:/i.test(raw)) {
    const m = /^data:application\/json(;charset=[\w-]+)?(;base64)?,(.*)$/is.exec(raw);
    if (!m) throw new Error('unsupported data: URI');
    const text = m[2] ? Buffer.from(m[3], 'base64').toString('utf8') : decodeURIComponent(m[3]);
    if (text.length > maxBytes) throw new Error('too large');
    return JSON.parse(text);
  }
  const r = await safeFetch(raw, { ...opts, maxBytes });
  const text = r.body.toString('utf8').replace(/^﻿/, '');
  try { return JSON.parse(text); } catch { throw new Error('metadata is not JSON'); }
}

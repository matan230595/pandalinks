'use strict';
// SSRF-safe HTTP fetcher: validates every resolved IP at connect time,
// follows redirects manually, caps size and time, decodes gzip/br/deflate.
const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns');
const net = require('node:net');
const zlib = require('node:zlib');

const blocked = new net.BlockList();
for (const [a, p] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked.addSubnet(a, p, 'ipv4');
for (const [a, p] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) {
  blocked.addSubnet(a, p, 'ipv6');
}

function isBlockedIp(ip) {
  if (process.env.ALLOW_PRIVATE_FETCH === '1') return false; // tests only
  const fam = net.isIP(ip);
  if (fam === 4) return blocked.check(ip, 'ipv4');
  if (fam === 6) {
    const m = ip.toLowerCase().match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (m) return blocked.check(m[1], 'ipv4');
    return blocked.check(ip, 'ipv6');
  }
  return true;
}

function safeLookup(hostname, options, cb) {
  if (typeof options === 'function') { cb = options; options = {}; }
  dns.lookup(hostname, { all: true }, (err, addrs) => {
    if (err) return cb(err);
    const ok = addrs.filter(a => !isBlockedIp(a.address));
    if (!ok.length || ok.length !== addrs.length) {
      const e = new Error('blocked address for ' + hostname);
      e.code = 'EBLOCKED';
      return cb(e);
    }
    if (options && options.all) return cb(null, ok);
    cb(null, ok[0].address, ok[0].family);
  });
}

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

function requestOnce(url, { method = 'GET', headers = {}, timeout = 9000, maxBytes = 2_000_000, body = null }) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return reject(new Error('bad protocol'));
    if (net.isIP(u.hostname.replace(/^\[|\]$/g, '')) && isBlockedIp(u.hostname.replace(/^\[|\]$/g, ''))) {
      const e = new Error('blocked address'); e.code = 'EBLOCKED'; return reject(e);
    }
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(u, {
      method,
      lookup: safeLookup,
      headers: {
        'user-agent': BROWSER_UA,
        'accept-language': 'he,en;q=0.8',
        'accept-encoding': 'gzip, deflate, br',
        ...headers,
      },
      timeout,
    }, res => {
      const status = res.statusCode;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        return resolve({ redirect: new URL(res.headers.location, u).toString(), status, headers: res.headers });
      }
      let stream = res;
      const enc = (res.headers['content-encoding'] || '').toLowerCase();
      if (enc === 'gzip') stream = res.pipe(zlib.createGunzip());
      else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress());
      else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());
      const chunks = []; let size = 0; let truncated = false;
      stream.on('data', c => {
        size += c.length;
        if (size > maxBytes) { truncated = true; chunks.push(c.subarray(0, c.length - (size - maxBytes))); req.destroy(); stream.destroy(); finish(); return; }
        chunks.push(c);
      });
      let done = false;
      const finish = () => {
        if (done) return; done = true;
        resolve({ status, headers: res.headers, body: Buffer.concat(chunks), truncated, url });
      };
      stream.on('end', finish);
      stream.on('error', e => { if (truncated) finish(); else if (!done) { done = true; reject(e); } });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', e => reject(e));
    req.end(body || undefined);
  });
}

async function safeFetch(url, opts = {}) {
  let current = url; let o = opts;
  for (let i = 0; i < 6; i++) {
    const r = await requestOnce(current, o);
    if (r.redirect) { current = r.redirect; o = { ...o, method: 'GET', body: null }; continue; }
    r.finalUrl = current;
    return r;
  }
  throw new Error('too many redirects');
}

async function fetchJson(url, opts = {}) {
  const r = await safeFetch(url, { ...opts, headers: { accept: 'application/json', ...(opts.headers || {}) } });
  if (r.status !== 200) throw new Error('HTTP ' + r.status);
  return JSON.parse(r.body.toString('utf8'));
}

// streaming GET (for downloads): nothing is buffered or written to disk; caller pipes res to the client
function streamOnce(url, headers, timeout) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return reject(new Error('bad protocol'));
    const ipHost = u.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(ipHost) && isBlockedIp(ipHost)) { const e = new Error('blocked address'); e.code = 'EBLOCKED'; return reject(e); }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return reject(new Error('bad protocol'));
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(u, { method: 'GET', lookup: safeLookup, timeout, headers: { 'user-agent': BROWSER_UA, accept: '*/*', ...headers } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) { res.resume(); return resolve({ redirect: new URL(res.headers.location, u).toString() }); }
      resolve({ res, req });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}
async function openStream(url, { headers = {}, timeout = 20000 } = {}) {
  let cur = url;
  for (let i = 0; i < 6; i++) {
    const r = await streamOnce(cur, headers, timeout);
    if (r.redirect) { cur = r.redirect; continue; }
    return r;
  }
  throw new Error('too many redirects');
}

// resolve a hostname and refuse private/internal targets (used before handing a URL to external tools)
async function assertPublicHost(hostname) {
  const h = hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(h) ? [{ address: h }] : await dns.promises.lookup(h, { all: true });
  if (!addrs.length || addrs.some(a => isBlockedIp(a.address))) { const e = new Error('blocked address'); e.code = 'EBLOCKED'; throw e; }
}

module.exports = { safeFetch, fetchJson, openStream, isBlockedIp, assertPublicHost, BROWSER_UA };

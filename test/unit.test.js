'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
delete process.env.ALLOW_PRIVATE_FETCH;
const { isBlockedIp, safeFetch } = require('../lib/safefetch');
const { cleanUrl, detect, canonicalOf, unfurl } = require('../lib/unfurl');

test('private and loopback addresses are blocked (SSRF)', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '172.20.0.5', '169.254.169.254', '::1', '::ffff:127.0.0.1', 'fd00::1', '0.0.0.0'])
    assert.equal(isBlockedIp(ip), true, ip);
  for (const ip of ['8.8.8.8', '164.68.109.11', '2a00:1450:4001::1']) assert.equal(isBlockedIp(ip), false, ip);
});

test('fetching an internal address is refused', async () => {
  await assert.rejects(safeFetch('http://127.0.0.1:1/'), e => e.code === 'EBLOCKED');
  await assert.rejects(unfurl('http://localhost:3201/api/links'), e => e.status === 400);
  await assert.rejects(unfurl('http://169.254.169.254/latest/meta-data'), e => e.status === 400);
});

test('non-http schemes rejected', () => {
  assert.equal(cleanUrl('javascript:alert(1)'), null);
  assert.equal(cleanUrl('file:///etc/passwd'), null);
});

test('same video from different link forms maps to one canonical key', () => {
  const keys = ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&feature=share', 'https://youtu.be/dQw4w9WgXcQ?si=1', 'https://m.youtube.com/watch?v=dQw4w9WgXcQ']
    .map(s => { const u = cleanUrl(s); return canonicalOf(u, detect(u)); });
  assert.equal(new Set(keys).size, 1);
  const x = ['https://twitter.com/a/status/55', 'https://x.com/a/status/55?s=20', 'https://fxtwitter.com/a/status/55']
    .map(s => { const u = cleanUrl(s); return canonicalOf(u, detect(u)); });
  assert.equal(new Set(x).size, 1);
});

test('bare domain gets https', () => {
  assert.equal(cleanUrl('example.com/video').toString(), 'https://example.com/video');
});

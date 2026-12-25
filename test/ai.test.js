'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { spawn } = require('node:child_process');
const { sanitizeSuggestion, parseJsonLoose } = require('../lib/ai');

let mock, mp, app, base, cookie = '';
const seen = []; const mode = { openai: 'ok', anthropic: 'ok', gemini: 'ok' };
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pl4-'));
const ANSWER = { title: 'Live at the Park', category: 'מוזיקה', actors: ['Dana Cohen', 'Brad Pitt'], studio: 'studio nine', tags: ['לייב', '#concert'], notes: 'הופעה חיה בפארק.' };

before(async () => {
  await new Promise(r => {
    mock = http.createServer((req, res) => {
      let b = ''; req.on('data', c => { b += c; }); req.on('end', () => {
        const j = o => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
        const fail = (s, o) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
        if (req.url.startsWith('/page')) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<html><head><meta property="og:title" content="Dana Cohen - Live at the Park | VideoSite"><meta property="og:description" content="Concert by Dana Cohen, produced by Studio Nine."><meta name="keywords" content="live,concert"></head></html>'); }
        const body = b ? JSON.parse(b) : {};
        if (req.url.startsWith('/oa/')) { seen.push({ p: 'openai', auth: req.headers.authorization, body });
          if (mode.openai === '429') return fail(429, { error: { message: 'Rate limit reached' } });
          return j({ choices: [{ message: { content: 'Sure:\n```json\n' + JSON.stringify(ANSWER) + '\n```' } }] }); }
        if (req.url.startsWith('/an/')) { seen.push({ p: 'anthropic', key: req.headers['x-api-key'], ver: req.headers['anthropic-version'], body });
          if (mode.anthropic === '401') return fail(401, { error: { type: 'authentication_error', message: 'invalid x-api-key' } });
          return j({ content: [{ type: 'text', text: JSON.stringify(ANSWER) }] }); }
        if (req.url.startsWith('/ge/')) { seen.push({ p: 'gemini', key: req.headers['x-goog-api-key'], url: req.url, body });
          return j({ candidates: [{ content: { parts: [{ text: JSON.stringify({ ...ANSWER, title: 'from gemini' }) }] } }] }); }
        fail(404, {});
      });
    }).listen(0, '127.0.0.1', () => { mp = mock.address().port; r(); });
  });
  await new Promise((resolve, reject) => {
    const port = 40000 + Math.floor(Math.random() * 20000); base = `http://127.0.0.1:${port}`;
    app = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, ALLOW_PRIVATE_FETCH: '1',
      AI_BASE_OPENAI: `http://127.0.0.1:${mp}/oa`, AI_BASE_ANTHROPIC: `http://127.0.0.1:${mp}/an`, AI_BASE_GEMINI: `http://127.0.0.1:${mp}/ge` }, stdio: ['ignore', 'pipe', 'pipe'] });
    app.stdout.on('data', d => { if (String(d).includes('on http')) resolve(); });
    app.on('exit', c => reject(new Error('exit ' + c)));
  });
});
after(() => { app.kill(); mock.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

async function call(p, { method = 'GET', body } = {}) {
  const res = await fetch(base + p, { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  let data = null; try { data = await res.json(); } catch { /* */ } return { status: res.status, data, raw: res };
}

test('no keys -> clear message', async () => {
  await call('/api/setup', { method: 'POST', body: { password: 'Main-Pass-123' } });
  const r = await call('/api/ai/complete', { method: 'POST', body: { url: `http://127.0.0.1:${mp}/page1` } });
  assert.equal(r.status, 400); assert.match(r.data.error, /לא הוגדר אף מפתח/);
  assert.equal((await call('/api/ai/providers')).data.providers.length, 10);
});

let k1, k2, k3;
test('keys: validation, stored server-side, only last 4 returned', async () => {
  assert.equal((await call('/api/ai/keys', { method: 'POST', body: { provider: 'openai', apiKey: 'x' } })).status, 400);
  assert.equal((await call('/api/ai/keys', { method: 'POST', body: { provider: 'nope', apiKey: 'sk-1234567890' } })).status, 400);
  assert.equal((await call('/api/ai/keys', { method: 'POST', body: { provider: 'custom', apiKey: 'sk-1234567890' } })).status, 400);
  k1 = (await call('/api/ai/keys', { method: 'POST', body: { provider: 'openai', apiKey: 'sk-openai-SECRET-AAAA' } })).data.key;
  k2 = (await call('/api/ai/keys', { method: 'POST', body: { provider: 'anthropic', apiKey: 'sk-ant-SECRET-BBBB', label: 'ראשי' } })).data.key;
  k3 = (await call('/api/ai/keys', { method: 'POST', body: { provider: 'gemini', apiKey: 'AIza-SECRET-CCCC', model: 'gemini-x' } })).data.key;
  const list = await call('/api/ai/keys');
  const txt = JSON.stringify(list.data);
  assert.ok(!txt.includes('SECRET'), 'full key never sent to browser');
  assert.deepEqual(list.data.keys.map(k => k.last4), ['AAAA', 'BBBB', 'CCCC']);
});

test('completion: first provider answers; output sanitized (no invented people)', async () => {
  seen.length = 0;
  const r = await call('/api/ai/complete', { method: 'POST', body: { url: `http://127.0.0.1:${mp}/page1`, current: { category: '' } } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.used.provider, 'openai');
  assert.equal(seen[0].auth, 'Bearer sk-openai-SECRET-AAAA');
  assert.match(seen[0].body.messages[0].content, /אסור להמציא אנשים/);
  const s = r.data.suggestion;
  assert.equal(s.title, 'Live at the Park');
  assert.deepEqual(s.actors, ['Dana Cohen'], 'Brad Pitt is not in the page text -> dropped');
  assert.equal(s.studio, 'studio nine', 'studio appears in the page text');
  assert.deepEqual(s.tags, ['לייב', 'concert']);
  assert.equal(s.dropped.actors, 1);
});

test('failover: rate-limited key is skipped and cooled down; next provider answers', async () => {
  mode.openai = '429'; seen.length = 0;
  const r = await call('/api/ai/complete', { method: 'POST', body: { url: `http://127.0.0.1:${mp}/page1` } });
  assert.equal(r.status, 200); assert.equal(r.data.used.provider, 'anthropic');
  assert.equal(seen.find(x => x.p === 'anthropic').key, 'sk-ant-SECRET-BBBB'); assert.equal(seen.find(x => x.p === 'anthropic').ver, '2023-06-01');
  const keys = (await call('/api/ai/keys')).data.keys;
  assert.ok(keys[0].coolingUntil > Date.now(), 'openai key cooling down'); assert.match(keys[0].lastError, /Rate limit/);
  seen.length = 0;
  await call('/api/ai/complete', { method: 'POST', body: { url: `http://127.0.0.1:${mp}/page1` } });
  assert.ok(!seen.some(x => x.p === 'openai'), 'cooling key not retried immediately');
});

test('third adapter (Gemini) and per-key model; all failing -> combined error', async () => {
  mode.anthropic = '401'; seen.length = 0;
  const r = await call('/api/ai/complete', { method: 'POST', body: { url: `http://127.0.0.1:${mp}/page1` } });
  assert.equal(r.data.used.provider, 'gemini'); assert.equal(r.data.suggestion.title, 'from gemini');
  const g = seen.find(x => x.p === 'gemini'); assert.match(g.url, /models\/gemini-x:generateContent/); assert.equal(g.key, 'AIza-SECRET-CCCC');
  await call(`/api/ai/keys/${k3.id}`, { method: 'PATCH', body: { enabled: false } });
  const bad = await call('/api/ai/complete', { method: 'POST', body: { url: `http://127.0.0.1:${mp}/page1` } });
  assert.equal(bad.status, 502); assert.match(bad.data.error, /כל הספקים נכשלו/);
});

test('reorder, test a key, delete', async () => {
  mode.openai = 'ok'; mode.anthropic = 'ok';
  await call(`/api/ai/keys/${k2.id}`, { method: 'PATCH', body: { move: 'up' } });
  assert.deepEqual((await call('/api/ai/keys')).data.keys.map(k => k.provider), ['anthropic', 'openai', 'gemini']);
  const t = await call(`/api/ai/keys/${k1.id}/test`, { method: 'POST', body: {} });
  assert.equal(t.status, 200);
  await call(`/api/ai/keys/${k1.id}`, { method: 'DELETE' });
  assert.equal((await call('/api/ai/keys')).data.keys.length, 2);
});

test('sanitizer: existing spelling wins; unknown company dropped; loose JSON parsed', () => {
  const lists = { categories: ['מוזיקה'], actors: ['דנה כהן'], studios: ['HOT'] };
  const info = { title: 'ראיון', description: 'שיחה עם דנה  כהן', keywords: [] };
  const s = sanitizeSuggestion({ actors: ['דנה כהן ', 'Someone Famous'], studio: 'Netflix', category: 'מוזיקה ', tags: [] }, info, lists);
  assert.deepEqual(s.actors, ['דנה כהן']); assert.equal(s.studio, ''); assert.equal(s.category, 'מוזיקה');
  assert.deepEqual(parseJsonLoose('here you go: {"a":1} thanks'), { a: 1 });
});

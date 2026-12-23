'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { spawn } = require('node:child_process');

const TOKEN = '123456789:AAEabcdefghijklmnopqrstuvwxyz0123456';
const BAD = '987654321:AAEzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz';
let tg, tgPort, app, base, cookie = '';
const queue = []; const sent = []; let uid = 1;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pl3-'));
const wait = ms => new Promise(r => setTimeout(r, ms));
const push = (chat, text) => queue.push({ update_id: uid++, message: { message_id: uid, chat: { id: chat }, text } });
async function waitSent(n, ms = 6000) { const t = Date.now(); while (sent.length < n && Date.now() - t < ms) await wait(50); return sent.slice(); }

before(async () => {
  await new Promise(r => {
    tg = http.createServer((req, res) => {
      let b = ''; req.on('data', c => { b += c; }); req.on('end', async () => {
        const m = req.url.match(/^\/bot([^/]+)\/(\w+)/); const json = o => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
        if (req.url.startsWith('/page')) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<html><head><meta property="og:title" content="Mock Video"><meta property="og:video" content="https://cdn.example.com/x.mp4"><meta property="og:video:type" content="video/mp4"></head></html>'); }
        if (!m || m[1] !== TOKEN) { res.writeHead(401, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: false, error_code: 401, description: 'Unauthorized' })); }
        if (m[2] === 'getMe') return json({ ok: true, result: { username: 'panda_test_bot' } });
        if (m[2] === 'deleteWebhook') return json({ ok: true, result: true });
        if (m[2] === 'sendMessage') { sent.push(JSON.parse(b)); return json({ ok: true, result: {} }); }
        if (m[2] === 'getUpdates') { for (let i = 0; i < 6 && !queue.length; i++) await wait(50); return json({ ok: true, result: queue.splice(0) }); }
        json({ ok: true, result: true });
      });
    }).listen(0, '127.0.0.1', () => { tgPort = tg.address().port; r(); });
  });
  await new Promise((resolve, reject) => {
    const port = 40000 + Math.floor(Math.random() * 20000); base = `http://127.0.0.1:${port}`;
    app = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, ALLOW_PRIVATE_FETCH: '1', TELEGRAM_API: `http://127.0.0.1:${tgPort}` }, stdio: ['ignore', 'pipe', 'pipe'] });
    app.stdout.on('data', d => { if (String(d).includes('on http')) resolve(); });
    app.on('exit', c => reject(new Error('exit ' + c)));
  });
});
after(() => { app.kill(); tg.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

async function call(p, { method = 'GET', body } = {}) {
  const res = await fetch(base + p, { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  let data = null; try { data = await res.json(); } catch { /* */ } return { status: res.status, data };
}

test('actors and production company: save, filter, meta', async () => {
  await call('/api/setup', { method: 'POST', body: { password: 'Main-Pass-123' } });
  const a = await call('/api/links', { method: 'POST', body: { url: 'https://youtu.be/AAAAAAAAAAA', actors: 'דנה כהן, Tom Hardy ,דנה כהן', studio: ' Studio  Nine ' } });
  assert.equal(a.status, 201); assert.deepEqual(a.data.link.actors, ['דנה כהן', 'Tom Hardy']); assert.equal(a.data.link.studio, 'Studio Nine');
  await call('/api/links', { method: 'POST', body: { url: 'https://youtu.be/BBBBBBBBBBB', actors: 'Tom Hardy' } });
  assert.equal((await call('/api/links?actor=' + encodeURIComponent('Tom Hardy'))).data.links.length, 2);
  assert.equal((await call('/api/links?actor=Tom')).data.links.length, 0, 'exact actor match only');
  assert.equal((await call('/api/links?studio=' + encodeURIComponent('Studio Nine'))).data.links.length, 1);
  assert.equal((await call('/api/links?q=' + encodeURIComponent('דנה'))).data.links.length, 1, 'search includes actors');
  const meta = (await call('/api/meta')).data;
  assert.deepEqual(meta.actors[0], { actor: 'Tom Hardy', n: 2 });
  assert.deepEqual(meta.studios, [{ studio: 'Studio Nine', n: 1 }]);
  const pt = await call(`/api/links/${a.data.link.id}`, { method: 'PATCH', body: { actors: ['X'], studio: '' } });
  assert.deepEqual(pt.data.link.actors, ['X']); assert.equal(pt.data.link.studio, '');
});

test('bot token is validated', async () => {
  assert.equal((await call('/api/telegram', { method: 'POST', body: { token: 'nonsense' } })).status, 400);
  const r = await call('/api/telegram', { method: 'POST', body: { token: BAD } });
  assert.equal(r.status, 400); assert.match(r.data.error, /טלגרם דחה/);
  assert.equal((await call('/api/telegram')).data.configured, false);
});

let code;
test('configure bot -> one-time pairing code', async () => {
  const r = await call('/api/telegram', { method: 'POST', body: { token: TOKEN } });
  assert.equal(r.status, 200); assert.equal(r.data.username, 'panda_test_bot'); assert.equal(r.data.linked, false);
  assert.match(r.data.code, /^\d{6}$/); code = r.data.code;
});

test('strangers are refused; wrong code refused; right code links your chat', async () => {
  push(111, 'hello');
  let s = await waitSent(1); assert.match(s[0].text, /בוט פרטי/); assert.equal(s[0].chat_id, 111);
  push(111, '/start 000000');
  s = await waitSent(2); assert.match(s[1].text, /קוד שגוי/);
  push(111, `/start ${code}`);
  s = await waitSent(3); assert.match(s[2].text, /מחובר/);
  assert.equal((await call('/api/telegram')).data.linked, true);
  push(222, `/start ${code}`); // code is single-use
  s = await waitSent(4); assert.match(s[3].text, /קוד שגוי/);
});

test('a link sent from your chat is saved, with #tags; again -> already saved; strangers cannot save', async () => {
  const before = (await call('/api/meta')).data.total;
  push(222, `http://127.0.0.1:${tgPort}/page-stranger`);
  let s = await waitSent(5); assert.match(s[4].text, /בוט פרטי/);
  push(111, `תראה את זה http://127.0.0.1:${tgPort}/page1 #מוזיקה #לייב`);
  s = await waitSent(6); assert.match(s[5].text, /נשמר/); assert.match(s[5].text, /Mock Video/); assert.match(s[5].text, /מוזיקה, לייב/); assert.match(s[5].text, /בתוך האפליקציה/);
  const links = (await call('/api/links')).data.links;
  assert.equal(links.length, before + 1);
  const saved = links.find(l => l.title === 'Mock Video'); assert.deepEqual(saved.tags, ['מוזיקה', 'לייב']); assert.equal(saved.embed.type, 'video');
  push(111, `http://127.0.0.1:${tgPort}/page1`);
  s = await waitSent(7); assert.match(s[6].text, /כבר שמור/);
  push(111, 'no link here');
  s = await waitSent(8); assert.match(s[7].text, /לא מצאתי קישור/);
});

test('remove bot', async () => {
  const r = await call('/api/telegram', { method: 'DELETE' });
  assert.equal(r.data.configured, false);
});

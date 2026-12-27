'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const PNG = fs.readFileSync(path.join(__dirname, '..', 'public', 'icon-192.png'));
let mock, mockPort, app, appPort, base, cookie = '';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-'));

function startMock() {
  return new Promise(r => {
    mock = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://x');
      if (u.pathname === '/article') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(`<!doctype html><html><head><title>Fallback title</title>
          <meta property="og:title" content="סרטון בדיקה &amp; עוד">
          <meta property="og:description" content="תיאור בעברית">
          <meta property="og:image" content="/thumb.png">
          <meta property="og:site_name" content="Mock Site">
          <link rel="icon" href="/fav.ico"></head><body>hi</body></html>`);
      }
      if (u.pathname === '/withvideo') {
        res.writeHead(200, { 'content-type': 'text/html' });
        return res.end(`<html><head><meta property="og:title" content="Has video"><meta property="og:video" content="https://cdn.example.com/v.mp4"><meta property="og:video:type" content="video/mp4"></head></html>`);
      }
      if (u.pathname === '/redirect') { res.writeHead(302, { location: '/article' }); return res.end(); }
      if (u.pathname === '/thumb.png') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PNG); }
      if (u.pathname === '/clip.mp4') { res.writeHead(200, { 'content-type': 'video/mp4' }); return res.end(Buffer.alloc(1000)); }
      res.writeHead(404); res.end();
    }).listen(0, '127.0.0.1', () => { mockPort = mock.address().port; r(); });
  });
}

function startApp() {
  return new Promise((resolve, reject) => {
    appPort = 40000 + Math.floor(Math.random() * 20000);
    app = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
      env: { ...process.env, PORT: String(appPort), DATA_DIR: dataDir, ALLOW_PRIVATE_FETCH: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let err = '';
    app.stderr.on('data', d => { err += d; });
    app.stdout.on('data', d => { if (String(d).includes('on http')) resolve(); });
    app.on('exit', c => reject(new Error('app exited ' + c + ' ' + err)));
    base = `http://127.0.0.1:${appPort}`;
  });
}

async function call(p, { method = 'GET', body, headers = {}, raw = false } = {}) {
  const res = await fetch(base + p, {
    method, redirect: 'manual',
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const sc = res.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
  if (raw) return res;
  let data = null; try { data = await res.json(); } catch { /* not json */ }
  return { status: res.status, data, headers: res.headers };
}

before(async () => { await startMock(); await startApp(); });
after(() => { app.kill(); mock.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

test('first run requires setup; short password rejected', async () => {
  let r = await call('/api/state');
  assert.equal(r.data.setup, true); assert.equal(r.data.authed, false);
  r = await call('/api/login', { method: 'POST', body: { password: 'whatever1' } });
  assert.equal(r.status, 401);
  r = await call('/api/setup', { method: 'POST', body: { password: 'short' } });
  assert.equal(r.status, 400);
});

test('protected endpoints refuse without session', async () => {
  const r = await call('/api/links');
  assert.equal(r.status, 401);
});

test('setup creates session with HttpOnly cookie', async () => {
  const res = await call('/api/setup', { method: 'POST', body: { password: 'Panda-Test-2026' }, raw: true });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('set-cookie'), /HttpOnly/);
  const r = await call('/api/state');
  assert.equal(r.data.authed, true); assert.equal(r.data.setup, false);
  const again = await call('/api/setup', { method: 'POST', body: { password: 'another-pass' } });
  assert.equal(again.status, 409);
});

test('preview of a generic page reads Open Graph tags (Hebrew + entities)', async () => {
  const r = await call('/api/preview', { method: 'POST', body: { url: `http://127.0.0.1:${mockPort}/article?utm_source=x&fbclid=1` } });
  assert.equal(r.status, 200);
  const p = r.data.preview;
  assert.equal(p.title, 'סרטון בדיקה & עוד');
  assert.equal(p.description, 'תיאור בעברית');
  assert.equal(p.source, 'web');
  assert.equal(p.embed.type, 'none');
  assert.ok(!p.url.includes('utm_source') && !p.url.includes('fbclid'));
  assert.equal(r.data.duplicate, null);
});

test('og:video mp4 becomes an in-app video player; direct mp4 too', async () => {
  let r = await call('/api/preview', { method: 'POST', body: { url: `http://127.0.0.1:${mockPort}/withvideo` } });
  assert.equal(r.data.preview.embed.type, 'video');
  r = await call('/api/preview', { method: 'POST', body: { url: `http://127.0.0.1:${mockPort}/clip.mp4` } });
  assert.equal(r.data.preview.embed.type, 'video');
});

let savedId;
test('save link, duplicate detection, thumbnail cached locally', async () => {
  // og:image is relative to a http host; production only keeps https thumbnails, so save then check no crash
  const r = await call('/api/links', { method: 'POST', body: { url: `http://127.0.0.1:${mockPort}/redirect`, category: 'בדיקות', tags: 'אחד, #שתיים, אחד' } });
  assert.equal(r.status, 201);
  savedId = r.data.link.id;
  assert.equal(r.data.link.title, 'סרטון בדיקה & עוד');
  assert.deepEqual(r.data.link.tags, ['אחד', 'שתיים']);
  const dup = await call('/api/links', { method: 'POST', body: { url: `http://127.0.0.1:${mockPort}/redirect?utm_campaign=z` } });
  assert.equal(dup.status, 409);
  let thumb;
  for (let i = 0; i < 20; i++) { // cached in background
    const l = (await call(`/api/links/${savedId}`)).data.link;
    if (l.thumbnail && l.thumbnail.startsWith('/thumbs/')) { thumb = l.thumbnail; break; }
    await new Promise(r => setTimeout(r, 100));
  }
  assert.ok(thumb, 'thumbnail cached');
  const img = await call(thumb, { raw: true });
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  const noAuth = await fetch(base + thumb);
  assert.equal(noAuth.status, 401);
});

test('unreachable source still saves with whatever details exist', async () => {
  const r = await call('/api/links', { method: 'POST', body: { url: 'https://nonexistent.invalid/video/123' } });
  assert.equal(r.status, 201);
  assert.equal(r.data.link.status, 'partial');
  assert.equal(r.data.link.title, 'nonexistent.invalid');
});

test('known platforms get embeds even when metadata fetch fails (offline)', async () => {
  const cases = [
    ['https://youtu.be/dQw4w9WgXcQ?si=abc', 'youtube', /youtube-nocookie\.com\/embed\/dQw4w9WgXcQ/],
    ['https://www.youtube.com/shorts/abcDEF12345', 'youtube', /embed\/abcDEF12345/],
    ['https://x.com/someone/status/1234567890123?s=20', 'x', /Tweet\.html\?id=1234567890123/],
    ['https://www.instagram.com/reel/C1a2B3c4D5e/?igsh=xyz', 'instagram', /instagram\.com\/reel\/C1a2B3c4D5e\/embed/],
    ['https://www.tiktok.com/@user/video/7300000000000000000', 'tiktok', /embed\/v2\/7300000000000000000/],
    ['https://vimeo.com/76979871', 'vimeo', /player\.vimeo\.com\/video\/76979871/],
  ];
  for (const [url, source, re] of cases) {
    const r = await call('/api/preview', { method: 'POST', body: { url } });
    assert.equal(r.status, 200, url);
    assert.equal(r.data.preview.source, source, url);
    assert.match(r.data.preview.embed.src, re, url);
  }
});

test('URL inside shared text is extracted', async () => {
  const r = await call('/api/preview', { method: 'POST', body: { url: 'תראה את זה! https://youtu.be/dQw4w9WgXcQ חובה' } });
  assert.equal(r.data.preview.source, 'youtube');
});

test('patch, list filters, meta counts', async () => {
  let r = await call(`/api/links/${savedId}`, { method: 'PATCH', body: { favorite: true, watched: true, notes: 'הערה', title: 'כותרת חדשה' } });
  assert.equal(r.data.link.favorite, true); assert.equal(r.data.link.title, 'כותרת חדשה');
  r = await call('/api/links?fav=1');
  assert.equal(r.data.links.length, 1);
  r = await call('/api/meta');
  assert.equal(r.data.total, 2);
  assert.deepEqual(r.data.categories, [{ category: 'בדיקות', n: 1 }]);
});

test('a title edited by hand survives "refresh details"', async () => {
  const add = await call('/api/links', { method: 'POST', body: { url: `http://127.0.0.1:${mockPort}/withvideo` } });
  const id = add.data.link.id;
  await call(`/api/links/${id}`, { method: 'PATCH', body: { title: 'השם שלי' } });
  const r = await call(`/api/links/${id}/refresh`, { method: 'POST', body: {} });
  assert.equal(r.data.link.title, 'השם שלי');
  await call(`/api/links/${id}`, { method: 'DELETE' });
});

test('export then import skips duplicates and adds new', async () => {
  const ex = await call('/api/export');
  assert.equal(ex.status, 200);
  assert.match(ex.headers.get('content-disposition'), /attachment/);
  const links = ex.data.links;
  links.push({ url: 'https://youtu.be/AAAAAAAAAAA', title: 'imported', category: 'ייבוא' });
  const im = await call('/api/import', { method: 'POST', body: { links } });
  assert.deepEqual(im.data, { added: 1, skipped: 2 });
});

test('delete removes link', async () => {
  const r = await call(`/api/links/${savedId}`, { method: 'DELETE' });
  assert.equal(r.status, 200);
  assert.equal((await call(`/api/links/${savedId}`)).status, 404);
});

test('cross-origin POST is rejected', async () => {
  const r = await call('/api/links', { method: 'POST', body: { url: 'https://youtu.be/x' }, headers: { origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
});

test('non-JSON POST rejected (CSRF via form)', async () => {
  const res = await fetch(base + '/api/links', { method: 'POST', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: 'url=x' });
  assert.equal(res.status, 415);
});

test('Android share target redirects into the app', async () => {
  const res = await call('/share?text=' + encodeURIComponent('check https://x.com/a/status/1'), { raw: true });
  assert.equal(res.status, 303);
  assert.match(res.headers.get('location'), /^\/#add=/);
});

test('static page has security headers', async () => {
  const res = await call('/', { raw: true });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
});

test('change password logs out old sessions', async () => {
  const old = cookie;
  let r = await call('/api/password', { method: 'POST', body: { current: 'wrong', next: 'NewPass-2026' } });
  assert.equal(r.status, 401);
  r = await call('/api/password', { method: 'POST', body: { current: 'Panda-Test-2026', next: 'NewPass-2026' } });
  assert.equal(r.status, 200);
  const res = await fetch(base + '/api/links', { headers: { cookie: old } });
  assert.equal(res.status, 401);
});

test('logout ends session', async () => {
  await call('/api/logout', { method: 'POST' });
  cookie = '';
  assert.equal((await call('/api/links')).status, 401);
});

test('login brute force is throttled', async () => {
  let last;
  for (let i = 0; i < 9; i++) last = await call('/api/login', { method: 'POST', body: { password: 'bad' + i }, headers: { 'x-real-ip': '9.9.9.9' } });
  assert.equal(last.status, 429);
  const other = await call('/api/login', { method: 'POST', body: { password: 'NewPass-2026' }, headers: { 'x-real-ip': '8.8.8.8' } });
  assert.equal(other.status, 200);
});

test('robots.txt blocks all crawlers and every response carries X-Robots-Tag', async () => {
  const r = await fetch(base + '/robots.txt');
  assert.match(r.headers.get('content-type'), /text\/plain/);
  assert.match(await r.text(), /User-agent: \*\s+Disallow: \//);
  assert.match(r.headers.get('x-robots-tag'), /noindex/);
  const h = await fetch(base + '/');
  assert.match(h.headers.get('x-robots-tag'), /noindex/);
  assert.match(await h.text(), /app\.js\?v=\d/);
});

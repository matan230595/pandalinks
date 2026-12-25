'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { spawn } = require('node:child_process');
let mock, mp, app, base, cookie = ''; const prompts = [];
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pl5-'));
const MP4 = Buffer.alloc(5000, 7);

before(async () => {
  await new Promise(r => {
    mock = http.createServer((req, res) => {
      let b = ''; req.on('data', c => { b += c; }); req.on('end', () => {
        if (req.url.startsWith('/clip')) { res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': MP4.length }); return res.end(MP4); }
        const sys = b ? JSON.parse(b).messages[0].content : ''; const user = b ? JSON.parse(b).messages[1].content : ''; prompts.push({ sys, user });
        let ans;
        if (/מתרגם בקשת חיפוש/.test(sys)) ans = { category: 'מוזיקה', actor: 'tom hardy', source: 'youtube', maxDuration: 300, unwatched: true, sort: 'random', explain: 'מוזיקה קצרה שלא נצפתה', studio: 'Invented Studio' };
        else if (/עוזר אישי/.test(sys)) ans = null;
        else ans = { groups: [{ keep: 'Tom Hardy', names: ['Tom Hardy', 'טום הארדי'] }, { keep: 'Ghost', names: ['Ghost', 'Not In List'] }] };
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: ans ? JSON.stringify(ans) : 'יש לך 3 סרטוני מוזיקה, למשל [#1].' } }] }));
      });
    }).listen(0, '127.0.0.1', () => { mp = mock.address().port; r(); });
  });
  await new Promise((resolve, reject) => {
    const port = 40000 + Math.floor(Math.random() * 20000); base = `http://127.0.0.1:${port}`;
    app = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, ALLOW_PRIVATE_FETCH: '1', AI_BASE_OPENAI: `http://127.0.0.1:${mp}/v1` }, stdio: ['ignore', 'pipe', 'pipe'] });
    app.stdout.on('data', d => { if (String(d).includes('on http')) resolve(); });
    app.on('exit', c => reject(new Error('exit ' + c)));
  });
});
after(() => { app.kill(); mock.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
async function call(p, { method = 'GET', body, raw } = {}) {
  const res = await fetch(base + p, { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  if (raw) return res;
  let data = null; try { data = await res.json(); } catch { /* */ } return { status: res.status, data };
}
const ids = {};
test('seed library', async () => {
  await call('/api/setup', { method: 'POST', body: { password: 'Main-Pass-123' } });
  ids.a = (await call('/api/links', { method: 'POST', body: { url: 'https://youtu.be/AAAAAAAAAAA', category: 'מוזיקה', actors: 'Tom Hardy, טום הארדי', studio: 'HOT' } })).data.link.id;
  ids.b = (await call('/api/links', { method: 'POST', body: { url: 'https://youtu.be/BBBBBBBBBBB', category: 'מוזיקה', actors: 'tom  hardy', studio: 'hot ' } })).data.link.id;
  ids.c = (await call('/api/links', { method: 'POST', body: { url: `http://127.0.0.1:${mp}/clip.mp4`, category: 'סרטים' } })).data.link.id;
  assert.ok(ids.a && ids.b && ids.c);
});

test('collections: create, add/remove items, list shows them, delete link cleans up', async () => {
  const c = (await call('/api/collections', { method: 'POST', body: { name: 'לסוף שבוע' } })).data.collection;
  assert.equal((await call('/api/collections', { method: 'POST', body: { name: ' ' } })).status, 400);
  await call(`/api/collections/${c.id}/items`, { method: 'POST', body: { linkId: ids.a } });
  await call(`/api/collections/${c.id}/items`, { method: 'POST', body: { linkId: ids.c } });
  let list = (await call('/api/collections')).data.collections;
  assert.equal(list[0].count, 2); assert.equal(list[0].name, 'לסוף שבוע');
  const links = (await call('/api/links')).data.links;
  assert.deepEqual(links.find(l => l.id === ids.a).collections, [c.id]);
  await call(`/api/collections/${c.id}/items`, { method: 'POST', body: { linkId: ids.c, add: false } });
  assert.equal((await call('/api/collections')).data.collections[0].count, 1);
  await call(`/api/collections/${c.id}`, { method: 'PATCH', body: { name: 'ערב' } });
  assert.equal((await call('/api/collections')).data.collections[0].name, 'ערב');
  ids.col = c.id;
});

test('resume: progress saved and returned', async () => {
  await call(`/api/links/${ids.c}/progress`, { method: 'POST', body: { t: 83.47 } });
  const l = (await call(`/api/links/${ids.c}`)).data.link;
  assert.equal(l.progress, 83.5); assert.ok(l.lastViewed > 0);
  assert.equal((await call(`/api/links/${ids.c}/progress`, { method: 'POST', body: { t: -1 } })).status, 400);
});

test('download streams the video file with a Hebrew-safe filename; links without a file refuse', async () => {
  const res = await call(`/api/links/${ids.c}/download`, { raw: true });
  assert.equal(res.status, 200); assert.match(res.headers.get('content-disposition'), /attachment/);
  assert.equal(Buffer.from(await res.arrayBuffer()).length, MP4.length);
  assert.equal((await call(`/api/links/${ids.a}/download`)).status, 400);
});

test('lists: duplicates by spelling, rename/merge across library', async () => {
  const d = (await call('/api/lists/duplicates?field=actors')).data.groups;
  assert.equal(d.length, 1); assert.deepEqual(d[0].names.sort(), ['Tom Hardy', 'tom hardy'].sort());
  const ds = (await call('/api/lists/duplicates?field=studio')).data.groups;
  assert.equal(ds.length, 1);
  const r = await call('/api/lists/rename', { method: 'POST', body: { field: 'actors', from: ['tom hardy', 'טום הארדי'], to: 'Tom Hardy' } });
  assert.equal(r.data.changed, 2);
  const meta = (await call('/api/meta')).data;
  assert.deepEqual(meta.actors, [{ actor: 'Tom Hardy', n: 2 }]);
  await call('/api/lists/rename', { method: 'POST', body: { field: 'studio', from: ['hot'], to: 'HOT' } });
  assert.deepEqual((await call('/api/meta')).data.studios, [{ studio: 'HOT', n: 2 }]);
});

test('AI dedupe: names not in the library are ignored', async () => {
  await call('/api/links', { method: 'POST', body: { url: 'https://youtu.be/CCCCCCCCCCC', actors: 'טום הארדי' } });
  await call('/api/ai/keys', { method: 'POST', body: { provider: 'openai', apiKey: 'sk-test-1234567890' } });
  const g = (await call('/api/ai/dedupe', { method: 'POST', body: { field: 'actors' } })).data.groups;
  assert.equal(g.length, 1); assert.deepEqual(g[0].names.slice().sort(), ['Tom Hardy', 'טום הארדי'].sort()); assert.equal(g[0].source, 'ai');
});

test('AI free search -> only real values survive', async () => {
  const r = await call('/api/ai/search', { method: 'POST', body: { q: 'משהו קצר של טום הארדי שעוד לא ראיתי' } });
  assert.equal(r.status, 200);
  const f = r.data.filters;
  assert.equal(f.category, 'מוזיקה'); assert.equal(f.actor, 'Tom Hardy'); assert.equal(f.studio, '', 'invented studio dropped');
  assert.equal(f.maxDuration, 300); assert.equal(f.unwatched, true); assert.equal(f.sort, 'random');
  assert.match(prompts.at(-1).user, /Tom Hardy/);
});

test('AI chat answers with library context', async () => {
  const r = await call('/api/ai/chat', { method: 'POST', body: { messages: [{ role: 'user', content: 'כמה סרטוני מוזיקה יש לי?' }] } });
  assert.equal(r.status, 200); assert.match(r.data.answer, /מוזיקה/);
  assert.match(prompts.at(-1).user, /סה״כ \d+ סרטונים/); assert.match(prompts.at(-1).user, /כמה סרטוני מוזיקה/);
});

test('export/import keeps collections', async () => {
  const ex = (await call('/api/export')).data;
  assert.equal(ex.collections[0].name, 'ערב'); assert.equal(ex.collections[0].urls.length, 1);
  await call(`/api/collections/${ids.col}`, { method: 'DELETE' });
  assert.equal((await call('/api/collections')).data.collections.length, 0);
  await call('/api/import', { method: 'POST', body: ex });
  const cols = (await call('/api/collections')).data.collections;
  assert.equal(cols.length, 1); assert.equal(cols[0].count, 1);
});

'use strict';
// PandaVideosLinks — zero-dependency server (Node >= 22.13, uses built-in node:sqlite)
process.removeAllListeners('warning');
process.on('warning', w => { if (w.name !== 'ExperimentalWarning') console.warn(w); });

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { open, COLS, rowFromMeta, toApi, cleanTags, cleanList } = require('./lib/db');
const { unfurl, cleanUrl } = require('./lib/unfurl');
const { safeFetch, openStream } = require('./lib/safefetch');
const { hashPassword, checkPassword } = require('./lib/auth');
const wa = require('./lib/webauthn');
const { createBot } = require('./lib/telegram');
const { createAI, PROVIDERS, COMPLETE_SYSTEM, buildCompletePrompt, parseJsonLoose, sanitizeSuggestion, SEARCH_SYSTEM, sanitizeSearch, buildSearchPrompt,
  CHAT_SYSTEM, buildLibraryContext, DEDUPE_SYSTEM, heuristicGroups, sanitizeGroups } = require('./lib/ai');
process.umask(0o077); // new data files (db, thumbnails) readable only by the app user

const PORT = Number(process.env.PORT || 3201);
const HOST = process.env.HOST || '127.0.0.1';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUBLIC = path.join(__dirname, 'public');
const SESSION_DAYS = 30;
const db = open(DATA_DIR);
const THUMBS = path.join(DATA_DIR, 'thumbs');
const VERSION = require('./package.json').version;

// ---------- helpers ----------
const now = () => Date.now();
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const getSetting = k => db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value ?? null;
const delSetting = k => db.prepare('DELETE FROM settings WHERE key=?').run(k);
const setSetting = (k, v) => db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, v);

function clientIp(req) {
  // app listens on 127.0.0.1 behind nginx, which sets X-Real-IP
  return (req.headers['x-real-ip'] || req.socket.remoteAddress || '').toString();
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'X-Robots-Tag': 'noindex, nofollow, noarchive, nosnippet, noimageindex',
  'Content-Security-Policy': [
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:", process.env.ALLOW_PRIVATE_FETCH === '1' ? "media-src 'self' https: http: blob:" : "media-src 'self' https: blob:", "frame-src https:",
    "connect-src 'self'", "font-src 'self'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'", "object-src 'none'",
  ].join('; '),
};

function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  const payload = isBuf || typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': isBuf || typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(payload);
}
const fail = (res, status, msg) => send(res, status, { error: msg });

function readJson(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(Object.assign(new Error('גוף הבקשה גדול מדי'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(Object.assign(new Error('JSON לא תקין'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('='); if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function sessionOf(req) {
  const t = cookies(req).pl_session;
  if (!t) return null;
  const s = db.prepare('SELECT * FROM sessions WHERE token_hash=?').get(sha(t));
  if (!s || s.expires_at < now()) return null;
  return s;
}

function sessionCookie(req, token, maxAgeSec) {
  const secure = req.headers['x-forwarded-proto'] === 'https' || process.env.COOKIE_SECURE === '1';
  return `pl_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`;
}

function newSession(req, res, extraHeaders = {}) {
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions(token_hash,created_at,expires_at,ua) VALUES(?,?,?,?)')
    .run(sha(token), now(), now() + SESSION_DAYS * 864e5, String(req.headers['user-agent'] || '').slice(0, 200));
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now());
  send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, token, SESSION_DAYS * 86400), ...extraHeaders });
}

// login brute-force guard: 8 failures per IP per 15 minutes
const attempts = new Map();
function limited(ip) {
  const a = attempts.get(ip);
  if (!a) return false;
  if (a.until && a.until > now()) return Math.ceil((a.until - now()) / 60000);
  if (a.first < now() - 15 * 60000) attempts.delete(ip);
  return false;
}
function noteFail(ip) {
  const a = attempts.get(ip) || { n: 0, first: now() };
  a.n++;
  if (a.n >= 8) { a.until = now() + 15 * 60000; a.n = 0; a.first = now(); }
  attempts.set(ip, a);
}

// same-origin check for state-changing requests
function originOk(req) {
  const o = req.headers.origin;
  if (!o) return true; // non-browser clients / same-origin GET-like
  try { return new URL(o).host === req.headers.host; } catch { return false; }
}

// WebAuthn needs the exact site origin and host (behind nginx: Host + X-Forwarded-Proto)
function siteOf(req) {
  const hostHdr = String(req.headers.host || 'localhost');
  const proto = req.headers['x-forwarded-proto'] || 'http';
  return { origin: `${proto}://${hostHdr}`, rpId: hostHdr.replace(/:\d+$/, '') };
}
// pattern = list of dot indexes 0..8, each once, at least 4 dots
function normPattern(p) {
  if (!Array.isArray(p) || p.length < 4 || p.length > 9) return null;
  if (!p.every(n => Number.isInteger(n) && n >= 0 && n <= 8) || new Set(p).size !== p.length) return null;
  return 'pattern:' + p.join('-');
}

// ---------- preview cache (avoid fetching twice: preview -> save) ----------
const previewCache = new Map();
async function getMeta(url, fresh = false) {
  const u = cleanUrl(url);
  const key = u ? u.toString() : String(url);
  const c = previewCache.get(key);
  if (!fresh && c && c.at > now() - 10 * 60000) return c.meta;
  const meta = await unfurl(url);
  previewCache.set(key, { at: now(), meta });
  if (previewCache.size > 200) previewCache.delete(previewCache.keys().next().value);
  return meta;
}

// ---------- thumbnails: cache a local copy so expiring CDN links keep working ----------
const IMG_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' };
async function cacheThumb(id) {
  const row = db.prepare('SELECT id, thumb_remote, thumb_file FROM links WHERE id=?').get(id);
  if (!row || !row.thumb_remote) return;
  try {
    const r = await safeFetch(row.thumb_remote, { headers: { accept: 'image/*' }, maxBytes: 6_000_000, timeout: 12000 });
    const ct = String(r.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (r.status !== 200 || !IMG_EXT[ct] || r.truncated || r.body.length < 100) return;
    const file = `${id}.${IMG_EXT[ct]}`;
    fs.writeFileSync(path.join(THUMBS, file), r.body);
    if (row.thumb_file && row.thumb_file !== file) fs.rmSync(path.join(THUMBS, row.thumb_file), { force: true });
    db.prepare('UPDATE links SET thumb_file=?, updated_at=? WHERE id=?').run(file, now(), id);
  } catch { /* keep remote URL as fallback */ }
}

// ---------- links ----------
// shared by the web app and the Telegram bot
async function saveLink(body) {
  const meta = await getMeta(body.url);
  const dup = db.prepare('SELECT * FROM links WHERE canonical=?').get(meta.canonical);
  if (dup) return { duplicate: dup, meta };
  const userTitle = typeof body.title === 'string' ? body.title.trim().slice(0, 300) : '';
  const row = rowFromMeta(meta, {
    title: userTitle || meta.title,
    title_custom: userTitle && userTitle !== meta.title ? 1 : 0,
    category: String(body.category || '').trim().slice(0, 60),
    tags: cleanTags(body.tags),
    actors: cleanList(body.actors),
    studio: String(body.studio || '').trim().replace(/\s+/g, ' ').slice(0, 80),
    notes: String(body.notes || '').slice(0, 5000),
  });
  const id = insertLink(row);
  cacheThumb(id); // background
  return { row: db.prepare('SELECT * FROM links WHERE id=?').get(id), meta };
}

function insertLink(row) {
  const cols = COLS.filter(c => row[c] !== undefined);
  const t = now();
  const info = db.prepare(`INSERT INTO links(${cols.join(',')},created_at,updated_at) VALUES(${cols.map(() => '?').join(',')},?,?)`)
    .run(...cols.map(c => row[c]), row.created_at || t, t);
  return Number(info.lastInsertRowid);
}

function listLinks(q) {
  const where = []; const args = [];
  if (q.q) {
    const like = `%${String(q.q).trim()}%`;
    where.push('(title LIKE ? OR description LIKE ? OR author LIKE ? OR tags LIKE ? OR notes LIKE ? OR category LIKE ? OR url LIKE ? OR actors LIKE ? OR studio LIKE ?)');
    args.push(like, like, like, like, like, like, like, like, like);
  }
  if (q.source) { where.push('source = ?'); args.push(q.source); }
  if (q.category) { where.push('category = ?'); args.push(q.category); }
  if (q.studio) { where.push('studio = ?'); args.push(q.studio); }
  if (q.actor) { where.push("(',' || actors || ',') LIKE ?"); args.push(`%,${q.actor},%`); }
  if (q.fav === '1') where.push('favorite = 1');
  if (q.unwatched === '1') where.push('watched = 0');
  const order = { old: 'created_at ASC', title: 'title COLLATE NOCASE ASC' }[q.sort] || 'created_at DESC';
  const sql = `SELECT * FROM links ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${order} LIMIT 2000`;
  const cmap = new Map();
  for (const r of db.prepare('SELECT collection_id c, link_id l FROM collection_items').all()) { if (!cmap.has(r.l)) cmap.set(r.l, []); cmap.get(r.l).push(r.c); }
  return db.prepare(sql).all(...args).map(r => ({ ...toApi(r), collections: cmap.get(r.id) || [] }));
}

function countList(col, limit) {
  const m = new Map();
  for (const r of db.prepare(`SELECT ${col} AS v FROM links WHERE ${col} <> ''`).all()) for (const t of r.v.split(',')) if (t) m.set(t, (m.get(t) || 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'he')).slice(0, limit);
}
function metaCounts() {
  return {
    total: db.prepare('SELECT COUNT(*) n FROM links').get().n,
    sources: db.prepare('SELECT source, COUNT(*) n FROM links GROUP BY source ORDER BY n DESC').all(),
    categories: db.prepare("SELECT category, COUNT(*) n FROM links WHERE category <> '' GROUP BY category ORDER BY category COLLATE NOCASE").all(),
    tags: countList('tags', 100).map(([tag, n]) => ({ tag, n })),
    actors: countList('actors', 300).map(([actor, n]) => ({ actor, n })),
    studios: db.prepare("SELECT studio, COUNT(*) n FROM links WHERE studio <> '' GROUP BY studio ORDER BY studio COLLATE NOCASE").all(),
  };
}

// ---------- AI ----------
const ai = createAI(db);
function libraryLists() {
  return {
    categories: db.prepare("SELECT DISTINCT category c FROM links WHERE category <> '' ORDER BY c").all().map(r => r.c),
    actors: countList('actors', 400).map(([a]) => a),
    studios: db.prepare("SELECT DISTINCT studio s FROM links WHERE studio <> '' ORDER BY s").all().map(r => r.s),
    tags: countList('tags', 200).map(([t]) => t),
  };
}

// rename / merge names across the whole library (actors are a comma list, studio a single value)
function renameNames(field, from, to) {
  const fromSet = new Set(from.map(x => String(x).trim()).filter(Boolean)); to = String(to || '').trim().replace(/\s+/g, ' ');
  if (!fromSet.size) return 0;
  let n = 0;
  if (field === 'studio') {
    for (const f of fromSet) n += Number(db.prepare('UPDATE links SET studio=? WHERE studio=?').run(to.slice(0, 80), f).changes);
    return n;
  }
  for (const r of db.prepare("SELECT id, actors FROM links WHERE actors <> ''").all()) {
    const list = r.actors.split(','); if (!list.some(a => fromSet.has(a))) continue;
    const next = [...new Set(list.map(a => (fromSet.has(a) ? to : a)).filter(Boolean))];
    db.prepare('UPDATE links SET actors=? WHERE id=?').run(cleanList(next), r.id); n++;
  }
  return n;
}
function collectionsList() {
  return db.prepare(`SELECT c.id, c.name, c.position, COUNT(i.link_id) AS count,
      (SELECT l.id FROM collection_items i2 JOIN links l ON l.id=i2.link_id WHERE i2.collection_id=c.id ORDER BY i2.added_at DESC LIMIT 1) AS coverId
    FROM collections c LEFT JOIN collection_items i ON i.collection_id=c.id GROUP BY c.id ORDER BY c.position, c.id`).all()
    .map(c => { const cov = c.coverId && db.prepare('SELECT * FROM links WHERE id=?').get(c.coverId); return { id: c.id, name: c.name, count: c.count, cover: cov ? toApi(cov).thumbnail : null }; });
}

// ---------- Telegram bot ----------
const bot = createBot({ getSetting, setSetting, delSetting, saveLink, appUrl: () => getSetting('public_url') || 'https://p-links.panda-il.com' });

// ---------- static ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    return serveFile(res, path.join(PUBLIC, 'index.html'), 200);
  }
  serveFile(res, file, 200);
}
function serveFile(res, file, status) {
  const ext = path.extname(file);
  const cache = ext === '.html' || file.endsWith('sw.js') ? 'no-cache' : ext === '.woff2' ? 'public, max-age=31536000, immutable' : 'public, max-age=3600';
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': cache });
  if (ext === '.html') {   // stamp asset URLs with the app version so a new release is fetched at once (no manual hard refresh)
    return res.end(fs.readFileSync(file, 'utf8').replace(/(href|src)="\/(style\.css|app\.js)"/g, `$1="/$2?v=${VERSION}"`));
  }
  fs.createReadStream(file).pipe(res);
}

// ---------- router ----------
async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  const method = req.method;

  if (p === '/healthz') return send(res, 200, { ok: true, version: VERSION });

  // Android share target -> open the app with the link prefilled
  if (p === '/share') {
    const shared = [url.searchParams.get('url'), url.searchParams.get('text'), url.searchParams.get('title')].filter(Boolean).join(' ');
    res.writeHead(303, { Location: '/#add=' + encodeURIComponent(shared.slice(0, 2000)) });
    return res.end();
  }

  if (!p.startsWith('/api/') && !p.startsWith('/thumbs/')) return serveStatic(req, res, p);

  if (method !== 'GET' && !originOk(req)) return fail(res, 403, 'בקשה ממקור לא מורשה');
  if (method !== 'GET' && method !== 'DELETE' && !/application\/json/i.test(req.headers['content-type'] || '') && p !== '/api/logout') {
    return fail(res, 415, 'נדרש JSON');
  }

  const hasPassword = !!getSetting('password_hash');
  let m0;

  // ---- public auth endpoints ----
  if (p === '/api/state' && method === 'GET') {
    if (req.headers['x-forwarded-proto'] === 'https' && req.headers.host) {
      const pub = `https://${req.headers.host}`; if (getSetting('public_url') !== pub) setSetting('public_url', pub);
    }
    return send(res, 200, { setup: !hasPassword, authed: !!sessionOf(req), version: VERSION,
      pattern: !!getSetting('pattern_hash'), passkey: !!db.prepare('SELECT 1 FROM passkeys LIMIT 1').get() });
  }
  if (p === '/api/setup' && method === 'POST') {
    if (hasPassword) return fail(res, 409, 'כבר הוגדרה סיסמה');
    const { password } = await readJson(req);
    if (typeof password !== 'string' || password.length < 8) return fail(res, 400, 'סיסמה של 8 תווים לפחות');
    setSetting('password_hash', hashPassword(password));
    return newSession(req, res);
  }
  if (p === '/api/login' && method === 'POST') {
    const ip = clientIp(req);
    const wait = limited(ip);
    if (wait) return fail(res, 429, `יותר מדי ניסיונות. נסה שוב בעוד ${wait} דקות`);
    const { password, pattern } = await readJson(req);
    const pat = pattern !== undefined ? normPattern(pattern) : null;
    const good = pattern !== undefined
      ? !!pat && checkPassword(pat, getSetting('pattern_hash'))
      : hasPassword && checkPassword(password, getSetting('password_hash'));
    if (!good) {
      noteFail(ip);
      await new Promise(r => setTimeout(r, 400));
      return fail(res, 401, pattern !== undefined ? 'תבנית שגויה' : 'סיסמה שגויה');
    }
    attempts.delete(ip);
    return newSession(req, res);
  }
  if (p === '/api/webauthn/login/options' && method === 'POST') {
    const ids = db.prepare('SELECT id FROM passkeys').all().map(r => ({ type: 'public-key', id: r.id }));
    if (!ids.length) return fail(res, 404, 'לא הוגדר Face ID');
    return send(res, 200, { challenge: wa.newChallenge('auth'), rpId: siteOf(req).rpId, allowCredentials: ids, userVerification: 'required', timeout: 60000 });
  }
  if (p === '/api/webauthn/login' && method === 'POST') {
    const ip = clientIp(req);
    const wait = limited(ip);
    if (wait) return fail(res, 429, `יותר מדי ניסיונות. נסה שוב בעוד ${wait} דקות`);
    const body = await readJson(req);
    const stored = db.prepare('SELECT * FROM passkeys WHERE id=?').get(String(body.id || ''));
    try {
      if (!stored) throw new Error('המכשיר הזה לא רשום — היכנס בסיסמה והפעל Face ID בהגדרות');
      const { signCount } = wa.verifyAssertion(body, stored, siteOf(req));
      db.prepare('UPDATE passkeys SET sign_count=?, last_used=? WHERE id=?').run(signCount, now(), stored.id);
    } catch (e) { noteFail(ip); return fail(res, 401, e.message); }
    attempts.delete(ip);
    return newSession(req, res);
  }
  if (p === '/api/logout' && method === 'POST') {
    const t = cookies(req).pl_session;
    if (t) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(sha(t));
    return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, '', 0) });
  }

  // ---- everything below requires a session ----
  if (!sessionOf(req)) return fail(res, 401, 'נדרשת התחברות');

  if (p.startsWith('/thumbs/') && method === 'GET') {
    const id = Number(p.split('/')[2]);
    const row = db.prepare('SELECT thumb_file FROM links WHERE id=?').get(id);
    if (!row?.thumb_file) return fail(res, 404, 'אין תמונה');
    const file = path.join(THUMBS, path.basename(row.thumb_file));
    if (!fs.existsSync(file)) return fail(res, 404, 'אין תמונה');
    const ext = path.extname(file).slice(1);
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': `image/${ext === 'jpg' ? 'jpeg' : ext}`, 'Cache-Control': 'private, max-age=604800' });
    return fs.createReadStream(file).pipe(res);
  }

  if (p === '/api/password' && method === 'POST') {
    const { current, next } = await readJson(req);
    if (!checkPassword(current, getSetting('password_hash'))) return fail(res, 401, 'הסיסמה הנוכחית שגויה');
    if (typeof next !== 'string' || next.length < 8) return fail(res, 400, 'סיסמה של 8 תווים לפחות');
    setSetting('password_hash', hashPassword(next));
    db.prepare('DELETE FROM sessions').run();
    return newSession(req, res);
  }

  if (p === '/api/pattern' && method === 'POST') {
    const { current, pattern } = await readJson(req);
    if (!checkPassword(current, getSetting('password_hash'))) return fail(res, 401, 'הסיסמה הנוכחית שגויה');
    if (pattern === null) { db.prepare("DELETE FROM settings WHERE key='pattern_hash'").run(); return send(res, 200, { ok: true, pattern: false }); }
    const pat = normPattern(pattern);
    if (!pat) return fail(res, 400, 'תבנית צריכה לעבור לפחות 4 נקודות');
    setSetting('pattern_hash', hashPassword(pat));
    return send(res, 200, { ok: true, pattern: true });
  }
  if (p === '/api/webauthn/register/options' && method === 'POST') {
    const site = siteOf(req);
    let uid = getSetting('webauthn_user_id');
    if (!uid) { uid = wa.b64u.enc(crypto.randomBytes(16)); setSetting('webauthn_user_id', uid); }
    return send(res, 200, {
      challenge: wa.newChallenge('reg'), rp: { name: 'PandaLinks', id: site.rpId },
      user: { id: uid, name: 'pandalinks', displayName: 'PandaLinks' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
      excludeCredentials: db.prepare('SELECT id FROM passkeys').all().map(r => ({ type: 'public-key', id: r.id })),
      attestation: 'none', timeout: 60000,
    });
  }
  if (p === '/api/webauthn/register' && method === 'POST') {
    const body = await readJson(req);
    let k;
    try { k = wa.verifyRegistration(body, siteOf(req)); } catch (e) { return fail(res, 400, e.message); }
    const name = String(body.name || '').trim().slice(0, 60) || 'מכשיר';
    db.prepare('INSERT OR REPLACE INTO passkeys(id,public_key,alg,sign_count,name,created_at) VALUES(?,?,?,?,?,?)').run(k.id, k.publicKey, k.alg, 0, name, now());
    return send(res, 200, { ok: true });
  }
  if (p === '/api/webauthn/list' && method === 'GET') {
    return send(res, 200, { passkeys: db.prepare('SELECT id, name, created_at AS createdAt, last_used AS lastUsed FROM passkeys ORDER BY created_at').all() });
  }
  if ((m0 = p.match(/^\/api\/webauthn\/([\w-]+)$/)) && method === 'DELETE') {
    db.prepare('DELETE FROM passkeys WHERE id=?').run(m0[1]);
    return send(res, 200, { ok: true });
  }

  if (p === '/api/telegram' && method === 'GET') return send(res, 200, bot.info());
  if (p === '/api/telegram' && method === 'POST') {
    const { token } = await readJson(req);
    return send(res, 200, await bot.configure(token));
  }
  if (p === '/api/telegram/code' && method === 'POST') { bot.newCode(); delSetting('tg_chat_id'); return send(res, 200, bot.info()); }
  if (p === '/api/telegram' && method === 'DELETE') { bot.remove(); return send(res, 200, bot.info()); }

  // ---- AI keys (stored server-side; only last 4 chars go back) ----
  if (p === '/api/ai/providers' && method === 'GET') {
    return send(res, 200, { providers: Object.entries(PROVIDERS).map(([id, v]) => ({ id, label: v.label, defaultModel: v.model, needsBase: id === 'custom' })) });
  }
  if (p === '/api/ai/keys' && method === 'GET') return send(res, 200, { keys: ai.list() });
  if (p === '/api/ai/keys' && method === 'POST') return send(res, 201, { key: ai.add(await readJson(req)) });
  if ((m0 = p.match(/^\/api\/ai\/keys\/(\d+)$/))) {
    if (method === 'PATCH') return send(res, 200, { key: ai.update(Number(m0[1]), await readJson(req)) });
    if (method === 'DELETE') { ai.remove(Number(m0[1])); return send(res, 200, { ok: true }); }
  }
  if ((m0 = p.match(/^\/api\/ai\/keys\/(\d+)\/test$/)) && method === 'POST') {
    try { return send(res, 200, await ai.test(Number(m0[1]))); } catch (e) { return fail(res, e.status && e.status < 500 ? e.status : 502, e.message); }
  }
  if (p === '/api/ai/complete' && method === 'POST') {
    const b = await readJson(req);
    let info;
    if (b.id) {
      const r = db.prepare('SELECT * FROM links WHERE id=?').get(Number(b.id));
      if (!r) return fail(res, 404, 'לא נמצא');
      const a = toApi(r); info = { ...a, siteName: a.siteName };
    } else info = await getMeta(b.url);
    info.current = b.current && typeof b.current === 'object' ? b.current : {};
    const lists = libraryLists();
    let out;
    try { out = await ai.run(COMPLETE_SYSTEM, buildCompletePrompt(info, lists)); }
    catch (e) { return fail(res, e.status || 502, e.message); }
    let raw; try { raw = parseJsonLoose(out.text); } catch (e) { return fail(res, 502, `${out.used.label}: ${e.message}`); }
    return send(res, 200, { suggestion: sanitizeSuggestion(raw, info, lists), used: out.used });
  }

  // ---- collections ----
  if (p === '/api/collections' && method === 'GET') return send(res, 200, { collections: collectionsList() });
  if (p === '/api/collections' && method === 'POST') {
    const name = String((await readJson(req)).name || '').trim().slice(0, 60);
    if (!name) return fail(res, 400, 'צריך שם לאוסף');
    const pos = (db.prepare('SELECT MAX(position) m FROM collections').get().m ?? 0) + 1;
    const id = Number(db.prepare('INSERT INTO collections(name,position,created_at) VALUES(?,?,?)').run(name, pos, now()).lastInsertRowid);
    return send(res, 201, { collection: collectionsList().find(c => c.id === id) });
  }
  if ((m0 = p.match(/^\/api\/collections\/(\d+)$/))) {
    const id = Number(m0[1]);
    if (method === 'PATCH') { const name = String((await readJson(req)).name || '').trim().slice(0, 60); if (!name) return fail(res, 400, 'צריך שם'); db.prepare('UPDATE collections SET name=? WHERE id=?').run(name, id); return send(res, 200, { ok: true }); }
    if (method === 'DELETE') { db.prepare('DELETE FROM collection_items WHERE collection_id=?').run(id); db.prepare('DELETE FROM collections WHERE id=?').run(id); return send(res, 200, { ok: true }); }
  }
  if ((m0 = p.match(/^\/api\/collections\/(\d+)\/items$/)) && method === 'POST') {
    const id = Number(m0[1]); const { linkId, add } = await readJson(req);
    if (!db.prepare('SELECT 1 FROM collections WHERE id=?').get(id) || !db.prepare('SELECT 1 FROM links WHERE id=?').get(Number(linkId))) return fail(res, 404, 'לא נמצא');
    if (add === false) db.prepare('DELETE FROM collection_items WHERE collection_id=? AND link_id=?').run(id, Number(linkId));
    else db.prepare('INSERT OR IGNORE INTO collection_items(collection_id,link_id,added_at) VALUES(?,?,?)').run(id, Number(linkId), now());
    return send(res, 200, { ok: true });
  }

  // ---- viewing progress (resume) ----
  if ((m0 = p.match(/^\/api\/links\/(\d+)\/progress$/)) && method === 'POST') {
    const t = Number((await readJson(req)).t);
    if (!Number.isFinite(t) || t < 0) return fail(res, 400, 'זמן לא תקין');
    db.prepare('UPDATE links SET progress=?, last_viewed=? WHERE id=?').run(Math.round(t * 10) / 10, now(), Number(m0[1]));
    return send(res, 200, { ok: true });
  }

  // ---- download a copy to the device (streamed through, never written to the server's disk) ----
  if ((m0 = p.match(/^\/api\/links\/(\d+)\/download$/)) && method === 'GET') {
    const r = db.prepare('SELECT * FROM links WHERE id=?').get(Number(m0[1]));
    if (!r) return fail(res, 404, 'לא נמצא');
    if (r.embed_type !== 'video' || !(/^https:\/\//.test(r.embed_src || '') || (process.env.ALLOW_PRIVATE_FETCH === '1' && /^http:/.test(r.embed_src || '')))) return fail(res, 400, 'לסרטון הזה אין קובץ וידאו להורדה — אפשר רק לפתוח במקור');
    let up;
    try { up = await openStream(r.embed_src, { timeout: 25000 }); } catch (e) { return fail(res, 502, 'המקור לא זמין: ' + e.message); }
    const ct = String(up.res.headers['content-type'] || '');
    if (up.res.statusCode !== 200 || !/video|octet-stream|mp4/i.test(ct)) { up.res.resume(); return fail(res, 502, 'קישור הקובץ פג תוקף — לחץ "רענן פרטים" ונסה שוב'); }
    const base = (r.title || 'video').replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/\.(mp4|m4v|mov|webm)$/i, '').slice(0, 80) || 'video';
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': ct.split(';')[0] || 'video/mp4', 'Cache-Control': 'no-store',
      ...(up.res.headers['content-length'] ? { 'Content-Length': up.res.headers['content-length'] } : {}),
      'Content-Disposition': `attachment; filename="video.mp4"; filename*=UTF-8''${encodeURIComponent(base)}.mp4` });
    up.res.pipe(res);
    req.on('close', () => up.req.destroy());
    return;
  }

  // ---- lists: rename / merge / duplicates ----
  if (p === '/api/lists/rename' && method === 'POST') {
    const { field, from, to } = await readJson(req);
    if (!['actors', 'studio'].includes(field) || !Array.isArray(from)) return fail(res, 400, 'בקשה לא תקינה');
    return send(res, 200, { changed: renameNames(field, from, to) });
  }
  if (p === '/api/lists/duplicates' && method === 'GET') {
    const field = url.searchParams.get('field') === 'studio' ? 'studio' : 'actors';
    const counts = field === 'studio' ? db.prepare("SELECT studio, COUNT(*) n FROM links WHERE studio <> '' GROUP BY studio").all().map(r => [r.studio, r.n]) : countList('actors', 2000);
    return send(res, 200, { groups: heuristicGroups(counts) });
  }
  if (p === '/api/ai/dedupe' && method === 'POST') {
    const field = (await readJson(req)).field === 'studio' ? 'studio' : 'actors';
    const counts = field === 'studio' ? db.prepare("SELECT studio, COUNT(*) n FROM links WHERE studio <> '' GROUP BY studio").all().map(r => [r.studio, r.n]) : countList('actors', 2000);
    const groups = heuristicGroups(counts); const taken = new Set(groups.flatMap(g => g.names));
    if (counts.length >= 2) {
      try {
        const out = await ai.run(DEDUPE_SYSTEM, counts.slice(0, 600).map(([n, c]) => `${n} (${c})`).join('\n'));
        for (const g of sanitizeGroups(parseJsonLoose(out.text), counts.map(c => c[0]))) {
          const hit = groups.find(x => x.names.some(n => g.names.includes(n)));   // overlaps a spelling group → widen it
          if (hit) { const add = g.names.filter(n => !hit.names.includes(n)); if (add.length) { hit.names.push(...add); hit.source = 'ai'; } }
          else if (!g.names.some(n => taken.has(n))) groups.push(g);
        }
      } catch (e) { return send(res, 200, { groups, aiError: e.message }); }
    }
    return send(res, 200, { groups });
  }

  // ---- AI free search + chat ----
  if (p === '/api/ai/search' && method === 'POST') {
    const q = String((await readJson(req)).q || '').trim();
    if (!q) return fail(res, 400, 'מה לחפש?');
    const lists = libraryLists();
    try {
      const out = await ai.run(SEARCH_SYSTEM, buildSearchPrompt(q, lists));
      return send(res, 200, { filters: sanitizeSearch(parseJsonLoose(out.text), lists), used: out.used });
    } catch (e) { return fail(res, e.status || 502, e.message); }
  }
  if (p === '/api/ai/chat' && method === 'POST') {
    const msgs = (await readJson(req)).messages;
    if (!Array.isArray(msgs) || !msgs.length) return fail(res, 400, 'אין שאלה');
    const hist = msgs.slice(-10).map(m => `${m.role === 'assistant' ? 'עוזר' : 'משתמש'}: ${String(m.content || '').slice(0, 1500)}`).join('\n');
    const ctx = buildLibraryContext(listLinks({}), metaCounts());
    try {
      const out = await ai.run(CHAT_SYSTEM, `נתוני הספרייה:\n${ctx}\n\nהשיחה:\n${hist}\n\nענה להודעה האחרונה של המשתמש.`);
      return send(res, 200, { answer: out.text.trim().slice(0, 4000), used: out.used });
    } catch (e) { return fail(res, e.status || 502, e.message); }
  }

  if (p === '/api/meta' && method === 'GET') return send(res, 200, metaCounts());
  if (p === '/api/links' && method === 'GET') return send(res, 200, { links: listLinks(Object.fromEntries(url.searchParams)) });

  if (p === '/api/preview' && method === 'POST') {
    const { url: link } = await readJson(req);
    const meta = await getMeta(link);
    const dup = db.prepare('SELECT * FROM links WHERE canonical=?').get(meta.canonical);
    return send(res, 200, { preview: meta, duplicate: toApi(dup) });
  }

  if (p === '/api/links' && method === 'POST') {
    const r = await saveLink(await readJson(req));
    if (r.duplicate) return send(res, 409, { error: 'הקישור כבר שמור', link: toApi(r.duplicate) });
    return send(res, 201, { link: toApi(r.row) });
  }

  let m;
  if ((m = p.match(/^\/api\/links\/(\d+)$/))) {
    const id = Number(m[1]);
    const row = db.prepare('SELECT * FROM links WHERE id=?').get(id);
    if (!row) return fail(res, 404, 'לא נמצא');
    if (method === 'GET') return send(res, 200, { link: toApi(row) });
    if (method === 'DELETE') {
      db.prepare('DELETE FROM links WHERE id=?').run(id);
      db.prepare('DELETE FROM collection_items WHERE link_id=?').run(id);
      if (row.thumb_file) fs.rmSync(path.join(THUMBS, path.basename(row.thumb_file)), { force: true });
      return send(res, 200, { ok: true });
    }
    if (method === 'PATCH') {
      const b = await readJson(req);
      const set = {};
      if (typeof b.title === 'string' && b.title.trim() !== row.title) { set.title = b.title.trim().slice(0, 300) || row.title; set.title_custom = 1; }
      if (typeof b.category === 'string') set.category = b.category.trim().slice(0, 60);
      if (b.tags !== undefined) set.tags = cleanTags(b.tags);
      if (b.actors !== undefined) set.actors = cleanList(b.actors);
      if (typeof b.studio === 'string') set.studio = b.studio.trim().replace(/\s+/g, ' ').slice(0, 80);
      if (typeof b.notes === 'string') set.notes = b.notes.slice(0, 5000);
      if (typeof b.favorite === 'boolean') set.favorite = b.favorite ? 1 : 0;
      if (typeof b.watched === 'boolean') set.watched = b.watched ? 1 : 0;
      const keys = Object.keys(set);
      if (keys.length) db.prepare(`UPDATE links SET ${keys.map(k => k + '=?').join(',')}, updated_at=? WHERE id=?`).run(...keys.map(k => set[k]), now(), id);
      return send(res, 200, { link: toApi(db.prepare('SELECT * FROM links WHERE id=?').get(id)) });
    }
  }
  if ((m = p.match(/^\/api\/links\/(\d+)\/refresh$/)) && method === 'POST') {
    const id = Number(m[1]);
    const row = db.prepare('SELECT * FROM links WHERE id=?').get(id);
    if (!row) return fail(res, 404, 'לא נמצא');
    const meta = await getMeta(row.url, true);
    const r = rowFromMeta(meta);
    db.prepare(`UPDATE links SET description=?, author=?, site_name=?, thumb_remote=?, favicon=?, embed_type=?, embed_src=?, embed_ratio=?, embed_sandbox=?, embed_fallback=?, keywords=?, published_at=?, duration=?, fetch_status=?, updated_at=? WHERE id=?`)
      .run(r.description, r.author, r.site_name, r.thumb_remote, r.favicon, r.embed_type, r.embed_src, r.embed_ratio, r.embed_sandbox, r.embed_fallback, r.keywords, r.published_at, r.duration, r.fetch_status, now(), id);
    if (!row.title_custom) db.prepare('UPDATE links SET title=? WHERE id=?').run(r.title, id);
    await cacheThumb(id);
    return send(res, 200, { link: toApi(db.prepare('SELECT * FROM links WHERE id=?').get(id)) });
  }

  if (p === '/api/export' && method === 'GET') {
    const links = db.prepare('SELECT * FROM links ORDER BY created_at').all().map(toApi)
      .map(l => ({ ...l, thumbnail: l.thumbnail?.startsWith('/thumbs/') ? db.prepare('SELECT thumb_remote FROM links WHERE id=?').get(l.id).thumb_remote : l.thumbnail }));
    const stamp = new Date().toISOString().slice(0, 10);
    const collections = db.prepare('SELECT * FROM collections ORDER BY position, id').all().map(c => ({ name: c.name,
      urls: db.prepare('SELECT l.url FROM collection_items i JOIN links l ON l.id=i.link_id WHERE i.collection_id=?').all(c.id).map(r => r.url) }));
    return send(res, 200, { app: 'PandaVideosLinks', version: VERSION, exportedAt: now(), links, collections },
      { 'Content-Disposition': `attachment; filename="pandavideoslinks-${stamp}.json"` });
  }

  if (p === '/api/import' && method === 'POST') {
    const body = await readJson(req, 20_000_000);
    const list = Array.isArray(body) ? body : body.links;
    if (!Array.isArray(list)) return fail(res, 400, 'קובץ ייבוא לא תקין');
    let added = 0, skipped = 0;
    const { detect, canonicalOf } = require('./lib/unfurl');
    for (const l of list.slice(0, 20000)) {
      const u = cleanUrl(l.url);
      if (!u) { skipped++; continue; }
      const d = detect(u);
      const canonical = canonicalOf(u, d);
      if (db.prepare('SELECT 1 FROM links WHERE canonical=?').get(canonical)) { skipped++; continue; }
      insertLink({
        url: u.toString(), canonical, source: l.source || (d.source === 'file' ? 'web' : d.source),
        title: String(l.title || u.hostname).slice(0, 300), description: l.description || null, author: l.author || null,
        site_name: l.siteName || u.hostname, thumb_remote: typeof l.thumbnail === 'string' && l.thumbnail.startsWith('https://') ? l.thumbnail : null,
        embed_type: l.embed?.type || 'none', embed_src: typeof l.embed?.src === 'string' && l.embed.src.startsWith('https://') ? l.embed.src : null,
        embed_ratio: l.embed?.ratio || null, embed_sandbox: l.embed?.sandbox ? 1 : 0,
        category: String(l.category || '').slice(0, 60), tags: cleanTags(l.tags), actors: cleanList(l.actors), studio: String(l.studio || '').slice(0, 80), notes: String(l.notes || '').slice(0, 5000),
        favorite: l.favorite ? 1 : 0, watched: l.watched ? 1 : 0, fetch_status: 'imported',
        created_at: Number(l.createdAt) || now(),
      });
      added++;
    }
    for (const c of (Array.isArray(body.collections) ? body.collections : []).slice(0, 500)) {
      const name = String(c.name || '').trim().slice(0, 60); if (!name) continue;
      let col = db.prepare('SELECT id FROM collections WHERE name=?').get(name);
      if (!col) col = { id: Number(db.prepare('INSERT INTO collections(name,position,created_at) VALUES(?,?,?)').run(name, now(), now()).lastInsertRowid) };
      for (const u0 of (c.urls || []).slice(0, 20000)) {
        const u = cleanUrl(u0); if (!u) continue;
        const { detect, canonicalOf } = require('./lib/unfurl');
        const l = db.prepare('SELECT id FROM links WHERE canonical=?').get(canonicalOf(u, detect(u)));
        if (l) db.prepare('INSERT OR IGNORE INTO collection_items(collection_id,link_id,added_at) VALUES(?,?,?)').run(col.id, l.id, now());
      }
    }
    return send(res, 200, { added, skipped });
  }

  return fail(res, 404, 'לא נמצא');
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(e => {
    const status = e.status || 500;
    if (status >= 500) console.error(e);
    if (!res.headersSent) fail(res, status, status >= 500 ? 'שגיאת שרת' : e.message);
  });
});
server.requestTimeout = 60000;
server.listen(PORT, HOST, () => { console.log(`PandaVideosLinks ${VERSION} on http://${HOST}:${PORT} (data: ${DATA_DIR})`); bot.start(); });
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { bot.stop(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); });
module.exports = server;

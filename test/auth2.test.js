'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
let app, base, cookie = '';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pl2-'));
const b64u = b => Buffer.from(b).toString('base64url');

before(() => new Promise((resolve, reject) => {
  const port = 40000 + Math.floor(Math.random() * 20000);
  base = `http://127.0.0.1:${port}`;
  app = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(port), DATA_DIR: dataDir }, stdio: ['ignore', 'pipe', 'pipe'] });
  app.stdout.on('data', d => { if (String(d).includes('on http')) resolve(); });
  app.on('exit', c => reject(new Error('exit ' + c)));
}));
after(() => { app.kill(); fs.rmSync(dataDir, { recursive: true, force: true }); });

async function call(p, { method = 'GET', body, headers = {} } = {}) {
  const res = await fetch(base + p, { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  let data = null; try { data = await res.json(); } catch { /* */ }
  return { status: res.status, data };
}

// a fake platform authenticator (what Face ID does inside the phone)
const device = { keys: crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }), id: b64u(crypto.randomBytes(32)), counter: 0 };
function clientData(type, challenge, origin) { return b64u(JSON.stringify({ type, challenge, origin: origin || base, crossOrigin: false })); }
function authData(counter, flags = 0x05, rpId = '127.0.0.1') {
  const c = Buffer.alloc(4); c.writeUInt32BE(counter);
  return Buffer.concat([crypto.createHash('sha256').update(rpId).digest(), Buffer.from([flags]), c]);
}
function assertion(challenge, { counter, origin, flags } = {}) {
  const ad = authData(counter ?? ++device.counter, flags);
  const cd = clientData('webauthn.get', challenge, origin);
  const sig = crypto.sign('sha256', Buffer.concat([ad, crypto.createHash('sha256').update(Buffer.from(cd, 'base64url')).digest()]), { key: device.keys.privateKey, dsaEncoding: 'der' });
  return { id: device.id, clientDataJSON: cd, authenticatorData: b64u(ad), signature: b64u(sig) };
}

test('setup password; no quick-login methods yet', async () => {
  assert.equal((await call('/api/setup', { method: 'POST', body: { password: 'Main-Pass-123' } })).status, 200);
  const s = (await call('/api/state')).data;
  assert.equal(s.pattern, false); assert.equal(s.passkey, false);
  assert.equal((await call('/api/webauthn/login/options', { method: 'POST', body: {} })).status, 404);
});

test('register Face ID device (passkey)', async () => {
  const o = (await call('/api/webauthn/register/options', { method: 'POST', body: {} })).data;
  assert.equal(o.rp.id, '127.0.0.1'); assert.equal(o.authenticatorSelection.userVerification, 'required');
  const pub = device.keys.publicKey.export({ format: 'der', type: 'spki' });
  const r = await call('/api/webauthn/register', { method: 'POST', body: { id: device.id, clientDataJSON: clientData('webauthn.create', o.challenge), publicKey: b64u(pub), alg: -7, authenticatorData: b64u(authData(0)), name: 'iPhone' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await call('/api/webauthn/list')).data.passkeys[0].name, 'iPhone');
  assert.equal((await call('/api/state')).data.passkey, true);
});

test('Face ID login works; replay and tampering are refused', async () => {
  await call('/api/logout', { method: 'POST' }); cookie = '';
  let o = (await call('/api/webauthn/login/options', { method: 'POST', body: {} })).data;
  assert.equal(o.allowCredentials[0].id, device.id);
  const good = assertion(o.challenge);
  assert.equal((await call('/api/webauthn/login', { method: 'POST', body: good })).status, 200);
  assert.equal((await call('/api/links')).status, 200, 'logged in');
  await call('/api/logout', { method: 'POST' }); cookie = '';
  assert.equal((await call('/api/webauthn/login', { method: 'POST', body: good })).status, 401, 'replay refused');
  o = (await call('/api/webauthn/login/options', { method: 'POST', body: {} })).data;
  assert.equal((await call('/api/webauthn/login', { method: 'POST', body: assertion(o.challenge, { origin: 'https://evil.example' }) })).status, 401, 'wrong origin');
  o = (await call('/api/webauthn/login/options', { method: 'POST', body: {} })).data;
  assert.equal((await call('/api/webauthn/login', { method: 'POST', body: assertion(o.challenge, { flags: 0x01 }) })).status, 401, 'no biometric verification');
  o = (await call('/api/webauthn/login/options', { method: 'POST', body: {} })).data;
  const forged = assertion(o.challenge); forged.signature = b64u(crypto.randomBytes(70));
  assert.equal((await call('/api/webauthn/login', { method: 'POST', body: forged })).status, 401, 'bad signature');
  o = (await call('/api/webauthn/login/options', { method: 'POST', body: {} })).data;
  assert.equal((await call('/api/webauthn/login', { method: 'POST', body: assertion(o.challenge, { counter: 1 }) })).status, 401, 'counter went back');
});

test('pattern: set, log in, wrong pattern, too short, remove', async () => {
  assert.equal((await call('/api/login', { method: 'POST', body: { password: 'Main-Pass-123' } })).status, 200);
  assert.equal((await call('/api/pattern', { method: 'POST', body: { current: 'wrong', pattern: [0, 4, 8, 5] } })).status, 401);
  assert.equal((await call('/api/pattern', { method: 'POST', body: { current: 'Main-Pass-123', pattern: [0, 4, 8] } })).status, 400);
  assert.equal((await call('/api/pattern', { method: 'POST', body: { current: 'Main-Pass-123', pattern: [0, 4, 8, 5, 2] } })).status, 200);
  assert.equal((await call('/api/state')).data.pattern, true);
  await call('/api/logout', { method: 'POST' }); cookie = '';
  assert.equal((await call('/api/login', { method: 'POST', body: { pattern: [0, 4, 8, 5] } })).status, 401);
  assert.equal((await call('/api/login', { method: 'POST', body: { pattern: [0, 4, 8, 5, 2] } })).status, 200);
  assert.equal((await call('/api/pattern', { method: 'POST', body: { current: 'Main-Pass-123', pattern: null } })).status, 200);
  assert.equal((await call('/api/state')).data.pattern, false);
});

test('remove a Face ID device', async () => {
  assert.equal((await call(`/api/webauthn/${device.id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await call('/api/state')).data.passkey, false);
});

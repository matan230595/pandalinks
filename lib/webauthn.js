'use strict';
// Minimal WebAuthn (passkeys: Face ID / Touch ID / fingerprint / Windows Hello) — no dependencies.
// Registration uses the browser's getPublicKey() (SPKI) so no CBOR parsing is needed; attestation = "none".
const crypto = require('node:crypto');

const b64u = {
  enc: buf => Buffer.from(buf).toString('base64url'),
  dec: s => Buffer.from(String(s || ''), 'base64url'),
};

const challenges = new Map(); // challenge -> { kind, exp }
function newChallenge(kind) {
  const c = b64u.enc(crypto.randomBytes(32));
  challenges.set(c, { kind, exp: Date.now() + 5 * 60000 });
  for (const [k, v] of challenges) if (v.exp < Date.now()) challenges.delete(k);
  return c;
}
function takeChallenge(c, kind) {
  const v = challenges.get(c);
  challenges.delete(c); // single use
  return !!v && v.kind === kind && v.exp > Date.now();
}

function checkClientData(clientDataJSON, { type, origin, kind }) {
  let cd;
  try { cd = JSON.parse(b64u.dec(clientDataJSON).toString('utf8')); } catch { throw new Error('clientData לא תקין'); }
  if (cd.type !== type) throw new Error('סוג בקשה שגוי');
  if (cd.origin !== origin) throw new Error('מקור שגוי');
  if (!takeChallenge(cd.challenge, kind)) throw new Error('האתגר פג תוקף — נסה שוב');
  return cd;
}

function parseAuthData(buf, rpId) {
  if (buf.length < 37) throw new Error('authenticatorData קצר מדי');
  const rpIdHash = buf.subarray(0, 32);
  if (!rpIdHash.equals(crypto.createHash('sha256').update(rpId).digest())) throw new Error('rpId שגוי');
  const flags = buf[32];
  return { up: !!(flags & 0x01), uv: !!(flags & 0x04), signCount: buf.readUInt32BE(33) };
}

function verifyRegistration(body, { origin, rpId }) {
  checkClientData(body.clientDataJSON, { type: 'webauthn.create', origin, kind: 'reg' });
  const spki = b64u.dec(body.publicKey);
  const alg = Number(body.alg);
  if (![-7, -257].includes(alg)) throw new Error('אלגוריתם לא נתמך');
  crypto.createPublicKey({ key: spki, format: 'der', type: 'spki' }); // throws if malformed
  if (body.authenticatorData) {
    const ad = parseAuthData(b64u.dec(body.authenticatorData), rpId);
    if (!ad.up) throw new Error('לא אומתה נוכחות משתמש');
  }
  if (!body.id || b64u.dec(body.id).length < 8) throw new Error('מזהה מפתח לא תקין');
  return { id: b64u.enc(b64u.dec(body.id)), publicKey: b64u.enc(spki), alg };
}

function verifyAssertion(body, stored, { origin, rpId }) {
  checkClientData(body.clientDataJSON, { type: 'webauthn.get', origin, kind: 'auth' });
  const authData = b64u.dec(body.authenticatorData);
  const ad = parseAuthData(authData, rpId);
  if (!ad.up || !ad.uv) throw new Error('נדרש אימות ביומטרי');
  const signed = Buffer.concat([authData, crypto.createHash('sha256').update(b64u.dec(body.clientDataJSON)).digest()]);
  const key = crypto.createPublicKey({ key: b64u.dec(stored.public_key), format: 'der', type: 'spki' });
  const sig = b64u.dec(body.signature);
  const ok = stored.alg === -257
    ? crypto.verify('sha256', signed, { key, padding: crypto.constants.RSA_PKCS1_PADDING }, sig)
    : crypto.verify('sha256', signed, { key, dsaEncoding: 'der' }, sig);
  if (!ok) throw new Error('חתימה לא תקינה');
  if (ad.signCount !== 0 && stored.sign_count !== 0 && ad.signCount <= stored.sign_count) throw new Error('מונה חתימות חשוד — המפתח אולי שוכפל');
  return { signCount: ad.signCount };
}

module.exports = { b64u, newChallenge, verifyRegistration, verifyAssertion, parseAuthData };

'use strict';
const crypto = require('node:crypto');
const P = { N: 16384, r: 8, p: 1 };
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${crypto.scryptSync(String(pw), salt, 64, P).toString('hex')}`;
}
function checkPassword(pw, stored) {
  if (!stored || typeof pw !== 'string') return false;
  const [, salt, hash] = stored.split('$');
  if (!salt || !hash) return false;
  const h = crypto.scryptSync(pw, Buffer.from(salt, 'hex'), 64, P);
  return crypto.timingSafeEqual(h, Buffer.from(hash, 'hex'));
}
module.exports = { hashPassword, checkPassword };

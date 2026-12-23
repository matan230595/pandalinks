'use strict';
// Usage: echo -n 'NEW_PASSWORD' | DATA_DIR=/opt/pandalinks/data node set-password.js
//        DATA_DIR=... node set-password.js --status   -> prints "set" or "unset"
process.removeAllListeners('warning');
const path = require('node:path');
const { open } = require('./lib/db');
const { hashPassword } = require('./lib/auth');
const db = open(process.env.DATA_DIR || path.join(__dirname, 'data'));
if (process.argv.includes('--status')) {
  const v = db.prepare("SELECT value FROM settings WHERE key='password_hash'").get();
  console.log(v ? 'set' : 'unset'); process.exit(0);
}
let input = '';
process.stdin.on('data', d => { input += d; });
process.stdin.on('end', () => {
  const pw = input.replace(/\r?\n$/, '');
  if (pw.length < 8) { console.error('Password must be at least 8 characters'); process.exit(2); }
  db.prepare("INSERT INTO settings(key,value) VALUES('password_hash',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(hashPassword(pw));
  db.prepare('DELETE FROM sessions').run();
  console.log('password updated');
});

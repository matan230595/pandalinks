'use strict';
// Diagnostics: node diag.js <url>  -> shows what the server gets from each source
process.removeAllListeners('warning');
const { unfurl, cleanUrl, detect, X_SOURCES, IG_SOURCES } = require('./lib/unfurl');
const { safeFetch } = require('./lib/safefetch');
(async () => {
  const raw = process.argv.slice(2).join(' ');
  if (!raw) { console.log('usage: node diag.js <url>'); process.exit(1); }
  const u = cleanUrl(raw);
  if (!u) { console.log('not a valid link'); process.exit(1); }
  const d = detect(u);
  console.log('link    :', u.toString());
  console.log('detected:', JSON.stringify(d));
  if (d.source === 'x') {
    for (const [name, fn] of Object.entries(X_SOURCES)) {
      const t = Date.now();
      try {
        const x = await fn(d.id, d.user);
        console.log(`  [OK]   ${name.padEnd(11)} ${Date.now() - t}ms  text:${x.text ? 'yes' : 'no'}  thumb:${x.thumbnail ? 'yes' : 'no'}  video-file:${x.mp4 ? 'yes' : 'no'}`);
      } catch (e) { console.log(`  [FAIL] ${name.padEnd(11)} ${Date.now() - t}ms  ${e.code || ''} ${e.message}`); }
    }
  }
  if (d.source === 'instagram') {
    const path = d.kind === 'p' ? 'p' : 'reel';
    for (const [name, fn] of Object.entries(IG_SOURCES)) {
      const t = Date.now();
      try {
        const x = await fn(path, d.id);
        console.log(`  [OK]   ${name.padEnd(11)} ${Date.now() - t}ms  caption:${x.caption ? 'yes' : 'no'}  author:${x.handle || x.name || 'no'}  thumb:${x.thumbnail ? 'yes' : 'no'}  video-file:${x.mp4 ? 'yes' : 'no'}`);
      } catch (e) { console.log(`  [FAIL] ${name.padEnd(11)} ${Date.now() - t}ms  ${e.code || ''} ${e.message}`); }
    }
  }
  try { const { findBinary } = require('./lib/ytdlp'); const b = findBinary();
    console.log('  yt-dlp  :', b ? require('node:child_process').execFileSync(b, ['--version']).toString().trim() + '  (' + b + ')' : 'not installed');
  } catch (e) { console.log('  yt-dlp  : error ' + e.message); }
  for (const h of ['https://www.google.com']) {
    try { const r = await safeFetch(h, { maxBytes: 2000 }); console.log(`  net ${h} -> HTTP ${r.status}`); }
    catch (e) { console.log(`  net ${h} -> ${e.code || ''} ${e.message}`); }
  }
  const t = Date.now();
  const m = await unfurl(raw).catch(e => ({ error: e.message }));
  console.log(`\nresult (${Date.now() - t}ms):`);
  console.log(JSON.stringify({ title: m.title, author: m.author, thumbnail: !!m.thumbnail, embed: m.embed?.type, status: m.status, warning: m.warning, error: m.error }, null, 2));
})();

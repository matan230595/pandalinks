'use strict';
// Optional engine: yt-dlp (https://github.com/yt-dlp/yt-dlp) reads metadata + direct video file for 1500+ sites.
// Used only as a fallback when the built-in extractors found no playable video file.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

function findBinary() {
  const cands = [process.env.YTDLP_BIN, process.env.DATA_DIR && path.join(path.dirname(process.env.DATA_DIR), 'bin', 'yt-dlp'), '/opt/pandalinks/bin/yt-dlp'].filter(Boolean);
  for (const c of cands) { try { fs.accessSync(c, fs.constants.X_OK); return c; } catch { /* next */ } }
  return null;
}

function pickMp4(info) {
  const ok = f => f && f.url && /^https:\/\//.test(f.url) && /^https?$/.test(f.protocol || 'https') &&
    (f.ext === 'mp4' || /mp4/.test(f.video_ext || '')) && f.vcodec !== 'none' && f.acodec !== 'none';
  if (ok(info)) return info;
  const fm = (info.formats || []).filter(ok).sort((a, b) => (b.height || 0) - (a.height || 0) || (b.tbr || 0) - (a.tbr || 0));
  return fm.find(f => (f.height || 0) <= 1080) || fm[0] || null;
}

function ytdlpInfo(url, { timeout = 25000 } = {}) {
  const bin = findBinary();
  if (!bin) return Promise.reject(Object.assign(new Error('yt-dlp not installed'), { code: 'ENOYTDLP' }));
  return new Promise((resolve, reject) => {
    execFile(bin, ['-J', '--no-warnings', '--no-playlist', '--skip-download', '--no-cache-dir', '--socket-timeout', '10', '--', url],
      { timeout, maxBuffer: 30 * 1024 * 1024, env: { ...process.env, HOME: process.env.HOME || '/tmp' } }, (err, stdout, stderr) => {
        if (err) return reject(new Error((String(stderr || err.message).split('\n').find(l => /ERROR/.test(l)) || err.message).slice(0, 200)));
        let info; try { info = JSON.parse(stdout); } catch { return reject(new Error('bad yt-dlp output')); }
        if (info._type === 'playlist' && info.entries?.length) info = info.entries[0];
        const f = pickMp4(info);
        resolve({
          title: info.title || null, description: info.description || null,
          author: info.uploader && info.uploader_id && info.uploader !== info.uploader_id ? `${info.uploader} (@${info.uploader_id})` : info.uploader || info.channel || null,
          thumbnail: info.thumbnail || (info.thumbnails || []).slice(-1)[0]?.url || null,
          duration: info.duration || null,
          mp4: f?.url || null, ratio: f?.width && f?.height ? `${f.width}/${f.height}` : null,
          extractor: info.extractor_key || info.extractor || null,
        });
      });
  });
}

module.exports = { ytdlpInfo, findBinary, pickMp4 };

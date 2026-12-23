'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
// replace network layer with canned responses shaped like the real APIs
const responses = {};
const sfPath = path.join(__dirname, '..', 'lib', 'safefetch.js');
require.cache[sfPath] = { id: sfPath, filename: sfPath, loaded: true, exports: {
  fetchJson: async url => { for (const [k, v] of Object.entries(responses)) if (url.includes(k)) { if (v instanceof Error) throw v; return v; } throw new Error('HTTP 404'); },
  safeFetch: async () => { throw new Error('offline'); }, isBlockedIp: () => false, BROWSER_UA: 'x',
} };
const { unfurl } = require('../lib/unfurl');
const URL_ = 'https://x.com/M3NRUS/status/2135465312338493769?a=90YybG0E3uTt3Y6gj9Q&s=20';
const reset = () => { for (const k of Object.keys(responses)) delete responses[k]; };

test('syndication answer gives text, thumbnail and a playable mp4 (best bitrate)', async () => {
  reset();
  responses['cdn.syndication.twimg.com'] = {
    text: 'סרטון מטורף מהשטח', user: { name: 'M3N', screen_name: 'M3NRUS' },
    mediaDetails: [{ type: 'video', media_url_https: 'https://pbs.twimg.com/thumb.jpg', original_info: { width: 720, height: 1280 },
      video_info: { duration_millis: 31000, variants: [
        { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/a.m3u8' },
        { content_type: 'video/mp4', bitrate: 632000, url: 'https://video.twimg.com/low.mp4' },
        { content_type: 'video/mp4', bitrate: 2176000, url: 'https://video.twimg.com/high.mp4' }] } }],
  };
  const m = await unfurl(URL_);
  assert.equal(m.source, 'x'); assert.equal(m.status, 'ok');
  assert.equal(m.title, 'סרטון מטורף מהשטח');
  assert.equal(m.author, 'M3N (@M3NRUS)');
  assert.equal(m.thumbnail, 'https://pbs.twimg.com/thumb.jpg');
  assert.equal(m.embed.type, 'video'); assert.equal(m.embed.src, 'https://video.twimg.com/high.mp4');
  assert.equal(m.embed.ratio, '720/1280'); assert.equal(m.duration, 31);
  assert.equal(m.canonical, 'x:2135465312338493769');
});

test('fxtwitter answer (first source) is used; path includes the username', async () => {
  reset();
  responses['cdn.syndication.twimg.com'] = new Error('HTTP 404');
  responses['api.fxtwitter.com/M3NRUS/status/'] = { tweet: { text: 'from fx', author: { name: 'A', screen_name: 'a' },
    media: { videos: [{ url: 'https://video.twimg.com/fx.mp4', thumbnail_url: 'https://pbs.twimg.com/fx.jpg', width: 1280, height: 720, duration: 12 }] } } };
  const m = await unfurl(URL_);
  assert.equal(m.title, 'from fx'); assert.equal(m.embed.src, 'https://video.twimg.com/fx.mp4'); assert.equal(m.status, 'ok');
});

test('falls back to vxtwitter, then oembed', async () => {
  reset();
  responses['api.vxtwitter.com'] = { text: 'from vx', user_name: 'B', user_screen_name: 'b',
    media_extended: [{ type: 'video', url: 'https://video.twimg.com/vx.mp4', thumbnail_url: 'https://pbs.twimg.com/vx.jpg', duration_millis: 5000 }] };
  let m = await unfurl(URL_);
  assert.equal(m.title, 'from vx'); assert.equal(m.embed.src, 'https://video.twimg.com/vx.mp4');
  reset();
  responses['publish.twitter.com'] = { author_name: 'C', html: '<blockquote><p>from oembed <a href="x">pic.twitter.com/abc</a></p>&mdash; C (@c)</blockquote>' };
  m = await unfurl(URL_);
  assert.match(m.title, /from oembed/); assert.equal(m.embed.type, 'iframe'); assert.equal(m.status, 'ok');
});

test('sensitive post: empty text uses raw_text without trailing t.co link', async () => {
  reset();
  responses['api.fxtwitter.com/M3NRUS/status/'] = { tweet: { text: '', raw_text: { text: 'שם הסרטון https://t.co/AbC123' }, author: { name: 'M', screen_name: 'M3NRUS' },
    media: { videos: [{ url: 'https://video.twimg.com/s.mp4', thumbnail_url: 'https://pbs.twimg.com/s.jpg', width: 720, height: 1280, duration: 40 }] } } };
  const m = await unfurl(URL_);
  assert.equal(m.title, 'שם הסרטון'); assert.equal(m.embed.type, 'video'); assert.equal(m.thumbnail, 'https://pbs.twimg.com/s.jpg');
});

test('post with only a t.co link gets a clean title, not the link', async () => {
  reset();
  responses['api.fxtwitter.com/M3NRUS/status/'] = { tweet: { text: '', raw_text: { text: 'https://t.co/meGR82Whk6' }, author: { name: '♱', screen_name: 'M3NRUS' },
    media: { videos: [{ url: 'https://video.twimg.com/v.mp4', thumbnail_url: 'https://pbs.twimg.com/v.jpg', width: 720, height: 1280 }] } } };
  responses['api.vxtwitter.com'] = { text: 'https://t.co/meGR82Whk6', user_name: '♱', user_screen_name: 'M3NRUS', media_extended: [{ type: 'video', url: 'https://video.twimg.com/v.mp4' }] };
  const m = await unfurl(URL_);
  assert.equal(m.title, 'סרטון של @M3NRUS'); assert.equal(m.description, null); assert.equal(m.embed.type, 'video');
});

test('all sources down: still saves with X player and a clear warning', async () => {
  reset();
  const m = await unfurl(URL_);
  assert.equal(m.status, 'partial'); assert.equal(m.title, 'פוסט של @M3NRUS');
  assert.match(m.embed.src, /Tweet\.html\?id=2135465312338493769/);
  assert.match(m.warning, /fxtwitter.*syndication.*vxtwitter.*oembed/);
});

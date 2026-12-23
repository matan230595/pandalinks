'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const pages = {};
const sfPath = path.join(__dirname, '..', 'lib', 'safefetch.js');
require.cache[sfPath] = { id: sfPath, filename: sfPath, loaded: true, exports: {
  safeFetch: async url => {
    for (const [k, v] of Object.entries(pages)) if (url.includes(k)) {
      if (v instanceof Error) throw v;
      return { status: v.status || 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: Buffer.from(v.html), finalUrl: url };
    }
    return { status: 404, headers: { 'content-type': 'text/html' }, body: Buffer.from(''), finalUrl: url };
  },
  fetchJson: async () => { throw new Error('offline'); }, isBlockedIp: () => false, BROWSER_UA: 'x',
} };
const { unfurl } = require('../lib/unfurl');
const URL_ = 'https://www.instagram.com/reel/DSabc123XYZ/?igsh=abc';
const reset = () => { for (const k of Object.keys(pages)) delete pages[k]; };
const ogPage = `<html><head>
<meta property="og:title" content="canwe.ai | AI &amp; Tech Explained on Instagram: &quot;Your AI agent keeps getting blocked by websites? The problem is Chrome. 🤖&#10;&#10;Chrome was made for people.&quot;">
<meta property="og:description" content="1,234 likes, 56 comments - canwe.ai on December 22, 2026: &quot;Your AI agent keeps getting blocked by websites?&quot;.">
<meta property="og:image" content="https://scontent.cdninstagram.com/thumb.jpg">
<meta property="og:video" content="https://scontent.cdninstagram.com/v/reel.mp4?oh=abc&amp;oe=123">
<meta property="og:video:type" content="video/mp4"></head></html>`;

test('reel: crawler page gives clean title, author and a native video player', async () => {
  reset(); pages['/reel/DSabc123XYZ/'] = { html: ogPage };
  const m = await unfurl(URL_);
  assert.equal(m.source, 'instagram'); assert.equal(m.status, 'ok');
  assert.equal(m.title, 'Your AI agent keeps getting blocked by websites? The problem is Chrome. 🤖');
  assert.equal(m.author, 'canwe.ai | AI & Tech Explained (@canwe.ai)');
  assert.equal(m.thumbnail, 'https://scontent.cdninstagram.com/thumb.jpg');
  assert.equal(m.embed.type, 'video');
  assert.equal(m.embed.src, 'https://scontent.cdninstagram.com/v/reel.mp4?oh=abc&oe=123');
  assert.equal(m.embed.ratio, '9/16');
  assert.match(m.embed.fallback, /instagram\.com\/reel\/DSabc123XYZ\/embed\//);
  assert.equal(m.canonical, 'instagram:DSabc123XYZ');
});

test('Hebrew-localized title is parsed too', async () => {
  reset(); pages['/reel/DSabc123XYZ/'] = { html: ogPage.replace(' on Instagram:', ' באינסטגרם :') };
  const m = await unfurl(URL_);
  assert.equal(m.author, 'canwe.ai | AI & Tech Explained (@canwe.ai)');
  assert.match(m.title, /^Your AI agent/);
});

test('falls back to embed page inline data for the video file', async () => {
  reset();
  pages['/reel/DSabc123XYZ/embed/captioned/'] = { html: `<div class="UsernameText">canwe.ai</div><script>{"display_url":"https:\\/\\/scontent.cdninstagram.com\\/e.jpg","video_url":"https:\\/\\/scontent.cdninstagram.com\\/e.mp4?a=1\\u0026b=2","owner":{"username":"canwe.ai"}}</script><div class="Caption"><a class="CaptionUsername" href="#">canwe.ai</a><br>First line<br>second</div><div class="CaptionComments"></div>` };
  pages['/reel/DSabc123XYZ/'] = { status: 429, html: '' };
  const m = await unfurl(URL_);
  assert.equal(m.embed.type, 'video'); assert.equal(m.embed.src, 'https://scontent.cdninstagram.com/e.mp4?a=1&b=2');
  assert.equal(m.thumbnail, 'https://scontent.cdninstagram.com/e.jpg');
  assert.equal(m.title, 'First line'); assert.equal(m.author, '@canwe.ai');
});

test('everything blocked: Instagram player + clear warning', async () => {
  reset();
  const m = await unfurl(URL_);
  assert.equal(m.status, 'partial'); assert.equal(m.embed.type, 'iframe'); assert.equal(m.title, 'ריל באינסטגרם');
  assert.match(m.warning, /page.*embed/);
});

test('GraphQL answer gives the real video file', async () => {
  reset();
  pages['/reel/DSabc123XYZ/'] = { html: ogPage.replace(/<meta property="og:video[^>]*>/g, '') }; // crawler page: no video
  pages['/graphql/query'] = { html: JSON.stringify({ data: { xdt_shortcode_media: {
    video_url: 'https://scontent.cdninstagram.com/gql.mp4', display_url: 'https://scontent.cdninstagram.com/gql.jpg',
    owner: { username: 'canwe.ai', full_name: 'canwe.ai | AI & Tech Explained' }, dimensions: { width: 720, height: 1280 }, video_duration: 42.5,
    edge_media_to_caption: { edges: [{ node: { text: 'caption from gql' } }] } } } }) };
  const m = await unfurl(URL_);
  assert.equal(m.embed.type, 'video'); assert.equal(m.embed.src, 'https://scontent.cdninstagram.com/gql.mp4');
  assert.equal(m.embed.ratio, '720/1280'); assert.equal(m.duration, 42.5);
  assert.match(m.title, /^Your AI agent/); // crawler caption kept (first source wins for text)
});

test('yt-dlp engine is used last when nothing else had the file', async () => {
  reset();
  pages['/reel/DSabc123XYZ/'] = { html: ogPage.replace(/<meta property="og:video[^>]*>/g, '') };
  const yPath = require('node:path').join(__dirname, '..', 'lib', 'ytdlp.js');
  const real = require.cache[yPath];
  require.cache[yPath] = { id: yPath, filename: yPath, loaded: true, exports: { ytdlpInfo: async () => ({ mp4: 'https://scontent.cdninstagram.com/y.mp4', thumbnail: null, description: 'd', author: 'A', ratio: '1080/1920', duration: 9 }) } };
  try {
    const m = await unfurl(URL_);
    assert.equal(m.embed.type, 'video'); assert.equal(m.embed.src, 'https://scontent.cdninstagram.com/y.mp4');
  } finally { if (real) require.cache[yPath] = real; else delete require.cache[yPath]; }
});

'use strict';
// Turns a pasted link into metadata + an embeddable player when the source allows it.
const { safeFetch, fetchJson, assertPublicHost } = require('./safefetch');
const ytdlp = (...a) => require('./ytdlp').ytdlpInfo(...a); // lazy: optional engine

const TRACKING = /^(utm_\w+|fbclid|gclid|igsh|igshid|mibextid|si|feature|ref|ref_src|ref_url|_r|share_id|is_from_webapp|sender_device|web_id)$/i;
const SHORTENERS = new Set(['vm.tiktok.com', 'vt.tiktok.com', 't.co', 'instagr.am', 'fb.watch', 'bit.ly', 'tinyurl.com']);

function cleanUrl(raw) {
  let s = String(raw || '').trim();
  const m = s.match(/https?:\/\/[^\s<>"']+/i); // shared text often wraps the link
  if (m) s = m[0];
  else if (/^[\w-]+(\.[\w-]+)+(\/|$)/.test(s)) s = 'https://' + s;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  u.hash = '';
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
  u.hostname = u.hostname.toLowerCase();
  return u;
}

function host(u) { return u.hostname.replace(/^(www|m|mobile)\./, ''); }

function detect(u) {
  const h = host(u); const p = u.pathname;
  let m;
  if (h === 'youtu.be') return { source: 'youtube', id: p.slice(1).split('/')[0] };
  if (/(^|\.)youtube(-nocookie)?\.com$/.test(h)) {
    if (u.searchParams.get('v')) return { source: 'youtube', id: u.searchParams.get('v') };
    if ((m = p.match(/^\/(shorts|embed|live|v)\/([\w-]{6,})/))) return { source: 'youtube', id: m[2], short: m[1] === 'shorts' };
  }
  if (h === 'vimeo.com' && (m = p.match(/^\/(\d+)/))) return { source: 'vimeo', id: m[1] };
  if (h === 'player.vimeo.com' && (m = p.match(/^\/video\/(\d+)/))) return { source: 'vimeo', id: m[1] };
  if (h.endsWith('tiktok.com') && (m = p.match(/\/video\/(\d+)/))) return { source: 'tiktok', id: m[1] };
  if (/^(x|twitter|fxtwitter|vxtwitter|fixupx|fixvx)\.com$/.test(h) && (m = p.match(/\/status(?:es)?\/(\d+)/))) {
    return { source: 'x', id: m[1], user: p.split('/')[1] };
  }
  if (h === 'instagram.com' && (m = p.match(/^\/(?:[\w.]+\/)?(p|reel|reels|tv)\/([\w-]+)/))) {
    return { source: 'instagram', id: m[2], kind: m[1] === 'p' ? 'p' : 'reel' };
  }
  if (/(^|\.)facebook\.com$/.test(h)) return { source: 'facebook' };
  if (/\.(mp4|webm|mov|m4v|ogv)$/i.test(p)) return { source: 'file' };
  return { source: 'web' };
}

function canonicalOf(u, d) {
  if (d.id && d.source !== 'facebook') return `${d.source}:${d.id}`;
  const c = new URL(u.toString());
  c.hostname = host(c);
  c.protocol = 'https:';
  let s = c.toString();
  if (s.endsWith('/')) s = s.slice(0, -1);
  return s;
}

// ---------- HTML meta parsing ----------
function decodeEntities(s) {
  return String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeChar(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeChar(parseInt(d, 10)))
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}
function safeChar(n) { try { return String.fromCodePoint(n); } catch { return ''; } }

function attrs(tag) {
  const out = {};
  const re = /([\w:-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/g;
  let m;
  while ((m = re.exec(tag))) out[m[1].toLowerCase()] = decodeEntities(m[3] ?? m[4] ?? m[5] ?? '');
  return out;
}

function decodeBody(buf, contentType) {
  let cs = (String(contentType || '').match(/charset=([\w-]+)/i) || [])[1];
  if (!cs) {
    const head = buf.subarray(0, 4096).toString('latin1');
    cs = (head.match(/<meta[^>]+charset=["']?([\w-]+)/i) || [])[1];
  }
  try { return new TextDecoder(cs || 'utf-8').decode(buf); } catch { return buf.toString('utf8'); }
}

function parseHtml(html, baseUrl) {
  const meta = {}; const kw = [];
  const head = html.slice(0, 600_000);
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    const key = (a.property || a.name || a.itemprop || '').toLowerCase();
    if (!key || a.content == null) continue;
    if (/^(keywords|news_keywords|og:video:tag|article:tag|video:tag)$/.test(key)) kw.push(...a.content.split(/[,،]/));
    if (!(key in meta)) meta[key] = a.content.trim();
  }
  // JSON-LD often carries upload date and keywords for videos
  for (const m of head.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const j = JSON.parse(m[1]); const items = Array.isArray(j) ? j : j['@graph'] || [j];
      for (const it of items) {
        if (it.uploadDate && !meta._date) meta._date = it.uploadDate;
        if (it.datePublished && !meta._date) meta._date = it.datePublished;
        if (it.keywords) kw.push(...(Array.isArray(it.keywords) ? it.keywords : String(it.keywords).split(',')));
      }
    } catch { /* ignore bad JSON-LD */ }
  }
  let favicon = null;
  for (const m of head.matchAll(/<link\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    if (/\bicon\b/i.test(a.rel || '') && a.href) { favicon = a.href; if (/apple-touch/i.test(a.rel)) break; }
  }
  const titleTag = (head.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1];
  const abs = v => { if (!v) return null; try { return new URL(v, baseUrl).toString(); } catch { return null; } };
  return {
    title: meta['og:title'] || meta['twitter:title'] || (titleTag ? decodeEntities(titleTag).trim() : null),
    description: meta['og:description'] || meta['twitter:description'] || meta['description'] || null,
    image: abs(meta['og:image:secure_url'] || meta['og:image'] || meta['og:image:url'] || meta['twitter:image'] || meta['twitter:image:src']),
    siteName: meta['og:site_name'] || null,
    author: meta['author'] || meta['article:author'] || meta['twitter:creator'] || null,
    video: abs(meta['og:video:secure_url'] || meta['og:video:url'] || meta['og:video']),
    videoType: meta['og:video:type'] || null,
    player: abs(meta['twitter:player']),
    keywords: [...new Set(kw.map(k => decodeEntities(k).trim()).filter(k => k && k.length <= 40))].slice(0, 20),
    publishedAt: meta._date || meta['article:published_time'] || meta['og:video:release_date'] || meta['uploaddate'] || meta['datepublished'] || null,
    favicon: abs(favicon || '/favicon.ico'),
  };
}

async function fetchPage(url, ua, extra = {}) {
  const r = await safeFetch(url, { headers: { ...(ua ? { 'user-agent': ua, accept: 'text/html,*/*' } : { accept: 'text/html,application/xhtml+xml,*/*' }), ...extra }, maxBytes: 1_500_000 });
  const ct = String(r.headers['content-type'] || '');
  return { ...r, ct, html: /html|xml/i.test(ct) ? decodeBody(r.body, ct) : '' };
}

function clip(s, n) { s = (s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s || null; }

// ---------- providers ----------
async function youtube(d, u) {
  const r = { embed: { type: 'iframe', src: `https://www.youtube-nocookie.com/embed/${encodeURIComponent(d.id)}?autoplay=1&rel=0`, ratio: d.short ? '9/16' : '16/9' },
    thumbnail: `https://i.ytimg.com/vi/${encodeURIComponent(d.id)}/hqdefault.jpg`, siteName: 'YouTube' };
  try {
    const o = await fetchJson(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent('https://www.youtube.com/watch?v=' + d.id)}`);
    r.title = o.title; r.author = o.author_name;
  } catch (e) { r.warning = 'oembed: ' + e.message; }
  return r;
}

async function vimeo(d) {
  const r = { embed: { type: 'iframe', src: `https://player.vimeo.com/video/${d.id}?autoplay=1`, ratio: '16/9' }, siteName: 'Vimeo' };
  try {
    const o = await fetchJson(`https://vimeo.com/api/oembed.json?url=${encodeURIComponent('https://vimeo.com/' + d.id)}`);
    Object.assign(r, { title: o.title, author: o.author_name, thumbnail: o.thumbnail_url, description: o.description, duration: o.duration });
    if (o.width && o.height) r.embed.ratio = `${o.width}/${o.height}`;
  } catch (e) { r.warning = 'oembed: ' + e.message; }
  return r;
}

async function tiktok(d, u) {
  const r = { embed: { type: 'iframe', src: `https://www.tiktok.com/embed/v2/${d.id}`, ratio: 'tall' }, siteName: 'TikTok' };
  try {
    const o = await fetchJson(`https://www.tiktok.com/oembed?url=${encodeURIComponent(u.toString())}`);
    Object.assign(r, { title: o.title, author: o.author_name, thumbnail: o.thumbnail_url });
  } catch (e) { r.warning = 'oembed: ' + e.message; }
  return r;
}

// ---------- X / Twitter: several public sources, first useful answer wins ----------
const BOT = { headers: { 'user-agent': 'TelegramBot (like TwitterBot)' } };
function syndicationToken(id) { return ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, ''); }
function bestMp4(variants) {
  const mp4 = (variants || []).map(v => ({ url: v.url || v.src, type: v.content_type || v.type || '', br: v.bitrate || 0 }))
    .filter(v => v.url && /mp4/i.test(v.type || v.url)).sort((a, b) => b.br - a.br);
  return mp4[0]?.url || null;
}
const X_SOURCES = {
  async fxtwitter(id, user) {
    const t = (await fetchJson(`https://api.fxtwitter.com/${user || 'i'}/status/${id}`, BOT)).tweet;
    if (!t) throw new Error('no tweet data');
    const vid = (t.media?.videos || [])[0];
    const text = t.text || t.raw_text?.text?.replace(/https:\/\/t\.co\/\w+\s*$/, '').trim() || '';
    return {
      text, author: t.author ? `${t.author.name} (@${t.author.screen_name})` : null,
      thumbnail: vid?.thumbnail_url || (t.media?.photos || [])[0]?.url || t.media?.mosaic?.formats?.jpeg || null,
      mp4: vid?.url || null, ratio: vid?.width ? `${vid.width}/${vid.height}` : null, duration: vid?.duration || null, hasVideo: !!vid,
      date: t.created_timestamp ? new Date(t.created_timestamp * 1000).toISOString() : null,
    };
  },
  async syndication(id) {
    const j = await fetchJson(`https://cdn.syndication.twimg.com/tweet-result?id=${id}&lang=he&token=${syndicationToken(id)}`, BOT);
    if (!j || j.__typename === 'TweetTombstone' || (!j.text && !j.mediaDetails)) throw new Error('no tweet data');
    const media = j.mediaDetails || [];
    const vid = media.find(m => m.type === 'video' || m.type === 'animated_gif');
    const ar = vid?.original_info ? `${vid.original_info.width}/${vid.original_info.height}` : null;
    return {
      text: j.text, author: j.user ? `${j.user.name} (@${j.user.screen_name})` : null,
      thumbnail: vid?.media_url_https || media[0]?.media_url_https || j.video?.poster || j.photos?.[0]?.url || null,
      mp4: bestMp4(vid?.video_info?.variants || j.video?.variants), ratio: ar,
      duration: vid?.video_info?.duration_millis ? vid.video_info.duration_millis / 1000 : null, hasVideo: !!vid,
    };
  },
  async vxtwitter(id, user) {
    const j = await fetchJson(`https://api.vxtwitter.com/${user || 'Twitter'}/status/${id}`, BOT);
    if (!j || (!j.text && !j.media_extended)) throw new Error('no tweet data');
    const vid = (j.media_extended || []).find(m => m.type === 'video' || m.type === 'gif');
    return {
      text: j.text, author: j.user_name ? `${j.user_name} (@${j.user_screen_name})` : null,
      thumbnail: vid?.thumbnail_url || (j.media_extended || [])[0]?.thumbnail_url || null,
      mp4: vid?.url || null, ratio: vid?.size?.width ? `${vid.size.width}/${vid.size.height}` : null,
      duration: vid?.duration_millis ? vid.duration_millis / 1000 : null, hasVideo: !!vid,
    };
  },
  async oembed(id, user) {
    const o = await fetchJson(`https://publish.twitter.com/oembed?omit_script=1&dnt=true&url=${encodeURIComponent(`https://twitter.com/${user || 'i'}/status/${id}`)}`, BOT);
    const text = decodeEntities(String(o.html || '').replace(/<a[^>]*>pic\.twitter[^<]*<\/a>/gi, '').replace(/<[^>]+>/g, ' ').replace(/— .*$/, ''));
    return { text, author: o.author_name, thumbnail: null, mp4: null };
  },
};

async function xpost(d) {
  const r = { embed: { type: 'iframe', src: `https://platform.twitter.com/embed/Tweet.html?id=${d.id}&theme=dark&dnt=true&lang=he`, ratio: 'tall' }, siteName: 'X' };
  const errors = []; let got = null;
  for (const [name, fn] of Object.entries(X_SOURCES)) {
    try {
      const x = await fn(d.id, d.user);
      if (!got) got = x;
      else for (const k of ['text', 'author', 'thumbnail', 'mp4', 'ratio', 'duration', 'hasVideo', 'date']) if (!got[k] && x[k] && !(k === 'text' && /^\s*(https?:\/\/t\.co\/\w+\s*)*$/.test(x[k]))) got[k] = x[k];
      if (got.text && got.thumbnail && (got.mp4 || got.hasVideo === false)) break;
    } catch (e) { errors.push(`${name}: ${e.message}`); }
  }
  if (got) {
    got.text = String(got.text || '').replace(/https?:\/\/t\.co\/\w+/g, '').replace(/\s+/g, ' ').trim();
    const handle = (got.author || '').match(/@([\w]+)\)/)?.[1] || d.user;
    r.title = clip(got.text, 140) || (got.hasVideo || got.mp4 ? `סרטון של @${handle}` : `פוסט של @${handle}`);
    r.description = got.text || null; r.author = got.author; r.thumbnail = got.thumbnail; r.duration = got.duration; r.publishedAt = got.date || null;
    r.keywords = [...new Set((got.text || '').match(/#[\p{L}\p{N}_]+/gu) || [])].map(t => t.slice(1)).slice(0, 15);
    if (got.mp4 && /^https:\/\//.test(got.mp4)) {
      let ratio = got.ratio && /^\d+\/\d+$/.test(got.ratio) ? got.ratio : '16/9';
      r.embed = { type: 'video', src: got.mp4, ratio, poster: got.thumbnail || null, fallback: r.embed.src };
    }
  } else r.warning = 'x: ' + errors.join(' | ');
  if (!r.title) r.title = d.user ? `פוסט של @${d.user}` : 'פוסט ב-X';
  return r;
}

// ---------- Instagram: real video file when available, clean caption/author ----------
function unescapeJson(v) { try { return JSON.parse(`"${v}"`); } catch { return v.replace(/\\u0026/g, '&').replace(/\\\//g, '/'); } }
function parseIgText(title, desc) {
  const out = {};
  let m = (title || '').match(/^([\s\S]*?)\s+(?:on Instagram|באינסטגרם)\s*:\s*["“]([\s\S]*)["”]\s*$/i);
  if (m) { out.name = m[1].trim(); out.caption = m[2].trim(); }
  m = (desc || '').match(/-\s*([\w.]+)\s+(?:on|ב-?)\s*[^:]{3,40}:\s*["“]([\s\S]*)["”]\s*\.?\s*$/i);
  if (m) { out.handle = m[1]; if (!out.caption) out.caption = m[2].trim(); }
  if (!out.handle) { const h = (desc || '').match(/\(@([\w.]+)\)/) || (title || '').match(/@([\w.]+)/); if (h) out.handle = h[1]; }
  return out;
}
const IG_SOURCES = {
  async page(path, id) { // what Instagram shows to link-preview crawlers
    const p = await fetchPage(`https://www.instagram.com/${path}/${id}/`, 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)', { 'accept-language': 'en-US,en;q=0.8' });
    if (p.status >= 400) throw new Error('HTTP ' + p.status);
    const m = parseHtml(p.html, p.finalUrl);
    const t = parseIgText(m.title, m.description);
    if (!m.image && !m.video && !t.caption) throw new Error('no preview data');
    return { caption: t.caption, name: t.name, handle: t.handle, thumbnail: m.image, mp4: m.video && /video|mp4/i.test(m.videoType || m.video) ? m.video : null };
  },
  async graphql(path, id) { // the public data query Instagram's own web page uses for logged-out visitors
    const body = new URLSearchParams({
      variables: JSON.stringify({ shortcode: id, fetch_tagged_user_count: null, hoisted_comment_id: null, hoisted_reply_id: null }),
      doc_id: '8845758582119845',
    }).toString();
    const r = await safeFetch('https://www.instagram.com/graphql/query', { method: 'POST', body, maxBytes: 3_000_000, headers: {
      'content-type': 'application/x-www-form-urlencoded', accept: '*/*', 'x-ig-app-id': '936619743392459', 'x-asbd-id': '129477',
      'x-fb-lsd': 'AVqbxe3J_YA', 'x-csrftoken': 'missing', 'sec-fetch-site': 'same-origin', referer: `https://www.instagram.com/${path}/${id}/`,
      'accept-language': 'en-US,en;q=0.8' } });
    if (r.status !== 200) throw new Error('HTTP ' + r.status);
    let j; try { j = JSON.parse(r.body.toString('utf8')); } catch { throw new Error('not JSON (login wall)'); }
    const m = j?.data?.xdt_shortcode_media;
    if (!m) throw new Error(j?.message || 'no media');
    return {
      caption: m.edge_media_to_caption?.edges?.[0]?.node?.text || null, handle: m.owner?.username || null, name: m.owner?.full_name || null,
      thumbnail: m.display_url || m.thumbnail_src || null, mp4: m.video_url || null,
      ratio: m.dimensions?.width ? `${m.dimensions.width}/${m.dimensions.height}` : null, duration: m.video_duration || null,
      date: m.taken_at_timestamp ? new Date(m.taken_at_timestamp * 1000).toISOString() : null,
    };
  },
  async embed(path, id) { // the public embed page carries the video URL in its inline data
    const p = await fetchPage(`https://www.instagram.com/${path}/${id}/embed/captioned/`, null, { 'accept-language': 'en-US,en;q=0.8' });
    if (p.status >= 400) throw new Error('HTTP ' + p.status);
    const h = p.html;
    const g = re => { const x = h.match(re); return x ? unescapeJson(x[1]) : null; };
    const mp4 = g(/\\?"video_url\\?"\s*:\s*\\?"(https?:[^"\\]*(?:\\.[^"\\]*)*)\\?"/);
    const thumb = g(/\\?"display_url\\?"\s*:\s*\\?"(https?:[^"\\]*(?:\\.[^"\\]*)*)\\?"/) || (h.match(/class="EmbeddedMediaImage"[^>]*src="([^"]+)"/) || [])[1]?.replace(/&amp;/g, '&');
    const handle = g(/\\?"username\\?"\s*:\s*\\?"([\w.]+)\\?"/) || (h.match(/class="UsernameText"[^>]*>([\w.]+)</) || [])[1];
    const capHtml = (h.match(/class="Caption"[^>]*>([\s\S]*?)<div class="CaptionComments/) || [])[1];
    const caption = capHtml ? decodeEntities(capHtml.replace(/<br\s*\/?>/g, '\n').replace(/<a[^>]*class="CaptionUsername"[^>]*>[\s\S]*?<\/a>/, '').replace(/<[^>]+>/g, '')).trim() : null;
    if (!mp4 && !thumb && !caption) throw new Error('no embed data');
    return { caption, handle, thumbnail: thumb, mp4 };
  },
  async ytdlp(path, id) { // maintained open-source extractor, used last
    const x = await ytdlp(`https://www.instagram.com/${path}/${id}/`);
    if (!x.mp4 && !x.thumbnail && !x.description) throw new Error('no data');
    return { caption: x.description || null, name: x.author, thumbnail: x.thumbnail, mp4: x.mp4, ratio: x.ratio, duration: x.duration };
  },
};

async function instagram(d) {
  const path = d.kind === 'p' ? 'p' : 'reel';
  const iframe = `https://www.instagram.com/${path}/${d.id}/embed/`;
  const r = { embed: { type: 'iframe', src: iframe, ratio: 'tall' }, siteName: 'Instagram' };
  const errors = []; const got = {};
  for (const [name, fn] of Object.entries(IG_SOURCES)) {
    try {
      const x = await fn(path, d.id);
      for (const k of ['caption', 'name', 'handle', 'thumbnail', 'mp4', 'ratio', 'duration', 'date']) if (!got[k] && x[k]) got[k] = x[k];
      if (got.mp4 && got.thumbnail && got.caption) break;
    } catch (e) { errors.push(`${name}: ${e.message}`); }
  }
  if (got.caption || got.thumbnail || got.mp4) {
    const firstLine = (got.caption || '').split('\n').map(x => x.trim()).find(Boolean);
    r.title = clip(firstLine, 140);
    r.description = got.caption || null;
    r.author = got.name && got.handle ? `${got.name} (@${got.handle})` : got.handle ? `@${got.handle}` : got.name || null;
    r.thumbnail = got.thumbnail || null; r.duration = got.duration || null; r.publishedAt = got.date || null;
    r.keywords = [...new Set((got.caption || '').match(/#[\p{L}\p{N}_]+/gu) || [])].map(t => t.slice(1)).slice(0, 15);
    const ratio = got.ratio && /^\d+\/\d+$/.test(got.ratio) ? got.ratio : (path === 'reel' ? '9/16' : '1/1');
    if (got.mp4 && /^https:\/\//.test(got.mp4)) r.embed = { type: 'video', src: got.mp4, ratio, fallback: iframe };
  } else r.warning = 'instagram: ' + errors.join(' | ');
  if (!r.title) r.title = got.handle ? `${path === 'p' ? 'פוסט' : 'ריל'} של @${got.handle}` : (d.kind === 'p' ? 'פוסט באינסטגרם' : 'ריל באינסטגרם');
  return r;
}

async function generic(u, d) {
  const isFb = d.source === 'facebook';
  let p = await fetchPage(u.toString(), isFb ? 'facebookexternalhit/1.1' : null);
  if (!isFb && [401, 403, 429, 503].includes(p.status)) { // some sites block browser-like requests from servers
    const q = await fetchPage(u.toString(), 'TelegramBot (like TwitterBot)').catch(() => null);
    if (q && q.status < 400) p = q;
  }
  const final = new URL(p.finalUrl);
  if (/^video\//i.test(p.ct)) {
    return { title: decodeURIComponent(final.pathname.split('/').pop() || final.hostname), siteName: host(final),
      embed: { type: 'video', src: final.toString(), ratio: '16/9' } };
  }
  const m = parseHtml(p.html, p.finalUrl);
  const httpWarn = p.status >= 400 ? `המקור החזיר שגיאה ${p.status}` : null;
  const r = { keywords: m.keywords, publishedAt: m.publishedAt, warning: httpWarn, title: clip(m.title, 200), description: clip(m.description, 600), thumbnail: m.image, siteName: m.siteName || host(final), author: m.author, favicon: m.favicon };
  if (isFb) {
    r.embed = { type: 'iframe', src: `https://www.facebook.com/plugins/video.php?show_text=false&href=${encodeURIComponent(u.toString())}`, ratio: '16/9' };
  } else if (m.video && /^video\//i.test(m.videoType || '') && m.video.startsWith('https://')) {
    r.embed = { type: 'video', src: m.video, ratio: '16/9' };
  } else if ((m.player || (m.video && /html/i.test(m.videoType || ''))) && (m.player || m.video).startsWith('https://')) {
    r.embed = { type: 'iframe', src: m.player || m.video, ratio: '16/9', sandbox: true };
  } else {
    r.embed = { type: 'none' };
  }
  if (r.embed.type !== 'video') { // try the maintained extractor for a real video file (1500+ sites)
    try {
      await assertPublicHost(final.hostname);
      const x = await ytdlp(final.toString(), { timeout: 15000 });
      if (x.mp4) {
        const prev = r.embed.type === 'iframe' ? r.embed.src : null;
        r.embed = { type: 'video', src: x.mp4, ratio: x.ratio && /^\d+\/\d+$/.test(x.ratio) ? x.ratio : '16/9', fallback: prev };
        r.duration = x.duration || r.duration;
      }
      if (!r.thumbnail && x.thumbnail) r.thumbnail = x.thumbnail;
      if ((!r.title || r.title === host(final)) && x.title) r.title = clip(x.title, 200);
      if (!r.author && x.author) r.author = x.author;
    } catch { /* optional engine: keep what we have */ }
  }
  return r;
}

async function resolveShort(u) {
  if (!SHORTENERS.has(host(u))) return u;
  try {
    const r = await safeFetch(u.toString(), { maxBytes: 200_000 });
    return cleanUrl(r.finalUrl) || u;
  } catch { return u; }
}

async function unfurl(raw) {
  let u = cleanUrl(raw);
  if (!u) { const e = new Error('קישור לא תקין'); e.status = 400; throw e; }
  u = await resolveShort(u);
  const d = detect(u);
  let info;
  try {
    if (d.source === 'youtube') info = await youtube(d, u);
    else if (d.source === 'vimeo') info = await vimeo(d, u);
    else if (d.source === 'tiktok') info = await tiktok(d, u);
    else if (d.source === 'x') info = await xpost(d, u);
    else if (d.source === 'instagram') info = await instagram(d, u);
    else if (d.source === 'file') info = { title: decodeURIComponent(u.pathname.split('/').pop()), siteName: host(u), embed: { type: 'video', src: u.toString(), ratio: '16/9' } };
    else info = await generic(u, d);
  } catch (e) {
    info = { title: null, embed: { type: 'none' }, warning: e.code === 'EBLOCKED' ? 'כתובת פנימית חסומה' : String(e.message || e) };
    if (e.code === 'EBLOCKED') { const err = new Error('לא ניתן לשמור כתובת פנימית'); err.status = 400; throw err; }
  }
  const out = {
    url: u.toString(),
    canonical: canonicalOf(u, d),
    source: d.source === 'file' ? 'web' : d.source,
    title: info.title || ({ youtube: 'סרטון ביוטיוב', tiktok: 'סרטון בטיקטוק', vimeo: 'סרטון ב-Vimeo', facebook: 'סרטון בפייסבוק' }[d.source]) || host(u),
    description: info.description || null,
    author: info.author || null,
    siteName: info.siteName || host(u),
    thumbnail: info.thumbnail && /^https?:\/\//.test(info.thumbnail) ? info.thumbnail : null,
    favicon: info.favicon || null,
    embed: info.embed || { type: 'none' },
    duration: info.duration || null,
    keywords: info.keywords || [],
    publishedAt: info.publishedAt || null,
    status: info.warning ? 'partial' : 'ok',
    warning: info.warning || null,
  };
  return out;
}

module.exports = { unfurl, cleanUrl, detect, canonicalOf, parseHtml, X_SOURCES, IG_SOURCES, syndicationToken, parseIgText };

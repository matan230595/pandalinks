'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

function open(dataDir) {
  fs.mkdirSync(path.join(dataDir, 'thumbs'), { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'app.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, created_at INTEGER, expires_at INTEGER, ua TEXT);
    CREATE TABLE IF NOT EXISTS links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      url TEXT NOT NULL,
      canonical TEXT NOT NULL UNIQUE,
      source TEXT NOT NULL,
      title TEXT, description TEXT, author TEXT, site_name TEXT,
      thumb_remote TEXT, thumb_file TEXT, favicon TEXT,
      embed_type TEXT, embed_src TEXT, embed_ratio TEXT, embed_sandbox INTEGER DEFAULT 0,
      duration INTEGER,
      category TEXT DEFAULT '', tags TEXT DEFAULT '', notes TEXT DEFAULT '',
      favorite INTEGER DEFAULT 0, watched INTEGER DEFAULT 0,
      fetch_status TEXT, created_at INTEGER, updated_at INTEGER);
    CREATE TABLE IF NOT EXISTS collections (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, position INTEGER DEFAULT 0, created_at INTEGER);
    CREATE TABLE IF NOT EXISTS collection_items (
      collection_id INTEGER NOT NULL, link_id INTEGER NOT NULL, added_at INTEGER, PRIMARY KEY (collection_id, link_id));
    CREATE TABLE IF NOT EXISTS ai_keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT, provider TEXT NOT NULL, label TEXT, api_key TEXT NOT NULL, model TEXT, base_url TEXT,
      priority INTEGER DEFAULT 0, enabled INTEGER DEFAULT 1, last_error TEXT, last_ok_at INTEGER, fail_until INTEGER, created_at INTEGER);
    CREATE TABLE IF NOT EXISTS passkeys (
      id TEXT PRIMARY KEY, public_key TEXT NOT NULL, alg INTEGER NOT NULL, sign_count INTEGER DEFAULT 0,
      name TEXT, created_at INTEGER, last_used INTEGER);
    CREATE INDEX IF NOT EXISTS links_created ON links(created_at DESC);
    CREATE INDEX IF NOT EXISTS links_category ON links(category);
  `);
  for (const col of ['embed_fallback TEXT', 'title_custom INTEGER DEFAULT 0', "actors TEXT DEFAULT ''", "studio TEXT DEFAULT ''", "keywords TEXT DEFAULT ''", 'published_at TEXT', 'progress REAL DEFAULT 0', 'last_viewed INTEGER']) { // migrations for older databases
    try { db.exec(`ALTER TABLE links ADD COLUMN ${col}`); } catch { /* already exists */ }
  }
  return db;
}

const COLS = ['url', 'canonical', 'source', 'title', 'description', 'author', 'site_name', 'thumb_remote', 'favicon',
  'embed_type', 'embed_src', 'embed_ratio', 'embed_sandbox', 'embed_fallback', 'title_custom', 'duration', 'category', 'tags', 'actors', 'studio', 'keywords', 'published_at', 'notes', 'favorite', 'watched', 'fetch_status'];

function rowFromMeta(m, extra = {}) {
  return {
    url: m.url, canonical: m.canonical, source: m.source, title: m.title, description: m.description, author: m.author,
    site_name: m.siteName, thumb_remote: m.thumbnail, favicon: m.favicon,
    embed_type: m.embed?.type || 'none', embed_src: m.embed?.src || null, embed_ratio: m.embed?.ratio || null,
    embed_sandbox: m.embed?.sandbox ? 1 : 0, embed_fallback: m.embed?.fallback || null, keywords: (m.keywords || []).join(',').slice(0, 1000), published_at: m.publishedAt || null, duration: m.duration ? Math.round(m.duration) : null,
    fetch_status: m.status || 'ok', category: '', tags: '', actors: '', studio: '', notes: '', favorite: 0, watched: 0, ...extra,
  };
}

function toApi(r) {
  if (!r) return null;
  return {
    id: r.id, url: r.url, source: r.source, title: r.title, description: r.description, author: r.author,
    siteName: r.site_name, thumbnail: r.thumb_file ? `/thumbs/${r.id}?v=${r.updated_at}` : r.thumb_remote, favicon: r.favicon,
    embed: { type: r.embed_type || 'none', src: r.embed_src, ratio: r.embed_ratio, sandbox: !!r.embed_sandbox, fallback: r.embed_fallback || null },
    duration: r.duration, category: r.category || '', tags: r.tags ? r.tags.split(',').filter(Boolean) : [], actors: r.actors ? r.actors.split(',').filter(Boolean) : [], studio: r.studio || '', keywords: r.keywords ? r.keywords.split(',').filter(Boolean) : [], publishedAt: r.published_at || null, progress: r.progress || 0, lastViewed: r.last_viewed || null,
    notes: r.notes || '', favorite: !!r.favorite, watched: !!r.watched, status: r.fetch_status,
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

function cleanList(t, max = 30) { // names may contain spaces; split on commas / new lines only
  const arr = Array.isArray(t) ? t : String(t || '').split(/[,،\n]/);
  return [...new Set(arr.map(x => String(x).trim().replace(/\s+/g, ' ').slice(0, 60)).filter(Boolean))].slice(0, max).join(',');
}
function cleanTags(t) {
  const arr = Array.isArray(t) ? t : String(t || '').split(/[,،\n]/);
  return [...new Set(arr.map(s => String(s).trim().replace(/^#/, '').slice(0, 40)).filter(Boolean))].slice(0, 30).join(',');
}

module.exports = { open, COLS, rowFromMeta, toApi, cleanTags, cleanList };

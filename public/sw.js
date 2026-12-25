// Minimal service worker: install + Android share target. Private data is cached only if the user turns on offline mode (cache 'pl-offline', wiped on every lock).
const SHELL = 'pl-shell-v2';
self.addEventListener('install', e => { e.waitUntil(caches.open(SHELL).then(c => c.addAll(['/', '/style.css', '/app.js', '/icon.svg']))); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== SHELL && k !== 'pl-offline').map(k => caches.delete(k))))); self.clients.claim(); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/') || u.pathname === '/share') return;
  if (u.pathname.startsWith('/thumbs/')) { e.respondWith(fetch(e.request).catch(() => caches.open('pl-offline').then(c => c.match(u.pathname)).then(r => r || Response.error()))); return; }
  e.respondWith(fetch(e.request).then(r => { if (r.ok) { const c = r.clone(); caches.open(SHELL).then(ca => ca.put(e.request, c)); } return r; })
    .catch(() => caches.match(e.request).then(r => r || caches.match('/'))));
});

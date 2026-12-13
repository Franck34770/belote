// Réseau d'abord (pour recevoir les mises à jour), cache si hors ligne.
const CACHE = 'belote-v2';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'engine.js', 'peerjs.min.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'cards.webp'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});

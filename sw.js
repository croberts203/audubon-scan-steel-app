/* Audubon Scan Steel App service worker: the app works offline once opened.
   Network first (so updates arrive at once), the cached copy when offline. Scans are never cached:
   they are opened from the device. Sign-in and approval calls go to Supabase and are not cached. */
const CACHE = 'audubon-steel-5c4670abeb';
const SHELL = ['./', './index.html', './manifest.webmanifest', './js/config.js', './js/auth.js', './js/e57.js', './js/sizer.js', './js/drawings.js',
  './icons/icon-192.png', './icons/icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL).catch(() => {})).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => { if (r.ok) { const c = r.clone(); caches.open(CACHE).then(x => x.put(e.request, c)); } return r; })
    .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('./index.html'))));
});

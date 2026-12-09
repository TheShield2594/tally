// Keeps the app shell available offline. Data always comes from the network.
const CACHE = 'tally-v1';
const SHELL = ['/', '/app.css', '/js/app.js', '/js/ui.js', '/js/api.js', '/js/theme.js', '/js/subscription.js',
  '/js/views/overview.js', '/js/views/subscriptions.js', '/js/views/calendar.js', '/js/views/insights.js',
  '/js/views/settings.js', '/js/views/auth.js', '/assets/logo.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/calendar/') || url.pathname.startsWith('/logos/')) return;
  // Network first so updates show at once; the cache is the offline fallback.
  e.respondWith(fetch(e.request).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return res;
  }).catch(() => caches.match(e.request).then((r) => r || caches.match('/'))));
});

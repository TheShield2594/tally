// Keeps the app's own files available offline. js/offline.js looks after the data.
const CACHE = 'tally-v4';
const PATIENCE = 4000; // a server that's out of reach often never answers at all
let impatientUntil = 0;
const SHELL = ['/', '/app.css', '/js/app.js', '/js/ui.js', '/js/api.js', '/js/offline.js', '/js/statement.js', '/js/theme.js', '/js/shortcuts.js', '/js/services.js', '/js/service-picker.js', '/js/subscription.js',
  '/js/views/overview.js', '/js/views/subscriptions.js', '/js/views/calendar.js', '/js/views/insights.js',
  '/js/views/settings.js', '/js/views/auth.js', '/assets/logo.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => /^tally-v\d+$/.test(k) && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/calendar/') || url.pathname.startsWith('/logos/')) return;
  // Network first so updates show at once; the cache is the offline fallback.
  const fresh = fetch(e.request).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    // A proxy in front of Tally answers like this when Tally itself is down.
    if ([502, 503, 504].includes(res.status)) throw new Error('Tally is down');
    impatientUntil = 0;
    return res;
  });
  const cached = () => caches.open(CACHE).then((c) => c.match(e.request).then((r) => r || (e.request.mode === 'navigate' ? c.match('/') : undefined)));
  e.respondWith((async () => {
    // After waiting once, don't wait again for each of the app's other files.
    const wait = Date.now() < impatientUntil ? 0 : PATIENCE;
    const late = new Promise((resolve) => setTimeout(resolve, wait, null));
    const first = await Promise.race([fresh, late]).catch(() => null);
    if (first) return first;
    const copy = await cached();
    if (!copy) return fresh.catch(() => Response.error());
    fresh.catch(() => {});
    impatientUntil = Date.now() + 30_000;
    return copy;
  })());
});

// Reminders sent by the server.
self.addEventListener('push', (e) => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch { data = { body: e.data?.text() }; }
  e.waitUntil(self.registration.showNotification(data.title || 'Tally', {
    body: data.body || '',
    icon: '/assets/android-chrome-192x192.png',
    badge: '/assets/android-chrome-192x192.png',
    tag: data.tag,
    data: { url: data.url || '/' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/', self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const open = list.find((c) => c.url.startsWith(self.location.origin));
    if (open) return open.navigate(url).then((c) => (c || open).focus());
    return self.clients.openWindow(url);
  }));
});

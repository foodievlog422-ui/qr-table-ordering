// Tableflow service worker — customer side only.
// Caches app shell + versioned menu JSON + images so the menu works offline
// after the first visit. Staff portals and all non-GET requests bypass the
// cache completely (network only), so owner/kitchen/superadmin are unaffected.
const CACHE = 'tableflow-20261222e';
const SHELL = [
  '/',
  '/index.html',
  '/style.css?v=20261222e',
  '/core.js?v=20261222e',
  '/customer.js?v=20261222e',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

const STAFF = ['/owner', '/kitchen', '/superadmin', '/join'];

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return; // orders/logins: network only, never cached/queued
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const p = url.pathname;

  // Staff portals + staff APIs: network only.
  if (STAFF.includes(p) || p.startsWith('/api/owner') || p.startsWith('/api/kitchen') ||
      p.startsWith('/api/superadmin') || p.startsWith('/api/mfa') || p === '/api/me' ||
      p === '/api/logout' || p === '/api/change-password' || p.includes('/events') ||
      p.startsWith('/api/order-status')) {
    return;
  }

  // Versioned menu JSON + photos + bundled images: cache-first (immutable URLs).
  if (p.startsWith('/api/menu-json/') || p.startsWith('/api/menu-photo/') || p.startsWith('/img/')) {
    e.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
        return res;
      }))
    );
    return;
  }

  // Menu pointer: network-first (fresh version check), cache fallback offline.
  if (p.startsWith('/api/menu/')) {
    e.respondWith(
      fetch(req).then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
        return res;
      }).catch(() => caches.match(req))
    );
    return;
  }

  // App shell assets: cache-first.
  if (p === '/core.js' || p === '/customer.js' || p === '/style.css') {
    e.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
        return res;
      }))
    );
    return;
  }

  // Customer navigations: network-first, offline fallback to cached shell
  // (menu + cart then render from localStorage; ordering stays disabled).
  if (req.mode === 'navigate' && (p === '/' || p.startsWith('/t/') || p.startsWith('/order/'))) {
    e.respondWith(
      fetch(req).then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put('/index.html', copy));
        return res;
      }).catch(() => caches.match('/index.html'))
    );
  }
});

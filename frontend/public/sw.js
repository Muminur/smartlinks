// Service worker for the ShortLinks PWA.
//
// Caching policy: only public, static files are ever stored. Pages (including
// everything under /dashboard), API responses and requests carrying an
// Authorization header always go straight to the network.
const SW_VERSION = '3.0.0';
const CACHE_NAME = `shortlinks-cache-v${SW_VERSION}`;
const OFFLINE_URL = '/offline';
const ICON_URL = '/icon/192';

const STATIC_ASSETS = ['/manifest.json', ICON_URL, '/icon/512', '/apple-icon'];
const PRECACHE_ASSETS = [OFFLINE_URL, ...STATIC_ASSETS];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_ASSETS)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // Drop caches from earlier versions, which may hold private pages
      const keys = await caches.keys();
      await Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)));
      await self.clients.claim();

      const clients = await self.clients.matchAll({ type: 'window' });
      clients.forEach((client) => {
        client.postMessage({ type: 'SW_UPDATE_AVAILABLE', version: SW_VERSION });
      });
    })()
  );
});

const isCacheableAsset = (url) =>
  url.pathname.startsWith('/_next/static/') || STATIC_ASSETS.includes(url.pathname);

// Network first, so a new deployment is never hidden by the cache
const fetchAsset = async (request) => {
  try {
    const response = await fetch(request);
    if (response.ok && !/no-store|private/.test(response.headers.get('cache-control') ?? '')) {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(request, response.clone());
    }
    return response;
  } catch (error) {
    const cached = await caches.match(request);
    if (cached) return cached;
    throw error;
  }
};

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || request.headers.has('authorization')) return;

  // Pages are never stored; show the offline page if the network is down
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(() => caches.match(OFFLINE_URL)));
    return;
  }

  if (isCacheableAsset(url)) {
    event.respondWith(fetchAsset(request));
  }
});

self.addEventListener('push', (event) => {
  if (!event.data) return;

  const data = event.data.json();
  event.waitUntil(
    self.registration.showNotification(data.title || 'ShortLinks', {
      body: data.body || 'You have a new notification',
      icon: ICON_URL,
      badge: ICON_URL,
      vibrate: [100, 50, 100],
      data: { url: data.url || '/' },
      actions: data.actions || [],
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const urlToOpen = new URL(event.notification.data?.url || '/', self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: 'window' }).then((clientList) => {
      const existing = clientList.find((client) => client.url === urlToOpen);
      if (existing) return existing.focus();
      return self.clients.openWindow(urlToOpen);
    })
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

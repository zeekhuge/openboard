/*
 * OpenBoard service worker.
 *
 * Purpose: make the installed PWA open instantly and survive a dropped
 * connection. It deliberately does NOT cache the API — boards are live data
 * and a stale board list would be worse than an error — so the cache only
 * ever holds the application shell.
 *
 * Strategies:
 *   /api/*        network only, never cached
 *   navigations   network first, falling back to the cached shell offline
 *   static assets cache first, refreshed in the background
 *
 * The shell's asset filenames are content-hashed at build time, so there is
 * no precache list to keep in sync — the shell is cached on first use.
 */

const CACHE_NAME = 'openboard-shell-v1';

const SHELL_URLS = ['/', '/dashboard', '/manifest.webmanifest', '/icons/icon.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_URLS))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;

  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Only handle this origin.
  if (url.origin !== self.location.origin) return;

  // Live board data and the MCP endpoint are never cached.
  if (url.pathname.startsWith('/api/')) return;

  // SPA navigations: try the network, fall back to the cached shell.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put('/', copy)).catch(() => {});
          return response;
        })
        .catch(() =>
          caches.match('/').then((cached) => cached || caches.match('/dashboard')),
        ),
    );
    return;
  }

  // Static assets: cache first, refresh in the background.
  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((response) => {
          if (response && response.status === 200 && response.type === 'basic') {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return response;
        })
        .catch(() => cached);

      return cached || network;
    }),
  );
});

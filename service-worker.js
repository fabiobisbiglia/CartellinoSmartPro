/* CartellinoSmart Pro 3.4.5 — cache offline dell'applicazione. Incrementare il nome cache a ogni release. */
'use strict';

const CACHE_NAME = 'cartellinosmartpro-3.4.5-global-admin-plus';
const APP_SHELL = [
  './',
  './index.html',
  './amministrazione.html',
  './firebase-catalog-admin.js',
  './firebase-catalog-admin-ui.js',
  './qrcode-generator.js',
  './scanner.html',
  './scanner.css',
  './scanner.js',
  './jsQR.js',
  './xlsx-import-worker.js',
  './xlsx.full.min.js',
  './manifest.webmanifest',
  './pwa-install.css',
  './pwa-install.js',
  './firebase-config.js',
  './firebase-catalog-reader.js',
  './firebase-pc-sync.js',
  './firebase-mobile-sync.js',
  './firebase-sync.css',
  './icons/cartellinosmart-192-v3.2.1.png',
  './icons/cartellinosmart-512-v3.2.1.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys
        .filter(key => key.startsWith('cartellinosmartpro-') && key !== CACHE_NAME)
        .map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  const scope = new URL(self.registration.scope);
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    try {
      const response = await fetch(request);
      if (response && response.ok && response.type === 'basic') {
        await cache.put(request, response.clone());
      }
      return response;
    } catch (error) {
      const cached = await cache.match(request, { ignoreSearch: true });
      if (cached) return cached;
      if (request.mode === 'navigate') {
        return (await cache.match(new URL('./', scope).href)) || Response.error();
      }
      return Response.error();
    }
  })());
});

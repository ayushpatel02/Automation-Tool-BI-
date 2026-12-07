/**
 * sw.js — the service worker.
 *
 * Strategy: precache the whole app shell on install, then serve cache-first.
 * The app is a fixed set of small static files, so there is no reason to go
 * to the network for any of them — and the app must keep working with the
 * network switched off entirely.
 *
 * Every request that is not in the precache and not same-origin is simply not
 * handled: the app makes none, and that keeps it that way by construction.
 *
 * Bump CACHE_VERSION whenever the shell changes. Activation deletes every
 * other cache, so an old shell can never half-survive an update.
 */

const CACHE_VERSION = 'unfold-v1';

const PRECACHE = [
  './',
  './index.html',
  './manifest.webmanifest',

  './css/styles.css',

  './js/app.js',
  './js/budget.js',
  './js/constants.js',
  './js/dates.js',
  './js/db.js',
  './js/money.js',
  './js/pin.js',
  './js/repo.js',
  './js/store.js',

  './js/ui/add-transaction.js',
  './js/ui/charts.js',
  './js/ui/dom.js',
  './js/ui/logo.js',
  './js/ui/onboarding.js',
  './js/ui/screen-budget.js',
  './js/ui/screen-home.js',
  './js/ui/screen-insights.js',
  './js/ui/screen-settings.js',
  './js/ui/screen-transactions.js',

  './icons/favicon.svg',
  './icons/icon-32.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-512-maskable.png',
  './icons/apple-touch-icon.png',
];

/* ------------------------------------------------------------- install */

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_VERSION);
    // addAll is atomic: if any one file 404s the whole install fails, which
    // is what we want — a half-cached shell would break offline silently.
    await cache.addAll(PRECACHE);
  })());
});

/* ------------------------------------------------------------ activate */

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((n) => n !== CACHE_VERSION).map((n) => caches.delete(n)));

    // Serve navigations from the cache instantly where the browser supports it.
    if (self.registration.navigationPreload) {
      await self.registration.navigationPreload.disable();
    }
    await self.clients.claim();
  })());
});

/* --------------------------------------------------------------- fetch */

self.addEventListener('fetch', (event) => {
  const { request } = event;

  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // Never touch another origin. The app never asks for one; this makes a
  // stray request fail loudly in the network panel rather than be proxied.
  if (url.origin !== self.location.origin) return;

  // A navigation (opening the app, or a reload) always resolves to the shell,
  // so deep links and the standalone Home Screen launch work offline.
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_VERSION);
      const cached = await cache.match('./index.html');
      if (cached) return cached;
      try {
        return await fetch(request);
      } catch {
        return new Response(
          '<!doctype html><meta charset="utf-8"><title>Unfold</title>'
          + '<body style="font:16px system-ui;padding:32px">'
          + '<h1>Unfold is not cached yet</h1>'
          + '<p>Open the app once while online, then it will work offline.</p>',
          { headers: { 'Content-Type': 'text/html; charset=utf-8' }, status: 503 },
        );
      }
    })());
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_VERSION);
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;

    try {
      const response = await fetch(request);
      // Cache same-origin successes so a file added after install is picked up.
      if (response && response.ok && response.type === 'basic') {
        cache.put(request, response.clone());
      }
      return response;
    } catch (err) {
      return new Response('Offline and not cached.', { status: 504, statusText: 'Offline' });
    }
  })());
});

/* -------------------------------------------------------------- update */

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

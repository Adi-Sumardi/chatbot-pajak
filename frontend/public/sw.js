const CACHE_NAME = "chatbot-pajak-v4";
const STATIC_ASSETS = [
  "/icons/icon-192x192.png",
  "/icons/icon-512x512.png",
  "/apple-touch-icon.png",
];

// Install - precache icons. Deliberately does NOT call skipWaiting():
// the new worker stays in "waiting" state until the page asks it to take
// over (see the message listener below), so users get a reload prompt
// instead of silently running mismatched JS/CSS against a new backend.
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS).catch(() => {}))
  );
});

// Activate - clean old caches (v3 and earlier cached whole pages)
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
    )
  );
  self.clients.claim();
});

// Let the page trigger activation of a waiting worker once the user
// confirms the "update available" reload prompt.
self.addEventListener("message", (event) => {
  if (event.data === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

// Only immutable static assets go through the worker. Page navigations,
// Next.js RSC/prefetch requests, API calls and SSE are never intercepted:
// answering those with a synthetic "Offline" 503 broke navigation whenever a
// single request failed (e.g. a redirect from the old domain).
const STATIC_PATH = /^\/(_next\/static\/|icons\/|logo\/|apple-touch-icon\.png|favicon)/;

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (!STATIC_PATH.test(url.pathname)) return;

  // Cache first: /_next/static files are content-hashed, so a hit is always valid.
  event.respondWith(
    caches.match(request).then(
      (cached) =>
        cached ||
        fetch(request).then((response) => {
          if (response.ok) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return response;
        })
    )
  );
});

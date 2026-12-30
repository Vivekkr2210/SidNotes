const CACHE_VERSION = 'sidnotes-v40';
const APP_SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './assets/icon.svg',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './assets/icon-maskable-512.png',
  './css/tokens.css',
  './css/components.css',
  './css/library.css',
  './css/editor.css',
  './js/app.js',
  './js/utils.js',
  './js/icons.js',
  './js/db.js',
  './js/state.js',
  './js/canvas/templates.js',
  './js/canvas/ink.js',
  './js/canvas/shapes.js',
  './js/canvas/geometry.js',
  './js/canvas/renderer.js',
  './js/canvas/engine.js',
  './js/canvas/pageEngine.js',
  './js/pdf/pdfManager.js',
  './js/import/docImporter.js',
  './js/export/pdfWriter.js',
  './js/export/exporter.js',
  './js/ui/library.js',
  './js/ui/editor.js',
  './js/ui/toolbar.js',
  './js/ui/ruler.js',
  './js/ui/studyTimer.js',
  './js/ui/mediaLayer.js',
  './js/ui/stickers.js',
  './js/ui/audio.js',
  './js/ui/modals.js',
  './js/ui/colorWheel.js',
  './js/ui/covers.js',
  './js/ocr/handwriting.js',
  './js/sync/syncManager.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  if (url.pathname.startsWith('/api/')) return;

  // Same-origin app shell: cache-first with background refresh
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(request).then((cached) => {
        const fetched = fetch(request)
          .then((resp) => {
            if (resp && resp.ok) {
              const copy = resp.clone();
              caches.open(CACHE_VERSION).then((cache) => cache.put(request, copy));
            }
            return resp;
          })
          .catch(() => cached || caches.match('./index.html'));
        return cached || fetched;
      })
    );
    return;
  }

  // External runtime resources (e.g., pdf.js fetched once when online): cache after fetch
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((resp) => {
        if (resp && resp.ok) {
          const copy = resp.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(request, copy));
        }
        return resp;
      });
    })
  );
});


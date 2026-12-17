// Offline-first service worker. Bump VERSION whenever app files change.
const VERSION = 'v5';
const CACHE = 'forest-pwa-' + VERSION;
const PRECACHE = ['./', './index.html', './manifest.webmanifest', './css/app.css',
  './js/app.js', './js/ocr.js', './js/ai.js', './js/db.js', './js/model.js', './js/money.js', './js/textparse.js', './js/pdf.js', './js/excel.js', './js/backup.js',
  './vendor/pdf-lib.min.js', './vendor/fontkit.umd.min.js', './vendor/xlsx.full.min.js', './vendor/qrcode.js',
  './fonts/DejaVuSans.ttf', './fonts/DejaVuSans-Bold.ttf', './fonts/NotoSansThai-Regular.ttf',
  './icons/icon-180.png', './icons/icon-192.png', './icons/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then((hit) => {
      const network = fetch(e.request).then((res) => {
        if (res.ok) caches.open(CACHE).then((c) => c.put(e.request, res.clone()));
        return res;
      }).catch(() => hit);
      // app files: cache first (fast, offline); the big CJK font is cached on first use
      return hit || network;
    })
  );
});

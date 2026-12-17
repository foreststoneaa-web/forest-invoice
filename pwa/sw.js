// Service worker: app files are fetched network-first (updates show up on the next
// open), with the cache as the offline fallback. Big files (libraries, fonts, OCR
// data) are cache-first because they rarely change. Bump VERSION on each release.
const VERSION = 'v26';
const CACHE = 'forest-pwa-' + VERSION;
const PRECACHE = ['./', './index.html', './manifest.webmanifest', './css/app.css',
  './js/app.js', './js/ocr.js', './js/ai.js', './js/db.js', './js/model.js', './js/money.js', './js/textparse.js', './js/pdf.js', './js/excel.js', './js/backup.js',
  './vendor/pdf-lib.min.js', './vendor/fontkit.umd.min.js', './vendor/xlsx.full.min.js', './vendor/qrcode.js',
  './fonts/DejaVuSans.ttf', './fonts/DejaVuSans-Bold.ttf', './fonts/NotoSansThai-Regular.ttf',
  './icons/icon-180.png', './icons/icon-192.png', './icons/icon-512.png'];
const CACHE_FIRST = /\/(vendor|fonts|icons)\//;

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
  const put = (res) => { if (res && res.ok) caches.open(CACHE).then((c) => c.put(e.request, res.clone())); return res; };
  if (CACHE_FIRST.test(url.pathname)) {
    e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request).then(put)));
    return;
  }
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' }).then(put).catch(() => caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || caches.match('./index.html')))
  );
});

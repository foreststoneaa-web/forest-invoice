// Minimal service worker: caches the static shell so the home-screen app opens
// instantly; all data pages go to the network (they must always be fresh).
const CACHE = "forest-static-v1";
const SHELL = ["/static/app.css", "/static/app.js", "/manifest.json", "/static/icons/icon-192.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method === "GET" && (url.pathname.startsWith("/static/") || url.pathname === "/manifest.json")) {
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request)));
  }
});

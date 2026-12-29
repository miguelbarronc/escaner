// Guarda la app en el iPhone para que funcione sin internet.
// Al publicar cambios, sube VERSION aquí y en js/app.js.
const VERSION = '1.1.0';
const CACHE = `escaner-${VERSION}`;
const ARCHIVOS = ['./', './index.html', './manifest.webmanifest', './css/app.css', './js/app.js', './js/db.js', './js/imagen.js', './js/exportar.js', './icons/icon-180.png', './icons/icon-192.png', './icons/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ARCHIVOS.map((a) => new Request(a, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((k) => Promise.all(k.filter((c) => c.startsWith('escaner-') && c !== CACHE).map((c) => caches.delete(c))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const r = e.request;
  if (r.method !== 'GET' || new URL(r.url).origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then((c) => c.match(r, { ignoreSearch: true })).then((g) => g || fetch(r)));
});

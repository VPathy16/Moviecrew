// MovieCrew's service worker. It does one thing: when the studio cannot be
// reached, opening the app shows a plain "can't reach the studio" page instead
// of the browser's error. Nothing else is cached, so the app never shows a
// stale film, and every other request goes to the network untouched.
const CACHE = 'moviecrew-offline-1';
const OFFLINE = '/app/offline.html';

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.add(new Request(OFFLINE, { cache: 'reload' }))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(names => Promise.all(names.filter(name => name !== CACHE).map(name => caches.delete(name))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  if (event.request.mode !== 'navigate') return;
  event.respondWith(fetch(event.request).catch(() => caches.match(OFFLINE)));
});

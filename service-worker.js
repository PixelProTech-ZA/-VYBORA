// Offline app shell. API calls and admin are never cached. Bump VERSION when files change.
const VERSION = 'vybora-v2';
const SHELL = ['/', 'app.css', 'app.js', 'content.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png',
  'icon-maskable-192.png', 'icon-maskable-512.png', 'apple-touch-icon.png',
  'fraunces-600.woff2', 'fraunces-700.woff2', 'manrope-400.woff2', 'manrope-600.woff2', 'manrope-800.woff2'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Android share sheet: hold the shared text on the device just long enough for the app to read it.
async function receiveShare(request) {
  const form = await request.formData();
  const text = [form.get('title'), form.get('text')].filter((v) => typeof v === 'string' && v).join('\n');
  const cache = await caches.open('vybora-share');
  await cache.put('/shared-text', new Response(text.slice(0, 6000)));
  return Response.redirect('/?shared=1', 303);
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== location.origin) return;
  if (request.method === 'POST' && url.pathname === '/share') return event.respondWith(receiveShare(request));
  if (request.method !== 'GET' || /^\/(api|admin|\.well-known)/.test(url.pathname)) return;
  // Network first so updates show up; cache when offline.
  event.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const key = request.mode === 'navigate' ? '/' : request;
    try {
      const res = await fetch(request);
      if (res.ok && (await cache.match(key))) await cache.put(key, res.clone());
      return res;
    } catch {
      return (await cache.match(key)) || Response.error();
    }
  })());
});

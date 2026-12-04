// RepCoach service worker: app shell + MediaPipe runtime cached for offline use.
const VERSION = 'rc-v0.10.0';
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'engine.js', 'watch.js', 'sync.js', 'voice.js', 'vendor/capacitor-core.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'vendor/vision_bundle.mjs', 'vendor/wasm/vision_wasm_internal.js', 'vendor/wasm/vision_wasm_internal.wasm'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION && k !== 'rc-models' && k !== 'rc-darebee').map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  // pose models: cache after first download
  if (url.hostname === 'storage.googleapis.com' && url.pathname.includes('mediapipe-models')) {
    e.respondWith(caches.open('rc-models').then(async (c) => (await c.match(e.request)) || fetch(e.request).then((r) => { if (r.ok) c.put(e.request, r.clone()); return r; })));
    return;
  }
  // Darebee pictures: keep a copy on this phone after first view, for offline training
  if (url.hostname.endsWith('darebee.com') && url.pathname.startsWith('/images/')) {
    e.respondWith(caches.open('rc-darebee').then(async (c) => (await c.match(e.request)) || fetch(e.request).then((r) => { if (r.ok || r.type === 'opaque') c.put(e.request, r.clone()); return r; })));
    return;
  }
  if (url.origin !== location.origin) return;
  // app files: network first so updates arrive, cache as fallback for offline
  e.respondWith(fetch(e.request).then((r) => { if (r.ok) caches.open(VERSION).then((c) => c.put(e.request, r.clone())); return r; })
    .catch(() => caches.match(e.request).then((m) => m || caches.match('index.html'))));
});

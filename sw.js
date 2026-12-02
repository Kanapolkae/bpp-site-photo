// Offline support: keeps the app files on the phone so it opens without signal.
// Change VERSION whenever you upload new app files, so phones pick up the update.
const VERSION = 'bpp-site-photos-v1.2.0';
const FILES = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest',
  'main.js', 'views.js', 'store.js', 'backend.js', 'auth.js', 'map.js', 'image.js', 'db.js', 'icons.js', 'config.js',
  'msal-browser.min.js', 'Geist-Variable.woff2', 'GeistMono-Regular.woff2',
  'plotplan-dark.jpg', 'seed-config.json',
  'icon-192.png', 'icon-512.png', 'apple-touch-icon.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // Microsoft sign-in and OneDrive go straight to the network
  if (e.request.mode === 'navigate') {
    // Network first for the page (sign-in redirects carry a code in the URL), cache as fallback.
    e.respondWith(fetch(e.request).catch(() => caches.match('index.html')));
    return;
  }
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(hit => hit || fetch(e.request)));
});

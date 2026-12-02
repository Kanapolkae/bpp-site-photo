// Offline support: keeps the app files on the phone so it opens without signal.
// Change VERSION whenever you upload new app files, so phones pick up the update.
const VERSION = 'bpp-site-photos-v1.0.0';
const FILES = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest',
  'js/main.js', 'js/views.js', 'js/store.js', 'js/backend.js', 'js/auth.js', 'js/map.js', 'js/image.js', 'js/db.js', 'js/icons.js', 'js/config.js',
  'vendor/msal-browser.min.js', 'fonts/Geist-Variable.woff2', 'fonts/GeistMono-Regular.woff2',
  'assets/plotplan-dark.jpg', 'assets/seed-config.json',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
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

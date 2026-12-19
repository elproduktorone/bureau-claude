// Garde l'appli elle-même sur le téléphone (ouverture rapide). Les données passent toujours par le serveur.
const CACHE = 'claude-vps-v10';
const FICHIERS = ['/', '/index.html', '/app.js', '/style.css', '/manifest.webmanifest', '/icone-192.png', '/icone-512.png', '/icone-180.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FICHIERS)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n !== CACHE).map(n => caches.delete(n)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  // Réseau d'abord (pour avoir la dernière version), le cache si le réseau ne répond pas.
  e.respondWith(fetch(e.request).then(r => { const c = r.clone(); if (r.ok) caches.open(CACHE).then(x => x.put(e.request, c)); return r; })
    .catch(() => caches.match(e.request).then(r => r || caches.match('/index.html'))));
});

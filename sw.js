/* Service worker KasirPosGravion v1.2.12.
- Cache hanya aset same-origin. Request GAS/JSONP tidak pernah disimpan,
- karena URL callback berubah pada setiap permintaan.
 */
var CACHE = 'kasir-umkm-v55';
var BERKAS = [
  './',
  './index.html',
  './style.css?v=branch-instant-ui-6',
  './app.js?v=laporan-rincian-barang-supplier-5',
  './storage.js',
  './api.js?v=1.2.5-user',
  './manifest.webmanifest',
  './ikon.png',
  './qris.png',
  './tema.css',
  './tema.js',
  './img/Logo.png',
  './img/produk-contoh.svg',
  'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js'
];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE)
      .then(function (c) { return c.addAll(BERKAS); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys()
      .then(function (ks) {
        return Promise.all(ks.filter(function (k) { return k.indexOf('kasir-umkm-') === 0 && k !== CACHE; }).map(function (k) { return caches.delete(k); }));
      })
      .then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;

  var url;
  try { url = new URL(req.url); } catch (err) { return; }

  // GAS, Google redirect, font, dan semua host eksternal harus selalu network.
  // Jangan cache JSONP: cache ignoreSearch dapat mengembalikan callback/nonce lama.
  if (url.origin !== self.location.origin) return;

  var path = url.pathname;
  var isShell = req.mode === 'navigate' ||
    /\.(?:html|js|css|webmanifest)$/i.test(path);

  if (isShell) {
    // Utamakan versi terbaru dari GitHub Pages; cache hanya sebagai fallback offline.
    e.respondWith(
      fetch(req).then(function (res) {
        if (res && res.ok) {
          var copy = res.clone();
          caches.open(CACHE).then(function (c) { c.put(req, copy); });
        }
        return res;
      }).catch(function () {
        return caches.match(req, { ignoreSearch: false }).then(function (hit) {
          return hit || caches.match('./index.html');
        });
      })
    );
    return;
  }

  // Gambar dan aset statis same-origin: cache-first, lalu simpan hasil jaringan.
  e.respondWith(
    caches.match(req).then(function (hit) {
      if (hit) return hit;
      return fetch(req).then(function (res) {
        if (res && res.ok) {
          var copy = res.clone();
          caches.open(CACHE).then(function (c) { c.put(req, copy); });
        }
        return res;
      });
    })
  );
});

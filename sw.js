/**
 * 大富豪 PWA Service Worker (v1.1)
 * skipWaiting() / clients.claim() 対応・GAS通信はキャッシュ除外
 */

const CACHE_NAME = 'daifugo-pwa-v1.1';
const STATIC_ASSETS = [
  './',
  './index.html',
  './styles.css?v=1.1',
  './manifest.json',
  './js/config.js?v=1.1',
  './js/sound.js?v=1.1',
  './js/engine.js?v=1.1',
  './js/ai.js?v=1.1',
  './js/online.js?v=1.1',
  './js/app.js?v=1.1',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS)).catch(() => {})
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  // GAS通信・POSTリクエスト・別オリジンAPIはネットワーク直通
  if (req.method !== 'GET' || !req.url.startsWith(self.location.origin)) {
    return;
  }

  // ナビゲーション（HTML）はネットワーク優先、失敗時キャッシュ
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
          return res;
        })
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  // 静的アセットは Stale-While-Revalidate
  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(req)
        .then((res) => {
          if (res && res.status === 200) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => cached);
      return cached || networkFetch;
    })
  );
});

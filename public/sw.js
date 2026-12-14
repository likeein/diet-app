const CACHE = 'diet-v21';
const SHELL = ['/', '/app.js', '/calc.js', '/guides.js', '/ui.js', '/manifest.json', '/icon-180.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

// Network first so updates show up right away; cache only when offline.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match('/'))),
  );
});

// The server sends an empty push only when a meal is missing; pick the text from Korea time.
self.addEventListener('push', (e) => {
  const hour = (new Date().getUTCHours() + 9) % 24;
  const meal = hour < 16 ? '점심' : '저녁';
  e.waitUntil(
    self.registration.showNotification(`${meal} 기록이 아직 없어요`, {
      body: '사진 한 장이나 한 줄 메모로 남겨 주세요.',
      icon: '/icon-180.png',
      tag: 'meal-reminder',
    }),
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window' }).then((list) => (list[0] ? list[0].focus() : self.clients.openWindow('/'))),
  );
});

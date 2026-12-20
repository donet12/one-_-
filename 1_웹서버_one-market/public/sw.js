// ONE마켓 연동 — 폰 알림 서비스워커 (홈 화면 앱 알림)
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  e.waitUntil((async () => {
    let n = null;
    try { n = e.data ? e.data.json() : null; } catch {}
    const title = (n && n.title) || 'ONE마켓';
    const body = (n && n.body) || '새 알림이 있어요';
    const url = (n && n.url) || '/';
    await self.registration.showNotification(title, {
      body, icon: '/icon-192.png', badge: '/icon-192.png',
      tag: 'om-' + (n && n.at ? n.at : Date.now()), data: { url },
    });
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of list) { try { await c.focus(); return; } catch {} }
    await self.clients.openWindow(url);
  })());
});

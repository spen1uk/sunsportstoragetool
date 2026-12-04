// Service worker: installability + web push. No offline caching of customer data (privacy).
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});

self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = {}; }
  event.waitUntil(self.registration.showNotification(d.title || 'Relay', {
    body: d.body || '', tag: d.tag || undefined, renotify: !!d.tag, icon: '/icon.svg', badge: '/icon.svg', data: { conversationId: d.conversationId || null },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const id = event.notification.data && event.notification.data.conversationId;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = wins.find((w) => 'focus' in w);
    if (open) { await open.focus(); if (id) open.postMessage({ type: 'open-conversation', id }); return; }
    await self.clients.openWindow(id ? '/?c=' + encodeURIComponent(id) : '/');
  })());
});

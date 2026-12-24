const BUILD_HASH = '__BUILD_HASH__';
const CACHE_NAME = `payambar-${BUILD_HASH}`;

const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/favicon.svg',
  '/favicon.ico',
  '/favicon-96.png',
  '/favicon-192.png',
  '/favicon-512.png',
  '/favicon-maskable-192.png',
  '/favicon-maskable-512.png',
  '/apple-touch-icon.png',
  '/fonts/Dastkhat-Variable.woff2',
  /*__PRECACHE_ASSETS__*/
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await Promise.allSettled(
        PRECACHE_URLS.map(async (url) => {
          try {
            const response = await fetch(url, { cache: 'reload' });
            if (response.ok) {
              await cache.put(url, response);
            }
          } catch {
          }
        })
      );
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((names) => {
      return Promise.all(
        names
          .filter((name) => name !== CACHE_NAME)
          .map((name) => caches.delete(name))
      );
    })
  );
  self.clients.claim();
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          if (response && response.status === 200) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put('/', clone.clone()).catch(() => {});
              cache.put('/index.html', clone).catch(() => {});
            });
          }
          return response;
        })
        .catch(() => {
          return caches.match('/index.html').then((cached) => {
            return cached || caches.match('/') || Response.error();
          });
        })
    );
    return;
  }

  if (url.pathname.startsWith('/api/')) {
    return;
  }

  if (url.pathname === '/manifest.json') {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          if (response && response.status === 200) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone).catch(() => {}));
          }
          return response;
        })
        .catch(() => caches.match(event.request).then((cached) => cached || Response.error()))
    );
    return;
  }

  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(event.request);
      const networkPromise = fetch(event.request)
        .then((response) => {
          if (response && response.status === 200 && response.type !== 'error') {
            cache.put(event.request, response.clone()).catch(() => {});
          }
          return response;
        })
        .catch(() => {
          return cached || Response.error();
        });

      return cached || networkPromise;
    })
  );
});

self.addEventListener('push', (event) => {
  if (!event.data) return;

  let payload;
  try {
    payload = event.data.json();
  } catch {
    payload = { title: 'پیام جدید', body: event.data.text() || 'پیام جدید دارید' };
  }

  const isCall = payload.type === 'incoming_call';
  const isVideoCall = isCall && payload.call_type === 'video';
  const title = payload.title || (isCall ? (isVideoCall ? '📹 تماس تصویری ورودی' : '📞 تماس صوتی ورودی') : 'پیام جدید');
  const callerName = payload.caller_username || payload.body || (isVideoCall ? 'تماس تصویری' : 'تماس صوتی');

  const fallbackUrl = isCall
    ? `/?call_from=${payload.caller_id || ''}`
    : payload.sender_id
      ? `/chat/${payload.sender_id}`
      : '/';

  const options = {
    body: isCall ? `${isVideoCall ? 'تماس تصویری از طرف' : 'تماس از طرف'} ${callerName}` : (payload.body || 'پیام جدید دارید'),
    icon: '/favicon-192.png',
    badge: '/favicon-96.png',
    data: {
      url: payload.url || fallbackUrl,
      type: payload.type || 'message',
      caller_id: payload.caller_id,
      decline_token: payload.decline_token,
      sender_id: payload.sender_id,
      sender_username: payload.sender_username,
    },
    tag: isCall ? `call-${payload.caller_id || 'active'}` : `msg-${payload.sender_id || payload.sender_username || 'chat'}`,
    renotify: true,
    requireInteraction: isCall,
    vibrate: isCall ? [300, 200, 300, 200, 500, 200, 500] : [100, 50, 100],
    actions: isCall
      ? [
          { action: 'answer', title: '📞 پاسخ' },
          { action: 'decline', title: '✖ رد' },
        ]
      : [],
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const data = event.notification.data || {};
  const isCall = data.type === 'incoming_call';

  if (event.action === 'decline') {
    event.waitUntil(
      (async () => {
        if (data.decline_token) {
          await fetch('/api/calls/decline', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: data.decline_token }),
          }).catch(() => {});
        }
        const windowClients = await clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const client of windowClients) {
          if (client.url && client.url.startsWith(self.location.origin)) {
            client.postMessage({
              type: 'decline_call',
              caller_id: data.caller_id,
            });
          }
        }
      })()
    );
    return;
  }

  const isAnswerAction = event.action === 'answer';
  let rawUrl = data.url || '/';
  if (isAnswerAction) {
    rawUrl = rawUrl + (rawUrl.includes('?') ? '&' : '?') + 'auto_answer=1';
  }
  const targetUrl = new URL(rawUrl, self.location.origin).href;

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if (client.url && client.url.startsWith(self.location.origin) && 'focus' in client) {
          if (isCall) {
            if (isAnswerAction) {
              client.postMessage({
                type: 'auto_answer',
                caller_id: data.caller_id,
              });
            }
          } else if (data.sender_id) {
            client.postMessage({
              type: 'open_chat',
              user_id: data.sender_id,
            });
          }
          return client.focus();
        }
      }
      if (clients.openWindow) {
        return clients.openWindow(targetUrl);
      }
    })
  );
});

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      let newSub = event.newSubscription || null;
      if (!newSub) {
        const appServerKey = event.oldSubscription?.options?.applicationServerKey;
        if (appServerKey) {
          newSub = await self.registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: appServerKey,
          });
        }
      }
      if (!newSub) return;
      const subJSON = newSub.toJSON();
      const windowClients = await clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windowClients) {
        if (client.url && client.url.startsWith(self.location.origin)) {
          client.postMessage({
            type: 'push_subscription_changed',
            subscription: subJSON,
          });
        }
      }
    })().catch(() => {})
  );
});

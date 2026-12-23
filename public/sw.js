// Service worker du suivi de patrimoine : affiche les notifications push des
// alertes et ouvre /patrimoine au clic (ou l'appli mobile /app, page Conseils, si
// elle a déjà été ouverte sur cet appareil).
//
// Appli mobile (/app) seulement : ses fichiers (page, scripts, styles, police, logos) sont
// gardés sur l'appareil et servis tout de suite, sans attendre le réseau ; l'appli s'ouvre
// aussi hors ligne. À chaque ouverture, ils sont revérifiés en arrière-plan et remplacés d'un
// bloc s'ils ont changé (l'appli se recharge alors toute seule). Les lectures de l'API passent
// par le réseau, avec la dernière réponse connue en secours hors ligne. Le site /patrimoine
// n'est jamais servi depuis ce cache.

const SHELL = 'wealth-lens-app-shell-v1';
const API = 'wealth-lens-app-api-v1';
const APP = '/app';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil((async () => {
  await self.clients.claim();
  const cache = await caches.open(SHELL);
  if ((await cache.keys()).length) await refreshShell(true);
})()));

const isApp = (url) => {
  try {
    return new URL(url).pathname === APP;
  } catch {
    return false;
  }
};
const isCore = (url) => {
  try {
    const p = new URL(url).pathname;
    return p === APP || p.endsWith('.js') || p.endsWith('.css') || p.endsWith('.webmanifest');
  } catch {
    return false;
  }
};
const tell = async (message) => {
  for (const c of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) if (isApp(c.url)) c.postMessage(message);
};

async function sameBody(a, b) {
  const [ba, bb] = await Promise.all([a.clone().arrayBuffer(), b.clone().arrayBuffer()]);
  if (ba.byteLength !== bb.byteLength) return false;
  const va = new Uint8Array(ba);
  const vb = new Uint8Array(bb);
  for (let i = 0; i < va.length; i += 1) if (va[i] !== vb[i]) return false;
  return true;
}

async function addShell(urls) {
  const cache = await caches.open(SHELL);
  for (const u of [APP, ...urls]) {
    try {
      if (await cache.match(u)) continue;
      const res = await fetch(u, { cache: 'no-cache' });
      if (res.ok && !res.redirected) await cache.put(u, res);
    } catch {}
  }
}

let refreshing = null;
let refreshQueued = false;
let refreshForce = false;
async function runRefreshShell(force = false) {
  const cache = await caches.open(SHELL);
  const probe = await fetch(APP, { redirect: 'manual', cache: 'no-store' });
  // Session fermée : les réponses gardées pour le hors ligne ne servent plus.
  if (probe.type === 'opaqueredirect') {
    await caches.delete(API);
    return await tell({ type: 'auth' });
  }
  if (!probe.ok) return;
  const fresh = [];
  const gone = [];
  let changed = false;
  const keys = await cache.keys();
  for (let i = 0; i < keys.length; i += 8) {
    const batch = await Promise.all(keys.slice(i, i + 8).map(async (req) => {
      try {
        return [req, await fetch(req.url, { cache: 'no-store' })];
      } catch {
        return [req, null];
      }
    }));
    for (const [req, res] of batch) {
      const core = isCore(req.url);
      if (!res) {
        if (core) return;
        continue;
      }
      if (res.redirected) {
        if (core) return;
        continue;
      }
      if (res.status === 404 || res.status === 410) {
        gone.push(req);
        continue;
      }
      if (!res.ok) {
        if (core) return;
        continue;
      }
      const old = await cache.match(req);
      if (!old) changed = true;
      else {
        const oldEtag = old.headers.get('ETag');
        const newEtag = res.headers.get('ETag');
        if (oldEtag && newEtag) {
          if (oldEtag !== newEtag) changed = true;
        } else if (!(await sameBody(old, res))) {
          changed = true;
        }
      }
      fresh.push([req, res]);
    }
  }
  for (const req of gone) await cache.delete(req);
  if (!changed && !force) return;
  for (const [req, res] of fresh) await cache.put(req, res);
  if (changed) await tell({ type: 'updated' });
}

async function refreshShell(force = false) {
  if (force) refreshForce = true;
  if (refreshing) {
    refreshQueued = true;
    return refreshing;
  }
  refreshing = (async () => {
    try {
      do {
        const f = refreshForce;
        refreshQueued = false;
        refreshForce = false;
        await runRefreshShell(f);
      } while (refreshQueued);
    } catch {} finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

async function fromShell(event) {
  const cache = await caches.open(SHELL);
  const nav = event.request.mode === 'navigate';
  const hit = await cache.match(nav ? APP : event.request);
  if (hit) {
    if (nav) event.waitUntil(refreshShell());
    return hit;
  }
  const res = await fetch(event.request);
  if (res.ok && !res.redirected && res.type === 'basic') event.waitUntil(cache.put(nav ? APP : event.request, res.clone()));
  return res;
}

async function apiRead(event) {
  const cache = await caches.open(API);
  try {
    const res = await fetch(event.request);
    if (res.ok && res.type === 'basic') event.waitUntil(cache.put(event.request, res.clone()));
    if (res.status === 401) event.waitUntil(caches.delete(API));
    return res;
  } catch (e) {
    const hit = await cache.match(event.request);
    if (!hit) throw e;
    const headers = new Headers(hit.headers);
    headers.set('X-Patrimoine-Copie', '1');
    return new Response(hit.body, { status: hit.status, headers });
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname === '/sw.js') return;
  if (req.mode === 'navigate') {
    if (url.pathname === APP && !url.searchParams.has('reauth')) event.respondWith(fromShell(event));
    return;
  }
  event.respondWith(
    (async () => {
      const client = event.clientId ? await self.clients.get(event.clientId) : null;
      if (!client || !isApp(client.url)) return fetch(req);
      return url.pathname.startsWith('/api/') ? apiRead(event) : fromShell(event);
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'check') event.waitUntil(refreshShell());
  if (event.data?.type === 'logout') event.waitUntil(caches.delete(API));
  if (event.data?.type === 'purge-all') event.waitUntil(Promise.all([caches.delete(SHELL), caches.delete(API)]));
  if (event.data?.type === 'shell' && Array.isArray(event.data.urls)) event.waitUntil(addShell(event.data.urls.filter((u) => typeof u === 'string' && u.startsWith('/') && !u.startsWith('/api/')).slice(0, 200)));
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(
    self.registration.showNotification(data.title || 'Wealth Lens', {
      body: data.body || '',
      tag: data.tag,
      renotify: !!data.tag,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      data: { url: data.url || '/#alertes', appUrl: data.appUrl || '/app#conseils' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const app = await caches.match('/__patrimoine-app').catch(() => null);
      const path = app ? '/app' : '/';
      const url = new URL(app ? event.notification.data?.appUrl || '/app#conseils' : event.notification.data?.url || '/', self.location.origin).href;
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const page = wins.find((w) => new URL(w.url).pathname === path);
      if (page) {
        await page.focus();
        return page.navigate(url).catch(() => {});
      }
      return self.clients.openWindow(url);
    })(),
  );
});

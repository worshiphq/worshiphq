/* WorshipHQ service worker — app-shell + runtime caching for fast, offline-friendly use.
   Internet in Ghana is often intermittent, so we cache aggressively and fall back
   gracefully when offline. Data records are cached in IndexedDB by the app itself
   (see src/lib/offline) — this SW handles the shell, assets and navigation. */

// v2: pages are now requested by the browser itself (navigation preload) instead of re-fetched here. The re-fetch could drop
// the sign-in cookie when a link from an email or SMS opened the installed app, which signed people out.
const VERSION = "worshiphq-v2";
const SHELL_CACHE = `${VERSION}-shell`;
const RUNTIME_CACHE = `${VERSION}-runtime`;

const SHELL_ASSETS = ["/", "/app", "/offline", "/icon.svg", "/manifest.webmanifest"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL_ASSETS).catch(() => {})),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))),
      )
      // Let the browser start each page request itself, in parallel with this worker starting up.
      .then(() => (self.registration.navigationPreload ? self.registration.navigationPreload.enable().catch(() => {}) : undefined))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // let cross-origin (e.g. Unsplash) hit network

  // Navigations: network-first, fall back to cache, then offline page.
  // The page request is the BROWSER's own (event.preloadResponse), so it carries the sign-in cookie exactly like a normal
  // visit, including when the app is opened from a link in an email, SMS or chat. We only re-fetch ourselves when the
  // browser did not start one.
  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const res = (await event.preloadResponse) || (await fetch(request));
          // Keep a copy for offline use, but never a redirect or an error page.
          if (res && res.ok && res.type === "basic") {
            const copy = res.clone();
            caches.open(RUNTIME_CACHE).then((c) => c.put(request, copy));
          }
          return res;
        } catch {
          return (await caches.match(request)) || (await caches.match("/offline"));
        }
      })(),
    );
    return;
  }

  // Static assets: stale-while-revalidate.
  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((res) => {
          const copy = res.clone();
          caches.open(RUNTIME_CACHE).then((c) => c.put(request, copy));
          return res;
        })
        .catch(() => cached);
      return cached || network;
    }),
  );
});

// Allow the page to trigger an immediate activation after an update.
self.addEventListener("message", (e) => {
  if (e.data === "SKIP_WAITING") self.skipWaiting();
});

// ── Alerts ──────────────────────────────────────────────────────────────────
// Every message MUST show something: Safari switches alerts off for a site that stays silent.
self.addEventListener("push", (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { /* show the plain version below */ }
  event.waitUntil(
    (async () => {
      const tag = d.tag || "worshiphq";
      let body = d.body || "Something new is waiting for you.";
      let count = 1;
      let again = true;
      let at = Date.now();
      try {
        // Alerts about the same thing share one line ("and 3 more") instead of filling the screen.
        const [old] = await self.registration.getNotifications({ tag });
        if (old) {
          count = ((old.data && old.data.count) || 1) + 1;
          body = `${body}\nand ${count - 1} more`;
          const last = (old.data && old.data.at) || 0;
          again = Date.now() - last > 60000; // a rush of sign-ups buzzes once a minute, not every time
          if (!again) at = last;
        }
      } catch { /* some browsers cannot list them */ }
      await self.registration.showNotification(d.title || "WorshipHQ", {
        body, tag, renotify: again, icon: "/icon.png",
        data: { url: d.url || "/app", count, at },
      });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || "/app", self.location.origin);
  if (url.origin !== self.location.origin) return;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const open = windows.find((w) => new URL(w.url).pathname.startsWith("/app"));
      if (open) {
        try { await open.focus(); await open.navigate(url.href); return; } catch { /* open a new one instead */ }
      }
      await self.clients.openWindow(url.href);
    })(),
  );
});

// The browser sometimes replaces its push address by itself: save the new one so alerts never go quiet.
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      const key = event.oldSubscription && event.oldSubscription.options && event.oldSubscription.options.applicationServerKey;
      const sub = event.newSubscription || (key ? await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }) : null);
      if (sub) await fetch("/api/push", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(sub) });
    })().catch(() => {}),
  );
});

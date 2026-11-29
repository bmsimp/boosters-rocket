/*
  Boosters Rocket's service worker. It does one thing: when a page can't be loaded because there is no connection, it
  shows /offline.html instead of the browser's error screen.

  The privacy rule this file keeps: NOTHING FROM THE APP IS EVER STORED HERE. Not a page, not the data a page loads
  as you move around, not an API answer, not a script. Every one of those can hold a family's name or balance, and a
  cache outlives a sign-out. The only thing stored is /offline.html, which is the same for every club and every person.
  tests/e2e/pwa.spec.ts signs a parent in, browses, and checks that this is all the caches hold.

  Since 2026-11-29 (docs/superpowers/specs/2026-11-29-native-apps-design.md) it also shows a push: the push handler
  draws the notification the portal sent (a short line and the club's name, never a family's data), and a press on it
  opens the portal page it names. Neither stores anything: no cache, no page, no data.

  Because nothing from the app is stored, there is no old copy of the app for a new worker to disagree with, so a new
  worker takes over at once (skipWaiting, clients.claim).
*/
const CACHE = "br-offline-v1";
const OFFLINE_URL = "/offline.html";

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    // Fetched fresh, and refused if it is a redirect or an error: a redirect would store some other page under this name.
    const response = await fetch(new Request(OFFLINE_URL, { cache: "reload", redirect: "error" }));
    if (!response.ok) throw new Error("offline page not available: " + response.status);
    const cache = await caches.open(CACHE);
    await cache.put(OFFLINE_URL, response);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    // Anything else in this site's caches was left by an older worker: remove it.
    for (const name of await caches.keys()) if (name !== CACHE) await caches.delete(name);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  // Only the loading of a whole page. Everything else is not touched: with no respondWith, the browser makes the
  // request itself, exactly as if this worker were not here.
  if (event.request.mode !== "navigate") return;
  event.respondWith((async () => {
    try {
      return await fetch(event.request);
    } catch {
      const offline = await caches.match(OFFLINE_URL);
      return offline || Response.error();
    }
  })());
});

// A push from the portal: { title, body, url, tag }. Shown as it came, and only a path on this site is kept to open;
// anything else opens the portal's home. Nothing is stored.
const PUSH_PATH = /^\/([A-Za-z0-9_-][A-Za-z0-9/_-]{0,199})?$/;
self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = {}; }
  const title = typeof data.title === "string" && data.title ? data.title.slice(0, 80) : "Your club";
  const body = typeof data.body === "string" ? data.body.slice(0, 200) : "";
  const url = typeof data.url === "string" && PUSH_PATH.test(data.url) ? data.url : "/";
  const tag = typeof data.tag === "string" ? data.tag.slice(0, 64) : undefined;
  event.waitUntil(self.registration.showNotification(title, { body, tag, icon: "/icons/icon-192.png", data: { url } }));
});

// A press on a notification: the portal's page it names, in a parent window of the portal this worker controls that is
// open already (never a staff page's), or else in a new one.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const path = event.notification.data && typeof event.notification.data.url === "string" && PUSH_PATH.test(event.notification.data.url)
    ? event.notification.data.url : "/";
  const target = new URL(path, self.location.origin).href;
  event.waitUntil((async () => {
    for (const client of await self.clients.matchAll({ type: "window" })) {
      const at = new URL(client.url);
      if (at.origin !== self.location.origin || at.pathname.startsWith("/staff") || !("navigate" in client)) continue;
      try {
        const opened = await client.navigate(target);
        if (opened) { await opened.focus(); return; }
      } catch { /* this window can't be sent there: a new one is opened instead */ }
    }
    await self.clients.openWindow(target);
  })());
});

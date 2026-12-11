/* Book of Shadows service worker.
   App shell and images: cache first.
   Catalog API GETs (volumes, search, facets, today): stale while revalidate.
   Entry GETs (/api/entries/*) embed the caller's personal layer, so they are
   network first like the personal layer (cache is only the offline fallback);
   stale-while-revalidate showed one-beat-stale notes/favorites after a change.
   Personal layer (/api/me/*): network first, never cache writes, GETs fall back to cache.
   Offline navigation fallback: serve the cached shell with an offline notice.
   The client snapshot layer in app.js (SNAPSHOT_VERSION) is versioned
   alongside this worker: bump both together when payload shapes change. */
var VERSION = "bos-v3";
var SHELL_CACHE = VERSION + "-shell";
var CATALOG_CACHE = VERSION + "-catalog";
var PERSONAL_CACHE = VERSION + "-personal";
var SHELL_URLS = ["/", "/index.html", "/styles.css", "/app.js", "/manifest.webmanifest", "/icons/icon.svg", "/icons/icon-192.png", "/icons/icon-512.png"];

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(function (cache) {
      return cache.addAll(SHELL_URLS.map(function (u) { return new Request(u, { cache: "reload" }); })).catch(function () {
        return cache.addAll(["/", "/index.html", "/styles.css", "/app.js", "/manifest.webmanifest", "/icons/icon.svg"]);
      });
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        if (k.indexOf(VERSION) !== 0) return caches.delete(k);
        return null;
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

function isCatalogApi(url) {
  return url.pathname.indexOf("/api/") === 0 && url.pathname.indexOf("/api/me/") !== 0;
}
function isPersonalApi(url) {
  return url.pathname.indexOf("/api/me/") === 0;
}
function isEntryApi(url) {
  return url.pathname.indexOf("/api/entries/") === 0;
}

self.addEventListener("fetch", function (event) {
  var req = event.request;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req).then(function (res) {
        var copy = res.clone();
        caches.open(SHELL_CACHE).then(function (c) { c.put("/index.html", copy); });
        return res;
      }).catch(function () {
        return caches.match("/index.html").then(function (shell) {
          if (shell) return shell;
          return new Response("<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Offline</title></head><body><main><h1>You are offline</h1><p>The Book of Shadows could not be opened just now. Pages you have already read are saved on this device. Reconnect and try again.</p></main></body></html>", { headers: { "Content-Type": "text/html; charset=utf-8" } });
        });
      })
    );
    return;
  }

  if (req.method !== "GET") return;

  if (isPersonalApi(url) || isEntryApi(url)) {
    event.respondWith(
      fetch(req).then(function (res) {
        if (res.ok) { var copy = res.clone(); caches.open(PERSONAL_CACHE).then(function (c) { c.put(req, copy); }); }
        return res;
      }).catch(function () { return caches.match(req); })
    );
    return;
  }

  if (isCatalogApi(url) || url.pathname.indexOf("/api/img/") === 0) {
    event.respondWith(
      caches.match(req).then(function (cached) {
        var network = fetch(req).then(function (res) {
          if (res.ok) { var copy = res.clone(); caches.open(CATALOG_CACHE).then(function (c) { c.put(req, copy); }); }
          return res;
        }).catch(function () { return cached; });
        return cached || network;
      })
    );
    return;
  }

  /* Static assets: cache first. */
  event.respondWith(
    caches.match(req).then(function (cached) {
      if (cached) return cached;
      return fetch(req).then(function (res) {
        if (res.ok) { var copy = res.clone(); caches.open(SHELL_CACHE).then(function (c) { c.put(req, copy); }); }
        return res;
      });
    })
  );
});

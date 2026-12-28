// Service Worker para PWA auto-actualizable en Android.
// - Navegaciones (HTML): network-first con fallback a caché.
// - Estáticos propios: stale-while-revalidate (arranque rápido + actualización en segundo plano).
// - La caché se normaliza sin query string (?v=NN) para que el precache y el runtime coincidan.
const CACHE_NAME = "daw2-tracker-v93";
const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./sync_reader.html",
  "./src/css/base.css",
  "./src/css/views.css",
  "./src/css/quiz.css",
  "./src/css/activities.css",
  "./src/css/auto.css",
  "./src/css/layout.css",
  "./src/css/components.css",
  "./src/css/design-system.css",
  "./src/css/effects.css",
  "./data.js",
  "./src/js/files_index.js",
  "./src/js/auto_status.js",
  "./src/js/sync.js",
  "./src/js/auto_ui.js",
  "./src/js/sync_reader.js",
  "./src/js/quiz_logic.js",
  "./src/js/quiz.js",
  "./src/js/activities.js",
  "./src/js/app_logic.js",
  "./src/js/app.js",
  "./src/js/effects.js",
  "./manifest.webmanifest",
  "./assets/images/prometeo-192.png",
  "./assets/images/prometeo-512.png",
  "./assets/images/prometeo-maskable-512.png",
  "./assets/images/prometeo-apple.png",
];
const OFFLINE_BODY = "Sin conexión";
const OFFLINE_HEADERS = { "Content-Type": "text/plain; charset=utf-8" };

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

function cacheKeyFor(url) {
  return new Request(url.origin + url.pathname);
}

function isBypassed(url) {
  return (
    url.hostname === "api.github.com" ||
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/vault")
  );
}

function isNavigation(req, url) {
  return (
    req.mode === "navigate" ||
    url.pathname === "/" ||
    url.pathname.endsWith("/") ||
    /\/(index|sync_reader)\.html$/.test(url.pathname)
  );
}

async function networkFirst(req, key) {
  try {
    const res = await fetch(req, { cache: "no-cache" });
    if (res && res.ok) {
      const cache = await caches.open(CACHE_NAME);
      cache.put(key, res.clone()).catch(() => {});
    }
    return res;
  } catch {
    const cached = await caches.match(key);
    if (cached) return cached;
    return new Response(OFFLINE_BODY, { status: 503, headers: OFFLINE_HEADERS });
  }
}

function staleWhileRevalidate(req, key) {
  const networkPromise = fetch(req, { cache: "no-cache" }).then((res) => {
    if (res && res.ok) {
      caches.open(CACHE_NAME)
        .then((cache) => cache.put(key, res.clone()))
        .catch(() => {});
    }
    return res;
  });
  const responsePromise = caches.open(CACHE_NAME)
    .then((cache) => cache.match(key))
    .then((cached) => {
      if (cached) return cached;
      return networkPromise.catch(() =>
        new Response(OFFLINE_BODY, { status: 503, headers: OFFLINE_HEADERS })
      );
    });
  return { responsePromise, networkPromise };
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // Cross-origin (GitHub API, etc.), bridge API and vault media/viewer routes: network only.
  if (url.origin !== self.location.origin || req.headers.has("range") || isBypassed(url)) return;
  const key = cacheKeyFor(url);
  if (isNavigation(req, url) || /\.(js|css)$/.test(url.pathname)) {
    event.respondWith(networkFirst(req, key));
  } else {
    const { responsePromise, networkPromise } = staleWhileRevalidate(req, key);
    event.waitUntil(networkPromise.catch(() => {}));
    event.respondWith(responsePromise);
  }
});

// Service Worker (Network-First + ETag revalidation) para PWA auto-actualizable en Android
const CACHE_NAME = "daw2-tracker-v66";
const ASSETS = [
  "./",
  "./index.html",
  "./sync_reader.html",
  "./styles.css",
  "./data.js",
  "./files_index.js",
  "./auto_status.js",
  "./quiz_daw2_bank.js",
  "./quiz_exalumno_bank.js",
  "./activities_bank.js",
  "./sync.js",
  "./auto_ui.js",
  "./sync_reader.js",
  "./quiz.js",
  "./activities.js",
  "./app.js",
  "./manifest.webmanifest",
  "./daw-w3d-192.png",
  "./daw-w3d-512.png",
  "./daw-w3d-maskable-512.png",
  "./daw-w3d-apple.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).catch(() => {})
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

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // Never cache GitHub API, local bridge API, or vault media/viewer routes
  if (
    url.hostname === "api.github.com" ||
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/vault")
  ) return;

  event.respondWith(
    fetch(req, { cache: "no-cache" })
      .then((res) => {
        if (res && res.ok && url.origin === self.location.origin) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});

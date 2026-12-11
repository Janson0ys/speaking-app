// Keeps the app shell on the device so it opens without the hosting site.
// Model requests go to other origins and are never touched here.
const CACHE = "shell-__BUILD__";
// The runtime shared by the voice and listening engines (about 20 MB) is kept apart so an app update does not fetch it again.
const ENGINE = "engine-__ENGINE__";
const FILES = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./voice-worker.js",
  "./listen-worker.js",
  "./record-worklet.js",
  "./manifest.webmanifest",
  "./icons/icon-180.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)).then(() => self.skipWaiting()));
});

// Only this file's own older caches are removed: the downloaded voice model lives in caches made
// by the voice library, and must survive an update.
self.addEventListener("activate", (event) => {
  const stale = (key) => (key.startsWith("shell-") && key !== CACHE) || (key.startsWith("engine-") && key !== ENGINE);
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter(stale).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

async function engineFile(request) {
  const cache = await caches.open(ENGINE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone());
  return response;
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname.includes("/ort/")) return event.respondWith(engineFile(event.request));
  event.respondWith(caches.match(event.request, { ignoreSearch: true }).then((hit) => hit || fetch(event.request)));
});

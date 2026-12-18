const prefix = "vizir-" + self.registration.scope + "-";
const nameV = prefix + "2.1.0";
const files = [
  "./",
  "index.html",
  "manifest.webmanifest",
  "style.css",
  "scene.svg",
  "link.mjs",
  "app.mjs",
  "peer.mjs",
  "ui.mjs",
  "vendor/qrcode.js",
  "vendor/jsQR.js",
  "icons/mark.svg",
  "icons/180.png",
  "icons/192.png",
  "icons/512.png",
];
self.addEventListener("install", (e) =>
  e.waitUntil(
    caches
      .open(nameV)
      .then((cache) =>
        cache.addAll(files.map((f) => new Request(f, { cache: "reload" }))),
      ),
  ),
);
self.addEventListener("activate", (e) =>
  e.waitUntil(
    (async () => {
      for (const key of await caches.keys())
        if (key.startsWith(prefix) && key !== nameV) await caches.delete(key);
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener("fetch", (e) => {
  if (
    e.request.method !== "GET" ||
    !e.request.url.startsWith(self.registration.scope)
  )
    return;
  e.respondWith(
    caches
      .open(nameV)
      .then(
        async (cache) =>
          (await cache.match(e.request, { ignoreSearch: true })) ||
          fetch(e.request),
      ),
  );
});

// A user opening the update link can activate a fully cached release
// without closing every old iOS tab. Normal upgrades wait for idle clients.
self.addEventListener("message", (event) => {
  if (event.data === "vizir:activate") event.waitUntil(self.skipWaiting());
  if (event.data === "vizir:version")
    event.ports[0]?.postMessage(nameV.slice(prefix.length));
});

const prefix = "vizir-" + self.registration.scope + "-";
const nameV = prefix + "2.2.0";
const integrity = {
  "./": "sha256-exKzL/lCw/j2OmlrGZ2qpb1Klfbk1exQJ60a4zOg3Qo=",
  "index.html": "sha256-exKzL/lCw/j2OmlrGZ2qpb1Klfbk1exQJ60a4zOg3Qo=",
  "manifest.webmanifest": "sha256-428j14VgUKVgUQtv2U8fxNL2y2n8Q1xuZ8WQui1vHXo=",
  "style.css": "sha256-Y8W1uHtwkERNGvcfDjLPrC7NNCfy/ws21sxrY9cMlNo=",
  "scene.svg": "sha256-/CWGQMeoc71ipRl/yMtpIhbS4gC7ONTXl1ieGQ6UcVk=",
  "link.mjs": "sha256-uFhbLIF6nFL8wT05CKtsNZcOp3UUqBwMHdHh916p+88=",
  "app.mjs": "sha256-xVWzxYbMYPoJKW/z6GhULhrMjIY6wa64LtXdsiWtiJY=",
  "peer.mjs": "sha256-NAnpaNyJTngeqt19WB3W2+E+ZRQTEc1sLH+RrDTXwO4=",
  "ui.mjs": "sha256-XyJUyHbTSRRQsCF988In93o0iUAwIB212I0cB9PHgNs=",
  "vendor/qrcode.js": "sha256-GK45n4EYK8nekW6cd7GV3yDMWNby1VpisIWimfG/F4A=",
  "vendor/jsQR.js": "sha256-vEDIoVGWI2sjFNsIVvcsoLSZgM1UE7jIUqc0n1/uCFk=",
  "icons/mark.svg": "sha256-hbHY8nDwwlih1yNkbSguehKBGbhc7jx7C9gT2A9DI5M=",
  "icons/180.png": "sha256-o1FSb3Uau7ez2dtvae641alzvNT2mNnHT8O+AB5IPmU=",
  "icons/192.png": "sha256-RlysoJsAvUkdjsI80ngla5Ti513U35GFOVug/RuPbVM=",
  "icons/512.png": "sha256-SGiPvBepJbHQS1cB9Xg6V18ecpsPFjGjfaQf/lPmR50="
};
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
        cache.addAll(
          files.map(
            (f) =>
              new Request(f + "?build=" + nameV.slice(prefix.length), {
                cache: "reload",
                integrity: integrity[f],
              }),
          ),
        ),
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

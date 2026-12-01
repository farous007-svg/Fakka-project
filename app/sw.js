/* Offline shell for Ba2y. Only same-origin files are cached: Firebase traffic
 * (live database connections) always goes straight to the network. */
const CACHE = "ba2y-v3";
const SHELL = [
  "./", "index.html", "app.css", "app.js", "strings.js", "vendor-qr.js", "manifest.webmanifest", "icons/icon.svg", "logos/food-bank.svg", "logos/57357.svg",
  "../assets/base.css", "../assets/i18n.js", "../firebase-config.js",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
        return res;
      })
      .catch(() => caches.match(e.request))
  );
});

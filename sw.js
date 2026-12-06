/* Sopralluoghi — service worker: tiene il programma in memoria per l'uso offline.
   Nessun dato passa di qui: sopralluoghi, foto e piante stanno in IndexedDB. */
const VERSIONE = "sopralluoghi-1.0f";
const FILE = ["./", "index.html", "style.css", "app.js", "manifest.webmanifest",
  "lib/jszip.min.js", "lib/jspdf.umd.min.js", "icone/icona-192.png", "icone/icona-512.png"];
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSIONE).then((c) => c.addAll(FILE)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((x) => x !== VERSIONE).map((x) => caches.delete(x))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((r) => r || fetch(e.request)));
});

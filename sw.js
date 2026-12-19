const CACHE = "qingruxu-v38.0";
const FILES = [
  "./",
  "./index.html",
  "./manifest.webmanifest?v=38.0",
  "./assets/icon.svg",
  "./styles.css?v=38.0",
  "./upgrades.css?v=38.0",
  "./design.css?v=38.0",
  "./ask.css?v=38.0",
  "./journal.css?v=38.0",
  "./narration.css?v=38.0",
  "./reader-tools.css?v=38.0",
  "./online-source.js?v=38.0",
  "./library-storage.js?v=38.0",
  "./app-upgrades.js?v=38.0",
  "./recall.js?v=38.0",
  "./ask.js?v=38.0",
  "./journal.js?v=38.0",
  "./narration.js?v=38.0",
  "./reader-tools.js?v=38.0",
  "./app.js?v=38.0"
];

// Only serve assets from one complete shell. Do not mix an updated index
// with the previous release if the next install is interrupted.
const home = new URL("./", self.location.href);
const shell = new Set(FILES.map(path => new URL(path, home).href));
self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(FILES.map(path => new Request(new URL(path, home), {cache:"reload"})));
    const index = await cache.match("./index.html");
    if (!index || !(await index.text()).includes('src="app.js?v=38.0"')) {
      throw new Error("Reader update is not ready");
    }
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    for (const key of keys) {
      if (key !== CACHE && /^qingruxu-v[0-9.]+$/.test(key)) {
        const old = await caches.open(key);
        if (await old.match("./index.html")) await caches.delete(key);
      }
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== home.origin) return;
  const navigation = req.mode === "navigate" &&
    (url.pathname === home.pathname || url.pathname === home.pathname + "index.html");
  if (!navigation && !shell.has(url.href)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(navigation ? "./index.html" : req);
    return cached || fetch(req);
  })());
});

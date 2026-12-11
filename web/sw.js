// Service worker: guarda l'app al dispositiu perquè s'obri sense connexió.
// Les partitures no passen per aquí: es desen a IndexedDB. Les crides a Dropbox no es toquen mai.
// La publicació automàtica substitueix 151 pel número de compilació, i així cada versió nova es baixa sencera.

const VERSIO = "151";
const CACHE = "ensolfa-web-" + VERSIO;
const SHELL = [
  "./",
  "index.html",
  "app.css",
  "manifest.webmanifest",
  "js/app.js",
  "js/audio.js",
  "js/crypto.js",
  "js/db.js",
  "js/server.js",
  "js/group.js",
  "js/secrets.js",
  "js/viewer.js",
  "js/news.js",
  "icons/logo.png",
  "icons/icona-180.png",
  "icons/icona-192.png",
  "icons/icona-512.png",
  "vendor/pdfjs/pdf.min.mjs",
  "vendor/pdfjs/pdf.worker.min.mjs",
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: "reload" }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("ensolfa-web-") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;
  // Només els fitxers de l'app (aquesta carpeta); la resta del web (ajuda, APK) va per la xarxa.
  const scope = new URL("./", self.registration.scope).pathname;
  if (!url.pathname.startsWith(scope)) return;
  e.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const hit = await cache.match(e.request, { ignoreSearch: true });
      if (hit) return hit;
      try {
        const res = await fetch(e.request);
        // Les fonts de pdf.js es guarden la primera vegada que calen.
        if (res.ok && url.pathname.includes("/vendor/")) cache.put(e.request, res.clone());
        return res;
      } catch (err) {
        if (e.request.mode === "navigate") return cache.match("index.html");
        throw err;
      }
    }),
  );
});

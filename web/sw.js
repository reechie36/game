/**
 * Offline support. tools/build.mjs fills in the two placeholders below; the
 * dev server never registers this file, so local changes always show up.
 *
 * The whole game is cached per version. Music is large, so each track is
 * cached only once it has been played.
 */

const VERSION = "__VERSION__";
const PRECACHE = "__PRECACHE__";
const APP_CACHE = `shuffall-app-${VERSION}`;
const MUSIC_CACHE = "shuffall-music-v1"; // also named in src/config.js

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(APP_CACHE).then((cache) =>
      // Skip the browser's HTTP cache, which may still hold the last version
      cache.addAll(PRECACHE.map((url) => new Request(url, { cache: "no-cache" })))
    )
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((names) =>
      Promise.all(
        names
          .filter((name) => name.startsWith("shuffall-app-") && name !== APP_CACHE)
          .map((name) => caches.delete(name))
      )
    )
  );
});

// Sent when the player accepts an update from the menu
self.addEventListener("message", (event) => {
  if (event.data === "activate-update") self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || !url.href.startsWith(self.registration.scope)) return;

  if (url.pathname.endsWith(".m4a")) {
    event.respondWith(serveMusic(event, url.origin + url.pathname));
  } else if (request.mode === "navigate") {
    event.respondWith(fromCache("index.html", request));
  } else {
    event.respondWith(fromCache(request, request));
  }
});

async function fromCache(key, request) {
  const cache = await caches.open(APP_CACHE);
  return (await cache.match(key)) || fetch(request);
}

// -- music -------------------------------------------------------------------

const downloads = new Map(); // track URL -> promise of the finished download

/** Media players ask for byte ranges, and Safari insists on a 206 answer. */
async function serveMusic(event, url) {
  const range = /^bytes=(\d+)-(\d*)$/.exec(event.request.headers.get("range") || "bytes=0-");
  if (!range) return fetch(event.request);
  const start = Number(range[1]);
  const end = range[2] ? Number(range[2]) : null;

  const cache = await caches.open(MUSIC_CACHE);
  const cached = await cache.match(url);
  if (cached) return slice(await cached.blob(), start, end);
  if (downloads.has(url)) {
    const blob = await downloads.get(url);
    return blob ? slice(blob, start, end) : fetch(event.request);
  }

  const response = await fetch(url);
  if (response.status !== 200) return response;
  const copy = response.clone();
  const download = copy
    .blob()
    .then(async (blob) => {
      await cache
        .put(url, new Response(blob, { headers: { "Content-Type": "audio/mp4" } }))
        .catch(() => {}); // storage full: keep playing, just not offline
      return blob;
    })
    .catch(() => null)
    .finally(() => downloads.delete(url));
  downloads.set(url, download);
  event.waitUntil(download);

  // Start playing while the rest is still downloading
  const size = Number(response.headers.get("Content-Length"));
  if (start === 0 && end === null && size) return partial(response.body, 0, size - 1, size);
  const blob = await download;
  return blob ? slice(blob, start, end) : Response.error();
}

function slice(blob, start, end) {
  const last = Math.min(end ?? blob.size - 1, blob.size - 1);
  if (start > last) {
    return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${blob.size}` } });
  }
  return partial(blob.slice(start, last + 1), start, last, blob.size);
}

function partial(body, start, last, size) {
  return new Response(body, {
    status: 206,
    headers: {
      "Content-Type": "audio/mp4",
      "Content-Length": String(last - start + 1),
      "Content-Range": `bytes ${start}-${last}/${size}`,
      "Accept-Ranges": "bytes",
    },
  });
}

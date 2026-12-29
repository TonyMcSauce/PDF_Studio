/* PDF Studio service worker
   Everything the app needs is saved on the first visit and answered from there,
   so the app opens at once on a weak signal and every in-browser tool keeps
   working offline. The network is only used for a file that is not saved.
   Files therefore change only with the version: bump js/version.js for every release.
   Server-backed tools (Protect and the Office conversions) still need a connection.
   The HEIC decoder (js/heic-worker.js and vendor/libheif/) is not precached,
   so visitors who never open a HEIC photo do not download it. It is cached
   the first time it is used and works offline from then on. */
importScripts('./js/version.js');
const CACHE = 'pdfstudio-v' + self.APP_VERSION;
const SHELL = [
  './', './index.html', './style.css', './favicon.svg', './manifest.webmanifest',
  './icon-192.png', './icon-512.png', './icon-maskable-512.png', './apple-touch-icon.png', './favicon.ico', './favicon-32.png', './favicon-96.png',
  './js/version.js', './js/update.js', './js/news.js', './js/sheet.js', './js/theme-init.js', './js/core.js', './js/carry.js', './js/nav.js', './js/shell.js', './js/finder.js', './js/assemble.js', './js/annotate.js', './js/text.js', './js/watermark.js',
  './js/pagenumbers.js', './js/redact.js', './js/sigpicture.js', './js/signature.js', './js/image.js', './js/croppdf.js', './js/txttopdf.js', './js/workspace.js', './js/workspace-zoom.js', './js/workspace-table.js', './js/workspace-whole.js', './js/workspace-keep.js', './js/workspace-dock.js', './js/server-client.js', './js/workspace-server.js', './js/server.js', './js/init.js',
  './js/imagekit.js', './js/photo.js', './js/pdftoimages.js',
  './vendor/pdfjs/pdf.min.js', './vendor/pdfjs/pdf.worker.min.js', './vendor/pdf-lib/pdf-lib.min.js',
  './vendor/sortable/Sortable.min.js',
  './vendor/fontawesome/css/all.min.css',
  './vendor/fontawesome/webfonts/fa-solid-900.woff2', './vendor/fontawesome/webfonts/fa-regular-400.woff2',
  './vendor/fonts/fonts.css',
  './vendor/fonts/instrument-serif-latin-400-normal.woff2', './vendor/fonts/instrument-serif-latin-400-italic.woff2',
  './vendor/fonts/bricolage-grotesque-latin-wght-normal.woff2',
  './vendor/fonts/ibm-plex-mono-latin-400-normal.woff2', './vendor/fonts/ibm-plex-mono-latin-500-normal.woff2',
  './vendor/fonts/ibm-plex-mono-latin-600-normal.woff2',
];

// A fresh copy: a browser refuses a page answered with a redirected response, and hosts often redirect /index.html to /
const plain = async res => new Response(await res.blob(), { status: res.status, statusText: res.statusText, headers: res.headers });

/* Saves one complete version, straight from the server and not the browser's HTTP cache. The version is read once
   more at the end, so a release that lands halfway is never saved as a mix. The browser then tries again later. */
async function save() {
  const get = async url => {
    const res = await fetch(new Request(url, { cache: 'reload' }));
    if (!res.ok) throw new Error(url + ' answered ' + res.status);
    return plain(res);
  };
  const files = await Promise.all(SHELL.map(get));
  const live = (await (await get('./js/version.js')).text()).match(/APP_VERSION\s*=\s*(\d+)/);
  if (!live || +live[1] !== self.APP_VERSION) throw new Error('The version changed while saving');
  const cache = await caches.open(CACHE);
  await Promise.all(SHELL.map((url, i) => cache.put(url, files[i])));
}

// A new version waits until the person agrees (see js/update.js), so it never swaps files under an open editor.
self.addEventListener('install', e => e.waitUntil(save()));
self.addEventListener('message', e => {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Only this version's cache: the next version's files sit beside it while an update waits
async function saved(req, isPage) {
  const cache = await caches.open(CACHE);
  const hit = isPage ? await cache.match('./') || await cache.match('./index.html') : await cache.match(req, { ignoreVary: true });
  return hit && hit.redirected ? plain(hit) : hit;
}

async function answer(e, isPage) {
  const req = e.request;
  try {
    const hit = await saved(req, isPage);
    if (hit) return hit;
  } catch (err) { /* a cache that cannot be read must never stop the app from opening */ }
  const res = await fetch(req);
  if (res.status === 200 && !res.redirected) {
    const copy = res.clone();
    e.waitUntil(caches.open(CACHE).then(c => c.put(isPage ? './' : req, copy)).catch(() => {}));   // storage may be full
  }
  return res;
}

const HOME = new URL('./', self.location).pathname;
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;   // never touch the conversion server
  if (req.cache === 'no-store') return;                                      // js/update.js asks the server for the newest version
  const opening = req.mode === 'navigate', isPage = opening && (url.pathname === HOME || url.pathname === HOME + 'index.html');
  // Offline at an address that is not saved, a visitor is sent to the app. A missing script, style or image just fails.
  e.respondWith(answer(e, isPage).catch(err => { if (opening && !isPage) return Response.redirect(HOME); throw err; }));
});

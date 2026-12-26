// The service worker against a server that behaves like a real host on a weak signal: it can be slow, go silent,
// redirect /index.html to / and publish a new version. Browser throttling does not slow a worker's own requests.
const { test, expect } = require('@playwright/test');
const http = require('http');
const fs = require('fs');
const path = require('path');

test.use({ serviceWorkers: 'allow' });

const ROOT = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f));
// SW_FILE runs these tests against another worker, to prove they can fail or to compare load times
const SW = fs.readFileSync(process.env.SW_FILE || path.join(ROOT, 'sw.js'));
const OLD_SW = fs.readFileSync(path.join(__dirname, 'fixtures', 'sw-network-first.js'));
const V = +read('js/version.js').toString().match(/APP_VERSION = (\d+)/)[1];
const BASE = '/PDF_Studio/';
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', png: 'image/png', ico: 'image/x-icon',
  woff2: 'font/woff2', webmanifest: 'application/manifest+json', wasm: 'application/wasm' };

let site;
test.beforeEach(async () => {
  site = { delay: 0, silent: false, redirect: false, maxAge: 0, files: { 'sw.js': SW }, gone: new Set(), seen: [], onRequest: null };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const file = decodeURIComponent(url.pathname.slice(BASE.length)) || 'index.html';
    site.seen.push(file + url.search);
    site.onRequest?.(file);
    if (site.silent) return;                                        // accepted, never answered
    setTimeout(() => {
      if (site.redirect && file === 'index.html' && url.pathname !== BASE) { res.writeHead(308, { Location: BASE + url.search }); res.end(); return; }
      let body = site.files[file];
      try { body = body || read(file); } catch (e) { /* not there */ }
      if (!url.pathname.startsWith(BASE) || !body || site.gone.has(file)) { res.writeHead(404, { 'Content-Type': 'text/html' }); res.end('Not found'); return; }
      res.writeHead(200, { 'Content-Type': TYPES[file.split('.').pop()] || 'text/plain', 'Cache-Control': `max-age=${site.maxAge}`, Vary: 'Accept-Encoding, Origin' });
      res.end(body);
    }, site.delay);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  site.url = `http://localhost:${server.address().port}${BASE}`;
  site.close = () => { server.closeAllConnections(); return new Promise(r => server.close(r)); };
});
test.afterEach(() => site.close());

// Publishes version n with a changed page, style and script, so old and new files can be told apart
function release(n) {
  site.files['js/version.js'] = `self.APP_VERSION = ${n};`;
  site.files['index.html'] = read('index.html').toString().replace('<html', `<html data-release="${n}"`);
  site.files['style.css'] = read('style.css') + `\n:root { --release: ${n}; }`;
  site.files['js/init.js'] = read('js/init.js') + `\nwindow.__release = ${n};`;
}
const running = page => page.evaluate(() => [self.APP_VERSION, +document.documentElement.dataset.release || 0,
  +getComputedStyle(document.documentElement).getPropertyValue('--release') || 0, window.__release || 0]);
const all = n => [n, n, n, n];

const ready = page => expect(page.locator('#homeScreen')).toBeVisible();
async function firstVisit(page, wait = 30000) {
  await page.goto(site.url);
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: wait }).toBe(true);
}
const cached = (page, name, file) => page.evaluate(async ([n, f]) => (await (await (await caches.open(n)).match(f))?.text()) || '', [name, file]);

test('a returning visit opens at once on a slow server, and while the server never answers', async ({ page }) => {
  await firstVisit(page);
  site.delay = 1500;                                                // network first needs several of these in a row
  let t = Date.now();
  await page.goto(site.url);
  await ready(page);
  expect(Date.now() - t).toBeLessThan(3000);

  site.delay = 0; site.silent = true;
  site.seen.length = 0;
  t = Date.now();
  await page.goto(site.url + '#merge', { timeout: 15000 });
  await page.reload({ timeout: 15000 });
  await expect(page.locator('#panel-merge')).toBeVisible();
  expect(Date.now() - t).toBeLessThan(10000);
  expect(await page.evaluate(async () => { await document.fonts.ready; return [...document.fonts].some(f => f.status === 'loaded'); })).toBe(true);
  // Nothing but the check for a new version goes to the server
  expect(site.seen.filter(f => !/^(sw\.js|js\/version\.js(\?t=\d+)?)$/.test(f))).toEqual([]);
});

test('every address of the app opens when the host redirects /index.html, online and with no answer', async ({ page }) => {
  site.redirect = true;
  await firstVisit(page);
  for (const silent of [false, true]) {
    site.silent = silent;
    for (const address of ['', '?x=1', 'index.html', 'index.html?x=1']) {
      const res = await page.goto(site.url + address, { timeout: 15000 });
      expect(res.fromServiceWorker()).toBe(true);
      await ready(page);
      expect(page.url()).toBe(site.url + address);
    }
  }
});

test('a release is noticed through the HTTP cache, waits for agreement, then arrives whole', async ({ page }) => {
  site.maxAge = 600;                                                // as on GitHub Pages
  await firstVisit(page);
  await page.goto(site.url);
  expect(await running(page)).toEqual([V, 0, 0, 0]);
  release(V + 1);
  await page.goto(site.url);
  await expect(page.locator('.update-title')).toHaveText(`Version ${V + 1} is ready`, { timeout: 30000 });
  expect(await running(page)).toEqual([V, 0, 0, 0]);
  await page.reload();                                              // still the old version, and still whole
  expect(await running(page)).toEqual([V, 0, 0, 0]);
  await expect(page.locator('#updateNotice')).toBeVisible();

  await page.evaluate(() => { showEditor('txttopdf'); $('txtInput').value = 'my notes'; });
  await page.click('.update-go');
  await expect(page.locator('.update-sub')).toContainText('unsaved work in TXT to PDF');
  expect(await running(page)).toEqual([V, 0, 0, 0]);
  await Promise.all([page.waitForEvent('load'), page.click('.update-go')]);
  await expect.poll(() => running(page).catch(() => null), { timeout: 15000 }).toEqual(all(V + 1));
  expect(await page.evaluate(() => caches.keys())).toEqual([`pdfstudio-v${V + 1}`]);
  await expect(page.locator('#updateNotice')).toHaveCount(0);
});

test('a release that lands while a version is being saved is never saved as a mix', async ({ page }) => {
  await firstVisit(page);
  release(V + 1);
  let failed = false;
  site.onRequest = file => { if (file === 'style.css' && !failed) { failed = true; release(V + 2); } };
  const update = () => page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    await reg.update().catch(() => {});
    const w = reg.installing;
    if (w) await new Promise(r => w.addEventListener('statechange', r, { once: true }));
    return !!reg.waiting;
  });
  expect(await update()).toBe(false);
  expect(failed).toBe(true);
  expect(await page.evaluate(() => caches.keys())).toEqual([`pdfstudio-v${V}`]);
  expect(await update()).toBe(true);                                // the next check saves the newest one
  expect(await cached(page, `pdfstudio-v${V + 2}`, 'style.css')).toContain(`--release: ${V + 2}`);
});

test('people on the earlier network first worker move over cleanly', async ({ page }) => {
  site.files['sw.js'] = OLD_SW;
  site.files['js/update.js'] = Buffer.from(read('js/update.js').toString().replace(", { updateViaCache: 'none' }", ''));
  await firstVisit(page);
  await page.goto(site.url);
  // The page stays open while the release lands
  release(V + 1);
  site.files['sw.js'] = SW; delete site.files['js/update.js'];
  await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
  await expect(page.locator('.update-title')).toHaveText(`Version ${V + 1} is ready`, { timeout: 30000 });
  expect(await running(page)).toEqual([V, 0, 0, 0]);
  await Promise.all([page.waitForEvent('load'), page.click('.update-go')]);
  await expect.poll(() => running(page).catch(() => null), { timeout: 15000 }).toEqual(all(V + 1));
  expect(await page.evaluate(() => caches.keys())).toEqual([`pdfstudio-v${V + 1}`]);
  site.silent = true;
  await page.goto(site.url, { timeout: 15000 });
  await ready(page);
  expect(await running(page)).toEqual(all(V + 1));
});

test('people on the earlier worker who open the app after the release get it, and the new worker next time', async ({ page, context }) => {
  site.files['sw.js'] = OLD_SW;
  site.files['js/update.js'] = Buffer.from(read('js/update.js').toString().replace(", { updateViaCache: 'none' }", ''));
  await firstVisit(page);
  release(V + 1);
  site.files['sw.js'] = SW; delete site.files['js/update.js'];
  await page.goto(site.url);
  expect(await running(page)).toEqual(all(V + 1));                  // the old worker asks the network first
  await expect.poll(() => page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration()).waiting), { timeout: 30000 }).toBe(true);
  await expect(page.locator('#updateNotice')).toHaveCount(0);       // nothing newer than what is running
  await page.close();                                               // closing the app is enough
  const next = await context.newPage();
  await expect.poll(async () => {
    await next.goto('about:blank');
    await next.waitForTimeout(500);
    await next.goto(site.url);
    return next.evaluate(() => caches.keys());
  }, { timeout: 30000 }).toEqual([`pdfstudio-v${V + 1}`]);
  site.silent = true;
  await next.goto(site.url, { timeout: 15000 });
  await ready(next);
  expect(await running(next)).toEqual(all(V + 1));
});

test('an emptied, damaged or unreadable cache still opens the app from the network', async ({ page, context }) => {
  await firstVisit(page);
  const name = `pdfstudio-v${V}`;
  await page.evaluate(async n => { const c = await caches.open(n); for (const k of await c.keys()) await c.delete(k); }, name);
  await page.goto(site.url + '?x=1');
  await ready(page);
  await expect.poll(() => cached(page, name, './')).toContain('homeScreen');            // and good copies are kept again
  await page.evaluate(() => caches.keys().then(ks => Promise.all(ks.map(k => caches.delete(k)))));
  await page.goto(site.url);
  await ready(page);

  // A redirected copy, which browsers refuse for a page
  site.redirect = true;
  await page.evaluate(async n => { const c = await caches.open(n); await c.delete('./'); await c.put('./index.html', await fetch('index.html', { cache: 'no-store' })); }, name);
  expect(await page.evaluate(async n => (await (await caches.open(n)).match('./index.html')).redirected, name)).toBe(true);
  await page.goto(site.url);
  await ready(page);

  const [worker] = context.serviceWorkers();
  await worker.evaluate(() => { caches.open = () => Promise.reject(new Error('storage is broken')); });
  const res = await page.goto(site.url);
  expect(res.ok()).toBe(true);
  await ready(page);
  expect(await page.evaluate(() => typeof showEditor)).toBe('function');
});

test('a missing file is never answered with the page or kept, and a file used once is kept', async ({ page }) => {
  await firstVisit(page);
  await page.goto(site.url);
  const get = f => page.evaluate(u => fetch(u).then(async r => [r.status, (await r.text()).length], () => 'failed'), f);
  expect((await get('js/missing.js'))[0]).toBe(404);
  const wasm = await get('vendor/libheif/libheif.js');              // saved on first use, not before
  expect(wasm[0]).toBe(200);
  const name = `pdfstudio-v${V}`;
  await expect.poll(() => cached(page, name, 'vendor/libheif/libheif.js').then(t => t.length)).toBeGreaterThan(1000);
  expect(await cached(page, name, 'js/missing.js')).toBe('');
  expect(await cached(page, name, 'js/heic-worker.js')).toBe('');
  await site.close();                                               // no connection at all
  expect(await get('vendor/libheif/libheif.js')).toEqual(wasm);
  expect(await get('js/missing.js')).toBe('failed');
  await page.goto(site.url + 'somewhere-else');
  await ready(page);
  expect(page.url()).toBe(site.url);
});

test('everything the page and the manifest ask for is saved on install', () => {
  const shell = SW.toString().match(/const SHELL = \[([\s\S]*?)\];/)[1].match(/'\.\/[^']*'/g).map(s => s.slice(3, -1));
  const html = read('index.html').toString();
  const asked = [...html.matchAll(/<(?:script|link|img|source|iframe)\b[^>]*?\s(?:src|href)="([^"]+)"/g)].map(m => m[1])
    .filter(u => !/^(data:|https?:|#)/.test(u));
  asked.push(...JSON.parse(read('manifest.webmanifest')).icons.map(i => i.src));
  expect(asked.length).toBeGreaterThan(30);
  expect(asked.filter(u => !shell.includes(u))).toEqual([]);
  expect(shell.filter(f => f && !fs.existsSync(path.join(ROOT, f)))).toEqual([]);
});

// Prints load times. Run with MEASURE=1, and with SW_FILE=fixtures/sw-network-first.js for the earlier worker.
test('load times on a returning visit', async ({ page }) => {
  test.skip(!process.env.MEASURE, 'set MEASURE=1 to print load times');
  test.setTimeout(180000);
  await firstVisit(page);
  for (const delay of [0, 250, 600]) {
    site.delay = delay;
    const times = [];
    for (let i = 0; i < 5; i++) {
      await page.goto(site.url, { waitUntil: 'load' });
      times.push(await page.evaluate(() => Math.round(performance.getEntriesByType('navigation')[0].loadEventStart)));
    }
    console.log(`${delay} ms: median ${times.sort((a, b) => a - b)[2]} ms (${times.join(', ')})`);
  }
});

// The card at the bottom of the home screen
const card = page => page.locator('#updateCard');
const line = page => page.locator('#updateLine');

test('checking for updates says when this is the newest version', async ({ page }) => {
  await firstVisit(page);
  await expect(line(page)).toContainText('New versions arrive on their own');
  site.delay = 300;
  await page.click('#updateCheck');
  await expect(card(page)).toHaveAttribute('data-state', 'checking');
  await expect(page.locator('#updateCheck')).toHaveAttribute('aria-disabled', 'true');
  await expect(line(page)).toHaveText('You have the newest version.');
  await expect(page.locator('#updateCheck')).toHaveText('Check again');
  await expect(page.locator('#updateCheck')).toBeFocused();           // a keyboard keeps its place
});

test('checking for updates finds a release, answers in one place, and updates after asking about unsaved work', async ({ page }) => {
  await firstVisit(page);
  release(V + 1);
  await page.click('#updateCheck');
  await expect(line(page)).toHaveText(`Version ${V + 1} is ready. Updating reloads the app.`, { timeout: 30000 });
  await page.waitForTimeout(500);
  await expect(page.locator('#updateNotice')).toHaveCount(0);
  await page.evaluate(() => { showEditor('txttopdf'); $('txtInput').value = 'my notes'; showHome(); });
  await page.click('#updateCheck');
  await expect(line(page)).toContainText('unsaved work in TXT to PDF');
  expect(await running(page)).toEqual([V, 0, 0, 0]);
  await Promise.all([page.waitForEvent('load'), page.click('#updateCheck')]);
  await expect.poll(() => running(page).catch(() => null), { timeout: 15000 }).toEqual(all(V + 1));
});

test('after "Later" the card still offers the new version', async ({ page }) => {
  await firstVisit(page);
  release(V + 1);
  await page.goto(site.url);
  await page.click('.update-later', { timeout: 30000 });
  await expect(page.locator('#updateNotice')).toHaveCount(0);
  await expect(card(page)).toHaveAttribute('data-state', 'ready');
  await Promise.all([page.waitForEvent('load'), page.click('#updateCheck')]);
  await expect.poll(() => running(page).catch(() => null), { timeout: 15000 }).toEqual(all(V + 1));
});

test('checking for updates always ends, with the reason and a way to try again', async ({ page, context }) => {
  await firstVisit(page);
  await context.setOffline(true);
  await page.click('#updateCheck');
  await expect(line(page)).toContainText('offline');
  await expect(page.locator('#updateCheck')).toHaveText('Try again');
  await context.setOffline(false);
  site.gone.add('js/version.js');
  await page.click('#updateCheck');
  await expect(line(page)).toContainText('Couldn’t check just now');
  site.gone.clear(); site.silent = true;                              // the server never answers
  await page.click('#updateCheck');
  await expect(card(page)).toHaveAttribute('data-state', 'checking');
  await expect(line(page)).toContainText('Couldn’t check just now', { timeout: 20000 });
  site.silent = false;
  release(V + 1); site.gone.add('js/text.js');                        // a release that cannot be saved whole
  await page.click('#updateCheck');
  await expect(line(page)).toContainText('didn’t finish downloading', { timeout: 30000 });
  site.gone.clear();
  await page.click('#updateCheck');
  await expect(card(page)).toHaveAttribute('data-state', 'ready', { timeout: 30000 });
});

test('leaving the home screen while a release downloads shows the notice instead', async ({ page }) => {
  await firstVisit(page);
  release(V + 1); site.delay = 700;
  await page.click('#updateCheck');
  await expect(line(page)).toContainText('Getting version');
  await page.evaluate(() => showEditor('merge'));
  await expect(page.locator('.update-title')).toHaveText(`Version ${V + 1} is ready`, { timeout: 30000 });
});

test('without a service worker the card still checks, and nothing breaks', async ({ page }) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => { delete Navigator.prototype.serviceWorker; });
  await page.goto(site.url);
  await page.click('#updateCheck');
  await expect(line(page)).toHaveText('You have the newest version.');
  release(V + 1);
  await page.click('#updateCheck');
  await expect(line(page)).toContainText(`Version ${V + 1} is ready`);
  await Promise.all([page.waitForEvent('load'), page.click('#updateCheck')]);
  expect(await running(page)).toEqual(all(V + 1));
  expect(errors).toEqual([]);
});

test('updating in one tab does not reload another that is in the middle of a job', async ({ page, context }) => {
  await firstVisit(page);
  const other = await context.newPage();
  await other.goto(site.url);
  await other.evaluate(() => { window.__same = true; loading(true, 'Converting to Word…'); });
  release(V + 1);
  await page.click('#updateCheck');
  await expect(card(page)).toHaveAttribute('data-state', 'ready', { timeout: 30000 });
  await Promise.all([page.waitForEvent('load'), page.click('#updateCheck')]);
  await expect.poll(() => running(page).catch(() => null), { timeout: 15000 }).toEqual(all(V + 1));
  await other.waitForTimeout(1500);
  expect(await other.evaluate(() => window.__same)).toBe(true);
  await expect(other.locator('.update-title')).toHaveText(`Version ${V + 1} is ready`);
  await other.evaluate(() => loading(false));
  await Promise.all([other.waitForEvent('load'), other.click('.update-go')]);
  expect(await running(other)).toEqual(all(V + 1));
});

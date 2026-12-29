const { test, expect } = require('@playwright/test');
const { PDFDocument, rgb, degrees, StandardFonts } = require('pdf-lib');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfstudio-'));

async function makePdf(name, pages) {
  const doc = await PDFDocument.create();
  for (let i = 1; i <= pages; i++) {
    const p = doc.addPage([595, 842]);
    p.drawText(`${name} page ${i} selectable`, { x: 50, y: 780, size: 18 });
  }
  const file = path.join(tmp, `${name}.pdf`);
  fs.writeFileSync(file, await doc.save());
  return file;
}

async function pageTexts(file) {
  const pdfjs = require('pdfjs-dist/legacy/build/pdf.js');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(file)) }).promise;
  const out = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const tc = await (await doc.getPage(i)).getTextContent();
    out.push(tc.items.map(it => it.str).join(' '));
  }
  return out;
}

async function download(page, selector) {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click(selector)]);
  const file = path.join(tmp, `out-${Date.now()}-${dl.suggestedFilename()}`);
  await dl.saveAs(file);
  return file;
}

const fixture = name => path.join(__dirname, 'fixtures', name);

// Reads a stored (uncompressed) ZIP: [{ name, data }]
function readZip(file) {
  const b = fs.readFileSync(file), out = [];
  const end = b.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let p = b.readUInt32LE(end + 16);
  for (let i = 0; i < b.readUInt16LE(end + 10); i++) {
    const nameLen = b.readUInt16LE(p + 28), size = b.readUInt32LE(p + 20), local = b.readUInt32LE(p + 42);
    const name = b.toString('utf8', p + 46, p + 46 + nameLen);
    const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    out.push({ name, data: b.subarray(start, start + size) });
    p += 46 + nameLen + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
  }
  return out;
}

// Decodes an image the way a browser shows it: size plus the colour at the left and right edges
async function look(page, bytes) {
  return page.evaluate(async b64 => {
    const blob = await (await fetch('data:application/octet-stream;base64,' + b64)).blob();
    const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    const c = new OffscreenCanvas(bmp.width, bmp.height), x = c.getContext('2d');
    x.drawImage(bmp, 0, 0);
    const at = (px, py) => Array.from(x.getImageData(px, py, 1, 1).data.slice(0, 3));
    return { w: bmp.width, h: bmp.height, left: at(5, bmp.height >> 1), right: at(bmp.width - 6, bmp.height >> 1),
             top: at(bmp.width >> 1, 5), bottom: at(bmp.width >> 1, bmp.height - 6) };
  }, Buffer.from(bytes).toString('base64'));
}
const isRed  = ([r, g, b]) => r > 160 && g < 90 && b < 90;
const isBlue = ([r, g, b]) => b > 160 && r < 90;

let errors, external;
test.beforeEach(async ({ page }) => {
  errors = []; external = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => m.type() === 'error' && errors.push(m.text()));
  page.on('request', r => { const u = r.url(); if (!/^(http:\/\/localhost|data:|blob:)/.test(u)) external.push(u); });
  page.on('dialog', d => d.accept());
  await page.goto('/');
});
test.afterEach(() => {
  expect(errors, 'console errors').toEqual([]);
  expect(external, 'third-party requests').toEqual([]);
});

const openTool = async (page, tool) => {
  await page.click(`.tool-card[data-tool="${tool}"]`);
};

test('home shows every tool', async ({ page }) => {
  await expect(page.locator('.tool-card')).toHaveCount(26);
});

test('home counts match the tools shown', async ({ page }) => {
  const n = await page.locator('.tool-card').count();
  await expect(page.locator('.hero-facts b').first()).toHaveText(String(n));
  await expect(page.locator('a.btn-ghost[href="#tools"]')).toHaveText('Browse the tools');           // the count is said once, just below
  await expect(page.locator('meta[property="og:description"]')).toHaveAttribute('content', new RegExp(`^${n} tools`));
});

test('merge combines PDFs and keeps text selectable', async ({ page }) => {
  const a = await makePdf('alpha', 2), b = await makePdf('beta', 1);
  await openTool(page, 'merge');
  await page.setInputFiles('#mergeInput', [a, b]);
  await page.waitForTimeout(1000);
  const out = await download(page, '#mergeBtn');
  const texts = await pageTexts(out);
  expect(texts).toHaveLength(3);
  expect(texts[2]).toContain('beta page 1');
});

test('page numbers are real text', async ({ page }) => {
  await openTool(page, 'pagenumbers');
  await page.setInputFiles('#pnFileInput', await makePdf('nums', 2));
  await page.waitForTimeout(1200);
  await page.selectOption('#pnFormat', 'of');
  await page.click('#pnBtn');
  await page.waitForTimeout(600);
  const texts = await pageTexts(await download(page, '#downloadBtn'));
  expect(texts[0]).toContain('nums page 1 selectable');
  expect(texts[0]).toContain('1 of 2');
  expect(texts[1]).toContain('2 of 2');
});

test('text watermark is real text', async ({ page }) => {
  await openTool(page, 'watermark');
  await page.setInputFiles('#watermarkFileInput', await makePdf('wm', 1));
  await page.waitForTimeout(1200);
  await page.click('#wmBtn');
  await page.waitForTimeout(500);
  const out = await download(page, '#downloadBtn');
  expect((await pageTexts(out))[0]).toContain('CONFIDENTIAL');
});

test('redact removes the text underneath', async ({ page }) => {
  await openTool(page, 'redact');
  await page.setInputFiles('#redactFileInput', await makePdf('secret', 2));
  await page.waitForTimeout(1200);
  const c = await page.locator('#previewCanvas').boundingBox();
  await page.mouse.move(c.x + 20, c.y + 10);
  await page.mouse.down();
  await page.mouse.move(c.x + c.width - 20, c.y + c.height * 0.12, { steps: 5 });
  await page.mouse.up();
  await page.click('#redactApplyBtn');
  await page.waitForTimeout(800);
  const texts = await pageTexts(await download(page, '#downloadBtn'));
  expect(texts[0].trim()).toBe('');
  expect(texts[1]).toContain('secret page 2');
});

test('compress never returns a bigger file', async ({ page }) => {
  await openTool(page, 'compress');
  await page.setInputFiles('#compressFileInput', await makePdf('tiny', 1));
  await page.waitForTimeout(1200);
  await page.click('#compressBtn');
  await expect(page.locator('#toast')).toContainText('already compact');
});

test('add image: box appears and can be embedded', async ({ page }) => {
  const png = path.join(tmp, 'logo.png');
  // 1x1 red PNG
  fs.writeFileSync(png, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64'));
  await openTool(page, 'image');
  await page.setInputFiles('#pdfImageFileInput', await makePdf('img', 1));
  await page.waitForTimeout(1200);
  await page.setInputFiles('#overlayImageInput', png);
  await expect(page.locator('.img-box')).toHaveCount(1);
  await page.click('#addImageBtn');
  await page.waitForTimeout(600);
  const out = await download(page, '#downloadBtn');
  expect(await pageTexts(out)).toHaveLength(1);
});

test('keyboard: Page Down moves to the next page', async ({ page }) => {
  await openTool(page, 'annotate');
  await page.setInputFiles('#annotateFileInput', await makePdf('kb', 3));
  await page.waitForTimeout(1200);
  await page.keyboard.press('PageDown');
  await expect(page.locator('#pageIndicator')).toContainText('2 / 3');
});

test('images can be discarded, removed, undone and applied to every page', async ({ page }) => {
  const png = path.join(tmp, 'dot.png');
  fs.writeFileSync(png, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64'));
  await openTool(page, 'image');
  await page.setInputFiles('#pdfImageFileInput', await makePdf('multi', 3));
  await page.waitForTimeout(1200);

  // Delete key discards the pending image
  await page.setInputFiles('#overlayImageInput', png);
  await expect(page.locator('.img-box')).toHaveCount(1);
  await page.keyboard.press('Delete');
  await expect(page.locator('.img-box')).toHaveCount(0);
  await expect(page.locator('#addImageBtn')).toBeDisabled();

  // The cross button discards it too
  await page.setInputFiles('#overlayImageInput', png);
  await page.click('.img-box-x');
  await expect(page.locator('.img-box')).toHaveCount(0);

  // Place on every page, then remove one from the list
  await page.setInputFiles('#overlayImageInput', png);
  await page.check('#imgAllPages');
  await page.click('#addImageBtn');
  await expect(page.locator('#imgList .rdbox-item')).toHaveCount(3);
  await page.locator('#imgList .rdbox-item button').first().click();
  await expect(page.locator('#imgList .rdbox-item')).toHaveCount(2);

  // Undo removes the latest, Remove all clears the rest
  await page.click('#imgUndoBtn');
  await expect(page.locator('#imgList .rdbox-item')).toHaveCount(1);
  await page.click('#imgClearBtn');
  await expect(page.locator('#imgList .rdbox-item')).toHaveCount(0);
  await expect(page.locator('#imgUndoBtn')).toBeDisabled();
});

test('HEIC to JPG decodes on this device and leaves location behind', async ({ page }) => {
  await openTool(page, 'heic');
  await page.setInputFiles('#heicInput', fixture('photo.heic'));
  const card = page.locator('.photo-card');
  await expect(card).toHaveClass(/is-ready/, { timeout: 20000 });
  await expect(card).toContainText('320 × 240');
  await expect(card.locator('.photo-chip.is-warn')).toContainText('Location');
  await expect(card).toContainText('iPhone 15 Pro');
  const out = fs.readFileSync(await download(page, '#heicBtn'));
  expect(out.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  expect(out.includes('Exif')).toBe(false);
  expect(out.includes('iPhone')).toBe(false);
  const img = await look(page, out);
  expect([img.w, img.h]).toEqual([320, 240]);
  expect(isRed(img.left) && isBlue(img.right)).toBe(true);
  await expect(card).toHaveClass(/is-done/);
  await expect(card.locator('.photo-chip.is-removed')).not.toHaveCount(0);
});

test('convert several photos to PNG arrives as a ZIP', async ({ page }) => {
  await openTool(page, 'convertimg');
  await page.setInputFiles('#convertimgInput', [fixture('photo.heic'), fixture('gps.jpg')]);
  await expect(page.locator('.photo-card.is-ready')).toHaveCount(2, { timeout: 20000 });
  await page.selectOption('#convertimgFormat', 'png');
  const files = readZip(await download(page, '#convertimgBtn'));
  expect(files.map(f => f.name)).toEqual(['photo.png', 'gps.png']);
  for (const f of files) expect(f.data.subarray(1, 4).toString()).toBe('PNG');
  const sideways = await look(page, files[1].data);
  expect([sideways.w, sideways.h]).toEqual([240, 160]);          // rotation baked in
  expect(isRed(sideways.left) && isBlue(sideways.right)).toBe(true);
});

test('convert can keep camera details when asked', async ({ page }) => {
  await openTool(page, 'convertimg');
  await page.setInputFiles('#convertimgInput', fixture('gps.jpg'));
  await expect(page.locator('.photo-card')).toHaveClass(/is-ready/);
  await page.uncheck('#convertimgStrip');
  const out = fs.readFileSync(await download(page, '#convertimgBtn'));
  expect(out.includes('iPhone 15 Pro')).toBe(true);
  const img = await look(page, out);                              // orientation reset, still upright
  expect([img.w, img.h]).toEqual([240, 160]);
  expect(isRed(img.left)).toBe(true);
});

test('remove photo details is lossless and keeps the photo upright', async ({ page }) => {
  const orig = fs.readFileSync(fixture('gps.jpg'));
  await openTool(page, 'cleanimg');
  await page.setInputFiles('#cleanimgInput', fixture('gps.jpg'));
  const card = page.locator('.photo-card');
  await expect(card).toHaveClass(/is-ready/);
  await expect(card).toContainText('Location');
  await expect(card).toContainText('XMP, comment');
  const out = fs.readFileSync(await download(page, '#cleanimgBtn'));
  for (const secret of ['iPhone', 'Apple', 'secret note', 'xmpmeta', '2025:03:12']) expect(out.includes(secret)).toBe(false);
  // The compressed picture itself is byte-for-byte the same
  const sos = b => b.indexOf(Buffer.from([0xff, 0xda]));
  expect(out.subarray(sos(out)).equals(orig.subarray(sos(orig)))).toBe(true);
  const img = await look(page, out);
  expect([img.w, img.h]).toEqual([240, 160]);
  expect(isRed(img.left) && isBlue(img.right)).toBe(true);
  await expect(card).toContainText('Cleaned with no quality loss');
});

test('resize scales to the longest side', async ({ page }) => {
  await openTool(page, 'resizeimg');
  await page.setInputFiles('#resizeimgInput', fixture('photo.heic'));
  await expect(page.locator('.photo-card')).toHaveClass(/is-ready/, { timeout: 20000 });
  await page.fill('#resizeimgResizeVal', '160');
  await page.locator('#resizeimgResizeVal').dispatchEvent('change');
  const out = fs.readFileSync(await download(page, '#resizeimgBtn'));
  const img = await look(page, out);
  expect([img.w, img.h]).toEqual([160, 120]);
  await expect(page.locator('.photo-card')).toContainText('160 × 120');
});

test('resize meets a target file size', async ({ page }) => {
  // A noisy 1200x900 PNG is far bigger than 200 KB
  const big = await page.evaluate(async () => {
    const c = new OffscreenCanvas(1200, 900), x = c.getContext('2d'), d = x.createImageData(1200, 900);
    for (let i = 0; i < d.data.length; i++) d.data[i] = (i % 4 === 3) ? 255 : Math.random() * 255;
    x.putImageData(d, 0, 0);
    const b = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
    let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
    return btoa(s);
  });
  const file = path.join(tmp, 'noise.png');
  fs.writeFileSync(file, Buffer.from(big, 'base64'));
  await openTool(page, 'resizeimg');
  await page.selectOption('#resizeimgResize', 'none');
  await page.selectOption('#resizeimgFormat', 'jpeg');
  await page.selectOption('#resizeimgTarget', '204800');
  await page.setInputFiles('#resizeimgInput', file);
  await expect(page.locator('.photo-card')).toHaveClass(/is-ready/);
  const out = fs.readFileSync(await download(page, '#resizeimgBtn'));
  expect(out.length).toBeLessThanOrEqual(204800);
});

test('PDF to images exports a page range as a ZIP', async ({ page }) => {
  await openTool(page, 'pdftoimages');
  await page.setInputFiles('#pdfImgFileInput', await makePdf('deck', 3));
  await expect(page.locator('#pdfImgBtn')).toBeEnabled();
  // The button turns on slightly before the tool resets its range fields; the hint appears once that has happened
  await expect(page.locator('#pdfImgHint')).toContainText('3 images');
  await page.selectOption('#pdfImgPages', 'range');
  await page.fill('#pdfImgFrom', '2');
  await page.locator('#pdfImgFrom').dispatchEvent('change');
  await expect(page.locator('#pdfImgHint')).toContainText('2 images');
  const files = readZip(await download(page, '#pdfImgBtn'));
  expect(files.map(f => f.name)).toEqual(['deck-page-2.png', 'deck-page-3.png']);
  const img = await look(page, files[0].data);
  expect([img.w, img.h]).toEqual([Math.ceil(595 * 150 / 72), Math.ceil(842 * 150 / 72)]);
});

test('PDF to images saves a single page as a JPG', async ({ page }) => {
  await openTool(page, 'pdftoimages');
  await page.setInputFiles('#pdfImgFileInput', await makePdf('one', 1));
  await expect(page.locator('#pdfImgBtn')).toBeEnabled();
  await page.selectOption('#pdfImgFormat', 'jpeg');
  const file = await download(page, '#pdfImgBtn');
  expect(path.basename(file)).toMatch(/one-page-1\.jpg$/);
  expect(fs.readFileSync(file).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
});

test('images to PDF accepts HEIC photos', async ({ page }) => {
  await openTool(page, 'imagestopdf');
  await page.setInputFiles('#imgToPdfInput', [fixture('photo.heic'), fixture('gps.jpg')]);
  await expect(page.locator('.img-to-pdf-item')).toHaveCount(2, { timeout: 20000 });
  await expect(page.locator('.img-to-pdf-item').first()).toContainText('photo.heic');
  const out = await download(page, '#imgToPdfBtn');
  expect(await pageTexts(out)).toHaveLength(2);
});

/* ── Split: pick specific pages ── */
test('parsePageList table', async ({ page }) => {
  const rows = [
    ['1, 3, 5-8', [1, 3, 5, 6, 7, 8]], ['8,1,1', [1, 8]], ['5–8', [5, 6, 7, 8]], ['1,,3,', [1, 3]], ['2-2', [2]],
    ['', []], [' ', []],
    ['0', null], ['11', null], ['5-3', null], ['a', null], ['1-', null],
    ['1 3 5', [1, 3, 5]], ['1;3', [1, 3]], ['5−8', [5, 6, 7, 8]], ['1 - 3', [1, 2, 3]],
  ];
  for (const [text, want] of rows) {
    expect(await page.evaluate(t => parsePageList(t, 10), text), JSON.stringify(text)).toEqual(want);
  }
});

test('parsePageList never joins digits across a space', async ({ page }) => {
  expect(await page.evaluate(() => parsePageList('1 2', 12))).toEqual([1, 2]);
});

test('split picks separate pages in page order', async ({ page }) => {
  const pdf = await makePdf('five', 5);
  await openTool(page, 'split');
  await page.setInputFiles('#splitFileInput', pdf);
  await expect(page.locator('#splitPageCount')).toContainText('5 pages');
  await page.fill('#splitPages', '4, 2');
  const texts = await pageTexts(await download(page, '#splitBtn'));
  expect(texts).toHaveLength(2);
  expect(texts[0]).toContain('page 2');
  expect(texts[1]).toContain('page 4');
});

test('split explains an invalid page list', async ({ page }) => {
  await openTool(page, 'split');
  await page.setInputFiles('#splitFileInput', await makePdf('three', 3));
  await expect(page.locator('#splitPageCount')).toContainText('3 pages');
  await page.fill('#splitPages', '9');
  await page.click('#splitBtn');
  await expect(page.locator('#toast')).toHaveText('Please use page numbers from 1 to 3, such as 1, 3 or 2-3, with the smaller number first in a range.');
});

/* ── Unlock PDF (server tool, server is mocked) ── */
const SERVER = 'https://pdf-studio-server-1.onrender.com';
async function mockServer(page, onDecrypt) {
  await page.route(`${SERVER}/**`, route => {
    const headers = { 'access-control-allow-origin': '*' };
    if (route.request().url().endsWith('/ping')) return route.fulfill({ status: 200, headers, body: 'ok' });
    return onDecrypt(route, headers);
  });
}
// Server traffic is expected in these tests; anything else must still stay on this machine
const allowServerOnly = () => { expect(external.every(u => u.startsWith(SERVER + '/'))).toBe(true); external.length = 0; };
// Looks like a PDF but PDF.js could never open it, which proves Unlock does not try
const fakeLocked = () => { const f = path.join(tmp, 'locked.pdf'); fs.writeFileSync(f, '%PDF-1.7\n%placeholder for an encrypted file\n'); return f; };

test('unlock sends the file and password and downloads the result', async ({ page }) => {
  let sent = '';
  const clean = fs.readFileSync(await makePdf('opened', 1));
  await mockServer(page, (route, headers) => {
    sent = route.request().postDataBuffer().toString('latin1');
    route.fulfill({ status: 200, headers, contentType: 'application/json',
      body: '  ' + JSON.stringify({ ok: true, data: clean.toString('base64'), filename: 'unlocked.pdf' }) });
  });
  await openTool(page, 'unlock');
  await page.setInputFiles('#unlockFileInput', fakeLocked());
  await page.fill('#unlockPassword', ' secret ');                  // spaces at the edges are part of the password
  const out = await download(page, '#unlockBtn');
  expect(out).toContain('locked-unlocked.pdf');
  expect(sent).toContain('name="password"');
  expect(sent).toContain('\r\n\r\n secret \r\n');
  expect((await pageTexts(out))[0]).toContain('opened page 1');
  await expect(page.locator('#unlockPassword')).toHaveValue('');
  allowServerOnly();
});

test('unlock reports a wrong password', async ({ page }) => {
  await mockServer(page, (route, headers) => route.fulfill({ status: 200, headers, contentType: 'application/json',
    body: JSON.stringify({ ok: false, error: 'Incorrect password.' }) }));
  await openTool(page, 'unlock');
  await page.setInputFiles('#unlockFileInput', fakeLocked());
  await page.fill('#unlockPassword', 'nope');
  await page.click('#unlockBtn');
  await expect(page.locator('#toast')).toContainText('Incorrect password');
  await expect(page.locator('#unlockBtn')).toBeEnabled();
  allowServerOnly();
});

test('unlock explains a server error page in plain words', async ({ page }) => {
  await mockServer(page, (route, headers) => route.fulfill({ status: 502, headers, contentType: 'text/html', body: '<!DOCTYPE html><html><body>Bad gateway</body></html>' }));
  await openTool(page, 'unlock');
  await page.setInputFiles('#unlockFileInput', fakeLocked());
  await page.click('#unlockBtn');
  await expect(page.locator('#toast')).toContainText('try again in a minute');
  await expect(page.locator('#toast')).not.toContainText('DOCTYPE');
  await expect(page.locator('#unlockBtn')).toBeEnabled();
  expect(errors.every(e => /Failed to load resource/.test(e))).toBe(true);   // the browser's own note about the 502
  errors.length = 0;
  allowServerOnly();
});

test('unlock wakes the server and retries once', async ({ page }) => {
  let calls = 0;
  const clean = fs.readFileSync(await makePdf('retried', 1));
  await mockServer(page, (route, headers) => {
    calls++;
    if (calls === 1) return route.abort();
    return route.fulfill({ status: 200, headers, contentType: 'application/json',
      body: JSON.stringify({ ok: true, data: clean.toString('base64'), filename: 'unlocked.pdf' }) });
  });
  await openTool(page, 'unlock');
  await page.setInputFiles('#unlockFileInput', fakeLocked());
  const out = await download(page, '#unlockBtn');
  expect(calls).toBe(2);
  expect((await pageTexts(out))[0]).toContain('retried page 1');
  expect(errors).toEqual(['Failed to load resource: net::ERR_FAILED']);   // the browser's note about the first attempt
  errors.length = 0;
  allowServerOnly();
});

test('unlock submits when Enter is pressed in the password box', async ({ page }) => {
  const clean = fs.readFileSync(await makePdf('entered', 1));
  await mockServer(page, (route, headers) => route.fulfill({ status: 200, headers, contentType: 'application/json',
    body: JSON.stringify({ ok: true, data: clean.toString('base64'), filename: 'unlocked.pdf' }) }));
  await openTool(page, 'unlock');
  await page.setInputFiles('#unlockFileInput', fakeLocked());
  await page.fill('#unlockPassword', 'secret');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.press('#unlockPassword', 'Enter')]);
  expect(dl.suggestedFilename()).toBe('locked-unlocked.pdf');
  allowServerOnly();
});

test('unlock survives an unreachable server', async ({ page }) => {
  await mockServer(page, route => route.abort());
  await openTool(page, 'unlock');
  await page.setInputFiles('#unlockFileInput', fakeLocked());
  await page.click('#unlockBtn');
  await expect(page.locator('#toast')).toContainText('Could not reach the conversion server');
  await expect(page.locator('#toast')).not.toContainText('Failed to fetch');
  await expect(page.locator('#unlockBtn')).toBeEnabled();
  expect(errors.length).toBeGreaterThan(0);                                // the browser's own notes about the aborted attempts
  expect(errors.every(e => /Failed to load resource/.test(e))).toBe(true);
  errors.length = 0;
  allowServerOnly();
});

/* ── Rotate Image ── */
async function rotateGps(page, turn) {
  await openTool(page, 'rotateimg');
  await page.setInputFiles('#rotateimgInput', fixture('gps.jpg'));
  await expect(page.locator('.photo-card')).toHaveClass(/is-ready/);
  await page.selectOption('#rotateimgRotate', turn);
  return fs.readFileSync(await download(page, '#rotateimgBtn'));
}

test('rotate right makes it tall with red on top', async ({ page }) => {
  const img = await look(page, await rotateGps(page, '90'));
  expect([img.w, img.h]).toEqual([160, 240]);
  expect(isRed(img.top) && isBlue(img.bottom)).toBe(true);
});

test('rotate left puts blue on top', async ({ page }) => {
  const img = await look(page, await rotateGps(page, '270'));
  expect([img.w, img.h]).toEqual([160, 240]);
  expect(isBlue(img.top) && isRed(img.bottom)).toBe(true);
});

test('upside down keeps the size and swaps sides', async ({ page }) => {
  const img = await look(page, await rotateGps(page, '180'));
  expect([img.w, img.h]).toEqual([240, 160]);
  expect(isBlue(img.left) && isRed(img.right)).toBe(true);
});

test('rotate removes camera details', async ({ page }) => {
  const out = await rotateGps(page, '90');
  for (const secret of ['iPhone', 'Apple', 'secret note', 'xmpmeta']) expect(out.includes(secret)).toBe(false);
});

test('rotate turns a HEIC photo and saves a JPG', async ({ page }) => {
  await openTool(page, 'rotateimg');
  await page.setInputFiles('#rotateimgInput', fixture('photo.heic'));
  await expect(page.locator('.photo-card')).toHaveClass(/is-ready/, { timeout: 20000 });
  const file = await download(page, '#rotateimgBtn');
  expect(file).toMatch(/-rotated\.jpg$/);
  expect(fs.readFileSync(file).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
});

/* ── Crop Image ── */
test('cropRect table', async ({ page }) => {
  const rows = [
    [[240, 160, [1, 1], 'center'], { x: 40, y: 0, width: 160, height: 160 }],
    [[240, 160, [16, 9], 'center'], { x: 0, y: 12, width: 240, height: 135 }],
    [[240, 160, [9, 16], 'end'], { x: 150, y: 0, width: 90, height: 160 }],
    [[100, 100, [1, 1], 'start'], { x: 0, y: 0, width: 100, height: 100 }],
  ];
  for (const [args, want] of rows) {
    expect(await page.evaluate(a => IK.cropRect(...a), args), JSON.stringify(args)).toEqual(want);
  }
});

async function cropGps(page, ratio, align) {
  await page.selectOption('#cropimgRatio', ratio);
  await page.selectOption('#cropimgAlign', align);
  return fs.readFileSync(await download(page, '#cropimgBtn'));
}

test('crop to a square keeps the side you ask for', async ({ page }) => {
  await openTool(page, 'cropimg');
  await page.setInputFiles('#cropimgInput', fixture('gps.jpg'));
  await expect(page.locator('.photo-card')).toHaveClass(/is-ready/);
  const left = await look(page, await cropGps(page, '1:1', 'start'));
  expect([left.w, left.h]).toEqual([160, 160]);
  expect(isRed(left.left)).toBe(true);
  const right = await look(page, await cropGps(page, '1:1', 'end'));
  expect([right.w, right.h]).toEqual([160, 160]);
  expect(isBlue(right.right)).toBe(true);
});

test('crop several photos arrives as a ZIP', async ({ page }) => {
  const second = path.join(tmp, 'second.jpg');
  fs.copyFileSync(fixture('gps.jpg'), second);
  await openTool(page, 'cropimg');
  await page.setInputFiles('#cropimgInput', [fixture('gps.jpg'), second]);
  await expect(page.locator('.photo-card.is-ready')).toHaveCount(2);
  const files = readZip(await download(page, '#cropimgBtn'));
  expect(files.map(f => f.name).sort()).toEqual(['gps-cropped.jpg', 'second-cropped.jpg']);
});

/* ── Crop PDF ── */
test('cropBoxFor table', async ({ page }) => {
  const box = { x: 0, y: 0, width: 200, height: 100 }, frac = { fx: 0, fy: 0, fw: 0.5, fh: 0.5 };   // displayed top left quarter
  const want = { 0: [0, 50, 100, 50], 90: [0, 0, 100, 50], 180: [100, 0, 100, 50], 270: [100, 50, 100, 50] };
  for (const rot of [0, 90, 180, 270]) {
    const r = await page.evaluate(a => cropBoxFor(...a), [box, rot, frac]);
    expect([r.x, r.y, r.width, r.height], `rotation ${rot}`).toEqual(want[rot]);
  }
});

async function setMargins(page, m) {
  for (const [k, v] of Object.entries(m)) await page.fill(`#crop${k}`, String(v));
}
async function boxesOf(file) {
  const doc = await PDFDocument.load(fs.readFileSync(file));
  return doc.getPages().map(p => ({ crop: p.getCropBox(), media: p.getMediaBox() }));
}
const near = (box, [x, y, w, h]) => {
  for (const [k, v] of Object.entries({ x, y, width: w, height: h })) expect(Math.abs(box[k] - v), k).toBeLessThan(0.2);
};

test('crop PDF sets the crop and media box and keeps text', async ({ page }) => {
  await openTool(page, 'croppdf');
  await page.setInputFiles('#cropPdfFileInput', await makePdf('trim', 2));
  await expect(page.locator('#cropPdfBtn')).toBeEnabled();
  // Margins chosen so the sample text (near the top left of the page) stays inside the kept area
  await setMargins(page, { Left: 5, Top: 5, Right: 10, Bottom: 20 });
  const out = await download(page, '#cropPdfBtn');
  for (const b of await boxesOf(out)) { near(b.crop, [29.75, 168.4, 505.75, 631.5]); near(b.media, [29.75, 168.4, 505.75, 631.5]); }
  expect((await pageTexts(out))[0]).toContain('page 1');
});

test('crop this page only leaves the other page alone', async ({ page }) => {
  await openTool(page, 'croppdf');
  await page.setInputFiles('#cropPdfFileInput', await makePdf('solo', 2));
  await expect(page.locator('#cropPdfBtn')).toBeEnabled();
  await page.click('#nextPage');
  await page.check('input[name="cropScope"][value="page"]');
  await setMargins(page, { Left: 10, Top: 20, Right: 10, Bottom: 0 });
  const [first, second] = await boxesOf(await download(page, '#cropPdfBtn'));
  near(first.crop, [0, 0, 595, 842]);
  near(second.crop, [59.5, 0, 476, 673.6]);
});

test('crop respects a rotated page', async ({ page }) => {
  const doc = await PDFDocument.create();
  const pg = doc.addPage([595, 842]); pg.setRotation(degrees(90)); pg.drawText('sideways page', { x: 50, y: 780, size: 18 });
  const file = path.join(tmp, 'rotated.pdf'); fs.writeFileSync(file, await doc.save());
  await openTool(page, 'croppdf');
  await page.setInputFiles('#cropPdfFileInput', file);
  await expect(page.locator('#cropPdfBtn')).toBeEnabled();
  await setMargins(page, { Right: 50, Bottom: 50 });                 // the top left quarter as displayed
  const [b] = await boxesOf(await download(page, '#cropPdfBtn'));
  near(b.crop, [0, 0, 297.5, 421]);
});

test('dragging on the page draws the crop box', async ({ page }) => {
  await openTool(page, 'croppdf');
  await page.setInputFiles('#cropPdfFileInput', await makePdf('drag', 1));
  await expect(page.locator('#cropLayer')).toHaveClass(/active/);
  const box = await page.locator('#cropLayer').boundingBox();
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.1);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.6, { steps: 5 });
  await page.mouse.up();
  const val = async id => +(await page.inputValue(id));
  for (const [id, want] of [['#cropLeft', 20], ['#cropTop', 10], ['#cropRight', 20], ['#cropBottom', 40]]) {
    expect(Math.abs((await val(id)) - want), id).toBeLessThanOrEqual(2);
  }
});

test('pageViewBox is the crop box inside the media box, whichever way round', async ({ page }) => {
  const media = { x: 0, y: 0, width: 612, height: 792 };
  const rows = [
    [{ x: -10, y: 0, width: 700, height: 900 }, media, [0, 0, 612, 792]],              // crop box sticks out past the page
    [{ x: 612, y: 792, width: -612, height: -792 }, media, [0, 0, 612, 792]],          // reversed corners
    [{ x: 100, y: 100, width: 200, height: 300 }, media, [100, 100, 200, 300]],        // ordinary smaller crop box
    [{ x: 900, y: 900, width: 50, height: 50 }, media, [0, 0, 612, 792]],              // nowhere near the page
  ];
  for (const [crop, med, want] of rows) {
    const r = await page.evaluate(a => pageViewBox(...a), [crop, med]);
    expect([r.x, r.y, r.width, r.height], JSON.stringify(crop)).toEqual(want);
  }
});

test('crop uses the visible page when the crop box sticks out past it', async ({ page }) => {
  const doc = await PDFDocument.create();
  const pg = doc.addPage([595, 842]); pg.setCropBox(-50, -50, 700, 950); pg.drawText('wide crop box', { x: 100, y: 700, size: 18 });
  const file = path.join(tmp, 'sticks-out.pdf'); fs.writeFileSync(file, await doc.save());
  await openTool(page, 'croppdf');
  await page.setInputFiles('#cropPdfFileInput', file);
  await expect(page.locator('#cropPdfBtn')).toBeEnabled();
  await setMargins(page, { Left: 10 });
  const [b] = await boxesOf(await download(page, '#cropPdfBtn'));
  near(b.crop, [59.5, 0, 535.5, 842]);
});

test('crop keeps trim, bleed and art boxes inside the new page', async ({ page }) => {
  const doc = await PDFDocument.create();
  const pg = doc.addPage([595, 842]); pg.setTrimBox(0, 0, 595, 842); pg.setBleedBox(0, 0, 595, 842); pg.setArtBox(0, 0, 595, 842);
  pg.drawText('print boxes', { x: 200, y: 400, size: 18 });
  const file = path.join(tmp, 'print-boxes.pdf'); fs.writeFileSync(file, await doc.save());
  await openTool(page, 'croppdf');
  await page.setInputFiles('#cropPdfFileInput', file);
  await expect(page.locator('#cropPdfBtn')).toBeEnabled();
  await setMargins(page, { Left: 10, Right: 10 });
  const out = await PDFDocument.load(fs.readFileSync(await download(page, '#cropPdfBtn')));
  const p = out.getPages()[0];
  for (const box of [p.getTrimBox(), p.getBleedBox(), p.getArtBox()]) near(box, [59.5, 0, 476, 842]);
});

test('a narrow box dragged near the edge keeps its exact width', async ({ page }) => {
  await openTool(page, 'croppdf');
  await page.setInputFiles('#cropPdfFileInput', await makePdf('narrow', 1));
  await expect(page.locator('#cropLayer')).toHaveClass(/active/);
  const box = await page.locator('#cropLayer').boundingBox();
  await page.mouse.move(box.x + box.width * 0.02, box.y + box.height * 0.1);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.08, box.y + box.height * 0.9, { steps: 5 });
  await page.mouse.up();
  expect(Math.abs(+(await page.inputValue('#cropRight')) - 92)).toBeLessThanOrEqual(1);   // used to be squeezed to 90
  expect(Math.abs(+(await page.inputValue('#cropLeft')) - 2)).toBeLessThanOrEqual(1);
  await expect(page.locator('#cropPdfBtn')).toBeEnabled();
});

test('crop radio buttons are grouped and labelled', async ({ page }) => {
  await openTool(page, 'croppdf');
  await page.setInputFiles('#cropPdfFileInput', await makePdf('labels', 1));
  await expect(page.locator('#cropPdfControls fieldset legend')).toContainText('Apply to');
});

test('crop refuses to remove the whole page', async ({ page }) => {
  await openTool(page, 'croppdf');
  await page.setInputFiles('#cropPdfFileInput', await makePdf('gone', 1));
  await expect(page.locator('#cropPdfControls')).toBeVisible();
  await setMargins(page, { Left: 60, Right: 40 });
  await expect(page.locator('#cropPdfBtn')).toBeDisabled();
});

/* ── TXT to PDF ── */
test('wrapPlainText table', async ({ page }) => {
  const rows = [
    [['hello world', 50], ['hello', 'world']],
    [['abcdefghij', 50], ['abcde', 'fghij']],
    [['', 50], ['']],
    [['a\n\nb', 50], ['a', '', 'b']],
    [['a\tb', 500], ['a    b']],
  ];
  for (const [[text, width], want] of rows) {
    expect(await page.evaluate(([t, w]) => wrapPlainText(t, s => s.length * 10, w), [text, width]), JSON.stringify(text)).toEqual(want);
  }
});

test('wrapPlainText splits a very long word in linear time', async ({ page }) => {
  const r = await page.evaluate(() => {
    let work = 0;
    const lines = wrapPlainText('x'.repeat(2000), s => { work += s.length; return s.length * 10; }, 50);
    return { work, lines: lines.length };
  });
  expect(r.lines).toBe(400);
  expect(r.work).toBeLessThan(40000);
});

const makeText = async (page, text) => { await openTool(page, 'txttopdf'); await page.fill('#txtInput', text); };

test('TXT to PDF makes real text across pages', async ({ page }) => {
  await makeText(page, Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join('\n'));
  const texts = await pageTexts(await download(page, '#txtBtn'));
  expect(texts.length).toBeGreaterThan(1);
  expect(texts[0]).toContain('line 1');
  expect(texts[texts.length - 1]).toContain('line 200');
});

test('TXT to PDF keeps a very long word inside the page', async ({ page }) => {
  const word = 'abcdefghij'.repeat(40);
  await makeText(page, `start ${word} end`);
  const joined = (await pageTexts(await download(page, '#txtBtn'))).join('').replace(/\s+/g, '');
  expect(joined).toContain(word);
});

test('TXT to PDF handles a 20,000 character word without freezing', async ({ page }) => {
  const word = 'abcdefghij'.repeat(2000);
  await makeText(page, word);
  const joined = (await pageTexts(await download(page, '#txtBtn'))).join('').replace(/\s+/g, '');
  expect(joined).toBe(word);
});

test('TXT to PDF replaces characters it cannot draw and says so', async ({ page }) => {
  await makeText(page, '日本語 test');
  const out = await download(page, '#txtBtn');
  await expect(page.locator('#toast')).toContainText('3 characters');
  expect((await pageTexts(out))[0]).toContain('test');
});

test('TXT to PDF needs some text', async ({ page }) => {
  await openTool(page, 'txttopdf');
  await expect(page.locator('#txtBtn')).toBeDisabled();
  await page.fill('#txtInput', '   ');
  await expect(page.locator('#txtBtn')).toBeDisabled();
  await page.fill('#txtInput', 'hello');
  await expect(page.locator('#txtBtn')).toBeEnabled();
});

test('TXT to PDF loads a text file', async ({ page }) => {
  const f = path.join(tmp, 'notes.txt'); fs.writeFileSync(f, 'from a file');
  await openTool(page, 'txttopdf');
  await page.setInputFiles('#txtFileInput', f);
  await expect(page.locator('#txtInput')).toHaveValue('from a file');
  expect(await download(page, '#txtBtn')).toContain('notes.pdf');
});

test('decodeText reads UTF-8, UTF-16 and Windows-1252 files', async ({ page }) => {
  const rows = [
    [[0xc3, 0xa9], 'é'], [[0xef, 0xbb, 0xbf, 0x41], 'A'], [[0xe9], 'é'],
    [[0xff, 0xfe, 0x41, 0x00, 0x42, 0x00], 'AB'], [[0xfe, 0xff, 0x00, 0x41, 0x00, 0x42], 'AB'],
  ];
  for (const [bytes, want] of rows) {
    expect(await page.evaluate(b => decodeText(new Uint8Array(b)), bytes), JSON.stringify(bytes)).toBe(want);
  }
});

test('TXT to PDF opens an older Windows text file', async ({ page }) => {
  await openTool(page, 'txttopdf');
  await page.setInputFiles('#txtFileInput', { name: 'latin.txt', mimeType: 'text/plain', buffer: Buffer.from([0x63, 0x61, 0x66, 0xe9]) });
  await expect(page.locator('#txtInput')).toHaveValue('café');
});

test('TXT to PDF starts a new page at a form feed', async ({ page }) => {
  await makeText(page, 'first part\fsecond part');
  const texts = await pageTexts(await download(page, '#txtBtn'));
  expect(texts).toHaveLength(2);
  expect(texts[0]).toContain('first part');
  expect(texts[1]).toContain('second part');
  await expect(page.locator('#toast')).not.toContainText('could not be drawn');
});

test('TXT to PDF forgets the old file name once the box is cleared', async ({ page }) => {
  const f = path.join(tmp, 'oldname.txt'); fs.writeFileSync(f, 'from a file');
  await openTool(page, 'txttopdf');
  await page.setInputFiles('#txtFileInput', f);
  await expect(page.locator('#txtInput')).toHaveValue('from a file');
  await page.fill('#txtInput', '');
  await page.fill('#txtInput', 'something new');
  expect(await download(page, '#txtBtn')).toContain('text.pdf');
});

/* ── Previews and icons on the server tools ── */
// These tools build their file chooser on click, so tests answer it
async function chooseFor(page, zone, file) {
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click(`#${zone}`)]);
  await fc.setFiles(file);
}
const quietServer = page => mockServer(page, route => route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, body: 'ok' }));

test('the PDF icon does not use the stock glyph that draws PNG', async ({ page }) => {
  await openTool(page, 'merge');
  const icon = await page.evaluate(() => {
    const cs = getComputedStyle(document.querySelector('#previewPlaceholder i'), '::before');
    return { content: cs.content, mask: cs.webkitMaskImage || cs.maskImage };
  });
  expect(icon.content).toBe('""');                  // no icon-font character at all
  expect(icon.mask).toContain('svg');                // our own PDF shape instead
});

for (const [tool, zone] of [['pdftoword', 'pdftowordUploadZone'], ['pdftoexcel', 'pdftoexcelUploadZone'], ['pdftopptx', 'pdftopptxUploadZone']]) {
  test(`${tool} shows a preview of the PDF`, async ({ page }) => {
    await quietServer(page);
    await openTool(page, tool);
    await chooseFor(page, zone, await makePdf('shown', 2));
    await expect(page.locator('#previewCanvas')).toBeVisible();
    await expect(page.locator('#pageIndicator')).toContainText('1 / 2');
    await expect(page.locator('#previewPlaceholder')).toBeHidden();
    await expect(page.locator('#downloadBtn')).toBeDisabled();        // this tool downloads its own converted file
    allowServerOnly();
  });
}

test('changing the file clears the server tool preview', async ({ page }) => {
  await quietServer(page);
  await openTool(page, 'pdftoexcel');
  await chooseFor(page, 'pdftoexcelUploadZone', await makePdf('gone', 1));
  await expect(page.locator('#previewCanvas')).toBeVisible();
  await page.click('#change-pdftoexcel');
  await expect(page.locator('#previewCanvas')).toBeHidden();
  await expect(page.locator('#previewPlaceholderText')).toHaveText('Your pages will appear here');
  allowServerOnly();
});

test('a locked PDF explains why there is no preview', async ({ page }) => {
  await quietServer(page);
  await openTool(page, 'pdftoword');
  await chooseFor(page, 'pdftowordUploadZone', fixture('locked.pdf'));
  await expect(page.locator('#previewPlaceholderText')).toContainText('locked');
  await expect(page.locator('#previewCanvas')).toBeHidden();
  await expect(page.locator('#pdftowordBtn')).toBeEnabled();         // the file is still accepted
  allowServerOnly();
});

test('a file that cannot be previewed says so plainly', async ({ page }) => {
  await quietServer(page);
  await openTool(page, 'pdftoexcel');
  await chooseFor(page, 'pdftoexcelUploadZone', fakeLocked());
  await expect(page.locator('#previewPlaceholderText')).toContainText('No preview is available');
  await expect(page.locator('#pdftoexcelBtn')).toBeEnabled();
  allowServerOnly();
});

test('Unlock explains that locked files have no preview, and other tools go back to normal', async ({ page }) => {
  await quietServer(page);
  await openTool(page, 'unlock');
  await expect(page.locator('#previewPlaceholderText')).toContainText('Locked PDFs cannot be previewed');
  await page.click('#homeBtn');
  await openTool(page, 'split');
  await expect(page.locator('#previewPlaceholderText')).toHaveText('Your pages will appear here');
  allowServerOnly();
});

/* ── Add Text, and shared global names ── */
test('Add Text puts typed text on the page as real text', async ({ page }) => {
  await openTool(page, 'text');
  await page.setInputFiles('#textFileInput', await makePdf('typed', 1));
  await expect(page.locator('#textBoxLayer')).toHaveClass(/active/);
  await page.locator('#textBoxLayer').click({ position: { x: 60, y: 200 } });
  await page.keyboard.type('Hello typed text');
  await expect(page.locator('#addTextBtn')).toBeEnabled();
  const out = await download(page, '#addTextBtn');
  expect((await pageTexts(out))[0]).toContain('Hello typed text');
});

// Every script shares one global scope, so a second definition of a name silently replaces the first
test('no two scripts define the same global name', async () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script[^>]+src="(js\/[^"]+)"/g)].map(m => m[1]);
  expect(scripts.length).toBeGreaterThan(10);
  const seen = new Map(), clashes = [];
  for (const file of scripts) {
    const names = new Set();
    for (const line of fs.readFileSync(path.join(__dirname, '..', file), 'utf8').split('\n')) {
      const m = /^(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(|^(?:const|let|var|class)\s+([A-Za-z_$][\w$]*)\b/.exec(line);
      if (m) names.add(m[1] || m[2]);
    }
    for (const name of names) {
      if (seen.has(name)) clashes.push(`${name} is defined in both ${seen.get(name)} and ${file}`);
      else seen.set(name, file);
    }
  }
  expect(clashes).toEqual([]);
});

/* ── Edit PDF workspace ── */
async function wsWith(page, pdf) {
  await page.click('#openWorkspace');
  await page.setInputFiles('#wsFileInput', pdf);
  await expect(page.locator('#wsPageCanvas')).toBeVisible();
  await expect(page.locator('#wsPageCanvas')).toHaveAttribute('data-page', '0');     // the first draw has finished
}

test('workspace opens from the home page and returns home', async ({ page }) => {
  await page.click('#openWorkspace');
  await expect(page.locator('#workspaceScreen')).toBeVisible();
  await expect(page.locator('#homeScreen')).toBeHidden();
  await expect(page.locator('#homeBtn')).toBeVisible();
  await page.click('#homeBtn');
  await expect(page.locator('#homeScreen')).toBeVisible();
  await expect(page.locator('#workspaceScreen')).toBeHidden();
});

test('the Choose PDF icon in the workspace matches its label', async ({ page }) => {
  await page.click('#openWorkspace');
  const size = sel => page.locator(sel).evaluate(e => ({ font: getComputedStyle(e).fontSize, color: getComputedStyle(e).color }));
  expect(await size('#wsDrop button i')).toEqual(await size('#wsDrop button'));
  expect((await size('#wsDrop > i')).font).toBe('34px');                    // the large file icon above keeps its size
});

test('workspace loads a PDF and shows its pages', async ({ page }) => {
  await wsWith(page, await makePdf('ws', 3));
  await expect(page.locator('#wsThumbs .ws-thumb')).toHaveCount(3);
  await expect(page.locator('#wsFileName')).toContainText('ws.pdf');
  await expect(page.locator('#wsPageCanvas')).toHaveAttribute('data-page', '0');
  await page.locator('#wsThumbs .ws-thumb').nth(1).click();
  await expect(page.locator('#wsPageCanvas')).toHaveAttribute('data-page', '1');
  await expect(page.locator('#wsThumbs .ws-thumb').nth(1)).toHaveAttribute('aria-current', 'true');
});

test('workspace thumbnails render lazily', async ({ page }) => {
  await wsWith(page, await makePdf('big', 60));
  await expect(page.locator('.ws-thumb canvas[data-drawn]').first()).toBeVisible();
  await page.waitForTimeout(500);
  expect(await page.locator('.ws-thumb canvas[data-drawn]').count()).toBeLessThan(25);
});

test('workspace refuses a locked PDF', async ({ page }) => {
  await page.click('#openWorkspace');
  await page.setInputFiles('#wsFileInput', fixture('locked.pdf'));
  await expect(page.locator('#toast')).toContainText('locked');
  await expect(page.locator('#wsDrop')).toBeVisible();
});

test('the home page keeps all of its tools', async ({ page }) => {
  await expect(page.locator('.tool-card')).toHaveCount(26);
  await expect(page.locator('#openWorkspace')).toBeVisible();
});

/* ── Workspace changes, undo and redo ── */
const wsAddRedact = (page, pg = 0, extra = {}) =>
  page.evaluate(([pg, extra]) => wsAdd({ kind: 'redact', page: pg, x: 0.1, y: 0.1, w: 0.2, h: 0.05, label: 'Redaction', ...extra }), [pg, extra]);

test('workspace can add, undo and redo a change', async ({ page }) => {
  await wsWith(page, await makePdf('m', 3));
  await wsAddRedact(page);
  expect(await page.evaluate(() => wsItemsOf(0).length)).toBe(1);
  await expect(page.locator('#wsChanges')).toContainText('Redaction');
  await page.evaluate(() => wsUndo());
  expect(await page.evaluate(() => wsItemsOf(0).length)).toBe(0);
  await expect(page.locator('#wsChanges')).toContainText('Nothing yet');
  await page.evaluate(() => wsRedo());
  expect(await page.evaluate(() => wsItemsOf(0).length)).toBe(1);
});

test('the undo and redo buttons follow the stack', async ({ page }) => {
  await wsWith(page, await makePdf('m', 1));
  await expect(page.locator('#wsUndo')).toBeDisabled();
  await wsAddRedact(page);
  await expect(page.locator('#wsUndo')).toBeEnabled();
  await page.click('#wsUndo');
  await expect(page.locator('#wsRedo')).toBeEnabled();
  await page.click('#wsRedo');
  expect(await page.evaluate(() => WS.items.length)).toBe(1);
});

test('a new change clears redo', async ({ page }) => {
  await wsWith(page, await makePdf('m', 1));
  await wsAddRedact(page); await page.evaluate(() => wsUndo()); await wsAddRedact(page);
  expect(await page.evaluate(() => WS.redo.length)).toBe(0);
});

test('removing the selected item clears the selection', async ({ page }) => {
  await wsWith(page, await makePdf('m', 1));
  const id = await wsAddRedact(page);
  await page.evaluate(i => wsSelect(i), id);
  expect(await page.evaluate(() => WS.selId)).toBe(id);
  await page.evaluate(i => wsRemove(i), id);
  expect(await page.evaluate(() => WS.selId)).toBeNull();
  await page.evaluate(() => wsUndo());                       // the item is back, but not selected again
  expect(await page.evaluate(() => WS.selId)).toBeNull();
});

test('changes are listed in the order they are applied, and can be removed from the list', async ({ page }) => {
  await wsWith(page, await makePdf('m', 2));
  await page.evaluate(() => wsAdd({ kind: 'text', page: 1, x: 0.2, y: 0.2, w: 0, h: 0, text: 'hello', label: 'Text box: hello' }));
  await wsAddRedact(page);
  const text = await page.locator('#wsChanges').textContent();
  expect(text.indexOf('Redactions')).toBeGreaterThan(-1);
  expect(text.indexOf('Redactions')).toBeLessThan(text.indexOf('Added items'));
  await page.locator('#wsChanges [data-ws-rm]').first().click();       // the redaction comes first in the list
  expect(await page.evaluate(() => WS.items.map(i => i.kind))).toEqual(['text']);
});

test('thumbnails show how many changes each page has', async ({ page }) => {
  await wsWith(page, await makePdf('m', 3));
  await wsAddRedact(page, 0); await wsAddRedact(page, 2); await wsAddRedact(page, 2);
  await expect(page.locator('.ws-thumb').nth(0).locator('.ws-flag.on')).toHaveText('1');
  await expect(page.locator('.ws-thumb').nth(1).locator('.ws-flag.on')).toHaveCount(0);
  await expect(page.locator('.ws-thumb').nth(2).locator('.ws-flag.on')).toHaveText('2');
});

test('the download button counts the changes and is off with none', async ({ page }) => {
  await wsWith(page, await makePdf('m', 1));
  await expect(page.locator('#wsDownload')).toBeDisabled();
  await wsAddRedact(page); await wsAddRedact(page);
  await expect(page.locator('#wsDownload')).toBeEnabled();
  await expect(page.locator('#wsCount')).toHaveText('2');
});

test('opening another PDF resets the workspace', async ({ page }) => {
  await wsWith(page, await makePdf('first', 2));
  await wsAddRedact(page);
  await page.click('#wsUndo');
  await page.setInputFiles('#wsFileInput', await makePdf('second', 1));
  await expect(page.locator('#wsFileName')).toContainText('second.pdf');
  expect(await page.evaluate(() => [WS.items.length, WS.undo.length, WS.redo.length, WS.selId])).toEqual([0, 0, 0, null]);
});

/* ── Workspace: placed items, move and resize ── */
const wsAddBoxes = page => page.evaluate(() => {
  wsAdd({ kind: 'redact', page: 0, x: 0.3, y: 0.3, w: 0.2, h: 0.06, label: 'Redaction' });
  wsAdd({ kind: 'image', page: 0, x: 0.2, y: 0.55, w: 0.25, h: 0.17, label: 'Image' });
});
const wsFirst = (page, kind) => page.evaluate(k => { const i = WS.items.find(x => x.kind === k); return { x: i.x, y: i.y, w: i.w, h: i.h }; }, kind);
const layerBox = page => page.locator('#wsLayer').boundingBox();
async function wsDrag(page, locator, dx, dy) {
  await locator.scrollIntoViewIfNeeded();                  // the stage scrolls, so bring the handle into view first
  const b = await locator.boundingBox(), cx = b.x + b.width / 2, cy = b.y + b.height / 2;
  await page.mouse.move(cx, cy); await page.mouse.down(); await page.mouse.move(cx + dx, cy + dy, { steps: 6 }); await page.mouse.up();
}

test('dragging the handle moves an item and is one undo step', async ({ page }) => {
  await wsWith(page, await makePdf('m', 1)); await wsAddBoxes(page);
  const lb = await layerBox(page), before = await wsFirst(page, 'redact');
  await wsDrag(page, page.locator('.ws-redact .ws-grip'), 120, 80);
  const after = await wsFirst(page, 'redact');
  expect(Math.abs(after.x - (before.x + 120 / lb.width))).toBeLessThan(0.01);
  expect(Math.abs(after.y - (before.y + 80 / lb.height))).toBeLessThan(0.01);
  await page.evaluate(() => wsUndo());
  expect(await wsFirst(page, 'redact')).toEqual(before);
});

test('arrow keys nudge a focused handle and merge into one undo step', async ({ page }) => {
  await wsWith(page, await makePdf('m', 1)); await wsAddBoxes(page);
  const lb = await layerBox(page), before = await wsFirst(page, 'redact');
  await page.locator('.ws-redact .ws-grip').focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowDown');
  const after = await wsFirst(page, 'redact');
  expect(Math.abs(after.x - (before.x + 4 / lb.width))).toBeLessThan(0.002);
  expect(Math.abs(after.y - (before.y + 16 / lb.height))).toBeLessThan(0.002);
  await page.evaluate(() => wsUndo());
  expect(await wsFirst(page, 'redact')).toEqual(before);
});

test('items cannot leave the page', async ({ page }) => {
  await wsWith(page, await makePdf('m', 1)); await wsAddBoxes(page);
  await wsDrag(page, page.locator('.ws-redact .ws-grip'), 3000, 3000);
  let r = await wsFirst(page, 'redact');
  expect(r.x).toBeCloseTo(1 - r.w, 2); expect(r.y).toBeCloseTo(1 - r.h, 2);
  await wsDrag(page, page.locator('.ws-redact .ws-grip'), -3000, -3000);
  r = await wsFirst(page, 'redact');
  expect(r.x).toBeCloseTo(0, 2); expect(r.y).toBeCloseTo(0, 2);
});

test('resizing an image changes its size and keeps a minimum', async ({ page }) => {
  await wsWith(page, await makePdf('m', 1)); await wsAddBoxes(page);
  const lb = await layerBox(page), before = await wsFirst(page, 'image');
  await wsDrag(page, page.locator('.ws-image .ws-rz'), 60, 40);
  const grown = await wsFirst(page, 'image');
  expect(grown.w).toBeGreaterThan(before.w); expect(grown.h).toBeGreaterThan(before.h);
  expect(Math.abs(grown.h / grown.w - before.h / before.w)).toBeLessThan(0.02);      // the picture keeps its shape
  await wsDrag(page, page.locator('.ws-image .ws-rz'), -3000, -3000);
  const small = await wsFirst(page, 'image');
  expect(small.w * lb.width).toBeGreaterThanOrEqual(39);
  expect(small.w * lb.width).toBeLessThan(50);
});

test('items follow a window resize', async ({ page }) => {
  await wsWith(page, await makePdf('m', 1)); await wsAddBoxes(page);
  const centre = async () => { const o = await page.locator('.ws-redact').boundingBox(), l = await layerBox(page); return (o.x + o.width / 2 - l.x) / l.width; };
  const first = await centre();
  const w0 = (await layerBox(page)).width;
  await page.setViewportSize({ width: 820, height: 800 });
  await expect.poll(async () => Math.round((await layerBox(page)).width)).not.toBe(Math.round(w0));
  expect(Math.abs((await centre()) - first)).toBeLessThan(0.01);
});

test('Delete removes the selected item', async ({ page }) => {
  await wsWith(page, await makePdf('m', 1)); await wsAddBoxes(page);
  await page.locator('.ws-redact').click({ position: { x: 4, y: 4 } });
  expect(await page.evaluate(() => WS.selId)).not.toBeNull();
  await page.keyboard.press('Delete');
  expect(await page.evaluate(() => WS.items.map(i => i.kind))).toEqual(['image']);
});

/* ── Workspace: Add text that matches the page ── */
async function makeFontPdf(name, fontName, size, color = rgb(0, 0, 0)) {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts[fontName]), p = doc.addPage([595, 842]);
  for (let i = 0; i < 6; i++) p.drawText(`${name} sample line ${i + 1} of the page`, { x: 60, y: 780 - i * 26, size, font, color });
  const file = path.join(tmp, `${name}.pdf`); fs.writeFileSync(file, await doc.save()); return file;
}
async function wsPlaceText(page, fx = 0.3, fy = 0.4) {
  await page.click('[data-ws-tool="text"]');
  const b = await page.locator('.ws-page').boundingBox();
  await page.locator('.ws-page').click({ position: { x: b.width * fx, y: b.height * fy } });      // scrolls the point into view first
  await expect(page.locator('.ws-text .ws-txt').last()).toBeFocused();
}
const wsTextLook = page => page.evaluate(() => {
  const t = document.querySelector('.ws-text .ws-txt'), c = getComputedStyle(t);
  return { size: parseFloat(c.fontSize), family: c.fontFamily, weight: c.fontWeight, color: c.color, pt: parseFloat(getComputedStyle(document.getElementById('wsStage')).getPropertyValue('--ws-pt')) };
});

test('wsFamilyFor picks the closest built-in family', async ({ page }) => {
  const rows = [
    [['Times-Roman'], 'Times New Roman'], [['TimesNewRomanPSMT'], 'Times New Roman'], [['Georgia'], 'Times New Roman'],
    [['Courier'], 'Courier New'], [['Consolas'], 'Courier New'],
    [['Calibri'], 'Arial'], [['Helvetica'], 'Arial'], [[''], 'Arial'],
    [['', 'serif'], 'Times New Roman'], [['', 'monospace'], 'Courier New'], [['MinionPro', 'serif'], 'Times New Roman'], [['Calibri', 'serif'], 'Arial'],
    [['FranklinGothic-Book'], 'Arial'], [['Franklin Gothic Book'], 'Arial'], [['MicrosoftSansSerif'], 'Arial'], [['Microsoft Sans Serif'], 'Arial'],
    [['BookAntiqua'], 'Times New Roman'], [['Bookman Old Style'], 'Times New Roman'], [['Noto Serif'], 'Times New Roman'],
  ];
  for (const [args, want] of rows) expect(await page.evaluate(a => wsFamilyFor(...a), args), JSON.stringify(args)).toBe(want);
});

test('the cover under an edited line follows the page, not the letters', async ({ page }) => {
  // The title slide: white letters on a blue that gets lighter from left to right (every column a different blue)
  const gradient = await page.evaluate(() => {
    const w = 200, h = 24, d = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const text = y > 5 && y < 18 && x % 4 < 3 && x > 20 && x < 180, i = (y * w + x) * 4;
      const c = text ? [255, 255, 255] : [10 + Math.floor(x / 4), 80 + Math.floor(x / 5), 130 + Math.floor(x / 3)];
      d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255;
    }
    return wsBgFromPixels(d, w, h, wsHexRgb('#ffffff'));
  });
  expect(gradient).toMatch(/^linear-gradient\(to right, #[0-9a-f]{6}, #[0-9a-f]{6}\)$/);
  expect(gradient).not.toContain('#ffffff');
  // Black letters on a flat white page stay a flat white
  const flat = await page.evaluate(() => {
    const w = 120, h = 20, d = new Uint8ClampedArray(w * h * 4).fill(255);
    for (let y = 5; y < 15; y++) for (let x = 10; x < 110; x += 2) { const i = (y * w + x) * 4; d[i] = d[i + 1] = d[i + 2] = 0; }
    return wsBgFromPixels(d, w, h, wsHexRgb('#000000'));
  });
  expect(flat).toBe('#ffffff');
  // A grey panel behind dark blue letters stays that grey
  const panel = await page.evaluate(() => {
    const w = 120, h = 20, d = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const text = y > 4 && y < 16 && x % 3 === 0, c = text ? [20, 80, 110] : [235, 236, 237], i = (y * w + x) * 4;
      d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255;
    }
    return wsBgFromPixels(d, w, h, wsHexRgb('#145070'));
  });
  expect(panel).toBe('#ebeced');
});

test('wsResolveStyle takes match values from the page and keeps explicit ones', async ({ page }) => {
  const ref = { font: 'Times New Roman', size: 12, color: '#112233' };
  expect(await page.evaluate(r => wsResolveStyle({ font: 'match', size: 'match', color: 'match', bold: false, italic: true }, r), ref))
    .toEqual({ font: 'Times New Roman', size: 12, color: '#112233', bold: false, italic: true });
  expect(await page.evaluate(r => wsResolveStyle({ font: 'Courier New', size: 20, color: '#ff0000', bold: true, italic: false }, r), ref))
    .toEqual({ font: 'Courier New', size: 20, color: '#ff0000', bold: true, italic: false });
});

test('wsFontNote says when the page font had to be replaced', async ({ page }) => {
  const note = (n, f) => page.evaluate(a => wsFontNote(...a), [n, f]);
  expect(await note('Helvetica', 'Arial')).toBe('');
  expect(await note('ArialMT', 'Arial')).toBe('');
  expect(await note('Times-Roman', 'Times New Roman')).toBe('');
  expect(await note('ABCDEF+Calibri-Bold', 'Arial')).toBe('Page font: Calibri. Using Arial, the closest built-in.');
  expect(await note('Garamond', 'Times New Roman')).toContain('Garamond');
});

test('added text matches a Helvetica 11 pt page', async ({ page }) => {
  await wsWith(page, await makeFontPdf('helv', 'Helvetica', 11));
  await wsPlaceText(page);
  const ref = await page.evaluate(() => WS.items[0].ref);
  expect(ref.font).toBe('Arial'); expect(Math.abs(ref.size - 11)).toBeLessThan(0.5);
  const look = await wsTextLook(page);
  expect(Math.abs(look.size - 11 * look.pt)).toBeLessThan(0.5);
  expect(look.family).toContain('Arial');
});

test('added text matches a Times 12 pt page', async ({ page }) => {
  await wsWith(page, await makeFontPdf('times', 'TimesRoman', 12));
  await wsPlaceText(page);
  const ref = await page.evaluate(() => WS.items[0].ref);
  expect(ref.font).toBe('Times New Roman'); expect(Math.abs(ref.size - 12)).toBeLessThan(0.5);
  expect(((await wsTextLook(page)).family)).toContain('Times');
});

test('added text copies the colour of the page text', async ({ page }) => {
  await wsWith(page, await makeFontPdf('red', 'Helvetica', 14, rgb(0.8, 0, 0)));
  await wsPlaceText(page);
  const [r, g, b] = await page.evaluate(() => { const h = WS.items[0].ref.color; return [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)); });
  expect(r).toBeGreaterThan(150); expect(g).toBeLessThan(80); expect(b).toBeLessThan(80);
});

test('added text on a page without text uses the default', async ({ page }) => {
  await wsWith(page, await makePdf('blank', 1));
  await page.evaluate(() => { /* makePdf draws text, so use an empty page instead */ });
  const doc = await PDFDocument.create(); doc.addPage([595, 842]);
  const empty = path.join(tmp, 'empty.pdf'); fs.writeFileSync(empty, await doc.save());
  await page.setInputFiles('#wsFileInput', empty);
  await expect(page.locator('#wsFileName')).toContainText('empty.pdf');
  await expect(page.locator('#wsPageCanvas')).toHaveAttribute('data-page', '0');
  await wsPlaceText(page);
  const ref = await page.evaluate(() => WS.items[0].ref);
  expect([ref.font, ref.size]).toEqual(['Arial', 11]);
});

test('changing the style updates the box and the changes list', async ({ page }) => {
  await wsWith(page, await makeFontPdf('style', 'Helvetica', 11));
  await wsPlaceText(page);
  await page.selectOption('#wsInspector select[data-ws-k="font"]', 'Courier New');
  await page.click('[data-ws-step="1"]'); await page.click('[data-ws-step="1"]');
  await page.click('[data-ws-style="bold"]'); await page.click('[data-ws-color="#c0262d"]');
  const spec = await page.evaluate(() => WS.items[0].spec);
  expect(spec).toMatchObject({ font: 'Courier New', size: 13, bold: true, color: '#c0262d' });
  const look = await wsTextLook(page);
  expect(look.weight).toBe('700'); expect(look.color).toBe('rgb(192, 38, 45)'); expect(look.family).toContain('Courier');
  expect(Math.abs(look.size - 13 * look.pt)).toBeLessThan(0.5);
  await expect(page.locator('#wsChanges')).toContainText('Courier New 13 pt, bold');
  expect(await page.evaluate(() => WS.items.length)).toBe(1);                          // the empty box was kept while styling
});

test('use this style for new boxes', async ({ page }) => {
  await wsWith(page, await makeFontPdf('dflt', 'Helvetica', 11));
  await wsPlaceText(page, 0.3, 0.4);
  await page.selectOption('#wsInspector select[data-ws-k="font"]', 'Times New Roman');
  await page.click('[data-ws-style="italic"]');
  await page.click('[data-ws-usedefault]');
  await page.keyboard.type('first'); await page.keyboard.press('Escape');
  await wsPlaceText(page, 0.3, 0.6);
  expect(await page.evaluate(() => WS.items[WS.items.length - 1].spec)).toMatchObject({ font: 'Times New Roman', italic: true });
});

test('empty text boxes disappear without leaving a trace', async ({ page }) => {
  await wsWith(page, await makePdf('t', 1));
  await wsPlaceText(page);
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => [WS.items.length, WS.undo.length])).toEqual([0, 0]);
});

test('typing then leaving makes one undo step', async ({ page }) => {
  await wsWith(page, await makePdf('t', 1));
  await wsPlaceText(page);
  await page.keyboard.type('Hello there'); await page.keyboard.press('Escape');
  expect(await page.evaluate(() => [WS.items.length, WS.items[0].text, WS.undo.length])).toEqual([1, 'Hello there', 2]);
  await expect(page.locator('#wsChanges')).toContainText('Hello there');
  await page.evaluate(() => wsUndo());
  expect(await page.evaluate(() => [WS.items.length, WS.items[0].text])).toEqual([1, '']);
  await page.evaluate(() => wsUndo());
  expect(await page.evaluate(() => WS.items.length)).toBe(0);
});

test('Delete inside a text box edits the text and does not remove the box', async ({ page }) => {
  await wsWith(page, await makePdf('t', 1));
  await wsPlaceText(page);
  await page.keyboard.type('abc'); await page.keyboard.press('Delete'); await page.keyboard.press('Backspace');
  expect(await page.evaluate(() => WS.items.length)).toBe(1);
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => WS.items[0].text)).toBe('ab');
});

test('a text box can hold several lines', async ({ page }) => {
  await wsWith(page, await makePdf('t', 1));
  await wsPlaceText(page);
  await page.keyboard.type('one'); await page.keyboard.press('Enter'); await page.keyboard.type('two'); await page.keyboard.press('Escape');
  expect(await page.evaluate(() => WS.items[0].text)).toBe('one\ntwo');
});

test('styling a box after typing keeps what was typed', async ({ page }) => {
  await wsWith(page, await makeFontPdf('keep', 'Helvetica', 11));
  await wsPlaceText(page);
  await page.keyboard.type('Hello');
  await page.click('[data-ws-style="bold"]');                       // leaving the box for the panel must save the text
  await expect(page.locator('.ws-text .ws-txt')).toHaveText('Hello');
  await page.keyboard.type(' world'); await page.keyboard.press('Escape');
  expect(await page.evaluate(() => [WS.items.length, WS.items[0].text, WS.items[0].spec.bold])).toEqual([1, 'Hello world', true]);
});

test('the font menu names the page font briefly', async ({ page }) => {
  await wsWith(page, await makeFontPdf('short', 'TimesRoman', 12));
  await wsPlaceText(page);
  await expect(page.locator('#wsInspector select[data-ws-k="font"] option').first()).toHaveText('Same as page (Times)');
});

/* ── Workspace: Image and Sign ── */
const wsClickPage = async (page, fx, fy) => {
  const b = await page.locator('.ws-page').boundingBox();
  await page.locator('.ws-page').click({ position: { x: b.width * fx, y: b.height * fy } });
};

test('image tool places a chosen picture', async ({ page }) => {
  await wsWith(page, await makePdf('img', 1));
  await page.click('[data-ws-tool="image"]');
  await page.setInputFiles('#wsImageInput', fixture('gps.jpg'));
  await page.waitForFunction(() => WS.pendingImage);
  await wsClickPage(page, 0.4, 0.5);
  const item = await page.evaluate(() => WS.items[0]);
  expect(item.kind).toBe('image');
  const lb = await page.locator('#wsLayer').boundingBox();
  expect(Math.abs(item.w - 0.25)).toBeLessThan(0.01);
  expect(Math.abs((item.h * lb.height) / (item.w * lb.width) - 160 / 240)).toBeLessThan(0.02);   // keeps the photo's shape
  expect(item.src).toMatch(/^data:image\/jpeg/);
  await expect(page.locator('#wsChanges .ws-th')).toHaveCount(1);
  await expect(page.locator('.ws-image img')).toBeVisible();
});

test('image tool without a file asks for one', async ({ page }) => {
  await wsWith(page, await makePdf('img', 1));
  await page.click('[data-ws-tool="image"]');
  await wsClickPage(page, 0.4, 0.5);
  await expect(page.locator('#toast')).toContainText('Choose a picture first.');
  expect(await page.evaluate(() => WS.items.length)).toBe(0);
});

const wsDraw = async page => {
  const b = await page.locator('#wsSignPad').boundingBox();
  await page.mouse.move(b.x + b.width * 0.2, b.y + b.height * 0.6);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.5, b.y + b.height * 0.3, { steps: 6 });
  await page.mouse.move(b.x + b.width * 0.8, b.y + b.height * 0.7, { steps: 6 });
  await page.mouse.up();
};

test('sign tool draws once and places the same signature again', async ({ page }) => {
  await wsWith(page, await makePdf('sig', 1));
  await page.click('[data-ws-tool="sign"]');
  await wsClickPage(page, 0.3, 0.5);
  await expect(page.locator('#wsSignDialog')).toBeVisible();
  await wsDraw(page);
  await page.click('#wsSignUse');
  await expect(page.locator('#wsSignDialog')).toBeHidden();
  const items = await page.evaluate(() => WS.items.map(i => [i.kind, i.src.startsWith('data:image/png')]));
  expect(items).toEqual([['sign', true]]);
  await wsClickPage(page, 0.6, 0.7);
  await expect(page.locator('#wsSignDialog')).toBeHidden();
  const srcs = await page.evaluate(() => WS.items.map(i => i.src));
  expect(srcs).toHaveLength(2); expect(srcs[0]).toBe(srcs[1]);
});

test('an empty signature is refused and Escape closes the dialog', async ({ page }) => {
  await wsWith(page, await makePdf('sig', 1));
  await page.click('[data-ws-tool="sign"]');
  await wsClickPage(page, 0.3, 0.5);
  await page.click('#wsSignUse');
  await expect(page.locator('#toast')).toContainText('Draw your signature first.');
  await expect(page.locator('#wsSignDialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#wsSignDialog')).toBeHidden();
  expect(await page.evaluate(() => WS.items.length)).toBe(0);
});

/* ── Workspace: Redact and Mark up ── */
async function wsDragOnPage(page, fx0, fy0, fx1, fy1) {
  const b = await page.locator('.ws-page').boundingBox();
  await page.mouse.move(b.x + b.width * fx0, b.y + b.height * fy0);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * fx1, b.y + b.height * fy1, { steps: 6 });
  await page.mouse.up();
}

test('drawing a redaction adds a movable item', async ({ page }) => {
  await wsWith(page, await makePdf('red', 1));
  await page.click('[data-ws-tool="redact"]');
  await wsDragOnPage(page, 0.15, 0.2, 0.45, 0.24);
  const items = await page.evaluate(() => WS.items.map(i => ({ kind: i.kind, x: i.x, y: i.y, w: i.w, h: i.h, label: i.label })));
  expect(items).toHaveLength(1);
  expect(items[0].kind).toBe('redact');
  expect(Math.abs(items[0].x - 0.15)).toBeLessThan(0.01); expect(Math.abs(items[0].w - 0.30)).toBeLessThan(0.01);
  expect(Math.abs(items[0].h - 0.04)).toBeLessThan(0.01);
  expect(items[0].label).toMatch(/^Redaction, \d+ by \d+ pt$/);
  await expect(page.locator('.ws-redact .ws-grip')).toHaveCount(1);
  await page.evaluate(() => wsUndo());
  expect(await page.evaluate(() => WS.items.length)).toBe(0);
});

test('tiny redaction drags are ignored', async ({ page }) => {
  await wsWith(page, await makePdf('red', 1));
  await page.click('[data-ws-tool="redact"]');
  await wsDragOnPage(page, 0.3, 0.3, 0.303, 0.302);
  expect(await page.evaluate(() => WS.items.length)).toBe(0);
});

test('mark up highlights a text line and clicking it again removes it', async ({ page }) => {
  await wsWith(page, await makeFontPdf('mark', 'Helvetica', 11));
  await page.click('[data-ws-tool="mark"]');
  await wsClickPage(page, 110 / 595, 110 / 842);                     // the third line: baseline 114 pt from the top
  await page.waitForFunction(() => WS.items.length === 1);           // reading the page text takes a moment
  const item = await page.evaluate(() => WS.items[0]);
  expect(item.kind).toBe('mark');
  expect(Math.abs(item.y * 842 - 105.2)).toBeLessThan(3);           // the line's own box, not a guess
  expect(Math.abs(item.h * 842 - 11.2)).toBeLessThan(3);
  expect(Math.abs(item.x * 595 - 60)).toBeLessThan(3);
  expect(item.w * 595).toBeGreaterThan(100);
  await expect(page.locator('.ws-mark')).toHaveCount(1);
  await page.locator('.ws-mark').click();                             // a second click on it takes the highlight away
  expect(await page.evaluate(() => WS.items.length)).toBe(0);
});

test('mark up on empty space does nothing', async ({ page }) => {
  await wsWith(page, await makeFontPdf('mark', 'Helvetica', 11));
  await page.click('[data-ws-tool="mark"]');
  await wsClickPage(page, 0.8, 0.7);
  await page.waitForTimeout(400);                                      // give the text lookup time to finish
  expect(await page.evaluate(() => WS.items.length)).toBe(0);
});

/* ── Workspace: export ── */
// Where PDF.js puts each text item once the page is shown (view coordinates, y down), per page
async function viewItems(file) {
  const pdfjs = require('pdfjs-dist/legacy/build/pdf.js');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(file)) }).promise, out = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const pg = await doc.getPage(i), vp = pg.getViewport({ scale: 1 }), tc = await pg.getTextContent();
    out.push({ w: vp.width, h: vp.height, items: tc.items.filter(t => t.str.trim()).map(t => { const [vx, vy] = vp.convertToViewportPoint(t.transform[4], t.transform[5]); return { str: t.str, vx, vy }; }) });
  }
  return out;
}
// Draws the exported page in the browser and reports pixels
async function renderStats(page, file, rect, n = 1) {
  return page.evaluate(async ([b64, rect, n]) => {
    const doc = await pdfjsLib.getDocument({ data: Uint8Array.from(atob(b64), c => c.charCodeAt(0)) }).promise, pg = await doc.getPage(n), vp = pg.getViewport({ scale: 1 });
    const cv = document.createElement('canvas'); cv.width = vp.width; cv.height = vp.height;
    const ctx = cv.getContext('2d'); await pg.render({ canvasContext: ctx, viewport: vp }).promise;
    const [x, y, w, h] = rect, d = ctx.getImageData(x, y, w, h).data;
    let dark = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 110 && d[i + 1] < 110 && d[i + 2] < 110) dark++;
    const mid = ctx.getImageData(Math.round(x + w / 2), Math.round(y + h / 2), 1, 1).data;
    return { dark, mid: [mid[0], mid[1], mid[2]], pageW: vp.width, pageH: vp.height };
  }, [fs.readFileSync(file).toString('base64'), rect, n]);
}
const wsExportFile = async page => { await page.click('#wsDownload'); return download(page, '#wsDialogGo'); };
const wsTextItem = (page, o) => page.evaluate(o => wsAdd({ kind: 'text', page: 0, x: 0.2, y: 0.3, w: 0, h: 0, text: 'POS', spec: { font: 'match', size: 12, color: 'match', bold: false, italic: false },
  ref: { font: 'Arial', size: 11, color: '#000000' }, label: 'Text box', ...o }), o);
const leadFor = size => (size * 1.25 - 1.117 * size) / 2 + 0.905 * size;      // where the first baseline sits inside a text box

test('wsToOverlay maps each kind into the overlays buildPdf understands', async ({ page }) => {
  const vp = { width: 600, height: 800 };
  const run = it => page.evaluate(([it, vp]) => wsToOverlay(it, vp, null), [it, vp]);
  const text = await run({ kind: 'text', x: 0.1, y: 0.2, w: 0, h: 0, text: 'Hi', spec: { font: 'match', size: 'match', color: 'match', bold: true, italic: false }, ref: { font: 'Times New Roman', size: 12, color: '#112233' } });
  expect(text).toMatchObject({ type: 'text', text: 'Hi', x: 60, y: 160, size: 12, font: 'Times New Roman', color: '#112233', bold: true, italic: false, padX: 3, padY: 2, lineHeight: 1.25 });
  expect(await run({ kind: 'image', x: 0.1, y: 0.2, w: 0.25, h: 0.1 })).toMatchObject({ type: 'image', x: 60, y: 160, w: 150, h: 80 });
  expect(await run({ kind: 'sign', x: 0.5, y: 0.5, w: 0.2, h: 0.05 })).toMatchObject({ type: 'signature', x: 300, y: 400, w: 120, h: 40 });
  expect(await run({ kind: 'redact', x: 0.1, y: 0.1, w: 0.5, h: 0.1 })).toMatchObject({ type: 'redact', x: 60, y: 80, w: 300, h: 80 });
  expect(await run({ kind: 'mark', x: 0.1, y: 0.1, w: 0.5, h: 0.02 })).toMatchObject({ type: 'annotation', tool: 'highlight', x: 60, y: 80, w: 300, h: 16 });
});

test('export keeps typed text as real text', async ({ page }) => {
  await wsWith(page, await makePdf('typed', 1));
  await wsPlaceText(page);
  await page.keyboard.type('Typed in the workspace'); await page.keyboard.press('Escape');
  const out = await wsExportFile(page);
  expect((await pageTexts(out))[0]).toContain('Typed in the workspace');
  expect((await pageTexts(out))[0]).toContain('typed page 1 selectable');         // the original page text is still there
});

test('export places text where it was drawn, on a normal and a rotated page', async ({ page }) => {
  for (const turn of [0, 90]) {
    const doc = await PDFDocument.create(), pg = doc.addPage([595, 842]); if (turn) pg.setRotation(degrees(turn));
    const file = path.join(tmp, `pos${turn}.pdf`); fs.writeFileSync(file, await doc.save());
    await page.goto('/'); await wsWith(page, file);
    await wsTextItem(page, {});
    const [{ w, h, items }] = await viewItems(await wsExportFile(page));
    const it = items.find(t => t.str === 'POS');
    expect(Math.abs(it.vx - (0.2 * w + 3)), `x on a ${turn} degree page`).toBeLessThan(3);
    expect(Math.abs(it.vy - (0.3 * h + 2 + leadFor(12))), `y on a ${turn} degree page`).toBeLessThan(3);
  }
});

test('export uses each page\'s own size', async ({ page }) => {
  const doc = await PDFDocument.create(); doc.addPage([595, 842]); doc.addPage([300, 400]);
  const file = path.join(tmp, 'mixed.pdf'); fs.writeFileSync(file, await doc.save());
  await wsWith(page, file);
  await page.evaluate(() => { for (const [pg, text] of [[0, 'ONE'], [1, 'TWO']]) wsAdd({ kind: 'text', page: pg, x: 0.5, y: 0.5, w: 0, h: 0, text, spec: { font: 'match', size: 10, color: 'match', bold: false, italic: false }, ref: { font: 'Arial', size: 11, color: '#000000' }, label: text }); });
  const pages = await viewItems(await wsExportFile(page));
  for (const [i, str] of [[0, 'ONE'], [1, 'TWO']]) {
    const it = pages[i].items.find(t => t.str === str);
    expect(Math.abs(it.vx - (pages[i].w / 2 + 3))).toBeLessThan(3);
    expect(Math.abs(it.vy - (pages[i].h / 2 + 2 + leadFor(10)))).toBeLessThan(3);
  }
  expect([pages[0].w, pages[1].w]).toEqual([595, 300]);
});

test('export keeps non-Latin text visible', async ({ page }) => {
  await wsWith(page, await makePdf('ru', 1));
  await wsTextItem(page, { text: 'ЖЖЖЖ', x: 0.3, y: 0.5, spec: { font: 'match', size: 28, color: 'match', bold: false, italic: false } });
  const out = await wsExportFile(page);                                              // completes, with the letters drawn as a picture
  const stats = await renderStats(page, out, [170, 405, 160, 50]);
  expect(stats.dark).toBeGreaterThan(80);
});

test('redaction removes the text under it and added text stays real (device fallback)', async ({ page }) => {
  await page.route(`${SERVER}/**`, route => route.request().url().endsWith('/ping')
    ? route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, body: 'ok' }) : route.abort());
  await wsWith(page, await makePdf('secret', 1));                                    // "secret page 1 selectable" at 50, 780
  await page.evaluate(() => wsAdd({ kind: 'redact', page: 0, x: 0.05, y: 0.04, w: 0.7, h: 0.05, label: 'Redaction' }));
  await wsTextItem(page, { text: 'Visible note', y: 0.5 });
  await page.click('#wsDownload'); await page.click('#wsDialogGo');
  const out = await download(page, '#wsFailSkip');
  const text = (await pageTexts(out))[0];
  expect(text).toContain('Visible note');
  expect(text).not.toContain('selectable'); expect(text).not.toContain('secret');
  errors.length = 0; allowServerOnly();
});

test('images, signatures and highlights appear in the export', async ({ page }) => {
  await wsWith(page, await makeFontPdf('look', 'Helvetica', 11));
  const png = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = c.height = 20; const x = c.getContext('2d'); x.fillStyle = '#c81e1e'; x.fillRect(0, 0, 20, 20); return c.toDataURL('image/png'); });
  await page.evaluate(src => {
    wsAdd({ kind: 'image', page: 0, x: 0.5, y: 0.5, w: 0.2, h: 0.14, src, label: 'Image' });
    wsAdd({ kind: 'mark', page: 0, x: 60 / 595, y: 62 / 842, w: 200 / 595, h: 14 / 842, label: 'Highlight' });
  }, png);
  const out = await wsExportFile(page);
  const img = await renderStats(page, out, [300, 430, 80, 80]);
  expect(img.mid[0]).toBeGreaterThan(150); expect(img.mid[1]).toBeLessThan(90);       // the red picture is there
  const hl = await renderStats(page, out, [62, 63, 4, 2]);
  expect(hl.mid[0]).toBeGreaterThan(235); expect(hl.mid[2]).toBeLessThan(215); expect(hl.mid[1]).toBeGreaterThan(hl.mid[2]);   // yellow, not white
});

test('the download dialog lists the counts and closes with Escape', async ({ page }) => {
  await wsWith(page, await makePdf('dlg', 1));
  await page.evaluate(() => { wsAdd({ kind: 'redact', page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.05, label: 'Redaction' }); wsAdd({ kind: 'redact', page: 0, x: 0.1, y: 0.3, w: 0.2, h: 0.05, label: 'Redaction' }); });
  await wsTextItem(page, {});
  await page.click('#wsDownload');
  await expect(page.locator('#wsDialog')).toBeVisible();
  await expect(page.locator('#wsSteps')).toContainText('Redactions (2)');
  await expect(page.locator('#wsSteps')).toContainText('Added items (1)');
  await expect(page.locator('#wsDialog')).toContainText(/on this device/i);
  await page.keyboard.press('Escape');
  await expect(page.locator('#wsDialog')).toBeHidden();
});

test('a failing build keeps the work', async ({ page }) => {
  await wsWith(page, await makePdf('boom', 1));
  await wsTextItem(page, {});
  await page.evaluate(() => { window.buildPdf = () => { throw new Error('boom'); }; });
  await page.click('#wsDownload'); await page.click('#wsDialogGo');
  await expect(page.locator('#toast')).toContainText("We couldn't build your PDF");
  await expect(page.locator('#toast')).not.toContainText('boom');           // raw error text never reaches people
  expect(await page.evaluate(() => WS.items.length)).toBe(1);
});

/* ── Workspace: keyboard and phone ── */
test('undo and redo shortcuts work inside the workspace only', async ({ page }) => {
  await wsWith(page, await makePdf('keys', 1));
  await wsAddRedact(page);
  await page.keyboard.press('Control+z');
  expect(await page.evaluate(() => WS.items.length)).toBe(0);
  await page.keyboard.press('Control+Shift+z');
  expect(await page.evaluate(() => WS.items.length)).toBe(1);
  await page.keyboard.press('Control+z'); await page.keyboard.press('Control+y');
  expect(await page.evaluate(() => WS.items.length)).toBe(1);
  await page.click('#homeBtn');
  await page.keyboard.press('Control+z');                                  // on the home page this must do nothing at all
  expect(await page.evaluate(() => WS.items.length)).toBe(1);
});

test('shortcuts do not fire while typing in a text box', async ({ page }) => {
  await wsWith(page, await makePdf('keys', 1));
  await wsPlaceText(page);
  await page.keyboard.type('abc');
  await page.keyboard.press('Control+z');                                  // the browser undoes the typing; the workspace stack is untouched
  expect(await page.evaluate(() => [WS.items.length, WS.undo.length])).toEqual([1, 1]);
  await page.keyboard.press('PageDown');
  await expect(page.locator('#wsPageCanvas')).toHaveAttribute('data-page', '0');
});

test('Ctrl+S opens the download dialog, even from a text box, and Escape closes it', async ({ page }) => {
  await wsWith(page, await makePdf('keys', 1));
  await page.keyboard.press('Control+s');
  await expect(page.locator('#wsDialog')).toBeHidden();                    // nothing to download yet
  await wsPlaceText(page);
  await page.keyboard.type('Saved text');
  await page.keyboard.press('Control+s');
  await expect(page.locator('#wsDialog')).toBeVisible();
  expect(await page.evaluate(() => WS.items[0].text)).toBe('Saved text'); // the box was saved first
  await page.keyboard.press('Escape');
  await expect(page.locator('#wsDialog')).toBeHidden();
});

test('Page Down and Page Up change the page, and Escape deselects', async ({ page }) => {
  await wsWith(page, await makePdf('keys', 3));
  await page.keyboard.press('PageDown');
  await expect(page.locator('#wsPageCanvas')).toHaveAttribute('data-page', '1');
  await page.keyboard.press('PageUp');
  await expect(page.locator('#wsPageCanvas')).toHaveAttribute('data-page', '0');
  const id = await wsAddRedact(page);
  await page.evaluate(i => wsSelect(i), id);
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => WS.selId)).toBeNull();
});

test('the workspace fits a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await wsWith(page, await makePdf('phone', 2));
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.locator('[data-ws-tool="mark"]').scrollIntoViewIfNeeded();   // the tool strip scrolls sideways
  await page.locator('[data-ws-tool="mark"]').click();
  await expect(page.locator('[data-ws-tool="mark"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#wsPageCanvas')).toBeVisible();
  const w = await page.locator('#wsPageCanvas').evaluate(c => c.getBoundingClientRect().width);
  expect(w).toBeLessThanOrEqual(390);
});

/* ── Workspace: review fixes ── */
test('the Change button opens another PDF and cleans up the old one', async ({ page }) => {
  await wsWith(page, await makePdf('first', 2));
  await page.evaluate(() => { window.__old = WS.pages[0].pdfJsDoc; });
  const choose = async () => { const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#wsChange')]); return fc; };
  let fc = await choose();                                                       // no changes yet: opens at once
  await fc.setFiles(await makePdf('second', 3));
  await expect(page.locator('#wsFileName')).toContainText('second.pdf');
  await expect(page.locator('#wsThumbs .ws-thumb')).toHaveCount(3);
  expect(await page.evaluate(async () => { try { await window.__old.getPage(1); return 'still open'; } catch (e) { return 'closed'; } })).toBe('closed');
});

test('the Change button asks before throwing away changes', async ({ page }) => {
  await wsWith(page, await makePdf('first', 1));
  await wsAddRedact(page);
  await page.click('#wsChange');
  await expect(page.locator('#shAsk')).toContainText('first.pdf, and the 1 change you made goes with it');
  await page.click('#shAskNo'); expect(await page.evaluate(() => WS.items.length)).toBe(1);
  await page.click('#wsChange'); await page.click('#shAskMain');
  await expect(page.locator('#wsDialog')).toBeVisible(); await page.keyboard.press('Escape');
  await page.click('#wsChange');
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#shAskOther')]);
  await fc.setFiles(await makePdf('second', 1));
  await expect(page.locator('#wsFileName')).toContainText('second.pdf');
  expect(await page.evaluate(() => WS.items.length)).toBe(0);
});

test('loading a PDF closes dialogs and resets the tool', async ({ page }) => {
  await wsWith(page, await makePdf('first', 1));
  await wsAddRedact(page);
  await page.click('[data-ws-tool="redact"]');
  await page.click('#wsDownload');
  await page.setInputFiles('#wsFileInput', await makePdf('second', 1));
  await expect(page.locator('#wsFileName')).toContainText('second.pdf');
  await expect(page.locator('#wsDialog')).toBeHidden();
  expect(await page.evaluate(() => WS.tool)).toBe('select');
});

test('a big photo is scaled down and the changes list uses a small thumbnail', async ({ page }) => {
  await wsWith(page, await makePdf('big', 1));
  const b64 = await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 4200; c.height = 3000;
    const x = c.getContext('2d'), g = x.createLinearGradient(0, 0, 4200, 3000); g.addColorStop(0, '#c03'); g.addColorStop(1, '#36c');
    x.fillStyle = g; x.fillRect(0, 0, 4200, 3000);
    return (await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9)).then(b => b.arrayBuffer()).then(buf => btoa(String.fromCharCode(...new Uint8Array(buf).subarray(0, 0))))) || '';
  });
  void b64;
  const jpg = await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 4200; c.height = 3000;
    const x = c.getContext('2d'), g = x.createLinearGradient(0, 0, 4200, 3000); g.addColorStop(0, '#c03'); g.addColorStop(1, '#36c');
    x.fillStyle = g; x.fillRect(0, 0, 4200, 3000);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9)); const bytes = new Uint8Array(await blob.arrayBuffer());
    let s = ''; for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(s);
  });
  await page.click('[data-ws-tool="image"]');
  await page.setInputFiles('#wsImageInput', { name: 'big.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(jpg, 'base64') });
  await page.waitForFunction(() => WS.pendingImage);
  await wsClickPage(page, 0.4, 0.5);
  const dims = await page.evaluate(() => new Promise(res => { const im = new Image(); im.onload = () => res([im.naturalWidth, im.naturalHeight]); im.src = WS.items[0].src; }));
  expect(Math.max(...dims)).toBeLessThanOrEqual(2000);
  expect(Math.abs(dims[0] / dims[1] - 4200 / 3000)).toBeLessThan(0.01);
  const thumbLen = await page.evaluate(() => document.querySelector('#wsChanges .ws-th').src.length);
  expect(thumbLen).toBeLessThan(30000);
});

test('Undo with an empty text box in focus removes only that box', async ({ page }) => {
  await wsWith(page, await makePdf('undo', 1));
  await wsAddRedact(page);
  await wsPlaceText(page);
  await page.click('#wsUndo');
  expect(await page.evaluate(() => WS.items.map(i => i.kind))).toEqual(['redact']);
  expect(await page.evaluate(() => WS.undo.length)).toBe(1);
});

test('Undo right after typing leaves no empty box behind', async ({ page }) => {
  await wsWith(page, await makePdf('undo', 1));
  await wsAddRedact(page);
  await wsPlaceText(page);
  await page.keyboard.type('typed');
  await page.click('#wsUndo');
  expect(await page.evaluate(() => WS.items.map(i => i.kind))).toEqual(['redact']);
});

test('dialogs take focus, keep it inside, and give it back', async ({ page }) => {
  await wsWith(page, await makePdf('focus', 1));
  await wsAddRedact(page);
  await page.click('#wsDownload');
  expect(await page.evaluate(() => !!document.activeElement.closest('#wsDialog'))).toBe(true);
  for (let i = 0; i < 4; i++) { await page.keyboard.press('Tab'); expect(await page.evaluate(() => !!document.activeElement.closest('#wsDialog'))).toBe(true); }
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => document.activeElement.id)).toBe('wsDownload');
  await page.click('[data-ws-tool="sign"]');
  await wsClickPage(page, 0.3, 0.5);
  expect(await page.evaluate(() => !!document.activeElement.closest('#wsSignDialog'))).toBe(true);
  await page.keyboard.press('Escape');
});

test('a redaction is drawn under added items on screen, like the export', async ({ page }) => {
  await wsWith(page, await makePdf('z', 1));
  await wsTextItem(page, {});
  await wsAddRedact(page);                                                       // added last, but must not hide the text on screen
  const z = await page.evaluate(() => [...document.querySelectorAll('.ws-obj')].map(o => [o.classList.contains('ws-redact'), +getComputedStyle(o).zIndex]));
  const redact = z.find(a => a[0])[1], text = z.find(a => !a[0])[1];
  expect(redact).toBeLessThan(text);
});

test('an item lands on the page it was clicked on even if the page changes mid-click', async ({ page }) => {
  await wsWith(page, await makePdf('late', 2));
  const got = await page.evaluate(async () => {
    const f = wsPageText; window.wsPageText = async i => { await new Promise(r => setTimeout(r, 200)); return f(i); };
    const p = wsPlaceText(0.3, 0.3); WS.cur = 1; await p; window.wsPageText = f;
    return WS.items[0].page;
  });
  expect(got).toBe(0);
});

test('separate style clicks are separate undo steps', async ({ page }) => {
  await wsWith(page, await makeFontPdf('steps', 'Helvetica', 11));
  await wsPlaceText(page);
  await page.keyboard.type('x');
  await page.click('[data-ws-style="bold"]');
  const before = await page.evaluate(() => WS.undo.length);
  await page.click('[data-ws-style="italic"]'); await page.click('[data-ws-style="bold"]');
  expect(await page.evaluate(() => WS.undo.length)).toBe(before + 2);
});

/* ── Workspace server client (server is mocked) ── */
const wsJson = (route, headers, obj, pad = '') => route.fulfill({ status: 200, headers, contentType: 'application/json', body: pad + JSON.stringify(obj) });
const wsCall = (page, expr) => page.evaluate(async code => {
  try { return { ok: true, value: await (0, eval)(code) }; }
  catch (e) { return { ok: false, code: e.code, message: e.message, isWsError: e instanceof WsServerError }; }
}, expr);
const BYTES = '[37, 80, 68, 70]';

test('server client returns lines', async ({ page }) => {
  await mockServer(page, (route, headers) => wsJson(route, headers, { ok: true, result: { pages: [{ pageIndex: 0, lines: [{ id: 'p0l0', text: 'Hello' }] }] } }));
  const r = await wsCall(page, `wsServerLines(new Uint8Array(${BYTES}), 'a.pdf').then(x => x.pages[0].lines[0].id)`);
  expect(r).toEqual({ ok: true, value: 'p0l0' });
  allowServerOnly();
});

test('server client ignores the heartbeat spaces before the JSON', async ({ page }) => {
  await mockServer(page, (route, headers) => wsJson(route, headers, { ok: true, result: { pages: [] } }, '     '));
  expect(await wsCall(page, `wsServerLines(new Uint8Array(${BYTES}), 'a.pdf').then(x => x.pages.length)`)).toEqual({ ok: true, value: 0 });
  allowServerOnly();
});

test('server client wakes a sleeping server and retries once', async ({ page }) => {
  let tries = 0, pings = 0;
  await page.route(`${SERVER}/**`, route => {
    const headers = { 'access-control-allow-origin': '*' };
    if (route.request().url().endsWith('/ping')) { pings++; return route.fulfill({ status: 200, headers, body: 'ok' }); }
    if (++tries === 1) return route.abort();
    return wsJson(route, headers, { ok: true, result: { pages: [] } });
  });
  expect(await wsCall(page, `wsServerLines(new Uint8Array(${BYTES}), 'a.pdf').then(x => x.pages.length)`)).toEqual({ ok: true, value: 0 });
  expect(tries).toBe(2);
  expect(pings).toBeGreaterThanOrEqual(1);
  expect(errors.length).toBeGreaterThan(0);                                // the browser's own notes about the aborted attempts
  expect(errors.every(e => /Failed to load resource/.test(e))).toBe(true);
  errors.length = 0;
  allowServerOnly();
});

test('server client throws unreachable after two failed attempts', async ({ page }) => {
  await page.route(`${SERVER}/**`, route => route.request().url().endsWith('/ping')
    ? route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, body: 'ok' }) : route.abort());
  const r = await wsCall(page, `wsServerLines(new Uint8Array(${BYTES}), 'a.pdf')`);
  expect(r.ok).toBe(false);
  expect(r.isWsError).toBe(true);
  expect(r.code).toBe('unreachable');
  expect(errors.length).toBeGreaterThan(0);                                // the browser's own notes about the aborted attempts
  expect(errors.every(e => /Failed to load resource/.test(e))).toBe(true);
  errors.length = 0;
  allowServerOnly();
});

test('server client throws a server error with the server message when ok is false', async ({ page }) => {
  await mockServer(page, (route, headers) => wsJson(route, headers, { ok: false, error: 'This PDF is locked.' }));
  const r = await wsCall(page, `wsServerLines(new Uint8Array(${BYTES}), 'a.pdf')`);
  expect(r).toMatchObject({ ok: false, code: 'server', message: 'This PDF is locked.', isWsError: true });
  allowServerOnly();
});

test('server client sends the edits and gives back the file and the report', async ({ page }) => {
  let sent = '';
  await mockServer(page, (route, headers) => {
    sent = route.request().postDataBuffer().toString('latin1');
    wsJson(route, headers, { ok: true, data: Buffer.from('%PDF-out').toString('base64'), report: [{ id: 'p0l0', status: 'applied' }] });
  });
  const r = await wsCall(page, `wsServerApply(new Uint8Array(${BYTES}), 'a.pdf', [{ id: 'p0l0', page: 0, newText: 'X' }], []).then(x => ({ text: new TextDecoder().decode(x.bytes), report: x.report }))`);
  expect(r).toEqual({ ok: true, value: { text: '%PDF-out', report: [{ id: 'p0l0', status: 'applied' }] } });
  expect(sent).toContain('name="edits"');
  expect(sent).toContain('"newText":"X"');
  expect(sent).toContain('name="redactions"');
  allowServerOnly();
});

/* ── Workspace: text edit items ── */
const wsAddTextEdit = (page, over = {}) => page.evaluate(o => wsAdd({ kind: 'textedit', page: 0, lineId: 'p0l0', x: 0.1, y: 0.1, w: 0.3, h: 0.03, orig: 'Old words',
  text: 'New words', origin: [72, 100], size: 12, color: '#ff0000', fontName: 'Helvetica', bold: false, italic: true,
  label: 'Text edit: “New words”', meta: 'Helvetica 12 pt', ...o }), over);

test('a text edit appears first in the changes list and can be removed and undone', async ({ page }) => {
  await wsWith(page, await makePdf('te', 1));
  await wsAddRedact(page);
  await wsAddTextEdit(page);
  const heads = () => page.locator('#wsChanges .ws-grp-h').allTextContents();
  expect(await heads()).toEqual(['Text edits (1)', 'Redactions (1)']);
  await page.click('#wsChanges .ws-row:has-text("Text edit") [data-ws-rm]');
  expect(await heads()).toEqual(['Redactions (1)']);
  await page.click('#wsUndo');
  expect(await heads()).toEqual(['Text edits (1)', 'Redactions (1)']);
});

test('a text edit counts in the Download badge', async ({ page }) => {
  await wsWith(page, await makePdf('te', 1));
  await expect(page.locator('#wsDownload')).toBeDisabled();
  await wsAddTextEdit(page);
  await expect(page.locator('#wsCount')).toHaveText('1');
  await expect(page.locator('#wsDownload')).toBeEnabled();
});

test('wsEditJobs builds edits and redactions in the server shape', async ({ page }) => {
  await wsWith(page, await makePdf('te', 1));
  await wsAddRedact(page);
  await wsAddTextEdit(page);
  const r = await page.evaluate(() => ({ jobs: wsEditJobs(), red: WS.items.find(i => i.kind === 'redact') }));
  expect(r.jobs.edits).toEqual([{ id: 'p0l0', page: 0, newText: 'New words', size: 12, color: '#ff0000', bold: false, italic: true }]);
  expect(r.jobs.redactions).toHaveLength(1);
  const [x0, y0, x1, y1] = r.jobs.redactions[0].bbox;
  expect(x0).toBeCloseTo(r.red.x * 595, 1); expect(y0).toBeCloseTo(r.red.y * 842, 1);
  expect(x1).toBeCloseTo((r.red.x + r.red.w) * 595, 1); expect(y1).toBeCloseTo((r.red.y + r.red.h) * 842, 1);
  expect(r.jobs.redactions[0]).toMatchObject({ id: 'r' + r.red.id, page: 0, color: '#000000' });
});

test('an exported file leaves text edits out when the server steps are skipped', async ({ page }) => {
  await wsWith(page, await makePdf('te', 1));
  await wsAddTextEdit(page);
  expect(await page.evaluate(async () => { const r = await wsExport({ skipServer: true }); return r.bytes.length > 100 && r.report.length === 0; })).toBe(true);
});

test('loading another PDF forgets text edits and line detection', async ({ page }) => {
  await wsWith(page, await makePdf('te', 1));
  await wsAddTextEdit(page);
  await page.evaluate(() => { WS.lineCache = { 0: [] }; WS.serverOk = true; });
  const next = await makePdf('second', 2);
  await page.setInputFiles('#wsFileInput', next);
  await expect(page.locator('#wsFileName')).toContainText('second.pdf');
  const r = await page.evaluate(() => ({ n: WS.items.length, cache: Object.keys(WS.lineCache).length, ok: WS.serverOk, len: WS.bytes.length }));
  expect(r).toEqual({ n: 0, cache: 0, ok: false, len: fs.statSync(next).size });
});

/* ── Workspace: Edit text notice and line detection (server is mocked) ── */
const wsLinePage = (i, lines = []) => ({ pageIndex: i, width: 595, height: 842, rotation: 0, lines });
// Answers /ping and /edit-pdf/lines; `calls.lines` counts the line requests
async function wsMockLines(page, pagesFor = n => Array.from({ length: n }, (_, i) => wsLinePage(i))) {
  const calls = { lines: 0 };
  await page.route(`${SERVER}/**`, route => {
    const headers = { 'access-control-allow-origin': '*' };
    const url = route.request().url();
    if (url.endsWith('/ping')) return route.fulfill({ status: 200, headers, body: 'ok' });
    if (url.endsWith('/edit-pdf/lines')) { calls.lines++; return wsJson(route, headers, { ok: true, result: { pages: pagesFor(2) } }); }
    return route.fulfill({ status: 404, headers, body: '' });
  });
  return calls;
}

test('Edit text asks once before anything is uploaded', async ({ page }) => {
  const calls = await wsMockLines(page);
  await wsWith(page, await makePdf('notice', 2));
  await page.click('[data-ws-tool="edit"]');
  await expect(page.locator('#wsNotice')).toBeVisible();
  expect(await page.evaluate(() => !!document.activeElement.closest('#wsNotice'))).toBe(true);
  expect(calls.lines).toBe(0);
  await page.click('#wsNoticeGo');
  await expect(page.locator('#wsNotice')).toBeHidden();
  await expect(page.locator('[data-ws-tool="edit"]')).toHaveAttribute('aria-pressed', 'true');
  expect(calls.lines).toBe(1);
  await page.click('[data-ws-tool="select"]');
  await page.click('[data-ws-tool="edit"]');                                  // the second use on this document needs no notice
  await expect(page.locator('#wsNotice')).toBeHidden();
  await expect(page.locator('[data-ws-tool="edit"]')).toHaveAttribute('aria-pressed', 'true');
  expect(calls.lines).toBe(1);
  allowServerOnly();
});

test('declining the notice leaves the tool on Select and uploads nothing', async ({ page }) => {
  const calls = await wsMockLines(page);
  await wsWith(page, await makePdf('notice', 2));
  await page.click('[data-ws-tool="edit"]');
  await page.click('#wsNoticeCancel');
  await expect(page.locator('#wsNotice')).toBeHidden();
  expect(await page.evaluate(() => WS.tool)).toBe('select');
  expect(calls.lines).toBe(0);
  expect(await page.evaluate(() => document.activeElement.dataset.wsTool)).toBe('edit');     // focus went back to where it was
});

test('lines are fetched once for the whole document and cached', async ({ page }) => {
  const calls = await wsMockLines(page);
  await wsWith(page, await makePdf('cache', 2));
  await page.click('[data-ws-tool="edit"]'); await page.click('#wsNoticeGo');
  await expect(page.locator('[data-ws-tool="edit"]')).toHaveAttribute('aria-pressed', 'true');
  await page.click('#wsThumbs .ws-thumb[data-page="1"]');
  await expect(page.locator('#wsPageCanvas')).toHaveAttribute('data-page', '1');
  expect(await page.evaluate(() => Object.keys(WS.lineCache).length)).toBe(2);
  expect(calls.lines).toBe(1);
  allowServerOnly();
});

test('server down during line detection shows a message and loses nothing', async ({ page }) => {
  await page.route(`${SERVER}/**`, route => route.request().url().endsWith('/ping')
    ? route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, body: 'ok' }) : route.abort());
  await wsWith(page, await makePdf('down', 1));
  await wsAddRedact(page);
  await page.click('[data-ws-tool="edit"]'); await page.click('#wsNoticeGo');
  await expect(page.locator('#toast')).toContainText('Could not reach the conversion server');
  expect(await page.evaluate(() => ({ tool: WS.tool, items: WS.items.length, ok: WS.serverOk }))).toEqual({ tool: 'select', items: 1, ok: true });
  expect(errors.every(e => /Failed to load resource/.test(e))).toBe(true);
  errors.length = 0;
  allowServerOnly();
});

test('loading another PDF closes the notice and ignores a late answer', async ({ page }) => {
  let release;
  const gate = new Promise(r => { release = r; });
  await page.route(`${SERVER}/**`, async route => {
    const headers = { 'access-control-allow-origin': '*' };
    if (route.request().url().endsWith('/ping')) return route.fulfill({ status: 200, headers, body: 'ok' });
    await gate;
    return wsJson(route, headers, { ok: true, result: { pages: [wsLinePage(0)] } });
  });
  await wsWith(page, await makePdf('late', 1));
  await page.click('[data-ws-tool="edit"]');
  await expect(page.locator('#wsNotice')).toBeVisible();
  await page.setInputFiles('#wsFileInput', await makePdf('other', 1));          // the notice is open: loading closes it
  await expect(page.locator('#wsFileName')).toContainText('other.pdf');
  await expect(page.locator('#wsNotice')).toBeHidden();
  expect(await page.evaluate(() => ({ tool: WS.tool, ok: WS.serverOk }))).toEqual({ tool: 'select', ok: false });
  release();
  allowServerOnly();
});

/* ── Workspace: editing a line in place (server is mocked) ── */
const WS_LINES = [
  { id: 'p0l0', bbox: [50, 44, 360, 66], origin: [50, 62], text: 'Original headline here', font: 'Helvetica', size: 18, color: '#112233', bold: false, italic: false, editable: true, reason: null },
  { id: 'p0l1', bbox: [50, 100, 300, 118], origin: [50, 114], text: 'Sideways words', font: 'Helvetica', size: 12, color: '#000000', bold: false, italic: false, editable: false, reason: 'vertical-text' },
  { id: 'p0l2', bbox: [50, 150, 120, 168], origin: [50, 164], text: 'Short', font: 'Helvetica', size: 12, color: '#000000', bold: false, italic: false, editable: true, reason: null },
  { id: 'p0l3', bbox: [140, 150, 200, 168], origin: [140, 164], text: 'BLOCK', font: 'Helvetica', size: 12, color: '#000000', bold: false, italic: false, editable: true, reason: null },
];
async function wsEditOn(page, name = 'edit') {
  await wsMockLines(page, n => Array.from({ length: n }, (_, i) => wsLinePage(i, i === 0 ? WS_LINES : [])));
  await wsWith(page, await makePdf(name, 1));
  await page.click('[data-ws-tool="edit"]'); await page.click('#wsNoticeGo');
  await expect(page.locator('[data-ws-tool="edit"]')).toHaveAttribute('aria-pressed', 'true');
  allowServerOnly();
}
const wsLine = (page, id) => page.locator(`#wsHot .ws-line[data-line-id="${id}"]`);
const wsEditBox = page => page.locator('#wsLayer .ws-textedit .ws-txt');
const wsReplace = async (page, text) => { await page.keyboard.press('Control+A'); await (text ? page.keyboard.type(text) : page.keyboard.press('Delete')); };

test('hovering shows editable lines and greys out ones that cannot be edited', async ({ page }) => {
  await wsEditOn(page);
  await expect(page.locator('#wsHot .ws-line:not(.off)')).toHaveCount(3);
  await expect(page.locator('#wsHot .ws-line.off')).toHaveCount(1);
  await expect(wsLine(page, 'p0l1')).toHaveAttribute('title', /sideways|vertical/i);
});

test('clicking a line makes it editable with the page font size and colour', async ({ page }) => {
  await wsEditOn(page);
  await wsLine(page, 'p0l0').click();
  await expect(wsEditBox(page)).toBeFocused();
  await expect(wsEditBox(page)).toHaveText('Original headline here');
  const r = await page.evaluate(() => {
    const t = document.querySelector('#wsLayer .ws-textedit .ws-txt'), cs = getComputedStyle(t);
    return { px: parseFloat(cs.fontSize), pt: parseFloat(getComputedStyle(document.getElementById('wsStage')).getPropertyValue('--ws-pt')), color: cs.color, family: cs.fontFamily };
  });
  expect(r.px).toBeCloseTo(18 * r.pt, 0);
  expect(r.color).toBe('rgb(17, 34, 51)');
  expect(r.family).toMatch(/Arial|Liberation Sans|Helvetica/);
  await expect(wsLine(page, 'p0l0')).toHaveCount(0);                    // the line is being edited, so its hotspot steps aside
});

test('typing a replacement is one change with one undo step, and Undo brings the line back', async ({ page }) => {
  await wsEditOn(page);
  await wsLine(page, 'p0l0').click();
  await wsReplace(page, 'Brand new headline');
  await page.keyboard.press('Escape');
  await expect(page.locator('#wsChanges .ws-grp-h')).toHaveText('Text edits (1)');
  await expect(page.locator('#wsChanges .ws-row')).toContainText('Brand new headline');
  expect(await page.evaluate(() => WS.undo.length)).toBe(1);
  expect(await page.evaluate(() => wsEditJobs().edits)).toEqual([{ id: 'p0l0', page: 0, newText: 'Brand new headline', size: 18, color: '#112233', bold: false, italic: false }]);
  await page.click('#wsUndo');
  await expect(page.locator('#wsLayer .ws-textedit')).toHaveCount(0);
  await expect(wsLine(page, 'p0l0')).toHaveCount(1);
});

test('emptying a line is allowed and means remove it', async ({ page }) => {
  await wsEditOn(page);
  await wsLine(page, 'p0l2').click();
  await wsReplace(page, '');
  await page.keyboard.press('Escape');
  await expect(page.locator('#wsChanges .ws-row')).toContainText('Remove line');
  expect((await page.evaluate(() => wsEditJobs().edits))[0].newText).toBe('');
});

test('Escape on an unchanged line leaves no change behind', async ({ page }) => {
  await wsEditOn(page);
  await wsLine(page, 'p0l0').click();
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => ({ items: WS.items.length, undo: WS.undo.length }))).toEqual({ items: 0, undo: 0 });
  await expect(wsLine(page, 'p0l0')).toHaveCount(1);
});

test('editing the same line twice updates one change, not two', async ({ page }) => {
  await wsEditOn(page);
  await wsLine(page, 'p0l0').click();
  await wsReplace(page, 'First version');
  await page.keyboard.press('Escape');
  await wsEditBox(page).click();
  await wsReplace(page, 'Second version');
  await page.keyboard.press('Escape');
  await expect(page.locator('#wsChanges .ws-row')).toHaveCount(1);
  await expect(page.locator('#wsChanges .ws-row')).toContainText('Second version');
  expect((await page.evaluate(() => wsEditJobs().edits)).length).toBe(1);
  await wsEditBox(page).click();
  await wsReplace(page, 'Original headline here');                      // back to the original: nothing left to change
  await page.keyboard.press('Escape');
  await expect(page.locator('#wsChanges .ws-row')).toHaveCount(0);
});

test('a replacement that cannot fit shows the may-not-fit note', async ({ page }) => {
  await wsEditOn(page);
  await wsLine(page, 'p0l2').click();                                     // BLOCK sits to its right
  await expect(page.locator('#wsFitNote')).toBeHidden();
  await wsReplace(page, 'A much much longer sentence than the space allows');
  await expect(page.locator('#wsFitNote')).toBeVisible();
  await expect(page.locator('#wsFitNote')).toContainText('May not fit');
  await wsReplace(page, 'Tiny');
  await expect(page.locator('#wsFitNote')).toBeHidden();
});

test('bold and italic can be switched on an edited line', async ({ page }) => {
  await wsEditOn(page);
  await wsLine(page, 'p0l0').click();
  await wsReplace(page, 'Styled');
  await page.click('[data-ws-edit-style="bold"]');
  expect((await page.evaluate(() => wsEditJobs().edits))[0]).toMatchObject({ newText: 'Styled', bold: true, italic: false });
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('#wsLayer .ws-textedit .ws-txt')).fontWeight)).toBe('700');
});


/* ── Workspace: Download with server steps and the report (server is mocked) ── */
async function wsMockApply(page, { report = [], failApply = 0 } = {}) {
  const served = fs.readFileSync(await makePdf('served', 1));
  const calls = { apply: 0, body: '' };
  await page.route(`${SERVER}/**`, route => {
    const headers = { 'access-control-allow-origin': '*' }, url = route.request().url();
    if (url.endsWith('/ping')) return route.fulfill({ status: 200, headers, body: 'ok' });
    if (url.endsWith('/edit-pdf/apply')) {
      calls.apply++;
      if (calls.apply <= failApply) return route.abort();
      calls.body = route.request().postDataBuffer().toString('latin1');
      return wsJson(route, headers, { ok: true, data: served.toString('base64'), report });
    }
    return route.fulfill({ status: 404, headers, body: '' });
  });
  return calls;
}
const wsApplied = (over = {}) => ({ id: 'p0l0', status: 'applied', removed: false, fontSource: 'substitute', fontName: 'Carlito', missing: [], scale: 1, reason: null, note: 'Used Carlito, a close match for Calibri', ...over });
const wsGoDownload = async page => { await page.click('#wsDownload'); await page.click('#wsDialogGo'); };


/* ── Tables, cell by cell ── */
const WS_TABLE = [['Order', 'Task', 'Start'], ['1001', 'Paint the door', '2030-01-02'], ['', 'Oil the hinges', '2030-01-03']];
const wsTableCells = page => WS_TABLE.flatMap((row, r) => row.map((text, c) => {
  const x = [50, 130, 330, 430], y = 200 + r * 16;
  return { id: `p${page}c${r * 3 + c}`, row: r, col: c, box: [x[c], y, x[c + 1], y + 16], text, empty: !text, editable: true, reason: null, font: 'Helvetica', size: 11, color: '#000000',
    bold: false, italic: false, fit: 1, align: 'left', bases: [y + 12], left: x[c] + 2, right: x[c] + 40 };
}));
async function wsTableOn(page) {
  const joined = { ...WS_LINES[0], id: 'p0l9', bbox: [52, 218, 200, 230], origin: [52, 228], text: '1001 Paint the door', size: 11 };      // two cells stored as one line
  await wsMockLines(page, () => [0, 1].map(i => ({ ...wsLinePage(i, i ? [] : [WS_LINES[0], joined]), cells: wsTableCells(i), inCells: i ? [] : ['p0l9'] })));
  await wsWith(page, await makePdf('table', 2));
  await page.click('[data-ws-tool="edit"]'); await page.click('#wsNoticeGo');
  await expect(wsLine(page, 'p0c4')).toBeVisible();
  allowServerOnly();
}
const wsCellBtn = (page, what) => page.locator(`#wsCellBar [data-ws-cell="${what}"]`);

test('a table opens cell by cell, and the rest of the page line by line', async ({ page }) => {
  await wsTableOn(page);
  await expect(page.locator('#wsHot .ws-line')).toHaveCount(10);                       // nine cells and the headline
  await expect(wsLine(page, 'p0l9')).toHaveCount(0);
  await expect(page.locator('#wsCellBar')).toBeHidden();
  await wsLine(page, 'p0c4').click();
  await expect(wsEditBox(page)).toHaveText('Paint the door');
  await expect(page.locator('#wsCellBar')).toBeVisible();
  await wsLine(page, 'p0c5').click();                                                   // straight from one cell to another
  await expect(wsEditBox(page)).toHaveText('2030-01-02');
  await wsLine(page, 'p0l0').click();
  await expect(page.locator('#wsCellBar')).toBeHidden();
});

test('the bar steps through cells, saves each one, and carries on to the next page', async ({ page }) => {
  await wsTableOn(page);
  await wsLine(page, 'p0c4').click();
  await wsReplace(page, 'Paint the gate');
  await wsCellBtn(page, 'next').click();
  await expect(wsEditBox(page).last()).toHaveText('2030-01-02');
  await expect(wsEditBox(page).last()).toBeFocused();
  await wsCellBtn(page, 'next').click();                                               // the empty cell at the start of the next row
  await expect.poll(() => page.evaluate(() => WS.cell)).toBe('p0c6');
  await page.keyboard.type('1002');
  await wsCellBtn(page, 'down').click();
  await expect.poll(() => page.evaluate(() => [WS.cur, WS.cell])).toEqual([1, 'p1c0']);
  await wsCellBtn(page, 'back').click();
  await expect.poll(() => page.evaluate(() => [WS.cur, WS.cell])).toEqual([0, 'p0c8']);
  await wsCellBtn(page, 'done').click();
  await expect(page.locator('#wsCellBar')).toBeHidden();
  expect(await page.evaluate(() => wsEditJobs().edits.map(e => [e.id, e.newText]))).toEqual([['p0c4', 'Paint the gate'], ['p0c6', '1002']]);
  await page.click('#wsUndo'); await page.click('#wsUndo');                            // cells that were only looked at leave no steps behind
  expect(await page.evaluate(() => [WS.items.length, WS.undo.length])).toEqual([0, 0]);
});

test('Tab, Enter and Escape work in a table as they do in a spreadsheet', async ({ page }) => {
  await wsTableOn(page);
  const at = () => page.evaluate(() => WS.cell);
  await wsLine(page, 'p0c0').click();
  for (const [key, id] of [['Tab', 'p0c1'], ['Enter', 'p0c4'], ['Shift+Tab', 'p0c3'], ['Shift+Enter', 'p0c0'], ['Escape', null]]) {
    await expect(wsEditBox(page).last()).toBeFocused();
    await page.keyboard.press(key);
    await expect.poll(at, { message: key }).toBe(id);
  }
  await expect(page.locator('#wsCellBar')).toBeHidden();
});

test('one tap highlights the whole row, another takes it away, and typed words are kept', async ({ page }) => {
  await wsTableOn(page);
  await wsLine(page, 'p0c4').click();
  await wsReplace(page, 'Paint the gate');
  await wsCellBtn(page, 'row').click();
  await expect(wsCellBtn(page, 'row')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#wsChanges')).toContainText('Highlighted row: “1001”');
  await expect(page.locator('#wsChanges')).toContainText('Paint the gate');
  const [mark, layer] = await Promise.all(['.ws-rowmark', '#wsLayer'].map(q => page.locator(q).boundingBox()));
  expect(mark.width / layer.width).toBeCloseTo(380 / 595, 2);                           // from the first cell to the last
  expect(mark.height / layer.height).toBeCloseTo(16 / 842, 2);
  await wsLine(page, 'p0c5').click();                                                   // the colour is never in the way of a tap
  await expect(wsEditBox(page).last()).toHaveText('2030-01-02');
  await wsCellBtn(page, 'row').click();
  await expect(page.locator('.ws-rowmark')).toHaveCount(0);
  await page.click('#wsUndo');
  await expect(page.locator('.ws-rowmark')).toHaveCount(1);
});

test('a highlighted row is saved as colour under the ink, with the words still text', async ({ page }) => {
  await wsTableOn(page);
  await wsLine(page, 'p0c4').click();
  await wsCellBtn(page, 'row').click();
  const out = await page.evaluate(async () => {
    const { bytes } = await wsExport(), doc = await pdfjsLib.getDocument({ data: bytes.slice() }).promise, pg = await doc.getPage(1);
    const vp = pg.getViewport({ scale: 1 }), cv = document.createElement('canvas'); cv.width = vp.width; cv.height = vp.height;
    const ctx = cv.getContext('2d'); await pg.render({ canvasContext: ctx, viewport: vp }).promise;
    const at = (x, y) => [...ctx.getImageData(x * vp.width / 595, y * vp.height / 842, 1, 1).data].slice(0, 3);
    const ops = await pg.getOperatorList(), gs = ops.argsArray.flat(3).join(' ');
    return { row: at(425, 230), above: at(425, 208), text: (await pg.getTextContent()).items.length, pictures: ops.fnArray.filter(f => f === pdfjsLib.OPS.paintImageXObject).length, gs };
  });
  expect(out.row).toEqual([255, 255, 0]);
  expect(out.above).toEqual([255, 255, 255]);
  expect(out.text).toBeGreaterThan(0);
  expect(out.pictures).toBe(0);
  expect(out.gs).toContain('multiply');
});

test('words too long for a cell shrink first, then the bar says so', async ({ page }) => {
  await wsTableOn(page);
  await wsLine(page, 'p0c5').click();
  const size = () => wsEditBox(page).evaluate(t => parseFloat(getComputedStyle(t).fontSize));
  const full = await size();
  await wsReplace(page, 'Second of January');
  await wsReplace(page, 'The second of January 2030');
  expect(await size()).toBeLessThan(full);
  await expect(page.locator('#wsCellNote')).toBeHidden();
  await wsReplace(page, 'Some time after the second of January 2030, once the paint is dry');
  await expect(page.locator('#wsCellNote')).toBeVisible();
});

test.describe('a table on an iPad', () => {
  test.use({ viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true });
  test('the bar sits above the keyboard with full size buttons, and the cell stays in sight', async ({ page }) => {
    await wsTableOn(page);
    await wsLine(page, 'p0c7').tap();
    await expect(wsEditBox(page)).toBeFocused();
    await page.evaluate(() => {                                                         // an iPad keyboard covers the page and only shrinks the visual viewport
      Object.defineProperty(window.visualViewport, 'height', { configurable: true, get: () => 520 });
      window.visualViewport.dispatchEvent(new Event('resize'));
    });
    const bar = await page.locator('#wsCellBar').boundingBox(), cell = await wsEditBox(page).boundingBox();
    expect(bar.y + bar.height).toBeLessThanOrEqual(520);
    expect(cell.y + cell.height).toBeLessThanOrEqual(bar.y);
    const sizes = await page.locator('#wsCellBar button').evaluateAll(els => els.map(e => e.getBoundingClientRect()).map(r => Math.min(r.width, r.height)));
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(44);
    await wsCellBtn(page, 'back').tap();
    await expect.poll(() => page.evaluate(() => WS.cell)).toBe('p0c6');
    await expect(wsEditBox(page).last()).toBeFocused();
  });
});

/* ── Workspace: undo, styles and taps while a line or cell is open ── */
test('bold on a cell whose words are not changed is kept', async ({ page }) => {
  await wsTableOn(page);
  await wsLine(page, 'p0c4').click();
  await page.click('[data-ws-edit-style="bold"]');
  await expect(page.locator('[data-ws-edit-style="bold"]')).toHaveAttribute('aria-pressed', 'true');
  await wsCellBtn(page, 'next').click();
  await expect.poll(() => page.evaluate(() => WS.cell)).toBe('p0c5');
  await wsCellBtn(page, 'done').click();
  expect(await page.evaluate(() => wsEditJobs().edits.map(e => [e.id, e.newText, e.bold]))).toEqual([['p0c4', 'Paint the door', true]]);
  await page.click('#wsUndo');
  expect(await page.evaluate(() => [WS.items.length, WS.undo.length])).toEqual([0, 0]);
});

test('Redact shows its own panel right after a line was edited', async ({ page }) => {
  await wsEditOn(page);
  await wsLine(page, 'p0l0').click(); await wsReplace(page, 'Changed');
  await page.click('[data-ws-tool="redact"]');
  await expect(page.locator('#wsFindText')).toBeVisible();
});

test('the first tap on a change works while a cell is being typed in', async ({ page }) => {
  await wsTableOn(page);
  await wsLine(page, 'p0c4').click(); await wsReplace(page, 'Paint the gate');
  await wsLine(page, 'p0c7').click(); await wsReplace(page, 'Oil the gate');
  await page.locator('#wsChanges .ws-row', { hasText: 'Paint the gate' }).locator('[data-ws-rm]').click();
  expect(await page.evaluate(() => wsEditJobs().edits.map(e => [e.id, e.newText]))).toEqual([['p0c7', 'Oil the gate']]);      // gone, and what was typed is saved
  await wsLine(page, 'p0c5').click(); await wsReplace(page, 'Soon');
  await page.locator('#wsChanges .ws-row', { hasText: 'Oil the gate' }).click();
  await expect.poll(() => page.evaluate(() => WS.cell)).toBe('p0c7');
  expect(await page.evaluate(() => wsEditJobs().edits.map(e => e.newText).sort())).toEqual(['Oil the gate', 'Soon']);
});

test('Undo and Redo with the caret in the words show the right words and keep them', async ({ page }) => {
  await wsEditOn(page);
  await wsLine(page, 'p0l0').click(); await wsReplace(page, 'First'); await page.keyboard.press('Escape');
  await wsEditBox(page).click(); await wsReplace(page, 'Second');
  await page.click('#wsUndo');
  await expect(wsEditBox(page)).toHaveText('First');
  await page.click('#wsRedo');
  await expect(wsEditBox(page)).toHaveText('Second');
  await page.click('#wsUndo'); await page.keyboard.type(' again');
  await page.click('#wsRedo');                                                         // typing is a new change, so there is nothing to redo and nothing is lost
  await expect(wsEditBox(page)).toHaveText('First again');
  await page.click('[data-ws-tool="select"]');
  expect((await page.evaluate(() => wsEditJobs().edits))[0].newText).toBe('First again');
});

test('Undo with the caret in a text box goes back to the earlier words', async ({ page }) => {
  await wsWith(page, await makePdf('boxundo', 1));
  await wsPlaceText(page);
  const box = page.locator('.ws-text .ws-txt');
  await page.keyboard.type('First'); await page.keyboard.press('Escape');
  await box.click(); await page.keyboard.press('End'); await page.keyboard.type(' and more');
  await page.click('#wsUndo');
  await expect(box).toHaveText('First');
  await page.click('[data-ws-tool="select"]');
  expect(await page.evaluate(() => WS.items[0].text)).toBe('First');
});

test('undoing a text box takes the whole box away, and Redo brings it back with its words', async ({ page }) => {
  await wsWith(page, await makePdf('boxghost', 1));
  await wsPlaceText(page);
  await page.keyboard.type('Hello'); await page.keyboard.press('Escape');
  await page.click('#wsUndo');
  expect(await page.evaluate(() => WS.items.length)).toBe(0);
  await expect(page.locator('#wsDownload')).toBeDisabled();
  await page.click('#wsRedo');
  await expect(page.locator('.ws-text .ws-txt')).toHaveText('Hello');
});

test('looking at a line does not throw Redo away', async ({ page }) => {
  await wsEditOn(page);
  await wsLine(page, 'p0l0').click(); await wsReplace(page, 'Changed'); await page.keyboard.press('Escape');
  await page.click('#wsUndo');
  await wsLine(page, 'p0l2').click(); await page.keyboard.press('Escape');
  await page.click('#wsRedo');
  expect(await page.evaluate(() => wsEditJobs().edits.map(e => e.newText))).toEqual(['Changed']);
});

test.describe('the workspace under a finger', () => {
  test.use({ viewport: { width: 390, height: 700 }, isMobile: true, hasTouch: true });
  test('tapping on while the page still zooms leaves only the last cell open', async ({ page }) => {
    await wsTableOn(page);
    await page.evaluate(() => { wsEditLine('p0c4'); wsMoveCell('next'); });
    await page.waitForTimeout(700);
    const r = await page.evaluate(() => ({ cell: WS.cell, lines: WS.items.map(i => i.lineId), caret: wsFind(+document.activeElement.closest('.ws-obj')?.dataset.id)?.lineId }));
    expect(r).toEqual({ cell: 'p0c5', lines: ['p0c5'], caret: 'p0c5' });
    await wsCellBtn(page, 'done').tap();
    expect(await page.evaluate(() => [WS.items.length, WS.undo.length])).toEqual([0, 0]);
  });
  test('changing page while the page still zooms leaves no change behind', async ({ page }) => {
    await wsTableOn(page);
    await page.evaluate(() => { wsEditLine('p0c4'); wsGoto(1); });
    await page.waitForTimeout(700);
    expect(await page.evaluate(() => [WS.cur, WS.items.length, WS.undo.length])).toEqual([1, 0, 0]);
  });
  const touch = async (page, frames) => {                                              // real touches, so the browser scrolls as it would
    const cdp = await page.context().newCDPSession(page);
    for (const [i, pts] of frames.entries()) {
      await cdp.send('Input.dispatchTouchEvent', { type: i === 0 ? 'touchStart' : 'touchMove', touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
      await page.waitForTimeout(16);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(150);
  };
  const stage = async (page, tool) => {
    await wsWith(page, await makeFontPdf('finger', 'Helvetica', 18));
    await page.evaluate(() => wsSetZoom(2));
    await page.click(`[data-ws-tool="${tool}"]`);
    const b = await page.locator('#wsStage').boundingBox();
    return [b.x + 120, b.y + 82];                                                      // on the first line of text
  };
  const STEPS = [0, 6, 14, 26, 40, 60, 80];
  for (const tool of ['text', 'mark']) {
    test(`with ${tool} on, scrolling and pinching add nothing and a tap still works`, async ({ page }) => {
      const [x, y] = await stage(page, tool);
      await touch(page, STEPS.map(d => [[x, y - d]]));
      expect(await page.evaluate(() => [$('wsStage').scrollTop > 0, WS.items.length])).toEqual([true, 0]);
      await page.evaluate(() => { $('wsStage').scrollTop = 0; });
      await touch(page, [[[x, y]], ...STEPS.map(d => [[x, y], [x + 60 + d, y + d]])]);
      expect(await page.evaluate(() => [WS.zoom > 2, WS.items.length])).toEqual([true, 0]);
      await page.evaluate(async () => { await wsSetZoom(2); $('wsStage').scrollTo(0, 0); });
      await page.touchscreen.tap(x, y);
      await expect.poll(() => page.evaluate(() => WS.items.map(i => i.kind))).toEqual([tool]);
      if (tool === 'text') await expect(page.locator('.ws-text .ws-txt')).toBeFocused();
      else { await page.touchscreen.tap(x, y); expect(await page.evaluate(() => WS.items.length)).toBe(0); }      // a second tap takes the highlight away
    });
  }
  test('with Redact on, one finger draws the box and two scroll and zoom', async ({ page }) => {
    const [x, y] = await stage(page, 'redact');
    await touch(page, STEPS.map(d => [[x + d, y + d]]));
    const r = await page.evaluate(() => WS.items.map(i => [i.w * wsLayerRect().width, i.h * wsLayerRect().height].map(Math.round)));
    expect(r).toEqual([[80, 80]]);
    await page.evaluate(() => wsUndo());
    await touch(page, [[[x, y + 100]], ...STEPS.map(d => [[x, y + 100 - d], [x + 80, y + 100 - d]])]);
    const top = await page.evaluate(() => [$('wsStage').scrollTop, WS.items.length, WS.zoom]);
    expect(top[0]).toBeGreaterThan(50); expect(top.slice(1)).toEqual([0, 2]);
    await touch(page, [[[x, y]], ...STEPS.map(d => [[x, y], [x + 60 + d, y + d]])]);
    expect(await page.evaluate(() => [WS.zoom > 2, WS.items.length, document.querySelectorAll('.ws-drag').length])).toEqual([true, 0, 0]);
  });
});

test('download with a text edit sends the file, the edit and the redactions in one request', async ({ page }) => {
  const calls = await wsMockApply(page);
  await wsWith(page, await makePdf('one', 1));
  await wsAddTextEdit(page); await wsAddRedact(page);
  await page.click('#wsDownload');
  await expect(page.locator('#wsSteps')).toContainText('Text edits (1)');
  await expect(page.locator('#wsSteps')).toContainText('Redactions (1)');
  const out = await download(page, '#wsDialogGo');
  expect(out).toContain('-edited.pdf');
  expect(calls.apply).toBe(1);
  expect(calls.body).toContain('name="file"');
  expect(calls.body).toContain('"newText":"New words"');
  expect(calls.body).toMatch(/name="redactions"[\s\S]*"bbox":\[/);
  allowServerOnly();
});

test('added text and images are drawn on the returned PDF as real items', async ({ page }) => {
  await wsMockApply(page);
  await wsWith(page, await makePdf('layers', 1));
  await wsAddTextEdit(page);
  await wsTextItem(page, { text: 'Added on device', y: 0.6 });
  const png = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = c.height = 20; const x = c.getContext('2d'); x.fillStyle = '#c81e1e'; x.fillRect(0, 0, 20, 20); return c.toDataURL('image/png'); });
  await page.evaluate(src => wsAdd({ kind: 'image', page: 0, x: 0.5, y: 0.5, w: 0.2, h: 0.14, src, label: 'Image' }), png);
  await page.click('#wsDownload');
  const out = await download(page, '#wsDialogGo');
  const text = (await pageTexts(out))[0];
  expect(text).toContain('served page 1 selectable');                                // what the server returned
  expect(text).toContain('Added on device');                                         // drawn on top, still real text
  const img = await renderStats(page, out, [300, 430, 80, 80]);
  expect(img.mid[0]).toBeGreaterThan(150);
  allowServerOnly();
});

test('the report lists the font used and shrunk edits before anything is saved', async ({ page }) => {
  await wsMockApply(page, { report: [wsApplied(), wsApplied({ id: 'p0l1', fontSource: 'page', fontName: 'Helvetica', scale: 0.9, note: 'Used the font from this page. Shrunk to 90% to fit' })] });
  await wsWith(page, await makePdf('report', 1));
  await wsAddTextEdit(page); await wsAddTextEdit(page, { lineId: 'p0l1', text: 'Second', label: 'Text edit: “Second”' });
  await wsGoDownload(page);
  await expect(page.locator('#wsReport')).toBeVisible();
  await expect(page.locator('#wsReport')).toContainText('Carlito');
  await expect(page.locator('#wsReport')).toContainText('close match for Calibri');
  await expect(page.locator('#wsReport')).toContainText('90%');
  await expect(page.locator('#wsReportBack')).toContainText('Keep editing');
  const out = await download(page, '#wsReportGo');
  expect(out).toContain('-edited.pdf');
  allowServerOnly();
});

test('a skipped edit offers Go back and Download without them, and going back keeps every change', async ({ page }) => {
  await wsMockApply(page, { report: [wsApplied({ status: 'skipped', reason: 'too-wide', fontSource: null, fontName: null, note: 'The new text is too wide to fit; the line was left unchanged' })] });
  await wsWith(page, await makePdf('skip', 1));
  await wsAddTextEdit(page);
  await wsGoDownload(page);
  await expect(page.locator('#wsReport')).toContainText('could not be applied');
  await expect(page.locator('#wsReport')).toContainText('too wide');
  await expect(page.locator('#wsReportBack')).toContainText('Go back and shorten');
  await expect(page.locator('#wsReportGo')).toContainText('Download without them');
  await page.click('#wsReportBack');
  await expect(page.locator('#wsReport')).toBeHidden();
  expect(await page.evaluate(() => WS.items.length)).toBe(1);
  allowServerOnly();
});

test('server unreachable offers Retry and Download without the server steps, listing what is left out', async ({ page }) => {
  const calls = await wsMockApply(page, { failApply: 2 });                             // both attempts of the first try fail
  await wsWith(page, await makePdf('down', 1));
  await wsAddTextEdit(page); await wsAddRedact(page);
  await wsGoDownload(page);
  await expect(page.locator('#wsFail')).toBeVisible();
  await expect(page.locator('#wsFail')).toContainText('Could not reach the conversion server');
  await expect(page.locator('#wsFail')).toContainText('Text edits (1)');
  await expect(page.locator('#wsFail')).toContainText('left out');
  await expect(page.locator('#wsFail')).toContainText('Redactions (1)');
  await expect(page.locator('#wsFail')).toContainText('pictures');
  expect(await page.evaluate(() => WS.items.length)).toBe(2);
  const out = await download(page, '#wsFailRetry');                                    // the server is back
  expect(out).toContain('-edited.pdf');
  expect(calls.apply).toBe(3);
  expect(errors.every(e => /Failed to load resource/.test(e))).toBe(true); errors.length = 0;
  allowServerOnly();
});

test('Keep editing closes the failure panel and keeps every change', async ({ page }) => {
  await wsMockApply(page, { failApply: 99 });
  await wsWith(page, await makePdf('keep', 1));
  await wsAddTextEdit(page);
  await wsGoDownload(page);
  await page.click('#wsFailKeep');
  await expect(page.locator('#wsFail')).toBeHidden();
  expect(await page.evaluate(() => WS.items.length)).toBe(1);
  errors.length = 0; allowServerOnly();
});

test('nothing is uploaded when there are no text edits or redactions', async ({ page }) => {
  const calls = await wsMockApply(page);
  await wsWith(page, await makePdf('local', 1));
  await wsTextItem(page, { text: 'Local only' });
  await page.click('#wsDownload');
  await expect(page.locator('#wsDialog')).toContainText('Nothing is uploaded');
  const out = await download(page, '#wsDialogGo');
  expect((await pageTexts(out))[0]).toContain('Local only');
  expect(calls.apply).toBe(0);
  expect(out).toContain('-edited.pdf');
});

/* ── Workspace: redaction through the server (server is mocked) ── */
test('redaction in the workspace goes to the server and the page stays selectable', async ({ page }) => {
  const calls = await wsMockApply(page);
  await wsWith(page, await makePdf('red', 1));
  await wsAddRedact(page);
  await page.click('#wsDownload');
  const out = await download(page, '#wsDialogGo');
  expect(calls.apply).toBe(1);
  expect(calls.body).toContain('name="redactions"');
  expect(calls.body).toContain('"color":"#000000"');
  expect((await pageTexts(out))[0]).toContain('served page 1 selectable');          // real text, not a picture
  allowServerOnly();
});

test('redact needs no notice but the download dialog says it uses the server', async ({ page }) => {
  await wsMockApply(page);
  await wsWith(page, await makePdf('red', 1));
  await wsAddRedact(page);
  await page.click('[data-ws-tool="redact"]');
  await expect(page.locator('#wsNotice')).toBeHidden();
  await expect(page.locator('#wsInspector .ws-badge')).toHaveText('Server');
  await expect(page.locator('[data-ws-tool="redact"] .ws-srv-tag')).toHaveText('Server');
  await page.click('#wsDownload');
  await expect(page.locator('#wsDialog')).toContainText('send your PDF to our server');
  await expect(page.locator('#wsSteps li', { hasText: 'Redactions (1)' })).toContainText('Server');
  await expect(page.locator('#wsSteps li')).toHaveCount(1);                       // nothing else was changed, so no other step is listed
});

test('help text for Redact no longer says pages become pictures', async ({ page }) => {
  await wsWith(page, await makePdf('red', 1));
  await page.click('[data-ws-tool="redact"]');
  await expect(page.locator('#wsInspector')).not.toContainText('become pictures');
  await expect(page.locator('#wsInspector')).toContainText('removed for real');
});


/* ── Workspace: Edit text against the real server (optional) ──
   Start the server first:  PORT=38417 node server.js   (in pdf-studio-server)
   Then run:                SERVER_E2E=http://127.0.0.1:38417 npx playwright test -g "real server" */
test('edit text round trip against the real server', async ({ page }) => {
  test.skip(!process.env.SERVER_E2E, 'set SERVER_E2E to the address of a local server to run this');
  test.setTimeout(60000);
  await page.route(`${SERVER}/**`, async route => {
    const local = route.request().url().replace(SERVER, process.env.SERVER_E2E);
    const response = await route.fetch({ url: local });
    await route.fulfill({ response, headers: { ...response.headers(), 'access-control-allow-origin': '*' } });
  });
  await wsWith(page, await makePdf('real', 1));                                       // "real page 1 selectable" in Helvetica 18 at 50, 780
  await page.click('[data-ws-tool="edit"]'); await page.click('#wsNoticeGo');
  await expect(page.locator('[data-ws-tool="edit"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#wsHot .ws-line:not(.off)').first()).toBeVisible();
  await page.locator('#wsHot .ws-line:not(.off)').first().click();
  await wsReplace(page, 'Changed by the real server');
  await page.keyboard.press('Escape');
  await page.click('#wsDownload'); await page.click('#wsDialogGo');
  await expect(page.locator('#wsReport')).toBeVisible();
  const out = await download(page, '#wsReportGo');
  const text = (await pageTexts(out))[0];
  expect(text).toContain('Changed by the real server');
  expect(text).not.toContain('selectable');
  expect(text).not.toContain('real page 1');
  allowServerOnly();
});

/* ── Workspace: review fixes for Edit text ── */
test('Undo while typing in an edited line undoes it and keeps it out of the file', async ({ page }) => {
  await wsEditOn(page);
  await wsLine(page, 'p0l0').click();
  await page.keyboard.press('Control+A'); await page.keyboard.type('Typed then undo');
  await page.click('#wsUndo');
  expect(await page.evaluate(() => WS.items.length)).toBe(0);
  await expect(wsLine(page, 'p0l0')).toHaveCount(1);
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => WS.items.length)).toBe(0);
});

test('Undo while typing a second version goes back to the first version on screen and in the model', async ({ page }) => {
  await wsEditOn(page);
  await wsLine(page, 'p0l0').click();
  await wsReplace(page, 'First version'); await page.keyboard.press('Escape');
  await wsEditBox(page).click();
  await wsReplace(page, 'Second version');
  await page.click('#wsUndo');
  await expect(wsEditBox(page)).toHaveText('First version');
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => WS.items[0].text)).toBe('First version');
});

test('Undo with an emptied line goes back one step instead of dropping the whole edit', async ({ page }) => {
  await wsEditOn(page);
  await wsLine(page, 'p0l0').click();
  await wsReplace(page, 'Kept words'); await page.keyboard.press('Escape');
  await wsEditBox(page).click();
  await wsReplace(page, '');
  await page.click('#wsUndo');
  await expect(wsEditBox(page)).toHaveText('Kept words');
});

test('Download cannot start twice and a result for a closed document is dropped', async ({ page }) => {
  let release; const gate = new Promise(r => { release = r; });
  const served = fs.readFileSync(await makePdf('served', 1)); let applies = 0;
  await page.route(`${SERVER}/**`, async route => {
    const headers = { 'access-control-allow-origin': '*' }, url = route.request().url();
    if (url.endsWith('/ping')) return route.fulfill({ status: 200, headers, body: 'ok' });
    applies++; await gate;
    return wsJson(route, headers, { ok: true, data: served.toString('base64'), report: [wsApplied()] });
  });
  await wsWith(page, await makePdf('first', 1));
  await wsAddTextEdit(page);
  await wsGoDownload(page);
  await page.keyboard.press('Control+s');                                             // the overlay blocks the mouse, not the keyboard
  await expect(page.locator('#wsDialog')).toBeHidden();
  await page.setInputFiles('#wsFileInput', await makePdf('second', 1));
  await expect(page.locator('#wsFileName')).toContainText('second.pdf');
  let downloaded = false; page.on('download', () => { downloaded = true; });
  release();
  await page.waitForTimeout(1200);
  expect(applies).toBe(1);
  expect(downloaded).toBe(false);
  await expect(page.locator('#wsReport')).toBeHidden();
  allowServerOnly();
});

test('a row in the report is marked when letters could not be drawn', async ({ page }) => {
  await wsMockApply(page, { report: [wsApplied({ missing: ['€'], note: 'Used Carlito; 1 letter could not be drawn in any available font' })] });
  await wsWith(page, await makePdf('miss', 1));
  await wsAddTextEdit(page);
  await wsGoDownload(page);
  await expect(page.locator('#wsReportList .ws-num')).toHaveText('!');
  await expect(page.locator('#wsReport')).toContainText('could not be drawn');
  allowServerOnly();
});

/* ── Workspace: click a line to redact it, and Find text ── */
const wsClickAt = async (page, fx, fy) => {
  const b = await page.locator('#wsLayer').boundingBox();
  await page.mouse.click(b.x + b.width * fx, b.y + b.height * fy);
};
const wsRedactions = page => page.evaluate(() => WS.items.filter(i => i.kind === 'redact').map(i => ({ id: i.id, page: i.page, x: i.x, y: i.y, w: i.w, h: i.h, label: i.label, pw: i.pw })));
const wsFind = async (page, q) => { await page.fill('#wsFindText', q); await page.click('[data-ws-find]'); };

test('clicking a line with the Redact tool redacts that whole line', async ({ page }) => {
  await wsWith(page, await makePdf('click', 1));                                      // "click page 1 selectable" at 50, 780 (size 18)
  await page.click('[data-ws-tool="redact"]');
  await wsClickAt(page, 120 / 595, 58 / 842);
  await expect(page.locator('#wsChanges .ws-row')).toHaveCount(1);
  const [r] = await wsRedactions(page);
  expect(r.label).toContain('click page 1 selectable');
  expect(r.x * 595).toBeLessThan(50); expect(r.x * 595).toBeGreaterThan(44);          // starts at the line, with a little room
  expect((r.x + r.w) * 595).toBeGreaterThan(190);
  expect(await page.evaluate(() => WS.undo.length)).toBe(1);
});

test('clicking where there is no text explains how to draw a box instead', async ({ page }) => {
  await wsWith(page, await makePdf('click', 1));
  await page.click('[data-ws-tool="redact"]');
  await wsClickAt(page, 0.5, 0.3);                                                    // empty page, inside the visible area
  await expect(page.locator('#toast')).toContainText('Drag to draw a box');
  expect((await wsRedactions(page)).length).toBe(0);
});

test('dragging a box still works and clicking a line does not add two', async ({ page }) => {
  await wsWith(page, await makePdf('drag', 1));
  await wsAddRedact(page);
  expect((await wsRedactions(page)).length).toBe(1);
});

test('Find text marks every match on every page as one undo step, case blind', async ({ page }) => {
  await wsWith(page, await makePdf('find', 2));                                       // "find page N selectable" on each page
  await page.click('[data-ws-tool="redact"]');
  await wsFind(page, 'PAGE');
  await expect(page.locator('#wsFindNote')).toContainText('Marked 2 matches on 2 pages');
  const reds = await wsRedactions(page);
  expect(reds.map(r => r.page)).toEqual([0, 1]);
  const full = 190;                                                                    // the line is about 230 pt wide; the word "page" is about 40
  for (const r of reds) {
    expect(r.w * 595).toBeGreaterThan(30); expect(r.w * 595).toBeLessThan(60);
    expect(r.x * 595).toBeGreaterThan(50 + 25); expect(r.x * 595).toBeLessThan(50 + 55);
  }
  void full;
  expect(await page.evaluate(() => WS.undo.length)).toBe(1);
  await page.click('#wsUndo');
  expect((await wsRedactions(page)).length).toBe(0);
});

test('Find text reports no matches and empty searches, and Enter starts it', async ({ page }) => {
  await wsWith(page, await makePdf('none', 1));
  await page.click('[data-ws-tool="redact"]');
  await page.click('[data-ws-find]');
  await expect(page.locator('#wsFindNote')).toContainText('Type something to find');
  await page.fill('#wsFindText', 'zebra'); await page.press('#wsFindText', 'Enter');
  await expect(page.locator('#wsFindNote')).toContainText('No matches');
  await page.fill('#wsFindText', 'selectable'); await page.press('#wsFindText', 'Enter');
  await expect(page.locator('#wsFindNote')).toContainText('Marked 1 match on 1 page');
  await expect(page.locator('#wsFindText')).toHaveValue('selectable');               // the box keeps what was typed
});

test('Find text is ignored when another PDF is opened while it runs', async ({ page }) => {
  await wsWith(page, await makePdf('first', 1));
  await page.click('[data-ws-tool="redact"]');
  await page.evaluate(() => { const f = wsPageText; window.wsPageText = async i => { await new Promise(r => setTimeout(r, 400)); return f(i); }; });
  await wsFind(page, 'page');
  await page.setInputFiles('#wsFileInput', await makePdf('second', 1));
  await expect(page.locator('#wsFileName')).toContainText('second.pdf');
  await page.waitForTimeout(900);
  expect((await wsRedactions(page)).length).toBe(0);
});

test('a redaction made by Find text goes to the server in page coordinates', async ({ page }) => {
  const calls = await wsMockApply(page);
  await wsWith(page, await makePdf('send', 1));                                       // "send page 1 selectable" at 50, 780 (size 18)
  await page.click('[data-ws-tool="redact"]');
  await wsFind(page, 'selectable');
  await page.click('#wsDownload');
  await download(page, '#wsDialogGo');
  const [x0, y0, x1, y1] = JSON.parse(/"bbox":(\[[^\]]*\])/.exec(calls.body)[1]);
  expect(x0).toBeGreaterThan(140); expect(x0).toBeLessThan(165);                      // the last word of the line
  expect(x1).toBeGreaterThan(x0 + 60); expect(x1).toBeLessThan(250);
  expect(y0).toBeGreaterThan(40); expect(y0).toBeLessThan(55);                        // in points from the top of the page
  expect(y1).toBeGreaterThan(62); expect(y1).toBeLessThan(75);
  allowServerOnly();
});

test('Find text really removes the words in the real server file (optional)', async ({ page }) => {
  test.skip(!process.env.SERVER_E2E, 'set SERVER_E2E to the address of a local server to run this');
  test.setTimeout(60000);
  await page.route(`${SERVER}/**`, async route => {
    const response = await route.fetch({ url: route.request().url().replace(SERVER, process.env.SERVER_E2E) });
    await route.fulfill({ response, headers: { ...response.headers(), 'access-control-allow-origin': '*' } });
  });
  await wsWith(page, await makePdf('real', 1));
  await page.click('[data-ws-tool="redact"]');
  await wsFind(page, 'selectable');
  await page.click('#wsDownload');
  const out = await download(page, '#wsDialogGo');
  const text = (await pageTexts(out))[0];
  expect(text).not.toContain('selectable');
  expect(text).toContain('real page 1');                                              // the rest of the line survives
  allowServerOnly();
});

/* ── Polish: honest errors, Undo instead of pop-ups, phone layout ── */
test('errors are explained in plain words, never raw', async ({ page }) => {
  const msgs = await page.evaluate(() => {
    const e = (name, message) => Object.assign(new Error(message), { name });
    return [
      friendlyError(e('InvalidPDFException', 'Invalid PDF structure.'), 'open this PDF'),
      friendlyError(e('PasswordException', 'No password given'), 'open this PDF'),
      friendlyError(e('TypeError', 'Failed to fetch'), 'convert this PDF'),
      friendlyError(e('TypeError', "Cannot read properties of undefined (reading 'x')"), 'merge these PDFs'),
      friendlyError(userErr('This JPG is damaged'), 'open that image'),
    ];
  });
  expect(msgs[0]).toContain("couldn't read this file as a PDF");
  expect(msgs[1]).toContain('password protected');
  expect(msgs[2]).toContain('conversion server');
  expect(msgs[3]).toBe("We couldn't merge these PDFs. Please try again. If it keeps happening, re-save the file and add it again.");
  expect(msgs[4]).toBe('This JPG is damaged');
});

test('deleting pages offers Undo instead of a pop-up', async ({ page }) => {
  let dialogs = 0; page.on('dialog', () => dialogs++);
  await openTool(page, 'pages');
  await page.setInputFiles('#panel-pages input[type=file]', await makePdf('undo', 3));
  await expect(page.locator('.page-thumb')).toHaveCount(3);
  await page.locator('.page-thumb').nth(1).click();
  await page.click('#deleteSelectedBtn');
  await expect(page.locator('.page-thumb')).toHaveCount(2);
  await expect(page.locator('#toast')).toContainText('Deleted 1 page.');
  await page.click('#toast .toast-action');
  await expect(page.locator('.page-thumb')).toHaveCount(3);
  expect(await page.evaluate(() => S.toolPages.pages.map(p => p.pageNum))).toEqual([1, 2, 3]);   // back in the same order
  expect(dialogs).toBe(0);
});

test('merge labels files and pages separately and explains a disabled button', async ({ page }) => {
  await openTool(page, 'merge');
  await expect(page.locator('#mergeBtn')).toHaveAttribute('title', /at least 2 PDFs/);
  await expect(page.locator('#previewFooter')).toBeHidden();                 // Merge has its own button; no dead Download PDF
  await page.setInputFiles('#mergeInput', [await makePdf('one', 2), await makePdf('two', 1)]);
  await expect(page.locator('#mergeDocCount')).toHaveText('File 2 of 2');
  await expect(page.locator('#mergePgCount')).toHaveText('Page 1 of 1');
  await page.click('#mergePrevDoc');
  await expect(page.locator('#mergePgCount')).toHaveText('Page 1 of 2');
  await expect(page.locator('#mergeHint')).toContainText('order shown');
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('an empty preview is hidden and the ready action stays in reach', async ({ page }) => {
    await openTool(page, 'merge');
    await expect(page.locator('.preview-area')).toBeHidden();
    await page.setInputFiles('#mergeInput', [await makePdf('one', 1), await makePdf('two', 1)]);
    await expect(page.locator('#mergeBtn')).toBeEnabled();
    const box = await page.locator('#mergeBtn').boundingBox();
    expect(box.y + box.height).toBeLessThanOrEqual(844);                     // pinned on screen, not below the fold
  });

  test('form fields are at least 16px so iOS does not zoom in', async ({ page }) => {
    await openTool(page, 'split');
    const sizes = await page.$$eval('input:not([type=range]):not([type=checkbox]):not([type=radio]):not([type=color]):not([type=file]), select, textarea',
      els => els.map(e => parseFloat(getComputedStyle(e).fontSize)));
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(16);
  });

  test('a loaded PDF still fits the screen width', async ({ page }) => {
    await openTool(page, 'split');
    await page.setInputFiles('#panel-split input[type=file]', await makePdf('fit', 1));
    await expect(page.locator('#previewCanvas')).toBeVisible();
    const w = await page.locator('#previewCanvas').evaluate(c => c.getBoundingClientRect().width);
    expect(w).toBeLessThanOrEqual(390);
  });
});

/* ── Server waits: honest stages, Cancel, warm-up and Try again ── */
test('a sleeping server shows the waking screen, and Cancel stops cleanly', async ({ page }) => {
  let held = null, posts = 0;
  await page.route(`${SERVER}/**`, route => {
    if (route.request().url().endsWith('/ping')) { held = route; return; }     // asleep: the ping is never answered
    posts++; return route.abort();
  });
  await openTool(page, 'unlock');
  await page.setInputFiles('#unlockFileInput', fakeLocked());
  await page.click('#unlockBtn');
  await expect(page.locator('#loadingText')).toHaveText('Waking up the converter…');
  await expect(page.locator('#loadingHint')).toContainText('up to a minute');
  await expect(page.locator('#loadingTime')).toHaveText(/^\d+s$/);              // a running timer, not a promise
  await page.click('#loadingCancel');
  await expect(page.locator('#loadingOverlay')).toBeHidden();
  await expect(page.locator('#toast')).toContainText('Cancelled');
  await expect(page.locator('#unlockBtn')).toBeEnabled();
  expect(posts).toBe(0);                                                        // nothing was sent while it slept
  expect(held).not.toBeNull();
  allowServerOnly();
});

test('Escape cancels a server request that is taking a while', async ({ page }) => {
  await page.route(`${SERVER}/**`, route => {
    const headers = { 'access-control-allow-origin': '*' };
    if (route.request().url().endsWith('/ping')) return route.fulfill({ status: 200, headers, body: 'ok' });
    // the conversion itself never answers
  });
  await openTool(page, 'unlock');
  await page.setInputFiles('#unlockFileInput', fakeLocked());
  await page.click('#unlockBtn');
  await expect(page.locator('#loadingText')).toHaveText('Removing the password…');
  await expect(page.locator('#loadingCancel')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#loadingOverlay')).toBeHidden();
  await expect(page.locator('#toast')).toContainText('Cancelled. Nothing was changed.');
  errors.length = 0; allowServerOnly();
});

test('opening a server tool wakes the server early, so the request skips the wait', async ({ page }) => {
  let pings = 0;
  const clean = fs.readFileSync(await makePdf('early', 1));
  await page.route(`${SERVER}/**`, route => {
    const headers = { 'access-control-allow-origin': '*' };
    if (route.request().url().endsWith('/ping')) { pings++; return route.fulfill({ status: 200, headers, body: 'ok' }); }
    return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify({ ok: true, data: clean.toString('base64') }) });
  });
  await openTool(page, 'unlock');
  await expect.poll(() => pings).toBe(1);                                       // woken on open
  await page.setInputFiles('#unlockFileInput', fakeLocked());
  await download(page, '#unlockBtn');
  expect(pings).toBe(1);                                                        // already awake: no second wake
  allowServerOnly();
});

test('a failed request offers Try again, which works once the server is up', async ({ page }) => {
  let posts = 0;
  const clean = fs.readFileSync(await makePdf('again', 1));
  await mockServer(page, (route, headers) => {
    posts++;
    if (posts <= 2) return route.fulfill({ status: 502, headers, contentType: 'text/html', body: '<html>Bad gateway</html>' });
    return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify({ ok: true, data: clean.toString('base64') }) });
  });
  await openTool(page, 'unlock');
  await page.setInputFiles('#unlockFileInput', fakeLocked());
  await page.click('#unlockBtn');
  await expect(page.locator('#toast')).toContainText('still starting up');
  const out = await download(page, '#toast .toast-action');
  expect((await pageTexts(out))[0]).toContain('again page 1');
  errors.length = 0; allowServerOnly();
});

test('being asked to wait a minute is explained, sent only once, and offers Try again', async ({ page }) => {
  let posts = 0;
  const clean = fs.readFileSync(await makePdf('patience', 1));
  await mockServer(page, (route, headers) => {
    posts++;
    if (posts === 1) return route.fulfill({ status: 429, headers, contentType: 'application/json',
      body: JSON.stringify({ ok: false, error: 'That was a lot of requests in a short time. Please wait a minute, then try again.', retry: true }) });
    return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify({ ok: true, data: clean.toString('base64') }) });
  });
  await openTool(page, 'unlock');
  await page.setInputFiles('#unlockFileInput', fakeLocked());
  await page.click('#unlockBtn');
  await expect(page.locator('#toast')).toContainText('wait a minute');
  expect(posts).toBe(1);
  const out = await download(page, '#toast .toast-action');
  expect((await pageTexts(out))[0]).toContain('patience page 1');
  errors.length = 0; allowServerOnly();
});

test('a wrong password does not offer Try again', async ({ page }) => {
  await mockServer(page, (route, headers) => route.fulfill({ status: 200, headers, contentType: 'application/json',
    body: JSON.stringify({ ok: false, error: 'Incorrect password.' }) }));
  await openTool(page, 'unlock');
  await page.setInputFiles('#unlockFileInput', fakeLocked());
  await page.click('#unlockBtn');
  await expect(page.locator('#toast')).toContainText('Incorrect password');
  await expect(page.locator('#toast .toast-action')).toHaveCount(0);           // the same password would fail again
  allowServerOnly();
});

/* ── Said once is enough ── */
test('no screen says the same thing twice', async ({ page }) => {
  await quietServer(page);
  await page.goto('/');
  const texts = root => page.evaluate(sel => [...document.querySelectorAll(`${sel} :is(p, h1, h2, small, .btn-ghost)`)].filter(e => e.checkVisibility()).map(e => e.innerText.trim().toLowerCase()), root);
  const home = (await texts('.hero')).join('\n') + '\n' + (await page.locator('#tagline').innerText()).toLowerCase();
  for (const words of ['by design', 'sign-up', 'track', 'never leave', 'device']) expect(home.split(words).length - 1, words).toBeLessThanOrEqual(1);
  for (const tool of POLISH_TOOLS) {
    await page.evaluate(t => showEditor(t), tool);
    const all = await texts(`#panel-${tool}`);
    expect(new Set(all).size, tool).toBe(all.length);
    const words = all.join('\n');
    for (const w of ['our server', 'your device', 'this device', 'choose a pdf']) expect(words.split(w).length - 1, `${tool}: ${w}`).toBeLessThanOrEqual(1);
  }
  allowServerOnly();
});

test('where downloads go is explained once, then kept short', async ({ page }) => {
  await page.goto('/');
  expect(await page.evaluate(() => [lookFor('a.pdf'), lookFor('b.pdf'), nextDownload(), nextDownload()])).toEqual(
    ['Look for a.pdf where your browser saves downloads.', 'Look for b.pdf.', 'When you are ready, choose Download PDF.', '']);
});

/* ── The drawing on the home screen ── */
test('the papers on the home screen never cover the words, on any screen', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const [width, height] of [[320, 568], [390, 844], [430, 932], [820, 1180], [1024, 768], [1280, 800]]) {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await page.evaluate(() => Promise.all(document.getAnimations().filter(a => a.effect.getTiming().iterations === 1).map(a => a.finish())));
    const m = await page.evaluate(() => {
      const box = e => e.getBoundingClientRect(), words = [...document.querySelectorAll('.hero-copy > *')];
      const hits = [...document.querySelectorAll('.sheet, .stamp')].flatMap(s => words.filter(w => {
        const a = box(s), range = document.createRange(); range.selectNodeContents(w); const b = range.getBoundingClientRect();
        return a.left < b.right && a.right > b.left && a.top < b.bottom + 4 && a.bottom + 4 > b.top;
      }).map(w => `${s.className} over ${w.className || w.tagName}`));
      const paper = document.querySelector('.sheet-1');
      return { hits, spills: paper.scrollHeight - paper.clientHeight, tall: paper.offsetHeight / document.querySelector('.hero-art').offsetHeight };
    });
    expect(m.hits, `${width}`).toEqual([]);
    expect(m.spills, `${width}`).toBeLessThanOrEqual(1);         // or a browser may stretch the paper to fit its lines
    expect(m.tall, `${width}`).toBeLessThan(0.86);
  }
});

/* ── File names in full, and messages that say what to do ── */
const LONG = 'Tenancy_agreement_between_landlord_and_tenant_signed_final_version_2026_reviewed_copy';
test.describe('a long file name', () => {
  test.use({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true });
  for (const [tool, input, ext, name] of [
    ['split', '#splitFileInput', 'pdf', '.fi-name'], ['pdftoword', null, 'pdf', '.fi-name'], ['unlock', '#unlockFileInput', 'pdf', '.fi-name'],
    ['merge', '#mergeInput', 'pdf', '.merge-item-name'], ['imagestopdf', '#imgToPdfInput', 'jpg', '.img-to-pdf-item span'], ['resizeimg', '#resizeimgInput', 'jpg', '.photo-name'],
  ]) test(`shows in full in ${tool} on the smallest phone`, async ({ page }) => {
    const buffer = fs.readFileSync(ext === 'pdf' ? await makePdf('long', 2) : fixture('gps.jpg'));
    if (['pdftoword', 'unlock'].includes(tool)) await quietServer(page);
    await openTool(page, tool);
    const file = { name: `${LONG}.${ext}`, mimeType: ext === 'pdf' ? 'application/pdf' : 'image/jpeg', buffer };
    if (input) await page.setInputFiles(input, file); else await chooseFor(page, `${tool}UploadZone`, file);
    const el = page.locator(`#panel-${tool} ${name}, .photo-stage ${name}, .preview-area ${name}`).first();
    await expect(el).toHaveText(`${LONG}.${ext}`);
    await expect(el).toBeVisible();
    // tried again if the card is redrawn while it is being measured
    await expect(async () => {
      const m = await el.evaluate(e => ({ cutX: e.scrollWidth > e.clientWidth + 1, cutY: e.scrollHeight > e.clientHeight + 2, lines: e.clientHeight / parseFloat(getComputedStyle(e).lineHeight), page: document.documentElement.scrollWidth }));
      expect(m).toMatchObject({ cutX: false, cutY: false, page: 320 });
      expect(m.lines).toBeGreaterThan(1.5);
    }).toPass({ timeout: 10000 });
    allowServerOnly();
  });
});

test('a split range that does not fit the PDF says what would', async ({ page }) => {
  await openTool(page, 'split');
  await page.setInputFiles('#splitFileInput', await makePdf('three', 3));
  await expect(page.locator('#splitPageCount')).toContainText('3 pages');
  await page.fill('#splitFrom', '3'); await page.fill('#splitTo', '2');
  await page.click('#splitBtn');
  await expect(page.locator('#toast')).toHaveText('This PDF has 3 pages. Please choose a range from 1 to 3, with the smaller number first.');
});

test('deleting every page explains that one must stay, and nothing is lost', async ({ page }) => {
  await openTool(page, 'pages');
  await page.setInputFiles('#pagesFileInput', await makePdf('keep', 3));
  await expect(page.locator('.page-thumb')).toHaveCount(3);
  await page.click('#selectAllBtn');
  await page.click('#deleteSelectedBtn');
  await expect(page.locator('#toast')).toContainText('A PDF needs at least one page.');
  await expect(page.locator('.page-thumb')).toHaveCount(3);
});

test('files that are not images are all named in one message, and the good one is kept', async ({ page }) => {
  await openTool(page, 'imagestopdf');
  const text = name => ({ name, mimeType: 'text/plain', buffer: Buffer.from('hello') });
  await page.setInputFiles('#imgToPdfInput', [text('a.txt'), { name: 'gps.jpg', mimeType: 'image/jpeg', buffer: fs.readFileSync(fixture('gps.jpg')) }, text('b.txt')]);
  await expect(page.locator('#toast')).toHaveText('a.txt and b.txt are not images. Please choose photos, such as JPG or PNG.');
  await expect(page.locator('.img-to-pdf-item')).toHaveCount(1);
});

test('no message in the code is vague', () => {
  const dir = path.join(__dirname, '..', 'js');
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.js')))
    for (const [, words] of fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/(?:toast|userErr|srvErr)\(\s*([`'"][^\n]*)/g))
      expect(words, f).not.toMatch(/^.(Invalid|Cannot|Error|Failed|Something went wrong|Not an?\b|Too large)/);
});

/* ── What's new: one card after an update, put away for good by either button ── */
const VERSION = +fs.readFileSync(path.join(__dirname, '..', 'js', 'version.js'), 'utf8').match(/APP_VERSION = (\d+)/)[1];
// Opens the app the way someone who last used version `seen` would find it. Set once, so a reload keeps what the app saved.
async function homeAfter(page, seen, returning = true) {
  await page.addInitScript(([s, back]) => {
    if (s !== null && !sessionStorage.getItem('set')) { localStorage.setItem('pdfstudio-seen', s); sessionStorage.setItem('set', '1'); }
    if (back) Object.defineProperty(navigator.serviceWorker, 'controller', { get: () => ({}) });
  }, [seen, returning]);
  await page.goto('/');
}

test('what is new shows once after an update, and Got it puts it away for good', async ({ page }) => {
  await homeAfter(page, String(VERSION - 1));
  await expect(page.locator('#newsCard')).toBeVisible();
  await expect(page.locator('#newsTitle')).not.toBeEmpty();
  await page.click('#newsOk');
  await expect(page.locator('#newsCard')).toBeHidden();
  await page.reload();
  await expect(page.locator('.btn-hero')).toBeVisible();
  await expect(page.locator('#newsCard')).toBeHidden();
});

test('the main button on what is new opens the tool it talks about, and the card does not return', async ({ page }) => {
  await quietServer(page);                                            // the tool may be one that wakes the server
  await homeAfter(page, String(VERSION - 1));
  const go = await page.evaluate(() => newsFor(String(self.APP_VERSION - 1)).lead.go);
  await page.click('#newsGo');
  if (go === 'edit') await expect(page.locator('#workspaceScreen')).toBeVisible();     // Edit PDF has a screen of its own
  else await expect(page.locator(`#panel-${go}`)).toHaveClass(/active/);
  await page.click('#homeBtn');
  await expect(page.locator('#homeScreen')).toBeVisible();
  await expect(page.locator('#newsCard')).toBeHidden();
  allowServerOnly();
});

test('what is new stays out of the way on a first visit and when nothing changed', async ({ page, browser }) => {
  await homeAfter(page, null, false);
  await expect(page.locator('.btn-hero')).toBeVisible();
  await expect(page.locator('#newsCard')).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('pdfstudio-seen'))).toBe(String(VERSION));   // so the next update is noticed
  await page.reload();
  await expect(page.locator('#newsCard')).toBeHidden();
  const context = await browser.newContext(), back = await context.newPage();                       // someone from before the card existed
  await homeAfter(back, null, true);
  await expect(back.locator('#newsCard')).toBeVisible();
  await context.close();
});

test('what is new shows only unseen releases, newest first, and never a long history', async ({ page }) => {
  await page.goto('/');
  const got = await page.evaluate(() => {
    const list = [9, 10, 11, 8, 13].map(v => ({ v, title: `T${v}`, line: `L${v}.`, more: [`a${v}`, `b${v}`] }));
    const show = seen => { const n = newsFor(seen, 11, list); return n && [n.lead.title, ...n.more]; };
    return { behind: show('10'), far: show('8'), current: show('11'), none: show(null), bad: show('1x'), empty: show(''), future: show('99') };
  });
  const latest = ['T11', 'a11', 'b11'];
  expect(got).toEqual({ behind: latest, far: ['T11', 'a11', 'b11', 'T10. L10.'], current: null, none: latest, bad: latest, empty: latest, future: latest });
});

test('every release in what is new has a drawing, a real tool and plain words, and the current version is there', async ({ page }) => {
  await page.goto('/');
  const list = await page.evaluate(() => NEWS.map(r => ({ v: r.v, art: !!NEWS_ART[r.art]?.draw, tool: !!document.getElementById(r.go === 'edit' ? 'workspaceScreen' : `panel-${r.go}`), words: [r.title, r.line, r.button, ...r.more] })));
  expect(list[0].v).toBe(VERSION);
  for (const r of list) {
    expect(r).toMatchObject({ art: true, tool: true });
    for (const w of r.words) expect(w).not.toMatch(/[\u2013\u2014!]| - /);
  }
});

test.describe('what is new on a small phone', () => {
  test.use({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true });
  test('fits, and every control answers a thumb', async ({ page }) => {
    await homeAfter(page, String(VERSION - 2));
    await page.click('.news-more summary');
    await expect(page.locator('.news-more li').first()).toBeVisible();
    const m = await page.evaluate(() => {
      const box = s => document.querySelector(s).getBoundingClientRect();
      return { wide: document.documentElement.scrollWidth, art: box('.news-art svg').width, heights: ['#newsGo', '#newsOk', '.news-more summary'].map(s => box(s).height) };
    });
    expect(m.wide).toBe(320);
    expect(m.art).toBe(96);
    m.heights.forEach(h => expect(h).toBeGreaterThanOrEqual(44));
  });
});

/* ── Phone feel: the page scrolls, targets are thumb sized, nothing animates layout ── */
test.describe('on a phone, the page itself', () => {
  test.use({ viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true });

  test('scrolls like a page, keeps the header and tool rail in view, and never sideways', async ({ page }) => {
    await page.mouse.wheel(0, 1200);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(600);   // the window scrolls, not a box inside it
    expect(await page.locator('.app-header').evaluate(h => h.getBoundingClientRect().top)).toBe(0);
    await openTool(page, 'split');
    expect(await page.evaluate(() => window.scrollY)).toBe(0);                          // a tool starts at its top
    await page.setInputFiles('#panel-split input[type=file]', await makePdf('scroll', 2));
    await expect(page.locator('#previewCanvas')).toBeVisible();                         // opening a file starts at the top again
    await expect(page.locator('#loadingOverlay')).toBeHidden();
    await page.mouse.wheel(0, 800);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
    const rail = await page.locator('.sidebar').evaluate(r => r.getBoundingClientRect().top);
    expect(rail).toBe(await page.locator('.app-header').evaluate(h => h.getBoundingClientRect().height));
    expect(await page.evaluate(() => document.scrollingElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  test('takes you back to the same place in the tool list', async ({ page }) => {
    await page.evaluate(() => window.scrollTo({ top: 1500, behavior: 'instant' }));
    await page.evaluate(() => showEditor('merge'));                                    // what tapping a card does
    await page.click('#homeBtn');
    await expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).toBe(1500);
  });

  test('keeps the workspace fixed, because it pans and zooms itself', async ({ page }) => {
    await page.evaluate(() => window.scrollTo({ top: 900, behavior: 'instant' }));
    await page.evaluate(() => { hide($('homeScreen')); show($('workspaceScreen')); });
    expect(await page.evaluate(() => getComputedStyle(document.body).overflow)).toBe('hidden');
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });

  test('gives every control a 44px target', async ({ page }) => {
    await page.evaluate(() => toast('Removed.', 'info', 4500, { label: 'Undo', run() {} }));
    expect((await page.locator('.toast-action').boundingBox()).height).toBeGreaterThanOrEqual(44);
    await page.evaluate(() => hideToast());
    await openTool(page, 'merge');
    await page.setInputFiles('#mergeInput', [await makePdf('t1', 1), await makePdf('t2', 1)]);
    await page.evaluate(() => Promise.allSettled(document.getAnimations().filter(x => x.effect.getTiming().iterations !== Infinity).map(x => x.finished)));   // measure once the panel has settled
    const small = await page.$$eval('button, select, input:not([type=hidden]):not([type=file])', els => els
      .filter(e => { const r = e.getBoundingClientRect(); return r.width && r.height && !e.closest('.hidden') && (r.width < 44 || r.height < 44); })
      .map(e => e.id || e.className));
    expect(small).toEqual([]);
  });
});

test('no style animates layout with transition: all', async () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf8');
  expect(css).not.toMatch(/transition:\s*all\b/);
});

/* ── Assemble: one honest download button, Compress explained, Merge order, Undo and Cancel ── */
const names = page => page.locator('#mergeList .merge-item-name').allTextContents();
async function openMerge(page, list) {
  await openTool(page, 'merge');
  await page.setInputFiles('#mergeInput', list);
  await expect(page.locator('#mergeList .merge-item')).toHaveCount(list.length);
  await expect(page.locator('#loadingOverlay')).toBeHidden();
}
const abc = async () => [await makePdf('aaa', 2), await makePdf('bbb', 1), await makePdf('ccc', 1)];
const mergedNames = async page => (await pageTexts(await download(page, '#mergeBtn'))).map(t => t.split(' ')[0]);

test('tools that make their own file put the shared Download PDF away but keep the preview', async ({ page }) => {
  for (const [tool, input, btn] of [
    ['compress', '#compressFileInput', '#compressBtn'], ['split', '#splitFileInput', '#splitBtn'],
    ['croppdf', '#cropPdfFileInput', '#cropPdfBtn'], ['pdftoimages', '#pdfImgFileInput', '#pdfImgBtn'],
    ['text', '#textFileInput', '#addTextBtn'],
  ]) {
    await page.evaluate(t => showEditor(t), tool);
    await page.setInputFiles(input, await makePdf(`own-${tool}`, 2));
    await expect(page.locator(btn)).toBeEnabled();
    await expect(page.locator('#downloadBtn'), tool).toBeHidden();
    await expect(page.locator('#downloadBtn'), tool).toBeDisabled();
    await expect(page.locator('#previewCanvas'), tool).toBeVisible();
    await expect(page.locator('#pageIndicator'), tool).toHaveText('1 / 2');
    await page.click('#nextPage');
    await expect(page.locator('#pageIndicator'), tool).toHaveText('2 / 2');
    await expect(page.locator('#zoomIn'), tool).toBeEnabled();
  }
  await page.evaluate(() => showEditor('watermark'));                       // saves the edited pages, so it keeps the shared button
  await page.setInputFiles('#watermarkFileInput', await makePdf('own-wm', 1));
  await expect(page.locator('#downloadBtn')).toBeVisible();
  await expect(page.locator('#downloadBtn')).toBeEnabled();
});

test('Ctrl+S in Compress compresses and never saves the uncompressed file', async ({ page }) => {
  const saved = [];
  page.on('download', d => saved.push(d.suggestedFilename()));
  await openTool(page, 'compress');
  await page.keyboard.press('Control+s');                                   // nothing loaded: nothing happens
  await page.setInputFiles('#compressFileInput', await makePdf('keys', 1));
  await expect(page.locator('#compressBtn')).toBeEnabled();
  await expect(page.locator('#loadingOverlay')).toBeHidden();
  await page.locator('input[name="compressQ"]').nth(1).click();             // the focus is now on a choice
  await page.keyboard.press('Control+s');
  await expect(page.locator('#toast')).toContainText('already compact');
  expect(saved).toEqual([]);
  await page.evaluate(() => { S.compressOrigSize = 1e9; });
  const [dl] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')]);
  expect(dl.suggestedFilename()).toBe('compressed.pdf');
});

test('Compress says that pages become pictures before anything is pressed', async ({ page }) => {
  await openTool(page, 'compress');
  const note = page.locator('#compressNote');
  await expect(note).toBeVisible();
  await expect(note).toContainText('turns each page into a picture');
  await expect(note).toContainText('text can no longer be selected or searched, and links stop working');
  await expect(page.locator('#panel-compress .panel-desc')).toContainText('on your device');
  expect((await note.boundingBox()).y).toBeLessThan((await page.locator('#compressBtn').boundingBox()).y);
});

test('merge: Move up and Move down work by keyboard, keep focus and the open file, and set the output order', async ({ page }) => {
  await openMerge(page, await abc());
  await page.locator('#mergeList [data-act="view"]').nth(0).click();        // aaa is the file being previewed
  const up = i => page.locator('#mergeList [data-act="up"]').nth(i), down = i => page.locator('#mergeList [data-act="down"]').nth(i);
  await expect(up(0)).toBeDisabled();
  await expect(down(2)).toBeDisabled();
  await up(2).focus();
  await page.keyboard.press('Enter');
  expect(await names(page)).toEqual(['aaa.pdf', 'ccc.pdf', 'bbb.pdf']);
  await expect(up(1)).toBeFocused();
  await expect(page.locator('#mergeStatus')).toHaveText('ccc.pdf is now file 2 of 3.');
  await page.keyboard.press('Enter');                                       // at the top, the other arrow takes the focus
  expect(await names(page)).toEqual(['ccc.pdf', 'aaa.pdf', 'bbb.pdf']);
  await expect(down(0)).toBeFocused();
  await expect(down(0)).toHaveAttribute('aria-label', 'Move ccc.pdf down');
  await expect(page.locator('#mergeDocLabel')).toHaveText('aaa.pdf');
  await expect(page.locator('#mergeDocCount')).toHaveText('File 2 of 3');
  await expect(page.locator('.merge-item.active .merge-item-name')).toHaveText('aaa.pdf');
  await expect(page.locator('#mergeHint')).toContainText('To change it');
  expect(await mergedNames(page)).toEqual(['ccc', 'aaa', 'aaa', 'bbb']);
});

test('merge: dragging the handle changes the output order, more than once', async ({ page }) => {
  await openMerge(page, await abc());                                       // ccc is previewed
  const drag = async (from, to) => {
    const a = await page.locator('.merge-grip').nth(from).boundingBox(), b = await page.locator('.merge-item').nth(to).boundingBox();
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + 20, b.y + b.height / 2, { steps: 12 });
    await page.waitForTimeout(250);                                         // let the rows settle, as a person would
    await page.mouse.move(b.x + 20, to > from ? b.y + b.height - 3 : b.y + 3, { steps: 6 });
    await page.mouse.up();
  };
  await drag(0, 2);
  await expect.poll(() => names(page)).toEqual(['bbb.pdf', 'ccc.pdf', 'aaa.pdf']);
  await expect(page.locator('#mergeDocLabel')).toHaveText('ccc.pdf');
  await expect(page.locator('#mergeStatus')).toHaveText('aaa.pdf is now file 3 of 3.');
  await drag(1, 0);
  await expect.poll(() => names(page)).toEqual(['ccc.pdf', 'bbb.pdf', 'aaa.pdf']);
  await expect(page.locator('#mergeDocCount')).toHaveText('File 1 of 3');
  expect(await mergedNames(page)).toEqual(['ccc', 'bbb', 'aaa', 'aaa']);
});

test('merge: a removed file can be brought back to its place', async ({ page }) => {
  await openMerge(page, await abc());
  await page.locator('#mergeList [data-act="view"]').nth(1).click();
  await page.click('[aria-label="Remove bbb.pdf"]');
  expect(await names(page)).toEqual(['aaa.pdf', 'ccc.pdf']);
  await expect(page.locator('[aria-label="Remove ccc.pdf"]')).toBeFocused();
  await expect(page.locator('#toast')).toContainText('Removed bbb.pdf.');
  await page.click('.toast-action');
  expect(await names(page)).toEqual(['aaa.pdf', 'bbb.pdf', 'ccc.pdf']);
  await expect(page.locator('#mergeDocLabel')).toHaveText('bbb.pdf');
  await page.click('[aria-label="Remove aaa.pdf"]');                        // removing another file keeps the open one open
  await expect(page.locator('#mergeDocLabel')).toHaveText('bbb.pdf');
  await expect(page.locator('#mergeDocCount')).toHaveText('File 1 of 2');
  await page.click('.toast-action');
  expect(await mergedNames(page)).toEqual(['aaa', 'aaa', 'bbb', 'ccc']);
});

test('merge: Cancel stops between copied pages, downloads nothing and keeps the files', async ({ page }) => {
  const saved = [];
  page.on('download', d => saved.push(d.suggestedFilename()));
  await openMerge(page, [await makePdf('long', 1500), await makePdf('tail', 1500)]);
  await page.click('#mergeBtn');
  await expect(page.locator('#loadingText')).toContainText('/ 3000');
  await page.click('#loadingCancel');                                       // a real click: the page has to be repainting
  await expect(page.locator('#loadingOverlay')).toBeHidden({ timeout: 1000 });
  await expect(page.locator('#toast')).toContainText('Merge cancelled. Nothing was downloaded');
  await expect(page.locator('#mergeBtn')).toBeFocused();
  await page.waitForTimeout(800);
  await expect(page.locator('#loadingOverlay')).toBeHidden();               // nothing left running brings it back
  expect(saved).toEqual([]);
  expect(await names(page)).toEqual(['long.pdf', 'tail.pdf']);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#mergeBtn')]);
  expect(dl.suggestedFilename()).toBe('merged.pdf');                        // and it can simply be run again
});

test('compress: Cancel works while pages are drawn and during the final save', async ({ page }) => {
  const saved = [];
  page.on('download', d => saved.push(d.suggestedFilename()));
  await openTool(page, 'compress');
  await page.setInputFiles('#compressFileInput', await makePdf('drawn', 60));
  await expect(page.locator('#compressBtn')).toBeEnabled();
  await expect(page.locator('#loadingOverlay')).toBeHidden();
  await page.evaluate(() => { S.compressOrigSize = 1e9; });
  await page.click('#compressBtn');
  await expect(page.locator('#loadingText')).toContainText(/ [3-9] \/ 60/);
  await page.click('#loadingCancel');
  await expect(page.locator('#toast')).toContainText('Compressing cancelled. Nothing was downloaded');
  await expect(page.locator('#loadingOverlay')).toBeHidden();
  await expect(page.locator('#pageIndicator')).toHaveText('1 / 60');

  await page.evaluate(() => {                                               // hold the final save open
    const save = PDFLib.PDFDocument.prototype.save;
    S.toolPages.compress = S.toolPages.compress.slice(0, 2);
    PDFLib.PDFDocument.prototype.save = async function (...a) { window.saving = true; await new Promise(r => setTimeout(r, 1500)); const out = await save.apply(this, a); window.savedLate = true; return out; };
  });
  await page.click('#compressBtn');
  await page.waitForFunction(() => window.saving);
  await page.keyboard.press('Escape');
  await expect(page.locator('#loadingOverlay')).toBeHidden({ timeout: 1000 });
  await page.waitForFunction(() => window.savedLate);
  await page.waitForTimeout(200);
  expect(saved).toEqual([]);
});

test.describe('assemble on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('shows whole file names with room to spare and 44px controls', async ({ page }) => {
    const long = await makePdf('Quarterly_financial_report_final_version_signed_2026', 1);
    await openMerge(page, [long, await makePdf('b', 1)]);
    const row = page.locator('.merge-item').first();
    const fit = await row.locator('.merge-item-name').evaluate(e => ({ w: e.clientWidth, over: e.scrollWidth - e.clientWidth }));
    expect(fit.w).toBeGreaterThan(220);
    expect(fit.over).toBeLessThanOrEqual(0);
    const small = await row.locator('button, .merge-grip').evaluateAll(els => els
      .filter(e => { const r = e.getBoundingClientRect(); return r.width < 43.9 || r.height < 43.9; }).map(e => { const r = e.getBoundingClientRect(); return [e.className, r.width, r.height]; }));
    expect(small).toEqual([]);
    await row.locator('[data-act="remove"]').click();                        // a long name must not push Undo off the screen
    await page.click('.toast-action');
    await expect(page.locator('.merge-item')).toHaveCount(2);
    expect(await page.evaluate(() => document.scrollingElement.scrollWidth)).toBeLessThanOrEqual(390);
    // only the handle holds on to a finger; the rest of the row still scrolls the page
    expect(await page.locator('.merge-grip').first().evaluate(e => getComputedStyle(e).touchAction)).toBe('none');
    expect(await row.evaluate(e => getComputedStyle(e).touchAction)).not.toBe('none');
  });

  test('the Compress button waits below the note instead of being pinned over it', async ({ page }) => {
    await openTool(page, 'compress');
    await page.setInputFiles('#compressFileInput', await makePdf('pinned', 1));
    await expect(page.locator('#compressBtn')).toBeEnabled();
    const note = await page.locator('#compressNote').boundingBox(), btn = await page.locator('#compressBtn').boundingBox();
    expect(btn.y).toBeGreaterThanOrEqual(note.y + note.height);
  });
});

/* ── Polish: tool rail, workspace tool strip, honest wording, toasts, field names, tool search ── */
const POLISH_TOOLS = ['merge', 'split', 'compress', 'imagestopdf', 'pages', 'croppdf', 'txttopdf', 'annotate', 'text', 'image', 'watermark',
  'pagenumbers', 'redact', 'signature', 'security', 'unlock', 'pdftoword', 'pdftoexcel', 'pdftopptx',
  'heic', 'convertimg', 'resizeimg', 'cleanimg', 'pdftoimages', 'rotateimg', 'cropimg'];
const POLISH_SERVER = ['security', 'unlock', 'pdftoword', 'pdftoexcel', 'pdftopptx'];
const railState = page => page.evaluate(() => {
  const r = document.querySelector('.sidebar').getBoundingClientRect(), b = document.querySelector('.tool-btn.active').getBoundingClientRect();
  return { inside: b.left >= r.left && b.right <= r.right && b.top >= r.top && b.bottom <= r.bottom, page: [window.scrollX, window.scrollY, document.body.scrollTop] };
});

for (const [name, use] of [
  ['phone', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }],
  ['desktop', { viewport: { width: 1280, height: 800 } }],
]) {
  test.describe(`the tool rail on a ${name}`, () => {
    test.use(use);
    test('brings the open tool into view without moving the page', async ({ page }) => {
      await mockServer(page, (route, headers) => route.fulfill({ status: 200, headers, body: '{}' }));
      for (const tool of ['signature', 'cropimg', 'merge', 'pdftoword']) {                 // straight from code, both directions
        await page.evaluate(t => showEditor(t), tool);
        await expect.poll(() => railState(page), { message: tool }).toEqual({ inside: true, page: [0, 0, 0] });
      }
      await page.click('#homeBtn');
      await page.click('.tool-card[data-tool="signature"]');                                // and from its card
      await expect.poll(() => railState(page)).toEqual({ inside: true, page: [0, 0, 0] });
      await expect(page.locator('.sidebar')).toHaveClass(/more-before/);                    // both ends hint at more tools
      await expect(page.locator('.sidebar')).toHaveClass(/more-after/);
      allowServerOnly();
    });
    test('jumps instead of gliding when motion is reduced', async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.evaluate(() => {
        window.asked = []; const el = document.querySelector('.sidebar'), real = el.scrollTo.bind(el);
        el.scrollTo = o => { window.asked.push(o.behavior); real(o); };
      });
      await openTool(page, 'merge');
      await page.evaluate(() => showEditor('cropimg'));
      await expect.poll(() => railState(page)).toMatchObject({ inside: true });
      expect(await page.evaluate(() => [...new Set(window.asked)])).toEqual(['instant']);
    });
  });
}

for (const [width, height] of [[390, 664], [390, 844], [360, 640], [1280, 800]]) {
  test(`the workspace shows its tool labels and Server badges in full at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.click('#openWorkspace');
    await page.setInputFiles('#wsFileInput', await makePdf('labels', 2));
    await expect(page.locator('#wsStage')).toBeVisible();
    const cut = await page.evaluate(() => {
      const strip = document.getElementById('wsTools').getBoundingClientRect();
      return [...document.querySelectorAll('#wsTools .ws-tool, #wsTools .ws-tool span')]
        .filter(e => { const r = e.getBoundingClientRect(); return !r.height || r.bottom > strip.bottom || r.top < strip.top; }).map(e => e.textContent);
    });
    expect(cut).toEqual([]);
  });
}

test('the promise in the header is true for whatever is open', async ({ page }) => {
  await mockServer(page, (route, headers) => route.fulfill({ status: 200, headers, body: '{}' }));
  const line = page.locator('#tagline');
  await expect(line).toHaveText('Most tools run on your device');
  for (const tool of POLISH_TOOLS) {
    await page.evaluate(t => showEditor(t), tool);
    if (POLISH_SERVER.includes(tool)) {
      await expect(line, tool).toContainText('Uses our server');
      const notice = page.locator(`#panel-${tool} .server-notice`);                       // readable before a file is even chosen
      await expect(notice, tool).toBeVisible();
      await expect(notice, tool).toContainText('only when you press');
    } else await expect(line, tool).toContainText('This tool runs on your device');
  }
  await page.click('#homeBtn');
  await expect(line).toContainText('Most tools');
  await page.click('#openWorkspace');
  await expect(line).toContainText('except steps marked Server');
  allowServerOnly();
});

test('nothing on the page or in its description claims more privacy than the tools give', async ({ page }) => {
  const claims = await page.evaluate(() => [document.title, ...[...document.querySelectorAll('meta[content]')].map(m => m.content),
    ...['.hero', '.app-header', '#wsDrop', '#wsNotice'].map(s => document.querySelector(s).textContent)].join('\n'));
  expect(claims).not.toMatch(/no uploads?\b|your files stay on|Everything stays|^Runs on your device ·/im);
});

test('no tool asks people to upload or click where that is not what happens', async ({ page }) => {
  const zones = await page.$$eval('.tool-upload-zone p', ps => ps.map(p => p.textContent));
  expect(zones.length).toBe(25);
  expect(zones.join('\n')).not.toMatch(/upload|click/i);
  expect((await page.$$eval('.panel-desc', ps => ps.map(p => p.textContent))).join('\n')).not.toMatch(/upload a|click/i);
  await openTool(page, 'split');
  await expect(page.locator('#splitUploadZone .on-mouse')).toBeVisible();
  await expect(page.locator('#splitUploadZone .on-touch')).toBeHidden();
});
test.describe('on a touch screen', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test('file choosers do not mention dropping', async ({ page }) => {
    await openTool(page, 'split');
    expect(await page.locator('#splitUploadZone p').evaluate(p => p.innerText)).toBe('PDFs up to 100 MB');
  });
});

test('success messages say what happened and what to do next', async ({ page }) => {
  const toast = page.locator('#toast');
  await openTool(page, 'split');
  await page.setInputFiles('#splitFileInput', await makePdf('one', 1));
  await expect(toast).toHaveText('Loaded "one.pdf", 1 page.');
  await download(page, '#splitBtn');
  await expect(toast).toHaveText('Extracted 1 page. Look for pages_1-1.pdf where your browser saves downloads.');
  await page.click('.tool-btn[data-panel="watermark"]');
  await page.setInputFiles('#watermarkFileInput', await makePdf('three', 3));
  await page.click('#wmBtn');                                                               // applied, not downloaded yet
  await expect(toast).toHaveText('Watermark added to 3 pages. When you are ready, choose Download PDF.');
  await download(page, '#downloadBtn');
  await expect(toast).toContainText('Your PDF is ready. Look for edited.pdf');
  const png = path.join(tmp, 'dot.png');
  fs.writeFileSync(png, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
  await page.click('.tool-btn[data-panel="imagestopdf"]');
  await page.setInputFiles('#imgToPdfInput', png);
  await download(page, '#imgToPdfBtn');
  await expect(toast).toContainText('Put 1 image into one PDF.');
});

test('annotating with nothing drawn says so instead of claiming success', async ({ page }) => {
  await openTool(page, 'annotate');
  await page.setInputFiles('#annotateFileInput', await makePdf('blank', 1));
  await page.click('#annotateApplyBtn');
  await expect(page.locator('#toast')).toContainText('Draw something on the page first');
});

test('no message shouts, ticks itself off, or guesses the download folder', async () => {
  const dir = path.join(__dirname, '..', 'js');
  for (const f of fs.readdirSync(dir)) {
    const calls = fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(l => /\btoast\(|setStatus\(/.test(l)).join('\n');
    expect(calls, f).not.toMatch(/\w!['"`]|✓|\(s\)|in your Downloads/);
  }
});

test('every control in every panel has a name', async ({ page }) => {
  await mockServer(page, (route, headers) => route.fulfill({ status: 200, headers, body: '{}' }));
  const nameless = () => page.evaluate(() => {
    const say = s => (s || '').replace(/\s+/g, ' ').trim();
    const real = s => /[\p{L}\p{N}]{2}/u.test(s);                                        // "×" or "B" is not a name
    const byId = ids => ids.split(/\s+/).map(i => document.getElementById(i)?.textContent || '').join(' ');
    return [...document.querySelectorAll('button, input, select, textarea, a[href], [role="button"], [role="textbox"], [contenteditable="true"]')]
      // These file inputs are never shown or focusable in any state: the button beside them is the control
      .filter(e => !(e.type === 'file' && (e.hidden || e.style.top === '-999px')) && e.type !== 'hidden')
      .filter(e => {
        const label = say(e.getAttribute('aria-label') || (e.getAttribute('aria-labelledby') && byId(e.getAttribute('aria-labelledby'))));
        if (label) return !real(label);
        if (e.labels && e.labels.length) return !real([...e.labels].map(l => l.textContent).join(' '));
        if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName) || e.isContentEditable) return true;
        const text = [...e.childNodes].filter(n => !(n.getAttribute && n.getAttribute('aria-hidden') === 'true')).map(n => n.textContent).join(' ');
        return !real(say(text)) && !/^\d+$/.test(say(text));
      }).map(e => e.id || e.outerHTML.slice(0, 120));
  });
  const pdf = await makePdf('names', 2);
  for (const tool of POLISH_TOOLS) {
    await page.evaluate(t => showEditor(t), tool);
    const input = page.locator(`#panel-${tool} input[type=file][accept^="application/pdf"]`);
    if (await input.count()) { await input.first().setInputFiles(tool === 'merge' ? [pdf, pdf] : pdf); await expect(page.locator('#loadingOverlay')).toBeHidden(); }
    else if (await page.locator(`#${tool}Input`).count()) { await page.setInputFiles(`#${tool}Input`, fixture('gps.jpg')); await expect(page.locator('.photo-card')).toHaveCount(1); }
    if (tool === 'imagestopdf') { await page.setInputFiles('#imgToPdfInput', fixture('gps.jpg')); await expect(page.locator('#imgToPdfList button')).toHaveCount(1); }
    if (tool === 'redact') {
      await page.evaluate(() => rdCreateBox(.2, .2, .2, .1, '#000'));
      await expect(page.locator('#redactBoxList button')).toHaveAttribute('aria-label', 'Remove box 1 from page 1');
    }
    if (tool === 'text') { await page.waitForTimeout(200); await page.click('#textBoxLayer', { position: { x: 120, y: 160 } }); await expect(page.locator('.tb-content')).toHaveCount(1); }
    expect(await nameless(), tool).toEqual([]);
  }
  await page.click('#homeBtn');
  await page.click('#openWorkspace');
  await page.setInputFiles('#wsFileInput', pdf);
  await expect(page.locator('#wsStage')).toBeVisible();
  for (const tool of ['text', 'image', 'redact', 'sign', 'mark']) {
    await page.click(`[data-ws-tool="${tool}"]`);
    expect(await nameless(), `workspace ${tool}`).toEqual([]);
  }
  allowServerOnly();
});

test('a wait for the server is not promised to happen only once', async ({ page }) => {
  const hint = await page.evaluate(() => SRV_HINT.waking);
  expect(hint).not.toMatch(/first time/);
  expect(hint).toContain('up to a minute');
});

const shownTools = page => page.$$eval('.tool-card', cs => cs.filter(c => c.getClientRects().length).map(c => c.dataset.tool));
test('tool search finds tools by everyday words', async ({ page }) => {
  for (const [q, want, first] of [
    ['combine', ['merge'], 'merge'], ['shrink', ['compress', 'resizeimg'], 'compress'], ['password', ['security', 'unlock'], 'security'],
    ['docx', ['pdftoword'], 'pdftoword'], ['Word', ['pdftoword'], 'pdftoword'], ['e-sign', ['signature'], 'signature'], ['signatures', ['signature'], 'signature'],
    ['heic', ['heic', 'imagestopdf', 'convertimg'], null], ['jpg', ['heic', 'convertimg', 'pdftoimages', 'imagestopdf'], null],
    ['how to remove pages', ['pages'], null], ['gps', ['cleanimg'], 'cleanimg'],
  ]) {
    await page.fill('#toolSearch', q);
    const got = await shownTools(page);
    for (const t of want) expect(got, q).toContain(t);
    if (first) expect(got[0], q).toBe(first);
    expect(got.length, q).toBeLessThan(12);
  }
  await page.fill('#toolSearch', 'word');
  expect(await shownTools(page)).toEqual(['pdftoword']);                                   // "password" is not "word"
  await expect(page.locator('#finderWorkspace')).toBeHidden();
  expect(await page.evaluate(() => [...document.querySelectorAll('.tool-card')].filter(c => !FINDER_WORDS[c.dataset.tool]).length)).toBe(0);
});

test('tool search hides empty groups, announces results, and clears with Escape', async ({ page }) => {
  const box = page.locator('#toolSearch');
  expect(await page.evaluate(() => document.activeElement.id)).not.toBe('toolSearch');
  await box.fill('password');
  await expect(page.locator('.tool-group:visible')).toHaveCount(1);
  await expect(page.locator('#finderLive')).toHaveText('2 tools found. Press Enter to open Protect PDF.');
  await box.press('Escape');
  await expect(box).toHaveValue('');
  expect(await shownTools(page)).toHaveLength(26);
  await expect(page.locator('.tool-group:visible')).toHaveCount(5);
  await box.fill('zzzz');
  await expect(page.locator('#finderNone')).toContainText('Nothing matches');
  await expect(page.locator('.tool-group:visible')).toHaveCount(0);
  await page.click('#finderReset');
  expect(await shownTools(page)).toHaveLength(26);
  await expect(box).toBeFocused();
});

test('tool search opens the first match with Enter and is empty again on return', async ({ page }) => {
  await page.fill('#toolSearch', 'combine pdf');
  await page.press('#toolSearch', 'Enter');
  await expect(page.locator('#panel-merge')).toBeVisible();
  await page.click('#homeBtn');
  await expect(page.locator('#toolSearch')).toHaveValue('');
  expect(await shownTools(page)).toHaveLength(26);
  await page.fill('#toolSearch', 'typo');                                                  // the workspace is a result too
  await expect(page.locator('#finderNone')).toBeHidden();
  await page.press('#toolSearch', 'Enter');
  await expect(page.locator('#workspaceScreen')).toBeVisible();
});

/* ── Download always matches the preview, and shared parts are stored once ── */
const dragOn = async (page, sel, from, to) => {
  await page.locator(sel).scrollIntoViewIfNeeded();
  const b = await page.locator(sel).boundingBox();
  await page.mouse.move(b.x + b.width * from[0], b.y + b.height * from[1]);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * to[0], b.y + b.height * to[1], { steps: 6 });
  await page.mouse.up();
};
const opened = async (page, tool, input, file) => {
  await openTool(page, tool);
  await page.setInputFiles(input, file);
  await expect(page.locator('#downloadBtn')).toBeEnabled();
  await expect(page.locator('#loadingOverlay')).toBeHidden();
  await page.waitForTimeout(200);                                           // the tool's own layer switches on just after
};

test('redact: Download removes what is under boxes that were drawn but not applied', async ({ page }) => {
  await opened(page, 'redact', '#redactFileInput', await makePdf('secret', 2));
  await dragOn(page, '#redactLayer', [0.03, 0.03], [0.9, 0.12]);
  await expect(page.locator('#redactBoxList .rdbox-item')).toHaveCount(1);
  const texts = await pageTexts(await download(page, '#downloadBtn'));      // Apply was never pressed
  expect(texts[0]).not.toContain('secret');
  expect(texts[1]).toContain('secret page 2');
});

test('annotate: strokes stay with their own page and are in the download without Apply', async ({ page }) => {
  await opened(page, 'annotate', '#annotateFileInput', await makePdf('notes', 2));
  await dragOn(page, '#drawingLayer', [0.2, 0.3], [0.5, 0.32]);
  await page.click('#nextPage');
  await expect(page.locator('#pageIndicator')).toHaveText('2 / 2');
  await dragOn(page, '#drawingLayer', [0.2, 0.3], [0.5, 0.32]);
  await dragOn(page, '#drawingLayer', [0.2, 0.4], [0.5, 0.42]);
  await download(page, '#downloadBtn');
  expect(await page.evaluate(() => S.pages.map(p => p.overlays.length))).toEqual([1, 2]);
});

test('sign, watermark, page numbers and image: Download includes what is on screen, once', async ({ page }) => {
  await opened(page, 'signature', '#signatureFileInput', await makePdf('sg', 1));
  await dragOn(page, '#sigCanvas', [0.2, 0.3], [0.7, 0.6]);
  await expect(page.locator('#addSigBtn')).toBeEnabled();
  await download(page, '#downloadBtn');
  await download(page, '#downloadBtn');
  expect(await page.evaluate(() => S.pages[0].overlays.map(o => o.type))).toEqual(['signature']);

  await page.evaluate(() => showEditor('watermark'));
  await page.setInputFiles('#watermarkFileInput', await makePdf('wk', 1));
  await page.fill('#wmText', 'DRAFTCOPY');
  await page.waitForTimeout(200);
  await download(page, '#downloadBtn');
  let texts = await pageTexts(await download(page, '#downloadBtn'));
  expect(texts[0].match(/DRAFTCOPY/g)).toHaveLength(1);

  await page.evaluate(() => showEditor('pagenumbers'));
  await page.setInputFiles('#pnFileInput', await makePdf('pn', 1));
  await page.selectOption('#pnFormat', 'of');
  texts = await pageTexts(await download(page, '#downloadBtn'));
  expect(texts[0]).toContain('1 of 1');

  await page.evaluate(() => showEditor('image'));
  await page.setInputFiles('#pdfImageFileInput', await makePdf('im', 1));
  await page.waitForTimeout(200);
  await page.setInputFiles('#overlayImageInput', path.join(__dirname, '..', 'icon-192.png'));
  await expect(page.locator('#addImageBtn')).toBeEnabled();
  await download(page, '#downloadBtn');
  expect(await page.evaluate(() => S.pages[0].overlays.map(o => o.type))).toEqual(['image']);
});

test('watermark: the Image tab with no picture chosen says what is missing', async ({ page }) => {
  await opened(page, 'watermark', '#watermarkFileInput', await makePdf('noimg', 1));
  await page.evaluate(() => { $('wmImageTab').classList.remove('hidden'); });
  await page.click('#wmBtn');
  await expect(page.locator('#toast')).toHaveText('Choose a watermark image first.');
});

test('merge: a picture shared by every page is stored once, and overlays stay on their own page', async ({ page }) => {
  const doc = await PDFDocument.create();
  const noise = require('crypto').randomBytes(150000);
  const shared = doc.context.register(doc.context.stream(noise, { Type: 'XObject', Subtype: 'Image', Width: 1, Height: 1, ColorSpace: 'DeviceGray', BitsPerComponent: 8 }));
  const { PDFName } = require('pdf-lib');
  const steps = doc.context.register(doc.context.obj([doc.context.register(doc.context.stream('q Q'))]));
  for (let i = 0; i < 12; i++) {
    const p = doc.addPage([400, 400]);
    p.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { Logo: shared } }));
    p.node.set(PDFName.of('Contents'), steps);                              // all pages share one list of drawing steps
  }
  const big = path.join(tmp, 'shared.pdf');
  fs.writeFileSync(big, await doc.save());
  await openMerge(page, [big, await makePdf('tiny', 1)]);
  const out = await download(page, '#mergeBtn');
  expect(await pageTexts(out)).toHaveLength(13);
  expect(fs.statSync(out).size).toBeLessThan(fs.statSync(big).size * 1.3);

  await page.evaluate(() => showEditor('pagenumbers'));
  await page.setInputFiles('#pnFileInput', big);
  await page.click('#pnBtn');
  const texts = await pageTexts(await download(page, '#downloadBtn'));
  expect(texts.map(t => t.trim())).toEqual(Array.from({ length: 12 }, (_, i) => String(i + 1)));
});

test('split: the same page listed in two merged copies still comes out right', async ({ page }) => {
  const file = await makePdf('twice', 2);
  await openMerge(page, [file, file]);
  expect((await pageTexts(await download(page, '#mergeBtn'))).map(t => t.trim())).toEqual([1, 2, 1, 2].map(n => `twice page ${n} selectable`));
});

/* ── What ends up in the saved file, not only on the screen ── */
// Every word anywhere in a file, on a page or not
async function wordsInside(file) {
  const { PDFRawStream, decodePDFRawStream } = require('pdf-lib');
  const doc = await PDFDocument.load(fs.readFileSync(file)), out = [];
  for (const [, o] of doc.context.enumerateIndirectObjects()) {
    out.push(o.toString());
    if (o instanceof PDFRawStream && !/Image/.test(String(o.dict)))
      out.push(Buffer.from(decodePDFRawStream(o).decode()).toString('latin1').replace(/<([0-9A-Fa-f]+)>/g, (m, h) => Buffer.from(h, 'hex').toString('latin1')));
  }
  return out.join('\n');
}
// Three pages: page 1 links to page 3, and one form has a field on page 1 and another on page 3
async function linkedPdf() {
  const doc = await PDFDocument.create(), c = doc.context, { PDFString } = require('pdf-lib');
  const pages = [1, 2, 3].map(n => { const p = doc.addPage([400, 400]); p.drawText(`words${n}`, { x: 40, y: 350, size: 14 }); return p; });
  const form = c.nextRef(), rect = [40, 200, 140, 220];
  const field = (n, p) => c.register(c.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: PDFString.of(`box${n}`), V: PDFString.of(`value${n}`), Rect: rect, P: p.ref, Parent: form }));
  const f1 = field(1, pages[0]), f3 = field(3, pages[2]);
  c.assign(form, c.obj({ T: PDFString.of('form'), Kids: [f1, f3] }));
  const link = c.register(c.obj({ Type: 'Annot', Subtype: 'Link', Rect: rect, Dest: [pages[2].ref, 'Fit'] }));
  const { PDFName } = require('pdf-lib');
  pages[0].node.set(PDFName.of('Annots'), c.obj([link, f1]));
  pages[2].node.set(PDFName.of('Annots'), c.obj([f3]));
  const file = path.join(tmp, 'linked.pdf');
  fs.writeFileSync(file, await doc.save());
  return file;
}

test('redact: a page that is linked to leaves none of its words or form fields in the file', async ({ page }) => {
  await opened(page, 'redact', '#redactFileInput', await linkedPdf());
  await page.click('#nextPage'); await page.click('#nextPage');
  await expect(page.locator('#pageIndicator')).toHaveText('3 / 3');
  await dragOn(page, '#redactLayer', [0.03, 0.03], [0.95, 0.6]);
  const out = await download(page, '#downloadBtn'), all = await wordsInside(out);
  expect(all).toContain('words1'); expect(all).toContain('value1');
  expect(all).not.toContain('words3'); expect(all).not.toContain('value3');
  expect(await pageTexts(out)).toHaveLength(3);
});

test('split: links keep working, and pages left out are not hidden in the file', async ({ page }) => {
  await openTool(page, 'split');
  await page.setInputFiles('#splitFileInput', await linkedPdf());
  await expect(page.locator('#splitBtn')).toBeEnabled();
  const pdfjs = require('pdfjs-dist/legacy/build/pdf.js');
  const linkTo = async file => {
    const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(file)) }).promise;
    const dest = (await (await doc.getPage(1)).getAnnotations()).find(a => a.subtype === 'Link').dest;
    return dest[0] && doc.getPageIndex(dest[0]);
  };
  await page.fill('#splitPages', '1, 3');
  expect(await linkTo(await download(page, '#splitBtn'))).toBe(1);
  await page.fill('#splitPages', '1-2');
  expect(await wordsInside(await download(page, '#splitBtn'))).not.toMatch(/words3|value3/);
});

test('page numbers: they land on the visible page when its crop box sticks out past it, and can start at 0', async ({ page }) => {
  const doc = await PDFDocument.create();
  for (const turn of [0, 90]) { const p = doc.addPage([500, 700]); p.setCropBox(-60, -80, 700, 900); p.setRotation(degrees(turn)); }
  const file = path.join(tmp, 'sticks-out.pdf');
  fs.writeFileSync(file, await doc.save());
  await opened(page, 'pagenumbers', '#pnFileInput', file);
  await page.selectOption('#pnPosition', 'bottom-left');
  await page.fill('#pnStart', '0');
  const pdfjs = require('pdfjs-dist/legacy/build/pdf.js');
  const out = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(await download(page, '#downloadBtn'))) }).promise;
  for (const n of [1, 2]) {
    const p = await out.getPage(n), [it] = (await p.getTextContent()).items, vp = p.getViewport({ scale: 1 });
    const [x, y] = vp.convertToViewportPoint(it.transform[4], it.transform[5]);
    expect(it.str).toBe(String(n - 1));
    expect(x).toBeCloseTo(20, 0); expect(y).toBeCloseTo(vp.height - 20, 0);
  }
});

const typeAt = async (page, fx, fy, text) => {
  await page.locator('#textBoxLayer').scrollIntoViewIfNeeded();
  const b = await page.locator('#textBoxLayer').boundingBox();
  await page.mouse.click(b.x + b.width * fx, b.y + b.height * fy);
  for (const [i, line] of text.split('\n').entries()) { if (i) await page.keyboard.press('Enter'); await page.keyboard.type(line); }
};
const openText = async (page, file) => {
  await openTool(page, 'text');
  await page.setInputFiles('#textFileInput', file);
  await expect(page.locator('#textBoxLayer')).toHaveClass(/active/);
  await expect(page.locator('#loadingOverlay')).toBeHidden();
  await page.waitForTimeout(200);
};
test('Add Text: boxes on other pages keep their line breaks and width, and a line that fits stays one line', async ({ page }) => {
  await openText(page, await makePdf('lines', 2));
  await typeAt(page, 0.1, 0.1, 'first line\nsecond line');
  await page.click('#nextPage');
  await expect(page.locator('#pageIndicator')).toHaveText('2 / 2');
  await page.waitForTimeout(200);
  await page.fill('#tbDefSize', '12');
  await typeAt(page, 0.1, 0.1, 'hello wide world of text here');
  const texts = await pageTexts(await download(page, '#addTextBtn'));       // page 1 is not the one on screen
  expect(texts[0]).toMatch(/first line +second line/);
  expect(texts[1]).toContain('hello wide world of text here');
  expect(await page.evaluate(() => S.pages[0].overlays[0].w)).toBeGreaterThan(50);
});
test('Add Text: boxes follow the zoom, the page shows the text after a download, and another file starts clean', async ({ page }) => {
  const doc = await PDFDocument.create(); doc.addPage([595, 842]);
  const blank = path.join(tmp, 'blank.pdf'); fs.writeFileSync(blank, await doc.save());
  await openText(page, blank);
  await typeAt(page, 0.3, 0.2, 'stay here');
  const spot = () => page.evaluate(() => {
    const b = TB.boxes[0].el.getBoundingClientRect(), c = $('previewCanvas').getBoundingClientRect();
    return [(b.x - c.x) / c.width, (b.y - c.y) / c.height, parseFloat(getComputedStyle(TB.boxes[0].contentEl).fontSize) / c.width];
  });
  const before = await spot();
  await page.click('#zoomIn'); await page.click('#zoomIn');
  await expect(page.locator('#zoomLabel')).toHaveText('150%');
  await expect.poll(async () => (await spot()).every((v, i) => Math.abs(v - before[i]) < 0.005)).toBe(true);

  await page.evaluate(() => { window._build = buildPdf; buildPdf = () => Promise.reject(new Error('no')); });
  await page.click('#addTextBtn');
  await expect(page.locator('#toast')).toContainText('add your text');
  await page.evaluate(() => { buildPdf = window._build; });
  errors.length = 0;
  const texts = await pageTexts(await download(page, '#addTextBtn'));
  expect(texts[0].trim()).toBe('stay here');                                // once, although the first try failed
  await expect.poll(() => page.evaluate(() => {
    const c = $('previewCanvas');
    return c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some(v => v < 100);
  })).toBe(true);

  await typeAt(page, 0.3, 0.1, 'for the old file');
  await page.setInputFiles('#textFileInput', await makePdf('newer', 1));
  await expect(page.locator('#textFileInfo .fi-name')).toHaveText('newer.pdf');
  await expect(page.locator('.inline-textbox')).toHaveCount(0);
});

test('text, redaction and signature layers sit exactly on the page, also when it is still sliding in', async ({ page }) => {
  const file = await makePdf('exact', 1);
  for (const [tool, input, layer] of [['redact', '#redactFileInput', '#redactLayer'], ['text', '#textFileInput', '#textBoxLayer'], ['signature', '#signatureFileInput', '#sigPlacementLayer']]) {
    await page.goto('/'); await openTool(page, tool);
    await page.setInputFiles(input, file);
    await expect(page.locator(layer)).toHaveClass(/active/);
    await page.waitForTimeout(600);                                         // the page has come to rest
    const [a, b] = [await page.locator(layer).boundingBox(), await page.locator('#previewCanvas').boundingBox()];
    for (const k of ['x', 'y', 'width', 'height']) expect(Math.abs(a[k] - b[k]), `${tool} ${k}`).toBeLessThan(1);
  }
});

test('a signature and a picture keep their proportions in the file, as they do on the screen', async ({ page }) => {
  await opened(page, 'signature', '#signatureFileInput', await makePdf('sigshape', 1));
  await dragOn(page, '#sigCanvas', [0.1, 0.2], [0.9, 0.8]);
  await page.click('#addSigBtn');
  await expect(page.locator('#sigUndoBtn')).toBeEnabled();
  const shape = i => page.evaluate(i => { const o = S.pages[i].overlays[0]; return o.w / o.h; }, i);
  expect(await shape(0)).toBeCloseTo(500 / 160, 2);

  const doc = await PDFDocument.create(); doc.addPage([842, 595]); doc.addPage([595, 842]);
  const mixed = path.join(tmp, 'mixed.pdf'); fs.writeFileSync(mixed, await doc.save());
  await page.evaluate(() => showEditor('image'));
  await page.setInputFiles('#pdfImageFileInput', mixed);
  await page.waitForTimeout(300);
  await page.setInputFiles('#overlayImageInput', path.join(__dirname, '..', 'icon-192.png'));
  await expect(page.locator('#addImageBtn')).toBeEnabled();
  await page.check('#imgAllPages');                                          // one page lies down, the other stands
  await page.click('#addImageBtn');
  await expect(page.locator('#imgList .rdbox-item')).toHaveCount(2);
  for (const i of [0, 1]) expect(await shape(i)).toBeCloseTo(1, 2);
});

test('images to PDF: after a drag, Remove takes away the image on its own row', async ({ page }) => {
  const icons = ['icon-192.png', 'icon-512.png', 'favicon-96.png'];
  await openTool(page, 'imagestopdf');
  await page.setInputFiles('#imgToPdfInput', icons.map(n => path.join(__dirname, '..', n)));
  const rows = page.locator('#imgToPdfList li');
  await expect(rows).toHaveCount(3);
  await rows.nth(0).scrollIntoViewIfNeeded();
  const a = await rows.nth(0).boundingBox(), b = await rows.nth(1).boundingBox();
  await page.mouse.move(a.x + 60, a.y + a.height / 2); await page.mouse.down();
  await page.mouse.move(b.x + 60, b.y + b.height * 0.9, { steps: 15 }); await page.mouse.up();
  await expect(rows.nth(0)).toContainText('icon-512.png');
  await rows.nth(0).locator('button').click();
  await expect(rows).toHaveCount(2);
  expect(await rows.locator('span').allTextContents()).toEqual(['icon-192.png', 'favicon-96.png']);
  expect(await page.evaluate(() => S.imgToPdfFiles.map(f => f.name))).toEqual(['icon-192.png', 'favicon-96.png']);
});

test('resize: a small size is used as typed, and an empty one is explained', async ({ page }) => {
  await openTool(page, 'resizeimg');
  await page.setInputFiles('#resizeimgInput', path.join(__dirname, '..', 'icon-192.png'));
  await expect(page.locator('#resizeimgBtn')).toBeEnabled();
  await page.fill('#resizeimgResizeVal', '64'); await page.locator('#resizeimgResizeVal').blur();
  await expect(page.locator('#resizeimgResizeVal')).toHaveValue('64');
  const out = fs.readFileSync(await download(page, '#resizeimgBtn'));
  expect(out.readUInt32BE(16)).toBe(64);                                     // the width in the PNG header
  await page.selectOption('#resizeimgResize', 'pct');
  await expect(page.locator('#resizeimgResizeVal')).toHaveValue('50');
  await page.selectOption('#resizeimgResize', 'none'); await page.selectOption('#resizeimgResize', 'long');
  await expect(page.locator('#resizeimgResizeVal')).toHaveValue('1920');
  await page.fill('#resizeimgResizeVal', '');
  await page.click('#resizeimgBtn');
  await expect(page.locator('#toast')).toContainText('enter a size above 0');
});

test('sign and image: Undo takes back the one added last, also when it is on an earlier page', async ({ page }) => {
  const counts = () => page.evaluate(() => S.pages.map(p => p.overlays.length));
  await opened(page, 'signature', '#signatureFileInput', await makePdf('undo', 3));
  await dragOn(page, '#sigCanvas', [0.1, 0.2], [0.9, 0.8]);
  await page.click('#nextPage'); await expect(page.locator('#pageIndicator')).toHaveText('2 / 3');
  await page.click('#addSigBtn'); await expect.poll(counts).toEqual([0, 1, 0]);
  await page.click('#prevPage'); await expect(page.locator('#pageIndicator')).toHaveText('1 / 3');
  await page.click('#addSigBtn'); await expect.poll(counts).toEqual([1, 1, 0]);
  await page.click('#sigUndoBtn'); await expect.poll(counts).toEqual([0, 1, 0]);

  await page.evaluate(() => showEditor('image'));
  const icon = path.join(__dirname, '..', 'icon-192.png');
  await page.click('#nextPage'); await expect(page.locator('#pageIndicator')).toHaveText('2 / 3');
  await page.setInputFiles('#overlayImageInput', icon); await page.click('#addImageBtn'); await expect.poll(counts).toEqual([0, 1, 0]);
  await page.click('#prevPage'); await expect(page.locator('#pageIndicator')).toHaveText('1 / 3');
  await page.setInputFiles('#overlayImageInput', icon); await page.click('#addImageBtn'); await expect.poll(counts).toEqual([1, 1, 0]);
  await page.click('#imgUndoBtn'); await expect.poll(counts).toEqual([0, 1, 0]);
});

test.describe('on an iPhone, which draws nothing on a canvas over 16.7 million pixels', () => {
  test.use({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
  test('a poster size page and a very large photo stay under it, and still come out whole', async ({ page }) => {
    await page.evaluate(() => {                                              // what an iPhone does: over the limit there is no picture
      const real = HTMLCanvasElement.prototype.toDataURL;
      HTMLCanvasElement.prototype.toDataURL = function (...a) { return this.width * this.height > 16777216 ? 'data:,' : real.apply(this, a); };
    });
    const doc = await PDFDocument.create(); doc.addPage([1684, 2384]).drawText('poster', { x: 100, y: 200, size: 40 });
    const poster = path.join(tmp, 'poster.pdf'); fs.writeFileSync(poster, await doc.save());
    await opened(page, 'annotate', '#annotateFileInput', poster);
    await dragOn(page, '#drawingLayer', [0.05, 0.05], [0.2, 0.1]);
    expect((await pageTexts(await download(page, '#downloadBtn')))[0]).toContain('poster');

    const sizes = await page.evaluate(async () => {
      const cv = document.createElement('canvas'); cv.width = 6000; cv.height = 4000;
      cv.getContext('2d').fillRect(0, 0, 6000, 4000);
      const blob = await new Promise(res => cv.toBlob(res, 'image/jpeg'));
      await addImgToPdfFiles([new File([blob], 'big.jpg', { type: 'image/jpeg' })]);
      const turned = await imRotated(S.imgToPdfFiles[0].imgEl, 90);
      return [turned.naturalWidth * turned.naturalHeight, turned.naturalHeight / turned.naturalWidth];
    });
    expect(await page.evaluate(() => { const s = IK.fitSize(8064, 6048, null); return s.width * s.height; })).toBeLessThanOrEqual(16777216);   // a 48 megapixel photo
    expect(sizes[0]).toBeGreaterThan(1.6e7); expect(sizes[0]).toBeLessThanOrEqual(16777216); expect(sizes[1]).toBeCloseTo(1.5, 2);
    await page.evaluate(() => showEditor('imagestopdf'));
    await page.selectOption('#imgToPdfPageSize', 'fit');
    const out = await PDFDocument.load(fs.readFileSync(await download(page, '#imgToPdfBtn')));
    expect(out.getPage(0).getSize()).toEqual({ width: 6000, height: 4000 });
  });
});

test('page numbers: choosing a place or a style shows it on the page straight away', async ({ page }) => {
  const doc = await PDFDocument.create(); doc.addPage([595, 842]);
  const file = path.join(tmp, 'empty-page.pdf'); fs.writeFileSync(file, await doc.save());
  await opened(page, 'pagenumbers', '#pnFileInput', file);
  const inkAt = () => page.evaluate(() => {                                 // how far down the page the number is, or -1
    const c = $('previewCanvas'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, i = d.findIndex((v, n) => n % 4 < 3 && v < 100);
    return i < 0 ? -1 : Math.floor(i / 4 / c.width) / c.height;
  });
  await page.selectOption('#pnPosition', 'top-center');
  await page.waitForTimeout(400);
  expect(await inkAt()).toBeGreaterThan(0); expect(await inkAt()).toBeLessThan(0.1);
  await page.selectOption('#pnPosition', 'bottom-right');
  await page.waitForTimeout(400);
  expect(await inkAt()).toBeGreaterThan(0.9);
});

test('sign: opening another tool while the page is still being drawn does not mix the two up', async ({ page }) => {
  await opened(page, 'signature', '#signatureFileInput', await makePdf('race', 1));
  await dragOn(page, '#sigCanvas', [0.1, 0.2], [0.9, 0.8]);
  await page.click('#addSigBtn');
  await expect(page.locator('#sigUndoBtn')).toBeEnabled();
  await page.waitForTimeout(400);
  await page.evaluate(() => { $('sigUndoBtn').click(); showEditor('image'); });
  await page.waitForTimeout(600);
  expect(await page.evaluate(() => S.activeTool)).toBe('image');
});

/* ── FLOW: the file follows the person, Back and Forward, and leaving with unsaved work ── */
const FLOW_INPUT = { split: 'splitFileInput', compress: 'compressFileInput', pages: 'pagesFileInput', annotate: 'annotateFileInput', text: 'textFileInput',
  image: 'pdfImageFileInput', watermark: 'watermarkFileInput', pagenumbers: 'pnFileInput', redact: 'redactFileInput', signature: 'signatureFileInput',
  pdftoimages: 'pdfImgFileInput', croppdf: 'cropPdfFileInput', security: 'securityFileInput' };
const flowRail = (page, tool) => page.click(`.tool-btn[data-panel="${tool}"]`);
const flowNote = (page, tool) => page.locator(`#carryNote-${tool}`);
async function flowOpen(page, tool, pdf) {
  await openTool(page, tool);
  await page.setInputFiles('#' + FLOW_INPUT[tool], pdf);
  await expect(page.locator('#toast')).toContainText('Loaded');
  await expect(page.locator('#loadingOverlay')).toBeHidden();
}
async function flowWatermark(page) {
  await page.fill('#wmText', 'DRAFT');
  await page.click('#wmBtn');
  await expect(page.locator('#toast')).toContainText('Watermark added');
}
const flowHash = page => page.evaluate(() => location.hash);
// Resolves whether closing the page asks first, and leaves the page open when it does
async function flowLeaving(page) {
  await page.mouse.click(5, 5);                    // browsers only ask once the person has used the page
  return page.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });
}

test('a PDF opened in one tool is ready in every other PDF tool, and nothing is sent', async ({ page }) => {
  const posts = [];
  page.on('request', r => { if (r.method() !== 'GET') posts.push(r.url()); });
  await quietServer(page);
  await flowOpen(page, 'compress', await makePdf('follow', 3));
  for (const tool of [...Object.keys(FLOW_INPUT), 'pdftoword', 'pdftoexcel', 'pdftopptx']) {
    if (tool === 'compress') continue;
    await flowRail(page, tool);
    await expect(page.locator(`#panel-${tool} .fi-name`)).toHaveText('follow.pdf');
    await expect(page.locator('#previewCanvas')).toBeVisible();
    await expect(page.locator('#pageIndicator')).toHaveText('1 / 3');
    await expect(flowNote(page, tool)).toHaveText('Using follow.pdf from Compress PDF.');
    await expect(page.locator('#loadingOverlay')).toBeHidden();
  }
  expect(await page.evaluate(() => new Set(Object.values(S.toolPages).filter(p => p.length).map(p => p[0].pdfJsDoc)).size)).toBe(1);     // parsed once
  await expect(page.locator('#pdftopptxBtn')).toBeEnabled();
  await page.click('#homeBtn');
  await page.click('#openWorkspace');
  await expect(page.locator('#wsFileName')).toContainText('follow.pdf · 3 pages');
  await expect(page.locator('#wsPageCanvas')).toHaveAttribute('data-page', '0');
  await expect(flowNote(page, 'edit')).toHaveText('Using follow.pdf from Compress PDF.');
  expect(posts).toEqual([]);
  allowServerOnly();                               // only the wake-up ping
});

test('the file follows from the workspace and from the Office tools too', async ({ page }) => {
  await quietServer(page);
  await wsWith(page, await makePdf('fromws', 2));
  await page.click('#homeBtn');
  await openTool(page, 'split');
  await expect(page.locator('#splitPageCount')).toHaveText('Document has 2 pages');
  await expect(page.locator('#splitTo')).toHaveValue('2');
  const out = await download(page, '#splitBtn');
  expect(await pageTexts(out)).toHaveLength(2);
  await flowRail(page, 'pdftoword');
  await page.click('#change-pdftoword');
  await chooseFor(page, 'pdftowordUploadZone', await makePdf('fromword', 1));
  await expect(page.locator('#previewCanvas')).toBeVisible();
  await flowRail(page, 'watermark');
  await expect(page.locator('#panel-watermark .fi-name')).toHaveText('fromword.pdf');
  allowServerOnly();
});

test('a carried file is converted only when the person asks, with the right file', async ({ page }) => {
  let sent = '';
  await page.route(`${SERVER}/**`, route => {
    const headers = { 'access-control-allow-origin': '*' };
    if (route.request().url().endsWith('/ping')) return route.fulfill({ status: 200, headers, body: 'ok' });
    sent = route.request().postDataBuffer().toString('latin1');
    return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify({ ok: true, data: Buffer.from('x').toString('base64'), mime: 'text/plain', filename: 'asked.docx' }) });
  });
  await flowOpen(page, 'split', await makePdf('asked', 1));
  await flowRail(page, 'pdftoword');
  await expect(page.locator('#pdftowordBtn')).toBeEnabled();
  await page.waitForTimeout(300);
  expect(sent).toBe('');
  await download(page, '#pdftowordBtn');
  expect(sent).toContain('filename="asked.pdf"');
  allowServerOnly();
});

test('a tool with its own file keeps it, and Change is not undone by coming back', async ({ page }) => {
  await flowOpen(page, 'split', await makePdf('mine', 1));
  await flowRail(page, 'compress');
  await page.click('#compressFileInfo .fi-change');
  await expect(page.locator('#compressUploadZone')).toBeVisible();
  await flowRail(page, 'split');
  await flowRail(page, 'compress');
  await expect(page.locator('#compressUploadZone')).toBeVisible();                 // the removed file is not pushed back
  await page.setInputFiles('#compressFileInput', await makePdf('newer', 2));
  await expect(page.locator('#toast')).toContainText('Loaded "newer.pdf"');
  await flowRail(page, 'split');
  await expect(page.locator('#splitFileInfo .fi-name')).toHaveText('mine.pdf');      // its own file stays
  await flowRail(page, 'redact');
  await expect(page.locator('#redactFileInfo .fi-name')).toHaveText('newer.pdf');    // an empty tool gets the latest
});

test('edits stay in their own tool, and the other tools say so plainly', async ({ page }) => {
  await quietServer(page);
  await flowOpen(page, 'watermark', await makePdf('marked', 2));
  await flowRail(page, 'pagenumbers');
  await expect(flowNote(page, 'pagenumbers')).toHaveText('Using marked.pdf from Watermark.');
  await flowRail(page, 'watermark');
  await flowWatermark(page);
  await flowRail(page, 'security');
  await expect(flowNote(page, 'security')).toHaveClass(/is-warning/);
  await expect(flowNote(page, 'security')).toContainText('Changes made in Watermark are not included');
  await expect(page.locator('#toast')).toContainText('Changes made in Watermark are not included');
  await flowRail(page, 'pagenumbers');
  await expect(flowNote(page, 'pagenumbers')).toHaveClass(/is-warning/);             // also in a tool that had the file already
  await page.click('#pnBtn');
  await expect(page.locator('#toast')).toContainText('Page numbers added');
  await flowRail(page, 'watermark');
  await expect(flowNote(page, 'watermark')).toContainText('Changes made in Page Numbers are not included');
  const texts = await pageTexts(await download(page, '#downloadBtn'));
  expect(texts[0]).toContain('DRAFT'); expect(texts[0]).not.toContain('Page 1');
  await page.click('#wmClearBtn');
  await flowRail(page, 'security');
  await expect(flowNote(page, 'security')).not.toContainText('Watermark are');       // removed again: nothing to warn about
  await expect(flowNote(page, 'security')).toContainText('Page Numbers');
  allowServerOnly();
});

test('workspace items, page order and a cropped copy are named as not included', async ({ page }) => {
  await wsWith(page, await makePdf('names', 3));
  await wsAddRedact(page);
  await page.click('#homeBtn');
  await openTool(page, 'pages');
  await expect(flowNote(page, 'pages')).toContainText('Changes made in Edit PDF are not included');
  await expect(page.locator('.page-thumb')).toHaveCount(3);
  await page.locator('.page-thumb').first().click();
  await page.click('#rotateRightBtn');
  await expect(page.locator('.page-rotation-badge')).toHaveCount(1);
  await flowRail(page, 'croppdf');
  await expect(flowNote(page, 'croppdf')).toContainText('Edit PDF and');
  await page.fill('#cropLeft', '10');
  await download(page, '#cropPdfBtn');
  await flowRail(page, 'split');
  expect(await page.evaluate(() => S.toolPages.split.every(p => p.rotation === 0 && !p.overlays.length && !p.crop))).toBe(true);
  await expect(flowNote(page, 'split')).toContainText('Crop PDF');
});

test('the unlocked copy follows, a locked PDF never does, and Merge stays empty', async ({ page }) => {
  const plain = fs.readFileSync(await makePdf('secret', 2)).toString('base64');
  await mockServer(page, (route, headers) => route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify({ ok: true, data: plain }) }));
  await openTool(page, 'pdftoword');
  await chooseFor(page, 'pdftowordUploadZone', fixture('locked.pdf'));
  await expect(page.locator('#previewPlaceholderText')).toContainText('locked');
  await flowRail(page, 'split');
  await expect(page.locator('#splitUploadZone')).toBeVisible();
  await flowRail(page, 'unlock');
  await page.setInputFiles('#unlockFileInput', fixture('locked.pdf'));
  await page.fill('#unlockPassword', 'x');
  await download(page, '#unlockBtn');
  await expect.poll(() => page.evaluate(() => CARRY.src?.name)).toBe('locked-unlocked.pdf');
  await flowRail(page, 'split');
  await expect(page.locator('#splitFileInfo .fi-name')).toHaveText('locked-unlocked.pdf');
  await flowRail(page, 'merge');
  await expect(page.locator('#mergeList li')).toHaveCount(0);
  allowServerOnly();
});

/* restricted.pdf opens without a password but limits changes, as many statements and forms do. Its insides are still
   scrambled, so a copy of its pages would come out blank. */
test('a PDF with editing restrictions is explained and sent to Unlock, never saved as blank pages', async ({ page }) => {
  const plain = fs.readFileSync(await makePdf('freed', 3)).toString('base64');
  await mockServer(page, (route, headers) => route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify({ ok: true, data: plain }) }));
  await openTool(page, 'merge');
  await page.setInputFiles('#mergeInput', [fixture('restricted.pdf'), await makePdf('free', 1)]);
  await expect(page.locator('#toast')).toContainText('restricted.pdf: This PDF does not allow changes');
  await expect(page.locator('#mergeList li')).toHaveCount(1);
  await page.click('#homeBtn'); await page.click('#openWorkspace');
  await page.setInputFiles('#wsFileInput', fixture('restricted.pdf'));
  await expect(page.locator('#toast')).toContainText('does not allow changes');
  await page.click('#homeBtn');

  await openTool(page, 'pdftoimages');                               // only reads the page, so it still works
  await page.setInputFiles('#pdfImgFileInput', fixture('restricted.pdf'));
  await expect(page.locator('#toast')).toContainText('Loaded');
  await flowRail(page, 'split');
  await expect(page.locator('#splitUploadZone')).toBeVisible();      // and does not follow into a tool that cannot use it
  await page.setInputFiles('#splitFileInput', fixture('restricted.pdf'));
  await expect(page.locator('#toast')).toContainText('Unlock PDF');
  await expect(page.locator('#splitBtn')).toBeDisabled();
  await page.click('.toast-action');
  await expect(page.locator('#unlockFileInfo .fi-name')).toHaveText('restricted.pdf');
  await download(page, '#unlockBtn');
  await flowRail(page, 'split');
  await expect(page.locator('#splitFileInfo .fi-name')).toHaveText('restricted-unlocked.pdf');
  expect((await pageTexts(await download(page, '#splitBtn'))).join()).toContain('freed page 3');
  expect(errors.every(e => /does not allow changes/.test(e))).toBe(true); errors.length = 0;      // logged for us as well
  allowServerOnly();
});

test('while a file is being made the keyboard cannot start it again, and Tab reaches Cancel', async ({ page }) => {
  let files = 0;
  page.on('download', () => files++);
  await flowOpen(page, 'split', await makePdf('once', 60));
  await page.focus('#splitBtn');
  for (let i = 0; i < 3; i++) await page.keyboard.press('Enter');
  await expect(page.locator('#loadingOverlay')).toBeHidden();
  await page.waitForTimeout(1500);
  expect(files).toBe(1);
  await page.evaluate(() => { $('splitBtn').focus(); loading(true, 'Working', { onCancel: () => { window.__stopped = true; loading(false); } }); });
  await page.keyboard.press('Tab');
  await expect(page.locator('#loadingCancel')).toBeFocused();
  await page.keyboard.press('Enter');
  expect(await page.evaluate(() => window.__stopped)).toBe(true);
});

test('Change asks before throwing away work that is not downloaded', async ({ page }) => {
  await flowOpen(page, 'watermark', await makePdf('worked', 1));
  await flowWatermark(page);
  const change = page.locator('#watermarkFileInfo .fi-change');
  await change.click();
  await expect(page.locator('#shAsk')).toContainText('worked.pdf'); await expect(page.locator('#shAskTitle')).toBeFocused();
  await page.keyboard.press('Enter'); await expect(page.locator('#shAsk')).toBeVisible();      // a stray Enter answers nothing
  await page.keyboard.press('Escape'); await expect(page.locator('#shAsk')).toBeHidden();      // any other way out means no
  await expect(page.locator('#previewCanvas')).toBeVisible(); await expect(change).toBeFocused();
  await change.click();
  await download(page, '#shAskMain');                                // the main answer saves the work
  await change.click();                                              // saved, so there is nothing to ask
  await expect(page.locator('#watermarkUploadZone')).toBeVisible();
  await page.setInputFiles('#watermarkFileInput', await makePdf('again', 1));
  await expect(page.locator('#toast')).toContainText('Loaded "again.pdf"');
  await flowWatermark(page);
  await change.click(); await page.click('#shAskOther');
  await expect(page.locator('#watermarkUploadZone')).toBeVisible();
});

/* iPhones and iPads give back an empty picture from a canvas of more than 4096 x 4096 pixels */
test.describe('on an iPhone', () => {
  test.use({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
  test('a poster size page is never drawn on a canvas too big for a phone', async ({ page }) => {
    const doc = await PDFDocument.create();
    doc.addPage([2384, 3370]).drawText('poster', { x: 100, y: 3000, size: 90 });
    const file = path.join(tmp, 'poster.pdf'); fs.writeFileSync(file, await doc.save());
    await flowOpen(page, 'compress', file);
    const biggest = await page.evaluate(async () => {
      let most = 0;
      const real = HTMLCanvasElement.prototype.toDataURL;
      HTMLCanvasElement.prototype.toDataURL = function (...a) { most = Math.max(most, this.width * this.height); return real.apply(this, a); };
      const pages = S.toolPages.compress;
      const redacted = await buildPdf(pages.map(p => ({ ...p, overlays: [{ type: 'redact', x: 10, y: 10, w: 50, h: 50 }] })));
      await buildPdf(pages.map(p => ({ ...p, overlays: [{ type: 'annotation', tool: 'rect', x: 10, y: 10, w: 50, h: 50, size: 2, color: '#f00' }] })));
      loading(false);
      const { width, height } = (await PDFLib.PDFDocument.load(redacted)).getPage(0).getSize();
      return { most, width, height };
    });
    expect(biggest.most).toBeGreaterThan(1e6);
    expect(biggest.most).toBeLessThanOrEqual(4096 * 4096);
    expect([biggest.width, biggest.height]).toEqual([2384, 3370]);     // the page itself keeps its size
  });
});

test.describe('a phone on its side', () => {
  test.use({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });
  test('nothing sits under the camera or the round corners', async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { left: 47, right: 47, bottom: 21 } });
    const under = () => page.evaluate(() => [...document.querySelectorAll('button, a, input, h1, h2, label')].filter(e => {
      const r = e.getBoundingClientRect();
      return r.width && r.height && !e.closest('.sidebar') && (r.left < 47 || r.right > innerWidth - 47);
    }).map(e => e.id || e.className));
    expect(await under()).toEqual([]);
    await flowOpen(page, 'split', await makePdf('side', 2));
    expect(await under()).toEqual([]);
    await page.evaluate(() => wsOpen());
    expect(await under()).toEqual([]);
  });
});

test('a shared document closes only when no tool needs it', async ({ page }) => {
  const alive = () => page.evaluate(() => !window.__doc.loadingTask.destroyed);
  await flowOpen(page, 'split', await makePdf('shared', 2));
  await page.evaluate(() => { window.__doc = CARRY.src.doc; });
  await page.click('#homeBtn');
  await page.click('#openWorkspace');
  await expect(page.locator('#wsPageCanvas')).toHaveAttribute('data-page', '0');
  await page.setInputFiles('#wsFileInput', await makePdf('other', 1));
  await expect(page.locator('#wsFileName')).toContainText('other.pdf');
  expect(await alive()).toBe(true);                                                  // Split still uses it
  await page.click('#homeBtn');
  await openTool(page, 'split');
  await expect(page.locator('#previewCanvas')).toBeVisible();
  await page.click('#splitFileInfo .fi-change');
  expect(await alive()).toBe(false);
});

test('switching tools quickly never puts one tool\'s layers on another', async ({ page }) => {
  await flowOpen(page, 'watermark', await makePdf('quick', 2));
  await page.evaluate(() => {
    window.__on = { wm: 0, sig: 0, im: 0, cp: 0 };
    const count = (name, key) => { const real = window[name]; window[name] = (...a) => { window.__on[key]++; return real(...a); }; };
    count('wmActivate', 'wm'); count('sigActivate', 'sig'); count('imActivate', 'im'); count('cpActivate', 'cp');
    ['signature', 'image', 'croppdf', 'watermark', 'signature', 'merge', 'image', 'split', 'croppdf'].forEach(t => showEditor(t));
  });
  await expect(page.locator('#cropLayer')).toHaveClass(/active/);
  await page.waitForTimeout(400);
  for (const id of ['wmPreviewCanvas', 'sigPlacementLayer', 'imgPlacementLayer', 'redactLayer', 'drawingLayer', 'textBoxLayer']) await expect(page.locator('#' + id)).not.toHaveClass(/active/);
  expect(await page.evaluate(() => window.__on)).toEqual({ wm: 0, sig: 0, im: 0, cp: 1 });     // once, for the tool that stayed
  await page.evaluate(() => { showEditor('signature'); showEditor('merge'); });
  await page.waitForTimeout(300);
  await expect(page.locator('#previewCanvas')).toBeHidden();                         // a late page does not appear under Merge
});

test('Back and Forward move between home and a tool, and the rail does not pile up steps', async ({ page }) => {
  const start = await page.evaluate(() => history.length);
  await openTool(page, 'merge');
  expect(await flowHash(page)).toBe('#merge');
  await expect(page).toHaveTitle('Merge PDF · PDF Studio');
  await flowRail(page, 'split'); await flowRail(page, 'pdftoimages'); await flowRail(page, 'signature');
  expect(await flowHash(page)).toBe('#sign');
  expect(await page.evaluate(() => history.length)).toBe(start + 1);
  await page.goBack();
  await expect(page.locator('#homeScreen')).toBeVisible();
  expect(await flowHash(page)).toBe('');
  await expect(page).toHaveTitle(/^PDF Studio · Free/);
  await page.goForward();
  await expect(page.locator('#panel-signature')).toBeVisible();
  for (let i = 0; i < 4; i++) {                                                      // in and out with the app's own button
    await page.click('#homeBtn');
    await expect.poll(() => flowHash(page)).toBe('');
    await page.click('#openWorkspace');
    await expect.poll(() => flowHash(page)).toBe('#edit');
  }
  expect(await page.evaluate(() => history.length)).toBe(start + 1);
  await page.goBack();
  await expect(page.locator('#homeScreen')).toBeVisible();
  await expect(page.locator('#workspaceScreen')).toBeHidden();
});

test('opening a tool straight after pressing Home keeps the address right', async ({ page }) => {
  await openTool(page, 'merge');
  await page.evaluate(() => { $('homeBtn').click(); showEditor('redact'); });
  await expect.poll(() => flowHash(page)).toBe('#redact');
  await expect(page.locator('#panel-redact')).toBeVisible();
  await page.goBack();
  await expect(page.locator('#homeScreen')).toBeVisible();
});

test('a link opens its tool with no flash of home, and an unknown one falls back to home', async ({ page }) => {
  await page.addInitScript(() => {
    window.__homeSeen = false;
    const look = () => { const h = document.getElementById('homeScreen'); if (h && h.getClientRects().length) window.__homeSeen = true; if (document.readyState !== 'complete') requestAnimationFrame(look); };
    requestAnimationFrame(look);
  });
  await page.goto('about:blank'); await page.goto('/#page-numbers');
  await expect(page.locator('#panel-pagenumbers')).toBeVisible();
  expect(await page.evaluate(() => window.__homeSeen)).toBe(false);
  await page.click('#homeBtn');
  await expect(page.locator('#homeScreen')).toBeVisible();
  expect(await flowHash(page)).toBe('');
  await page.goto('about:blank'); await page.goto('/#edit');
  await expect(page.locator('#workspaceScreen')).toBeVisible();
  await page.goto('about:blank'); await page.goto('/#no-such-tool');
  await expect(page.locator('#homeScreen')).toBeVisible();
  expect(await page.evaluate(() => location.href.endsWith('/'))).toBe(true);
  await page.evaluate(() => { location.hash = '#compress'; });                       // typed into the address bar
  await expect(page.locator('#panel-compress')).toBeVisible();
  await page.goBack();
  await expect(page.locator('#homeScreen')).toBeVisible();
});

test('every tool has its own address, and the hero link is not a step in history', async ({ page }) => {
  const tools = await page.$$eval('.tool-card', els => els.map(e => e.dataset.tool));
  const slugs = await page.evaluate(() => NAV_SLUGS);
  expect(tools.filter(t => !slugs[t])).toEqual([]);
  expect(new Set(Object.values(slugs)).size).toBe(Object.keys(slugs).length);
  expect(Object.values(slugs)).not.toContain('tools');
  const before = await page.evaluate(() => history.length);
  await page.click('a.btn-ghost[href="#tools"]');
  await expect(page.locator('.tool-card[data-tool="merge"]')).toBeInViewport();
  expect(await page.evaluate(() => history.length)).toBe(before);
});

test('Back closes a dialog first, and cancels a wait on the server', async ({ page }) => {
  await wsWith(page, await makePdf('dialog', 1));
  await wsAddRedact(page);
  await page.click('#wsDownload');
  await expect(page.locator('#wsDialog')).toBeVisible();
  await page.goBack();
  await expect(page.locator('#wsDialog')).toBeHidden();
  await expect(page.locator('#workspaceScreen')).toBeVisible();
  await expect.poll(() => flowHash(page)).toBe('#edit');
  await page.goBack();
  await expect(page.locator('#homeScreen')).toBeVisible();

  let release; const held = new Promise(r => { release = r; });
  await mockServer(page, async route => { await held; await route.abort().catch(() => {}); });
  await openTool(page, 'unlock');
  await page.setInputFiles('#unlockFileInput', fakeLocked());
  await page.click('#unlockBtn');
  await expect(page.locator('#loadingCancel')).toBeVisible();
  await page.goBack();
  await expect(page.locator('#loadingOverlay')).toBeHidden();
  await expect(page.locator('#toast')).toContainText('Cancelled');
  await expect(page.locator('#panel-unlock')).toBeVisible();
  release();
  await page.goBack();
  await expect(page.locator('#homeScreen')).toBeVisible();
  errors.length = 0; allowServerOnly();
});

test('leaving asks only while there is work that was not downloaded', async ({ page }) => {
  await flowOpen(page, 'watermark', await makePdf('leave', 2));
  expect(await flowLeaving(page)).toBe(false);                                       // a file is open, nothing more
  await flowWatermark(page);
  expect(await flowLeaving(page)).toBe(true);
  await flowRail(page, 'split');
  expect(await flowLeaving(page)).toBe(true);                                        // wherever the person is now
  await flowRail(page, 'watermark');
  await download(page, '#downloadBtn');
  await expect(page.locator('#loadingOverlay')).toBeHidden();
  expect(await flowLeaving(page)).toBe(false);
  await flowRail(page, 'pages');
  await expect(page.locator('.page-thumb')).toHaveCount(2);
  await page.locator('.page-thumb').first().click();
  await page.click('#deleteSelectedBtn');
  await expect(page.locator('.page-thumb')).toHaveCount(1);
  expect(await flowLeaving(page)).toBe(true);
  await page.click('#toast .toast-action');                                          // Undo: nothing to lose any more
  await expect(page.locator('.page-thumb')).toHaveCount(2);
  expect(await flowLeaving(page)).toBe(false);
});

test('leaving the workspace with items asks, and not after the download', async ({ page }) => {
  await wsWith(page, await makePdf('wsleave', 1));
  await wsTextItem(page, {});
  expect(await flowLeaving(page)).toBe(true);
  await wsExportFile(page);
  expect(await flowLeaving(page)).toBe(false);
  await wsTextItem(page, { text: 'more' });
  expect(await flowLeaving(page)).toBe(true);
});

test('the browser really asks before leaving, and moving inside the app never does', async ({ page }) => {
  const asked = [];
  page.on('dialog', d => asked.push(d.type()));                                      // beforeEach accepts it
  await flowOpen(page, 'watermark', await makePdf('really', 1));
  await flowWatermark(page);
  await page.click('#homeBtn');
  await expect(page.locator('#homeScreen')).toBeVisible();
  await page.goForward();
  await expect(page.locator('#panel-watermark')).toBeVisible();
  expect(asked).toEqual([]);
  await page.reload();
  expect(asked).toEqual(['beforeunload']);
  await expect(page.locator('#panel-watermark')).toBeVisible();                      // the address brings the tool back
  await page.reload();
  expect(asked).toEqual(['beforeunload']);
});

test.describe('on a phone, going back', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test('returns to the same place in the tool list, from a tool and from the workspace', async ({ page }) => {
    for (const view of ['redact', 'edit']) {
      await page.evaluate(() => window.scrollTo({ top: 1400, behavior: 'instant' }));
      await page.evaluate(v => (v === 'edit' ? wsOpen() : showEditor(v)), view);
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      await page.goBack();
      await expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).toBe(1400);
    }
  });
  test('the notice fits, sits by the file name and the page still fits the width', async ({ page }) => {
    await flowOpen(page, 'watermark', await makePdf('a-rather-long-file-name-for-a-quarterly-report-2026', 1));
    await flowWatermark(page);
    await flowRail(page, 'compress');
    await expect(flowNote(page, 'compress')).toBeVisible();
    expect(await page.evaluate(() => document.scrollingElement.scrollWidth)).toBeLessThanOrEqual(390);
    expect(await page.evaluate(() => $('previewCanvas').getBoundingClientRect().width)).toBeLessThanOrEqual(390);
    await page.click('#homeBtn');
    await page.evaluate(() => wsOpen());
    await expect(flowNote(page, 'edit')).toHaveClass(/is-warning/);
    expect(await page.locator('#wsTools').evaluate(t => t.scrollHeight - t.clientHeight)).toBeLessThanOrEqual(1);     // the tools keep their labels
  });
});

test.describe('updating with a service worker', () => {
  test.use({ serviceWorkers: 'allow' });
  test('one question is enough, and another tab updating never discards work here', async ({ page }) => {
    const asked = [];
    page.on('dialog', d => asked.push(d.type()));
    await page.evaluate(() => navigator.serviceWorker.ready);
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    await page.reload();
    await flowOpen(page, 'watermark', await makePdf('sw', 1));
    await flowWatermark(page);
    await page.evaluate(() => { window.__same = true; navigator.serviceWorker.dispatchEvent(new Event('controllerchange')); });
    await expect(page.locator('#updateNotice')).toBeVisible();                       // offered here instead of reloading
    expect(await page.evaluate(() => window.__same)).toBe(true);
    await page.click('.update-go');
    await expect(page.locator('.update-sub')).toContainText('unsaved work in Watermark');
    await Promise.all([page.waitForEvent('load'), page.click('.update-go')]);
    expect(asked).toEqual([]);
    expect(await page.evaluate(() => window.__same)).toBeUndefined();
  });
});

/* ── Work that was not applied stays put, and the next tool never passes it off as done ── */
test('redaction boxes that were not applied survive a visit to another tool, which says they are not included', async ({ page }) => {
  await opened(page, 'redact', '#redactFileInput', await makePdf('secret', 2));
  await dragOn(page, '#redactLayer', [0.03, 0.03], [0.9, 0.12]);
  await page.evaluate(() => showEditor('split'));
  await expect(page.locator('#carryNote-split')).toHaveClass(/is-warning/);
  await expect(page.locator('#carryNote-split')).toContainText('Changes made in Redact');
  await page.evaluate(() => showEditor('redact'));
  await expect(page.locator('#redactBoxList .rdbox-item')).toHaveCount(1);
  await expect(page.locator('#redactLayer > div:not(#rdDragBox)')).toBeVisible();
  const texts = await pageTexts(await download(page, '#downloadBtn'));
  expect(texts[0]).not.toContain('secret');
  await page.click('#redactFileInfo .fi-change');
  await page.setInputFiles('#redactFileInput', await makePdf('other', 1));  // a new file never inherits the boxes
  await expect(page.locator('#redactFileInfo')).toContainText('other.pdf');
  await expect(page.locator('#redactBoxList .rdbox-item')).toHaveCount(0);
});

test('a drawing that was not applied is still there after a visit to another tool', async ({ page }) => {
  await opened(page, 'annotate', '#annotateFileInput', await makePdf('notes', 1));
  await dragOn(page, '#drawingLayer', [0.2, 0.3], [0.5, 0.32]);
  const inked = () => page.evaluate(() => { const l = $('drawingLayer'); return l.getContext('2d').getImageData(0, 0, l.width, l.height).data.some(v => v); });
  await page.evaluate(() => showEditor('split'));
  await page.evaluate(() => showEditor('annotate'));
  await expect.poll(inked).toBe(true);
  await download(page, '#downloadBtn');
  expect(await page.evaluate(() => S.pages[0].overlays.length)).toBe(1);
});

test('tool names in titles leave out the Server badge, and typed text counts as unsaved', async ({ page }) => {
  await openTool(page, 'merge');
  await expect(page).toHaveTitle('Merge PDF · PDF Studio');
  expect(await page.evaluate(() => ['security', 'pdftoword', 'edit'].map(toolTitle))).toEqual(['Protect PDF', 'PDF to Word', 'Edit PDF']);
  await page.evaluate(() => showEditor('txttopdf'));
  await page.fill('#txtInput', 'my notes');
  expect(await page.evaluate(() => unsavedPlaces())).toEqual(['TXT to PDF']);
  await download(page, '#txtBtn');
  expect(await page.evaluate(() => unsavedPlaces())).toEqual([]);
});

test('unlock: a .pdf that the system gave no type is still sent as a PDF', async ({ page }) => {
  const types = await page.goto('/').then(() => page.evaluate(async () => {
    const seen = []; window.srvRequest = async o => { seen.push(o.form().get('file').type); return { data: '' }; };
    await unlockPdf(new File(['x'], 'a.pdf'), 'pw'); return seen;
  }));
  expect(types).toEqual(['application/pdf']);
});

test('protect, a wrong password, unlock and Word against the real server (optional)', async ({ page }) => {
  test.skip(!process.env.SERVER_E2E, 'set SERVER_E2E to the address of a local server to run this');
  test.setTimeout(90000);
  await page.route(`${SERVER}/**`, async route => {
    const response = await route.fetch({ url: route.request().url().replace(SERVER, process.env.SERVER_E2E) });
    await route.fulfill({ response, headers: { ...response.headers(), 'access-control-allow-origin': '*' } });
  });
  await openTool(page, 'security');
  await page.setInputFiles('#securityFileInput', await makePdf('vault', 1));
  await page.fill('#userPassword', '-pä$s "1');
  const locked = await download(page, '#applyPwdBtn');
  await expect(pageTexts(locked)).rejects.toThrow(/password/i);
  await page.evaluate(() => showEditor('unlock'));
  await page.setInputFiles('#unlockFileInput', locked);
  await page.fill('#unlockPassword', 'nope');
  await page.click('#unlockBtn');
  await expect(page.locator('#toast')).toContainText('Incorrect password.');
  await page.fill('#unlockPassword', '-pä$s "1');
  expect((await pageTexts(await download(page, '#unlockBtn')))[0]).toContain('vault page 1');
  await page.evaluate(() => showEditor('pdftoword'));                       // the unlocked copy followed here
  await expect(page.locator('#panel-pdftoword .fi-name')).toContainText('unlocked.pdf');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#panel-pdftoword .btn-action')]);
  expect(dl.suggestedFilename()).toMatch(/unlocked\.docx$/);
  allowServerOnly();
});

/* ── The app icon: an iPad shows a bare letter when it cannot fetch the picture, so that one is built into the page ── */
test('the app icon is built into the page, and every other icon exists at the size it promises', async ({ page }) => {
  const root = path.join(__dirname, '..'), read = f => fs.readFileSync(path.join(root, f));
  const size = png => { expect(png.subarray(1, 4).toString()).toBe('PNG'); return `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`; };
  // In the HTML as served, not added later by a script, and the same picture as the backup file
  const touch = read('index.html').toString().match(/<link rel="apple-touch-icon"[^>]*href="data:image\/png;base64,([^"]+)"/g);
  expect(touch).toHaveLength(1);
  const png = Buffer.from(touch[0].match(/base64,([^"]+)"/)[1], 'base64');
  expect(size(png)).toBe('180x180');
  expect(png.equals(read('apple-touch-icon.png'))).toBe(true);
  for (const i of JSON.parse(read('manifest.webmanifest')).icons) if (i.type === 'image/png') expect(size(read(i.src)), i.src).toBe(i.sizes);
  await page.goto('/');
  const seen = await page.evaluate(async () => {
    const pixels = async src => {
      const img = new Image(); img.src = src; await img.decode();
      const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
      const x = c.getContext('2d'); x.drawImage(img, 0, 0); return x.getImageData(0, 0, c.width, c.height);
    };
    const t = await pixels(document.querySelector('link[rel="apple-touch-icon"]').href);
    const m = await pixels('icon-maskable-512.png'); let cut = 0;             // pale paper a round crop would lose; the red field has far less blue
    for (let i = 0; i < m.data.length; i += 4) {
      const x = i / 4 % m.width - m.width / 2, y = Math.floor(i / 4 / m.width) - m.height / 2;
      if (Math.hypot(x, y) > m.width * .4 && m.data[i + 2] > 170) cut++;
    }
    const tabs = await Promise.all([...document.querySelectorAll('link[rel="icon"][type="image/png"]')].map(async l => { const p = await pixels(l.href); return `${p.width}x${p.height}` === l.getAttribute('sizes'); }));
    return { solid: t.data.every((v, i) => i % 4 !== 3 || v === 255), cut, tabs };
  });
  expect(seen).toEqual({ solid: true, cut: 0, tabs: [true, true] });
});

test('the logo in the header is the app icon', async ({ page }) => {
  await page.goto('/');
  const logo = page.locator('#goHome .logo-mark');
  await expect(logo).toHaveAttribute('src', 'icon-192.png');
  expect(await logo.evaluate(async i => { await i.decode(); const r = i.getBoundingClientRect(); return [i.naturalWidth, r.width, r.height]; })).toEqual([192, 40, 40]);
  await expect(page.getByRole('button', { name: 'PDF Studio home' })).toBeVisible();
});

/* ── Files without a type label, and notices that stay out of the way ── */
// Hands files over the way some phones and apps do, with whatever type we say, through an input or by dropping on a zone
const handOver = (page, sel, files) => page.evaluate(([to, list]) => {
  const dt = new DataTransfer(), el = document.querySelector(to);
  list.forEach(f => dt.items.add(new File([Uint8Array.from(atob(f.b64), c => c.charCodeAt(0))], f.name, { type: f.type })));
  if (el.type === 'file') { el.files = dt.files; el.dispatchEvent(new Event('change', { bubbles: true })); }
  else el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
}, [sel, files.map(f => ({ name: f.name, type: f.type || '', b64: fs.readFileSync(f.file).toString('base64') }))]);
const notAPdf = () => { const f = path.join(tmp, 'shopping.txt'); fs.writeFileSync(f, 'milk, bread, tea'); return f; };
const NOT_PDF = 'shopping.txt is not a PDF. Please choose a PDF. To make one from photos or text, use Images to PDF or TXT to PDF.';
const officeServer = async (page, seen) => mockServer(page, (route, headers) => {
  seen.push(route.request().postDataBuffer().toString('latin1'));
  return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify({ ok: true, data: Buffer.from('x').toString('base64'), mime: 'text/plain', filename: 'out.docx' }) });
});

for (const [what, name, type] of [['no type', 'plain.pdf', ''], ['a vague type', 'vague.pdf', 'application/octet-stream'], ['an old type', 'old.pdf', 'application/x-pdf'], ['no type and no extension', 'statement', '']]) {
  test(`a PDF with ${what} opens in every kind of tool`, async ({ page }) => {
    await quietServer(page);
    const f = { file: await makePdf('unlabelled', 2), name, type };
    for (const [tool, to] of [['split', '#splitFileInput'], ['watermark', '#watermarkUploadZone'], ['pdftoword', '#pdftowordUploadZone']]) {
      await page.evaluate(t => { followSource(null); showEditor(t); }, tool);                  // nothing follows here: the file must open by itself
      await handOver(page, to, [f]);
      await expect(page.locator(`#panel-${tool} .fi-name`), tool).toHaveText(name);
      await expect(page.locator('#pageIndicator'), tool).toHaveText('1 / 2');
      await expect(page.locator('#loadingOverlay')).toBeHidden();
    }
    await page.evaluate(() => showEditor('unlock'));
    await handOver(page, '#unlockUploadZone', [f]);
    await expect(page.locator('#unlockFileInfo .fi-name')).toHaveText(name);
    await page.evaluate(() => { followSource(null); wsOpen(); });
    await handOver(page, '#wsDrop', [f]);
    await expect(page.locator('#wsFileName')).toHaveText(`${name} · 2 pages`);
    allowServerOnly();
  });
}

test('merge takes a mix of labelled and unlabelled PDFs in the order chosen, and names what it left out', async ({ page }) => {
  await openTool(page, 'merge');
  const broken = path.join(tmp, 'broken.pdf'); fs.writeFileSync(broken, 'not really');
  await handOver(page, '#mergeInput', [
    { file: await makePdf('first', 1), name: 'first' }, { file: notAPdf(), name: 'shopping.txt', type: 'text/plain' }, { file: broken, name: 'broken.pdf' },
    { file: await makePdf('second', 1), name: 'second.pdf', type: 'application/pdf' }, { file: await makePdf('third', 1), name: 'third.pdf' },
  ]);
  await expect(page.locator('.merge-item-name')).toHaveText(['first', 'second.pdf', 'third.pdf']);
  await expect(page.locator('#toast')).toContainText(NOT_PDF);
  await expect(page.locator('#toast')).toContainText("broken.pdf: We couldn't read this file as a PDF.");
  const texts = await pageTexts(await download(page, '#mergeBtn'));
  expect(texts.map(t => t.split(' ')[0])).toEqual(['first', 'second', 'third']);
  errors.length = 0;                                                                           // the unreadable file is logged
});

test('a file that is not a PDF gets the same helpful message in every tool', async ({ page }) => {
  await quietServer(page);
  const f = [{ file: notAPdf(), name: 'shopping.txt', type: 'text/plain' }];
  for (const [tool, to] of [['split', '#splitFileInput'], ['merge', '#mergeInput'], ['pdftoexcel', '#pdftoexcelUploadZone'], ['unlock', '#unlockFileInput'], ['edit', '#wsFileInput']]) {
    await page.evaluate(t => (t === 'edit' ? wsOpen() : showEditor(t)), tool);
    await handOver(page, to, f);
    await expect(page.locator('#toast'), tool).toBeVisible();
    await expect(page.locator('#toast'), tool).toHaveText(NOT_PDF);
  }
  expect(await page.evaluate(() => CARRY.src)).toBeNull();
  allowServerOnly();
});

test('an unlabelled PDF reaches the server labelled as a PDF, straight away or from another tool', async ({ page }) => {
  const sent = [];
  await officeServer(page, sent);
  const f = { file: await makePdf('label', 1), name: 'statement' };
  await openTool(page, 'pdftoword');
  await handOver(page, '#pdftowordUploadZone', [f]);
  await download(page, '#pdftowordBtn');
  await page.evaluate(() => { followSource(null); showEditor('split'); });
  await handOver(page, '#splitFileInput', [f]);
  await expect(page.locator('#splitFileInfo .fi-name')).toHaveText('statement');
  await page.evaluate(() => showEditor('pdftopptx'));                                          // the file follows
  await download(page, '#pdftopptxBtn');
  expect(sent).toHaveLength(2);
  for (const body of sent) expect(body).toMatch(/filename="statement\.pdf"\r\nContent-Type: application\/pdf\r\n/);   // .pdf so the result gets a proper name
  allowServerOnly();
});

test('protect and the workspace send unlabelled PDFs labelled too', async ({ page }) => {
  const sent = [];
  await officeServer(page, sent);
  const f = { file: await makePdf('label2', 1), name: 'statement' };
  await openTool(page, 'security');
  await handOver(page, '#securityFileInput', [f]);
  await page.fill('#userPassword', 'pw');
  await download(page, '#applyPwdBtn');
  await page.evaluate(() => { followSource(null); wsOpen(); });
  await handOver(page, '#wsFileInput', [f]);
  await expect(page.locator('#wsFileName')).toContainText('statement');
  await page.evaluate(() => wsServerLines(WS.bytes, WS.name));
  expect(sent).toHaveLength(2);
  for (const body of sent) expect(body).toMatch(/filename="[^"]+"\r\nContent-Type: application\/pdf\r\n/);
  allowServerOnly();
});

test('every PDF chooser offers files by type and by name', async ({ page }) => {
  const accepts = await page.$$eval('input[type=file][accept*="pdf"]', els => els.map(e => e.accept));
  expect(accepts).toHaveLength(16);
  expect([...new Set(accepts)]).toEqual(['application/pdf,.pdf']);
});

// How much of the visible toast lies over each main button, as a list of the buttons it covers
const toastCovers = page => page.evaluate(() => {
  const t = document.getElementById('toast').getBoundingClientRect();
  if (!t.height) return ['no toast'];
  return [...document.querySelectorAll('.btn-action, .download-btn, .btn-primary, .ws-btn, .ws-zoombar')].filter(b => {
    const r = b.getBoundingClientRect();
    return r.height && r.top < t.bottom && r.bottom > t.top && r.left < t.right && r.right > t.left;
  }).map(b => b.id || b.className);
});
for (const [width, height] of [[390, 844], [375, 667]]) {
  test.describe(`notices on a ${width}x${height} phone`, () => {
    test.use({ viewport: { width, height }, isMobile: true, hasTouch: true });

    test('never cover the main button, wherever the page is scrolled', async ({ page }) => {
      const say = () => page.evaluate(() => toast('Loaded "a-long-file-name-for-a-quarterly-report.pdf", 12 pages.', 'success', 20000));
      await quietServer(page);
      const pdf = await makePdf('cover', 3);
      for (const tool of ['watermark', 'split', 'pages']) {
        await page.evaluate(t => showEditor(t), tool);
        if (tool === 'watermark') await page.setInputFiles('#watermarkFileInput', pdf);                 // it follows to the others
        await expect(page.locator('#previewCanvas')).toBeVisible();
        if (tool === 'pages') await expect(page.locator('.page-thumb')).toHaveCount(3);
        await expect(page.locator('#loadingOverlay')).toBeHidden();
        for (const y of [0, 60, 150, 300, 5000]) {
          await page.evaluate(top => window.scrollTo({ top, behavior: 'instant' }), y);
          await say();
          expect(await toastCovers(page), `${tool} at ${y}`).toEqual([]);
        }
        await page.evaluate(() => window.scrollTo({ top: 100, behavior: 'instant' }));         // moving on while it is up
        await expect.poll(() => toastCovers(page), { message: `${tool} after scrolling` }).toEqual([]);
      }
      await page.evaluate(() => showEditor('merge'));
      await page.setInputFiles('#mergeInput', [pdf, await makePdf('cover2', 1)]);
      await expect(page.locator('#mergeBtn')).toBeEnabled();
      await say();
      expect(await toastCovers(page), 'merge').toEqual([]);
      await page.evaluate(() => wsOpen());
      await expect(page.locator('#wsPageCanvas')).toHaveAttribute('data-page', '0');
      await say();
      expect(await toastCovers(page), 'workspace').toEqual([]);
      allowServerOnly();
    });

    test('let a tap through to what is underneath, but keep Undo tappable', async ({ page }) => {
      await openTool(page, 'split');
      await page.setInputFiles('#splitFileInput', await makePdf('tap', 1));
      await expect(page.locator('#toast')).toHaveText('Loaded "tap.pdf", 1 page.');
      const under = () => page.evaluate(() => {
        const r = document.getElementById('toast').getBoundingClientRect();
        return !!document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2).closest('#toast');
      });
      expect(await under()).toBe(false);
      await expect(page.locator('#loadingOverlay')).toBeHidden();
      const [dl] = await Promise.all([page.waitForEvent('download'), page.tap('#splitBtn')]);
      expect(dl.suggestedFilename()).toBe('pages_1-1.pdf');
      await page.evaluate(() => toast('Removed.', 'success', 4500, { label: 'Undo', run: () => { window.undone = true; } }));
      expect(await under()).toBe(true);
      await page.tap('#toast .toast-action');
      expect(await page.evaluate(() => window.undone)).toBe(true);
      await expect(page.locator('#toast')).toBeHidden();
    });
  });
}

test('a notice about a file that loaded is brief, and an error stays long enough to read', async ({ page }) => {
  await openTool(page, 'split');
  await page.setInputFiles('#splitFileInput', await makePdf('brief', 1));
  await expect(page.locator('#toast')).toBeVisible();
  await expect(page.locator('#toast')).toBeHidden({ timeout: 3200 });
  await handOver(page, '#splitFileInput', [{ file: notAPdf(), name: 'shopping.txt' }]);
  await page.waitForTimeout(6500);
  await expect(page.locator('#toast')).toBeVisible();
  await expect(page.locator('#toast')).toHaveAttribute('role', 'status');
  await expect(page.locator('#toast')).toHaveAttribute('aria-live', 'polite');
});

test('a notice stays behind when the person moves to another screen', async ({ page }) => {
  const toast = page.locator('#toast');
  const say = () => page.evaluate(() => toast('Said here.', 'success', 20000));
  await openTool(page, 'split');
  await say();
  await page.evaluate(() => activatePanel('split'));                                           // the app redrawing is not leaving
  await expect(toast).toBeVisible();
  await flowRail(page, 'split');
  await expect(toast).toBeVisible();
  for (const go of [() => flowRail(page, 'merge'), () => page.click('#homeBtn'), () => page.click('#openWorkspace'), () => page.goBack()]) {
    await go();
    await expect(toast).toBeHidden();
    await say();
    await expect(toast).toBeVisible();
  }
});

test('Undo works on its own screen and never follows the person to another', async ({ page }) => {
  await opened(page, 'pages', '#pagesFileInput', await makePdf('leaveundo', 3));
  const remove = async () => {
    await page.locator('.page-thumb').first().click();
    await page.click('#deleteSelectedBtn');
    await expect(page.locator('.page-thumb')).toHaveCount(2);
    await expect(page.locator('#toast .toast-action')).toBeVisible();
  };
  await remove();
  await page.click('#toast .toast-action');
  await expect(page.locator('.page-thumb')).toHaveCount(3);
  await remove();
  await flowRail(page, 'merge');
  await expect(page.locator('#toast')).toBeHidden();
  expect(await page.evaluate(() => S.toolPages.pages.length)).toBe(2);
});

test('the notice raised by arriving shows on the new screen, in place of the last one', async ({ page }) => {
  await flowOpen(page, 'watermark', await makePdf('arrive', 1));
  await flowWatermark(page);
  await flowRail(page, 'split');
  await page.waitForTimeout(400);
  await expect(page.locator('#toast')).toBeVisible();
  await expect(page.locator('#toast')).toHaveText('This is the original file. Changes made in Watermark are not included.');
});

/* ── Phone reach: the next step is on screen, one pinned bar, and every control answers a full 44px touch ── */
const REACH_INPUT = { ...FLOW_INPUT, unlock: 'unlockFileInput' };
// What a person does first in each tool once a file is open. Anything not named here starts with the tool's own button.
const REACH_FIRST = { signature: '#sigCanvas', image: '#overlayImageInput', compress: '.compress-opt', pages: '.page-thumb', security: '#userPassword', unlock: '#unlockPassword' };
const REACH_MAIN = { split: '#splitBtn', croppdf: '#cropPdfBtn', annotate: '#annotateApplyBtn', text: '#addTextBtn', image: '#addImageBtn', watermark: '#wmBtn',
  pagenumbers: '#pnBtn', redact: '#redactApplyBtn', signature: '#addSigBtn', security: '#applyPwdBtn', pdftoimages: '#pdfImgBtn', unlock: '#unlockBtn' };
const reachOpen = async (page, tool, pdf) => {
  await page.evaluate(t => showEditor(t), tool);
  if (await page.locator(`#panel-${tool} .tool-file-info`).isHidden()) await page.setInputFiles('#' + REACH_INPUT[tool], pdf);
  await expect(page.locator(`#panel-${tool} .tool-file-info`)).toBeVisible();
  await expect(page.locator('#loadingOverlay')).toBeHidden();
  await page.evaluate(() => Promise.allSettled(document.getAnimations().filter(a => a.effect.getTiming().iterations !== Infinity).map(a => a.finished)));
  await page.waitForTimeout(150);
};
// Fully on screen between the tool rail and the pinned bar (or in it), and not covered by anything
const reachable = (page, sel) => page.locator(sel).first().evaluate(e => {
  const r = e.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight && e.contains(hit);
});
// Scrolls every control to the middle and touches 21px left, right, above and below its centre: all four must reach it
const missedTouches = (page, scope = 'body') => page.evaluate(scope => {
  const missed = [];
  for (const el of document.querySelector(scope).querySelectorAll('button, select, textarea, a[href], input, [role="button"]')) {
    const target = el.matches('[type=checkbox], [type=radio]') ? el.closest('label') || el : el;
    if (el.disabled || !el.getClientRects().length || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || el.style.top === '-999px') continue;
    target.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const r = target.getClientRects()[0], x = r.left + r.width / 2, y = r.top + r.height / 2;
    const bad = [[-21, 0], [21, 0], [0, -21], [0, 21]].filter(([dx, dy]) => !target.contains(document.elementFromPoint(x + dx, y + dy)));
    if (bad.length) missed.push(`${el.id || el.className || el.textContent.trim()} ${Math.round(r.width)}x${Math.round(r.height)} ${JSON.stringify(bad)}`);
  }
  return missed;
}, scope);

for (const [width, height] of [[390, 844], [375, 667]]) {
  test.describe(`reach at ${width}x${height}`, () => {
    test.use({ viewport: { width, height }, isMobile: true, hasTouch: true });

    test('with a file open, each tool shows its next step without scrolling, with one pinned bar that never hides the end', async ({ page }) => {
      test.setTimeout(120000);
      await mockServer(page, (route, headers) => route.fulfill({ status: 200, headers, body: '{}' }));
      const pdf = await makePdf('reach', 2);
      for (const tool of Object.keys(REACH_INPUT)) {
        await reachOpen(page, tool, pdf);
        expect(await page.evaluate(() => window.scrollY), tool).toBe(0);
        if (REACH_FIRST[tool]) expect(await reachable(page, REACH_FIRST[tool]), `${tool}: first step`).toBe(true);
        if (REACH_MAIN[tool]) expect(await reachable(page, REACH_MAIN[tool]), `${tool}: main button`).toBe(true);
        const state = () => page.evaluate(t => {
          const seen = e => e.checkVisibility() && !e.closest('.hidden');
          const pinned = [...document.querySelectorAll('#editorScreen *')].filter(e => seen(e) &&
            (getComputedStyle(e).position === 'fixed' || getComputedStyle(e).position === 'sticky' && e.matches('.btn-action')));
          const bar = pinned[0] && pinned[0].getBoundingClientRect();
          const last = [...document.querySelector(`#panel-${t}`).querySelectorAll('button, input, select, textarea, .hint, .carry-note')].filter(e => seen(e) && e.getClientRects().length).pop();
          const page = $('previewCanvas'), lowest = Math.max(last.getBoundingClientRect().bottom, seen(page) ? page.getBoundingClientRect().bottom : 0);
          return { bars: pinned.length, clear: !bar || pinned[0].contains(last) || lowest <= bar.top, wide: document.scrollingElement.scrollWidth };
        }, tool);
        expect((await state()).bars, `${tool}: pinned bars`).toBeLessThanOrEqual(1);
        await page.evaluate(() => window.scrollTo({ top: 1e6, behavior: 'instant' }));
        expect(await state(), `${tool}: scrolled to the end`).toMatchObject({ clear: true, wide: width });
      }
      await page.evaluate(() => showEditor('merge'));                                  // merge pins its own button, and the bar steps aside
      await expect(page.locator('#previewFooter')).toBeHidden();
      allowServerOnly();
    });

    test('opening a file starts at the top, however far down the person had scrolled', async ({ page }) => {
      await page.evaluate(() => { showEditor('compress'); window.scrollTo({ top: 60, behavior: 'instant' }); });
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(20);
      await page.setInputFiles('#compressFileInput', await makePdf('top', 1));
      await expect(page.locator('#previewCanvas')).toBeVisible();
      await expect(page.locator('#loadingOverlay')).toBeHidden();
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    });

    test('Sign from start to finish: draw, see it on the page, place it, download', async ({ page }) => {
      await reachOpen(page, 'signature', await makePdf('deal', 1));
      await expect(page.locator('#addSigBtn')).toBeDisabled();                         // nothing drawn yet
      expect(await reachable(page, '#sigCanvas')).toBe(true);
      const pad = await page.locator('#sigCanvas').boundingBox();
      await page.mouse.move(pad.x + 60, pad.y + 40); await page.mouse.down();
      await page.mouse.move(pad.x + 220, pad.y + 80, { steps: 8 }); await page.mouse.up();
      await expect(page.locator('#addSigBtn')).toHaveText(/^\s*Place on the Page$/, { useInnerText: true });
      await page.click('#addSigBtn');                                                  // the page comes into view; nothing is signed out of sight
      expect(await page.evaluate(() => S.pages[0].overlays.length)).toBe(0);
      await expect(page.locator('#addSigBtn')).toHaveText(/^\s*Embed Signature$/, { useInnerText: true });
      const box = await page.locator('.sig-box').boundingBox(), bar = await page.locator('#previewFooter').boundingBox();
      expect(box.y + box.height).toBeLessThanOrEqual(bar.y);
      await expect(page.locator('#toast')).toBeHidden({ timeout: 500 });               // no notice on top of what is about to be dragged
      expect(await page.evaluate(() => getComputedStyle($('previewCanvas').parentElement, '::before').content)).toBe('"Drag your signature into place"');
      await page.mouse.move(box.x + 20, box.y + 8); await page.mouse.down();
      await page.mouse.move(box.x + 60, box.y - 40, { steps: 5 }); await page.mouse.up();
      await page.click('#addSigBtn');
      await expect(page.locator('#toast')).toContainText('Signature added to page 1');
      const out = await download(page, '#downloadBtn');
      expect((await pageTexts(out))[0]).toContain('deal page 1');
      const o = await page.evaluate(() => S.pages[0].overlays.map(({ type, x, y }) => ({ type, x, y })));
      expect(o.map(s => s.type)).toEqual(['signature']);
      const scale = 842 / await page.evaluate(() => $('previewCanvas').offsetHeight);
      expect(Math.abs(o[0].x - (595 * 0.05 + 40 * scale))).toBeLessThan(6);             // where it was dragged to
      const ink = await renderStats(page, out, [Math.round(o[0].x), Math.round(o[0].y), 178, 84]);
      expect(ink.dark).toBeGreaterThan(0);
    });

    test('the style bar of a text box fits on the screen the first time it opens', async ({ page }) => {
      await reachOpen(page, 'text', await makePdf('bar', 1));
      const layer = await page.locator('#textBoxLayer').boundingBox();
      await page.mouse.click(layer.x + layer.width / 2, layer.y + 200);
      const bar = await page.locator('#tbFloatBar').boundingBox();
      expect(bar.x).toBeGreaterThanOrEqual(4);
      expect(bar.x + bar.width).toBeLessThanOrEqual(page.viewportSize().width - 8);
    });

    test('Watermark from start to finish, from the pinned bar', async ({ page }) => {
      await reachOpen(page, 'watermark', await makePdf('mark', 2));
      await page.fill('#wmText', 'DRAFT ONLY');
      expect(await reachable(page, '#wmBtn')).toBe(true);                               // the bar stays while the field is in use
      await page.click('#wmBtn');
      await expect(page.locator('#toast')).toContainText('Watermark added to 2 pages');
      const texts = await pageTexts(await download(page, '#downloadBtn'));
      expect(texts).toHaveLength(2);
      for (const t of texts) expect(t.match(/DRAFT ONLY/g)).toHaveLength(1);
    });
  });
}

test.describe('touch targets', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('every control in every tool, the home page and the workspace answers 21px from its centre on all sides', async ({ page }) => {
    test.setTimeout(180000);
    await mockServer(page, (route, headers) => route.fulfill({ status: 200, headers, body: '{}' }));
    const all = {}, look = async (name, scope) => { const m = await missedTouches(page, scope); if (m.length) all[name] = m; };
    await look('home', 'body');
    const pdf = await makePdf('touch', 2);
    for (const tool of POLISH_TOOLS) {
      if (REACH_INPUT[tool]) await reachOpen(page, tool, pdf);
      else await page.evaluate(t => showEditor(t), tool);
      if (tool === 'merge') await page.setInputFiles('#mergeInput', [pdf, pdf]);
      if (tool === 'image') await page.setInputFiles('#overlayImageInput', path.join(__dirname, '..', 'icon-192.png'));
      if (tool === 'redact') await page.evaluate(() => { rdCreateBox(.2, .2, .4, .1); rdCreateBox(.2, .6, .4, .1); });
      if (tool === 'text') await page.evaluate(() => { tbCreate(100, 200); });
      await page.waitForTimeout(tool === 'merge' ? 900 : 400);
      await look(tool, 'body');
      if (tool === 'watermark') { await page.click('.tab-btn[data-wtab="image"]'); await look('watermark image', '#panel-watermark'); }
    }
    await page.evaluate(() => { showHome(); wsOpen(); });
    await page.setInputFiles('#wsFileInput', pdf);
    await expect(page.locator('#wsStage')).toBeVisible();
    await expect(page.locator('#loadingOverlay')).toBeHidden();
    await wsTextItem(page, {});
    for (const tool of ['select', 'text', 'image', 'redact', 'sign', 'mark']) {
      await page.evaluate(t => document.querySelector(`[data-ws-tool="${t}"]`).click(), tool);
      await look('workspace ' + tool, '#workspaceScreen');
    }
    for (const id of ['wsSignDialog', 'wsNotice', 'wsReport', 'wsFail', 'wsDialog']) {
      await page.evaluate(i => show($(i)), id);
      await look(id, '#' + id);
      await page.evaluate(i => hide($(i)), id);
    }
    expect(all).toEqual({});
    allowServerOnly();
  });

  test('quick double taps never zoom, pinch still can, and drawing surfaces keep the finger', async ({ page }) => {
    const touch = await page.evaluate(() => Object.fromEntries(['body', '#goHome', '.tool-card', '#wmText', '#wsStage', '#drawingLayer', '#sigCanvas', '#wsSignPad', '#cropLayer']
      .map(s => [s, getComputedStyle(document.querySelector(s)).touchAction])));
    expect(touch).toEqual({ body: 'manipulation', '#goHome': 'manipulation', '.tool-card': 'manipulation', '#wmText': 'manipulation',
      '#wsStage': 'pan-x pan-y', '#drawingLayer': 'none', '#sigCanvas': 'none', '#wsSignPad': 'none', '#cropLayer': 'none' });
    expect(await page.locator('meta[name="viewport"]').getAttribute('content')).not.toMatch(/user-scalable|maximum-scale/);
  });
});

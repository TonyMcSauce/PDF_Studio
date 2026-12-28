// Signature pictures, keeping a PDF for later, and watermarks and page numbers in Edit PDF.
const { test, expect } = require('@playwright/test');
const { PDFDocument, degrees } = require('pdf-lib');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfstudio-f-'));
async function makePdf(name, pages, { size = [595, 842], turn = 0 } = {}) {
  const doc = await PDFDocument.create();
  for (let i = 1; i <= pages; i++) {
    const p = doc.addPage(size); p.setRotation(degrees(turn));
    p.drawText(`${name} page ${i} selectable`, { x: 50, y: size[1] - 62, size: 18 });
  }
  const file = path.join(tmp, `${name}.pdf`);
  fs.writeFileSync(file, await doc.save());
  return file;
}
// Every piece of text on every page: [[{ str, x, y }]], in the page as shown
async function pageWords(file) {
  const pdfjs = require('pdfjs-dist/legacy/build/pdf.js');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(file)) }).promise, out = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const pg = await doc.getPage(i), vp = pg.getViewport({ scale: 1 });
    out.push((await pg.getTextContent()).items.filter(t => t.str.trim()).map(t => { const m = pdfjs.Util.transform(vp.transform, t.transform); return { str: t.str, x: m[4], y: m[5] }; }));
  }
  return out;
}
async function download(page, selector) {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click(selector)]);
  const file = path.join(tmp, `out-${Date.now()}-${dl.suggestedFilename()}`);
  await dl.saveAs(file);
  return file;
}
async function wsWith(page, pdf) {
  await page.click('#openWorkspace');
  await page.setInputFiles('#wsFileInput', pdf);
  await expect(page.locator('#wsPageCanvas')).toHaveAttribute('data-page', '0');
}
async function wsClickPage(page, fx, fy) {
  const b = await page.locator('.ws-page').boundingBox();
  await page.mouse.click(b.x + b.width * fx, b.y + b.height * fy);
}

let errors, external, dialogs;
test.beforeEach(async ({ page }) => {
  errors = []; external = []; dialogs = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => m.type() === 'error' && errors.push(m.text()));
  page.on('request', r => { const u = r.url(); if (!/^(http:\/\/localhost|data:|blob:)/.test(u)) external.push(u); });
  page.on('dialog', d => { dialogs.push(d.type()); return d.accept(); });
  await page.goto('/');
});
test.afterEach(() => {
  expect(errors, 'console errors').toEqual([]);
  expect(external, 'third-party requests').toEqual([]);
});

/* ── A picture of a signature ── */
// A photo of a signed sheet: warm grey paper, darker towards one corner, with grain, and one blue stroke
async function signedPhoto(page, { name = 'signed.jpg', type = 'image/jpeg', ink = '#23408f', width = 1600, height = 1200, clear = false } = {}) {
  const b64 = await page.evaluate(async o => {
    const cv = document.createElement('canvas'); cv.width = o.width; cv.height = o.height; const c = cv.getContext('2d');
    if (!o.clear) {
      const g = c.createLinearGradient(0, 0, o.width, o.height); g.addColorStop(0, '#e9e2d3'); g.addColorStop(1, '#8f8878'); c.fillStyle = g; c.fillRect(0, 0, o.width, o.height);
      const d = c.getImageData(0, 0, o.width, o.height); let r = 7;
      for (let i = 0; i < d.data.length; i += 4) { r = (r * 16807) % 2147483647; const n = (r % 13) - 6; for (let k = 0; k < 3; k++) d.data[i + k] += n; }
      c.putImageData(d, 0, 0);
    }
    if (o.ink) { c.strokeStyle = o.ink; c.lineWidth = 9; c.lineCap = 'round'; c.beginPath(); c.moveTo(600, 640); c.bezierCurveTo(700, 380, 760, 820, 860, 560); c.bezierCurveTo(900, 480, 960, 760, 1100, 600); c.stroke(); }
    const blob = await new Promise(res => cv.toBlob(res, o.type, 0.9)), b = new Uint8Array(await blob.arrayBuffer());
    let s = ''; b.forEach(v => { s += String.fromCharCode(v); }); return btoa(s);
  }, { type, ink, width, height, clear });
  return { name, mimeType: type, buffer: Buffer.from(b64, 'base64') };
}
// What a picture holds: its shape, how much of it is see-through, and the colour of its solid ink
const lookAt = (page, src) => page.evaluate(async s => {
  const im = new Image(); im.src = s; await im.decode();
  const cv = document.createElement('canvas'); cv.width = im.naturalWidth; cv.height = im.naturalHeight; const c = cv.getContext('2d'); c.drawImage(im, 0, 0);
  const d = c.getImageData(0, 0, cv.width, cv.height).data; let clear = 0, solid = 0, sum = [0, 0, 0];
  for (let i = 0; i < d.length; i += 4) { if (d[i + 3] < 10) clear++; else if (d[i + 3] > 250) { solid++; for (let k = 0; k < 3; k++) sum[k] += d[i + k]; } }
  return { w: cv.width, h: cv.height, clear: clear / (d.length / 4), ink: sum.map(v => Math.round(v / Math.max(1, solid))) };
}, src);

test('Edit PDF: a photo of a signature loses its paper and is placed like a drawn one', async ({ page }) => {
  await wsWith(page, await makePdf('pic', 1));
  await page.click('[data-ws-tool="sign"]');
  await wsClickPage(page, 0.3, 0.5);
  await page.click('#wsSignDialog [data-sig-tab="picture"]');
  await expect(page.locator('#wsSignPad')).toBeHidden();
  await expect(page.locator('#wsSignClear')).toBeHidden();
  await page.click('#wsSignUse');
  await expect(page.locator('#toast')).toContainText('Choose a picture of your signature first.');
  await page.setInputFiles('#wsSignDialog [data-sig-file]', await signedPhoto(page));
  await expect(page.locator('#wsSignDialog [data-sig-shown] img')).toBeVisible();
  await page.click('#wsSignUse');
  await expect(page.locator('#wsSignDialog')).toBeHidden();
  const it = await page.evaluate(() => ({ kind: WS.items[0].kind, src: WS.items[0].src, n: WS.items.length }));
  expect([it.kind, it.n]).toEqual(['sign', 1]);
  const seen = await lookAt(page, it.src);
  expect(seen.w).toBeGreaterThan(500); expect(seen.w).toBeLessThan(560);               // trimmed to the stroke: 500 wide plus its ends and a little room
  expect(seen.h).toBeLessThan(330);
  expect(seen.clear).toBeGreaterThan(0.85);
  expect(Math.abs(seen.ink[0] - 0x23) + Math.abs(seen.ink[1] - 0x40) + Math.abs(seen.ink[2] - 0x8f)).toBeLessThan(40);
  await wsClickPage(page, 0.7, 0.3);                                                   // and again, without asking
  await expect(page.locator('#wsSignDialog')).toBeHidden();
  expect(await page.evaluate(() => WS.items.length)).toBe(2);
});

test('Edit PDF: the paper can be kept, and a picture without a background is used as it is', async ({ page }) => {
  await wsWith(page, await makePdf('pic', 1));
  await page.click('[data-ws-tool="sign"]');
  await wsClickPage(page, 0.3, 0.5);
  await page.click('#wsSignDialog [data-sig-tab="picture"]');
  await page.setInputFiles('#wsSignDialog [data-sig-file]', await signedPhoto(page));
  await page.locator('#wsSignDialog [data-sig-paper]').uncheck();
  await page.click('#wsSignUse');
  let seen = await lookAt(page, await page.evaluate(() => WS.items[0].src));
  expect(seen.clear).toBe(0); expect(seen.w / seen.h).toBeCloseTo(4 / 3, 1); expect(seen.w).toBeLessThanOrEqual(1200);

  await page.click('[data-ws-newsig]'); await wsClickPage(page, 0.7, 0.3);
  await expect(page.locator('#wsSignDialog [data-sig-shown]')).toBeHidden();           // the last picture is not left lying around
  await page.setInputFiles('#wsSignDialog [data-sig-file]', await signedPhoto(page, { name: 'cut.png', type: 'image/png', ink: '#ffffff', clear: true }));
  await expect(page.locator('#wsSignDialog [data-sig-shown] img')).toBeVisible();
  await expect(page.locator('#wsSignDialog [data-sig-paper]')).toBeHidden();
  await page.click('#wsSignUse');
  seen = await lookAt(page, await page.evaluate(() => WS.items[1].src));
  expect(seen.ink).toEqual([255, 255, 255]);
});

test('a signature picture: other files are refused, and a blank sheet says so', async ({ page }) => {
  await wsWith(page, await makePdf('pic', 1));
  await page.click('[data-ws-tool="sign"]');
  await wsClickPage(page, 0.3, 0.5);
  await page.click('#wsSignDialog [data-sig-tab="picture"]');
  await page.setInputFiles('#wsSignDialog [data-sig-file]', { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('just some words here') });
  await expect(page.locator('#toast')).toContainText('notes.txt is not a picture.');
  await page.setInputFiles('#wsSignDialog [data-sig-file]', await signedPhoto(page, { ink: null }));
  await expect(page.locator('#toast')).toContainText('could not tell the ink from the paper');
});

test('Sign: a picture goes on the page and into the file at its own shape, and Draw still works', async ({ page }) => {
  await page.click('.tool-card[data-tool="signature"]');
  await page.setInputFiles('#signatureFileInput', await makePdf('tool', 2));
  await expect(page.locator('#previewCanvas')).toBeVisible();
  await page.click('#signatureControls [data-sig-tab="picture"]');
  await expect(page.locator('#addSigBtn')).toBeDisabled();
  await page.setInputFiles('#signatureControls [data-sig-file]', await signedPhoto(page));
  await expect(page.locator('.sig-box img')).toBeVisible();
  await page.click('#addSigBtn');
  await expect(page.locator('#toast')).toContainText('Signature added to page 1');
  const o = await page.evaluate(() => { const o = S.pages[0].overlays[0]; return { box: o.w / o.h, art: o.imgEl.naturalWidth / o.imgEl.naturalHeight }; });
  expect(o.box).toBeCloseTo(o.art, 2);
  await page.click('#signatureControls [data-sig-tab="draw"]');
  await expect(page.locator('.sig-box')).toHaveCount(0);                               // nothing is drawn yet, so nothing waits on the page
  const b = await page.locator('#sigCanvas').boundingBox();
  await page.mouse.move(b.x + 30, b.y + 60); await page.mouse.down(); await page.mouse.move(b.x + 150, b.y + 30, { steps: 5 }); await page.mouse.up();
  await expect(page.locator('.sig-box')).toHaveCount(1);
  await page.click('#signatureControls [data-sig-tab="picture"]');                     // the picture is still there to go back to
  await expect(page.locator('.sig-box')).toHaveCount(1);
  const file = await download(page, '#downloadBtn');
  expect((await PDFDocument.load(fs.readFileSync(file))).getPageCount()).toBe(2);
});

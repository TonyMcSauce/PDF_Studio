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

/* ── Keep for later ── */
const words = (page, i = 0) => page.evaluate(n => WS.items[n] && WS.items[n].text, i);
async function addWords(page, text, fx = 0.3, fy = 0.4) {
  await page.click('[data-ws-tool="text"]');
  await wsClickPage(page, fx, fy);
  await expect(page.locator('.ws-text.sel .ws-txt')).toBeFocused();
  await page.keyboard.type(text);
  await page.click('[data-ws-tool="select"]'); await page.evaluate(() => document.activeElement.blur());
}
const keep = async page => { await page.click('#wsKeep [data-keep="start"]'); await expect(page.locator('#wsKeep h3')).toContainText('Kept for later'); };
const saved = page => expect.poll(() => page.evaluate(() => wsKeepSafe())).toBe(true);
const databases = page => page.evaluate(async () => (await indexedDB.databases()).map(d => d.name));

test('nothing is kept unless it is asked for', async ({ page }) => {
  await wsWith(page, await makePdf('plain', 1));
  await addWords(page, 'Not kept');
  await page.waitForTimeout(700);
  expect(await databases(page)).toEqual([]);
  expect(await page.evaluate(() => unsavedPlaces())).toEqual(['Edit PDF']);
  await page.reload();
  expect(dialogs).toEqual(['beforeunload']);
  await expect(page.locator('#workspaceScreen [data-keep-card]')).toBeHidden();
});

test('a kept PDF comes back with its changes, its page, Undo and Redo, and leaving asks nothing', async ({ page }) => {
  await wsWith(page, await makePdf('contract', 3));
  await addWords(page, 'First words');
  await keep(page);
  await addWords(page, 'Second words', 0.3, 0.5);
  await page.locator('#wsThumbs .ws-thumb').nth(2).click(); await expect(page.locator('#wsPageCanvas')).toHaveAttribute('data-page', '2');
  await addWords(page, 'On page three');
  await page.click('#wsUndo');                                                          // one step waits in Redo
  await saved(page);
  expect(await page.evaluate(() => unsavedPlaces())).toEqual([]);
  await page.reload();
  expect(dialogs).toEqual([]);

  const card = page.locator('#workspaceScreen [data-keep-card]');
  await expect(card).toContainText('contract.pdf'); await expect(card).toContainText('2 changes');
  await card.locator('[data-keep="open"]').click();
  await expect(page.locator('#wsPageCanvas')).toHaveAttribute('data-page', '2');
  expect([await words(page, 0), await words(page, 1)]).toEqual(['First words', 'Second words']);
  await page.click('#wsRedo'); expect(await words(page, 2)).toBe('On page three');
  for (let i = 0; i < 3; i++) await page.click('#wsUndo');
  await expect(page.locator('#wsUndo')).toBeDisabled();
  expect(await page.evaluate(() => WS.items.length)).toBe(0);
  for (let i = 0; i < 3; i++) await page.click('#wsRedo');
  expect(await page.evaluate(() => WS.items.map(i => i.text))).toEqual(['First words', 'Second words', 'On page three']);
  await addWords(page, 'New after coming back', 0.3, 0.5);                              // new changes get numbers of their own
  expect(await page.evaluate(() => new Set(WS.items.map(i => i.id)).size)).toBe(4);
  await page.click('#wsDownload');
  const out = await pageWords(await download(page, '#wsDialogGo'));
  expect(out[0].map(t => t.str).join(' ')).toContain('First words');
  expect(out[2].map(t => t.str).join(' ')).toContain('New after coming back');
});

test('Forget this file removes the PDF and every trace of it, from the panel and from the card', async ({ page }) => {
  await wsWith(page, await makePdf('secret', 1));
  await addWords(page, 'Private');
  await keep(page); await saved(page);
  await page.click('#wsKeep [data-keep="forget"]');
  await expect(page.locator('#toast')).toContainText('secret.pdf is forgotten');
  const left = () => page.evaluate(() => wsKeepTx('readonly', (s, set) => { s.getAllKeys().onsuccess = e => set(e.target.result); }));
  expect(await left()).toEqual([]);
  expect(await words(page)).toBe('Private');                                            // it is still open here
  await addWords(page, 'More', 0.5, 0.5); await page.waitForTimeout(700);
  expect(await left()).toEqual([]);                                                     // and later changes are not saved again

  await keep(page); await saved(page);
  await page.goto('/');
  const card = page.locator('#homeScreen [data-keep-card]');
  await expect(card).toContainText('secret.pdf');
  await card.locator('[data-keep="forget"]').click();
  await expect(card).toBeHidden();
  expect(await left()).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem('pdfstudio-kept'))).toBe(null);
});

test('opening another PDF leaves the kept one alone until the new one takes its place', async ({ page }) => {
  await wsWith(page, await makePdf('older', 1));
  await keep(page);
  await addWords(page, 'Last words');                                                   // changed a moment before leaving
  await page.setInputFiles('#wsFileInput', await makePdf('newer', 1));
  await expect(page.locator('#wsFileName')).toContainText('newer.pdf');
  await expect(page.locator('#wsKeep')).toContainText('You are also keeping older.pdf');
  await addWords(page, 'In the newer one'); await page.waitForTimeout(700);
  await page.click('#homeBtn');
  const card = page.locator('#homeScreen [data-keep-card]');
  await expect(card).toContainText('older.pdf'); await expect(card).toContainText('1 change');
  await card.locator('[data-keep="open"]').click();
  await expect(card.locator('[data-keep="open"]')).toHaveText('Close newer.pdf without saving?');
  await card.locator('[data-keep="open"]').click();
  await expect(page.locator('#wsFileName')).toContainText('older.pdf');
  await expect.poll(() => words(page)).toBe('Last words');
  await page.setInputFiles('#wsFileInput', await makePdf('newer', 1));
  await expect(page.locator('#wsFileName')).toContainText('newer.pdf');
  await page.click('#wsKeep [data-keep="start"]');
  await expect(page.locator('#wsKeep h3')).toContainText('Kept for later');
  await page.reload();
  await expect(page.locator('#workspaceScreen [data-keep-card]')).toContainText('newer.pdf');
});

test('two tabs never save over each other: the older one stops and says so', async ({ page, context }) => {
  await wsWith(page, await makePdf('shared', 1));
  await addWords(page, 'From the first tab');
  await keep(page); await saved(page);
  const other = await context.newPage();
  await other.goto('/#edit');
  await other.locator('#workspaceScreen [data-keep="open"]').click();
  await expect.poll(() => words(other)).toBe('From the first tab');
  await addWords(page, 'Too late', 0.5, 0.5);
  await expect(page.locator('#wsKeep')).toContainText('no longer kept');
  expect(await page.evaluate(() => unsavedPlaces())).toEqual(['Edit PDF']);             // so leaving asks again
  await addWords(other, 'From the second tab', 0.5, 0.5); await saved(other);
  await other.reload();
  await other.locator('#workspaceScreen [data-keep="open"]').click();
  await expect.poll(() => other.evaluate(() => WS.items.map(i => i.text))).toEqual(['From the first tab', 'From the second tab']);
  await other.close();
});

test('when the browser refuses to keep a file, the work stays open and it says so', async ({ page }) => {
  await wsWith(page, await makePdf('full', 1));
  await addWords(page, 'Still here');
  await page.evaluate(() => { IDBObjectStore.prototype.put = () => { throw new DOMException('no room', 'QuotaExceededError'); }; });
  await page.click('#wsKeep [data-keep="start"]');
  await expect(page.locator('#toast')).toContainText('could not keep this PDF');
  await expect(page.locator('#wsKeep h3')).toContainText('Keep for later');
  expect(await words(page)).toBe('Still here');
  expect(await page.evaluate(() => unsavedPlaces())).toEqual(['Edit PDF']);
});

/* ── Watermark and page numbers in Edit PDF ── */
const wholeText = (page, kind) => page.evaluate(k => { const t = document.querySelector(`.ws-${k} text`); return t && { str: t.textContent, x: +t.getAttribute('x'), y: +t.getAttribute('y') }; }, kind);

test('Edit PDF: watermark and page numbers share the list, Undo and one download with everything else', async ({ page }) => {
  await wsWith(page, await makePdf('whole', 3));
  await addWords(page, 'A note');
  await page.click('[data-ws-tool="watermark"]');
  await page.fill('[data-whole="text"]', 'DRAFT COPY');
  await page.click('[data-whole-add]');
  await expect(page.locator('#toast')).toContainText('added to 3 pages');
  await page.click('[data-ws-tool="numbers"]');
  await page.selectOption('[data-whole="on"]', 'rest'); await page.selectOption('[data-whole="fmt"]', 'of');
  await page.click('[data-whole-add]');
  await expect(page.locator('#wsCount')).toHaveText('3');
  await expect(page.locator('#wsChanges')).toContainText('Every page'); await expect(page.locator('#wsChanges')).toContainText('All but the first');
  await expect(page.locator('#wsThumbs .ws-flag.on')).toHaveCount(1);                   // the small numbers count what is on that page alone
  expect(await wholeText(page, 'numbers')).toBe(null);
  await page.locator('#wsThumbs .ws-thumb').nth(1).click(); await expect(page.locator('#wsPageCanvas')).toHaveAttribute('data-page', '1');
  const mark = await wholeText(page, 'watermark'), num = await wholeText(page, 'numbers');
  expect([mark.str, num.str]).toEqual(['DRAFT COPY', '2 of 3']);
  await page.click('#wsUndo'); await expect(page.locator('#wsCount')).toHaveText('2'); await page.click('#wsRedo');
  await page.click('#wsDownload');
  await expect(page.locator('#wsDialogSub')).toContainText('3 changes across 3 pages');
  await expect(page.locator('#wsDialogNote')).toContainText('Nothing is uploaded');
  const out = await pageWords(await download(page, '#wsDialogGo')), all = i => out[i].map(t => t.str).join('|');
  expect(all(0)).toContain('A note'); expect(all(0)).not.toContain('of 3');
  for (const i of [0, 1, 2]) expect(all(i)).toContain('DRAFT COPY');
  expect(all(2)).toContain('3 of 3');
  const placed = out[1].find(t => t.str === '2 of 3');                                  // where the screen showed it
  expect(Math.abs(placed.y - num.y)).toBeLessThan(0.5);
  expect(placed.x).toBeLessThan(num.x); expect(placed.x).toBeGreaterThan(num.x - 30);
});

test('Edit PDF: the watermark is dragged, tapped and nudged into place, and each choice shows at once', async ({ page }) => {
  await wsWith(page, await makePdf('move', 1));
  await page.click('[data-ws-tool="watermark"]');
  await wsClickPage(page, 0.4, 0.3);                                                    // a tap on the page adds it right there
  const at = () => page.evaluate(() => { const i = WS.items[0]; return [i.x, i.y]; }), steps = () => page.evaluate(() => WS.undo.length);
  expect((await at())[0]).toBeCloseTo(0.4, 2); expect((await at())[1]).toBeCloseTo(0.3, 2);
  const b = await page.locator('.ws-page').boundingBox();
  await page.mouse.move(b.x + b.width * 0.4, b.y + b.height * 0.3); await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.5, b.y + b.height * 0.4, { steps: 5 }); await page.mouse.up();
  expect((await at())[0]).toBeCloseTo(0.5, 1); expect((await at())[1]).toBeCloseTo(0.4, 1); expect(await steps()).toBe(2);
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
  expect(await steps()).toBe(3);
  await page.locator('[data-whole="text"]').click(); await page.keyboard.press('End'); await page.keyboard.type(' NOW', { delay: 20 });
  expect((await wholeText(page, 'watermark')).str).toBe('CONFIDENTIAL NOW'); expect(await steps()).toBe(4);
  await expect(page.locator('[data-whole="text"]')).toBeFocused();
  await page.click('[data-whole-step="angle:15"]'); await expect(page.locator('[data-whole="angle"]')).toHaveValue('-30');
  await page.fill('[data-whole="size"]', '9999'); await page.locator('[data-whole="size"]').blur();
  await expect(page.locator('[data-whole="size"]')).toHaveValue('300');
  await page.fill('[data-whole="text"]', ''); await page.locator('[data-whole="text"]').blur();
  await expect(page.locator('[data-whole="text"]')).toHaveValue('CONFIDENTIAL NOW');
  await page.click('[data-whole-remove]'); await expect(page.locator('.ws-watermark')).toHaveCount(0);
  await page.click('#wsUndo'); await expect(page.locator('.ws-watermark')).toHaveCount(1);
});

test('Edit PDF: a watermark never blocks the other tools, and its row in Changes opens its panel', async ({ page }) => {
  await wsWith(page, await makePdf('under', 2));
  await page.click('[data-ws-tool="watermark"]'); await page.click('[data-whole-add]');
  await addWords(page, 'Under it', 0.5, 0.45);
  await page.locator('#wsThumbs .ws-thumb').nth(1).click(); await expect(page.locator('#wsPageCanvas')).toHaveAttribute('data-page', '1');
  await page.locator('.ws-row', { hasText: 'Watermark' }).click();
  await expect(page.locator('[data-ws-tool="watermark"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#wsPageCanvas')).toHaveAttribute('data-page', '1');
  await expect(page.locator('[data-whole-remove]')).toBeVisible();
  await page.click('[data-ws-tool="numbers"]'); await page.click('[data-whole-add]');
  await page.click('[data-ws-tool="watermark"]'); await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press('Delete');                                                  // takes away the one whose panel is open
  expect(await page.evaluate(() => WS.items.map(i => i.kind))).toEqual(['text', 'numbers']);
  await page.click('[data-ws-tool="select"]'); await page.keyboard.press('Delete');
  expect(await page.evaluate(() => WS.items.length)).toBe(2);
});

test('Edit PDF: on a turned page the numbers and watermark read the right way up, and both come back when kept', async ({ page }) => {
  await wsWith(page, await makePdf('turned', 2, { turn: 90 }));
  await page.click('[data-ws-tool="watermark"]'); await page.click('[data-whole-add]');
  await page.click('[data-ws-tool="numbers"]'); await page.selectOption('[data-whole="pos"]', 'top-right'); await page.click('[data-whole-add]');
  const num = await wholeText(page, 'numbers');
  await keep(page); await saved(page); await page.reload();
  await page.locator('#workspaceScreen [data-keep="open"]').click();
  await expect(page.locator('.ws-numbers text')).toHaveText('1');
  await page.click('#wsDownload');
  const out = await pageWords(await download(page, '#wsDialogGo')), one = out[0].find(t => t.str === '1');
  expect(Math.abs(one.y - num.y)).toBeLessThan(0.5); expect(num.x).toBe(842 - 20); expect(one.x).toBeGreaterThan(842 - 40);
  expect(out[1].map(t => t.str).join('|')).toContain('CONFIDENTIAL');
});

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
  await expect(page.locator('#shAsk')).toContainText('2 changes you kept'); await page.click('#shAskNo'); await expect(card).toBeVisible();
  await card.locator('[data-keep="forget"]').click(); await page.click('#shAskMain');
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
  await expect(page.locator('#shAskTitle')).toHaveText('newer.pdf is still open');
  await page.click('#shAskOther');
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
  await expect(page.locator('#wsKeep [data-keep="start"]')).toHaveText('Keep this one instead');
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

const inStore = page => page.evaluate(() => wsKeepTx('readonly', (s, set) => { s.get('state').onsuccess = e => { const st = e.target.result; s.get('meta').onsuccess = m => set(m.target.result ? [m.target.result.name, ...st.items.map(i => i.text)] : []); }; }));

test('Keep and Forget never touch a PDF another tab kept meanwhile', async ({ page, context }) => {
  const other = await context.newPage(); await other.goto('/');
  await wsWith(other, await makePdf('mine', 1));
  await wsWith(page, await makePdf('theirs', 1));
  await addWords(page, 'Hours of work'); await keep(page); await saved(page);
  await expect(other.locator('#wsKeep')).toContainText('You are also keeping theirs.pdf');       // it hears of it at once
  await other.evaluate(() => { WSK.meta = null; wsRenderKeep(); });                     // and even if it had not
  await other.click('#wsKeep [data-keep="start"]');
  await expect(other.locator('#toast')).toContainText('already keeping theirs.pdf');
  expect(await inStore(page)).toEqual(['theirs.pdf', 'Hours of work']);
  await other.evaluate(() => { WSK.meta = { ...WSK.meta, owner: 'old', name: 'old.pdf' }; return wsKeepForget(); });
  await expect(other.locator('#toast')).toContainText('nothing was removed yet');
  expect(await inStore(page)).toEqual(['theirs.pdf', 'Hours of work']);
  await other.close();
});

test('when another tab forgets the PDF, this one says so and leaving asks again', async ({ page, context }) => {
  await wsWith(page, await makePdf('gone', 1));
  await addWords(page, 'Work'); await keep(page); await saved(page);
  const other = await context.newPage(); await other.goto('/');
  await other.locator('#homeScreen [data-keep="forget"]').click(); await other.click('#shAskMain');
  await expect(page.locator('#wsKeep')).toContainText('no longer kept');
  expect(await page.evaluate(() => unsavedPlaces())).toEqual(['Edit PDF']);
  await other.close(); await page.reload();
  expect(dialogs).toEqual(['beforeunload']);
});

test('an empty box is not a change when coming back, and Redo still knows its words', async ({ page }) => {
  await wsWith(page, await makePdf('redo', 1));
  await addWords(page, 'Word'); await page.click('#wsUndo');
  await keep(page);
  await page.click('[data-ws-tool="text"]'); await wsClickPage(page, 0.3, 0.45);
  await expect(page.locator('.ws-text')).toHaveCount(1); await saved(page);
  expect(await page.evaluate(() => WSK.meta.changes)).toBe(0);
  await page.evaluate(() => { LEAVE.agreed = true; }); await page.reload();
  await page.locator('#workspaceScreen [data-keep="open"]').click();
  await expect(page.locator('#wsRedo')).toBeEnabled(); expect(await page.evaluate(() => WS.items.length)).toBe(0);
  await page.click('#wsRedo'); expect(await words(page)).toBe('Word');
});

test('Keep by keyboard: focus stays in the panel, away from Forget', async ({ page }) => {
  await wsWith(page, await makePdf('keys', 1));
  await page.focus('#wsKeep [data-keep="start"]'); await page.keyboard.press('Enter');
  await expect(page.locator('#wsKeep h3')).toContainText('Kept for later'); await expect(page.locator('#wsKeep h3')).toBeFocused();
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

test('Edit PDF: a half typed number stays with its own item, and Undo after typing undoes', async ({ page }) => {
  await wsWith(page, await makePdf('typed', 1));
  await page.click('[data-ws-tool="numbers"]'); await page.click('[data-whole-add]');
  await page.click('[data-ws-tool="watermark"]'); await page.click('[data-whole-add]');
  const sizes = () => page.evaluate(() => WS.items.map(i => i.size));
  await page.fill('[data-whole="size"]', '100'); await page.click('#wsUndo');
  expect(await sizes()).toEqual([12, 60]); await expect(page.locator('#wsRedo')).toBeEnabled();
  await page.fill('[data-whole="size"]', '90'); await page.locator('.ws-row', { hasText: 'Page numbers' }).click();
  expect(await sizes()).toEqual([12, 90]); await expect(page.locator('[data-whole="size"]')).toHaveValue('12');
  await page.fill('[data-whole="start"]', '7');
  await expect(page.locator('[data-whole="fmt"] option').nth(1)).toHaveText('Page 7');
  await page.focus('[data-whole="pos"]'); await page.keyboard.press('T');
  await expect(page.locator('[data-whole="pos"]')).toBeFocused();
  await page.click('[data-ws-tool="watermark"]'); await page.fill('[data-whole="text"]', '');
  expect(await page.evaluate(() => WS.items[1].text)).toBe('CONFIDENTIAL');              // never an empty one in the list
  await page.focus('[data-whole="opacity"]'); await page.keyboard.press('ArrowRight');
  const before = await page.evaluate(() => WS.items[1].opacity); await page.keyboard.press('Control+z');
  expect(await page.evaluate(() => WS.items[1].opacity)).toBe(before - 1);
  await page.locator('.ws-watermark text').focus(); await page.evaluate(() => { WS.tool = 'numbers'; });
  await page.keyboard.press('ArrowRight'); expect(await page.evaluate(() => WS.items[1].x)).toBe(0.5);
});

test('Edit PDF: words added over a picture are over it in the file too, spaced as on screen', async ({ page }) => {
  await wsWith(page, await makePdf('order', 2));
  await page.click('[data-ws-tool="watermark"]'); await page.fill('[data-whole="text"]', 'AVATAR  AV'); await page.fill('[data-whole="size"]', '80'); await page.fill('[data-whole="angle"]', '0');
  await page.click('[data-whole-add]');
  const drawn = await page.evaluate(async () => {
    const cv = document.createElement('canvas'); cv.width = cv.height = 20; cv.getContext('2d').fillRect(0, 0, 20, 20);
    const src = cv.toDataURL('image/png'), w = WS.items.pop();
    WS.items.push({ id: 900, kind: 'image', page: 0, x: 0.2, y: 0.4, w: 0.6, h: 0.2, src, label: 'Picture' }, { ...w, color: '#c0262d', opacity: 100 });
    wsRenderLayer(); await wsGoto(1); await wsGoto(0);
    return [...document.querySelectorAll('#wsLayer > .ws-obj')].map(e => +e.dataset.id === 900 ? 'picture' : 'words');
  });
  expect(drawn).toEqual(['picture', 'words']);
  const width = await page.evaluate(() => document.querySelector('.ws-watermark text').getComputedTextLength());
  await page.click('#wsDownload');
  const f = await download(page, '#wsDialogGo'), word = (await pageWords(f))[0].filter(t => /[AV]/.test(t.str));
  const from = Math.min(...word.map(t => t.x)); expect(Math.abs(from - (595 - width) / 2)).toBeLessThan(1);
  const seen = await page.evaluate(async b64 => {
    const doc = await pdfjsLib.getDocument({ data: Uint8Array.from(atob(b64), c => c.charCodeAt(0)) }).promise, pg = await doc.getPage(1), vp = pg.getViewport({ scale: 1 });
    const cv = document.createElement('canvas'); cv.width = vp.width; cv.height = vp.height; const ctx = cv.getContext('2d');
    await pg.render({ canvasContext: ctx, viewport: vp }).promise;
    const d = ctx.getImageData(130, 380, 330, 80).data; let red = 0, black = 0;
    for (let i = 0; i < d.length; i += 4) { if (d[i] > 150 && d[i + 1] < 80) red++; else if (d[i] < 30) black++; }
    return { red, black };
  }, require('fs').readFileSync(f).toString('base64'));
  expect(seen.red).toBeGreaterThan(1000); expect(seen.black).toBeGreaterThan(1000);
});

test('signature picture: the desk, see-through corners and grain are not ink', async ({ page }) => {
  await page.goto('/');
  const got = await page.evaluate(async () => {
    const make = (w, h, draw) => { const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const c = cv.getContext('2d'); draw(c); return cv; };
    const sign = (c, x, y, col) => { c.strokeStyle = col; c.lineWidth = 8; c.lineCap = 'round'; c.beginPath(); c.moveTo(x, y); c.bezierCurveTo(x + 80, y - 160, x + 120, y + 160, x + 300, y); c.stroke(); };
    const read = async cv => { const b = await new Promise(r => cv.toBlob(r, 'image/png')), p = await sigReadPicture(new File([b], 'a.png', { type: 'image/png' })); if (!p.cut) return null; const t = sigTrim(p.cut); return [t.width, t.height, p.ready]; };
    return {
      desk: await read(make(1600, 1200, c => { c.fillStyle = '#5a3d28'; c.fillRect(0, 0, 1600, 1200); c.fillStyle = '#f2efe8'; c.fillRect(230, 170, 1130, 850); sign(c, 600, 600, '#1d3d8f'); })),
      corners: await read(make(800, 400, c => { c.fillStyle = '#fff'; c.beginPath(); c.roundRect(0, 0, 800, 400, 40); c.fill(); sign(c, 250, 200, '#1d3d8f'); })),
      grain: await read(make(800, 600, c => { const im = c.createImageData(800, 600); let s = 7; for (let i = 0; i < im.data.length; i += 4) { s = (s * 16807) % 2147483647; const v = 30 + (s % 60); im.data[i] = im.data[i + 1] = im.data[i + 2] = v; im.data[i + 3] = 255; } c.putImageData(im, 0, 0); })),
    };
  });
  for (const k of ['desk', 'corners']) { expect(got[k][0]).toBeLessThan(360); expect(got[k][1]).toBeLessThan(200); expect(got[k][2]).toBe(false); }
  expect(got.grain).toBe(null);
});

test('Edit PDF: on a phone held sideways the signature buttons can be reached', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 340 });
  await wsWith(page, await makePdf('side', 1));
  await page.evaluate(() => wsOpenSign());
  await page.locator('#wsSignUse').scrollIntoViewIfNeeded(); await expect(page.locator('#wsSignUse')).toBeInViewport({ ratio: 1 });
});

test('signature picture: the box stays where it was put, and a slow picture is waited for', async ({ page }) => {
  await page.goto('/');
  await page.click('.tool-card[data-tool="signature"]');
  await page.setInputFiles('#signatureFileInput', await makePdf('stay', 1));
  await expect(page.locator('#signatureControls')).toBeVisible();
  const file = await signedPhoto(page);
  await page.click('#signatureControls [data-sig-tab="picture"]');
  await page.setInputFiles('#signatureControls [data-sig-file]', file);
  await expect(page.locator('.sig-box')).toBeVisible();
  await page.evaluate(() => { SIG.boxEl.style.left = '120px'; SIG.boxEl.style.top = '90px'; });
  const at = () => page.evaluate(() => [SIG.boxEl.style.left, SIG.boxEl.style.top]);
  await page.locator('#signatureControls [data-sig-paper]').uncheck(); expect(await at()).toEqual(['120px', '90px']);
  await page.click('#signatureControls [data-sig-tab="picture"]'); expect(await at()).toEqual(['120px', '90px']);
  await page.evaluate(() => { const read = IK.decode; window.go = null; IK.decode = async (...a) => { await new Promise(r => { window.go = r; }); return read(...a); }; });
  await page.setInputFiles('#signatureControls [data-sig-file]', file);
  await expect(page.locator('#signatureControls [data-sig-choose]')).toContainText('Opening the picture');
  await page.click('#addSigBtn'); await expect(page.locator('#toast')).toContainText('still opening');
  await page.waitForFunction(() => window.go); await page.evaluate(() => window.go());
  await expect(page.locator('#signatureControls [data-sig-choose]')).toContainText('Choose another picture');
  expect(await at()).toEqual(['120px', '90px']);
});

test('Edit PDF: a second finger turns a watermark drag into a pinch, and it stays put', async ({ page }) => {
  await wsWith(page, await makePdf('pinch', 1));
  await page.click('[data-ws-tool="watermark"]'); await page.click('[data-whole-add]');
  const after = await page.evaluate(() => {
    const t = document.querySelector('.ws-watermark text'), go = (k, el, o) => el.dispatchEvent(new PointerEvent(k, { bubbles: true, cancelable: true, pointerType: 'touch', ...o }));
    t.setPointerCapture = () => {};
    const start = t.getAttribute('x');
    go('pointerdown', t, { pointerId: 5, isPrimary: true, clientX: 300, clientY: 300 }); go('pointermove', t, { pointerId: 5, isPrimary: true, clientX: 360, clientY: 300 });
    const moved = t.getAttribute('x');
    go('pointerdown', document.body, { pointerId: 6, isPrimary: false, clientX: 500, clientY: 300 });
    go('pointermove', t, { pointerId: 5, isPrimary: true, clientX: 400, clientY: 300 }); go('pointerup', t, { pointerId: 5, isPrimary: true, clientX: 400, clientY: 300 });
    return { moved: moved !== start, back: t.getAttribute('x') === start, x: WS.items[0].x, undo: WS.undo.length };
  });
  expect(after).toEqual({ moved: true, back: true, x: 0.5, undo: 1 });
});

test('signature picture: the shadow of a hand or phone is not ink, and the strokes under it stay', async ({ page }) => {
  await page.goto('/');
  const got = await page.evaluate(async () => {
    const W = 1600, H = 1200, out = {};
    const stroke = (c, col, lw) => { c.strokeStyle = c.fillStyle = col; c.lineWidth = lw; c.lineCap = 'round'; c.beginPath(); c.moveTo(500, 640); c.bezierCurveTo(620, 380, 700, 830, 830, 560); c.bezierCurveTo(880, 480, 950, 760, 1100, 600); c.stroke(); c.beginPath(); c.arc(960, 470, lw * 0.8, 0, 7); c.fill(); };
    const make = (ink, lw, blur, deep, shade) => {
      const cv = document.createElement('canvas'); cv.width = W; cv.height = H; const c = cv.getContext('2d');
      const g = c.createLinearGradient(0, 0, W, H); g.addColorStop(0, '#efe9dd'); g.addColorStop(1, '#bdb6a6'); c.fillStyle = g; c.fillRect(0, 0, W, H);
      if (ink) stroke(c, ink, lw);
      const l = document.createElement('canvas'); l.width = W; l.height = H; const lc = l.getContext('2d'); lc.fillStyle = '#08080c'; shade(lc);
      c.save(); if (blur) c.filter = `blur(${blur}px)`; c.globalAlpha = deep; c.drawImage(l, 0, 0); c.restore();
      const d = c.getImageData(0, 0, W, H); let r = 7; for (let i = 0; i < d.data.length; i += 4) { r = (r * 16807) % 2147483647; for (let k = 0; k < 3; k++) d.data[i + k] += (r % 13) - 6; } c.putImageData(d, 0, 0); return cv;
    };
    const phone = c => c.fillRect(420, 250, 420, 700), hand = c => { c.beginPath(); c.ellipse(1250, 1000, 500, 480, 0, 0, 7); c.fill(); };
    for (const [name, ink, lw, blur, deep, shade] of [['pen', '#23408f', 8, 6, 0.45, phone], ['pencil', '#8d8a86', 6, 20, 0.5, hand], ['marker', '#3f6fd0', 50, 12, 0.4, hand], ['hard', '#15151a', 8, 0, 0.35, phone], ['blank', null, 0, 6, 0.45, phone]]) {
      const cut = sigCutOut(make(ink, lw, blur, deep, shade)); if (!cut) { out[name] = null; continue; }
      const t = document.createElement('canvas'); t.width = W; t.height = H; stroke(t.getContext('2d'), '#000', lw);
      const want = t.getContext('2d').getImageData(0, 0, W, H).data, a = cut.getContext('2d').getImageData(0, 0, W, H).data; let hit = 0, all = 0, extra = 0;
      for (let i = 3; i < a.length; i += 4) { if (want[i] > 200) { all++; if (a[i] > 100) hit++; } else if (!want[i] && a[i] > 25) extra++; }
      out[name] = { kept: hit / all, extra };
    }
    return out;
  });
  expect(got.blank).toBe(null);
  for (const k of ['pen', 'pencil', 'marker', 'hard']) { expect(got[k].kept, k).toBeGreaterThan(0.97); expect(got[k].extra, k).toBeLessThan(250); }
});

/* ── The bar at the foot of the screen on a phone ── */
test.describe('Edit PDF on a phone', () => {
  test.use({ viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true });
  const spot = (page, sel) => page.locator(sel).boundingBox();
  const drag = (page, by, slow) => page.evaluate(async ({ by, slow }) => {
    const dock = document.getElementById('wsDock'), r = dock.getBoundingClientRect(), t = dock.querySelector('[data-ws-tab="changes"]'); let y = r.top + 20;
    const go = k => t.dispatchEvent(new PointerEvent(k, { bubbles: true, cancelable: true, pointerId: 7, isPrimary: true, button: 0, pointerType: 'touch', clientX: 150, clientY: y }));
    dock.setPointerCapture = () => {};
    go('pointerdown'); for (let i = 0; i < 10; i++) { y -= by / 10; await new Promise(f => setTimeout(f, slow)); go('pointermove'); }
    if (slow > 30) { for (let i = 0; i < 8; i++) { await new Promise(f => setTimeout(f, 30)); go('pointermove'); } }
    go('pointerup'); t.click();                                                         // a browser may send a click after a drag: it must not count
  }, { by, slow });

  test('the page scrolls by itself, and every panel opens from the bar with the page still in view', async ({ page }) => {
    await wsWith(page, await makePdf('bar', 3));
    const bar = await spot(page, '#wsDock'); expect(bar.y + bar.height).toBeGreaterThan(660);
    expect(await page.evaluate(() => { const s = $('workspaceScreen'); return s.scrollHeight <= s.clientHeight + 1; })).toBe(true);      // nothing lives below the page any more
    expect(await page.evaluate(() => { const s = $('wsStage'); s.scrollTop = 9999; const b = $('wsPageCanvas').getBoundingClientRect().bottom; return b <= $('wsDock').getBoundingClientRect().top; })).toBe(true);
    await expect(page.locator('#wsInspector')).toBeHidden();
    await page.tap('[data-ws-tab="changes"]'); await expect(page.locator('#wsChanges')).toBeVisible(); await expect(page.locator('#wsInspector')).toBeHidden();
    await page.tap('[data-ws-tab="keep"]'); await expect(page.locator('#wsKeep')).toBeVisible(); await expect(page.locator('#wsChanges')).toBeHidden();
    expect((await spot(page, '#wsStage')).height).toBeGreaterThan(100);
    await page.tap('[data-ws-tab="keep"]'); await expect(page.locator('#wsKeep')).toBeHidden();
    const sizes = await page.locator('#wsDock button').evaluateAll(b => b.map(x => x.getBoundingClientRect()).map(r => Math.min(r.width, r.height)));
    expect(sizes.length).toBe(6); expect(Math.min(...sizes)).toBeGreaterThanOrEqual(44);
  });

  test('Pages moves through the PDF, and Undo and Redo are in the bar', async ({ page }) => {
    await wsWith(page, await makePdf('many', 4));
    await page.tap('[data-ws-tab="pages"]'); await page.locator('#wsThumbs .ws-thumb').nth(2).tap();
    await expect(page.locator('#wsPageCanvas')).toHaveAttribute('data-page', '2'); await expect(page.locator('#wsTabPage')).toHaveText('3 of 4');
    await page.tap('[data-ws-tool="watermark"]');                                       // opens its own choices
    await page.tap('[data-whole-add]'); await expect(page.locator('#wsTabCount')).toHaveText('1');
    await expect(page.locator('[data-whole="text"]')).toBeInViewport();                 // back at the top of them
    await expect.poll(() => page.evaluate(() => { const m = document.querySelector('.ws-watermark text').getBoundingClientRect(), s = $('wsStage').getBoundingClientRect(), y = m.top + m.height / 2; return y > s.top && y < s.bottom; })).toBe(true);
    await page.tap('#wsDock #wsUndo'); await expect(page.locator('#wsTabCount')).toBeHidden();
    await page.tap('#wsDock #wsRedo'); await expect(page.locator('#wsTabCount')).toHaveText('1');
    await page.tap('[data-ws-tool="text"]'); await expect(page.locator('#wsInspector')).toBeHidden();      // out of the way: this one is used on the page
  });

  test('the bar is pulled up and down, and a change picked from the list is shown above it', async ({ page }) => {
    await wsWith(page, await makePdf('pull', 1));
    await page.evaluate(() => { for (let i = 0; i < 9; i++) wsAdd({ kind: 'redact', page: 0, x: 0.1, y: 0.1 * i + 0.05, w: 0.3, h: 0.03, label: `Box ${i}` }); wsChanged(); });
    const size = () => page.evaluate(() => WSD.size);
    await drag(page, 120, 5); expect(await size()).toBe('half');
    await drag(page, -200, 5); expect(await size()).toBe('shut');
    await page.waitForTimeout(100); await page.tap('[data-ws-tab="changes"]'); await page.waitForTimeout(300);
    await drag(page, 200, 5); expect(await size()).toBe('tall'); await page.waitForTimeout(300);
    await drag(page, -150, 40); expect(['half', 'shut']).toContain(await size());
    await page.evaluate(() => wsDockOpen('half', 'changes')); await page.waitForTimeout(300);
    await page.locator('.ws-row', { hasText: 'Box 8' }).tap();
    await expect.poll(() => page.evaluate(() => { const b = wsObjEl(WS.selId).getBoundingClientRect(), s = $('wsStage').getBoundingClientRect(); return b.top >= s.top && b.bottom <= s.bottom; })).toBe(true);
  });

  test('turned sideways the panels stand beside the page, and on a wide screen all is as before', async ({ page }) => {
    await wsWith(page, await makePdf('turn', 2));
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(page.locator('#wsInspector')).toBeVisible();
    const side = await spot(page, '#wsSide'), stage = await spot(page, '#wsStage'); expect(side.x).toBeGreaterThanOrEqual(stage.x + stage.width - 1);
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.locator('#wsDock')).toBeHidden(); await expect(page.locator('.ws-bar #wsUndo')).toBeVisible();
    for (const s of ['#wsInspector', '#wsChanges', '#wsKeep', '#wsThumbs']) await expect(page.locator(s)).toBeVisible();
  });
});

/* ── Menus and questions in the app's own look (js/sheet.js) ── */
test('no script opens the browser\'s own alert, confirm or prompt box, and no id is used twice', async ({ page }) => {
  const dir = path.join(__dirname, '..', 'js');
  for (const f of fs.readdirSync(dir)) expect(fs.readFileSync(path.join(dir, f), 'utf8'), f).not.toMatch(/(^|[^\w.])(window\.)?(alert|confirm|prompt)\(/m);
  await page.goto('/');
  expect(await page.evaluate(() => { const ids = [...document.querySelectorAll('[id]')].map(e => e.id); return ids.filter((x, i) => ids.indexOf(x) !== i); })).toEqual([]);
});

test('with a mouse or the keyboard a dropdown opens our list beside it, and choosing changes the page', async ({ page }) => {
  await wsWith(page, await makePdf('list', 2));
  await page.click('[data-ws-tool="numbers"]'); await page.click('[data-whole-add]');
  const sel = page.locator('select[data-whole="pos"]'), list = page.locator('#shList');
  await sel.click(); await expect(list).toBeVisible(); await expect(page.locator('#shListBox .sh-opt')).toHaveCount(await sel.locator('option').count());
  const card = await list.locator('.ws-modal').boundingBox(); expect(card.x).toBeGreaterThanOrEqual(0); expect(card.x + card.width).toBeLessThanOrEqual(page.viewportSize().width); expect(card.y + card.height).toBeLessThanOrEqual(page.viewportSize().height);
  await page.locator('#shListBox .sh-opt').first().click(); await expect(list).toBeHidden();
  const first = await sel.locator('option').first().getAttribute('value');
  expect(await page.evaluate(() => wsWhole('numbers').pos)).toBe(first);
  await expect(sel).toBeFocused();
  await page.keyboard.press('Space'); await expect(list).toBeVisible();
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); await expect(list).toBeHidden();
  expect(await page.evaluate(() => wsWhole('numbers').pos)).toBe(await sel.locator('option').nth(1).getAttribute('value'));
  await sel.click(); await page.keyboard.press('End'); await page.keyboard.press('Escape');                 // leaving changes nothing
  await expect(list).toBeHidden(); expect(await sel.inputValue()).toBe(await sel.locator('option').nth(1).getAttribute('value'));
});

test('choosing a font for a text box that is being typed in keeps the box, even while it is empty', async ({ page }) => {
  await wsWith(page, await makePdf('face', 1));
  await page.click('[data-ws-tool="text"]'); await page.locator('#wsStage .ws-page').click({ position: { x: 200, y: 300 } });
  await expect(page.locator('.ws-text .ws-txt')).toBeFocused();
  await page.locator('select[data-ws-k="font"]').click(); await page.locator('.sh-opt', { hasText: 'Courier New' }).click();
  await page.keyboard.type('Typed after'); await page.keyboard.press('Escape');
  expect(await page.evaluate(() => WS.items.map(i => [i.text, i.spec.font]))).toEqual([['Typed after', 'Courier New']]);
});

test('the font list of the floating bar in Add text changes the selected box', async ({ page }) => {
  await page.goto('/'); await page.evaluate(() => showEditor('text'));
  await page.setInputFiles('#textFileInput', await makePdf('bar', 1)); await expect(page.locator('#toast')).toContainText('Loaded');
  await page.evaluate(() => { if (!TB.active) tbEnter(); tbSelect(tbCreate(80, 120).id); });
  await page.locator('#tbFloatFont').click(); await page.locator('.sh-opt', { hasText: 'Georgia' }).click();
  expect(await page.evaluate(() => TB.boxes[0].contentEl.style.fontFamily)).toContain('Georgia');
});

test.describe('menus on a phone', () => {
  test.use({ viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true });
  const pull = async (page, id, by, step, moves = 6) => {
    const g = await page.locator(`${id} .sh-grab`).boundingBox(), x = g.x + g.width / 2, y = g.y + 12;
    await page.mouse.move(x, y); await page.mouse.down();
    for (let i = 1; i <= moves; i++) { await page.mouse.move(x, y + by * i / moves); if (step) await page.waitForTimeout(step); }
    await page.mouse.up(); await page.waitForTimeout(350);
  };
  test('a dropdown opens a sheet from the bottom, a scroll that starts on one does not, and the dropdown is never focused', async ({ page }) => {
    await wsWith(page, await makePdf('phone', 2));
    await page.tap('[data-ws-tool="watermark"]'); await page.tap('[data-whole-add]');
    expect(await page.evaluate(() => document.activeElement.tagName)).not.toBe('SELECT');             // focus alone opens the iPhone's grey menu
    const sel = page.locator('select[data-whole="font"]');
    await sel.tap(); await expect(page.locator('#shList')).toBeVisible(); await page.waitForTimeout(350);
    const card = await page.locator('#shList .ws-modal').boundingBox(); expect(Math.round(card.y + card.height)).toBe(667); expect(Math.round(card.width)).toBe(375);
    for (const h of await page.locator('.sh-opt').evaluateAll(a => a.map(b => b.offsetHeight))) expect(h).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY)).toBe('hidden');
    await page.locator('.sh-opt', { hasText: 'Courier New' }).tap();
    expect(await page.evaluate(() => wsWhole('watermark').font)).toBe('Courier New');
    expect(await page.evaluate(() => document.activeElement.tagName)).not.toBe('SELECT');
    const cdp = await page.context().newCDPSession(page), b = await sel.boundingBox(), x = b.x + 60, y = b.y + 20;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let i = 1; i < 6; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - i * 12 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(200); await expect(page.locator('#shList')).toBeHidden();
  });
  test('the handle works: a small pull springs back, a long pull and a flick close, and closing means no', async ({ page }) => {
    await wsWith(page, await makePdf('pull', 1));
    await page.evaluate(() => { wsAdd({ kind: 'redact', page: 0, x: .1, y: .1, w: .3, h: .05, label: 'Box' }); });
    const ask = page.locator('#shAsk'), open = async () => { await page.tap('#wsChange'); await expect(ask).toBeVisible(); await page.waitForTimeout(350); };
    await open(); await pull(page, '#shAsk', 30, 60); await expect(ask).toBeVisible();
    expect(await ask.locator('.ws-modal').evaluate(e => e.style.transform)).toBe('');
    await pull(page, '#shAsk', 220, 30); await expect(ask).toBeHidden();
    await open(); await pull(page, '#shAsk', 75, 0, 2); await expect(ask).toBeHidden();
    await open(); await page.touchscreen.tap(180, 20); await expect(ask).toBeHidden();
    expect(await page.evaluate(() => WS.items.length)).toBe(1);
    await page.tap('#wsDownload'); await expect(page.locator('#wsDialog')).toBeVisible(); await page.waitForTimeout(350);      // the older dialogs are sheets too
    await expect(page.locator('#wsSteps li')).toHaveCount(1);
    await pull(page, '#wsDialog', 300, 20); await expect(page.locator('#wsDialog')).toBeHidden();
  });
});

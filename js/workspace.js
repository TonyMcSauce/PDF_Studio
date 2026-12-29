'use strict';
/* PDF Studio · Edit PDF workspace
   One document, several tools, one Changes list, one Download. Everything here runs on this device.
   State is model-first: placed items are plain data per page (positions as fractions of the page),
   the screen is drawn from that data, and export turns it into the overlays buildPdf already understands.
   Shares globals (S, CFG, $, show, hide, toast, loading, okSize, renderPageToCanvas) from core.js.
   Every global here starts with ws, WS or WS_ so it cannot clash with another script. */

const WS = {
  pages: [],          // one descriptor per page: { pdfJsDoc, pageNum, rotation: 0, overlays: [] }
  cur: 0,
  zoom: 1,            // 1 = the page fits the width of the stage; up to 8 (see workspace-zoom.js)
  tool: 'select',
  items: [],          // placed items, in the order they were added
  undo: [], redo: [],
  seq: 0,
  selId: null,
  name: '',
  renderSeq: 0,
  thumbObserver: null,
  vp: { width: 612, height: 792 },   // the shown page in points
  textCache: {},      // page index -> text lines found by PDF.js
  defaults: { font: 'match', size: 'match', color: 'match', bold: false, italic: false },   // style for new text boxes
  lastRef: { font: 'Arial', size: 11, color: '#1b1b1b', name: '', note: '' },
  pendingImage: null, // { src, ratio, name } chosen for the Image tool
  sig: null,          // the signature, drawn or from a picture: { src, ratio, thumb }
  signPoint: null,    // where the click was that opened the signature dialog
  hold: false,        // true while a control is being typed in, so the panel is not redrawn under the cursor
  busy: false,        // true while a Download is running, so a second one cannot start
  findQuery: '',      // what the Redact panel's Find text box holds
  findNote: '',       // the line under it saying how the last search went
  opener: null,       // the control that opened a dialog, so focus can go back to it
  bytes: null,        // the opened PDF's bytes, kept so the server steps can send the original at Download
  lineCache: {},      // page index -> text lines the server found (filled by Edit text)
  serverOk: false,    // true once the person has agreed to the server notice for this document
};

// Text box geometry, the same on screen and in export (points)
const WS_PAD_X = 3, WS_PAD_Y = 2, WS_LINE = 1.25;
const WS_FONTS = {
  'Arial': "'Arial','Liberation Sans',Helvetica,sans-serif",
  'Times New Roman': "'Times New Roman','Liberation Serif',Times,serif",
  'Courier New': "'Courier New','Liberation Mono',monospace",
};

const WS_HELP = {
  edit:   ['Edit text', 'Tap or click a line of text, or a table cell, to change its words. The server keeps the page\'s font when it can, otherwise a close match, and tells you what it used at Download.'],
  select: ['Select', 'Pick a tool to start. All of them work on this same document, so you can add text, place images and redact without leaving.'],
  text:   ['Add text', 'Tap or click the page to place a text box, then type.'],
  image:  ['Image', 'Choose a picture, then tap or click the page to place it. Drag the round handle to move it and the square corner to resize.'],
  redact: ['Redact', 'Tap or click a line to redact it, or drag a box over anything else, such as a picture. On a touch screen, scroll with two fingers. Find text marks every match. On Download the text and pictures under each box are removed for real on our server, and the page stays selectable.'],
  sign:   ['Sign', 'Tap or click where the signature should go. Draw it, or use a picture of it, and place it as often as you like.'],
  mark:   ['Mark up', 'Tap or click a line of text to highlight it. Do the same on the highlight to take it away.'],
};

/* ── Opening and closing ── */
function wsOpen() {
  leaveToast('edit');
  leaveHome(); leaveTools();
  hide($('homeScreen')); hide($('editorScreen')); show($('workspaceScreen')); show($('homeBtn'));
  S.activeTool = null;
  wsLockViewport(true);
  wsRenderPanels();
  carryNote('edit');
  navShown('edit');
  wsKeepLook();
  wsCarryIn();
}
function wsExit() { wsCloseTop(); hide($('workspaceScreen')); wsLockViewport(false); }

/* ── Loading a PDF ── */
async function wsLoad(picked) {
  const file = await asPdf(picked);
  if (!file) { toast(notPdf(...(picked ? [picked.name] : [])), 'error'); return; }
  if (!okSize(file)) return;
  loading(true, 'Loading PDF…');
  try {
    const src = await openPdfSource(file, 'edit');
    await wsUseSource(src, await src.doc.getData());
  } catch (e) {
    if (e && e.name === 'PasswordException') toast('This PDF is password protected. Open it with Unlock PDF first, then add the unlocked copy here.', 'error', 7000);
    else { console.warn(e); toast(friendlyError(e, 'open this PDF'), 'error', 4500, offerUnlock(e, file)); }
  } finally { loading(false); }
}

// The one way a document gets into the workspace: chosen here, or following the person from another tool
async function wsUseSource(src, bytes) {
  const doc = src.doc;
  wsKeepLeave();                                                      // the PDF that was open stays kept, if it was
  wsCloseDialog(false); wsCloseSign(); wsCloseNotice(false, false);
  WS.tool = 'select'; WS.pendingImage = null; WS.signPoint = null; WS.hold = false; WS.renderSeq++;
  WS.pages = sourcePages(src);
  WS.cur = 0; WS.zoom = 1; WS.items = []; WS.undo = []; WS.redo = []; WS.selId = null; WS.name = src.name; WS.textCache = {};
  WS.bytes = bytes; WS.lineCache = {}; WS.cell = null; WS.serverOk = false; WS.findQuery = ''; WS.findNote = '';
  $('wsFileName').textContent = `${src.name} · ${doc.numPages} page${doc.numPages === 1 ? '' : 's'}`;
  hide($('wsDrop')); show($('wsStage'));
  wsBuildThumbs();
  useSource('edit', src); followSource(src);                           // also frees the previous document if nothing else uses it
  carryNote('edit');
  wsRenderKeep();
  await wsGoto(0);
  wsChanged();
}
// An empty workspace opens with the PDF used last. Stays on this device, like every other way of opening one.
async function wsCarryIn() {
  const src = CARRY.src;
  if (!src || src.restricted || WS.pages.length) return;
  try {
    const bytes = await src.doc.getData();
    if (WS.pages.length || CARRY.src !== src || $('workspaceScreen').classList.contains('hidden')) return;     // they moved on
    await wsUseSource(src, bytes);
  } catch (e) { console.warn(e); }                                     // the empty workspace still asks for a file
}

/* ── Pages ── */
// CSS width of the page at zoom 1: the room the stage has, up to a limit that suits a desktop screen
function wsFitWidth() {
  const stage = $('wsStage'), cs = getComputedStyle(stage);
  const room = (stage.clientWidth || 640) - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
  return Math.max(240, Math.min(760, room));
}
const wsPageCssWidth = () => wsFitWidth() * WS.zoom;
// Render pixels per PDF point. A zoomed page can ask for more pixels than a phone's canvas allows, so it is capped.
const WS_MAX_PIXELS = 12e6;
function wsRenderScale(cssW, vp) {
  let scale = (cssW / vp.width) * Math.min(2, window.devicePixelRatio || 1);
  const pixels = vp.width * scale * vp.height * scale;
  if (pixels > WS_MAX_PIXELS) scale *= Math.sqrt(WS_MAX_PIXELS / pixels);
  return scale;
}
// Sets how big the page, its overlays and its text boxes are on screen. The picture itself is drawn separately.
function wsSizePage(cssW) {
  const vp = WS.vp, cssH = cssW * vp.height / vp.width;
  $('wsPageCanvas').style.width = cssW + 'px'; $('wsPageCanvas').style.height = cssH + 'px';
  $('wsLayer').style.width = cssW + 'px'; $('wsLayer').style.height = cssH + 'px';
  $('wsHot').style.width = cssW + 'px'; $('wsHot').style.height = cssH + 'px';
  $('wsStage').style.setProperty('--ws-pt', (cssW / vp.width) + 'px');   // CSS pixels per PDF point on this page
}
async function wsGoto(index) {
  if (!WS.pages.length) return;
  const i = Math.max(0, Math.min(WS.pages.length - 1, index));
  const run = ++WS.renderSeq;
  WS.cur = i;
  const desc = WS.pages[i];
  let pdfPage;
  try { pdfPage = await desc.pdfJsDoc.getPage(desc.pageNum); } catch (e) { if (WS.pages[i] !== desc) return; throw e; }
  const vp = pdfPage.getViewport({ scale: 1 });
  WS.vp = { width: vp.width, height: vp.height };
  const cssW = wsPageCssWidth();
  let canvas;
  try { ({ canvas } = await renderPageToCanvas({ ...desc, overlays: [] }, wsRenderScale(cssW, vp))); } catch (e) { if (WS.pages[i] !== desc) return; throw e; }
  if (run !== WS.renderSeq) return;                              // a newer page was asked for meanwhile
  const cv = $('wsPageCanvas');
  cv.width = canvas.width; cv.height = canvas.height;
  cv.getContext('2d').drawImage(canvas, 0, 0);
  wsSizePage(cssW);
  cv.dataset.page = String(i);
  document.querySelectorAll('#wsThumbs .ws-thumb').forEach((t, k) => t.setAttribute('aria-current', String(k === i)));
  document.querySelector(`#wsThumbs .ws-thumb[data-page="${i}"]`)?.scrollIntoView({ block: 'nearest' });
  wsRenderLayer();
  wsUpdateZoomUi();
  wsRenderDock();
}

function wsBuildThumbs() {
  const box = $('wsThumbs');
  if (WS.thumbObserver) WS.thumbObserver.disconnect();
  box.innerHTML = '';
  WS.thumbObserver = new IntersectionObserver(entries => entries.forEach(en => {
    if (en.isIntersecting) { WS.thumbObserver.unobserve(en.target); wsDrawThumb(+en.target.dataset.page); }
  }), { root: box, rootMargin: '160px' });
  WS.pages.forEach((_, i) => {
    const b = document.createElement('button');
    b.className = 'ws-thumb'; b.type = 'button'; b.dataset.page = String(i); b.setAttribute('aria-label', `Page ${i + 1}`);
    b.setAttribute('aria-current', String(i === 0));
    b.innerHTML = '<span class="ws-mini"><canvas></canvas></span><span class="ws-n">' + (i + 1) + '</span><span class="ws-flag"></span>';
    box.appendChild(b); WS.thumbObserver.observe(b);
  });
}
async function wsDrawThumb(i) {
  const desc = WS.pages[i]; if (!desc) return;
  let canvas;
  try { ({ canvas } = await renderPageToCanvas({ ...desc, overlays: [] }, 0.2)); } catch (e) { if (WS.pages[i] !== desc) return; throw e; }
  if (WS.pages[i] !== desc) return;                              // another PDF was opened meanwhile
  const cv = document.querySelector(`#wsThumbs .ws-thumb[data-page="${i}"] canvas`); if (!cv) return;
  cv.width = canvas.width; cv.height = canvas.height; cv.getContext('2d').drawImage(canvas, 0, 0);
  cv.dataset.drawn = '1';
}

/* ── Items and changes ──
   Every change is one command, kept as plain data so the whole history can be saved with the document (workspace-keep.js).
   wsStep plays one forwards or backwards:
     { op: 'add', items, at }      items come in at a place in the list
     { op: 'remove', item, at }    one item goes
     { op: 'set', id, before, patch }  one item changes */
function wsStep(cmd, back) {
  if (cmd.op === 'set') { const it = wsFind(cmd.id); if (it) Object.assign(it, back ? cmd.before : cmd.patch); return; }
  const items = cmd.op === 'add' ? cmd.items : [cmd.item];
  if ((cmd.op === 'add') !== !!back) WS.items.splice(cmd.at, 0, ...items);
  else { const gone = new Set(items.map(i => i.id)); WS.items = WS.items.filter(x => !gone.has(x.id)); }
}
function wsStage(kind) { return kind === 'textedit' ? 1 : kind === 'redact' ? 2 : 3; }     // the order changes are applied in
function wsItemsOf(page) { return WS.items.filter(i => i.page === page || wsCovers(i, page)); }      // a watermark or page numbers cover many pages
function wsFind(id) { return WS.items.find(i => i.id === id) || null; }

function wsRun(cmd) { wsStep(cmd); cmd.redo = WS.redo; WS.undo.push(cmd); WS.redo = []; wsChanged(); }

function wsAdd(item) {
  const it = { pw: WS.vp.width, ph: WS.vp.height, ...item, id: ++WS.seq };     // pw, ph: the page size in points when this was made, so a later resize cannot change what is sent
  wsRun({ op: 'add', items: [it], at: WS.items.length, addId: it.id });
  return it.id;
}
// Removes an item that was only just added and never filled in, leaving no undo step behind and Redo as it was
function wsDiscard(id) {
  const top = WS.undo[WS.undo.length - 1];
  if (top && top.addId === id) { WS.undo.pop(); wsStep(top, true); WS.redo = top.redo; wsChanged(); } else wsRemove(id);
}
function wsRemove(id) {
  const it = wsFind(id); if (!it) return;
  wsRun({ op: 'remove', item: it, at: WS.items.indexOf(it) });
}
// mergeKey: updates with the same key within 700 ms share one undo step (used for arrow key nudges)
function wsUpdate(id, patch, mergeKey) {
  const it = wsFind(id); if (!it) return;
  const top = WS.undo[WS.undo.length - 1];
  if (mergeKey && top && top.mergeKey === mergeKey && Date.now() - top.t < 700) {
    Object.assign(top.patch, patch); Object.assign(it, patch); top.t = Date.now(); WS.redo = []; wsChanged(); return;
  }
  const before = {}; Object.keys(patch).forEach(k => { before[k] = it[k]; });
  wsRun({ op: 'set', id, before, patch: { ...patch }, mergeKey, t: Date.now() });
}
function wsUndo() { const c = WS.undo.pop(); if (!c) return; wsStep(c, true); WS.redo.push(c); wsChanged(); }
// Undo from the button. If a text box is being typed in, that box is what gets undone, and no empty box is left behind.
function wsSmartUndo() {
  const a = document.activeElement, box = a && a.classList && a.classList.contains('ws-txt') ? a.closest('.ws-obj') : null;
  const id = box ? +box.dataset.id : null, it = id !== null ? wsFind(id) : null;
  if (it && it.kind === 'textedit') { wsSmartUndoEdit(it, a); return; }
  if (it) {
    if (!a.textContent.replace(/\n+$/, '').trim()) { wsDiscard(id); return; }
    wsCommitText(it, a);
  }
  wsUndo(); if (wsBoxJustPlaced()) wsUndo();
  wsShowWords();
  const after = id !== null ? wsFind(id) : null;
  if (after && after.kind === 'text' && !(after.text || '').trim()) wsDiscard(id);
}
// True when the last step only placed a text box and it has no words. Placing and typing are two steps, but nobody can see an
// empty box, so the buttons take both at once.
function wsBoxJustPlaced() {
  const top = WS.undo[WS.undo.length - 1], it = top && wsFind(top.addId);
  return !!it && it.kind === 'text' && !String(it.text || '').trim();
}
// A box with the caret in it is never redrawn, so after Undo or Redo it would keep its old words and save them again
function wsShowWords() {
  const t = document.activeElement, el = t && t.classList.contains('ws-txt') ? t.closest('.ws-obj') : null, it = el && wsFind(+el.dataset.id);
  if (!it || t.textContent === (it.text || '')) return;
  t.textContent = it.text || ''; wsCaretToEnd(t);
  if (it.kind === 'textedit') wsUpdateFitNote(it, it.text);
}
// Undo while an edited line is being typed in: what is typed is saved first, then undone, and the line on screen shows
// what the model now holds (a focused line is otherwise never redrawn, so it would keep the undone words and save them again).
function wsSmartUndoEdit(it, box) {
  const id = it.id, top = WS.undo[WS.undo.length - 1], fresh = !!top && top.addId === id && !it.committed;
  if (wsPlain(box.textContent) === wsPlain(it.orig) && fresh) { wsDiscard(id); return; }      // nothing was typed: just drop the new line
  if (wsPlain(box.textContent) !== wsPlain(it.text)) wsCommitEdit(it, box);
  wsUndo(); wsShowWords();
}
// Redo from the button. Words typed since the last Undo are saved first, and like any new change they leave nothing to redo.
function wsSmartRedo() {
  const t = document.activeElement, el = t && t.classList.contains('ws-txt') ? t.closest('.ws-obj') : null, it = el && wsFind(+el.dataset.id);
  if (it && t.textContent.replace(/\n+$/, '') !== (it.text || '')) { if (it.kind === 'textedit') wsCommitEdit(it, t); else wsCommitText(it, t); }
  wsRedo(); if (wsBoxJustPlaced()) wsRedo();
  wsShowWords();
}
function wsRedo() { const c = WS.redo.pop(); if (!c) return; wsStep(c); WS.undo.push(c); wsChanged(); }
function wsSelect(id) { WS.selId = id; wsChanged(); }

// Called after anything changes: keeps the selection honest and redraws every panel
function wsChanged() {
  if (WS.selId !== null && !wsFind(WS.selId)) WS.selId = null;
  wsRenderPanels(); wsRenderLayer();
  wsKeepSoon();
}

/* ── Panels ── */
function wsRenderChanges() {
  const el = $('wsChanges');
  if (!WS.items.length) { el.innerHTML = '<p class="ws-empty">Nothing yet. Every edit you make on any page appears here.</p>'; return; }
  const names = { 1: 'Text edits', 2: 'Redactions', 3: 'Added items' };
  el.innerHTML = [1, 2, 3].map(stage => {
    const rows = WS.items.filter(i => wsStage(i.kind) === stage); if (!rows.length) return '';
    return `<div class="ws-grp"><div class="ws-grp-h">${names[stage]} (${rows.length})</div>` + rows.map(i =>
      `<div class="ws-row${i.id === WS.selId ? ' sel' : ''}" data-id="${i.id}"><div class="ws-row-t">${(i.thumb || i.src) ? `<img class="ws-th" alt="" src="${escHtml(i.thumb || i.src)}">` : ''}${escHtml(i.label || i.kind)}` +
      `<small>${wsWhere(i)}${i.meta ? ' · ' + escHtml(i.meta) : ''}</small></div>` +
      `<button class="ws-rm" type="button" data-ws-rm="${i.id}" aria-label="Remove this change">×</button></div>`).join('') + '</div>';
  }).join('');
}
function wsTextPanel(it) {
  const spec = it ? it.spec : WS.defaults, ref = it ? it.ref : WS.lastRef;
  const fonts = [['match', `Same as page (${WS_SHORT[ref.font] || ref.font})`]].concat(Object.keys(WS_FONTS).map(f => [f, f]))
    .map(o => `<option value="${o[0]}"${spec.font === o[0] ? ' selected' : ''}>${o[1]}</option>`).join('');
  const auto = spec.size === 'match', size = auto ? ref.size : spec.size;
  const swatches = ['#1b1b1b', '#1d3d8f', '#c0262d', '#1e6a47', '#6b6b6b'];
  const colours = `<button class="ws-chip" type="button" data-ws-color="match" aria-pressed="${spec.color === 'match'}">Page</button>` +
    swatches.map(c => `<button class="ws-swatch" type="button" style="background:${c}" data-ws-color="${c}" aria-label="Colour ${c}" aria-pressed="${spec.color === c}"></button>`).join('');
  return `<h3>${it ? 'Text style <span class="ws-badge">This box</span>' : 'Add text <span class="ws-badge">On this device</span>'}</h3>` +
    `<p>${it ? 'Change anything and this box updates.' : 'Tap or click the page to place a box. It copies the text nearest to that spot, so it fits in.'}</p>` +
    (ref.note ? `<p class="ws-note">${escHtml(ref.note)}</p>` : '') +
    '<div class="ws-ctl">' +
    `<div class="ws-crow"><span class="ws-lab">Font</span><select data-ws-k="font" aria-label="Font">${fonts}</select></div>` +
    `<div class="ws-crow"><span class="ws-lab">Size</span><span class="ws-sizecell"><span class="ws-step"><button type="button" data-ws-step="-1" aria-label="Smaller">−</button>` +
      `<input data-ws-k="size" type="number" min="6" max="96" value="${size}" class="${auto ? 'auto' : ''}" aria-label="Size in points"><button type="button" data-ws-step="1" aria-label="Larger">+</button></span>` +
      `<span data-ws-size-note>${auto ? '<span class="ws-hint">same as page</span>' : `<button class="ws-link" type="button" data-ws-reset>Same as page (${ref.size} pt)</button>`}</span></span></div>` +
    `<div class="ws-crow"><span class="ws-lab">Colour</span><span class="ws-swatches">${colours}</span></div>` +
    `<div class="ws-crow"><span class="ws-lab">Style</span><span class="ws-swatches"><button class="ws-chip" type="button" data-ws-style="bold" aria-pressed="${spec.bold}">Bold</button>` +
      `<button class="ws-chip" type="button" data-ws-style="italic" aria-pressed="${spec.italic}">Italic</button></span></div></div>` +
    (it ? '<button class="ws-link" type="button" data-ws-usedefault>Use this style for new boxes</button>' : '');
}
function wsEditPanel(it) {
  const font = String(it.fontName || '').replace(/^[A-Z]{6}\+/, '') || 'unknown';
  const on = k => `aria-pressed="${!!it[k]}"`;
  return `<h3>Edit text <span class="ws-badge ws-srv">Server</span></h3><p>Page font: ${escHtml(font)}, ${wsPt(it.size)} pt.</p>
    <div class="ws-style-row"><button class="ws-btn" type="button" data-ws-edit-style="bold" ${on('bold')}><b>B</b></button><button class="ws-btn" type="button" data-ws-edit-style="italic" ${on('italic')}><i>I</i></button></div>
    <p id="wsFitNote" class="ws-warn" hidden>May not fit. The server will tell you at Download.</p>
    <p class="ws-note">The server keeps the page's font when it can, otherwise a close match, and tells you what it used at Download.</p>`;
}
// Taking a focused field off the page makes the browser report it as changed. WS.drawing says that nobody typed that.
function wsRenderInspector() { WS.drawing = true; try { wsDrawInspector(); } finally { WS.drawing = false; } }
function wsDrawInspector() {
  const sel = WS.selId !== null ? wsFind(WS.selId) : null, textSel = sel && sel.kind === 'text' ? sel : null;
  if (sel && sel.kind === 'textedit') { $('wsInspector').innerHTML = wsEditPanel(sel); wsUpdateFitNote(sel, sel.text); return; }
  if (WS.tool === 'text' || (WS.tool === 'select' && textSel)) { $('wsInspector').innerHTML = wsTextPanel(textSel); return; }
  if (WS_WHOLE[WS.tool]) { $('wsInspector').innerHTML = wsWholePanel(WS.tool); return; }
  const [title, help] = WS_HELP[WS.tool] || WS_HELP.select;
  let extra = '';
  if (WS.tool === 'image') extra = WS.pendingImage
    ? `<p class="ws-note">Ready to place: ${escHtml(WS.pendingImage.name)}. Tap or click the page.</p><button class="ws-link" type="button" data-ws-choose>Choose a different picture</button>`
    : '<button class="ws-btn" type="button" data-ws-choose>Choose a picture</button>';
  if (WS.tool === 'redact') extra = `<label class="ws-find"><span>Find text to redact</span><input id="wsFindText" type="search" autocomplete="off" placeholder="A name, a number, a phrase" value="${escHtml(WS.findQuery)}"></label><button class="ws-btn" type="button" data-ws-find>Mark all matches</button><p id="wsFindNote" class="ws-note" aria-live="polite">${escHtml(WS.findNote)}</p><p class="ws-hint">Check each box before you download. Text that is split across two lines is not matched, and scanned pages have no text to find.</p>`;
  if (WS.tool === 'sign' && WS.sig) extra = '<button class="ws-link" type="button" data-ws-newsig>Use a different signature</button>';
  const badge = WS.tool === 'edit' || WS.tool === 'redact' ? '<span class="ws-badge ws-srv">Server</span>' : '<span class="ws-badge">On this device</span>';
  $('wsInspector').innerHTML = `<h3>${title} ${badge}</h3><p>${help}</p>${extra}`;
}
function wsRenderPanels() {
  document.querySelectorAll('#wsTools .ws-tool').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.wsTool === WS.tool)));
  if (!WS.hold) wsRenderInspector();
  wsRenderChanges();
  $('wsStage').dataset.tool = WS.tool;
  wsRenderHot(); wsRenderCellBar();
  $('wsUndo').disabled = !WS.undo.length; $('wsRedo').disabled = !WS.redo.length;
  $('wsCount').textContent = String(WS.items.length); $('wsDownload').disabled = !WS.items.length;
  wsRenderDock();
  document.querySelectorAll('#wsThumbs .ws-thumb').forEach((t, i) => {
    const n = WS.items.filter(it => it.page === i).length, f = t.querySelector('.ws-flag');
    f.textContent = n ? String(n) : ''; f.classList.toggle('on', n > 0);
  });
}

/* ── Text style and matching the page ──
   What PDF.js reports (checked on Helvetica, Helvetica-Bold, Times and Courier test pages): after a page is drawn,
   page.commonObjs.get(fontName).name is the real name ('Helvetica', 'Helvetica-Bold', 'Times-Roman', 'Courier'), and
   styles[fontName].fontFamily is a generic family ('sans-serif', 'serif', 'monospace'). */
function wsFamilyFor(name, generic) {
  const n = String(name || '').toLowerCase();
  if (/courier|mono|consolas|typewriter/.test(n)) return 'Courier New';
  // Sans names are tested first: "Franklin Gothic Book" and "Microsoft Sans Serif" contain words that also appear in serif names
  if (/sans|gothic|arial|helvetica|calibri|verdana|tahoma|segoe|myriad|futura|roboto|open|franklin|lato|montserrat/.test(n)) return 'Arial';
  if (/times|georgia|garamond|cambria|palatino|bookman|book\s?antiqua|caslon|minion|roman|serif/.test(n)) return 'Times New Roman';
  const g = String(generic || '').toLowerCase();                 // a name we do not know: trust the generic family
  return g === 'serif' ? 'Times New Roman' : g === 'monospace' ? 'Courier New' : 'Arial';
}
function wsFontNote(name, family) {
  const clean = String(name || '').replace(/^[A-Z]{6}\+/, '').split(/[-,]/)[0];
  if (!clean) return '';
  const native = { 'Arial': /^(arial|helvetica)/i, 'Times New Roman': /^times/i, 'Courier New': /^courier/i }[family];
  return native && native.test(clean) ? '' : `Page font: ${clean}. Using ${family}, the closest built-in.`;
}
function wsResolveStyle(spec, ref) {
  return {
    font:  spec.font  === 'match' ? ref.font  : spec.font,
    size:  spec.size  === 'match' ? ref.size  : +spec.size,
    color: spec.color === 'match' ? ref.color : spec.color,
    bold: !!spec.bold, italic: !!spec.italic,
  };
}
function wsMeta(ref, spec) {
  const r = wsResolveStyle(spec, ref);
  return `${r.font} ${r.size} pt${r.bold ? ', bold' : ''}${r.italic ? ', italic' : ''}`;
}
const WS_SHORT = { 'Arial': 'Arial', 'Times New Roman': 'Times', 'Courier New': 'Courier' };
const wsClip = (s, n) => s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;

// Text lines of a page as PDF.js sees them, with boxes as fractions of the page (in the page as shown)
async function wsPageText(pageIdx) {
  if (WS.textCache[pageIdx]) return WS.textCache[pageIdx];
  const desc = WS.pages[pageIdx], pg = await desc.pdfJsDoc.getPage(desc.pageNum);
  const vp = pg.getViewport({ scale: 1 }), tc = await pg.getTextContent(), lines = [];
  for (const it of tc.items) {
    if (!it.str || !it.str.trim()) continue;
    const t = pdfjsLib.Util.transform(vp.transform, it.transform), size = Math.hypot(t[0], t[1]);
    if (size < 4) continue;
    const dir = [t[0] / size, t[1] / size], up = [t[2] / size, t[3] / size], o = [t[4], t[5]];
    const pts = [[-0.22, 0], [-0.22, it.width], [0.8, 0], [0.8, it.width]].map(([h, l]) =>
      [o[0] + dir[0] * l + up[0] * size * h, o[1] + dir[1] * l + up[1] * size * h]);
    const xs = pts.map(q => q[0]), ys = pts.map(q => q[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    lines.push({ str: it.str, size: Math.round(size * 10) / 10, by: o[1] / vp.height, fontName: it.fontName,
                 generic: (tc.styles[it.fontName] || {}).fontFamily || '',
                 box: { x: x0 / vp.width, y: y0 / vp.height, w: (x1 - x0) / vp.width, h: (y1 - y0) / vp.height } });
  }
  return (WS.textCache[pageIdx] = { pg, lines });
}
// The darkest pixel in a box on the page as shown: the ink colour of the text there
function wsInkColor(pageIdx, box) {
  if (pageIdx !== WS.cur) return '';
  const cv = $('wsPageCanvas'), x = Math.max(0, Math.floor(box.x * cv.width)), y = Math.max(0, Math.floor(box.y * cv.height));
  const w = Math.min(cv.width - x, Math.ceil(box.w * cv.width)), h = Math.min(cv.height - y, Math.ceil(box.h * cv.height));
  if (w < 1 || h < 1) return '';
  const d = cv.getContext('2d').getImageData(x, y, w, h).data;
  let best = 766, rgb = null;
  for (let i = 0; i < d.length; i += 4) { const sum = d[i] + d[i + 1] + d[i + 2]; if (sum < best) { best = sum; rgb = [d[i], d[i + 1], d[i + 2]]; } }
  return rgb && best < 600 ? '#' + rgb.map(v => v.toString(16).padStart(2, '0')).join('') : '';
}
// The font, size and colour of the text nearest to a point on the page, or sensible defaults
async function wsTextRefAt(pageIdx, yFrac) {
  const fallback = { font: 'Arial', size: 11, color: '#1b1b1b', name: '', note: '' };
  try {
    const info = await wsPageText(pageIdx);
    let best = null, bd = 1e9;
    info.lines.forEach(l => { const d = Math.abs(l.by - yFrac); if (d < bd) { bd = d; best = l; } });
    if (!best) return fallback;
    let name = '';
    try { name = info.pg.commonObjs.get(best.fontName).name || ''; } catch (_) { /* fonts are loaded once a page is drawn */ }
    const font = wsFamilyFor(name, best.generic);
    return { font, size: best.size, color: wsInkColor(pageIdx, best.box) || fallback.color, name, note: wsFontNote(name, font) };
  } catch (e) { console.warn(e); return fallback; }
}

/* ── Placed items on the page ── */
const WS_WHAT = { textedit: 'this text edit', text: 'this text box', image: 'this image', sign: 'this signature', redact: 'this redaction' };

function wsObjEl(id) { return document.querySelector(`#wsLayer .ws-obj[data-id="${id}"]`); }

// Brings the layer in line with the model: adds missing items, removes gone ones, patches the rest.
// Existing elements are kept, so focus and drags survive any redraw.
function wsRenderLayer() {
  const layer = $('wsLayer'); if (!layer) return;
  const want = wsItemsOf(WS.cur), have = new Map([...layer.children].map(el => [+el.dataset.id, el]));
  have.forEach((el, id) => {
    if (want.some(i => i.id === id)) return;
    if (el.contains(document.activeElement)) document.activeElement.blur();      // saves what was typed; doing that during remove() would redraw the layer half way
    el.remove(); have.delete(id);
  });
  let at = layer.firstChild;                                             // the order on screen is the order in the list, which is the order in the file
  want.forEach(it => {
    const el = have.get(it.id);
    if (!el) { const made = layer.insertBefore(wsMakeObj(it), at); if (it.cell) wsFitCell(made, it); return; }
    wsPatchObj(el, it);
    if (el !== at && el.contains(document.activeElement)) while (at !== el) { const next = at.nextSibling; layer.appendChild(at); at = next; }      // moving it would take the keyboard away, so the others move
    if (el === at) at = at.nextSibling; else layer.insertBefore(el, at);
  });
  wsRenderHot();
}
function wsPlaceObj(el, it) {
  if (wsIsWhole(it)) { wsPatchWhole(el, it); return; }
  el.style.left = it.x * 100 + '%'; el.style.top = it.y * 100 + '%';
  if (it.kind === 'mark') el.classList.toggle('ws-rowmark', !!it.row);
  if (it.cell) { /* wsShapeCell sizes it */ }
  else if (it.kind === 'textedit') { el.style.width = ''; el.style.minWidth = it.w * 100 + '%'; el.style.height = it.h * 100 + '%'; }     // grows as the new words get longer
  else { el.style.width = it.w ? it.w * 100 + '%' : ''; el.style.height = it.h ? it.h * 100 + '%' : ''; }
  el.classList.toggle('sel', it.id === WS.selId);
}
function wsApplyText(el, it) {
  const r = wsResolveStyle(it.spec, it.ref), t = el.querySelector('.ws-txt');
  t.style.fontFamily = WS_FONTS[r.font] || WS_FONTS.Arial; t.style.fontSize = `calc(${r.size} * var(--ws-pt))`;
  t.style.color = r.color; t.style.fontWeight = r.bold ? '700' : '400'; t.style.fontStyle = r.italic ? 'italic' : 'normal';
  t.style.lineHeight = String(WS_LINE);
  el.style.padding = `calc(${WS_PAD_Y} * var(--ws-pt)) calc(${WS_PAD_X} * var(--ws-pt))`;
}
function wsPatchObj(el, it) {
  wsPlaceObj(el, it);
  if (it.kind === 'textedit') {
    const t = el.querySelector('.ws-txt');
    if (document.activeElement !== t && t.textContent !== it.text) t.textContent = it.text;
    wsApplyEdit(el, it);
  }
  if (it.kind === 'text') {
    const t = el.querySelector('.ws-txt');
    if (document.activeElement !== t && t.textContent !== (it.text || '')) t.textContent = it.text || '';
    wsApplyText(el, it);
  }
}
function wsMakeObj(it) {
  const el = document.createElement('div');
  el.className = `ws-obj ws-${it.kind}`; el.dataset.id = String(it.id);
  if (it.kind === 'text') { el.appendChild(wsMakeTextSpan(it)); }
  else if (it.kind === 'textedit') { el.appendChild(wsMakeEditSpan(it)); }
  else if (it.kind === 'image' || it.kind === 'sign') {
    if (it.src) { const im = document.createElement('img'); im.alt = ''; im.src = it.src; el.appendChild(im); }
    else el.innerHTML = '<i class="fa-solid fa-image" aria-hidden="true"></i>';
  }
  if (wsIsWhole(it)) { wsMakeWhole(el, it); wsPlaceObj(el, it); return el; }
  wsPlaceObj(el, it);
  if (it.kind === 'text') wsApplyText(el, it);
  if (it.kind === 'textedit') wsApplyEdit(el, it);
  el.addEventListener('pointerdown', () => { if (WS.selId !== it.id) wsPick(it.id); });
  if (it.kind !== 'mark' && it.kind !== 'textedit') wsAddGrip(el, it);       // an edited line stays where the line was
  if (it.kind === 'image' || it.kind === 'sign') wsAddResizer(el, it);
  return el;
}
// The editable part of a text box. Typing is a draft; leaving the box commits one change.
function wsMakeTextSpan(it) {
  const t = document.createElement('span');
  t.className = 'ws-txt'; t.contentEditable = 'true'; t.spellcheck = false; t.textContent = it.text || '';
  t.setAttribute('role', 'textbox'); t.setAttribute('aria-label', 'Text box. Type here.');
  t.addEventListener('focus', () => { wsPick(it.id); });
  t.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); t.blur(); }
    else if (e.key === 'Enter') { e.preventDefault(); document.execCommand('insertText', false, '\n'); }
  });
  t.addEventListener('paste', e => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain')); });
  t.addEventListener('blur', e => {
    const to = e.relatedTarget;
    if (to && to.closest && to.closest('#wsInspector, #shList')) {              // moving to the style controls: keep the box, even if empty
      if (t.textContent.trim()) { WS.hold = true; wsCommitText(it, t); WS.hold = false; }   // save what was typed without redrawing the panel mid-click
      return;
    }
    wsCommitText(it, t);
  });
  return t;
}
function wsCommitText(it, t) {
  if (!wsFind(it.id)) return;
  const text = t.textContent.replace(/\n+$/, '');
  if (!text.trim()) { wsDiscard(it.id); return; }                      // nothing typed: no box, no undo step
  if (text !== it.text) wsUpdate(it.id, { text, label: 'Text box: “' + wsClip(text.replace(/\n/g, ' '), 34) + '”' });
}
// Selecting while dragging must not rebuild the layer, so this only touches classes and the list
function wsPick(id) {
  WS.selId = id;
  document.querySelectorAll('#wsLayer .ws-obj').forEach(o => o.classList.toggle('sel', +o.dataset.id === id));
  wsRenderChanges();
  if (!WS.hold) wsRenderInspector();
}
function wsLayerRect() { return $('wsLayer').getBoundingClientRect(); }

function wsAddGrip(el, it) {
  const g = document.createElement('button');
  g.className = 'ws-grip'; g.type = 'button'; g.dataset.for = String(it.id); g.title = 'Drag to move';
  g.setAttribute('aria-label', `Move ${WS_WHAT[it.kind] || 'this item'}. Drag, or use the arrow keys.`);
  let mv = null;
  g.addEventListener('pointerdown', e => {
    e.stopPropagation(); e.preventDefault(); wsPick(it.id);
    const lr = wsLayerRect();
    mv = { dx: e.clientX - (lr.left + el.offsetLeft), dy: e.clientY - (lr.top + el.offsetTop), x: it.x, y: it.y };
    g.setPointerCapture(e.pointerId); el.classList.add('moving');
  });
  g.addEventListener('pointermove', e => {
    if (!mv) return;
    const lr = wsLayerRect();
    const x = Math.min(Math.max(0, (e.clientX - lr.left - mv.dx) / lr.width), Math.max(0, 1 - el.offsetWidth / lr.width));
    const y = Math.min(Math.max(0, (e.clientY - lr.top - mv.dy) / lr.height), Math.max(0, 1 - el.offsetHeight / lr.height));
    el.style.left = x * 100 + '%'; el.style.top = y * 100 + '%'; mv.x = x; mv.y = y;
  });
  const done = () => {
    if (!mv) return;
    const m = mv; mv = null; el.classList.remove('moving');
    if (m.x !== it.x || m.y !== it.y) wsUpdate(it.id, { x: m.x, y: m.y });
  };
  g.addEventListener('pointerup', done); g.addEventListener('pointercancel', done);
  g.addEventListener('keydown', e => {
    const st = e.shiftKey ? 16 : 4, d = { ArrowLeft: [-st, 0], ArrowRight: [st, 0], ArrowUp: [0, -st], ArrowDown: [0, st] }[e.key];
    if (!d) return;
    e.preventDefault(); wsNudge(it, d[0], d[1]);
  });
  el.appendChild(g);
}
function wsNudge(it, dx, dy) {                                      // dx, dy in CSS pixels
  const lr = wsLayerRect(), el = wsObjEl(it.id); if (!el) return;
  const x = Math.min(Math.max(0, it.x + dx / lr.width), Math.max(0, 1 - el.offsetWidth / lr.width));
  const y = Math.min(Math.max(0, it.y + dy / lr.height), Math.max(0, 1 - el.offsetHeight / lr.height));
  wsUpdate(it.id, { x, y }, 'nudge:' + it.id);
}
function wsAddResizer(el, it) {
  const h = document.createElement('div');
  h.className = 'ws-rz'; h.title = 'Drag to resize';
  let st = null;
  h.addEventListener('pointerdown', e => {
    e.stopPropagation(); e.preventDefault(); wsPick(it.id);
    st = { x: e.clientX, w: el.offsetWidth, ratio: el.offsetHeight / el.offsetWidth, nw: it.w, nh: it.h };
    h.setPointerCapture(e.pointerId); el.classList.add('moving');
  });
  h.addEventListener('pointermove', e => {
    if (!st) return;
    const lr = wsLayerRect();
    // The picture keeps its shape: the width follows the pointer, the height follows the width
    const w = Math.max(40, Math.min(st.w + (e.clientX - st.x), (1 - it.x) * lr.width, (1 - it.y) * lr.height / st.ratio));
    st.nw = w / lr.width; st.nh = w * st.ratio / lr.height;
    el.style.width = st.nw * 100 + '%'; el.style.height = st.nh * 100 + '%';
  });
  const done = () => {
    if (!st) return;
    const s2 = st; st = null; el.classList.remove('moving');
    if (s2.nw !== it.w || s2.nh !== it.h) wsUpdate(it.id, { w: s2.nw, h: s2.nh });
  };
  h.addEventListener('pointerup', done); h.addEventListener('pointercancel', done);
  el.appendChild(h);
}

/* ── Edit text: lines of the page, edited in place ── */
const WS_OFF_WHY = { 'rotated-page': 'Text on a rotated page cannot be edited', 'vertical-text': 'Sideways (vertical) text cannot be edited', 'right-to-left': 'Right to left text cannot be edited' };
const wsPlain = s => String(s || '').replace(/\s+/g, ' ').trim();

// What the page looks like behind a line, as a CSS background for the cover that sits under the typing. The old way took the
// most common exact colour in the box, which on a gradient is the white letters themselves (white on white). This reads the
// top and bottom rows of the box, where there are few letters, skips pixels close to the ink colour, and takes the middle value
// of each channel at the left and right ends, so a gradient is followed and a flat colour stays flat.
function wsHexRgb(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(hex || '')); if (!m) return null;
  const n = parseInt(m[1], 16); return [n >> 16 & 255, n >> 8 & 255, n & 255];
}
function wsMedianColor(px) {
  const mid = i => { const v = px.map(p => p[i]).sort((a, b) => a - b); return v[Math.floor(v.length / 2)]; };
  return [mid(0), mid(1), mid(2)];
}
function wsBgFromPixels(d, w, h, ink) {
  const near = (r, g, b) => !!ink && Math.abs(r - ink[0]) + Math.abs(g - ink[1]) + Math.abs(b - ink[2]) < 120;
  const rows = [], edge = Math.min(2, Math.ceil(h / 2));
  for (let y = 0; y < h; y++) if (y < edge || y >= h - edge) rows.push(y);
  const grab = (xa, xb, ys) => {
    const out = [];
    for (const y of ys) for (let x = xa; x < xb; x++) { const i = (y * w + x) * 4; if (!near(d[i], d[i + 1], d[i + 2])) out.push([d[i], d[i + 1], d[i + 2]]); }
    return out;
  };
  const all = Array.from({ length: h }, (_, y) => y), end = Math.max(1, Math.round(w * 0.2));
  const left = grab(0, end, rows), right = grab(w - end, w, rows);
  const middle = left.length || right.length ? [] : grab(0, w, all);              // a tall or tiny box: use whatever is not ink
  const l = left.length ? wsMedianColor(left) : right.length ? wsMedianColor(right) : middle.length ? wsMedianColor(middle) : [255, 255, 255];
  const r = right.length ? wsMedianColor(right) : l;
  const hex = c => '#' + c.map(v => v.toString(16).padStart(2, '0')).join('');
  return Math.abs(l[0] - r[0]) + Math.abs(l[1] - r[1]) + Math.abs(l[2] - r[2]) > 9 ? `linear-gradient(to right, ${hex(l)}, ${hex(r)})` : hex(l);
}
function wsBgColor(it, ink) {
  try {
    const cv = $('wsPageCanvas'), ctx = cv.getContext('2d');
    const x0 = Math.max(0, Math.floor(it.x * cv.width)), y0 = Math.max(0, Math.floor(it.y * cv.height));
    const w = Math.max(1, Math.min(cv.width - x0, Math.ceil(it.w * cv.width))), h = Math.max(1, Math.min(cv.height - y0, Math.ceil(it.h * cv.height)));
    return wsBgFromPixels(ctx.getImageData(x0, y0, w, h).data, w, h, wsHexRgb(ink));
  } catch (_) { return '#ffffff'; }
}
// The page font is often narrower than the Arial, Times or Courier that stands in for it, so the same point size looks bigger.
// This measures the line's own words in the stand-in and returns how much smaller to draw it (never below 85%) so it takes the
// room the page gave it. The server does the same sum, so the box matches the downloaded file.
let wsMeasureCtx = null;
function wsFitFactor(it) {
  if (typeof it.fit === 'number' && it.fit > 0 && it.fit <= 1) return it.fit;   // the server's number: it can read the page font's letter heights
  try {
    const orig = wsPlain(it.orig), boxW = it.w * it.pw;
    if (!orig || !(boxW > 0)) return 1;
    wsMeasureCtx = wsMeasureCtx || document.createElement('canvas').getContext('2d');
    wsMeasureCtx.font = `${it.italic ? 'italic ' : ''}${it.bold ? 'bold ' : ''}${it.size}px ${WS_FONTS[wsFamilyFor(it.fontName)]}`;
    const measured = wsMeasureCtx.measureText(orig).width, ratio = measured > 0 ? boxW / measured : 1;
    return ratio >= 0.99 ? 1 : Math.max(0.85, ratio);
  } catch (_) { return 1; }
}
function wsApplyEdit(el, it) {
  const family = wsFamilyFor(it.fontName), t = el.querySelector('.ws-txt');
  t.style.fontFamily = WS_FONTS[family]; t.style.fontSize = `calc(${it.size * wsFitFactor(it)} * var(--ws-pt))`;
  t.style.color = it.color; t.style.fontWeight = it.bold ? '700' : '400'; t.style.fontStyle = it.italic ? 'italic' : 'normal';
  el.style.lineHeight = `calc(${it.h * it.ph} * var(--ws-pt))`; el.style.background = it.bg || '#fff';
  el.querySelector('.ws-txt').setAttribute('aria-label', `Edit this ${it.cell ? 'cell' : 'line'}. Original: ${it.orig || 'empty'}`);
  if (it.cell) wsShapeCell(el, it);
}
function wsMakeEditSpan(it) {
  const t = document.createElement('span');
  t.className = 'ws-txt'; t.contentEditable = 'true'; t.spellcheck = false; t.textContent = it.text || '';
  t.setAttribute('role', 'textbox'); if (it.cell) t.enterKeyHint = 'next';
  t.addEventListener('focus', () => { wsPick(it.id); wsUpdateFitNote(it, t.textContent); });
  t.addEventListener('input', () => wsUpdateFitNote(it, t.textContent));
  t.addEventListener('keydown', e => {
    if (it.cell) wsCellKey(e);
    else if (e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); t.blur(); }
  });
  t.addEventListener('paste', e => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain').replace(/\s+/g, ' ')); });
  t.addEventListener('blur', e => {
    const toPanel = e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('#wsInspector, #shList');
    if (toPanel) { WS.hold = true; wsCommitEdit(it, t); WS.hold = false; } else wsCommitEdit(it, t);
  });
  return t;
}
const wsRestyled = it => !!it.was && (!!it.bold !== it.was.bold || !!it.italic !== it.was.italic);
// Leaving the line commits it. Back to the original words and style means no change at all.
function wsCommitEdit(it, t) {
  if (!wsFind(it.id)) return;
  const text = wsPlain(t.textContent), top = WS.undo[WS.undo.length - 1], fresh = !!top && top.addId === it.id && !it.committed;
  if (text === wsPlain(it.orig) && !wsRestyled(it)) { if (fresh) wsDiscard(it.id); else if (it.text !== it.orig) wsRemove(it.id); else wsDiscard(it.id); return; }
  if (text === it.text) return;
  const patch = { text, label: text ? 'Text edit: “' + wsClip(text, 34) + '”' : (it.cell ? 'Cleared: “' : 'Remove line: “') + wsClip(wsPlain(it.orig), 30) + '”' };
  if (fresh) { Object.assign(it, patch); it.committed = true; wsChanged(); }        // the first edit of a new line joins the step that created it; later edits are their own steps
  else wsUpdate(it.id, patch);
}
function wsMayNotFit(it, text) {
  if (it.cell) { const el = wsObjEl(it.id), over = !!el && wsFitCell(el, it); $('wsCellNote').hidden = !over; return over; }
  const pg = WS.lineCache[it.page]; if (!pg) return false;
  const line = pg.lines.find(l => l.id === it.lineId); if (!line) return false;
  const [x0, y0, x1, y1] = line.bbox;
  let limit = pg.width - 18;
  pg.lines.forEach(o => { if (o.id !== line.id && o.bbox[0] >= x1 - 0.5 && o.bbox[1] < y1 && o.bbox[3] > y0) limit = Math.min(limit, o.bbox[0] - 2); });
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.font = `${it.italic ? 'italic ' : ''}${it.bold ? 'bold ' : ''}${it.size * wsFitFactor(it)}px ${WS_FONTS[wsFamilyFor(it.fontName)]}`;
  return ctx.measureText(text).width > limit - it.origin[0];
}
function wsUpdateFitNote(it, text) {
  const note = $('wsFitNote'); if (note) note.hidden = !wsMayNotFit(it, wsPlain(text));
}
const wsPt = size => Math.round(size * 10) / 10;
function wsCaretToEnd(t) { const s = getSelection(); s.selectAllChildren(t); s.collapseToEnd(); }
async function wsEditLine(lineId) {
  const pg = WS.lineCache[WS.cur], line = pg && pg.lines.find(l => l.id === lineId);
  if (!line || !line.editable) return;
  WS.cell = line.cell ? line.id : null;
  let it = WS.items.find(i => i.kind === 'textedit' && i.lineId === lineId), id;
  if (it) id = it.id;
  else {
    const [bx0, by0, bx1, by1] = line.bbox, frac = { x: bx0 / pg.width, y: by0 / pg.height, w: (bx1 - bx0) / pg.width, h: (by1 - by0) / pg.height };
    id = wsAdd({ kind: 'textedit', page: WS.cur, lineId, ...frac, orig: line.text, text: line.text, origin: line.origin, size: line.size, fit: line.fit, color: line.color,
      fontName: line.font, bold: line.bold, italic: line.italic, label: 'Text edit', was: { bold: !!line.bold, italic: !!line.italic }, cell: line.cell, meta: `${String(line.font).replace(/^[A-Z]{6}\+/, '')} ${wsPt(line.size)} pt`, bg: wsBgColor(frac, line.color) });
  }
  WS.selId = id; wsChanged();
  wsGrabFocus();                                              // iOS only opens the keyboard for focus gained inside the tap itself
  const page = WS.cur;
  await wsRevealEdit(id);                                     // zoom so the text is easy to read, before the keyboard opens
  if (WS.selId !== id || WS.cur !== page) { wsDropUnopened(id, page); return; }       // another line or page was asked for meanwhile
  const el = wsObjEl(id); if (el) { const t = el.querySelector('.ws-txt'); t.focus({ preventScroll: true }); if (line.cell) { wsCaretToEnd(t); wsRenderCellBar(); wsKeepCellInView(id); } else wsScrollIntoClear(id); }
}
// A line that was left while the page was still zooming to it. The caret never reached it, so nothing else would clear it away.
function wsDropUnopened(id, page) {
  const it = wsFind(id), now = wsFind(WS.selId), proxy = document.getElementById('wsFocusProxy');
  if (it && !it.committed && it.text === it.orig && !wsRestyled(it)) {
    WS.undo = WS.undo.filter(c => c.addId !== id); WS.items = WS.items.filter(i => i.id !== id); wsChanged();
  }
  if (WS.cur !== page) { if (proxy && now === it) proxy.blur(); }
  else if (now && now.cell) wsKeepCellInView(now.id); else if (now && now.kind === 'textedit') wsScrollIntoClear(now.id);
}
function wsRenderHot() {
  const hot = $('wsHot'); if (!hot) return;
  const pg = WS.tool === 'edit' ? WS.lineCache[WS.cur] : null;
  const edited = new Set(WS.items.filter(i => i.kind === 'textedit' && i.page === WS.cur).map(i => i.lineId));
  const lines = pg ? pg.lines.filter(l => !edited.has(l.id)) : [];
  const sig = pg ? WS.cur + ':' + lines.map(l => l.id).join(',') + '|' + WS.cell : '';
  if (hot.dataset.sig === sig) return;                              // nothing changed: leave the boxes alone so a click is never lost
  hot.dataset.sig = sig;
  // Boxes that stay keep their element. Pressing on one box can save the words in another, and a box replaced between
  // press and release would lose the tap.
  const doc = WS.name + ':' + WS.cur, have = new Map(hot.dataset.doc === doc ? [...hot.children].map(d => [d.dataset.lineId, d]) : []);
  hot.dataset.doc = doc;
  const keep = lines.map(l => {
    const d = have.get(l.id) || document.createElement('div'), [x0, y0, x1, y1] = l.bbox;
    d.className = 'ws-line' + (l.editable ? '' : ' off') + (l.cell ? ' ws-incellbox' : '') + (l.id === WS.cell ? ' on' : ''); d.dataset.lineId = l.id;
    d.style.left = x0 / pg.width * 100 + '%'; d.style.top = y0 / pg.height * 100 + '%';
    d.style.width = (x1 - x0) / pg.width * 100 + '%'; d.style.height = (y1 - y0) / pg.height * 100 + '%';
    if (l.editable) d.title = l.cell ? 'Edit this cell' : 'Click to edit this line'; else d.title = WS_OFF_WHY[l.reason] || 'This line cannot be edited';
    return d;
  });
  const kept = new Set(keep);
  [...hot.children].forEach(d => { if (!kept.has(d)) d.remove(); });
  keep.forEach((d, i) => { if (hot.children[i] !== d) hot.insertBefore(d, hot.children[i] || null); });
}
$('wsHot').addEventListener('click', e => { const d = e.target.closest('.ws-line'); if (d && !d.classList.contains('off')) wsEditLine(d.dataset.lineId); });

/* ── Text style controls ── */
function wsStyleTarget() {
  const sel = WS.selId !== null ? wsFind(WS.selId) : null;
  return sel && sel.kind === 'text' ? sel : null;
}
// quiet: do not redraw the panel (a size is being typed). Style changes to one box merge into one undo step.
function wsSetSpec(patch, quiet) {
  const it = wsStyleTarget();
  if (!it) { Object.assign(WS.defaults, patch); if (!quiet) wsRenderInspector(); return; }
  const spec = { ...it.spec, ...patch };
  WS.hold = !!quiet;
  wsUpdate(it.id, { spec, meta: wsMeta(it.ref, spec) }, quiet ? 'style:' + it.id : undefined);   // only typed sizes merge; each click is its own step
  WS.hold = false;
}
function wsRefocusText() {
  const it = wsStyleTarget(), el = it && wsObjEl(it.id);
  if (el) el.querySelector('.ws-txt').focus();
}
function wsRefreshSizeNote() {
  const it = wsStyleTarget(), spec = it ? it.spec : WS.defaults, ref = it ? it.ref : WS.lastRef;
  const note = $('wsInspector').querySelector('[data-ws-size-note]'), inp = $('wsInspector').querySelector('input[data-ws-k="size"]');
  if (!note || !inp) return;
  inp.classList.toggle('auto', spec.size === 'match');
  note.innerHTML = spec.size === 'match' ? '<span class="ws-hint">same as page</span>' : `<button class="ws-link" type="button" data-ws-reset>Same as page (${ref.size} pt)</button>`;
}
$('wsInspector').addEventListener('click', e => {
  const it = wsStyleTarget(), spec = it ? it.spec : WS.defaults, ref = it ? it.ref : WS.lastRef;
  let b;
  if ((b = e.target.closest('[data-ws-color]'))) { wsSetSpec({ color: b.dataset.wsColor }); wsRefocusText(); }
  else if ((b = e.target.closest('[data-ws-edit-style]'))) {
    const it = WS.selId !== null ? wsFind(WS.selId) : null;
    if (it && it.kind === 'textedit') {
      const key = b.dataset.wsEditStyle, el = wsObjEl(it.id), t = el && el.querySelector('.ws-txt'), typed = t ? wsPlain(t.textContent) : it.text;
      if (typed !== it.text && typed !== wsPlain(it.orig)) wsCommitEdit(it, t);      // new words are their own undo step
      const patch = { text: typed, [key]: !it[key], label: typed === wsPlain(it.orig) ? 'Text edit: “' + wsClip(typed, 34) + '”' : it.label }, top = WS.undo[WS.undo.length - 1];
      if (top && top.addId === it.id && !it.committed) { Object.assign(it, patch); it.committed = true; wsChanged(); } else wsUpdate(it.id, patch);      // joins the step that opened the line, as the first words do
      if (t) t.focus();
    }
  }
  else if ((b = e.target.closest('[data-ws-style]'))) { wsSetSpec({ [b.dataset.wsStyle]: !spec[b.dataset.wsStyle] }); wsRefocusText(); }
  else if ((b = e.target.closest('[data-ws-step]'))) {
    const cur = spec.size === 'match' ? ref.size : +spec.size;
    wsSetSpec({ size: Math.min(96, Math.max(6, cur + (+b.dataset.wsStep))) }); wsRefocusText();
  }
  else if (e.target.closest('[data-ws-reset]')) { wsSetSpec({ size: 'match' }); wsRefocusText(); }
  else if (e.target.closest('[data-ws-usedefault]')) { WS.defaults = { ...spec }; toast('New text boxes will use this style.'); }
  else if (e.target.closest('[data-ws-choose]')) { $('wsImageInput').click(); }
  else if (e.target.closest('[data-ws-newsig]')) { WS.sig = null; wsRenderInspector(); toast('Tap or click the page to add a different signature.', 'info'); }
});
// The caret stays in the line while its style is changed: leaving it would drop a line whose words are still the same
$('wsInspector').addEventListener('mousedown', e => { if (e.target.closest('[data-ws-edit-style]')) e.preventDefault(); });
$('wsInspector').addEventListener('change', e => {
  const k = e.target.dataset && e.target.dataset.wsK;
  if (k === 'font') { wsSetSpec({ font: e.target.value }); wsRefocusText(); }
  else if (k === 'size') { const v = Math.min(96, Math.max(6, +e.target.value || 11)); e.target.value = v; wsSetSpec({ size: v }, true); wsRefreshSizeNote(); }
});
$('wsInspector').addEventListener('input', e => {
  if (!(e.target.dataset && e.target.dataset.wsK === 'size')) return;
  const v = +e.target.value;
  if (v >= 6 && v <= 96) { wsSetSpec({ size: v }, true); wsRefreshSizeNote(); }
});

// Clicking the page with the Add text tool places a box that copies the text nearest to the click
async function wsPlaceText(x, y) {
  const pg = WS.cur;                                                  // the page that was clicked, kept across the lookup
  const ref = await wsTextRefAt(pg, y);
  WS.lastRef = ref;
  const id = wsAdd({ kind: 'text', page: pg, x, y, w: 0, h: 0, text: '', spec: { ...WS.defaults }, ref, label: 'Text box', meta: wsMeta(ref, WS.defaults) });
  WS.selId = id; wsChanged();
  const el = wsObjEl(id); if (el) el.querySelector('.ws-txt').focus();      // only exists if that page is still shown
}
// A finger that comes down may be about to scroll or pinch, so on a touch screen the page waits for the tap to be over.
// Redact is the exception: there a finger draws the box, and two fingers scroll and zoom.
let wsFinger = false;
document.querySelector('#wsStage .ws-page').addEventListener('pointerdown', e => {
  wsFinger = e.pointerType === 'touch';
  if (!wsFinger || WS.tool === 'redact' || WS.tool === 'select') wsPressPage(e);
});
document.querySelector('#wsStage .ws-page').addEventListener('click', e => { if (wsFinger && WS.tool !== 'redact' && WS.tool !== 'select') wsPressPage(e); });
function wsPressPage(e) {
  if (e.button !== 0) return;
  const markEl = e.target.closest('.ws-mark');
  if (WS.tool === 'mark' && markEl) { e.preventDefault(); wsRemove(+markEl.dataset.id); return; }     // click a highlight again to remove it
  if (e.target.closest('.ws-obj')) return;
  if (WS.tool === 'select') { wsPick(null); return; }
  const lr0 = wsLayerRect(), fx = Math.min(1, Math.max(0, (e.clientX - lr0.left) / lr0.width)), fy = Math.min(1, Math.max(0, (e.clientY - lr0.top) / lr0.height));
  if (WS.tool === 'image') { e.preventDefault(); wsPlaceImage(fx, fy); return; }
  if (WS.tool === 'sign') { e.preventDefault(); wsPlaceSign(fx, fy); return; }
  if (WS.tool === 'redact') { e.preventDefault(); wsStartRedact(e, fx, fy); return; }
  if (WS.tool === 'mark') { e.preventDefault(); wsMarkAt(fx, fy); return; }
  if (WS.tool === 'watermark') { e.preventDefault(); if (wsWhole('watermark')) wsSetWhole('watermark', { x: fx, y: fy }); else wsAddWhole('watermark', { x: fx, y: fy }); return; }
  if (WS.tool !== 'text') return;
  e.preventDefault();
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();     // commits (or discards) the box being edited
  const lr = wsLayerRect();
  wsPlaceText(Math.min(0.96, Math.max(0, (e.clientX - lr.left) / lr.width)), Math.min(0.97, Math.max(0, (e.clientY - lr.top) / lr.height)));
}

/* ── Image and Sign ── */
function wsPlacePicture(kind, src, ratio, label, wFrac, cx, cy, thumb) {
  const lr = wsLayerRect();
  let w = wFrac, h = w * lr.width * ratio / lr.height;
  if (h > 0.9) { w = w * 0.9 / h; h = 0.9; }                          // never taller than the page
  const x = Math.min(Math.max(0, cx - w / 2), 1 - w), y = Math.min(Math.max(0, cy - h / 2), Math.max(0, 1 - h));
  const id = wsAdd({ kind, page: WS.cur, x, y, w, h, src, thumb, label });
  WS.selId = id; wsChanged();
  return id;
}
function wsPlaceImage(fx, fy) {
  if (!WS.pendingImage) { toast('Choose a picture first.', 'error'); return; }
  const im = WS.pendingImage;
  wsPlacePicture('image', im.src, im.ratio, 'Image: ' + im.name, 0.25, fx, fy, im.thumb);
  WS.pendingImage = null; WS.tool = 'select'; wsRenderPanels();       // placed: back to Select so the picture can be moved straight away
}
function wsPlaceSign(fx, fy) {
  if (!WS.sig) { WS.signPoint = { fx, fy }; wsOpenSign(); return; }
  wsPlacePicture('sign', WS.sig.src, WS.sig.ratio, 'Signature', 0.24, fx, fy, WS.sig.thumb);
}
$('wsImageInput').addEventListener('change', async e => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  if (!/^image\//.test(file.type)) { toast(`${file.name} is not a picture. Please choose a photo, such as a JPG or PNG.`, 'error'); return; }
  if (!okSize(file)) return;
  try {
    const src = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(file); });
    const im = await new Promise((res, rej) => { const el = new Image(); el.onload = () => res(el); el.onerror = () => rej(new Error('This picture could not be opened.')); el.src = src; });
    const w = im.naturalWidth, h = im.naturalHeight, k = Math.min(1, WS_MAX_EDGE / Math.max(w, h));
    let keep = src, source = im;
    if (k < 1) {                                                       // a phone photo is far sharper than a page can show: scale it down so editing stays quick
      const cv = document.createElement('canvas'); cv.width = Math.round(w * k); cv.height = Math.round(h * k);
      cv.getContext('2d').drawImage(im, 0, 0, cv.width, cv.height);
      keep = cv.toDataURL(file.type === 'image/png' ? 'image/png' : 'image/jpeg', 0.9); source = cv;
    }
    WS.pendingImage = { src: keep, thumb: wsThumbOf(source), ratio: h / w, name: file.name };
    wsRenderInspector(); toast('Tap or click the page to place it.', 'info');
  } catch (err) { toast(friendlyError(err, 'open this picture'), 'error'); }
});

const WS_MAX_EDGE = 2000;
// A small picture for the Changes list, so the list never holds a full size copy
function wsThumbOf(source) {
  const w = source.naturalWidth || source.width, h = source.naturalHeight || source.height, k = Math.min(1, 96 / Math.max(w, h));
  const cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(w * k)); cv.height = Math.max(1, Math.round(h * k));
  cv.getContext('2d').drawImage(source, 0, 0, cv.width, cv.height);
  return cv.toDataURL('image/png');
}

// The signature pad. The finished signature is trimmed to its ink and saved as a transparent PNG.
const WS_PAD = { drawing: false, ink: false };
function wsPadCtx() { return $('wsSignPad').getContext('2d'); }
function wsPadClear() { const cv = $('wsSignPad'); wsPadCtx().clearRect(0, 0, cv.width, cv.height); WS_PAD.ink = false; }
function wsOpenSign() {
  wsPadClear(); wsSignTabs.clear(); WS.opener = document.activeElement; show($('wsSignDialog'));
  (wsSignTabs.mode === 'draw' ? $('wsSignPad') : $('wsSignDialog').querySelector('[data-sig-choose]')).focus();
}
function wsCloseSign() { const was = !$('wsSignDialog').classList.contains('hidden'); hide($('wsSignDialog')); WS.signPoint = null; wsSignTabs.clear(); if (was) wsFocusBack(); }
function wsFocusBack() { const o = WS.opener; WS.opener = null; if (o && o.isConnected && o.focus && o !== document.body) o.focus(); }
// Clear belongs to the pad. A picture is swapped with its own button.
const wsSignTabs = sigTabs($('wsSignDialog'), () => $('wsSignClear').classList.toggle('hidden', wsSignTabs.mode !== 'draw'));
(function wsInitPad() {
  const cv = $('wsSignPad'), ctx = wsPadCtx();
  ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = 5; ctx.strokeStyle = '#1d3d8f';
  const at = e => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * cv.width / r.width, (e.clientY - r.top) * cv.height / r.height]; };
  cv.addEventListener('pointerdown', e => {
    e.preventDefault(); cv.setPointerCapture(e.pointerId); WS_PAD.drawing = true; WS_PAD.ink = true;
    const [x, y] = at(e); ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 0.01, y); ctx.stroke();
  });
  cv.addEventListener('pointermove', e => { if (!WS_PAD.drawing) return; const [x, y] = at(e); ctx.lineTo(x, y); ctx.stroke(); });
  const end = () => { WS_PAD.drawing = false; };
  cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
})();
$('wsSignClear').addEventListener('click', wsPadClear);
$('wsSignCancel').addEventListener('click', wsCloseSign);
$('wsSignDialog').addEventListener('click', e => { if (e.target.id === 'wsSignDialog') wsCloseSign(); });
$('wsSignUse').addEventListener('click', () => {
  if (wsSignTabs.mode === 'picture' && wsSignTabs.busy) { toast('Your picture is still opening. Please give it a moment.', 'info'); return; }
  const drawn = wsSignTabs.mode === 'draw', cropped = !drawn ? wsSignTabs.picture() : WS_PAD.ink ? sigTrim($('wsSignPad')) : null;
  if (!cropped) { toast(drawn ? 'Draw your signature first.' : 'Choose a picture of your signature first.', 'error'); return; }
  WS.sig = { src: cropped.toDataURL('image/png'), ratio: cropped.height / cropped.width, thumb: wsThumbOf(cropped) };
  const pt = WS.signPoint; wsCloseSign();
  if (pt) wsPlaceSign(pt.fx, pt.fy);
});
// Keep Tab inside whichever dialog is open
document.addEventListener('keydown', e => {
  if (e.key !== 'Tab') return;
  const m = document.querySelector('.ws-scrim:not(.hidden) .ws-modal'); if (!m) return;
  const f = [...m.querySelectorAll('button, input, select, textarea, [tabindex="0"]')].filter(x => !x.disabled && x.tabIndex >= 0 && x.offsetParent !== null);
  if (!f.length) return;
  const i = f.indexOf(document.activeElement);
  if (!m.contains(document.activeElement)) { e.preventDefault(); f[0].focus(); }
  else if (e.shiftKey && i === 0) { e.preventDefault(); f[f.length - 1].focus(); }
  else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
});
// Closes whichever dialog is open, as its Cancel would. True if there was one. Escape and the Back button both use it.
function wsCloseTop() {
  if (shClose()) return true;
  if (wsChoice) wsEndChoice('cancel');
  else if (!$('wsNotice').classList.contains('hidden')) wsCloseNotice(false);
  else if (!$('wsSignDialog').classList.contains('hidden')) wsCloseSign();
  else if (!$('wsDialog').classList.contains('hidden')) wsCloseDialog();
  else return false;
  return true;
}
document.addEventListener('keydown', e => { if (e.key === 'Escape' && wsCloseTop()) e.preventDefault(); });

/* ── Edit text: the server notice and line detection ── */
let wsNoticeAnswer = null;                       // resolves true or false when the notice is answered
function wsAskNotice() {
  return new Promise(resolve => {
    wsNoticeAnswer = resolve;
    WS.opener = document.activeElement; show($('wsNotice')); $('wsNoticeGo').focus();
  });
}
function wsCloseNotice(answer, giveBack = true) {
  const was = !$('wsNotice').classList.contains('hidden');
  hide($('wsNotice'));
  const done = wsNoticeAnswer; wsNoticeAnswer = null;
  if (done) done(answer);
  if (was && giveBack) wsFocusBack();
}
$('wsNoticeGo').addEventListener('click', () => wsCloseNotice(true));
$('wsNoticeCancel').addEventListener('click', () => wsCloseNotice(false));
$('wsNotice').addEventListener('click', e => { if (e.target.id === 'wsNotice') wsCloseNotice(false); });

// True when the text lines of every page are in WS.lineCache. Asks first, once per document, and uploads only after a yes.
async function wsEnsureLines() {
  if (!WS.pages.length) return false;
  if (Object.keys(WS.lineCache).length === WS.pages.length) return true;
  const bytes = WS.bytes;
  if (!WS.serverOk) {
    if (!(await wsAskNotice()) || WS.bytes !== bytes) return false;
    WS.serverOk = true;
  }
  loading(true, 'Finding the text on every page…');
  try {
    const found = await wsServerLines(bytes, WS.name);
    if (WS.bytes !== bytes) return false;                              // another PDF was opened meanwhile
    found.pages.forEach(pg => { WS.lineCache[pg.pageIndex] = wsWithCells(pg); });
    return true;
  } catch (e) {
    if (WS.bytes === bytes) {
      if (e instanceof SrvCancelled) toast('Cancelled. You can keep editing everything else.', 'info', 3000);
      else toast(e.message || 'The server could not read this file.', 'error', 7000);
    }
    return false;
  } finally { loading(false); }
}
async function wsStartEditTool() {
  WS.tool = 'select'; wsRenderPanels(); wsRenderLayer();
  const bytes = WS.bytes;
  if (await wsEnsureLines() && WS.bytes === bytes) { WS.tool = 'edit'; wsRenderPanels(); }
}

/* ── Redact and Mark up ── */
// Text lines of a page as boxes in fractions of the page
async function wsLinesOf(pageIdx) {
  const info = await wsPageText(pageIdx);
  return info.lines.map(l => ({ ...l.box, str: l.str }));
}
async function wsMarkAt(fx, fy) {
  const pg = WS.cur, lines = await wsLinesOf(pg), tol = 0.004;
  const hit = lines.find(l => fx >= l.x - tol && fx <= l.x + l.w + tol && fy >= l.y - tol && fy <= l.y + l.h + tol);
  if (!hit) return;
  const id = wsAdd({ kind: 'mark', page: pg, x: hit.x, y: hit.y, w: hit.w, h: hit.h, label: 'Highlight: “' + wsClip(hit.str.trim(), 30) + '”' });
  WS.selId = id; wsChanged();
}
let wsRedactDrag = null;
function wsFrac(e) {
  const lr = wsLayerRect();
  return [Math.min(1, Math.max(0, (e.clientX - lr.left) / lr.width)), Math.min(1, Math.max(0, (e.clientY - lr.top) / lr.height))];
}
function wsDropRedact() { if (wsRedactDrag) { wsRedactDrag.el.remove(); wsRedactDrag = null; } }
function wsStartRedact(e, fx, fy) {
  wsDropRedact();
  if (!e.isPrimary) return;                                                // a second finger: this is a pinch, not a box
  const el = document.createElement('div');
  el.className = 'ws-obj ws-redact ws-drag'; el.style.pointerEvents = 'none'; $('wsLayer').appendChild(el);
  wsRedactDrag = { x0: fx, y0: fy, x1: fx, y1: fy, el };
  e.currentTarget.setPointerCapture(e.pointerId);
}
function wsMoveRedact(e) {
  if (!wsRedactDrag) return;
  const d = wsRedactDrag, [fx, fy] = wsFrac(e);
  d.x1 = fx; d.y1 = fy;
  d.el.style.left = Math.min(d.x0, d.x1) * 100 + '%'; d.el.style.top = Math.min(d.y0, d.y1) * 100 + '%';
  d.el.style.width = Math.abs(d.x1 - d.x0) * 100 + '%'; d.el.style.height = Math.abs(d.y1 - d.y0) * 100 + '%';
}
// Many redactions as one undo step (Find text), each with the size of its own page
function wsAddMany(list) {
  const items = list.map(i => ({ ...i, id: ++WS.seq }));
  wsRun({ op: 'add', items, at: WS.items.length });
  return items.map(i => i.id);
}
// Click a line: a box over that line of text, a point of room on every side
async function wsRedactLineAt(fx, fy) {
  const pg = WS.cur, bytes = WS.bytes;
  const info = await wsPageText(pg), vp = info.pg.getViewport({ scale: 1 });
  if (WS.bytes !== bytes) return;
  const tol = 0.004, hit = info.lines.find(l => fx >= l.box.x - tol && fx <= l.box.x + l.box.w + tol && fy >= l.box.y - tol && fy <= l.box.y + l.box.h + tol);
  if (!hit) { toast('No text on this spot. Drag to draw a box instead.', 'info'); return; }
  const padX = 1 / vp.width, padY = 1 / vp.height, b = hit.box;
  const x = Math.max(0, b.x - padX), y = Math.max(0, b.y - padY);
  const id = wsAdd({ kind: 'redact', page: pg, x, y, w: Math.min(1 - x, b.w + 2 * padX), h: Math.min(1 - y, b.h + 2 * padY), pw: vp.width, ph: vp.height,
                     label: 'Redaction: “' + wsClip(hit.str.trim(), 30) + '”' });
  WS.selId = id; wsChanged();
}
// Where a search word sits inside one piece of text. The text is measured in a standard font and its share of the
// piece's real width is used, so the box follows the word closely; the box gets a point of room on each side.
function wsMatchBoxes(line, query, vp) {
  const out = [], hay = line.str.toLowerCase(), upright = line.box.h * vp.height < line.size * 2.4;
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.font = `${line.size}px ${WS_FONTS[wsFamilyFor('', line.generic)]}`;
  const total = ctx.measureText(line.str).width || 1, padX = 1 / vp.width;
  for (let i = hay.indexOf(query); i >= 0; i = hay.indexOf(query, i + query.length)) {
    let x = line.box.x, w = line.box.w;
    if (upright) {
      const a = ctx.measureText(line.str.slice(0, i)).width / total, b = ctx.measureText(line.str.slice(0, i + query.length)).width / total;
      x = line.box.x + line.box.w * a; w = line.box.w * (b - a);
      x = i === 0 ? line.box.x : x - padX; w = (i + query.length >= line.str.length ? line.box.x + line.box.w - x : w + (i === 0 ? padX : 2 * padX));
    }                                                              // text that is turned is boxed whole, which is safe
    x = Math.max(0, x); w = Math.min(1 - x, w);
    out.push({ x, y: Math.max(0, line.box.y - 1 / vp.height), w, h: line.box.h + 2 / vp.height });
  }
  return out;
}
async function wsFindAndMark() {
  const query = WS.findQuery.trim().toLowerCase(), bytes = WS.bytes;
  const note = text => { WS.findNote = text; const el = $('wsFindNote'); if (el) el.textContent = text; };
  if (!WS.pages.length) return;
  if (!query) { note('Type something to find.'); return; }
  const found = [];
  for (let i = 0; i < WS.pages.length; i++) {
    const info = await wsPageText(i);
    if (WS.bytes !== bytes) return;                                // another PDF was opened meanwhile
    const vp = info.pg.getViewport({ scale: 1 });
    for (const l of info.lines) for (const b of wsMatchBoxes(l, query, vp)) found.push({ kind: 'redact', page: i, ...b, pw: vp.width, ph: vp.height, label: 'Redaction: “' + wsClip(WS.findQuery.trim(), 30) + '”' });
  }
  if (!found.length) { note('No matches. Scanned pages have no text to search.'); return; }
  const pages = new Set(found.map(f => f.page)).size;
  note(`Marked ${found.length} match${found.length === 1 ? '' : 'es'} on ${pages} page${pages === 1 ? '' : 's'}. Check each box before you download.`);
  wsAddMany(found);
  if (!found.some(f => f.page === WS.cur)) wsGoto(found[0].page);
}
$('wsInspector').addEventListener('input', e => { if (e.target.id === 'wsFindText') WS.findQuery = e.target.value; });
$('wsInspector').addEventListener('keydown', e => { if (e.target.id === 'wsFindText' && e.key === 'Enter') { e.preventDefault(); WS.findQuery = e.target.value; wsFindAndMark(); } });
$('wsInspector').addEventListener('click', e => { if (e.target.closest('[data-ws-find]')) { const inp = $('wsFindText'); if (inp) WS.findQuery = inp.value; wsFindAndMark(); } });

function wsEndRedact() {
  if (!wsRedactDrag) return;
  const d = wsRedactDrag; wsRedactDrag = null; d.el.remove();
  const lr = wsLayerRect(), w = Math.abs(d.x1 - d.x0), h = Math.abs(d.y1 - d.y0);
  if (w * lr.width < 8 || h * lr.height < 6) { wsRedactLineAt(d.x0, d.y0); return; }       // a click, not a drag: redact the line under it
  const id = wsAdd({ kind: 'redact', page: WS.cur, x: Math.min(d.x0, d.x1), y: Math.min(d.y0, d.y1), w, h,
                     label: `Redaction, ${Math.round(w * WS.vp.width)} by ${Math.round(h * WS.vp.height)} pt` });
  WS.selId = id; wsChanged();
}

/* ── Export ──
   Items become the overlays buildPdf already understands. Text edits and redactions go to the server in one
   request (edits first, then redactions, as real removal, so no page is flattened); the server's file is then
   opened again and everything else (added text, images, signatures, highlights) is drawn on top on this device.
   Without server steps it is one buildPdf call. If the person chooses to skip the server steps, redactions fall back
   to the old device method: the first pass flattens only the pages that have them, the second draws the rest on top. */
function wsToOverlay(it, vp, imgEl, pageIdx) {
  if (wsIsWhole(it)) return wsWholeOverlay(it, vp, pageIdx);
  const x = it.x * vp.width, y = it.y * vp.height, w = (it.w || 0) * vp.width, h = (it.h || 0) * vp.height;
  if (it.kind === 'text') {
    const r = wsResolveStyle(it.spec, it.ref);
    return { type: 'text', text: it.text, size: r.size, x, y, padX: WS_PAD_X, padY: WS_PAD_Y, lineHeight: WS_LINE, color: r.color, font: r.font, bold: r.bold, italic: r.italic };
  }
  if (it.kind === 'image')  return { type: 'image', imgEl, opacity: 1, x, y, w, h };
  if (it.kind === 'sign')   return { type: 'signature', imgEl, x, y, w, h };
  if (it.row) return { type: 'annotation', tool: 'highlight', solid: true, color: WS_ROW_COLOR, size: 1, x, y, w, h };
  if (it.kind === 'redact') return { type: 'redact', x, y, w, h, color: '#000000' };
  return { type: 'annotation', tool: 'highlight', color: '#ffe94d', size: 1, x, y, w, h };       // mark
}
// Resolves { bytes, report }. report is empty unless the server was used.
async function wsExport({ skipServer = false } = {}) {
  const pics = new Map();
  const picture = src => {
    if (!pics.has(src)) pics.set(src, new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('A picture could not be read.')); im.src = src; }));
    return pics.get(src);
  };
  const isRedact = it => it.kind === 'redact';
  const usable = it => it.kind !== 'textedit' && !((it.kind === 'text' || it.kind === 'watermark') && !String(it.text || '').trim()) && !(wsIsWhole(it) && !wsWholePages(it));     // text edits go to the server; an empty text box adds nothing
  const overlaysFor = async (pageIdx, desc, pick) => {
    const vp = (await desc.pdfJsDoc.getPage(desc.pageNum)).getViewport({ scale: 1 }), out = [];
    for (const it of wsItemsOf(pageIdx)) if (pick(it) && usable(it)) out.push(wsToOverlay(it, vp, it.src ? await picture(it.src) : null, pageIdx));
    return out;
  };
  const withOverlays = (pages, pick) => Promise.all(pages.map(async (d, i) => ({ ...d, overlays: await overlaysFor(i, d, pick) })));
  const drawOnTop = async (bytes, pick) => {                                         // opens a built file again and draws the picked items on it
    const doc2 = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
    const pages2 = Array.from({ length: doc2.numPages }, (_, i) => ({ pdfJsDoc: doc2, pageNum: i + 1, rotation: 0, overlays: [] }));
    return buildPdf(await withOverlays(pages2, pick));
  };

  const jobs = wsEditJobs();
  if (!skipServer && (jobs.edits.length || jobs.redactions.length)) {
    const { bytes, report } = await wsServerApply(WS.bytes, WS.name, jobs.edits, jobs.redactions);
    if (!WS.items.some(it => !isRedact(it) && usable(it))) return { bytes, report };
    return { bytes: await drawOnTop(bytes, it => !isRedact(it)), report };
  }
  if (!WS.items.some(isRedact)) return { bytes: await buildPdf(await withOverlays(WS.pages, () => true)), report: [] };
  const first = await buildPdf(await withOverlays(WS.pages, isRedact));              // pass 1: redactions only
  if (!WS.items.some(it => !isRedact(it) && usable(it))) return { bytes: first, report: [] };
  return { bytes: await drawOnTop(first, it => !isRedact(it)), report: [] };         // pass 2: everything else, on top
}

// What the server steps need: text edits and redactions, in the server's shape (positions in points)
function wsEditJobs() {
  const edits = WS.items.filter(i => i.kind === 'textedit').map(i => ({ id: i.lineId, page: i.page, newText: i.text, size: i.size, color: i.color, bold: !!i.bold, italic: !!i.italic }));
  const redactions = WS.items.filter(i => i.kind === 'redact').map(i => ({
    id: 'r' + i.id, page: i.page, color: '#000000',
    bbox: [i.x * i.pw, i.y * i.ph, (i.x + i.w) * i.pw, (i.y + i.h) * i.ph],
  }));
  return { edits, redactions };
}

function wsOpenDialog() {
  if (WS.busy) return;                                       // a Download is already running
  const count = st => WS.items.filter(i => wsStage(i.kind) === st).length;
  const steps = [                                            // only what this download will really do
    [1, 'Text edits', 'Changed words are replaced on our server, and the old words are removed from the file.', true],
    [2, 'Redactions', 'Content under each black box is removed for real on our server. Pages stay selectable.', true],
    [3, 'Added items', 'Text boxes, images, signatures, highlights, watermarks and page numbers go on top, as real text where possible.', false],
  ].filter(([st]) => count(st));
  const pages = WS.pages.filter((_, i) => wsItemsOf(i).length).length, n = WS.items.length, usesServer = count(1) + count(2) > 0;
  $('wsDialogSub').textContent = `${n} change${n === 1 ? '' : 's'} across ${pages} page${pages === 1 ? '' : 's'}${steps.length > 1 ? ', applied in this order:' : '.'}`;
  $('wsSteps').innerHTML = steps.map(([st, name, desc, server], i) =>
    `<li><span class="ws-num">${i + 1}</span><span><strong>${name} (${count(st)})</strong> ${server ? '<span class="ws-badge ws-srv">Server</span>' : '<span class="ws-badge">On this device</span>'}<br><span class="ws-hint">${desc}</span></span></li>`).join('');
  $('wsDialogNote').textContent = usesServer
    ? `${count(1) && count(2) ? 'Text edits and redactions' : count(1) ? 'Text edits' : 'Redactions'} send your PDF to our server over HTTPS. It is deleted as soon as the answer is back.${count(3) ? ' The rest happens on this device.' : ''}`
    : 'Everything happens on this device. Nothing is uploaded.';
  WS.opener = document.activeElement; show($('wsDialog')); $('wsDialogGo').focus();
}
function wsCloseDialog(giveBack = true) { const was = !$('wsDialog').classList.contains('hidden'); hide($('wsDialog')); if (was && giveBack) wsFocusBack(); }

/* Report and failure panels: a question with a few answers. Escape or a click outside answers "cancel". */
let wsChoice = null;
function wsChoose(id, focusId) {
  return new Promise(resolve => { wsChoice = { id, resolve }; WS.opener = document.activeElement; show($(id)); $(focusId).focus(); });
}
function wsEndChoice(answer) {
  if (!wsChoice) return;
  const { id, resolve } = wsChoice; wsChoice = null; hide($(id)); resolve(answer); wsFocusBack();
}
document.addEventListener('click', e => {
  if (!wsChoice) return;
  const b = e.target.closest(`#${wsChoice.id} [data-ws-answer]`);
  if (b) wsEndChoice(b.dataset.wsAnswer); else if (e.target.id === wsChoice.id) wsEndChoice('cancel');
});

const wsItemOfLine = id => WS.items.find(i => i.kind === 'textedit' && i.lineId === id);
async function wsShowReport(report) {
  const skipped = report.filter(r => r.status === 'skipped');
  $('wsReportTitle').textContent = skipped.length ? `${skipped.length} edit${skipped.length === 1 ? '' : 's'} could not be applied` : 'What the server did';
  $('wsReportSub').textContent = skipped.length ? 'Those lines stay as they were. You can go back and shorten the new text, or download without them.' : 'Check this before you save.';
  $('wsReportList').innerHTML = report.map(r => {
    const it = wsItemOfLine(r.id), name = it ? wsClip(wsPlain(it.orig) || wsPlain(it.text), 40) : r.id;
    return `<li class="${r.status === 'skipped' ? 'off' : ''}"><span class="ws-num">${r.status === 'skipped' || (r.missing || []).length ? '!' : '✓'}</span><span><strong>${it ? 'Page ' + (it.page + 1) + ': ' : ''}“${escHtml(name)}”</strong><br><span class="ws-hint">${escHtml(r.note || '')}</span></span></li>`;
  }).join('');
  $('wsReportBack').textContent = skipped.length ? 'Go back and shorten' : 'Keep editing';
  $('wsReportGo').textContent = skipped.length ? 'Download without them' : 'Download PDF';
  return wsChoose('wsReport', 'wsReportGo');
}
async function wsShowFailure(message) {
  const { edits, redactions } = wsEditJobs();
  $('wsFailMsg').textContent = message;
  $('wsFailList').innerHTML =
    `<li class="${edits.length ? '' : 'off'}"><span class="ws-num">1</span><span><strong>Text edits (${edits.length})</strong><br><span class="ws-hint">Would be left out. The old words stay in the file.</span></span></li>` +
    `<li class="${redactions.length ? '' : 'off'}"><span class="ws-num">2</span><span><strong>Redactions (${redactions.length})</strong><br><span class="ws-hint">Would be done on this device instead: pages with redactions become pictures.</span></span></li>`;
  return wsChoose('wsFail', 'wsFailRetry');
}
async function wsRunDownload() {
  if (WS.busy) return;
  WS.busy = true;
  const bytes = WS.bytes, name = WS.name;                    // the document this Download is for
  try { await wsRunDownloadFor(bytes, name); } finally { WS.busy = false; loading(false); }
}
async function wsRunDownloadFor(bytes, name) {
  wsCloseDialog();
  let skipServer = false;
  for (;;) {
    if (WS.bytes !== bytes) return;                          // another PDF was opened: this result is no longer wanted
    loading(true, 'Building PDF…');
    const mark = toolMark('edit');
    let out;
    try { out = await wsExport({ skipServer }); }
    catch (e) {
      loading(false);
      if (WS.bytes !== bytes) return;
      if (e instanceof SrvCancelled) { toast('Cancelled. Your changes are all still here.', 'info', 3000); return; }
      if (e instanceof WsServerError) {
        const answer = await wsShowFailure(e.message);
        if (answer === 'retry') continue;
        if (answer === 'skip') { skipServer = true; continue; }
        return;                                                   // keep editing: every change is still here
      }
      console.warn(e); toast(friendlyError(e, 'build your PDF'), 'error', 7000); return;
    }
    loading(false);
    if (WS.bytes !== bytes) return;
    if (out.report.length && (await wsShowReport(out.report)) !== 'go') return;
    const outName = name.replace(/\.pdf$/i, '') + '-edited.pdf';
    dlBytes(out.bytes, outName);
    if (!skipServer || !wsEditJobs().edits.length) CARRY.saved.edit = mark;       // text edits left out are still only here
    toast(`Your PDF is ready. ${lookFor(outName)} Your changes are still here if you want to keep editing.`, 'success', 7000);
    return;
  }
}
$('wsDownload').addEventListener('click', wsOpenDialog);
$('wsDialogCancel').addEventListener('click', () => wsCloseDialog());
$('wsDialogGo').addEventListener('click', wsRunDownload);
$('wsDialog').addEventListener('click', e => { if (e.target.id === 'wsDialog') wsCloseDialog(); });

/* ── Wiring ── */
$('openWorkspace').addEventListener('click', wsOpen);
$('wsChange').addEventListener('click', () => {
  const pick = () => $('wsFileInput').click();
  if (!WS.items.length || wsKeepSafe()) { pick(); return; }
  const n = WS.items.length;                                                           // unsaved changes: ask first
  shAsk({ title: 'Keep your changes?', text: `They are not downloaded yet. Opening another PDF closes ${WS.name}, and the ${plural(n, 'change')} you made ${n === 1 ? 'goes' : 'go'} with it.`,
    main: 'Download it first', onMain: wsOpenDialog, other: 'Open another PDF', onOther: pick, no: 'Keep editing' });
});
$('wsFileInput').addEventListener('change', e => { wsLoad(e.target.files[0]); e.target.value = ''; });
const wsDropEl = $('wsDrop');
wsDropEl.addEventListener('dragover',  e => { e.preventDefault(); wsDropEl.classList.add('drag-over'); });
wsDropEl.addEventListener('dragleave', () => wsDropEl.classList.remove('drag-over'));
wsDropEl.addEventListener('drop', e => { e.preventDefault(); wsDropEl.classList.remove('drag-over'); wsLoad(e.dataTransfer.files[0]); });
$('wsThumbs').addEventListener('click', e => { const t = e.target.closest('.ws-thumb'); if (t) wsGoto(+t.dataset.page); });
$('wsTools').addEventListener('click', e => {
  const b = e.target.closest('.ws-tool'); if (!b) return;
  const sel = wsFind(WS.selId); if (sel && sel.kind === 'textedit') WS.selId = null;      // an edited line would keep its own panel in place of the tool's
  if (WS_WHOLE[b.dataset.wsTool]) WS.selId = (wsWhole(b.dataset.wsTool) || { id: null }).id;      // Delete takes away what the panel shows,
  else if (sel && wsIsWhole(sel)) WS.selId = null;                                              // and never a watermark that is out of sight
  if (b.dataset.wsTool === 'edit') { wsStartEditTool(); return; }
  WS.tool = b.dataset.wsTool; wsRenderPanels(); wsRenderLayer();
  if (WS.tool === 'image' && !WS.pendingImage) $('wsImageInput').click();          // opens the file chooser right away
});
// Mouse presses on Undo and Redo must not pull focus out of a text box being typed in
['wsUndo', 'wsRedo'].forEach(id => $(id).addEventListener('mousedown', e => e.preventDefault()));
$('wsUndo').addEventListener('click', wsSmartUndo);
$('wsRedo').addEventListener('click', wsSmartRedo);
// Pressing on the list must not save the box being typed in: that redraws the list between press and release, and the tap is lost.
// The click saves it instead, once it knows what was tapped.
$('wsChanges').addEventListener('mousedown', e => e.preventDefault());
$('wsChanges').addEventListener('click', e => {
  const rm = e.target.closest('[data-ws-rm]'), row = e.target.closest('.ws-row'); if (!row) return;
  const t = document.activeElement; if (t && t.classList.contains('ws-txt')) t.blur();
  if (rm) { wsRemove(+rm.dataset.wsRm); return; }
  const it = wsFind(+row.dataset.id); if (!it) return;
  if (wsIsWhole(it)) { WS.tool = it.kind; wsSelect(it.id); return; }     // its panel is where it is changed
  wsSelect(it.id);
  const go = async () => {
    if (it.page !== WS.cur) await wsGoto(it.page);
    if (it.kind === 'textedit') wsEditLine(it.lineId);        // back into the words that were edited
    else wsDockShow(it.id);
  };
  go();
});

// Keyboard: undo and redo, Ctrl+S, Delete, Escape and Page Up/Down. Only while the workspace is shown,
// and never while typing in a box or field (Ctrl+S is the one exception, so the browser's save dialog stays away).
document.addEventListener('keydown', e => {
  if ($('workspaceScreen').classList.contains('hidden')) return;
  const mod = e.ctrlKey || e.metaKey, key = e.key.toLowerCase();
  const dialogOpen = !!document.querySelector('.ws-scrim:not(.hidden)');
  const typing = e.target.closest && e.target.closest('input, textarea, select, [contenteditable="true"]');
  if (mod && key === 's') {
    e.preventDefault();
    if (dialogOpen || $('wsDownload').disabled) return;
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();     // saves a text box first
    wsOpenDialog(); return;
  }
  if ((typing && !(mod && e.target.type === 'range')) || dialogOpen) return;      // a slider has no Undo of its own
  if (mod && key === 'z') { e.preventDefault(); if (e.shiftKey) wsSmartRedo(); else wsSmartUndo(); return; }
  if (mod && key === 'y') { e.preventDefault(); wsSmartRedo(); return; }
  if (mod || e.altKey) return;
  if ((e.key === 'Delete' || e.key === 'Backspace') && WS.selId !== null) { e.preventDefault(); wsRemove(WS.selId); }
  else if (e.key === 'Escape' && WS.selId !== null) { wsPick(null); }
  else if (e.key === 'PageDown' && WS.pages.length) { e.preventDefault(); wsGoto(WS.cur + 1); }
  else if (e.key === 'PageUp' && WS.pages.length) { e.preventDefault(); wsGoto(WS.cur - 1); }
});
// Redraw the page when the window changes size; items are stored as fractions so they follow
let wsResizeTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(wsResizeTimer);
  wsResizeTimer = setTimeout(() => {
    if (!WS.pages.length || $('workspaceScreen').classList.contains('hidden')) return;
    if (WS.lastWidth === window.innerWidth) return;            // only the height changed: the keyboard opened or closed
    WS.lastWidth = window.innerWidth; wsGoto(WS.cur);
  }, 150);
});

{
  const pageEl = document.querySelector('#wsStage .ws-page');
  pageEl.addEventListener('pointermove', wsMoveRedact);
  pageEl.addEventListener('pointerup', wsEndRedact);
  pageEl.addEventListener('pointercancel', wsDropRedact);
}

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
  tool: 'select',
  items: [],          // placed items, in the order they were added
  undo: [], redo: [],
  seq: 0,
  selId: null,
  name: '',
  renderSeq: 0,
  thumbObserver: null,
};

const WS_HELP = {
  select: ['Select', 'Pick a tool on the left. All of them work on this same document, so you can add text, place images and redact without leaving.'],
  text:   ['Add text', 'Click the page to place a text box, then type.'],
  image:  ['Image', 'Choose a picture, then click the page to place it.'],
  redact: ['Redact', 'Drag over anything private to cover it.'],
  sign:   ['Sign', 'Click where the signature should go.'],
  mark:   ['Mark up', 'Click a line of text to highlight it.'],
};

/* ── Opening and closing ── */
function wsOpen() {
  hide($('homeScreen')); hide($('editorScreen')); show($('workspaceScreen')); show($('homeBtn'));
  S.activeTool = null;
  wsRenderPanels();
}
function wsExit() { hide($('workspaceScreen')); }

/* ── Loading a PDF ── */
async function wsLoad(file) {
  if (!file || (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name))) { toast('Please select a valid PDF.', 'error'); return; }
  if (!okSize(file)) return;
  loading(true, 'Loading PDF…');
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const doc = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
    WS.pages = Array.from({ length: doc.numPages }, (_, i) => ({ pdfJsDoc: doc, pageNum: i + 1, rotation: 0, overlays: [] }));
    WS.cur = 0; WS.items = []; WS.undo = []; WS.redo = []; WS.selId = null; WS.name = file.name;
    $('wsFileName').textContent = `${file.name} · ${doc.numPages} page${doc.numPages === 1 ? '' : 's'}`;
    hide($('wsDrop')); show($('wsStage'));
    wsBuildThumbs();
    await wsGoto(0);
    wsChanged();
  } catch (e) {
    if (e && e.name === 'PasswordException') toast('This PDF is locked. Use Unlock PDF first.', 'error');
    else { console.warn(e); toast(`Could not open this PDF: ${e.message || e}`, 'error'); }
  } finally { loading(false); }
}

/* ── Pages ── */
async function wsGoto(index) {
  if (!WS.pages.length) return;
  const i = Math.max(0, Math.min(WS.pages.length - 1, index));
  const run = ++WS.renderSeq;
  WS.cur = i;
  const desc = WS.pages[i];
  const pdfPage = await desc.pdfJsDoc.getPage(desc.pageNum);
  const vp = pdfPage.getViewport({ scale: 1 });
  const stage = $('wsStage');
  const cssW = Math.max(240, Math.min(760, (stage.clientWidth || 640) - 48));
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const { canvas } = await renderPageToCanvas({ ...desc, overlays: [] }, (cssW / vp.width) * dpr);
  if (run !== WS.renderSeq) return;                              // a newer page was asked for meanwhile
  const cv = $('wsPageCanvas');
  cv.width = canvas.width; cv.height = canvas.height;
  cv.getContext('2d').drawImage(canvas, 0, 0);
  const cssH = cssW * vp.height / vp.width;
  cv.style.width = cssW + 'px'; cv.style.height = cssH + 'px';
  $('wsLayer').style.width = cssW + 'px'; $('wsLayer').style.height = cssH + 'px';
  stage.style.setProperty('--ws-pt', (cssW / vp.width) + 'px');   // CSS pixels per PDF point on this page
  cv.dataset.page = String(i);
  document.querySelectorAll('#wsThumbs .ws-thumb').forEach((t, k) => t.setAttribute('aria-current', String(k === i)));
  document.querySelector(`#wsThumbs .ws-thumb[data-page="${i}"]`)?.scrollIntoView({ block: 'nearest' });
  wsRenderLayer();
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
  const { canvas } = await renderPageToCanvas({ ...desc, overlays: [] }, 0.2);
  const cv = document.querySelector(`#wsThumbs .ws-thumb[data-page="${i}"] canvas`); if (!cv) return;
  cv.width = canvas.width; cv.height = canvas.height; cv.getContext('2d').drawImage(canvas, 0, 0);
  cv.dataset.drawn = '1';
}

/* ── Items and changes ──
   Every change is one command with do() and undo(), so undo and redo are the same two calls everywhere. */
function wsStage(kind) { return kind === 'redact' ? 2 : 3; }     // the order changes are applied in; 1 is kept for text edits
function wsItemsOf(page) { return WS.items.filter(i => i.page === page); }
function wsFind(id) { return WS.items.find(i => i.id === id) || null; }

function wsRun(cmd) { cmd.do(); WS.undo.push(cmd); WS.redo = []; wsChanged(); }

function wsAdd(item) {
  const it = { ...item, id: ++WS.seq };
  let at = -1;
  wsRun({
    do()   { if (at < 0) at = WS.items.length; WS.items.splice(at, 0, it); },
    undo() { WS.items = WS.items.filter(x => x.id !== it.id); },
  });
  return it.id;
}
function wsRemove(id) {
  const it = wsFind(id); if (!it) return;
  const at = WS.items.indexOf(it);
  wsRun({
    do()   { WS.items = WS.items.filter(x => x.id !== id); },
    undo() { WS.items.splice(at, 0, it); },
  });
}
// mergeKey: updates with the same key within 700 ms share one undo step (used for arrow key nudges)
function wsUpdate(id, patch, mergeKey) {
  const it = wsFind(id); if (!it) return;
  const top = WS.undo[WS.undo.length - 1];
  if (mergeKey && top && top.mergeKey === mergeKey && Date.now() - top.t < 700) {
    Object.assign(top.patch, patch); Object.assign(it, patch); top.t = Date.now(); WS.redo = []; wsChanged(); return;
  }
  const before = {}; Object.keys(patch).forEach(k => { before[k] = it[k]; });
  wsRun({ mergeKey, t: Date.now(), patch: { ...patch }, do() { Object.assign(it, this.patch); }, undo() { Object.assign(it, before); } });
}
function wsUndo() { const c = WS.undo.pop(); if (!c) return; c.undo(); WS.redo.push(c); wsChanged(); }
function wsRedo() { const c = WS.redo.pop(); if (!c) return; c.do(); WS.undo.push(c); wsChanged(); }
function wsSelect(id) { WS.selId = id; wsChanged(); }

// Called after anything changes: keeps the selection honest and redraws every panel
function wsChanged() {
  if (WS.selId !== null && !wsFind(WS.selId)) WS.selId = null;
  wsRenderPanels(); wsRenderLayer();
}

/* ── Panels ── */
function wsRenderChanges() {
  const el = $('wsChanges');
  if (!WS.items.length) { el.innerHTML = '<p class="ws-empty">Nothing yet. Every edit you make on any page appears here.</p>'; return; }
  const names = { 2: 'Redactions', 3: 'Added items' };
  el.innerHTML = [2, 3].map(stage => {
    const rows = WS.items.filter(i => wsStage(i.kind) === stage); if (!rows.length) return '';
    return `<div class="ws-grp"><div class="ws-grp-h">${stage} ${names[stage]}</div>` + rows.map(i =>
      `<div class="ws-row${i.id === WS.selId ? ' sel' : ''}" data-id="${i.id}"><div class="ws-row-t">${escHtml(i.label || i.kind)}` +
      `<small>Page ${i.page + 1}${i.meta ? ' · ' + escHtml(i.meta) : ''}</small></div>` +
      `<button class="ws-rm" type="button" data-ws-rm="${i.id}" aria-label="Remove this change">×</button></div>`).join('') + '</div>';
  }).join('');
}
function wsRenderInspector() {
  const [title, help] = WS_HELP[WS.tool] || WS_HELP.select;
  $('wsInspector').innerHTML = `<h3>${title} <span class="ws-badge">On this device</span></h3><p>${help}</p>`;
}
function wsRenderPanels() {
  document.querySelectorAll('#wsTools .ws-tool').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.wsTool === WS.tool)));
  wsRenderInspector(); wsRenderChanges();
  $('wsUndo').disabled = !WS.undo.length; $('wsRedo').disabled = !WS.redo.length;
  $('wsCount').textContent = String(WS.items.length); $('wsDownload').disabled = !WS.items.length;
  document.querySelectorAll('#wsThumbs .ws-thumb').forEach((t, i) => {
    const n = wsItemsOf(i).length, f = t.querySelector('.ws-flag');
    f.textContent = n ? String(n) : ''; f.classList.toggle('on', n > 0);
  });
}

/* ── Placed items on the page ── */
const WS_WHAT = { text: 'this text box', image: 'this image', sign: 'this signature', redact: 'this redaction' };

function wsObjEl(id) { return document.querySelector(`#wsLayer .ws-obj[data-id="${id}"]`); }

// Draws the current page's items from the model. Keeps keyboard focus on a handle across the redraw.
function wsRenderLayer() {
  const layer = $('wsLayer'); if (!layer) return;
  const ae = document.activeElement;
  const focusId = ae && ae.classList && ae.classList.contains('ws-grip') ? ae.dataset.for : null;
  layer.innerHTML = '';
  wsItemsOf(WS.cur).forEach(it => layer.appendChild(wsMakeObj(it)));
  if (focusId) layer.querySelector(`.ws-grip[data-for="${focusId}"]`)?.focus();
}
function wsMakeObj(it) {
  const el = document.createElement('div');
  el.className = `ws-obj ws-${it.kind}` + (it.id === WS.selId ? ' sel' : '');
  el.dataset.id = String(it.id);
  el.style.left = it.x * 100 + '%'; el.style.top = it.y * 100 + '%';
  if (it.w) el.style.width = it.w * 100 + '%';
  if (it.h) el.style.height = it.h * 100 + '%';
  if (it.kind === 'text') { const t = document.createElement('span'); t.className = 'ws-txt'; t.textContent = it.text || ''; el.appendChild(t); }
  else if (it.kind === 'image' || it.kind === 'sign') {
    if (it.src) { const im = document.createElement('img'); im.alt = ''; im.src = it.src; el.appendChild(im); }
    else el.innerHTML = '<i class="fa-solid fa-image" aria-hidden="true"></i>';
  }
  el.addEventListener('pointerdown', () => wsPick(it.id));
  if (it.kind !== 'mark') wsAddGrip(el, it);
  if (it.kind === 'image' || it.kind === 'sign') wsAddResizer(el, it);
  return el;
}
// Selecting while dragging must not rebuild the layer, so this only touches classes and the list
function wsPick(id) {
  WS.selId = id;
  document.querySelectorAll('#wsLayer .ws-obj').forEach(o => o.classList.toggle('sel', +o.dataset.id === id));
  wsRenderChanges();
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

/* ── Wiring ── */
$('openWorkspace').addEventListener('click', wsOpen);
$('wsFileInput').addEventListener('change', e => { wsLoad(e.target.files[0]); e.target.value = ''; });
const wsDropEl = $('wsDrop');
wsDropEl.addEventListener('dragover',  e => { e.preventDefault(); wsDropEl.classList.add('drag-over'); });
wsDropEl.addEventListener('dragleave', () => wsDropEl.classList.remove('drag-over'));
wsDropEl.addEventListener('drop', e => { e.preventDefault(); wsDropEl.classList.remove('drag-over'); wsLoad(e.dataTransfer.files[0]); });
$('wsThumbs').addEventListener('click', e => { const t = e.target.closest('.ws-thumb'); if (t) wsGoto(+t.dataset.page); });
$('wsTools').addEventListener('click', e => { const b = e.target.closest('.ws-tool'); if (!b) return; WS.tool = b.dataset.wsTool; wsRenderPanels(); });
$('wsUndo').addEventListener('click', wsUndo);
$('wsRedo').addEventListener('click', wsRedo);
$('wsChanges').addEventListener('click', e => {
  const rm = e.target.closest('[data-ws-rm]');
  if (rm) { wsRemove(+rm.dataset.wsRm); return; }
  const row = e.target.closest('.ws-row'); if (!row) return;
  const it = wsFind(+row.dataset.id); if (!it) return;
  wsSelect(it.id); if (it.page !== WS.cur) wsGoto(it.page);
});

// Delete removes the selected item, unless the person is typing somewhere
document.addEventListener('keydown', e => {
  if ($('workspaceScreen').classList.contains('hidden')) return;
  if (e.target.closest && e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
  if ((e.key === 'Delete' || e.key === 'Backspace') && WS.selId !== null) { e.preventDefault(); wsRemove(WS.selId); }
});
// Redraw the page when the window changes size; items are stored as fractions so they follow
let wsResizeTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(wsResizeTimer);
  wsResizeTimer = setTimeout(() => { if (WS.pages.length && !$('workspaceScreen').classList.contains('hidden')) wsGoto(WS.cur); }, 150);
});

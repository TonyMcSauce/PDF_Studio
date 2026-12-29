'use strict';
/* PDF Studio · Add Text (inline text boxes) and Add Image
   Shares globals (S, CFG, $, helpers) from core.js. */

/* ══════════════════════════════════════════════════════════════
   TEXT TOOL ,  SimplePDF-style inline text boxes
   
   How it works:
   1. textBoxLayer (absolute div over canvas) receives clicks
   2. Click on empty space → create box at cursor
   3. Each box: contenteditable div + ✕ delete btn + SE resize handle
   4. Clicking box border (not content) → drag to move
   5. Float toolbar appears above selected box (font/size/color/B/I/delete)
   6. Apply → compute PDF coords via canvas bounding rect, burn in
   
   Coordinate system:
   - Boxes are positioned relative to textBoxLayer
   - textBoxLayer overlaps the canvas exactly (same inset as canvas padding)
   - On apply: box.left/top → canvas-relative → PDF-space via viewport scale
══════════════════════════════════════════════════════════════ */

const TB = {
  boxes:      [],      // { id, el, contentEl, page }
  nextId:     1,
  active:     false,
  selectedId: null,
  src:        null,    // the opened file (see carry.js) the boxes were typed on
};

// ── Grab float bar elements ────────────────────────
const tbFB    = () => $('tbFloatBar');
const tbFFont = () => $('tbFloatFont');
const tbFSize = () => $('tbFloatSize');
const tbFClr  = () => $('tbFloatColor');
const tbFBold = () => $('tbFloatBold');
const tbFItal = () => $('tbFloatItalic');

// ── Helper: read default style from sidebar ────────
function tbDefaultStyle() {
  return {
    font:   $('tbDefFont')?.value  || 'Arial',
    size:   parseInt($('tbDefSize')?.value)  || 16,
    color:  $('tbDefColor')?.value || '#000000',
    bold:   !!$('tbDefBold')?.classList.contains('active'),
    italic: !!$('tbDefItalic')?.classList.contains('active'),
  };
}

// ── Apply a style object to a DOM element ─────────
function tbApplyStyleToEl(el, s) {
  el.style.fontFamily = s.font;
  el.style.fontSize   = s.size + 'px';
  el.style.color      = s.color;
  el.style.fontWeight = s.bold   ? 'bold'   : 'normal';
  el.style.fontStyle  = s.italic ? 'italic' : 'normal';
}

// ── Mode enter/exit ───────────────────────────────
function tbEnter() {
  TB.active = true;
  // Coming back to the same file finds the boxes as they were left; a different file starts clean
  if (TB.src !== CARRY.of.text) { if (TB.boxes.length) tbClearAll(); TB.src = CARRY.of.text; }
  $('previewWrap').classList.add('text-mode');
  $('textBoxLayer').classList.add('active');
}
function tbExit() {
  TB.active = false;
  $('previewWrap').classList.remove('text-mode');
  $('textBoxLayer').classList.remove('active');
  tbDeselect();
}
function tbCheckEnter() {
  if (S.activeTool === 'text' && S.toolPages['text']?.length) tbEnter();
  else tbExit();
}

// ── Float bar positioning ─────────────────────────
function tbPositionBar(boxEl) {
  const fb = tbFB(); if (!fb) return;
  fb.classList.remove('hidden');                      // shown first, or it has no size to measure
  fb.style.left = '0px';
  const br  = boxEl.getBoundingClientRect();
  const fbH = fb.offsetHeight || 42;
  const fbW = fb.offsetWidth  || 310;
  const gap = window.matchMedia('(pointer: coarse)').matches ? 24 : 10;                   // clear of the larger touch handles
  let top  = br.top - fbH - gap;
  if (top < 60) top = br.bottom + gap;                // flip below if no space
  let left = br.left;
  if (left + fbW > window.innerWidth - 8) left = window.innerWidth - fbW - 8;
  fb.style.top  = Math.max(4, top) + 'px';
  fb.style.left = Math.max(4, left) + 'px';
}
function tbHideBar() { tbFB()?.classList.add('hidden'); }

// ── Selection ────────────────────────────────────
function tbSelect(id) {
  TB.selectedId = id;
  TB.boxes.forEach(b => b.el.classList.toggle('selected', b.id === id));
  const box = TB.boxes.find(b => b.id === id);
  if (!box) return;
  // Sync float bar to this box's current computed style
  const ce = box.contentEl;
  const cs = window.getComputedStyle(ce);
  const ff = tbFFont(), fs = tbFSize(), fc = tbFClr(), fb2 = tbFBold(), fi = tbFItal();
  if (ff) ff.value = cs.fontFamily.replace(/['"]/g, '').split(',')[0].trim();
  if (fs) fs.value = Math.round(parseFloat(cs.fontSize));
  if (fc) fc.value = rgbToHex(cs.color);
  if (fb2) fb2.classList.toggle('active', cs.fontWeight === 'bold' || parseInt(cs.fontWeight) >= 700);
  if (fi)  fi.classList.toggle('active',  cs.fontStyle === 'italic');
  tbPositionBar(box.el);
}
function tbDeselect() {
  TB.selectedId = null;
  TB.boxes.forEach(b => b.el.classList.remove('selected'));
  tbHideBar();
}

// ── Float bar → apply style to selected box ──────
function tbApplyFloat() {
  const box = TB.boxes.find(b => b.id === TB.selectedId);
  if (!box) return;
  const s = {
    font:   tbFFont()?.value || 'Arial',
    size:   parseInt(tbFSize()?.value) || 16,
    color:  tbFClr()?.value  || '#000000',
    bold:   !!tbFBold()?.classList.contains('active'),
    italic: !!tbFItal()?.classList.contains('active'),
  };
  tbApplyStyleToEl(box.contentEl, s);
}

// Wire float bar events
['tbFloatFont','tbFloatSize','tbFloatColor'].forEach(id => {
  $(id)?.addEventListener('input',  tbApplyFloat);
  $(id)?.addEventListener('change', tbApplyFloat);
});
$('tbFloatBold')?.addEventListener('click', () => {
  $('tbFloatBold').classList.toggle('active'); tbApplyFloat();
});
$('tbFloatItalic')?.addEventListener('click', () => {
  $('tbFloatItalic').classList.toggle('active'); tbApplyFloat();
});
$('tbFloatDel')?.addEventListener('click', () => {
  if (TB.selectedId !== null) tbRemove(TB.selectedId);
});
$('tbFloatDup')?.addEventListener('click', () => {
  const box = TB.boxes.find(b => b.id === TB.selectedId);
  if (!box) return;
  const x = parseFloat(box.el.style.left) + 16;
  const y = parseFloat(box.el.style.top)  + 16;
  const nb = tbCreate(x, y);
  nb.contentEl.innerHTML = box.contentEl.innerHTML;
  // Copy styles
  const cs = window.getComputedStyle(box.contentEl);
  nb.contentEl.style.cssText = box.contentEl.style.cssText;
  tbSelect(nb.id);
});

// Wire sidebar default buttons
$('tbDefBold')?.addEventListener('click',   () => $('tbDefBold').classList.toggle('active'));
$('tbDefItalic')?.addEventListener('click', () => $('tbDefItalic').classList.toggle('active'));

// ── Create a text box ─────────────────────────────
function tbCreate(xPx, yPx) {
  const s  = tbDefaultStyle();
  const id = TB.nextId++;

  // Outer wrapper
  const box       = document.createElement('div');
  box.className   = 'inline-textbox';
  box.dataset.tbid = String(id);
  box.style.left  = xPx + 'px';
  box.style.top   = yPx + 'px';

  // Editable content
  const content = document.createElement('div');
  content.className       = 'tb-content';
  content.contentEditable = 'true';
  content.spellcheck      = false;
  content.dataset.placeholder = 'Type here…';
  content.setAttribute('role', 'textbox'); content.setAttribute('aria-multiline', 'true'); content.setAttribute('aria-label', 'Text box. Type here.');
  tbApplyStyleToEl(content, s);

  // ✕ Delete button
  const del       = document.createElement('button');
  del.className   = 'tb-delete';
  del.textContent = '✕';
  del.title       = 'Delete box';
  del.type        = 'button';
  del.setAttribute('aria-label', 'Delete this text box');
  del.addEventListener('pointerdown', e => { e.stopPropagation(); e.preventDefault(); });
  del.addEventListener('click',     e => { e.stopPropagation(); tbRemove(id); });

  // SE resize handle
  const rz      = document.createElement('div');
  rz.className  = 'tb-resize-handle';
  rz.title      = 'Drag to resize';

  // Move handle: a border is too thin to grab with a finger
  const mv      = document.createElement('div');
  mv.className  = 'tb-move';
  mv.title      = 'Drag to move';
  mv.innerHTML  = '<i class="fa-solid fa-up-down-left-right" aria-hidden="true"></i>';

  box.appendChild(mv);
  box.appendChild(content);
  box.appendChild(del);
  box.appendChild(rz);
  $('textBoxLayer').appendChild(box);

  // ── Drag / resize logic ────────────────────────
  let dragMode = null, dsx, dsy, dox, doy, dow, doh;

  const startDrag = (mode, e) => {
    dragMode = mode;
    dsx = e.clientX; dsy = e.clientY;
    dox = parseFloat(box.style.left)  || 0;
    doy = parseFloat(box.style.top)   || 0;
    dow = box.offsetWidth;
    doh = box.offsetHeight;
    e.preventDefault(); e.stopPropagation();
  };

  box.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    tbSelect(id);
    // Resize handle
    if (e.target === rz) { startDrag('resize', e); return; }
    // Move handle
    if (e.target === mv || e.target.closest('.tb-move')) { startDrag('move', e); return; }
    // Content → don't drag, allow typing
    if (e.target === content || e.target.closest('.tb-content')) {
      e.stopPropagation(); return;
    }
    // Delete btn → handled separately
    if (e.target === del) return;
    // Anything else on the box (border) → move
    startDrag('move', e);
  });

  const onMouseMove = e => {
    if (!dragMode) return;
    const dx = e.clientX - dsx, dy = e.clientY - dsy;
    if (dragMode === 'move') {
      box.style.left = (dox + dx) + 'px';
      box.style.top  = (doy + dy) + 'px';
      if (TB.selectedId === id) tbPositionBar(box); // keep toolbar aligned
    } else {
      box.style.width  = Math.max(60,  dow + dx) + 'px';
      box.style.height = Math.max(24, doh + dy) + 'px';
    }
  };
  const onMouseUp = () => { dragMode = null; };
  document.addEventListener('pointermove', onMouseMove);
  document.addEventListener('pointerup',   onMouseUp);
  document.addEventListener('pointercancel', onMouseUp);

  // Focus → select
  content.addEventListener('focus', () => tbSelect(id));

  const cv = $('previewCanvas');
  const record = {
    id, el: box, contentEl: content,
    page:    S.curPage,
    canvasW: cv.offsetWidth,   // display size at creation, used for PDF coord scaling
    canvasH: cv.offsetHeight,
  };
  TB.boxes.push(record);
  tbUpdateApplyBtn();
  tbSelect(id);
  content.focus({ preventScroll: true }); placeCursorAtEnd(content);
  return record;
}

// ── Helpers ───────────────────────────────────────
function placeCursorAtEnd(el) {
  const range = document.createRange();
  const sel   = window.getSelection();
  range.selectNodeContents(el);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
}

function rgbToHex(rgb) {
  const m = rgb.match(/\d+/g);
  if (!m || m.length < 3) return '#000000';
  return '#' + m.slice(0,3).map(n => parseInt(n).toString(16).padStart(2,'0')).join('');
}

// ── Remove / clear ────────────────────────────────
function tbRemove(id) {
  const idx = TB.boxes.findIndex(b => b.id === id);
  if (idx === -1) return;
  TB.boxes[idx].el.remove();
  TB.boxes.splice(idx, 1);
  if (TB.selectedId === id) tbDeselect();
  tbUpdateApplyBtn();
}
function tbClearAll() {
  TB.boxes.forEach(b => b.el.remove());
  TB.boxes = [];
  tbDeselect();
  tbUpdateApplyBtn();
}
function tbUpdateApplyBtn() {
  const btn = $('addTextBtn');
  if (!btn) return;
  const total = TB.boxes.length;
  btn.disabled = total === 0;
  btn.innerHTML = total > 0
    ? `<i class="fa-solid fa-check"></i> Apply ${total} Text Box${total > 1 ? 'es' : ''} to PDF &amp; Download`
    : `<i class="fa-solid fa-check"></i> Apply Text to PDF &amp; Download`;
}

// Show only boxes for current page, hide others. After a zoom the boxes grow or shrink with the page.
function tbSyncToPage(pg) {
  const cv = $('previewCanvas');
  TB.boxes.forEach(b => {
    const onThisPage = b.page === pg, k = cv.offsetWidth / b.canvasW;
    if (onThisPage && k > 0 && Math.abs(k - 1) > 0.001) {
      ['left', 'top', 'width', 'height'].forEach(p => { if (b.el.style[p]) b.el.style[p] = parseFloat(b.el.style[p]) * k + 'px'; });
      b.contentEl.style.fontSize = parseFloat(b.contentEl.style.fontSize) * k + 'px';
      b.canvasW = cv.offsetWidth; b.canvasH = cv.offsetHeight;
      if (TB.selectedId === b.id) tbSelect(b.id);
    }
    b.el.style.display = onThisPage ? '' : 'none';
    if (!onThisPage && TB.selectedId === b.id) tbDeselect();
  });
}

// ── Click on empty layer → create new box ─────────
// 'click' (not pointerdown) so the keyboard can open on iOS, which only allows focus inside a tap
$('textBoxLayer').addEventListener('click', e => {
  if (!TB.active) return;
  if (e.target !== $('textBoxLayer')) return; // only empty space
  const rect = $('textBoxLayer').getBoundingClientRect();
  tbCreate(e.clientX - rect.left, e.clientY - rect.top);
});

// ── Click outside boxes → deselect ───────────────
document.addEventListener('pointerdown', e => {
  if (!TB.active) return;
  if (e.target.closest('.inline-textbox')) return;
  if (e.target.closest('#tbFloatBar, .ws-scrim')) return;      // the bar's font list opens in a sheet
  tbDeselect();
});

// ── Switch tool → exit text mode ─────────────────
document.querySelectorAll('.tool-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    if (btn.dataset.panel !== 'text') tbExit();
  });
});

// ── Apply all boxes to PDF ────────────────────────
$('addTextBtn').addEventListener('click', async () => {
  const pages = S.toolPages['text'];
  if (!pages?.length) return;
  const validBoxes = TB.boxes.filter(b => b.contentEl.innerText.trim().length > 0);
  if (!validBoxes.length) { toast('Tap or click the page and type some text first.', 'error'); return; }
  const added = [];

  for (const box of validBoxes) {
    box.el.style.display = '';                         // boxes on other pages are hidden, and a hidden box has no width or line breaks to read
    const text    = box.contentEl.innerText.trim();
    const pageIdx = (box.page || 1) - 1;
    if (!pages[pageIdx]) continue;

    // box.left/top are canvas-relative pixels (layer == canvas, no offset)
    const bx = parseFloat(box.el.style.left) || 0;
    const by = parseFloat(box.el.style.top)  || 0;

    // Scale from canvas display size → PDF coordinate space
    // Use the canvas size this box was last placed or resized for
    const canvasW = box.canvasW;
    const canvasH = box.canvasH;

    const pdfPage  = await pages[pageIdx].pdfJsDoc.getPage(pages[pageIdx].pageNum);
    const viewport = pdfPage.getViewport({ scale: 1 });
    const scaleX   = viewport.width  / canvasW;
    const scaleY   = viewport.height / canvasH;

    const cs   = window.getComputedStyle(box.contentEl);
    const size = parseFloat(cs.fontSize) * scaleX;     // not rounded: a little larger and the last word would wrap

    const overlay = {
      type:   'text',
      text,
      size,
      x:      bx * scaleX,
      y:      by * scaleY,
      w:      box.el.offsetWidth * scaleX,
      padX:   4 * scaleX,
      padY:   2 * scaleY,
      lineHeight: 1.4,
      color:  rgbToHex(cs.color),
      font:   cs.fontFamily.replace(/['"]/g,'').split(',')[0].trim(),
      bold:   cs.fontWeight === 'bold' || parseInt(cs.fontWeight) >= 700,
      italic: cs.fontStyle === 'italic',
    };
    pages[pageIdx].overlays.push(overlay); added.push([pages[pageIdx], overlay]);
  }

  tbSyncToPage(S.curPage);

  loading(true, 'Building PDF…');
  try {
    dlBytes(await buildPdf(pages), 'text-edited.pdf');
    toast(`Your text is on the PDF. ${lookFor('text-edited.pdf')}`, 'success', 6000);
    tbClearAll();
    await previewMain(S.curPage);                      // the page now shows the text the boxes held
  } catch(e) {
    console.error('[TB apply]', e);
    added.forEach(([page, o]) => page.overlays.splice(page.overlays.indexOf(o), 1));   // the boxes are still there, so another try must not add the text twice
    toast(friendlyError(e, 'add your text'), 'error');
  } finally {
    loading(false);
  }
});

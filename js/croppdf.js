'use strict';
/* PDF Studio · Crop PDF
   Drag on the page (or type margins) to choose the area to keep. The result sets the
   page's crop box and media box, so text stays real and selectable.
   Shares globals (S, $, show, hide, toast, loading, dlBytes, buildPdf, cropBoxFor) from core.js. */

const CP = { active: false, drag: null, exact: null };   // exact: margins in percent from the last drag, kept unrounded

// The four margins in percent: exact from a drag, otherwise as typed (kept inside 0 to 95)
function cpMargins() {
  if (CP.exact) return CP.exact;
  const n = id => Math.min(95, Math.max(0, +$(id).value || 0));
  return { l: n('cropLeft'), t: n('cropTop'), r: n('cropRight'), b: n('cropBottom') };
}

// The kept area as fractions of the displayed page, or null when too little would be left
function cpFrac() {
  const m = cpMargins();
  if (m.l + m.r >= 95 || m.t + m.b >= 95) return null;
  return { fx: m.l / 100, fy: m.t / 100, fw: 1 - (m.l + m.r) / 100, fh: 1 - (m.t + m.b) / 100 };
}

function cpDraw() {
  const layer = $('cropLayer');
  let rect = layer.querySelector('.crop-rect');
  if (!rect) { rect = document.createElement('div'); rect.className = 'crop-rect'; layer.appendChild(rect); }
  const f = cpFrac();
  rect.style.display = f ? 'block' : 'none';
  if (f) {
    rect.style.left = f.fx * 100 + '%'; rect.style.top = f.fy * 100 + '%';
    rect.style.width = f.fw * 100 + '%'; rect.style.height = f.fh * 100 + '%';
  }
  $('cropPdfBtn').disabled = !f || !S.toolPages.croppdf?.length;
  $('cropHint').textContent = f ? '' : 'Leave some of the page showing. Trim less from opposite sides.';
}

// Keep the overlay exactly over the page preview
function cpSync() {
  const cv = $('previewCanvas'), layer = $('cropLayer');
  if (!CP.active || !cv || cv.classList.contains('hidden')) return;
  layer.style.top = cv.offsetTop + 'px'; layer.style.left = cv.offsetLeft + 'px';
  layer.style.width = cv.offsetWidth + 'px'; layer.style.height = cv.offsetHeight + 'px';
  cpDraw();
}

function cpActivate() {
  CP.active = true;
  $('cropLayer').classList.add('active');
  cpSync();
}
function cpDeactivate() {
  CP.active = false; CP.drag = null; CP.exact = null;
  const layer = $('cropLayer'); if (!layer) return;
  layer.classList.remove('active'); layer.innerHTML = '';
}

/* ── Dragging out a box ── */
function cpPoint(e) {
  const r = $('cropLayer').getBoundingClientRect();
  return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
}
$('cropLayer').addEventListener('pointerdown', e => {
  if (!CP.active) return;
  e.preventDefault();
  $('cropLayer').setPointerCapture(e.pointerId);
  CP.drag = cpPoint(e);
});
$('cropLayer').addEventListener('pointermove', e => {
  if (!CP.drag) return;
  const a = CP.drag, b = cpPoint(e);
  const pct = v => Math.min(100, Math.max(0, v * 100));
  const m = { l: pct(Math.min(a.x, b.x)), r: pct(1 - Math.max(a.x, b.x)), t: pct(Math.min(a.y, b.y)), b: pct(1 - Math.max(a.y, b.y)) };
  CP.exact = m;                                       // the crop uses these; the boxes only show them to one decimal
  const shown = v => Math.round(v * 10) / 10;
  $('cropLeft').value = shown(m.l); $('cropRight').value = shown(m.r);
  $('cropTop').value  = shown(m.t); $('cropBottom').value = shown(m.b);
  cpDraw();
});
['pointerup', 'pointercancel'].forEach(t => $('cropLayer').addEventListener(t, () => { CP.drag = null; }));

['cropLeft', 'cropTop', 'cropRight', 'cropBottom'].forEach(id => $(id).addEventListener('input', () => { CP.exact = null; cpDraw(); }));
$('cropResetBtn').addEventListener('click', () => {
  ['cropLeft', 'cropTop', 'cropRight', 'cropBottom'].forEach(id => { $(id).value = 0; });
  CP.exact = null;
  cpDraw();
});

/* ── Apply ── */
$('cropPdfBtn').addEventListener('click', async () => {
  const pages = S.toolPages.croppdf, crop = cpFrac();
  if (!pages?.length || !crop) return;
  const scope = document.querySelector('input[name="cropScope"]:checked').value;
  const targets = pages.map((d, i) => (scope === 'all' || i === S.curPage - 1) ? { ...d, crop } : d);
  loading(true, 'Cropping…');
  try {
    dlBytes(await buildPdf(targets), 'cropped.pdf');
    toast(`Cropped ${scope === 'all' ? 'every page' : `page ${S.curPage}`}. ${lookFor('cropped.pdf')}`, 'success', 6000);
  } catch (e) { console.error(e); toast(friendlyError(e, 'crop this PDF'), 'error'); }
  finally { loading(false); }
});

/* PDF Studio workspace: zoom, phone editing helpers.
   Pinch and the +/- buttons change WS.zoom (1 = page fits the stage). While the fingers move the page is only
   scaled with a CSS transform; when they lift the page is redrawn sharp at the new size. */
const WS_ZOOM_MIN = 1, WS_ZOOM_MAX = 8, WS_MIN_EDIT_PX = 16;   // 16px stops iOS from zooming the whole page on focus
const wsIsTouch = () => window.matchMedia('(pointer: coarse)').matches;

// While the workspace is open the browser's own page zoom is switched off, so pinch means "zoom the PDF".
let wsMetaOriginal = null;
function wsLockViewport(on) {
  const m = document.querySelector('meta[name="viewport"]'); if (!m) return;
  if (on) {
    if (wsMetaOriginal === null) wsMetaOriginal = m.getAttribute('content') || '';
    m.setAttribute('content', wsMetaOriginal.replace(/,?\s*(maximum-scale|user-scalable)=[^,]*/g, '') + ', maximum-scale=1, user-scalable=no');
  } else if (wsMetaOriginal !== null) { m.setAttribute('content', wsMetaOriginal); wsMetaOriginal = null; }
}

const wsClampZoom = z => Math.max(WS_ZOOM_MIN, Math.min(WS_ZOOM_MAX, z));

// Applies a new zoom and keeps the point under (cx, cy) (stage client coordinates) where it was.
async function wsSetZoom(z, cx, cy) {
  z = wsClampZoom(z);
  const stage = $('wsStage'), page = stage.querySelector('.ws-page');
  const r = stage.getBoundingClientRect(), pr = page.getBoundingClientRect();
  if (cx == null) { cx = r.left + r.width / 2; cy = r.top + r.height / 2; }
  const fx = (cx - pr.left) / pr.width, fy = (cy - pr.top) / pr.height;   // the spot as a fraction of the page
  if (Math.abs(z - WS.zoom) < 0.001) { wsUpdateZoomUi(); return; }
  WS.zoom = z;
  await wsGoto(WS.cur);
  const np = page.getBoundingClientRect(), nr = stage.getBoundingClientRect();
  stage.scrollLeft += (np.left + fx * np.width) - cx + (nr.left - r.left);
  stage.scrollTop += (np.top + fy * np.height) - cy + (nr.top - r.top);
  wsUpdateZoomUi();
}

function wsUpdateZoomUi() {
  const l = document.getElementById('wsZoomLabel'); if (l) l.textContent = Math.round(WS.zoom * 100) + '%';
  const o = document.getElementById('wsZoomOut'), i = document.getElementById('wsZoomIn');
  if (o) o.disabled = WS.zoom <= WS_ZOOM_MIN + 0.001;
  if (i) i.disabled = WS.zoom >= WS_ZOOM_MAX - 0.001;
}

// Makes sure the text being edited is big enough to read and sits clear of the keyboard.
async function wsRevealEdit(id) {
  const it = WS.items.find(i => i.id === id); if (!it || it.kind !== 'textedit') return;
  if (wsIsTouch() && WS.vp) {
    const fit = typeof wsFitFactor === 'function' ? wsFitFactor(it) : 1;
    const ptNow = wsPageCssWidth() / WS.vp.width;
    const ptNeed = WS_MIN_EDIT_PX / Math.max(1, it.size * fit);
    if (ptNow < ptNeed) {
      const z = wsClampZoom(WS.zoom * ptNeed / ptNow);
      const stage = $('wsStage'), el = wsObjEl(id), r = stage.getBoundingClientRect();
      const b = el ? el.getBoundingClientRect() : null;
      await wsSetZoom(z, b ? b.left + b.width / 2 : null, b ? b.top + b.height / 2 : null);
    }
  }
  if (it.cell) wsKeepCellInView(id); else wsScrollIntoClear(id);
}

// Scrolls so the object is in the upper part of what is visible (above the on-screen keyboard).
function wsScrollIntoClear(id) {
  const el = wsObjEl(id), stage = $('wsStage'); if (!el) return;
  const vv = window.visualViewport, sr = stage.getBoundingClientRect(), b = el.getBoundingClientRect();
  const bottom = Math.min(sr.bottom, vv ? vv.offsetTop + vv.height : sr.bottom);
  const visibleH = Math.max(80, bottom - sr.top);
  stage.scrollTop += (b.top - sr.top) - visibleH * 0.3;
  const dx = (b.left + b.width / 2) - (sr.left + sr.width / 2);
  if (b.width < sr.width) stage.scrollLeft += dx; else stage.scrollLeft += b.left - sr.left - 12;
}

// Taps that land near a line (but not on it) pick the nearest one, edited or not, so thin lines are easy to hit.
function wsNearestLine(x, y, slop) {
  let best = null, bd = slop;
  document.querySelectorAll('#wsHot .ws-line, #wsLayer .ws-textedit').forEach(el => {
    const r = el.getBoundingClientRect();
    const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
    const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
    const d = Math.hypot(dx, dy);
    if (d <= bd) { bd = d; best = el; }
  });
  return best;
}
// Opens an edited line again through the same path as the first edit (zoom, keyboard, caret).
function wsReopen(el) {
  const it = WS.items.find(i => i.id === +el.dataset.id);
  if (it && it.kind === 'textedit') wsEditLine(it.lineId);
}

function wsInstallZoom() {
  const wrap = document.querySelector('.ws-stage-wrap'), stage = $('wsStage');
  if (!wrap || !stage || document.getElementById('wsZoomBar')) return;
  wrap.style.position = 'relative';
  const bar = document.createElement('div');
  bar.id = 'wsZoomBar'; bar.className = 'ws-zoombar'; bar.setAttribute('role', 'group'); bar.setAttribute('aria-label', 'Zoom');
  bar.innerHTML = '<button type="button" id="wsZoomOut" aria-label="Zoom out">−</button>' +
    '<button type="button" id="wsZoomLabel" aria-label="Fit page to width">100%</button>' +
    '<button type="button" id="wsZoomIn" aria-label="Zoom in">+</button>';
  wrap.appendChild(bar);
  bar.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'wsZoomIn') wsSetZoom(WS.zoom * 1.5);
    else if (b.id === 'wsZoomOut') wsSetZoom(WS.zoom / 1.5);
    else { wsSetZoom(1); stage.scrollLeft = 0; }
  });

  // Pinch
  let p = null;
  const dist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  const mid = t => [(t[0].clientX + t[1].clientX) / 2, (t[0].clientY + t[1].clientY) / 2];
  stage.addEventListener('touchstart', e => {
    if (e.touches.length === 2) {
      const page = stage.querySelector('.ws-page'), pr = page.getBoundingClientRect(), [cx, cy] = mid(e.touches);
      p = { d0: dist(e.touches), scale: 1, cx, cy, mx: cx, my: cy, page, ox: cx - pr.left, oy: cy - pr.top };
      page.style.transformOrigin = p.ox + 'px ' + p.oy + 'px';
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    }
  }, { passive: true });
  stage.addEventListener('touchmove', e => {
    if (!p || e.touches.length !== 2) return;
    e.preventDefault();
    if (WS.tool === 'redact') {                                       // one finger draws boxes there, so two move the page
      const [mx, my] = mid(e.touches), x0 = stage.scrollLeft, y0 = stage.scrollTop;
      stage.scrollLeft -= mx - p.mx; stage.scrollTop -= my - p.my;
      p.cx += x0 - stage.scrollLeft; p.cy += y0 - stage.scrollTop; p.mx = mx; p.my = my;
    }
    const raw = WS.zoom * dist(e.touches) / p.d0;
    p.scale = wsClampZoom(raw) / WS.zoom;
    p.page.style.transform = 'scale(' + p.scale + ')';
  }, { passive: false });
  const end = () => {
    if (!p) return;
    const q = p; p = null;
    q.page.style.transform = ''; q.page.style.transformOrigin = '';
    if (Math.abs(q.scale - 1) > 0.02) wsSetZoom(WS.zoom * q.scale, q.cx, q.cy);
  };
  stage.addEventListener('touchend', e => { if (e.touches.length < 2) end(); }, { passive: true });
  stage.addEventListener('touchcancel', end, { passive: true });

  // Nearest line for fat fingers
  $('wsHot').addEventListener('click', e => {
    if (e.target.closest('.ws-line') || !wsIsTouch()) return;
    const el = wsNearestLine(e.clientX, e.clientY, 16);
    if (!el) return;
    if (el.classList.contains('ws-textedit')) wsReopen(el); else el.click();
  });
  // A tap on text that was already edited: if its caret is not in it yet, open it the way the first edit did
  $('wsLayer').addEventListener('click', e => {
    const el = e.target.closest('.ws-textedit'); if (!el) return;
    const t = el.querySelector('.ws-txt');
    if (document.activeElement === t || WS.tool === 'select' && false) return;
    wsReopen(el);
  });
  wsUpdateZoomUi();
}
document.addEventListener('DOMContentLoaded', wsInstallZoom);
if (document.readyState !== 'loading') wsInstallZoom();

// Holds the keyboard open with an invisible field while the page zooms and redraws, then the real text takes over.
function wsGrabFocus() {
  if (!wsIsTouch()) return;
  let f = document.getElementById('wsFocusProxy');
  if (!f) {
    f = document.createElement('input'); f.id = 'wsFocusProxy'; f.type = 'text'; f.setAttribute('aria-hidden', 'true'); f.tabIndex = -1;
    f.style.cssText = 'position:fixed;left:0;top:50%;width:1px;height:1px;opacity:0;font-size:16px;border:0;padding:0;pointer-events:none';
    document.body.appendChild(f);
  }
  f.focus({ preventScroll: true });
}

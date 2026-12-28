'use strict';
/* PDF Studio · Edit PDF workspace: watermark and page numbers
   Both belong to the document and not to one spot, so each is a single item that shows on every page it covers
   (page is WS_EVERY, on says which pages). It lives in the same list as everything else, so Undo, Changes, Keep for later
   and Download treat it like any other change. On screen it is drawn as an SVG in PDF points, with the same sums the file uses.
   Shares pnText and pnSpot from pagenumbers.js. Every global starts with ws or WS so it cannot clash with another script. */

const WS_EVERY = -1;
const WS_COVERS = {
  all:   ['Every page',          () => true],
  rest:  ['All but the first',   i => i > 0],
  first: ['First page only',     i => i === 0],
  odd:   ['Odd pages',           i => i % 2 === 0],
  even:  ['Even pages',          i => i % 2 === 1],
};
const WS_WHOLE = {
  watermark: { title: 'Watermark', add: 'Add watermark', remove: 'Remove watermark',
    draft: { text: 'CONFIDENTIAL', font: 'Arial', size: 60, color: '#1b1b1b', bold: true, italic: false, opacity: 30, angle: -45, on: 'all', x: 0.5, y: 0.5 } },
  numbers: { title: 'Page numbers', add: 'Add page numbers', remove: 'Remove page numbers',
    draft: { pos: 'bottom-center', start: 1, fmt: 'n', size: 12, color: '#1b1b1b', on: 'all' } },
};
const WS_PLACES = { 'bottom-center': 'Bottom centre', 'bottom-right': 'Bottom right', 'bottom-left': 'Bottom left', 'top-center': 'Top centre', 'top-right': 'Top right', 'top-left': 'Top left' };
const WS_LIMITS = { size: [6, 300], angle: [-180, 180], start: [0, 99999], opacity: [5, 100] };

const wsIsWhole = it => it.page === WS_EVERY;
const wsCovers = (it, page) => wsIsWhole(it) && WS_COVERS[it.on][1](page);
const wsWhole = kind => WS.items.find(i => i.kind === kind) || null;
const wsWholePages = it => WS.pages.filter((_, i) => wsCovers(it, i)).length;
const wsWhere = it => !wsIsWhole(it) ? `Page ${it.page + 1}` : wsWholePages(it) ? WS_COVERS[it.on][0] : 'No page in this PDF';
const wsWholeLabel = it => it.kind === 'watermark' ? `Watermark: “${wsClip(it.text.trim(), 30)}”` : `Page numbers: ${pnText(it.fmt, it.start, WS.pages.length)}`;

/* ── On the page ── */
const WS_SVG = 'http://www.w3.org/2000/svg';
function wsMakeWhole(el, it) {
  const svg = document.createElementNS(WS_SVG, 'svg'), t = document.createElementNS(WS_SVG, 'text');
  svg.setAttribute('aria-hidden', String(it.kind !== 'watermark')); t.style.whiteSpace = 'pre'; t.style.fontKerning = 'none'; t.style.fontVariantLigatures = 'none';      // spaced letter by letter, as in the file
  svg.appendChild(t); el.classList.add('ws-whole'); el.appendChild(svg);
  if (it.kind === 'watermark') wsMoveWhole(t, it);
}
function wsPatchWhole(el, it, at = it) {
  const { width: W, height: H } = WS.vp, svg = el.firstChild, t = svg.firstChild, set = (k, v) => t.setAttribute(k, v);
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  set('fill', it.color); set('font-size', it.size);
  if (it.kind === 'numbers') {
    const s = pnSpot(it.pos, W, H, it.size);
    t.textContent = pnText(it.fmt, WS.cur + it.start, WS.pages.length);
    set('x', s.x); set('y', s.y); set('text-anchor', { left: 'start', center: 'middle', right: 'end' }[s.align]); t.style.fontFamily = WS_FONTS.Arial;
    return;
  }
  const x = at.x * W, y = at.y * H, live = WS.tool === 'watermark';
  t.textContent = it.text;
  set('x', x); set('y', y + 0.32 * it.size); set('text-anchor', 'middle'); set('transform', `rotate(${it.angle} ${x} ${y})`); set('fill-opacity', it.opacity / 100);
  t.style.fontFamily = WS_FONTS[it.font]; t.style.fontWeight = it.bold ? '700' : '400'; t.style.fontStyle = it.italic ? 'italic' : 'normal';
  set('tabindex', live ? '0' : '-1'); set('role', 'img'); set('aria-label', `Watermark: ${it.text}. Drag it, or use the arrow keys, to move it.`);
}
function wsMoveWhole(t, it) {
  let mv = null;
  const frac = v => Math.min(1, Math.max(0, v)), el = () => t.closest('.ws-obj');
  t.addEventListener('pointerdown', e => {
    if (e.button !== 0 || !e.isPrimary) return;
    e.preventDefault(); t.focus({ preventScroll: true });
    mv = { px: e.clientX, py: e.clientY, x: it.x, y: it.y }; t.setPointerCapture(e.pointerId);
    const second = p => { if (!p.isPrimary) drop(); };                   // a second finger: this is a pinch, not a drag
    document.addEventListener('pointerdown', second, true);
    ['pointerup', 'pointercancel'].forEach(k => t.addEventListener(k, () => document.removeEventListener('pointerdown', second, true), { once: true }));
  });
  t.addEventListener('pointermove', e => {
    if (!mv) return;
    const r = wsLayerRect();
    mv.x = frac(it.x + (e.clientX - mv.px) / r.width); mv.y = frac(it.y + (e.clientY - mv.py) / r.height);
    wsPatchWhole(el(), it, mv);
  });
  const done = () => { const m = mv; mv = null; if (m && (m.x !== it.x || m.y !== it.y)) wsSetWhole('watermark', { x: m.x, y: m.y }); };
  t.addEventListener('pointerup', done);
  const drop = () => { if (mv) { mv = null; if (t.isConnected) wsPatchWhole(el(), it); } };
  t.addEventListener('pointercancel', drop);
  t.addEventListener('keydown', e => {
    const st = e.shiftKey ? 16 : 4, d = { ArrowLeft: [-st, 0], ArrowRight: [st, 0], ArrowUp: [0, -st], ArrowDown: [0, st] }[e.key]; if (!d || WS.tool !== 'watermark') return;
    e.preventDefault();
    const r = wsLayerRect(); wsSetWhole('watermark', { x: frac(it.x + d[0] / r.width), y: frac(it.y + d[1] / r.height) }, 'nudge');
  });
}

/* ── In the file ── */
function wsWholeOverlay(it, vp, pageIdx) {
  if (it.kind === 'numbers') return { type: 'pagenumber', text: pnText(it.fmt, pageIdx + it.start, WS.pages.length), size: it.size, color: it.color, ...pnSpot(it.pos, vp.width, vp.height, it.size) };
  return { type: 'watermark', text: it.text, size: it.size, color: it.color, font: it.font, bold: it.bold, italic: it.italic, opacity: it.opacity / 100, angle: it.angle, xFrac: it.x, yFrac: it.y };
}

/* ── The panel ──
   Before it is added the panel fills in a draft; after that every choice changes the item at once. The draft follows along,
   so the next PDF, or adding it again, starts from the same choices. */
function wsAddWhole(kind, at) {
  if (!WS.pages.length) { toast('Please open a PDF first.', 'info'); return; }
  if (wsWhole(kind)) return;
  const draft = Object.assign(WS_WHOLE[kind].draft, at);
  if (kind === 'watermark' && !draft.text.trim()) { toast('Please type the words for your watermark first.', 'error'); $('wsInspector').querySelector('[data-whole="text"]').focus(); return; }
  const it = { kind, page: WS_EVERY, ...draft }, n = wsWholePages(it);
  WS.selId = wsAdd({ ...it, label: wsWholeLabel(it) }); wsChanged(); $('wsSideBody').scrollTop = 0;
  toast(n ? `${WS_WHOLE[kind].title} added to ${plural(n, 'page')}.` : 'This PDF has no pages like that yet. Please choose other pages.', n ? 'success' : 'info');
}
// merge: changes with the same word, made in quick succession, are one Undo step and leave the panel as it is
function wsSetWhole(kind, patch, merge) {
  const it = wsWhole(kind), panel = merge && merge !== 'nudge';
  Object.assign(WS_WHOLE[kind].draft, patch);
  if (!it) { if (!panel) wsRenderInspector(); return; }
  if (Object.keys(patch).every(k => it[k] === patch[k])) return;
  WS.hold = !!panel;
  wsUpdate(it.id, { ...patch, label: wsWholeLabel({ ...it, ...patch }) }, merge ? `whole:${merge}:${it.id}` : undefined);
  WS.hold = false;
}
function wsWholePanel(kind) {
  const w = WS_WHOLE[kind], it = wsWhole(kind), v = it || w.draft, row = (name, html) => `<div class="ws-crow"><span class="ws-lab">${name}</span>${html}</div>`;
  const pick = (k, label, list) => `<select data-whole="${k}" aria-label="${label}">${list.map(([a, b]) => `<option value="${a}"${v[k] === a ? ' selected' : ''}>${b}</option>`).join('')}</select>`;
  const step = (k, label, by, unit) => `<span class="ws-sizecell"><span class="ws-step"><button type="button" data-whole-step="${k}:${-by}" aria-label="${label}, less">−</button>` +
    `<input data-whole="${k}" type="number" min="${WS_LIMITS[k][0]}" max="${WS_LIMITS[k][1]}" value="${v[k]}" aria-label="${label}"><button type="button" data-whole-step="${k}:${by}" aria-label="${label}, more">+</button></span><span class="ws-hint">${unit}</span></span>`;
  const colours = '<span class="ws-swatches">' + ['#1b1b1b', '#6b6b6b', '#1d3d8f', '#c0262d', '#1e6a47'].map(c => `<button class="ws-swatch" type="button" style="background:${c}" data-whole-color="${c}" aria-label="Colour ${c}" aria-pressed="${v.color === c}"></button>`).join('') + '</span>';
  const pages = row('Pages', pick('on', 'Pages', Object.entries(WS_COVERS).map(([k, c]) => [k, c[0]])));
  const controls = kind === 'watermark'
    ? row('Words', `<input class="ws-words" data-whole="text" type="text" maxlength="80" autocomplete="off" value="${escHtml(v.text)}" aria-label="Watermark words">`) +
      row('Font', pick('font', 'Font', Object.keys(WS_FONTS).map(f => [f, f]))) + row('Size', step('size', 'Size in points', 4, 'pt')) + row('Colour', colours) +
      row('Style', '<span class="ws-swatches">' + ['bold', 'italic'].map(k => `<button class="ws-chip" type="button" data-whole-style="${k}" aria-pressed="${v[k]}">${k === 'bold' ? 'Bold' : 'Italic'}</button>`).join('') + '</span>') +
      row('Ink', `<span class="ws-range"><input data-whole="opacity" type="range" min="5" max="100" value="${v.opacity}" aria-label="How strong the ink is, in percent"><output>${v.opacity}%</output></span>`) +
      row('Slant', step('angle', 'Slant in degrees', 15, 'degrees')) + pages
    : row('Place', pick('pos', 'Place on the page', Object.entries(WS_PLACES))) + row('Style', pick('fmt', 'Style', ['n', 'page', 'of', 'dash'].map(f => [f, pnText(f, v.start, WS.pages.length || 12)]))) +
      row('Start at', step('start', 'First number', 1, '')) + row('Size', step('size', 'Size in points', 1, 'pt')) + row('Colour', colours) + pages;
  const say = it ? (kind === 'watermark' ? 'Drag it on the page, or tap where it should go. Every choice here shows straight away.' : 'Every choice here shows on the page straight away.')
    : kind === 'watermark' ? 'Your words across the pages, as real text.' : 'A number on your pages, as real text.';
  return `<h3>${w.title} <span class="ws-badge">On this device</span></h3><p>${say}</p><div class="ws-ctl">${controls}</div>` +
    (it && !wsWholePages(it) ? '<p class="ws-note">This PDF has no pages like that, so nothing shows. Please choose other pages.</p>' : '') +
    (it ? `<button class="ws-link" type="button" data-whole-remove>${w.remove}</button>` : `<button class="ws-btn ws-primary" type="button" data-whole-add>${w.add}</button>`);
}
{
  const box = $('wsInspector'), kind = () => WS_WHOLE[WS.tool] ? WS.tool : null;
  const now = k => (wsWhole(kind()) || WS_WHOLE[kind()].draft)[k];
  const inside = (k, v) => Math.min(WS_LIMITS[k][1], Math.max(WS_LIMITS[k][0], k === 'size' ? v : Math.round(v)));
  box.addEventListener('input', e => {
    const k = kind() && e.target.dataset.whole; if (!k || e.target.tagName === 'SELECT') return;
    if (k === 'text') { if (e.target.value.trim() || !wsWhole('watermark')) wsSetWhole(kind(), { text: e.target.value }, k); return; }      // an added watermark always says something
    const v = +e.target.value; if (e.target.value === '' || !Number.isFinite(v) || inside(k, v) !== v) return;                // half typed: wait
    if (k === 'opacity') e.target.nextElementSibling.textContent = v + '%';
    wsSetWhole(kind(), { [k]: v }, k);
    if (k === 'start') box.querySelectorAll('[data-whole="fmt"] option').forEach(o => { o.textContent = pnText(o.value, v, WS.pages.length || 12); });
  });
  let words = WS_WHOLE.watermark.draft.text;                           // the last words that said something
  box.addEventListener('focusin', e => { if (e.target.dataset.whole === 'text' && e.target.value.trim()) words = e.target.value; });
  box.addEventListener('change', e => {
    const k = kind() && e.target.dataset.whole; if (!k || WS.drawing) return;
    if (e.target.tagName === 'SELECT') { wsSetWhole(kind(), { [k]: e.target.value }); box.querySelector(`[data-whole="${k}"]`)?.focus(); return; }
    if (k === 'text') {
      if (e.target.value.trim() || !wsWhole('watermark')) return;
      e.target.value = words; wsSetWhole('watermark', { text: words }, k); toast('A watermark needs some words. To take it away, choose Remove watermark.', 'info'); return;
    }
    const v = e.target.value === '' || !Number.isFinite(+e.target.value) ? now(k) : inside(k, +e.target.value);
    e.target.value = v; wsSetWhole(kind(), { [k]: v }, k);
  });
  box.addEventListener('click', e => {
    if (!kind()) return;
    let b;
    const again = sel => box.querySelector(sel)?.focus({ preventScroll: true });              // the panel was drawn again: the keyboard goes back where it was
    if (e.target.closest('[data-whole-add]')) { wsAddWhole(kind()); again(matchMedia('(pointer: coarse)').matches ? 'select' : '[data-whole]'); }      // on a phone a text field would bring up the keyboard
    else if (e.target.closest('[data-whole-remove]')) { const it = wsWhole(kind()); if (it) wsRemove(it.id); again('[data-whole-add]'); }
    else if ((b = e.target.closest('[data-whole-color]'))) { wsSetWhole(kind(), { color: b.dataset.wholeColor }); again(`[data-whole-color="${b.dataset.wholeColor}"]`); }
    else if ((b = e.target.closest('[data-whole-style]'))) { wsSetWhole(kind(), { [b.dataset.wholeStyle]: !now(b.dataset.wholeStyle) }); again(`[data-whole-style="${b.dataset.wholeStyle}"]`); }
    else if ((b = e.target.closest('[data-whole-step]'))) { const [k, by] = b.dataset.wholeStep.split(':'); wsSetWhole(kind(), { [k]: inside(k, now(k) + +by) }); again(`[data-whole-step="${b.dataset.wholeStep}"]`); }
  });
}

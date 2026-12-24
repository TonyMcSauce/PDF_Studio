'use strict';
/* PDF Studio · Edit PDF workspace: tables, cell by cell
   The server finds the cells of ruled tables. Here each cell stands in for the text lines inside it, so one tap opens it,
   a small bar moves to the next one, and a whole row can be highlighted. An older server sends no cells and nothing changes.
   Every global starts with ws or WS so it cannot clash with another script. */
const WS_CELL_INSET = 0.7;        // points: keeps the table's own lines in view around an open cell
const WS_CELL_SMALLEST = 0.6;     // the server draws a cell's words no smaller than this share of their size
const WS_ROW_COLOR = '#ffff00';
WS.cell = null;                   // the id of the cell the bar belongs to

// The page as the server sent it, with every cell as an editable line in place of the lines it holds
function wsWithCells(pg) {
  if (!pg.cells || !pg.cells.length) return pg;
  const held = new Set(pg.inCells || []);
  const cells = pg.cells.map(c => {
    const [x0, y0, x1, y1] = c.box, d = WS_CELL_INSET, bases = c.bases || [y1 - 3], size = c.size || 10;
    const above = bases[0] - 0.75 * size - y0, under = y1 - bases[bases.length - 1] - 0.2 * size;
    return { ...c, bbox: [x0 + d, y0 + d, x1 - d, y1 - d], origin: [c.left || x0 + 2, bases[0]],
      cell: { row: c.row, col: c.col, align: c.align || 'left', pad: Math.max(0, (c.left || x0 + 2) - x0 - d),
              step: bases.length > 1 ? (bases[bases.length - 1] - bases[0]) / (bases.length - 1) : size * 1.22,
              at: Math.abs(above - under) < 4 || Math.min(above, under) < 0 ? 'center' : above < under ? 'start' : 'end',
              top: bases[0] - y0 - d, bottom: y1 - d - bases[bases.length - 1] } };
  });
  return { ...pg, lines: pg.lines.filter(l => !held.has(l.id)).concat(cells) };
}
const wsCellLine = id => { const pg = WS.lineCache[WS.cur]; return (pg && pg.lines.find(l => l.id === id && l.cell)) || null; };
const wsCellsOn = page => ((WS.lineCache[page] || {}).lines || []).filter(l => l.cell && l.editable).sort((a, b) => a.cell.row - b.cell.row || a.cell.col - b.cell.col);

/* ── How an open cell looks ── */
function wsShapeCell(el, it) {
  const c = it.cell, pt = v => `calc(${Math.max(0, v)} * var(--ws-pt))`;
  el.classList.add('ws-cell');
  el.style.width = it.w * 100 + '%'; el.style.minWidth = ''; el.style.height = 'auto'; el.style.minHeight = it.h * 100 + '%';
  el.style.justifyContent = c.at === 'center' ? 'center' : 'flex-' + c.at; el.style.textAlign = c.align;
  el.style.paddingLeft = c.align === 'left' ? pt(c.pad) : pt(1); el.style.paddingRight = pt(c.align === 'left' ? 0.4 : 1);
  el.style.paddingTop = c.at === 'start' ? pt(c.top - c.step / 2 - 0.32 * it.size) : '0';
  el.style.paddingBottom = c.at === 'end' ? pt(c.bottom - c.step / 2 + 0.32 * it.size) : '0';
  wsFitCell(el, it);
}
// Words that are too long for the cell are drawn smaller, as the server will do. True when even the smallest size is too big.
function wsFitCell(el, it) {
  const t = el.querySelector('.ws-txt'), high = it.h * $('wsLayer').offsetHeight + 1;
  if (!high || !el.isConnected) return false;
  for (let share = 1; ; share -= 0.04) {
    t.style.fontSize = `calc(${it.size * wsFitFactor(it) * share} * var(--ws-pt))`;
    el.style.lineHeight = `calc(${it.cell.step * share} * var(--ws-pt))`;
    if (t.scrollWidth <= t.clientWidth + 1 && t.offsetHeight <= high) return false;
    if (share - 0.04 < WS_CELL_SMALLEST - 0.001) return true;
  }
}

/* ── Moving from cell to cell ── */
// way: 'next', 'back', 'down' or 'up'. Carries on to the page after or before. { page, id }, or null at the end.
function wsCellToward(id, way) {
  const from = wsCellLine(id); if (!from) return null;
  const on = way === 'next' || way === 'down' ? 1 : -1, here = wsCellsOn(WS.cur), i = here.indexOf(from);
  if (way === 'next' || way === 'back') {
    if (here[i + on]) return { page: WS.cur, id: here[i + on].id };
    for (let p = WS.cur + on; p >= 0 && p < WS.pages.length; p += on) { const there = wsCellsOn(p); if (there.length) return { page: p, id: there[on > 0 ? 0 : there.length - 1].id }; }
    return null;
  }
  const x = (from.bbox[0] + from.bbox[2]) / 2, under = list => list.find(c => c.bbox[0] <= x && c.bbox[2] >= x);
  const ordered = list => on > 0 ? list : [...list].reverse();
  const hit = under(ordered(here).filter(c => (c.cell.row - from.cell.row) * on > 0));
  if (hit) return { page: WS.cur, id: hit.id };
  for (let p = WS.cur + on; p >= 0 && p < WS.pages.length; p += on) { const there = under(ordered(wsCellsOn(p))); if (there) return { page: p, id: there.id }; }
  return null;
}
// Saves what was typed. On a touch screen the keyboard is kept up when another cell is about to open.
function wsLeaveCell(keepKeyboard) {
  const a = document.activeElement;
  if (keepKeyboard && wsIsTouch()) wsGrabFocus(); else if (a && a.classList.contains('ws-txt')) a.blur();
}
async function wsMoveCell(way) {
  const to = wsCellToward(WS.cell, way);
  wsLeaveCell(!!to);
  if (!to) { wsPlaceCellBar(); return; }
  if (to.page !== WS.cur) { const bytes = WS.bytes; await wsGoto(to.page); if (WS.bytes !== bytes || WS.cur !== to.page) return; }
  await wsEditLine(to.id);
}
function wsCellKey(e) {
  const way = e.key === 'Tab' ? (e.shiftKey ? 'back' : 'next') : e.key === 'Enter' ? (e.shiftKey ? 'up' : 'down') : null;
  if (way) { e.preventDefault(); wsMoveCell(way); }
  else if (e.key === 'Escape') { e.preventDefault(); wsCloseCell(); }
}
function wsCloseCell() { wsLeaveCell(false); WS.cell = null; WS.selId = null; wsChanged(); }

/* ── Highlight a row ── */
function wsRowOf(id) {
  const from = wsCellLine(id); if (!from) return null;
  const pg = WS.lineCache[WS.cur], row = pg.lines.filter(l => l.cell && l.cell.row === from.cell.row), boxes = row.map(l => l.box);
  const x = Math.min(...boxes.map(b => b[0])), y = Math.min(...boxes.map(b => b[1])), x1 = Math.max(...boxes.map(b => b[2])), y1 = Math.min(...boxes.map(b => b[3]));
  const words = row.map(l => { const it = wsItemOfLine(l.id); return wsPlain(it ? it.text : l.text); }).filter(Boolean);
  return { key: `${WS.cur}:${from.cell.row}`, name: words[0] || '', x: x / pg.width, y: y / pg.height, w: (x1 - x) / pg.width, h: (y1 - y) / pg.height };
}
const wsRowMark = key => WS.items.find(i => i.kind === 'mark' && i.row === key);
function wsHighlightRow() {
  const id = WS.cell;
  wsLeaveCell(false);                                         // saves the words first and lets the whole row be seen
  const row = wsRowOf(id); if (!row) return;
  const { key, name, ...box } = row, on = wsRowMark(key);
  if (on) wsRemove(on.id);
  else wsAdd({ kind: 'mark', page: WS.cur, row: key, ...box, label: 'Highlighted row' + (name ? ': “' + wsClip(name, 30) + '”' : '') });
}

/* ── The bar ── */
const wsCellBar = document.createElement('div');
wsCellBar.id = 'wsCellBar'; wsCellBar.className = 'ws-cellbar hidden'; wsCellBar.setAttribute('role', 'toolbar'); wsCellBar.setAttribute('aria-label', 'Table');
wsCellBar.innerHTML = '<p id="wsCellNote" role="status" hidden>Too long for this cell. Try fewer words.</p>' +
  [['back', 'Previous cell', 'fa-arrow-left'], ['next', 'Next cell', 'fa-arrow-right'], ['down', 'Cell below', 'fa-arrow-down']]
    .map(([way, name, icon]) => `<button type="button" data-ws-cell="${way}" aria-label="${name}" title="${name}"><i class="fa-solid ${icon}" aria-hidden="true"></i></button>`).join('') +
  '<button type="button" data-ws-cell="row" class="ws-rowbtn" aria-pressed="false"><span class="ws-rowink" aria-hidden="true"></span>Highlight row</button>' +
  '<button type="button" data-ws-cell="done" class="ws-celldone">Done</button>';
$('workspaceScreen').appendChild(wsCellBar);
wsCellBar.addEventListener('mousedown', e => e.preventDefault());        // the caret stays in the cell until a button decides otherwise
wsCellBar.addEventListener('click', e => {
  const b = e.target.closest('[data-ws-cell]'); if (!b) return;
  const what = b.dataset.wsCell;
  if (what === 'done') wsCloseCell(); else if (what === 'row') wsHighlightRow(); else wsMoveCell(what);
});
function wsRenderCellBar() {
  if (WS.cell && (WS.tool !== 'edit' || !wsCellLine(WS.cell))) WS.cell = null;
  const open = !!WS.cell;
  wsCellBar.classList.toggle('hidden', !open);
  document.querySelector('.ws-stage-wrap').classList.toggle('ws-incell', open);
  if (!open) return;
  ['back', 'next', 'down'].forEach(way => { wsCellBar.querySelector(`[data-ws-cell="${way}"]`).disabled = !wsCellToward(WS.cell, way); });
  const row = wsRowOf(WS.cell);
  wsCellBar.querySelector('[data-ws-cell="row"]').setAttribute('aria-pressed', String(!!(row && wsRowMark(row.key))));
  const it = wsItemOfLine(WS.cell), el = it && wsObjEl(it.id);
  $('wsCellNote').hidden = !(el && wsFitCell(el, it));
  wsPlaceCellBar();
}
// Low on the page, and always above the keyboard, which covers the page without changing its size on an iPad
function wsCellFloor() {
  const vv = window.visualViewport, r = $('wsStage').getBoundingClientRect();
  return Math.min(r.bottom, vv ? vv.offsetTop + vv.height : window.innerHeight);
}
function wsPlaceCellBar() {
  if (wsCellBar.classList.contains('hidden')) return;
  const r = $('wsStage').getBoundingClientRect(), w = wsCellBar.offsetWidth;
  wsCellBar.style.top = Math.max(8, wsCellFloor() - wsCellBar.offsetHeight - 12) + 'px';
  wsCellBar.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + (r.width - w) / 2)) + 'px';
}
// Leaves the page still while the open cell can be seen, so moving along a row does not make it jump
function wsKeepCellInView(id) {
  const el = wsObjEl(id); if (!el) return;
  const b = el.getBoundingClientRect(), r = $('wsStage').getBoundingClientRect(), floor = wsCellFloor() - wsCellBar.offsetHeight - 24;
  if (b.top < r.top + 8 || b.bottom > floor || b.left < r.left + 4 || b.right > r.right - 4) wsScrollIntoClear(id);
}
{
  const settle = () => {
    if (!WS.cell) return;
    wsPlaceCellBar();
    const it = wsItemOfLine(WS.cell); if (it && document.activeElement && document.activeElement.classList.contains('ws-txt')) wsKeepCellInView(it.id);
  };
  if (window.visualViewport) { window.visualViewport.addEventListener('resize', settle); window.visualViewport.addEventListener('scroll', wsPlaceCellBar); }
  window.addEventListener('resize', settle);
  $('workspaceScreen').addEventListener('scroll', wsPlaceCellBar, { passive: true });
}

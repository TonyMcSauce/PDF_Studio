'use strict';
/* PDF Studio · Edit PDF workspace: the bar at the foot of the screen on phones and tablets
   A page fills a phone, so nothing may live underneath it. The page scrolls by itself in the middle, and the panels sit in
   a drawer that opens from a row of tabs in reach of a thumb. The page stays in view above it. On a phone held sideways
   the same tabs stand beside the page. On a wide screen this file does nothing and the panels are a column, as ever.
   Every global starts with ws or WS so it cannot clash with another script. */

const wsNarrow = window.matchMedia('(max-width: 980px)');
const wsBeside = window.matchMedia('(min-width: 561px) and (max-width: 980px) and (max-height: 500px)');
const WSD = { tab: 'options', size: 'shut', tool: null, bytes: null, aim: '', swallow: false };       // size: shut, half or tall

const wsDockPane = () => $('wsSideBody').querySelector(`[data-ws-pane="${WSD.tab}"]`);
// How tall the drawer is at each size. It is never taller than what is in it.
function wsDockHeight(size) {
  if (size === 'shut') return 0;
  const all = $('workspaceScreen').clientHeight, over = document.querySelector('.ws-bar').offsetHeight + (window.innerWidth <= 560 ? $('wsTools').offsetHeight : 0);
  const room = all - over - $('wsDock').offsetHeight;
  return Math.max(0, Math.min(wsDockPane().offsetHeight, Math.round(size === 'tall' ? room - 24 : Math.min(all * 0.46, room - 110))));
}
function wsDockFit() {
  const open = !wsNarrow.matches || wsBeside.matches || WSD.size !== 'shut';
  $('wsSideBody').classList.toggle('ws-shut', !open);
  $('wsSideBody').style.height = wsNarrow.matches && !wsBeside.matches ? wsDockHeight(WSD.size) + 'px' : '';
}
function wsDockOpen(size, tab = WSD.tab) { WSD.size = size; WSD.tab = tab; wsRenderDock(); }

function wsRenderDock() {
  const side = $('wsSide'), whole = !!WS_WHOLE[WS.tool];
  side.classList.toggle('ws-off', !WS.pages.length);
  if (WSD.bytes !== WS.bytes) { WSD.bytes = WS.bytes; WSD.size = 'shut'; WSD.tab = 'options'; WSD.tool = WS.tool; WSD.aim = ''; }
  if (WSD.tool !== WS.tool) {                                          // these two are set in the panel; every other tool is used on the page
    WSD.tool = WS.tool; WSD.size = whole ? 'half' : 'shut'; WSD.tab = 'options'; $('wsSideBody').scrollTop = 0;
  }
  if (WSD.tab === 'pages' && WS.pages.length < 2) WSD.tab = 'options';
  document.querySelectorAll('#wsDock [data-ws-tab]').forEach(b => {
    const on = b.dataset.wsTab === WSD.tab && (WSD.size !== 'shut' || wsBeside.matches);
    b.setAttribute('aria-expanded', String(on));
  });
  $('wsSideBody').querySelectorAll('[data-ws-pane]').forEach(p => p.classList.toggle('ws-away', wsNarrow.matches && p.dataset.wsPane !== WSD.tab));
  const tool = document.querySelector(`#wsTools [data-ws-tool="${WS.tool}"] span`);
  $('wsTabTool').textContent = WS.tool === 'select' || !tool || wsBeside.matches || window.innerWidth < 360 ? 'Options' : tool.textContent;
  $('wsTabPages').classList.toggle('hidden', WS.pages.length < 2);
  $('wsTabPage').textContent = `${WS.cur + 1} of ${WS.pages.length}`;
  $('wsTabCount').textContent = String(WS.items.length); $('wsTabCount').classList.toggle('hidden', !WS.items.length);
  $('wsTabKeep').textContent = WSK.on ? 'Kept' : 'Keep'; $('wsTabKeep').parentElement.classList.toggle('ws-kept', WSK.on);
  wsDockFit();
  if (wsNarrow.matches && whole && WSD.size !== 'shut') wsDockAim(); else WSD.aim = '';
}
// Brings the watermark or the page numbers into what is left of the page, so each choice can be seen
function wsDockAim() {
  const it = wsWhole(WS.tool) || WS_WHOLE[WS.tool].draft, y = WS.tool === 'watermark' ? it.y : it.pos.startsWith('top') ? 0 : 1, key = `${WS.tool} ${it.pos || ''} ${WSD.size}`;
  if (WSD.aim === key) return;
  WSD.aim = key;
  setTimeout(() => {                                                   // once the drawer has settled
    const stage = $('wsStage'); if (WSD.aim !== key) return;
    stage.scrollTo({ top: y * $('wsPageCanvas').offsetHeight - stage.clientHeight / 2 + 12, behavior: 'smooth' });
  }, 260);
}
// A change picked from the list is shown on the page above the drawer
function wsDockShow(id) { if (wsNarrow.matches && wsObjEl(id)) wsScrollIntoClear(id); }

{
  const side = $('wsSide'), dock = $('wsDock'), body = $('wsSideBody'), thumbs = $('wsThumbs');
  // Undo, Redo and the pages belong to the bar on a small screen, and to their old places on a wide one
  const settle = () => {
    if (wsNarrow.matches) { dock.append($('wsUndo'), $('wsRedo')); body.prepend(thumbs); }
    else { $('wsChange').after($('wsUndo'), $('wsRedo')); document.querySelector('.ws-stage-wrap').before(thumbs); }
    wsRenderDock();
  };
  wsNarrow.addEventListener('change', settle); wsBeside.addEventListener('change', settle);
  window.addEventListener('resize', wsDockFit);
  settle();

  dock.addEventListener('click', e => {
    const b = e.target.closest('[data-ws-tab]'); if (!b) return;
    const tab = b.dataset.wsTab;
    if (wsBeside.matches) wsDockOpen(WSD.size, tab);
    else if (WSD.size !== 'shut' && WSD.tab === tab) wsDockOpen('shut');
    else { wsDockOpen(WSD.size === 'shut' ? 'half' : WSD.size, tab); body.scrollTop = 0; }
  });
  thumbs.addEventListener('click', e => { if (wsNarrow.matches && e.target.closest('.ws-thumb')) $('wsStage').scrollTop = 0; });
  side.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !wsNarrow.matches || wsBeside.matches || WSD.size === 'shut') return;
    e.stopPropagation(); wsDockOpen('shut'); dock.querySelector(`[data-ws-tab="${WSD.tab}"]`).focus();
  });

  // Dragging the bar up or down. A press that does not travel is still a tap on a tab.
  let d = null;
  dock.addEventListener('pointerdown', e => {
    if (!e.isPrimary || e.button !== 0 || !wsNarrow.matches || wsBeside.matches) return;
    WSD.swallow = false; d = { id: e.pointerId, y: e.clientY, h: body.offsetHeight, moved: false, last: e.clientY, t: e.timeStamp, v: 0 };
  });
  dock.addEventListener('pointermove', e => {
    if (!d || e.pointerId !== d.id) return;
    const up = d.y - e.clientY;
    if (!d.moved) { if (Math.abs(up) < 8) return; d.moved = true; dock.setPointerCapture(d.id); body.classList.remove('ws-shut'); body.classList.add('ws-drag'); }
    if (e.timeStamp > d.t) d.v = 0.6 * d.v + 0.4 * (d.last - e.clientY) / (e.timeStamp - d.t);
    d.last = e.clientY; d.t = e.timeStamp;
    body.style.height = Math.max(0, Math.min(wsDockHeight('tall'), d.h + up)) + 'px';
  });
  const drop = e => {
    if (!d || e.pointerId !== d.id) return;
    const was = d; d = null; if (!was.moved) return;
    body.classList.remove('ws-drag'); WSD.swallow = true; setTimeout(() => { WSD.swallow = false; }, 60);
    const h = body.offsetHeight, half = wsDockHeight('half'), tall = wsDockHeight('tall');
    if (Math.abs(was.v) > 0.35) WSD.size = was.v > 0 ? (h > half + 8 || was.h >= half ? 'tall' : 'half') : h > half ? 'half' : 'shut';      // a flick
    else WSD.size = h < half / 2 ? 'shut' : h < (half + tall) / 2 ? 'half' : 'tall';
    wsRenderDock();
  };
  dock.addEventListener('pointerup', drop); dock.addEventListener('pointercancel', drop);
  dock.addEventListener('click', e => { if (WSD.swallow) { WSD.swallow = false; e.stopPropagation(); e.preventDefault(); } }, true);
}

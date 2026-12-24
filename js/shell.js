'use strict';
/* PDF Studio · The frame around the tools: keeps the open tool in view on the tool rail, and
   keeps the promise in the header true for whichever tool is open.
   Watches class changes instead of being called, so it works however a tool was opened (home card,
   hero button, rail or code). Shares $ and SERVER_TOOLS from core.js. */

const isNarrow = window.matchMedia('(max-width: 860px)');
/* On phones the page can be above or below the controls. Away means most of it is behind the header, the pinned bar
   or the edge of the screen. */
function pageAway() {
  if (!isNarrow.matches) return false;
  const r = $('previewWrap').getBoundingClientRect(), top = document.querySelector('.sidebar').getBoundingClientRect().bottom;
  const end = $('previewFooter').getBoundingClientRect().top || window.innerHeight;
  return Math.min(r.bottom, end) - Math.max(r.top, top) < 0.9 * Math.min(r.height, end - top);
}
// Brings the page into view. True if it had to move.
function showPage() {
  const away = pageAway();
  if (away) document.querySelector('.preview-area').scrollIntoView({ block: 'nearest', behavior: 'instant' });
  return away;
}

(function () {
  const rail = document.querySelector('.sidebar'), nav = rail.querySelector('.tool-nav');
  const home = $('homeScreen'), editor = $('editorScreen'), workspace = $('workspaceScreen');
  const isOpen = el => !el.classList.contains('hidden');
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  const EDGE = 44;                                   // room for the fade that says "there is more this way"

  /* ── Tool rail ── */
  // Sideways on phones, up and down on desktop: the same sums either way round
  function measure() {
    const across = getComputedStyle(nav).flexDirection === 'row';
    return across
      ? { across, at: rail.scrollLeft, room: rail.clientWidth, all: rail.scrollWidth }
      : { across, at: rail.scrollTop, room: rail.clientHeight, all: rail.scrollHeight };
  }
  function hint() {                                  // fade the edges that have more tools behind them
    const { at, room, all } = measure();
    rail.classList.toggle('more-before', at > 4);
    rail.classList.toggle('more-after', at + room < all - 4);
  }
  // Only the rail is scrolled. scrollIntoView would also move the page.
  function reveal(animate) {
    const btn = nav.querySelector('.tool-btn.active');
    if (!btn || !rail.clientWidth) return;
    const { across, at, room } = measure(), r = rail.getBoundingClientRect(), b = btn.getBoundingClientRect();
    const start = across ? b.left - r.left : b.top - r.top, size = across ? b.width : b.height;
    if (start < EDGE || start + size > room - EDGE) {
      const to = Math.max(0, at + start - (room - size) / 2);
      rail.scrollTo({ [across ? 'left' : 'top']: to, behavior: animate && !calm.matches ? 'smooth' : 'instant' });
    }
    hint();
  }
  rail.addEventListener('scroll', hint, { passive: true });
  window.addEventListener('resize', () => reveal(false));

  /* ── Header promise ── */
  function promise() {
    const name = nav.querySelector('.tool-btn.active')?.dataset.panel;
    const where = isOpen(workspace) ? 'Runs on your device, except steps marked Server'
      : !isOpen(editor) ? 'Most tools run on your device'
      : SERVER_TOOLS.has(name) ? 'Uses our server, then deletes your file'
      : 'This tool runs on your device';
    const text = `${where} · No sign-up · No tracking`;
    if ($('tagline').textContent !== text) $('tagline').textContent = text;
  }

  /* ── The pinned bar on phones ──
     The open tool's main button moves into the bar at the bottom, beside Download PDF, so the next step is always in
     reach. It is the same button, so everything that enables, renames or presses it still works. On wide screens, or
     without a file, it sits in its panel. Compress keeps its button under the note about what compressing does. */
  const bar = $('previewFooter'), area = document.querySelector('.preview-area');
  const spot = document.createComment('main button');
  let docked = null;
  function dock() {
    const tool = S.activeTool, on = isNarrow.matches && isOpen(editor) && tool !== 'compress' && !area.matches('.is-empty, .photo-mode');
    const want = on ? (docked && docked.tool === tool ? docked.btn : $(`panel-${tool}`)?.querySelector('.btn-action')) || null : null;
    if (want === (docked && docked.btn)) return;
    if (docked) spot.replaceWith(docked.btn);
    docked = want && { tool, btn: want };
    if (want) { want.replaceWith(spot); bar.prepend(want); }
  }
  isNarrow.addEventListener('change', dock);

  let wasOpen = isOpen(editor);
  const watch = new MutationObserver(() => {
    dock();
    const open = isOpen(editor);
    if (open) reveal(wasOpen);                       // coming from another screen: be there already, do not travel
    wasOpen = open;
    promise();
  });
  watch.observe(nav, { attributes: true, attributeFilter: ['class'], subtree: true });
  [home, editor, workspace, area].forEach(el => watch.observe(el, { attributes: true, attributeFilter: ['class'] }));
  dock();
  promise();
})();

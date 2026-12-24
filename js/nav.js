'use strict';
/* PDF Studio · Addresses, Back and Forward
   Every tool has an address after the #, which works on any static host, under a sub path and offline.

   History is kept to two steps at most: home, then the open tool. Opening a tool from home adds a step, so
   Back returns home. Switching tools with the rail replaces that step, because it is a sideways move: with a
   step for each, someone who looked at ten tools would need ten presses to get out. The Home button goes back
   to the home step rather than adding another one.
   Shares globals (S, $, loading) from core.js and toolTitle from carry.js. */

const NAV_SLUGS = {
  edit: 'edit', merge: 'merge', split: 'split', compress: 'compress', imagestopdf: 'images-to-pdf', pages: 'organize-pages',
  croppdf: 'crop-pdf', txttopdf: 'txt-to-pdf', annotate: 'annotate', text: 'add-text', image: 'add-image', watermark: 'watermark',
  pagenumbers: 'page-numbers', redact: 'redact', signature: 'sign', security: 'protect', unlock: 'unlock',
  pdftoword: 'pdf-to-word', pdftoexcel: 'pdf-to-excel', pdftopptx: 'pdf-to-powerpoint', heic: 'heic-to-jpg', convertimg: 'convert-image',
  resizeimg: 'resize-image', cleanimg: 'remove-photo-details', pdftoimages: 'pdf-to-images', rotateimg: 'rotate-image', cropimg: 'crop-image',
};
const NAV_HOME_ANCHOR = '#tools';                 // the hero's "Browse all tools" link, which is a place on the home page
const NAV_HOME_TITLE = document.title;

/* Each history step carries { view, at, up }: at is its place in the list, up is how many steps back the home
   step is, or null when the person arrived straight at a tool and there is no home step behind it. */
const NAV = { ready: false, view: 'home', at: 0, up: 0, moving: 0 };

function navViewFromHash() {
  let slug = location.hash.slice(1).toLowerCase();
  try { slug = decodeURIComponent(slug); } catch (_) { /* not an address of ours */ }
  return Object.keys(NAV_SLUGS).find(v => NAV_SLUGS[v] === slug) || 'home';
}
const navUrl = view => location.pathname + location.search + (view === 'home' ? '' : '#' + NAV_SLUGS[view]);
function navWrite(how, state, url = navUrl(state.view)) {
  NAV.at = state.at; NAV.up = state.up;
  try { history[how](state, '', url); } catch (_) { /* a browser that refuses: the app still works without addresses */ }
}

/* Called by showHome, showEditor and wsOpen once they have changed the screen */
function navShown(view) {
  if (!NAV.ready) return;
  NAV.view = view;
  document.title = view === 'home' ? NAV_HOME_TITLE : `${toolTitle(view)} · PDF Studio`;
  if (NAV.moving) return;                         // the browser is still moving; navArrived settles the address
  const st = history.state;
  if (st && st.view === view) return;
  if (view === 'home') {
    if (st && st.up) navGo(-st.up);
    else navWrite('replaceState', { view, at: NAV.at, up: 0 });
  } else if (!st || st.view === 'home') {
    navKeepPlace();
    navWrite('pushState', { view, at: NAV.at + 1, up: 1 });
  }
  else navWrite('replaceState', { ...st, view });
}
// Moves through history ourselves. If the browser never answers, carry on from where we are.
function navGo(steps) {
  clearTimeout(NAV.moving);
  NAV.moving = setTimeout(navArrived, 1500);
  history.go(steps);
}
function navArrived() {
  clearTimeout(NAV.moving); NAV.moving = 0;
  if (history.state) { NAV.at = history.state.at; NAV.up = history.state.up; }
  navShown(NAV.view);                             // the person may have opened another tool meanwhile
}

function navShow(view) {
  if (view === NAV.view) return;
  if (view === 'home') showHome(); else if (view === 'edit') wsOpen(); else showEditor(view);
}

/* What is open on top of the screen closes first, the way Escape does. True if something was. A step that cannot
   be cancelled, such as building a PDF, keeps the person where they are until it is done. */
function navCloseTop() {
  if (!$('loadingOverlay').classList.contains('hidden')) { if (_loadingCancel) _loadingCancel(); return true; }
  return wsCloseTop();
}

function navChanged() {
  if (NAV.moving) { navArrived(); return; }
  let st = history.state;
  if (!st || !st.view) {                          // an address typed or a link followed inside the page
    const view = navViewFromHash();
    st = { view, at: NAV.at + 1, up: view === 'home' ? 0 : NAV.up === null ? null : NAV.up + 1 };
    navWrite('replaceState', st, location.hash === NAV_HOME_ANCHOR ? location.href : undefined);
    wsCloseTop();
  } else if (st.at !== NAV.at && navCloseTop()) { navGo(NAV.at - st.at); return; }
  NAV.at = st.at; NAV.up = st.up;
  if (st.y !== undefined) _homeScrollY = st.y;
  navShow(st.view);
}

// The home step remembers how far down the tool list the person was, so Back and reload both return there
function navKeepPlace() {
  const st = history.state;
  if (st && st.view === 'home') { try { history.replaceState({ ...st, y: _homeScrollY }, ''); } catch (_) { /* not essential */ } }
}

/* Start-up, called last by init.js: opens the tool the address names, or home */
function navStart() {
  const view = navViewFromHash(), st = history.state, known = st && st.view === view;
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';    // we put people back ourselves
  navWrite('replaceState', known ? st : { view, at: 0, up: view === 'home' ? 0 : null },
    location.hash === NAV_HOME_ANCHOR ? location.href : undefined);            // an address we do not know becomes plain home
  NAV.ready = true;
  if (view === 'home') {
    showHome();
    if (known && st.y) { _homeScrollY = st.y; scrollPage(st.y); }
  } else navShow(view);
  delete document.documentElement.dataset.opening;                             // set by theme-init.js so home never flashes first
  window.addEventListener('popstate', navChanged);
  window.addEventListener('pagehide', () => { if (NAV.view === 'home') { _homeScrollY = window.scrollY; navKeepPlace(); } });
}

// A place on the home page, not a step in history
document.querySelectorAll(`a[href="${NAV_HOME_ANCHOR}"]`).forEach(a => a.addEventListener('click', e => {
  e.preventDefault();
  const el = $(NAV_HOME_ANCHOR.slice(1));
  el.tabIndex = -1; el.scrollIntoView(); el.focus({ preventScroll: true });    // the keyboard carries on from there too
}));

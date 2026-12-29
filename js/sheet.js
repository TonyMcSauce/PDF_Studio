'use strict';
/* PDF Studio · Menus and questions in the app's own look.
   A phone opens its own grey menu for every dropdown, and a button that turns into a question is easy to miss.
     Dropdowns   the <select> stays on the page and keeps its value; only the list it opens is ours (shOpenList).
     Questions   shAsk({ title, text, main, onMain, other, onOther, no }). Closing it any other way always means no.
     Sheets      on a phone every dialog rises from the bottom, and its handle pulls it down to close.
   Shares $, show and hide from core.js. Escape and the Back button come through wsCloseTop in workspace.js. */
document.body.insertAdjacentHTML('beforeend', `
<div id="shList" class="ws-scrim sh hidden" role="dialog" aria-modal="true" aria-labelledby="shListTitle">
  <div class="ws-modal">
    <div class="sh-head"><h2 id="shListTitle"></h2><button class="icon-btn" type="button" id="shListClose" aria-label="Close, change nothing"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button></div>
    <div id="shListBox" class="sh-list" role="listbox" aria-labelledby="shListTitle"></div>
  </div>
</div>
<div id="shAsk" class="ws-scrim sh hidden" role="alertdialog" aria-modal="true" aria-labelledby="shAskTitle" aria-describedby="shAskText">
  <div class="ws-modal">
    <h2 id="shAskTitle" tabindex="-1"></h2>
    <p id="shAskText"></p>
    <div class="sh-do">
      <button id="shAskMain" class="ws-btn ws-primary" type="button">Continue</button>
      <button id="shAskOther" class="ws-btn" type="button">Continue anyway</button>
      <button id="shAskNo" class="ws-link" type="button">Go back</button>
    </div>
  </div>
</div>`);

const SH = { sel: null, find: '', back: null, ask: null, typed: '', typedAt: 0 };
const shCoarse = matchMedia('(pointer: coarse)');
const shIsOpen = id => !$(id).classList.contains('hidden');
/* Putting the focus on a dropdown makes an iPhone open its own grey menu, so on a touch screen the panel's heading takes it */
function shFocus(el) {
  if (el && el.tagName === 'SELECT' && shCoarse.matches) {
    el = el.closest('.ws-panel')?.querySelector('h3'); if (el) el.tabIndex = -1;
  }
  el?.focus({ preventScroll: true });
}

/* ── Dropdowns ── */
function shTitle(sel) {
  const label = sel.labels && sel.labels[0];
  return (label ? label.textContent : sel.getAttribute('aria-label') || 'Choose one').trim();
}
// A panel may be drawn again while its list is open, which leaves a new dropdown in the old one's place
function shWhere(sel) {
  if (sel.id) return '#' + CSS.escape(sel.id);
  const k = ['whole', 'wsK'].find(d => sel.dataset[d]);
  return k ? `select[data-${k === 'wsK' ? 'ws-k' : k}="${sel.dataset[k]}"]` : '';
}
const SH_FACES = ['Arial', 'Helvetica', 'Times New Roman', 'Courier New', 'Georgia', 'Verdana'];
function shOpenList(sel, touch) {
  if (sel.disabled || shIsOpen('shList')) return;
  if (!touch) sel.focus({ preventScroll: true });
  SH.sel = sel; SH.find = shWhere(sel); SH.back = touch ? null : sel; SH.typed = '';
  $('shListTitle').textContent = shTitle(sel);
  const box = $('shListBox'); box.textContent = '';
  [...sel.options].forEach((o, i) => {
    const b = document.createElement('button'), spot = /^(top|bottom)-(left|center|right)$/.exec(o.value);
    b.type = 'button'; b.className = 'sh-opt'; b.dataset.at = i; b.disabled = o.disabled;
    b.setAttribute('role', 'option'); b.setAttribute('aria-selected', String(o.selected)); b.tabIndex = o.selected ? 0 : -1;
    const words = document.createElement('span'); words.textContent = o.textContent.trim();
    if (SH_FACES.includes(o.value)) words.style.fontFamily = `"${o.value}"`;                     // a font shows itself
    if (spot) { const pic = document.createElement('i'); pic.className = `sh-page sh-${spot[1]} sh-${spot[2]}`; pic.setAttribute('aria-hidden', 'true'); b.append(pic); }
    b.append(words); box.append(b);
  });
  const scrim = $('shList'), near = !shCoarse.matches && innerWidth > 560, card = scrim.querySelector('.ws-modal');
  scrim.classList.toggle('sh-near', near); card.removeAttribute('style'); show(scrim);
  if (near) {                                                                                    // beside the dropdown, on whichever side has room
    const r = sel.getBoundingClientRect(), under = innerHeight - r.bottom - 14, over = r.top - 14, w = Math.max(200, r.width), up = under < Math.min(card.offsetHeight, 240) && over > under;
    Object.assign(card.style, { width: w + 'px', left: Math.max(8, Math.min(r.left, innerWidth - w - 8)) + 'px', maxHeight: Math.min(380, up ? over : under) + 'px', [up ? 'bottom' : 'top']: (up ? innerHeight - r.top : r.bottom) + 6 + 'px' });
  }
  const on = box.querySelector('[aria-selected="true"]') || box.firstElementChild;
  on?.focus({ preventScroll: true }); on?.scrollIntoView({ block: 'nearest' });
}
function shCloseList() {
  if (!shIsOpen('shList')) return;
  hide($('shList')); const back = SH.back; SH.sel = SH.back = null;
  if (back) (back.isConnected ? back : SH.find && document.querySelector(SH.find))?.focus({ preventScroll: true });
}
function shChoose(at) {
  let sel = SH.sel; shCloseList();
  if (sel && !sel.isConnected) sel = SH.find ? document.querySelector(SH.find) : null;
  if (!sel || sel.selectedIndex === at) return;
  sel.selectedIndex = at;
  sel.dispatchEvent(new Event('input', { bubbles: true })); sel.dispatchEvent(new Event('change', { bubbles: true }));
}
{
  const mine = e => e.target.closest?.('select');
  // A finger: stopping the end of the tap is what keeps the phone's own menu shut. A finger that moved was scrolling.
  let tap = null;
  document.addEventListener('touchstart', e => {
    const el = e.touches.length === 1 && mine(e); tap = el ? { el, x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
  }, { passive: true, capture: true });
  document.addEventListener('touchend', e => {
    const t = tap; tap = null; if (!t || !e.cancelable) return;
    const at = e.changedTouches[0]; if (Math.hypot(at.clientX - t.x, at.clientY - t.y) > 10) return;
    e.preventDefault(); shOpenList(t.el, true);
  }, { passive: false, capture: true });
  document.addEventListener('touchcancel', () => { tap = null; }, { passive: true, capture: true });
  // A mouse: the browser's list opens on the press, ours on the click that follows
  document.addEventListener('mousedown', e => { if (e.button === 0 && mine(e)) e.preventDefault(); }, true);
  document.addEventListener('click', e => {
    const sel = mine(e) || (e.target.closest?.('label')?.control?.matches('select') ? e.target.closest('label').control : null); if (!sel) return;
    e.preventDefault(); shOpenList(sel, shCoarse.matches);
  });
  document.addEventListener('keydown', e => {
    if (!mine(e) || e.ctrlKey || e.metaKey || ![' ', 'Enter', 'ArrowDown', 'ArrowUp', 'F4'].includes(e.key)) return;
    e.preventDefault(); e.stopPropagation(); shOpenList(mine(e), false);
  }, true);

  const box = $('shListBox');
  box.addEventListener('click', e => { const b = e.target.closest('.sh-opt'); if (b) shChoose(+b.dataset.at); });
  box.addEventListener('keydown', e => {
    const all = [...box.querySelectorAll('.sh-opt:not(:disabled)')], i = all.indexOf(document.activeElement);
    let to = { ArrowDown: all[i + 1], ArrowUp: all[i - 1], Home: all[0], End: all[all.length - 1] }[e.key];
    if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) {            // typing the first letters finds a choice
      SH.typed = (e.timeStamp - SH.typedAt < 700 ? SH.typed : '') + e.key.toLowerCase(); SH.typedAt = e.timeStamp;
      to = all.find(b => b.textContent.trim().toLowerCase().startsWith(SH.typed));
    } else if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault(); if (!to) return;
    all.forEach(b => { b.tabIndex = b === to ? 0 : -1; }); to.focus();
  });
  $('shListClose').addEventListener('click', shCloseList);
  addEventListener('resize', () => { if ($('shList').classList.contains('sh-near')) shCloseList(); });
  document.addEventListener('scroll', e => { if (shIsOpen('shList') && $('shList').classList.contains('sh-near') && !$('shList').contains(e.target)) shCloseList(); }, true);
}

/* ── Questions ── */
function shAsk(q) {
  SH.ask = q; SH.back = document.activeElement;
  $('shAskTitle').textContent = q.title; $('shAskText').textContent = q.text;
  $('shAskMain').textContent = q.main; $('shAskNo').textContent = q.no;
  $('shAskOther').textContent = q.other || ''; $('shAskOther').classList.toggle('hidden', !q.other);
  show($('shAsk')); $('shAskTitle').focus({ preventScroll: true });                               // never on a button: a stray Enter must not throw work away
}
function shAnswer(what) {
  const q = SH.ask; if (!q) return;
  SH.ask = null; hide($('shAsk')); const back = SH.back; SH.back = null;
  if (back?.isConnected && back !== document.body) back.focus({ preventScroll: true });
  if (q[what]) q[what]();
}
$('shAskMain').addEventListener('click', () => shAnswer('onMain'));
$('shAskOther').addEventListener('click', () => shAnswer('onOther'));
$('shAskNo').addEventListener('click', () => shAnswer());

// Closes a list or a question without changing anything. True if one was open.
function shClose() {
  if (shIsOpen('shList')) shCloseList(); else if (shIsOpen('shAsk')) shAnswer(); else return false;
  return true;
}
['shList', 'shAsk'].forEach(id => {
  $(id).addEventListener('click', e => { if (e.target.id === id) shClose(); });
  // The editor's shortcuts belong to the page underneath. Tab and Escape are looked after in workspace.js.
  $(id).addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') e.preventDefault();
    if (e.key !== 'Tab' && e.key !== 'Escape') e.stopPropagation();
  });
});

/* ── Every dialog on a phone is a sheet with a handle that works ── */
document.querySelectorAll('.ws-scrim').forEach(scrim => {
  const card = scrim.querySelector('.ws-modal'), grab = document.createElement('div');
  grab.className = 'sh-grab'; grab.setAttribute('aria-hidden', 'true'); card.prepend(grab);
  let d = null;
  const zone = e => e.target === grab || (!e.target.closest('button') && !!e.target.closest('.sh-head, h2'));
  card.addEventListener('mousedown', e => { if (zone(e) && getComputedStyle(grab).display !== 'none') e.preventDefault(); });      // or a pull selects words, and the next one drags them
  card.addEventListener('pointerdown', e => {
    if (!e.isPrimary || e.button !== 0 || !zone(e) || getComputedStyle(grab).display === 'none') return;
    d = { id: e.pointerId, y: e.clientY, dy: 0, last: e.clientY, t: e.timeStamp, t0: e.timeStamp, v: 0 }; card.setPointerCapture(e.pointerId);
  });
  card.addEventListener('pointermove', e => {
    if (!d || e.pointerId !== d.id) return;
    const dt = e.timeStamp - d.t; if (dt > 0) { d.v = (e.clientY - d.last) / dt; d.last = e.clientY; d.t = e.timeStamp; }
    d.dy = Math.max(0, e.clientY - d.y); card.style.transform = d.dy ? `translateY(${d.dy}px)` : '';
  });
  const end = e => {
    if (!d || e.pointerId !== d.id) return;
    const { dy, v, t, t0 } = d, quick = dy > 24 && (dy / (e.timeStamp - t0) > .5 || v > .5 && e.timeStamp - t < 80); d = null;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches, away = e.type === 'pointerup' && (dy > card.offsetHeight * .3 || quick);
    const from = `translateY(${dy}px)`; card.style.transform = '';
    if (!away) { if (dy && !still) card.animate([{ transform: from }, { transform: 'none' }], { duration: 180, easing: 'ease-out' }); return; }
    if (still) { wsCloseTop(); return; }
    const go = card.animate([{ transform: from }, { transform: 'translateY(100%)' }], { duration: 160, easing: 'ease-in', fill: 'forwards' });
    go.onfinish = () => { if (!scrim.classList.contains('hidden')) wsCloseTop(); go.cancel(); };
  };
  card.addEventListener('pointerup', end); card.addEventListener('pointercancel', end);
});

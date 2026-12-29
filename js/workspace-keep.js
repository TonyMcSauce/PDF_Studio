'use strict';
/* PDF Studio · Edit PDF workspace: keep a PDF for later
   Only when the person asks, one PDF and its whole history (every change, Undo and Redo) are kept in this browser's own
   storage, saved again after each change, until they choose Forget this file. Nothing here talks to the server.

   The browser database holds one document in three records: 'meta' (what the cards say), 'state' (the changes) and 'file'
   (the PDF itself, written once). Whoever keeps or reopens it signs meta with a new owner, and every save checks that
   signature first, so two open tabs can never write over each other: the older one stops and says so. The same signature
   is in local storage, which can be read at once, so a tab never lets someone leave trusting a copy that is gone.
   Every global starts with ws or WS so it cannot clash with another script. */

const WS_KEEP_FLAG = 'pdfstudio-kept';           // local storage: the owner of what is kept. Without it no database is ever opened, so other visitors get none.
const WS_KEEP_V = 1;
const WSK = {
  on: false,        // the open PDF is being kept
  owner: '',        // this tab's signature on it
  mark: null,       // toolMark('edit') when it was last saved
  at: 0,            // when that was
  note: '',         // what went wrong, if something did
  meta: null,       // what is kept, open here or not
  timer: 0, db: null, busy: false,
};

function wsKeepDb() {
  if (WSK.db) return WSK.db;
  const opening = new Promise((res, rej) => {
    const q = indexedDB.open('pdfstudio-keep', 1);
    q.onupgradeneeded = () => q.result.createObjectStore('doc');
    q.onsuccess = () => { const db = q.result, drop = () => { if (WSK.db === opening) WSK.db = null; }; db.onclose = drop; db.onversionchange = () => { db.close(); drop(); }; res(db); };
    setTimeout(() => rej(new Error('The browser storage did not answer')), 8000);
    q.onerror = () => rej(q.error); q.onblocked = () => rej(new Error('blocked'));
  });
  WSK.db = opening;
  opening.catch(() => { if (WSK.db === opening) WSK.db = null; });
  return opening;
}
// Runs work(store, set) in one transaction and resolves what it handed to set, once everything is safely written
async function wsKeepTx(mode, work) {
  const db = await wsKeepDb();
  return new Promise((res, rej) => {
    const tx = db.transaction('doc', mode); let out;
    const guard = fn => e => { try { fn(e); } catch (err) { rej(err); try { tx.abort(); } catch (_) { /* already over */ } } };
    tx.oncomplete = () => res(out); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('stopped'));
    guard(() => work(tx.objectStore('doc'), v => { out = v; }, guard))();
  });
}
const wsKeepFlagged = () => { try { return localStorage.getItem(WS_KEEP_FLAG) || ''; } catch (_) { return ''; } };
const wsKeepSign = owner => localStorage.setItem(WS_KEEP_FLAG, owner);
const wsKeepUnsign = owner => { if (!owner || wsKeepFlagged() === owner) { try { localStorage.removeItem(WS_KEEP_FLAG); } catch (_) { /* nothing was there */ } } };
const wsKeepOwner = () => crypto.getRandomValues(new Uint32Array(3)).join('-');

/* ── Saving ── */
// A box that was opened and never filled in is not a change, unless Redo is about to fill it
function wsKeepBlanks(items, redo) {
  const next = new Set(redo.flatMap(c => [c.id, ...(c.items || [c.item]).map(i => i && i.id)]));
  return new Set(items.filter(i => !next.has(i.id) && (i.kind === 'text' ? !String(i.text || '').trim() : i.kind === 'textedit' && !i.committed && i.text === i.orig)).map(i => i.id));
}
// Everything needed to carry on. The commands and the list share their items, and the browser's copy keeps that sharing.
function wsKeepRecord(owner = WSK.owner) {
  const bare = c => ({ ...c, redo: [] }), last = WS.undo.length - 1;
  return {
    mark: toolMark('edit'),
    state: { items: WS.items, undo: WS.undo.map((c, i) => i === last ? { ...c, redo: (c.redo || []).map(bare) } : bare(c)), redo: WS.redo.map(bare),
             seq: WS.seq, cur: WS.cur, lineCache: WS.lineCache },
    meta: { v: WS_KEEP_V, owner, name: WS.name, pages: WS.pages.length, changes: WS.items.length - wsKeepBlanks(WS.items, WS.redo).size, at: Date.now() },
  };
}
// snap: a record taken earlier, for a document that is being left
async function wsKeepSave(snap) {
  clearTimeout(WSK.timer); WSK.timer = 0;
  if (!WSK.on) return;
  const bytes = WS.bytes, owner = WSK.owner, mine = () => WSK.on && WSK.owner === owner;
  let rec = null;
  try {
    const kept = await wsKeepTx('readwrite', (store, set, guard) => {
      store.get('meta').onsuccess = guard(e => {
        if (!e.target.result || e.target.result.owner !== owner) { set(false); return; }
        set(true);
        if (!snap && WS.bytes !== bytes) return;                       // this document was left, and saved then
        rec = snap || wsKeepRecord();
        store.put(rec.state, 'state'); store.put(rec.meta, 'meta');
      });
    });
    if (!mine()) return;
    if (!kept) { await wsKeepLost(); return; }
    if (rec) { WSK.mark = rec.mark; WSK.at = rec.meta.at; WSK.meta = rec.meta; WSK.note = ''; }
  } catch (e) {
    console.warn(e);
    if (mine()) {
      WSK.note = 'Your latest changes could not be saved here. We will keep trying, but please download your PDF before you close this page.';
      clearTimeout(WSK.timer); WSK.timer = setTimeout(wsKeepSave, 10000);
    }
  }
  wsRenderKeep();
}
// Another tab took this PDF over, forgot it or keeps a different one. From here on leaving asks again.
function wsKeepLost() {
  clearTimeout(WSK.timer);
  WSK.on = false; WSK.mark = null; WSK.note = 'This PDF is no longer kept from here, because of a change in another tab. Your changes are still open.';
  return wsKeepLook();
}
// Called after every change
function wsKeepSoon() { if (WSK.on) { clearTimeout(WSK.timer); WSK.timer = setTimeout(wsKeepSave, 500); } }
// True when closing the page now would lose nothing
function wsKeepSafe() {
  if (!WSK.on || wsKeepFlagged() !== WSK.owner || WSK.mark !== toolMark('edit')) return false;
  const t = document.activeElement, box = t && t.classList.contains('ws-txt') ? t.closest('.ws-obj') : null, it = box && wsFind(+box.dataset.id);
  return !it || t.textContent === (it.text || '');                     // words still being typed are not saved yet
}
// Another PDF is about to take this one's place. What is kept stays kept, with its last change.
function wsKeepLeave() {
  if (WSK.on) { const rec = wsKeepRecord(); WSK.meta = rec.meta; wsKeepSave(rec); }
  WSK.on = false; WSK.mark = null; WSK.note = '';
}

async function wsKeepStart() {
  if (WSK.busy || WSK.on || !WS.pages.length) return;
  WSK.busy = true; wsRenderKeep();
  const bytes = WS.bytes, owner = wsKeepOwner(), shown = WSK.meta ? WSK.meta.owner : '';
  let rec = null, other = null;
  try {
    await wsKeepTx('readwrite', (store, set, guard) => {
      store.get('meta').onsuccess = guard(e => {
        if (WS.bytes !== bytes) return;                                // another PDF was opened meanwhile
        const was = e.target.result;
        if (was && was.v === WS_KEEP_V && was.owner !== shown) { other = was; return; }       // kept in another tab since this one looked: never replace it unasked
        const made = wsKeepRecord(owner);
        store.put(bytes, 'file'); store.put(made.state, 'state'); store.put(made.meta, 'meta'); rec = made;
      });
    });
    if (other) {
      WSK.meta = other; WSK.note = ''; wsKeepSign(other.owner);
      toast(`You are already keeping ${other.name}, changed in another tab. Choose Keep this one instead if this PDF should take its place.`, 'info', 7000);
    } else if (rec) {
      try { wsKeepSign(owner); } catch (e) { await wsKeepTx('readwrite', store => { store.clear(); }); WSK.meta = null; throw e; }       // without its sign it could never be found again, or forgotten
      WSK.meta = rec.meta; WSK.note = '';
      if (WS.bytes === bytes) { WSK.on = true; WSK.owner = owner; WSK.at = rec.meta.at; WSK.mark = rec.mark; wsKeepSoon(); }
    }
  } catch (e) {
    console.warn(e);
    if (WS.bytes === bytes) toast('Your browser could not keep this PDF. There may not be enough room, or private browsing may be on. Your changes are still here.', 'error', 7000);
  } finally { WSK.busy = false; wsRenderKeep(); }
}
async function wsKeepForget() {
  if (WSK.busy) return;
  const meta = WSK.meta; if (!meta) { wsRenderKeep(); return; }
  WSK.busy = true; clearTimeout(WSK.timer);
  let other = null;
  try {
    await wsKeepTx('readwrite', (store, set, guard) => {
      store.get('meta').onsuccess = guard(e => { const was = e.target.result; if (was && was.owner !== meta.owner) other = was; else store.clear(); });
    });
    WSK.on = false; WSK.mark = null; WSK.note = '';
    if (other) {
      WSK.meta = other;
      toast(`${other.name} was changed in another tab, so nothing was removed yet. Choose Forget this file again to remove it.`, 'info', 7000);
    } else {
      WSK.meta = null; wsKeepUnsign(meta.owner);
      toast(`${meta.name} is forgotten. Nothing of it is kept in this browser.`, 'success');
    }
  } catch (e) {
    console.warn(e);
    toast('That did not work, so the PDF is still kept. Please try again, or clear this site’s data in your browser settings.', 'error', 7000);
  } finally { WSK.busy = false; wsRenderKeep(); }
}

/* ── Coming back ── */
// Finds out what is kept, for the cards
async function wsKeepLook() {
  if (!WSK.on) {
    let meta = null;
    if (wsKeepFlagged()) { try { meta = await wsKeepTx('readonly', (store, set) => { store.get('meta').onsuccess = e => set(e.target.result); }); } catch (e) { console.warn(e); } }
    if (WSK.busy) return;                                              // Keep, Forget or Carry on is at work and will say how it ended
    if (!WSK.on) WSK.meta = meta && meta.v === WS_KEEP_V ? meta : null;
  }
  wsRenderKeep();
}
async function wsKeepOpen() {
  if (WSK.busy) return;
  WSK.busy = true; loading(true, 'Opening your PDF…');
  const owner = wsKeepOwner(), got = {};
  try {
    await wsKeepTx('readonly', store => { ['file', 'meta'].forEach(k => { store.get(k).onsuccess = e => { got[k] = e.target.result; }; }); });
    if (!got.meta || !got.file || got.meta.v !== WS_KEEP_V) { toast('That PDF is no longer kept in this browser.', 'info'); WSK.meta = null; wsKeepUnsign(); return; }
    const src = await openPdfSource(new File([got.file], got.meta.name, { type: 'application/pdf' }), 'edit'), bytes = await src.doc.getData(), read = got.meta.owner;
    // It opens, so this tab takes it over, with whatever another tab saved up to this very moment
    await wsKeepTx('readwrite', (store, set, guard) => {
      store.get('state').onsuccess = e => { got.state = e.target.result; };
      store.get('meta').onsuccess = guard(e => { got.meta = e.target.result; if (got.meta && got.meta.owner === read) store.put({ ...got.meta, owner }, 'meta'); });
    });
    if (!got.meta || got.meta.owner !== read || !got.state) {
      src.doc.destroy().catch(() => {}); WSK.meta = got.meta || null;
      toast('This changed in another tab just now. Please take another look and try again.', 'info'); return;
    }
    wsKeepSign(owner);
    if ($('workspaceScreen').classList.contains('hidden')) wsOpen();
    await wsUseSource(src, bytes);
    if (WS.bytes !== bytes) return;
    const { items, undo, redo, seq, cur, lineCache } = got.state;
    const blank = wsKeepBlanks(items, redo), top = undo[undo.length - 1];
    WS.items = items.filter(i => !blank.has(i.id)); WS.undo = undo.filter(c => !blank.has(c.addId) && !blank.has(c.id)); WS.redo = top && blank.has(top.addId) ? top.redo : redo;
    WS.seq = Math.max(WS.seq, seq); WS.lineCache = lineCache;
    WSK.on = true; WSK.owner = owner; WSK.meta = { ...got.meta, owner }; WSK.at = got.meta.at; WSK.mark = toolMark('edit'); WSK.note = '';
    await wsGoto(cur); wsChanged();
    toast(`${got.meta.name} is open again, just as you left it.`, 'success');
  } catch (e) { console.warn(e); toast(friendlyError(e, 'open the PDF you kept'), 'error', 7000); }
  finally { WSK.busy = false; loading(false); wsRenderKeep(); }
}

/* ── What the person sees ── */
const wsKeepWhen = at => {
  const d = new Date(at), today = d.toDateString() === new Date().toDateString();
  return today ? `today at ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : `on ${d.toLocaleDateString([], { day: 'numeric', month: 'long' })}`;
};
// Only touches the page when the words changed, and gives the keyboard its button back
function wsKeepFill(el, html) {
  if (el._html === html) return;
  const was = el.contains(document.activeElement) && document.activeElement.dataset.keep;
  el._html = html; el.innerHTML = html;
  if (was) (el.querySelector(`[data-keep="${was}"]`) || el.querySelector('h3'))?.focus({ preventScroll: true });      // never on a different button: a second Enter must not forget what was just kept
}
function wsRenderKeep() {
  const panel = $('wsKeep'), meta = WSK.meta, open = WS.pages.length > 0;
  panel.classList.toggle('hidden', !open);
  if (open) {
    const note = WSK.note ? `<p class="ws-note">${escHtml(WSK.note)}</p>` : '';
    wsKeepFill(panel, WSK.on
      ? `<h3 tabindex="-1">Kept for later <span class="ws-badge">In this browser</span></h3>${note || `<p>Saved ${escHtml(wsKeepWhen(WSK.at))}. Every change is saved as you work, so you can close this page and carry on another day.</p>`}` +
        '<p class="ws-hint">Browsers sometimes clear old files, so download your PDF once it is finished. On a shared computer, forget it when you leave.</p><button class="ws-btn" type="button" data-keep="forget">Forget this file</button>'
      : `<h3 tabindex="-1">Keep for later <span class="ws-badge">In this browser</span></h3><p>Not finished? Keep this PDF and all your changes in this browser, and carry on another day. Nothing is uploaded.</p>${note}` +
        (meta ? `<p class="ws-note">You are also keeping ${escHtml(meta.name)}. Keeping this one takes its place.</p>` : '') +
        `<button class="ws-btn" type="button" data-keep="start"${WSK.busy ? ' aria-disabled="true"' : ''}>${WSK.busy ? 'Keeping…' : meta ? 'Keep this one instead' : 'Keep this PDF'}</button>`);
  }
  document.querySelectorAll('[data-keep-card]').forEach(card => {
    const on = !!meta && !WSK.on && !(open && card.closest('#workspaceScreen'));
    card.classList.toggle('hidden', !on);
    wsKeepFill(card, on ? `<div class="keep-words"><h3>Pick up where you left off</h3><p><strong>${escHtml(meta.name)}</strong>, with ${meta.changes ? plural(meta.changes, 'change') : 'no changes yet'}. Kept in this browser ${escHtml(wsKeepWhen(meta.at))}.</p></div>` +
      '<div class="keep-do"><button class="btn-primary" type="button" data-keep="open">Carry on</button><button class="btn-secondary" type="button" data-keep="forget">Forget this file</button></div>' : '');
  });
  wsRenderDock();
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-keep]'); if (!b) return;
  const what = b.dataset.keep;
  if (what === 'start') wsKeepStart();
  else if (what === 'forget' && WSK.meta && b.closest('[data-keep-card]')) {      // from the card it is the only copy of the changes. In the panel the PDF is still open
    const m = WSK.meta;
    shAsk({ title: `Forget ${m.name}?`, text: `${m.changes ? `The ${plural(m.changes, 'change')} you kept will be gone` : 'The copy kept in this browser will be gone'}, and this cannot be undone. The original file on your device is not touched.`,
      main: 'Forget this file', onMain: wsKeepForget, no: 'Keep it for later' });
  }
  else if (what === 'forget') wsKeepForget();
  else if (isUnsaved('edit'))                                                     // other work is open: ask first
    shAsk({ title: `${WS.name} is still open`, text: `Its changes are not downloaded yet. Opening ${WSK.meta ? WSK.meta.name : 'the PDF you kept'} closes it, and those changes are lost.`,
      main: `Go back to ${WS.name}`, onMain: () => { if ($('workspaceScreen').classList.contains('hidden')) wsOpen(); }, other: 'Close it and carry on', onOther: wsKeepOpen, no: 'Not now' });
  else wsKeepOpen();
});
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') wsKeepSave(); });
window.addEventListener('pagehide', () => wsKeepSave());
// Another tab kept, reopened or forgot something. Coming back to a page the browser had set aside is the same question.
function wsKeepAgain() { if (WSK.busy) return; if (WSK.on && wsKeepFlagged() !== WSK.owner) wsKeepLost(); else wsKeepLook(); }
window.addEventListener('storage', e => { if (e.key === WS_KEEP_FLAG || e.key === null) wsKeepAgain(); });
window.addEventListener('pageshow', e => { if (e.persisted) wsKeepAgain(); });

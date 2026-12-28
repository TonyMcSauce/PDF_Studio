'use strict';
/* PDF Studio · Edit PDF workspace: keep a PDF for later
   Only when the person asks, one PDF and its whole history (every change, Undo and Redo) are kept in this browser's own
   storage, saved again after each change, until they choose Forget this file. Nothing here talks to the server.

   The browser database holds one document in three records: 'meta' (what the cards say), 'state' (the changes) and 'file'
   (the PDF itself, written once). Whoever keeps or reopens it signs meta with a new owner, and every save checks that
   signature first, so two open tabs can never write over each other: the older one stops and says so.
   Every global starts with ws or WS so it cannot clash with another script. */

const WS_KEEP_FLAG = 'pdfstudio-kept';           // in local storage while something is kept, so other visitors get no database at all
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
function wsKeepFlag(on) { try { if (on) localStorage.setItem(WS_KEEP_FLAG, '1'); else localStorage.removeItem(WS_KEEP_FLAG); } catch (_) { /* private browsing */ } }
function wsKeepFlagged() { try { return localStorage.getItem(WS_KEEP_FLAG) === '1'; } catch (_) { return false; } }

/* ── Saving ── */
// Everything needed to carry on. The commands and the list share their items, and the browser's copy keeps that sharing.
function wsKeepRecord() {
  const bare = c => ({ ...c, redo: [] }), last = WS.undo.length - 1;
  return {
    mark: toolMark('edit'),
    state: { items: WS.items, undo: WS.undo.map((c, i) => i === last ? { ...c, redo: (c.redo || []).map(bare) } : bare(c)), redo: WS.redo.map(bare),
             seq: WS.seq, cur: WS.cur, lineCache: WS.lineCache },
    meta: { v: WS_KEEP_V, owner: WSK.owner, name: WS.name, pages: WS.pages.length, changes: WS.items.length, at: Date.now() },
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
    if (!kept) { WSK.on = false; WSK.meta = null; WSK.note = 'This PDF is no longer kept: another tab took over or forgot it. Your changes are still open here.'; }
    else if (rec) { WSK.mark = rec.mark; WSK.at = rec.meta.at; WSK.meta = rec.meta; WSK.note = ''; }
  } catch (e) {
    console.warn(e);
    if (mine()) WSK.note = 'Your latest changes could not be saved here. Please download your PDF before you close this page.';
  }
  wsRenderKeep();
}
// Called after every change
function wsKeepSoon() { if (WSK.on) { clearTimeout(WSK.timer); WSK.timer = setTimeout(wsKeepSave, 500); } }
// True when closing the page now would lose nothing
function wsKeepSafe() {
  if (!WSK.on || WSK.mark !== toolMark('edit')) return false;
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
  const bytes = WS.bytes, owner = crypto.getRandomValues(new Uint32Array(3)).join('-');
  try {
    wsKeepFlag(true);
    await wsKeepTx('readwrite', store => {
      if (WS.bytes !== bytes) throw new Error('left');                 // another PDF was opened meanwhile
      WSK.owner = owner;
      const rec = wsKeepRecord();
      store.put(bytes, 'file'); store.put(rec.state, 'state'); store.put(rec.meta, 'meta');
      WSK.meta = rec.meta; WSK.at = rec.meta.at; WSK.mark = rec.mark;
    });
    if (WS.bytes === bytes) { WSK.on = true; WSK.note = ''; wsKeepSoon(); }
  } catch (e) {
    console.warn(e);
    if (WS.bytes === bytes) toast('Your browser could not keep this PDF. There may not be enough room, or private browsing may be on. Your changes are still here.', 'error', 7000);
    await wsKeepLook();                                                // the transaction was undone, so an earlier PDF is still there
  } finally { WSK.busy = false; wsRenderKeep(); }
}
async function wsKeepForget() {
  const name = WSK.meta ? WSK.meta.name : '';
  clearTimeout(WSK.timer);
  try {
    await wsKeepTx('readwrite', store => { store.clear(); });
    WSK.on = false; WSK.mark = null; WSK.meta = null; WSK.note = ''; wsKeepFlag(false);
    toast(name ? `${name} is forgotten. Nothing of it is kept in this browser.` : 'Nothing is kept in this browser.', 'success');
  } catch (e) {
    console.warn(e);
    toast('That did not work, so the PDF is still kept. Please try again, or clear this site’s data in your browser settings.', 'error', 7000);
  }
  wsRenderKeep();
}

/* ── Coming back ── */
// Finds out what is kept, for the cards
async function wsKeepLook() {
  if (!WSK.on) {
    let meta = null;
    if (wsKeepFlagged()) { try { meta = await wsKeepTx('readonly', (store, set) => { store.get('meta').onsuccess = e => set(e.target.result); }); } catch (e) { console.warn(e); } }
    if (!WSK.on) WSK.meta = meta && meta.v === WS_KEEP_V ? meta : null;
  }
  wsRenderKeep();
}
async function wsKeepOpen() {
  if (WSK.busy) return;
  WSK.busy = true; loading(true, 'Opening your PDF…');
  const owner = crypto.getRandomValues(new Uint32Array(3)).join('-'), got = {};
  try {
    await wsKeepTx('readwrite', (store, set, guard) => {
      ['file', 'state'].forEach(k => { store.get(k).onsuccess = e => { got[k] = e.target.result; }; });
      store.get('meta').onsuccess = guard(e => { got.meta = e.target.result; if (got.meta && got.meta.v === WS_KEEP_V) store.put({ ...got.meta, owner }, 'meta'); });
    });
    if (!got.meta || !got.state || !got.file || got.meta.v !== WS_KEEP_V) { toast('That PDF is no longer kept in this browser.', 'info'); WSK.meta = null; return; }
    const src = await openPdfSource(new File([got.file], got.meta.name, { type: 'application/pdf' }), 'edit'), bytes = await src.doc.getData();
    if ($('workspaceScreen').classList.contains('hidden')) wsOpen();
    await wsUseSource(src, bytes);
    if (WS.bytes !== bytes) return;
    const { items, undo, redo, seq, cur, lineCache } = got.state;
    // A box that was opened and never filled in is not a change
    const blank = new Set(items.filter(i => i.kind === 'text' ? !String(i.text || '').trim() : i.kind === 'textedit' && !i.committed && i.text === i.orig).map(i => i.id));
    WS.items = items.filter(i => !blank.has(i.id)); WS.undo = undo.filter(c => !blank.has(c.addId) && !blank.has(c.id)); WS.redo = redo;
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
  if (was) (el.querySelector(`[data-keep="${was}"]`) || el.querySelector('[data-keep]'))?.focus();
}
function wsRenderKeep() {
  const panel = $('wsKeep'), meta = WSK.meta, open = WS.pages.length > 0;
  panel.classList.toggle('hidden', !open);
  if (open) {
    const note = WSK.note ? `<p class="ws-note">${escHtml(WSK.note)}</p>` : '';
    wsKeepFill(panel, WSK.on
      ? `<h3>Kept for later <span class="ws-badge">In this browser</span></h3><p>Saved ${escHtml(wsKeepWhen(WSK.at))}. Every change is saved as you work, so you can close this page and carry on another day.</p>${note}` +
        '<p class="ws-hint">Browsers sometimes clear old files, so download your PDF once it is finished. On a shared computer, forget it when you leave.</p><button class="ws-btn" type="button" data-keep="forget">Forget this file</button>'
      : `<h3>Keep for later <span class="ws-badge">In this browser</span></h3><p>Not finished? Keep this PDF and all your changes in this browser, and carry on another day. Nothing is uploaded.</p>${note}` +
        (meta ? `<p class="ws-note">You are also keeping ${escHtml(meta.name)}. Keeping this one takes its place.</p>` : '') +
        `<button class="ws-btn" type="button" data-keep="start"${WSK.busy ? ' disabled' : ''}>${WSK.busy ? 'Keeping…' : meta ? 'Keep this one instead' : 'Keep this PDF'}</button>`);
  }
  document.querySelectorAll('[data-keep-card]').forEach(card => {
    const on = !!meta && !WSK.on && !(open && card.closest('#workspaceScreen'));
    card.classList.toggle('hidden', !on);
    wsKeepFill(card, on ? `<div class="keep-words"><h3>Pick up where you left off</h3><p><strong>${escHtml(meta.name)}</strong>, with ${meta.changes ? plural(meta.changes, 'change') : 'no changes yet'}. Kept in this browser ${escHtml(wsKeepWhen(meta.at))}.</p></div>` +
      '<div class="keep-do"><button class="btn-primary" type="button" data-keep="open">Carry on</button><button class="btn-secondary" type="button" data-keep="forget">Forget this file</button></div>' : '');
  });
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-keep]'); if (!b) return;
  const what = b.dataset.keep;
  if (what === 'start') wsKeepStart();
  else if (what === 'forget') wsKeepForget();
  else if (isUnsaved('edit') && !b.dataset.armed) { 
    b.dataset.armed = '1'; b.textContent = `Close ${WS.name} without saving?`;
    setTimeout(() => { b.dataset.armed = ''; b.textContent = 'Carry on'; }, 5000);
  }       // other work is open: ask first
  else wsKeepOpen();
});
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') wsKeepSave(); });
window.addEventListener('pagehide', () => wsKeepSave());

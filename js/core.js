'use strict';
/**
 * PDF Studio v7
 * Key changes from v6:
 *  - Each tool panel has its own independent upload drop zone
 *  - Home button always visible in header when in editor
 *  - Shared "active PDF" per-tool, switching tools doesn't lose your file
 *  - Merge has its own multi-file upload (no shared PDF needed)
 *  - Images→PDF has its own image upload (no PDF needed)
 */

/* ── CONFIG ── */
const CFG = {
  SERVER_URL: 'https://pdf-studio-server-1.onrender.com',
  MAX_MB: 100,
  WORKER: 'vendor/pdfjs/pdf.worker.min.js',
  RENDER_SCALE: 2.0,
  OVERLAY_SCALE: 3.0,
  PREVIEW_SCALE: 1.4,
  THUMB_SCALE: 0.9,
  ZOOM_STEP: 0.25, ZOOM_MIN: 0.25, ZOOM_MAX: 3.0,
};
pdfjsLib.GlobalWorkerOptions.workerSrc = CFG.WORKER;

/* ── STATE ── */
const S = {
  // Each tool stores its own pages array independently
  toolPages: {},      // { toolName: [pageDesc, ...] }
  toolFileNames: {},  // { toolName: original file name }
  activeTool: null,

  // Convenience getters for current tool's pages
  get pages() { return S.toolPages[S.activeTool] || []; },
  set pages(v) { S.toolPages[S.activeTool] = v; },
  get totalPages() { return S.pages.length; },

  curPage: 1, zoom: 1.0, zoomOf: {}, isDark: true,
  selectedPgs: new Set(),

  mergeSources: [], _mergeViewIdx: 0,
  imgToPdfFiles: [],

  sigDrawing: false, placeMode: null,
  annoteTool: 'freehand',
  annoteStrokes: [], annoteDrawing: false,
  annoteStart: null, annoteCurStroke: null,
  redactBoxes: [], redactDrawing: false, redactStart: null,
  compressQuality: 0.92,

  previewNote: {},    // { toolName: why this tool has no preview right now }
};

/* ── HELPERS ── */
const $ = id => document.getElementById(id);
const show = el => el && el.classList.remove('hidden');
const hide = el => el && el.classList.add('hidden');

/* toast(msg, type, ms, action): action is optional { label, run }, shown as a button
   (used for Undo). Toasts with an action stay a little longer so there is time to tap, and errors
   stay long enough to read. */
function toast(msg, type = 'info', ms = 4500, action = null) {
  const t = $('toast');
  t.textContent = ''; t._view = viewNow(); t._lift = 0;
  if (type === 'error') ms = Math.max(ms, 4000 + msg.length * 40);
  const span = document.createElement('span'); span.textContent = msg; t.appendChild(span);
  if (action) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'toast-action'; b.textContent = action.label;
    b.addEventListener('click', () => { hideToast(); action.run(); }, { once: true });
    t.appendChild(b);
    ms = Math.max(ms, 7000);
  }
  t.className = `toast ${type}${action ? ' has-action' : ''}`;
  show(t); clearTimeout(t._t); clearInterval(t._clear);
  liftToast();
  t._clear = setInterval(liftToast, 200);                          // the page may scroll, or a button appear, while it is up
  t._t = setTimeout(hideToast, ms);
}
function hideToast() { const t = $('toast'); clearTimeout(t._t); clearInterval(t._clear); hide(t); }

/* Keeps the toast off the main buttons. It rests near the bottom of the screen and moves up past any it would
   cover. It never comes back down, so it does not jump about while the page scrolls. */
const TOAST_AVOIDS = '.btn-action, .btn-primary, .download-btn, .btn-hero, .ws-btn, .ws-zoombar';
function liftToast() {
  const t = $('toast'), h = t.offsetHeight, left = t.offsetLeft - t.offsetWidth / 2;             // CSS centres it on its left edge
  const gap = 14;                                                  // as far as it slides while appearing
  let top = t.offsetTop - t._lift;
  [...document.querySelectorAll(TOAST_AVOIDS)].map(b => b.getBoundingClientRect())
    .filter(r => r.height && r.left < left + t.offsetWidth && r.right > left)
    .sort((a, b) => b.top - a.top)
    .forEach(r => { if (r.top < top + h + gap && r.bottom > top - gap) top = r.top - gap - h; });
  if (top > 120) t._lift = t.offsetTop - top;                      // no room below the header and tool rail: stay put
  t.style.translate = `0 ${-t._lift}px`;
}

/* A toast belongs to the screen it was raised on. When the person goes to another one it goes too, along with
   its Undo or Try again, which would act on something they can no longer see. Called before the new screen opens,
   so anything that screen says on arrival stays. */
const viewNow = () => !$('workspaceScreen').classList.contains('hidden') ? 'edit'
  : $('editorScreen').classList.contains('hidden') ? 'home' : S.activeTool;
function leaveToast(next) { if ($('toast')._view !== next) hideToast(); }

/* An error whose message was written for people and can be shown as is */
const userErr = msg => Object.assign(new Error(msg), { friendly: true });

/* Turn a thrown error into a sentence a person can act on. `action` finishes
   "We couldn't …", for example 'merge these PDFs'. Messages we wrote ourselves
   (err.friendly) pass straight through. */
function friendlyError(err, action = 'finish that') {
  if (err && err.friendly) return err.message;
  const m = String((err && (err.message || err.name)) || err || '');
  const name = err && err.name || '';
  if (name === 'PasswordException' || /password|encrypt/i.test(m))
    return 'This PDF is password protected. Open it with Unlock PDF first, then try again.';
  if (name === 'InvalidPDFException' || /invalid pdf|no pdf header|failed to parse|xref|unexpected (end|token)/i.test(m))
    return `We couldn't read this file as a PDF. It may be damaged or only partly downloaded. Try saving it again, then add it here.`;
  if (name === 'TimeoutError' || name === 'AbortError' || /timed? ?out/i.test(m))
    return `That took too long, so we stopped. Please try again in a moment.`;
  if (/failed to fetch|networkerror|load failed/i.test(m))
    return `We couldn't reach the conversion server. Check your connection and try again.`;
  if (name === 'RangeError' || /out of memory|allocation failed|array buffer/i.test(m))
    return `This file is too big for your device's memory. Try fewer pages at a time, or a smaller file.`;
  return `We couldn't ${action}. Please try again. If it keeps happening, re-save the file and add it again.`;
}
/* loading(on, txt, opts): opts is optional { hint, time, onCancel }. A hint explains the wait,
   time is shown under it, and onCancel adds a Cancel button (Escape works too). */
let _loadingCancel = null;
function loading(on, txt = 'Processing…', opts = {}) {
  $('loadingText').textContent = txt;
  const hint = $('loadingHint'), time = $('loadingTime'), cancel = $('loadingCancel');
  hint.textContent = opts.hint || ''; hint.classList.toggle('hidden', !opts.hint);
  time.textContent = opts.time || '';  time.classList.toggle('hidden', !opts.time);
  _loadingCancel = on && opts.onCancel ? opts.onCancel : null;
  cancel.classList.toggle('hidden', !_loadingCancel);
  on ? show($('loadingOverlay')) : hide($('loadingOverlay'));
}
$('loadingCancel').addEventListener('click', () => { if (_loadingCancel) _loadingCancel(); });
document.addEventListener('keydown', e => {
  const overlay = $('loadingOverlay');
  if (overlay.classList.contains('hidden')) return;
  if (e.key === 'Escape' && _loadingCancel) { e.preventDefault(); e.stopPropagation(); _loadingCancel(); return; }
  // The overlay stops taps on what is under it. Stop the keyboard too, or a second Enter makes the file twice.
  if (overlay.contains(e.target)) return;
  if (e.key === 'Tab') { e.preventDefault(); if (_loadingCancel) $('loadingCancel').focus(); }
  else if ((e.key === 'Enter' || e.key === ' ') && e.target.closest?.('button, a, summary')) { e.preventDefault(); e.stopPropagation(); }
}, true);
function mkTimeout(ms) {
  // AbortSignal.timeout is not available in all browsers; use controller fallback
  if (typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(ms);
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), ms);
  return ctrl.signal;
}

/* Render's free tier sleeps when idle. Start waking it as soon as a server-backed tool is
   opened, so it is often ready by the time someone presses the button (see server-client.js). */
const SERVER_TOOLS = new Set(['security', 'unlock', 'pdftoword', 'pdftoexcel', 'pdftopptx']);
function wakeServer() { if (typeof srvWarmUp === 'function') srvWarmUp(); }

function escHtml(t) {
  return String(t).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
}
function fmtSize(b) {
  if (b < 1024) return b + ' B';
  if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
  return (b / 1048576).toFixed(2) + ' MB';
}
/* How every success message counts things and says where a file went. We cannot see where a browser
   puts a download (iPhones ask, others use a chosen folder), so we name the file and never the folder. */
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
// The longer help is said once per visit. After that people know, and the short form is kinder to read.
const said = new Set();
const once = (id, first, after) => { const again = said.has(id); said.add(id); return again ? after : first; };
const lookFor = name => once('saved', `Look for ${name} where your browser saves downloads.`, `Look for ${name}.`);
const nextDownload = () => once('next', 'When you are ready, choose Download PDF.', '');
function okSize(f) {
  if (f.size / 1048576 > CFG.MAX_MB) { toast(`${f.name} is ${fmtSize(f.size)}. The limit is ${CFG.MAX_MB} MB, so please choose a smaller file.`, 'error', 7000); return false; }
  return true;
}
function okPage(n) {
  if (!Number.isFinite(n) || n < 1 || n > S.totalPages) {
    toast(S.totalPages === 1 ? 'This PDF has one page, so please enter 1.' : `Please enter a page from 1 to ${S.totalPages}.`, 'error'); return false;
  }
  return true;
}

/* ── WHAT COUNTS AS A PDF ──
   Some phones and apps hand a PDF over with no type, or a vague one. Every tool asks here, so they all accept
   the same files: labelled as a PDF, named .pdf, or starting like one. Resolves the file labelled as a PDF,
   because the server refuses any other label, or null when it is something else. */
const PDF_ACCEPT = 'application/pdf,.pdf';
document.querySelectorAll('input[type="file"][accept="application/pdf"]').forEach(i => { i.accept = PDF_ACCEPT; });
async function asPdf(file) {
  if (!file || file.type === 'application/pdf') return file || null;
  if (!/\.pdf$/i.test(file.name)) {
    const head = await file.slice(0, 1024).arrayBuffer().catch(() => new ArrayBuffer(0));      // a dropped folder cannot be read
    if (!new TextDecoder('latin1').decode(head).includes('%PDF-')) return null;
  }
  return new File([file], file.name, { type: 'application/pdf', lastModified: file.lastModified });
}
const notPdf = (...names) => names.length
  ? `${listNames(names)} ${names.length === 1 ? 'is not a PDF' : 'are not PDFs'}. Please choose a PDF. To make one from photos or text, use Images to PDF or TXT to PDF.`
  : 'Please choose a PDF.';

window.togglePwd = id => { const e = $(id); e.type = e.type === 'password' ? 'text' : 'password'; };

function loadImgEl(file) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(userErr(`${file.name} could not be opened as an image. Try a JPG or PNG.`));
    img.src = URL.createObjectURL(file);
  });
}
function dataUrlToBytes(du) {
  const b = atob(du.split(',')[1]), u = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i);
  return u;
}
function dlBytes(bytes, name) {
  if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 15000);
  toolDownloaded();
}

/* ── THEME ── */
function applyTheme(dark) {
  S.isDark = dark;
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  const t = $('themeToggle');
  t.innerHTML = dark ? '<i class="fa-solid fa-sun" aria-hidden="true"></i>' : '<i class="fa-solid fa-moon" aria-hidden="true"></i>';
  t.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
  try { localStorage.setItem('pdfstudio-theme', dark ? 'dark' : 'light'); } catch (_) {}
}
(function initTheme() {
  let saved = null;
  try { saved = localStorage.getItem('pdfstudio-theme'); } catch (_) {}
  applyTheme(saved ? saved === 'dark' : !window.matchMedia('(prefers-color-scheme: light)').matches);
})();
$('themeToggle').addEventListener('click', () => applyTheme(!S.isDark));

/* ── SCREEN SWITCHING ── */
/* On phones the page itself scrolls (see style.css), so remember where the person was in the
   tool list and take them back there, and start each tool at its top. Desktop never scrolls the
   window, so this does nothing there. */
let _homeScrollY = 0;
const scrollPage = y => window.scrollTo({ top: y, behavior: 'instant' });
function leaveHome() { if (!$('homeScreen').classList.contains('hidden')) _homeScrollY = window.scrollY; }
// Takes every tool's drawing layers off the shared preview
function leaveTools() {
  exitAnnotateMode(); exitRedactMode();
  if (typeof wmDeactivate === 'function') wmDeactivate();
  if (typeof sigDeactivate === 'function') sigDeactivate();
  if (typeof tbExit === 'function') tbExit();
  if (typeof imDeactivate === 'function') imDeactivate();
  if (typeof cpDeactivate === 'function') cpDeactivate();
}
function showHome() {
  leaveToast('home');
  const fromElsewhere = $('homeScreen').classList.contains('hidden');
  show($('homeScreen')); hide($('editorScreen'));
  if (fromElsewhere) requestAnimationFrame(() => scrollPage(_homeScrollY));
  hide($('homeBtn'));
  leaveTools();
  if (typeof wsExit === 'function') wsExit();
  if (typeof wsKeepLook === 'function') wsKeepLook();
  navShown('home');
}
function showEditor(tool) {
  leaveToast(tool);
  leaveHome();
  if (!$('workspaceScreen').classList.contains('hidden')) wsExit();
  hide($('homeScreen')); show($('editorScreen'));
  scrollPage(0);
  show($('homeBtn'));
  activatePanel(tool);
  navShown(tool);
}
$('goHome').addEventListener('click', showHome);
$('homeBtn').addEventListener('click', showHome);
document.querySelectorAll('.tool-card, [data-open-tool]').forEach(card => {
  card.addEventListener('click', () => showEditor(card.dataset.tool || card.dataset.openTool));
});

/* ── PANEL ACTIVATION ── */
/* fresh: a file was just added to this tool, so start at its first page and fit it to the screen.
   Resolves once the page is drawn. */
function activatePanel(name, fresh = false) {
  S.activeTool = name;
  if (carryInto(name)) fresh = true;                               // no file here yet: use the one opened last
  if (PDF_TOOLS[name]) carryNote(name);
  let shown = Promise.resolve();
  updatePlaceholder();
  if (SERVER_TOOLS.has(name)) wakeServer();
  document.querySelectorAll('.tool-btn').forEach(b => b.classList.toggle('active', b.dataset.panel === name));
  document.querySelectorAll('.panel').forEach(p => p.classList.toggle('active', p.id === `panel-${name}`));

  // Sync preview to this tool's pages if loaded
  if (S.pages.length) {
    S.curPage = fresh ? 1 : Math.max(1, Math.min(S.curPage, S.totalPages));
    shown = showToolPage(name, fresh);
    updateDownloadBtn();
  } else {
    previewRun++;                                                  // a page still being drawn belongs to the tool just left
    hide($('previewCanvas')); show($('previewPlaceholder'));
    $('pageIndicator').textContent = '- / -';
    updateDownloadBtn();
  }

  if (name === 'pages' && S.pages.length) shown = Promise.all([shown, renderGrid()]);
  if (name === 'merge') refreshMergePreview();
  if (name === 'annotate' && S.pages.length) enterAnnotateMode(); else exitAnnotateMode();
  if (name === 'redact'   && S.pages.length) enterRedactMode();   else exitRedactMode();
  if (typeof tbCheckEnter === 'function') tbCheckEnter();

  // Each tool owns its own preview layers. Take the others off now, and put this tool's on once its page is
  // drawn, however the tool was opened (rail, home grid, a link or a file that followed the person here).
  $('previewWrap').scrollTop = 0;
  if (name !== 'watermark') wmDeactivate();
  if (name !== 'signature') sigDeactivate();
  if (name !== 'image')     imDeactivate();
  if (name !== 'croppdf')   cpDeactivate();
  if (fresh) shown = shown.then(() => { if (S.activeTool === name) scrollPage(0); });   // phones: the page just moved in above, so start where the first step is
  shown.then(() => activateLayer(name), e => console.warn(e));
  if (S.placeMode && typeof setPlaceMode === 'function') setPlaceMode(null);
  if (typeof photoActivate === 'function') photoActivate(name);
  if (name === 'pdftoimages' && typeof piUpdate === 'function') piUpdate();
  return shown;
}
async function showToolPage(name, fit) {
  // On phones each tool has its own room for the page, so it is fitted once per tool and keeps its own zoom after that
  const kept = window.innerWidth <= 860 && S.zoomOf[name];
  if (fit || !kept) { await fitZoomToWidth(S.pages[S.curPage - 1]); if (S.activeTool !== name) return; }
  else { S.zoom = kept; $('zoomLabel').textContent = Math.round(S.zoom * 100) + '%'; }
  await previewMain(S.curPage);
}
// Each layer goes on once, and only if its tool is still the one on screen
function activateLayer(name) {
  if (S.activeTool !== name || !S.pages.length || $('editorScreen').classList.contains('hidden')) return;
  if (name === 'watermark' && !WM.active)  wmActivate();
  if (name === 'signature' && !SIG.active) sigActivate();
  if (name === 'image'     && !IM.active)  imActivate();
  if (name === 'croppdf'   && !CP.active)  cpActivate();
}

document.querySelectorAll('.tool-btn').forEach(btn => {
  btn.addEventListener('click', () => showEditor(btn.dataset.panel));
});

/* ── PER-TOOL PDF UPLOAD ── */
/**
 * Generic function to wire up a tool's upload zone.
 * toolName: key in S.toolPages
 * inputId:  <input type="file"> id
 * zoneId:   drop zone div id
 * infoId:   file info badge div id
 * controlsId: controls to reveal after upload (optional)
 * A file the person adds and a file that follows them from another tool both go through attach().
 */
// Every tool that works on one PDF: { infoId, attach(source) }. The Office tools (server.js) join in here too.
const PDF_TOOLS = {};
// Map each toolName to its action button id
const TOOL_ACTION_BTN = {
  split:       'splitBtn',
  compress:    'compressBtn',
  pages:       null,   // no single action btn (grid-based)
  annotate:    'annotateApplyBtn',
  text:        'addTextBtn',
  image:       'addImageBtn',
  watermark:   'wmBtn',
  pagenumbers: 'pnBtn',
  redact:      'redactApplyBtn',
  signature:   'addSigBtn',
  security:    'applyPwdBtn',
  pdftoimages: 'pdfImgBtn',
  croppdf:     'cropPdfBtn',
};

function wirePdfUpload({ toolName, inputId, zoneId, infoId, controlsId }) {
  const input = $(inputId);
  const zone  = $(zoneId);
  const info  = $(infoId);

  function attach(src) {
    useSource(toolName, src);
    if (toolName === 'compress') S.compressOrigSize = src.size;
    if (toolName === 'pages') S.selectedPgs.clear();
    S.toolFileNames[toolName] = src.name;
    S.toolPages[toolName] = sourcePages(src);
    // Show file badge
    info.innerHTML = `
        <i class="fa-solid fa-file-pdf fi-icon"></i>
        <div style="flex:1;min-width:0">
          <div class="fi-name">${escHtml(src.name)}</div>
          <div class="fi-size">${fmtSize(src.size)} · ${plural(src.doc.numPages, 'page')}</div>
        </div>
        <button class="fi-change" onclick="resetToolUpload('${toolName}','${inputId}','${zoneId}','${infoId}','${controlsId}')">Change</button>`;
    hide(zone); show(info);
    if (controlsId) show($(controlsId));

    // Enable this tool's action button
    const btnId = TOOL_ACTION_BTN[toolName];
    if (btnId) { const b = $(btnId); if (b) b.disabled = false; }
    if (toolName === 'split') updateSplitHint();
    if (toolName === 'pdftoimages' && typeof piLoaded === 'function') piLoaded();
  }
  PDF_TOOLS[toolName] = { infoId, attach };

  async function handleFile(picked) {
    const file = await asPdf(picked);
    if (!file) { toast(notPdf(picked.name), 'error'); return; }
    if (!okSize(file)) return;
    loading(true, 'Loading PDF…');
    try {
      const src = await openPdfSource(file, toolName);
      attach(src);
      followSource(src);                                           // this is now the file other tools open with
      if (S.activeTool === toolName) await activatePanel(toolName, true);
      toast(`Loaded "${file.name}", ${plural(src.doc.numPages, 'page')}.`, 'success', 2500);   // brief: the file card says it too
    } catch (e) { console.error(e); toast(friendlyError(e, `open ${file.name}`), 'error', 4500, offerUnlock(e, file)); }
    finally { loading(false); }
  }

  input.addEventListener('change', e => { if (e.target.files[0]) handleFile(e.target.files[0]); e.target.value = ''; });
  zone.addEventListener('dragover',  e => { e.preventDefault(); zone.classList.add('drag-over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('drag-over'));
  zone.addEventListener('drop', e => {
    e.preventDefault(); zone.classList.remove('drag-over');
    if (e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]);
  });
}

window.resetToolUpload = (toolName, inputId, zoneId, infoId, controlsId) => {
  // Taking the file away throws away what was done to it, so ask first, as Edit PDF does
  if (isUnsaved(toolName)) {
    const ready = !toolPending(toolName) && !$('downloadBtn').disabled, away = () => putAway(toolName, inputId, zoneId, infoId, controlsId);
    shAsk({ title: 'Keep your changes?', text: `They are not downloaded yet. Choosing another PDF removes what you did to ${S.toolFileNames[toolName]} here. The file on your device stays as it was.`,
      ...(ready ? { main: 'Download it first', onMain: () => $('downloadBtn').click(), other: 'Remove my changes', onOther: away } : { main: 'Remove my changes', onMain: away }), no: 'Keep working on it' });
    return;
  }
  putAway(toolName, inputId, zoneId, infoId, controlsId);
};
function putAway(toolName, inputId, zoneId, infoId, controlsId) {
  dropSource(toolName);
  S.toolPages[toolName] = [];
  $(inputId).value = '';
  show($(zoneId)); hide($(infoId));
  if (controlsId) hide($(controlsId));
  // Disable the tool's action button
  const btnId = TOOL_ACTION_BTN[toolName];
  if (btnId) { const b = $(btnId); if (b) b.disabled = true; }
  carryNote(toolName);
  if (toolName === 'split') updateSplitHint();
  if (S.activeTool === toolName) {
    previewRun++;
    hide($('previewCanvas')); show($('previewPlaceholder'));
    $('pageIndicator').textContent = '- / -';
    updateDownloadBtn();
    leaveTools();
  }
}

// Wire every tool that needs a single PDF
wirePdfUpload({ toolName:'split',      inputId:'splitFileInput',      zoneId:'splitUploadZone',      infoId:'splitFileInfo',      controlsId:null });
wirePdfUpload({ toolName:'compress',   inputId:'compressFileInput',   zoneId:'compressUploadZone',   infoId:'compressFileInfo',   controlsId:null });
wirePdfUpload({ toolName:'pages',      inputId:'pagesFileInput',      zoneId:'pagesUploadZone',      infoId:'pagesFileInfo',      controlsId:'pagesToolbar' });
wirePdfUpload({ toolName:'annotate',   inputId:'annotateFileInput',   zoneId:'annotateUploadZone',   infoId:'annotateFileInfo',   controlsId:'annotateControls' });
wirePdfUpload({ toolName:'text',       inputId:'textFileInput',       zoneId:'textUploadZone',       infoId:'textFileInfo',       controlsId:'textControls' });
wirePdfUpload({ toolName:'image',      inputId:'pdfImageFileInput',   zoneId:'imageUploadZone',      infoId:'imageFileInfo',      controlsId:'imageControls' });
wirePdfUpload({ toolName:'watermark',  inputId:'watermarkFileInput',  zoneId:'watermarkUploadZone',  infoId:'watermarkFileInfo',  controlsId:'watermarkControls' });
wirePdfUpload({ toolName:'pagenumbers',inputId:'pnFileInput',         zoneId:'pnUploadZone',         infoId:'pnFileInfo',         controlsId:'pnControls' });
wirePdfUpload({ toolName:'redact',     inputId:'redactFileInput',     zoneId:'redactUploadZone',     infoId:'redactFileInfo',     controlsId:'redactControls' });
wirePdfUpload({ toolName:'signature',  inputId:'signatureFileInput',  zoneId:'signatureUploadZone',  infoId:'signatureFileInfo',  controlsId:'signatureControls' });
wirePdfUpload({ toolName:'pdftoimages',inputId:'pdfImgFileInput',     zoneId:'pdfImgUploadZone',     infoId:'pdfImgFileInfo',     controlsId:'pdfImgControls' });
wirePdfUpload({ toolName:'croppdf',    inputId:'cropPdfFileInput',    zoneId:'cropPdfUploadZone',    infoId:'cropPdfFileInfo',    controlsId:'cropPdfControls' });
wirePdfUpload({ toolName:'security',   inputId:'securityFileInput',   zoneId:'securityUploadZone',   infoId:'securityFileInfo',   controlsId:'securityControls' });

/* ── RENDER ENGINE ── */
async function renderPageToCanvas(desc, scale) {
  const pdfPage = await desc.pdfJsDoc.getPage(desc.pageNum);
  const baseVp  = pdfPage.getViewport({ scale: 1 });
  const rotation = (baseVp.rotation + desc.rotation) % 360;
  const vp      = pdfPage.getViewport({ scale, rotation });
  const cv      = document.createElement('canvas');
  cv.width  = Math.ceil(vp.width);
  cv.height = Math.ceil(vp.height);
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, cv.width, cv.height);
  await pdfPage.render({ canvasContext: ctx, viewport: vp }).promise;
  drawOverlaysOnCanvas(cv, desc.overlays, vp);
  return { canvas: cv, viewport: vp };
}

function drawOverlaysOnCanvas(canvas, overlays, vp) {
  if (!overlays?.length) return;
  const ctx = canvas.getContext('2d'), sc = vp.scale;
  overlays.forEach(o => {
    ctx.save();
    if (o.type === 'text') {
      ctx.font      = canvasFont(o, sc);
      ctx.fillStyle = o.color || '#000';
      ctx.textAlign = 'left';
      layoutText(o, str => ctx.measureText(str).width / sc)
        .forEach(l => ctx.fillText(l.str, l.x * sc, l.y * sc));
    } else if (o.type === 'image' || o.type === 'signature') {
      if (o.imgEl) { ctx.globalAlpha = o.opacity ?? 1; ctx.drawImage(o.imgEl, o.x*sc, o.y*sc, o.w*sc, o.h*sc); }
    } else if (o.type === 'watermark') {
      const cW = canvas.width, cH = canvas.height;
      // Use fractional position if set, else default to centre
      const cx = o.xFrac !== undefined ? cW * o.xFrac : cW / 2;
      const cy = o.yFrac !== undefined ? cH * o.yFrac : cH / 2;
      ctx.globalAlpha = o.opacity;
      ctx.translate(cx, cy);
      ctx.rotate((o.angle || 0) * Math.PI / 180);
      if (o.imgEl) {
        ctx.drawImage(o.imgEl, -o.w*sc/2, -o.h*sc/2, o.w*sc, o.h*sc);
      } else {
        const weight = o.bold   ? 'bold '   : '';
        const style  = o.italic ? 'italic ' : '';
        ctx.font         = `${style}${weight}${(o.size||60) * sc}px ${o.font||'Arial'}`;
        ctx.fillStyle    = o.color || '#000';
        ctx.textAlign    = 'center';
        ctx.fontKerning  = 'none';                                        // spaced and placed as the real text in the file is
        ctx.fillText(o.text, 0, 0.32 * (o.size||60) * sc);
      }
    } else if (o.type === 'pagenumber' || o.type === 'pagenumber_preview') {
      ctx.font = `${o.size * sc}px Arial`; ctx.fillStyle = o.color || '#333';
      ctx.textAlign = o.align || 'center';
      ctx.fillText(o.text, o.x * sc, o.y * sc);
    } else if (o.type === 'annotation') {
      drawAnnotation(ctx, o, sc);
    } else if (o.type === 'redact') {
      ctx.fillStyle = o.color || '#000';
      ctx.fillRect(o.x*sc, o.y*sc, o.w*sc, o.h*sc);
    }
    ctx.restore();
  });
}

function drawAnnotation(ctx, o, sc) {
  ctx.strokeStyle = o.color; ctx.lineWidth = o.size * sc;
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  if (o.tool === 'freehand') {
    if (!o.points?.length) return;
    ctx.beginPath(); ctx.moveTo(o.points[0].x*sc, o.points[0].y*sc);
    o.points.slice(1).forEach(p => ctx.lineTo(p.x*sc, p.y*sc)); ctx.stroke();
  } else if (o.tool === 'highlight') {
    ctx.globalAlpha = 0.35; ctx.fillStyle = o.color;
    ctx.fillRect(o.x*sc, o.y*sc, o.w*sc, o.h*sc);
  } else if (o.tool === 'rect') {
    ctx.strokeRect(o.x*sc, o.y*sc, o.w*sc, o.h*sc);
  } else if (o.tool === 'ellipse') {
    ctx.beginPath();
    ctx.ellipse((o.x+o.w/2)*sc, (o.y+o.h/2)*sc, Math.abs(o.w/2)*sc, Math.abs(o.h/2)*sc, 0, 0, Math.PI*2);
    ctx.stroke();
  } else if (o.tool === 'line') {
    ctx.beginPath(); ctx.moveTo(o.x*sc, o.y*sc); ctx.lineTo((o.x+o.w)*sc, (o.y+o.h)*sc); ctx.stroke();
  } else if (o.tool === 'arrow') {
    const ex=(o.x+o.w)*sc, ey=(o.y+o.h)*sc, sx=o.x*sc, sy=o.y*sc;
    const angle = Math.atan2(ey-sy, ex-sx), hw = Math.max(8, o.size*sc*3);
    ctx.beginPath(); ctx.moveTo(sx,sy); ctx.lineTo(ex,ey); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(ex, ey);
    ctx.lineTo(ex - hw*Math.cos(angle-Math.PI/6), ey - hw*Math.sin(angle-Math.PI/6));
    ctx.lineTo(ex - hw*Math.cos(angle+Math.PI/6), ey - hw*Math.sin(angle+Math.PI/6));
    ctx.closePath(); ctx.fillStyle = o.color; ctx.fill();
  }
}

let previewRun = 0;            // the latest preview asked for; an older one that finishes late is dropped
async function previewMain(pg) {
  if (!S.pages.length) return;
  const run = ++previewRun;
  // Show the preview before anything measures it, or fit-to-width sees a zero width on phones
  document.querySelector('.preview-area').classList.remove('is-empty');
  pg = Math.max(1, Math.min(pg ?? S.curPage, S.totalPages));
  S.curPage = pg;
  S.zoomOf[S.activeTool] = S.zoom;
  let canvas;
  try { ({ canvas } = await renderPageToCanvas(S.pages[pg - 1], CFG.PREVIEW_SCALE * S.zoom)); }
  catch (e) { if (run !== previewRun) return; throw e; }
  if (run !== previewRun) return;
  const cv = $('previewCanvas');
  cv.width = canvas.width; cv.height = canvas.height;
  cv.getContext('2d').drawImage(canvas, 0, 0);
  show(cv); hide($('previewPlaceholder'));
  $('drawingLayer').width  = cv.width; $('drawingLayer').height  = cv.height;
  $('placementOverlay').width = cv.width; $('placementOverlay').height = cv.height;
  updateNav();

  // Fit textBoxLayer exactly over the canvas after layout completes
  requestAnimationFrame(() => {
    // The page is centred on the light table; keep drawing layers glued to it
    ['drawingLayer', 'placementOverlay'].forEach(id => {
      $(id).style.top = cv.offsetTop + 'px'; $(id).style.left = cv.offsetLeft + 'px';
    });
    // (offsets, not getBoundingClientRect: a page still sliding in would leave the layer a little below it)
    const glue = layer => {
      layer.style.top    = cv.offsetTop    + 'px';
      layer.style.left   = cv.offsetLeft   + 'px';
      layer.style.width  = cv.offsetWidth  + 'px';
      layer.style.height = cv.offsetHeight + 'px';
    };
    glue($('textBoxLayer'));
    if (typeof tbSyncToPage === 'function') tbSyncToPage(pg);
    if (typeof imSync === 'function') imSync();
    if (typeof cpSync === 'function') cpSync();
    if (S.activeTool === 'annotate') redrawAnnoteLayer();       // resizing the layer wiped what was not applied yet

    // Keep watermark preview canvas in sync
    const wmc = $('wmPreviewCanvas');
    wmc.style.top  = cv.offsetTop  + 'px';
    wmc.style.left = cv.offsetLeft + 'px';
    if (typeof wmDrawPreview === 'function') wmDrawPreview();

    // Keep signature placement layer in sync
    glue($('sigPlacementLayer'));

    // Sync redact layer
    if (typeof rdSyncLayer === 'function') { rdSyncLayer(); rdRenderBoxes(); }
  });
}

/* On narrow screens, open documents at a zoom that fits: the whole page in its box, or the full width in the tools
   where a finger draws on it (see .panel-draw in style.css) */
async function fitZoomToWidth(desc) {
  document.querySelector('.preview-area').classList.remove('is-empty');   // it must be visible to be measured
  if (window.innerWidth > 860 || !desc) return;
  const pg = await desc.pdfJsDoc.getPage(desc.pageNum);
  const vp = pg.getViewport({ scale: CFG.PREVIEW_SCALE, rotation: (pg.rotate + desc.rotation) % 360 });
  const wrap = $('previewWrap'), pad = getComputedStyle(wrap);
  const w = wrap.clientWidth - parseFloat(pad.paddingLeft) - parseFloat(pad.paddingRight);
  const h = wrap.clientHeight - parseFloat(pad.paddingTop) - parseFloat(pad.paddingBottom);
  const wide = window.innerWidth <= 560 && document.querySelector('.panel-draw.active');
  if (w <= 0) return;
  const fit = Math.min(1, w / vp.width, wide || h <= 0 ? 1 : h / vp.height);
  S.zoom = Math.max(0.1, Math.floor(fit * 100) / 100);
  $('zoomLabel').textContent = Math.round(S.zoom * 100) + '%';
}

function updateNav() {
  $('pageIndicator').textContent = S.totalPages ? `${S.curPage} / ${S.totalPages}` : '- / -';
  $('prevPage').disabled = !S.totalPages || S.curPage <= 1;
  $('nextPage').disabled = !S.totalPages || S.curPage >= S.totalPages;
  $('zoomIn').disabled  = !S.totalPages || S.zoom >= CFG.ZOOM_MAX;
  $('zoomOut').disabled = !S.totalPages || S.zoom <= CFG.ZOOM_MIN;
}
// These tools make their file with a button of their own. The shared "Download PDF" would save the pages
// without the tool's work (uncompressed, uncropped, with no password), so it is put away for them. The page
// preview, page buttons and zoom stay. Ctrl/Cmd+S presses the button named here instead (see init.js).
const OWN_SAVE_BTN = {
  merge: 'mergeBtn', split: 'splitBtn', compress: 'compressBtn', croppdf: 'cropPdfBtn', text: 'addTextBtn',
  pdftoimages: 'pdfImgBtn', imagestopdf: 'imgToPdfBtn', txttopdf: 'txtBtn',
};
// The last five send the file to the server, so they have no shortcut: only a deliberate press starts them
const OWN_DOWNLOAD_TOOLS = new Set([...Object.keys(OWN_SAVE_BTN), 'security', 'unlock', 'pdftoword', 'pdftoexcel', 'pdftopptx']);
function updateDownloadBtn() {
  const btn = $('downloadBtn');
  btn.disabled = !S.pages.length || OWN_DOWNLOAD_TOOLS.has(S.activeTool);
  btn.title = btn.disabled ? 'Add a PDF above to download it' : 'Download (Ctrl+S)';
  $('previewFooter').classList.toggle('hidden', OWN_DOWNLOAD_TOOLS.has(S.activeTool));
  // Phones hide an empty preview, so the controls are not followed by a blank page and a dead button
  document.querySelector('.preview-area').classList.toggle('is-empty', !S.pages.length);
}

const OWN_PREVIEW_NOTE = {
  merge: 'Merge previews each PDF in its own panel. When the list looks right, choose Merge All & Download.',
  imagestopdf: 'Your images are listed in the panel. Drag them into order, then choose Convert to PDF & Download.',
  txttopdf: 'Add your text in the panel, then choose Create PDF & Download.',
};
// What the empty preview says: the usual line, or the reason this tool has nothing to show
function updatePlaceholder() {
  $('previewPlaceholderText').textContent = S.activeTool === 'unlock'
    ? 'Locked PDFs cannot be previewed. Unlock the file, then open the result in any tool.'
    : (S.previewNote[S.activeTool] || OWN_PREVIEW_NOTE[S.activeTool] || 'Your pages will appear here');
}
$('prevPage').addEventListener('click', () => previewMain(S.curPage - 1));
$('nextPage').addEventListener('click', () => previewMain(S.curPage + 1));
$('zoomIn').addEventListener('click',  () => { S.zoom = Math.min(CFG.ZOOM_MAX, +(S.zoom+CFG.ZOOM_STEP).toFixed(2)); $('zoomLabel').textContent = Math.round(S.zoom*100)+'%'; previewMain(); });
$('zoomOut').addEventListener('click', () => { S.zoom = Math.max(CFG.ZOOM_MIN, +(S.zoom-CFG.ZOOM_STEP).toFixed(2)); $('zoomLabel').textContent = Math.round(S.zoom*100)+'%'; previewMain(); });

/* ── PLACEMENT OVERLAY ── */
function clearPlacementOverlay() {
  const ov = $('placementOverlay'); if (!ov) return;
  ov.getContext('2d').clearRect(0, 0, ov.width, ov.height);
  ov.style.pointerEvents = 'none';
  $('previewWrap').classList.remove('placement-active');
}
$('placementOverlay').addEventListener('click', e => {
  if (!S.placeMode) return;
  const ov = $('placementOverlay'), rect = ov.getBoundingClientRect();
  const cx = (e.clientX-rect.left)*(ov.width/rect.width);
  const cy = (e.clientY-rect.top)*(ov.height/rect.height);
  const sc = CFG.PREVIEW_SCALE * S.zoom;
  const px = Math.round(cx/sc), py = Math.round(cy/sc);
  const ctx = ov.getContext('2d');
  ctx.clearRect(0,0,ov.width,ov.height);
  ctx.strokeStyle='#4f8ef7'; ctx.lineWidth=1.5; ctx.setLineDash([5,3]);
  ctx.beginPath(); ctx.moveTo(0,cy); ctx.lineTo(ov.width,cy); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(cx,0); ctx.lineTo(cx,ov.height); ctx.stroke();
  ctx.setLineDash([]); ctx.fillStyle='#4f8ef7';
  ctx.beginPath(); ctx.arc(cx,cy,5,0,Math.PI*2); ctx.fill();
  ctx.font='bold 11px monospace'; ctx.fillText(`(${px},${py})`,cx+8,cy-5);
  toast(`Position → X:${px}  Y:${py}`, 'success', 2000);
});
function setPlaceMode(mode, btnId) {
  S.placeMode = S.placeMode===mode ? null : mode;
  ['imgPickBtn'].forEach(id => {
    const b=$(id); if(!b) return;
    b.classList.remove('active-pick');
    b.innerHTML='<i class="fa-solid fa-crosshairs"></i> Pick on Page';
  });
  const ov = $('placementOverlay');
  if (S.placeMode) {
    ov.style.pointerEvents='all';
    $('previewWrap').classList.add('placement-active');
    const b=$(btnId);
    if(b){b.classList.add('active-pick');b.innerHTML='<i class="fa-solid fa-xmark"></i> Cancel';}
    toast('Tap or click the page to set the position.','info',3000);
  } else { clearPlacementOverlay(); }
}

/* ── BUILD PDF ──
 * Pages are copied as real PDF objects (text stays selectable, links and
 * vectors survive). Overlays are drawn onto a transparent layer and stamped
 * on top. A page is only flattened to an image when it holds redactions
 * (so hidden content is truly gone) or when compressing.
 */
const _libDocCache = new WeakMap();                                 // a scrambled file is refused here too, never saved as blank pages
function libDocFor(pdfJsDoc) {
  let p = _libDocCache.get(pdfJsDoc);
  if (!p) {
    p = pdfJsDoc.getData().then(b => PDFLib.PDFDocument.load(b));
    _libDocCache.set(pdfJsDoc, p);
  }
  return p;
}
const liveOverlays = d => (d.overlays || []).filter(o => o.type !== 'pagenumber_preview');


// ── Text layout shared by the canvas preview and the vector PDF path ──
function canvasFont(o, sc) {
  return `${o.italic ? 'italic ' : ''}${o.bold ? 'bold ' : ''}${o.size * sc}px ${o.font || 'Arial'}`;
}

function wrapText(text, maxW, measure) {
  const out = [];
  String(text).replace(/\t/g, '    ').split('\n').forEach(par => {
    if (!isFinite(maxW)) { out.push(par); return; }
    let line = '';
    par.split(/(\s+)/).forEach(tok => {
      if (tok === '') return;
      if (measure(line + tok) <= maxW || line === '') {
        line += tok;
      } else { out.push(line.trimEnd()); line = tok.trimStart(); }
      while (measure(line) > maxW && line.length > 1) {       // break very long words
        let n = line.length - 1;
        while (n > 1 && measure(line.slice(0, n)) > maxW) n--;
        out.push(line.slice(0, n)); line = line.slice(n);
      }
    });
    out.push(line.trimEnd());
  });
  return out;
}

// Returns [{str, x, y}] in unscaled view units; y is the baseline.
function layoutText(o, measure) {
  const lh   = o.size * (o.lineHeight || 1.4);
  const padX = o.padX || 0, padY = o.padY || 0;
  const maxW = o.w ? Math.max(o.size, o.w - 2 * padX) : Infinity;
  const lead = (lh - 1.117 * o.size) / 2 + 0.905 * o.size;    // CSS half-leading + ascent
  return wrapText(o.text, maxW, measure).map((str, i) =>
    ({ str, x: o.x + padX, y: o.y + padY + i * lh + lead }));
}

// ── Vector (selectable, searchable) text via the standard PDF fonts ──
function stdFontName(face, bold, italic) {
  const f = String(face || '').toLowerCase();
  if (f.includes('impact')) bold = true;
  const fam = /times|georgia|serif/.test(f) && !/sans/.test(f) ? 'Times'
            : /courier|mono/.test(f) ? 'Courier' : 'Helvetica';
  if (fam === 'Times')   return bold ? (italic ? 'TimesRomanBoldItalic' : 'TimesRomanBold') : (italic ? 'TimesRomanItalic' : 'TimesRoman');
  if (fam === 'Courier') return 'Courier' + (bold ? 'Bold' : '') + (italic ? 'Oblique' : '');
  return 'Helvetica' + (bold ? 'Bold' : '') + (italic ? 'Oblique' : '');
}

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '') || /^#?([0-9a-f]{6})$/i.exec('000000');
  const n = parseInt(m[1], 16);
  return PDFLib.rgb((n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255);
}

// Draws what it can as real text. Returns the overlays it could not (left for the raster layer).
// stamp(list) puts pictures and drawings on the page. Those a piece of text lies over go first, so the order on screen is kept;
// the rest are returned to be stamped together at the end.
async function drawVectorOverlays(doc, page, overlays, total, fonts, stamp) {
  const { StandardFonts, degrees } = PDFLib;
  const box = pageViewBox(page.getCropBox(), page.getMediaBox());
  const sideways = total % 180 !== 0;
  const Wv = sideways ? box.height : box.width, Hv = sideways ? box.width : box.height;
  // view (top-left origin, y down, after rotation) -> page user space
  const map = {
    0:   (x, y) => [box.x + x,              box.y + box.height - y],
    90:  (x, y) => [box.x + y,              box.y + x],
    180: (x, y) => [box.x + box.width - x,  box.y + y],
    270: (x, y) => [box.x + box.width - y,  box.y + box.height - x],
  }[total];
  let leftover = [];
  const under = async (x0, y0, x1, y1) => {
    if (!leftover.some(o => !(o.w > 0 && o.h > 0) || o.type === 'watermark' || o.type === 'annotation' || (o.x < x1 && o.x + o.w > x0 && o.y < y1 && o.y + o.h > y0))) return;
    const list = leftover; leftover = []; await stamp(list);
  };

  for (const o of overlays) {
    if (o.solid) {                                                  // a highlighted row: colour under the ink, and the words stay words
      const [ax, ay] = map(o.x, o.y), [bx, by] = map(o.x + o.w, o.y + o.h);
      page.drawRectangle({ x: Math.min(ax, bx), y: Math.min(ay, by), width: Math.abs(bx - ax), height: Math.abs(by - ay), color: hexToRgb(o.color), blendMode: PDFLib.BlendMode.Multiply });
      continue;
    }
    const isText = o.type === 'text' || o.type === 'pagenumber' || (o.type === 'watermark' && !o.imgEl);
    if (!isText || !String(o.text || '').trim()) { leftover.push(o); continue; }
    const name = stdFontName(o.type === 'pagenumber' ? 'Arial' : o.font, o.bold, o.italic);
    if (!fonts.has(name)) fonts.set(name, await doc.embedFont(StandardFonts[name]));
    const font = fonts.get(name);
    const clean = String(o.text).replace(/\t/g, '    ');
    try { font.encodeText(clean.replace(/\n/g, ' ')); } catch { leftover.push(o); continue; }  // needs raster fallback
    const measure = s => font.widthOfTextAtSize(s, o.size || 12);
    const spread = (s, size) => [...s].reduce((sum, ch) => sum + font.widthOfTextAtSize(ch, size), 0);      // drawText does not kern, so neither does this
    const color = hexToRgb(o.color || (o.type === 'pagenumber' ? '#333333' : '#000000'));

    if (o.type === 'text') {
      const lines = layoutText({ ...o, text: clean }, measure).filter(l => l.str), sz = o.size || 12;
      if (lines.length) await under(Math.min(...lines.map(l => l.x)), Math.min(...lines.map(l => l.y)) - sz, Math.max(...lines.map(l => l.x + spread(l.str, sz))), Math.max(...lines.map(l => l.y)) + sz * 0.3);
      lines.forEach(l => {
        const [px, py] = map(l.x, l.y);
        page.drawText(l.str, { x: px, y: py, size: o.size, font, color, rotate: degrees(total) });
      });
    } else if (o.type === 'pagenumber') {
      const w = spread(clean, o.size || 12);
      const dx = o.align === 'right' ? -w : o.align === 'left' ? 0 : -w / 2;
      await under(o.x + dx, o.y - o.size, o.x + dx + w, o.y + o.size * 0.3);
      const [px, py] = map(o.x + dx, o.y);
      page.drawText(clean, { x: px, y: py, size: o.size, font, color, rotate: degrees(total) });
    } else {                                                        // text watermark
      const size = o.size || 60, a = (o.angle || 0) * Math.PI / 180;
      const cx = Wv * (o.xFrac !== undefined ? o.xFrac : 0.5);
      const cy = Hv * (o.yFrac !== undefined ? o.yFrac : 0.5);
      const w = spread(clean, size), drop = size * 0.32, r = w / 2 + size;
      await under(cx - r, cy - r, cx + r, cy + r);
      const vx = cx - Math.cos(a) * w / 2 - Math.sin(a) * drop;
      const vy = cy - Math.sin(a) * w / 2 + Math.cos(a) * drop;
      const [px, py] = map(vx, vy);
      page.drawText(clean, { x: px, y: py, size, font, color, opacity: o.opacity ?? 0.3,
                             rotate: degrees(total - (o.angle || 0)) });
    }
  }
  return leftover;
}

// The scale to draw a page at for the file: iPhones and iPads draw nothing on a canvas over their limit, which a poster or plan reaches
const fileScale = (scale, vp) => Math.min(scale, Math.sqrt(IK.MAX_PX / (vp.width * vp.height)) * 0.999);

async function renderOverlayLayer(desc, scale, overlays) {
  const pdfPage = await desc.pdfJsDoc.getPage(desc.pageNum);
  const rotation = (pdfPage.getViewport({ scale: 1 }).rotation + desc.rotation) % 360;
  const vp = pdfPage.getViewport({ scale: fileScale(scale, pdfPage.getViewport({ scale: 1 })), rotation });
  const cv = document.createElement('canvas');
  cv.width = Math.ceil(vp.width); cv.height = Math.ceil(vp.height);
  drawOverlaysOnCanvas(cv, overlays || liveOverlays(desc), vp);
  return cv;
}

async function addRasterPage(doc, desc, quality) {
  const pg1 = await desc.pdfJsDoc.getPage(desc.pageNum);
  const rot = (pg1.getViewport({ scale: 1 }).rotation + desc.rotation) % 360;
  const vp1 = pg1.getViewport({ scale: 1, rotation: rot });
  const { canvas } = await renderPageToCanvas(desc, fileScale(CFG.RENDER_SCALE, vp1));
  const img = await doc.embedJpg(dataUrlToBytes(canvas.toDataURL('image/jpeg', quality)));
  const page = doc.addPage([vp1.width, vp1.height]);
  page.drawImage(img, { x: 0, y: 0, width: vp1.width, height: vp1.height });
}

/* The part of the page a viewer actually shows: the crop box inside the media box, whichever way round
   their corners are written. Falls back to the media box when the two do not overlap. */
function pageViewBox(cropBox, mediaBox) {
  const norm = b => ({ x: Math.min(b.x, b.x + b.width), y: Math.min(b.y, b.y + b.height), width: Math.abs(b.width), height: Math.abs(b.height) });
  const c = norm(cropBox), m = norm(mediaBox);
  const x0 = Math.max(c.x, m.x), y0 = Math.max(c.y, m.y);
  const x1 = Math.min(c.x + c.width, m.x + m.width), y1 = Math.min(c.y + c.height, m.y + m.height);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : m;
}

/* Where a crop drawn on the displayed page lands in the page's own (unrotated) PDF space.
   frac: { fx, fy, fw, fh } as fractions of the displayed page, origin top left.
   rotation: total clockwise turn of the page as displayed (0, 90, 180 or 270). */
function cropBoxFor(box, rotation, frac) {
  const { x, y, width: w, height: h } = box, { fx, fy, fw, fh } = frac;
  switch (((rotation % 360) + 360) % 360) {
    case 90:  return { x: x + fy * w,             y: y + fx * h,             width: fh * w, height: fw * h };
    case 180: return { x: x + (1 - fx - fw) * w,  y: y + fy * h,             width: fw * w, height: fh * h };
    case 270: return { x: x + (1 - fy - fh) * w,  y: y + (1 - fx - fw) * h,  width: fh * w, height: fw * h };
    default:  return { x: x + fx * w,             y: y + (1 - fy - fh) * h,  width: fw * w, height: fh * h };
  }
}

/* A long job with a Cancel button. run(job) gets an AbortController to hand to buildPdf. Cancelling rejects
   straight away with err.cancelled, even while a page or the final file is still being worked on; whatever
   was under way is thrown away. */
const cancelErr = () => Object.assign(new Error('Cancelled'), { cancelled: true });
function withCancel(txt, run) {
  const job = new AbortController();
  loading(true, txt, { onCancel: () => job.abort() });
  const stopped = new Promise((_, rej) => job.signal.addEventListener('abort', () => rej(cancelErr()), { once: true }));
  return Promise.race([run(job), stopped]);
}
// Lets the screen repaint and taps get through. The timer covers tabs where frames are held back.
const nextFrame = () => new Promise(res => { setTimeout(res, 60); requestAnimationFrame(() => setTimeout(res)); });

/* Copies one page. doc.copyPages would start afresh on every call and repeat whatever the pages share, such as
   fonts and a logo, once per page. Keeping one copier per source file stores those once.
   A link or a form field can lead to other pages, and the copier follows it. So each page in kept, the indexes
   copied from this file, is given its place first, and links land on the real page. All other pages, such as one
   flattened by a redaction, lead nowhere, or their words would travel along unseen. */
function copyPageInto(doc, src, index, copiers, kept) {
  const { PDFObjectCopier, PDFPage, PDFName, PDFArray, PDFNull } = PDFLib;
  let file = copiers.get(src);
  if (!file) {
    copiers.set(src, file = { at: new Map(), gone: droppedObjects(src, kept), placed: new Set() });
    kept.forEach(i => file.at.set(src.getPage(i).ref, doc.context.nextRef()));
  }
  if (!file.copier || file.used.has(index)) {                      // a page used twice needs its own copy
    file.copier = PDFObjectCopier.for(src.context, doc.context); file.used = new Set();
    file.at.forEach((to, ref) => file.copier.traversedObjects.set(ref, to));
    file.gone.forEach(ref => file.copier.traversedObjects.set(ref, PDFNull));
  }
  const page = src.getPage(index), refs = file.copier.traversedObjects;
  if (file.placed.has(index)) refs.set(page.ref, doc.context.nextRef());
  file.used.add(index); file.placed.add(index);
  const ref = refs.get(page.ref), node = file.copier.copy(page.node);
  // Pages may share one list of drawing steps; give this page its own, so an overlay cannot land on the others
  const steps = node.Contents();
  if (steps instanceof PDFArray) node.set(PDFName.of('Contents'), steps.clone(doc.context));
  doc.context.assign(ref, node);
  return PDFPage.of(node, ref, doc);
}
// Pages that are not copied, with the form fields found only on them
function droppedObjects(src, kept) {
  const { PDFName, PDFArray, PDFDict, PDFRef } = PDFLib, name = k => PDFName.of(k), gone = new Set();
  src.getPages().forEach((p, i) => {
    if (kept.has(i)) return;
    gone.add(p.ref);
    const annots = p.node.lookup(name('Annots'));
    for (let ref of annots instanceof PDFArray ? annots.asArray() : []) {
      while (ref instanceof PDFRef && !gone.has(ref)) {            // up through the fields that hold nothing else
        const dict = src.context.lookup(ref), kids = dict instanceof PDFDict && dict.lookup(name('Kids'));
        if (kids instanceof PDFArray && !kids.asArray().every(k => gone.has(k))) break;
        gone.add(ref);
        ref = dict instanceof PDFDict ? dict.get(name('Parent')) : null;
      }
    }
  });
  return gone;
}

/* job is optional, an AbortController from withCancel: it keeps the Cancel button up while pages are added */
async function buildPdf(pageDescs, quality = 0.92, { rasterize = false, job = null } = {}) {
  const { PDFDocument, degrees } = PDFLib;
  const doc = await PDFDocument.create();
  const fonts = new Map(), copiers = new Map();
  const flat = d => rasterize || liveOverlays(d).some(o => o.type === 'redact');
  const kept = new Map(pageDescs.map(d => [d.pdfJsDoc, new Set()]));     // which pages of each file are copied as they are
  pageDescs.forEach(d => { if (!flat(d)) kept.get(d.pdfJsDoc).add(d.pageNum - 1); });
  let painted = 0;
  for (let i = 0; i < pageDescs.length; i++) {
    const d = pageDescs[i];
    if (job?.signal.aborted) throw cancelErr();
    loading(true, `Building PDF… ${i + 1} / ${pageDescs.length}`, job ? { onCancel: () => job.abort() } : {});
    if (job && !document.hidden && performance.now() - painted > 50) {   // copying pages never pauses by itself
      await nextFrame();
      if (job.signal.aborted) throw cancelErr();
      painted = performance.now();
    }
    const overlays = liveOverlays(d);
    if (flat(d)) { await addRasterPage(doc, d, quality); continue; }

    const page = copyPageInto(doc, await libDocFor(d.pdfJsDoc), d.pageNum - 1, copiers, kept.get(d.pdfJsDoc));
    const total = (((page.getRotation().angle + d.rotation) % 360) + 360) % 360;
    page.setRotation(degrees(total));
    doc.addPage(page);

    const stamp = async rest => {
      const layer = await renderOverlayLayer(d, CFG.OVERLAY_SCALE, rest);
      const png = await doc.embedPng(dataUrlToBytes(layer.toDataURL('image/png')));
      const box = pageViewBox(page.getCropBox(), page.getMediaBox());
      const sideways = total % 180 !== 0;
      const anchor = {
        0:   [box.x, box.y],
        90:  [box.x + box.width, box.y],
        180: [box.x + box.width, box.y + box.height],
        270: [box.x, box.y + box.height],
      }[total];
      page.drawImage(png, {
        x: anchor[0], y: anchor[1],
        width:  sideways ? box.height : box.width,
        height: sideways ? box.width  : box.height,
        rotate: degrees(total),
      });
    };
    const rest = overlays.length ? await drawVectorOverlays(doc, page, overlays, total, fonts, stamp) : [];
    if (rest.length) await stamp(rest);
    if (d.crop) {                                            // Crop PDF: hide everything outside the box
      const b = cropBoxFor(pageViewBox(page.getCropBox(), page.getMediaBox()), total, d.crop);
      page.setCropBox(b.x, b.y, b.width, b.height);
      page.setMediaBox(b.x, b.y, b.width, b.height);
      // Print boxes the file already had must not stay larger than the new page
      const has = k => page.node.has(PDFLib.PDFName.of(k));
      if (has('TrimBox'))  page.setTrimBox(b.x, b.y, b.width, b.height);
      if (has('BleedBox')) page.setBleedBox(b.x, b.y, b.width, b.height);
      if (has('ArtBox'))   page.setArtBox(b.x, b.y, b.width, b.height);
    }
  }
  return doc.save();
}

'use strict';
/* PDF Studio · Edit PDF workspace
   One document, several tools, one Changes list, one Download. Everything here runs on this device.
   State is model-first: placed items are plain data per page (positions as fractions of the page),
   the screen is drawn from that data, and export turns it into the overlays buildPdf already understands.
   Shares globals (S, CFG, $, show, hide, toast, loading, okSize, renderPageToCanvas) from core.js.
   Every global here starts with ws, WS or WS_ so it cannot clash with another script. */

const WS = {
  pages: [],          // one descriptor per page: { pdfJsDoc, pageNum, rotation: 0, overlays: [] }
  cur: 0,
  tool: 'select',
  items: [],          // placed items, in the order they were added
  undo: [], redo: [],
  seq: 0,
  selId: null,
  name: '',
  renderSeq: 0,
  thumbObserver: null,
};

const WS_HELP = {
  select: ['Select', 'Pick a tool on the left. All of them work on this same document, so you can add text, place images and redact without leaving.'],
  text:   ['Add text', 'Click the page to place a text box, then type.'],
  image:  ['Image', 'Choose a picture, then click the page to place it.'],
  redact: ['Redact', 'Drag over anything private to cover it.'],
  sign:   ['Sign', 'Click where the signature should go.'],
  mark:   ['Mark up', 'Click a line of text to highlight it.'],
};

/* ── Opening and closing ── */
function wsOpen() {
  hide($('homeScreen')); hide($('editorScreen')); show($('workspaceScreen')); show($('homeBtn'));
  S.activeTool = null;
  wsRenderPanels();
}
function wsExit() { hide($('workspaceScreen')); }

/* ── Loading a PDF ── */
async function wsLoad(file) {
  if (!file || (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name))) { toast('Please select a valid PDF.', 'error'); return; }
  if (!okSize(file)) return;
  loading(true, 'Loading PDF…');
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const doc = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
    WS.pages = Array.from({ length: doc.numPages }, (_, i) => ({ pdfJsDoc: doc, pageNum: i + 1, rotation: 0, overlays: [] }));
    WS.cur = 0; WS.items = []; WS.undo = []; WS.redo = []; WS.selId = null; WS.name = file.name;
    $('wsFileName').textContent = `${file.name} · ${doc.numPages} page${doc.numPages === 1 ? '' : 's'}`;
    hide($('wsDrop')); show($('wsStage'));
    wsBuildThumbs();
    await wsGoto(0);
    wsRenderPanels();
  } catch (e) {
    if (e && e.name === 'PasswordException') toast('This PDF is locked. Use Unlock PDF first.', 'error');
    else { console.warn(e); toast(`Could not open this PDF: ${e.message || e}`, 'error'); }
  } finally { loading(false); }
}

/* ── Pages ── */
async function wsGoto(index) {
  if (!WS.pages.length) return;
  const i = Math.max(0, Math.min(WS.pages.length - 1, index));
  const run = ++WS.renderSeq;
  WS.cur = i;
  const desc = WS.pages[i];
  const pdfPage = await desc.pdfJsDoc.getPage(desc.pageNum);
  const vp = pdfPage.getViewport({ scale: 1 });
  const stage = $('wsStage');
  const cssW = Math.max(240, Math.min(760, (stage.clientWidth || 640) - 48));
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const { canvas } = await renderPageToCanvas({ ...desc, overlays: [] }, (cssW / vp.width) * dpr);
  if (run !== WS.renderSeq) return;                              // a newer page was asked for meanwhile
  const cv = $('wsPageCanvas');
  cv.width = canvas.width; cv.height = canvas.height;
  cv.getContext('2d').drawImage(canvas, 0, 0);
  const cssH = cssW * vp.height / vp.width;
  cv.style.width = cssW + 'px'; cv.style.height = cssH + 'px';
  $('wsLayer').style.width = cssW + 'px'; $('wsLayer').style.height = cssH + 'px';
  stage.style.setProperty('--ws-pt', (cssW / vp.width) + 'px');   // CSS pixels per PDF point on this page
  cv.dataset.page = String(i);
  document.querySelectorAll('#wsThumbs .ws-thumb').forEach((t, k) => t.setAttribute('aria-current', String(k === i)));
  document.querySelector(`#wsThumbs .ws-thumb[data-page="${i}"]`)?.scrollIntoView({ block: 'nearest' });
}

function wsBuildThumbs() {
  const box = $('wsThumbs');
  if (WS.thumbObserver) WS.thumbObserver.disconnect();
  box.innerHTML = '';
  WS.thumbObserver = new IntersectionObserver(entries => entries.forEach(en => {
    if (en.isIntersecting) { WS.thumbObserver.unobserve(en.target); wsDrawThumb(+en.target.dataset.page); }
  }), { root: box, rootMargin: '160px' });
  WS.pages.forEach((_, i) => {
    const b = document.createElement('button');
    b.className = 'ws-thumb'; b.type = 'button'; b.dataset.page = String(i); b.setAttribute('aria-label', `Page ${i + 1}`);
    b.setAttribute('aria-current', String(i === 0));
    b.innerHTML = '<span class="ws-mini"><canvas></canvas></span><span class="ws-n">' + (i + 1) + '</span><span class="ws-flag"></span>';
    box.appendChild(b); WS.thumbObserver.observe(b);
  });
}
async function wsDrawThumb(i) {
  const desc = WS.pages[i]; if (!desc) return;
  const { canvas } = await renderPageToCanvas({ ...desc, overlays: [] }, 0.2);
  const cv = document.querySelector(`#wsThumbs .ws-thumb[data-page="${i}"] canvas`); if (!cv) return;
  cv.width = canvas.width; cv.height = canvas.height; cv.getContext('2d').drawImage(canvas, 0, 0);
  cv.dataset.drawn = '1';
}

/* ── Panels ── */
function wsRenderPanels() {
  document.querySelectorAll('#wsTools .ws-tool').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.wsTool === WS.tool)));
  const [title, help] = WS_HELP[WS.tool] || WS_HELP.select;
  $('wsInspector').innerHTML = `<h3>${title} <span class="ws-badge">On this device</span></h3><p>${help}</p>`;
  $('wsChanges').innerHTML = '<p class="ws-empty">Nothing yet. Every edit you make on any page appears here.</p>';
}

/* ── Wiring ── */
$('openWorkspace').addEventListener('click', wsOpen);
$('wsFileInput').addEventListener('change', e => { wsLoad(e.target.files[0]); e.target.value = ''; });
const wsDropEl = $('wsDrop');
wsDropEl.addEventListener('dragover',  e => { e.preventDefault(); wsDropEl.classList.add('drag-over'); });
wsDropEl.addEventListener('dragleave', () => wsDropEl.classList.remove('drag-over'));
wsDropEl.addEventListener('drop', e => { e.preventDefault(); wsDropEl.classList.remove('drag-over'); wsLoad(e.dataTransfer.files[0]); });
$('wsThumbs').addEventListener('click', e => { const t = e.target.closest('.ws-thumb'); if (t) wsGoto(+t.dataset.page); });
$('wsTools').addEventListener('click', e => { const b = e.target.closest('.ws-tool'); if (!b) return; WS.tool = b.dataset.wsTool; wsRenderPanels(); });

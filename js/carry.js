'use strict';
/* PDF Studio · The file follows the person between tools, and we know what is not saved yet
   Opening a tool that has no file uses the PDF opened most recently, straight from this device. Nothing here
   talks to the server. Every tool gets its own page descriptors, because rotation, overlays and order belong
   to one tool, but they all share one parsed PDF.js document per file. What follows is always the original
   file, never one tool's edits, and carryNote says so next to the file name.
   Shares globals (S, $, PDF_TOOLS) from core.js, and WS, TB and RD from the tools that own them. */

/* A source is one opened file: { id, file, name, size, doc, from }. `from` is the tool it was opened in. */
const CARRY = {
  src: null,      // the source that follows the person
  of: {},         // { tool: the source it is using }, with 'edit' for the workspace
  dropped: {},    // { tool: id of the source the person removed there }, so it is not pushed straight back
  saved: {},      // { tool: toolMark() when its PDF was last downloaded }
  made: {},       // { tool: id of the source it made a new file from }, for tools that hand over a finished copy
  seq: 0,
};

/* Some PDFs open without a password but limit what may be done with them. Their contents stay scrambled in the file,
   so pages copied from one come out blank. Only the tools that read a page, or send the file on, can use them. */
const READS_ONLY = new Set(['compress', 'pdftoimages', 'pdftoword', 'pdftoexcel', 'pdftopptx']);
const isRestricted = async doc => !!await doc.getPermissions();
const restrictedErr = () => Object.assign(userErr('This PDF does not allow changes. Open it with Unlock PDF first and leave the password empty, then use the copy it saves.'), { restricted: true });
// The button beside that message: Unlock PDF, with the file already in it
const offerUnlock = (err, file) => err && err.restricted ? { label: 'Open Unlock', run: () => { showEditor('unlock'); ulSetFile(file); } } : null;

async function openPdfSource(file, from) {
  const doc = await pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const restricted = await isRestricted(doc);
  if (restricted && !READS_ONLY.has(from)) { doc.destroy().catch(() => {}); throw restrictedErr(); }
  return { id: ++CARRY.seq, file, name: file.name, size: file.size, doc, from, restricted };
}
const sourcePages = src => Array.from({ length: src.doc.numPages }, (_, i) => ({ pdfJsDoc: src.doc, pageNum: i + 1, rotation: 0, overlays: [] }));

/* Frees a document once no tool uses it and it is not the one that follows, so memory does not grow */
function releaseSource(src) {
  if (!src || src === CARRY.src || Object.values(CARRY.of).includes(src)) return;
  src.doc.destroy().catch(() => {});
}
function useSource(tool, src) {
  const old = CARRY.of[tool];
  CARRY.of[tool] = src;
  delete CARRY.dropped[tool]; delete CARRY.saved[tool]; delete CARRY.made[tool];
  if (old !== src) releaseSource(old);
}
function dropSource(tool) {                       // the person removed the file from this tool
  const old = CARRY.of[tool];
  delete CARRY.of[tool]; delete CARRY.saved[tool]; delete CARRY.made[tool];
  if (old) CARRY.dropped[tool] = old.id;
  releaseSource(old);
}
function followSource(src) {
  const old = CARRY.src;
  CARRY.src = src;
  if (old !== src) releaseSource(old);
}

/* Gives a tool the file that follows, if it has none. The document is already open, so this happens at once,
   with no waiting in which someone could switch tools. */
function canCarry(tool) {
  const t = PDF_TOOLS[tool];
  return !!t && !!CARRY.src && CARRY.dropped[tool] !== CARRY.src.id && (!CARRY.src.restricted || READS_ONLY.has(tool)) && $(t.infoId).classList.contains('hidden');
}
function carryInto(tool) {
  if (!canCarry(tool)) return false;
  PDF_TOOLS[tool].attach(CARRY.src);
  carryWarn(tool);
  return true;
}
/* A file finished opening after the person had already moved on: the tool they are in now can use it too */
function carryShown() {
  if (!$('workspaceScreen').classList.contains('hidden')) wsCarryIn();
  else if (!$('editorScreen').classList.contains('hidden') && canCarry(S.activeTool)) activatePanel(S.activeTool);
}

/* ── What has changed, and what is not downloaded yet ──
   Worked out from the pages themselves rather than recorded by each tool, so undoing a change counts as no change. */
const _overlayIds = new WeakMap();
let _overlaySeq = 0;
function overlayId(o) { if (!_overlayIds.has(o)) _overlayIds.set(o, ++_overlaySeq); return _overlayIds.get(o); }
const pagesMark = pages => pages.map(p => [p.pageNum, p.rotation, p.crop ? JSON.stringify(p.crop) : '', ...liveOverlays(p).map(overlayId)].join()).join('|');
// Describes a tool's applied changes; '' when there are none
function toolMark(tool) {
  if (tool === 'edit') return WS.items.length ? JSON.stringify(WS.items, (k, v) => (k === 'src' || k === 'thumb') && v ? v.length : v) : '';
  const src = CARRY.of[tool], pages = S.toolPages[tool];
  if (!src || !pages?.length) return '';
  const mark = pagesMark(pages);
  return mark === pagesMark(sourcePages(src)) ? '' : mark;
}
const typedText = tool => tool === 'text' && TB.boxes.some(b => b.contentEl.innerText.trim());
// On the page but not applied yet. Strokes and redaction boxes wait for as long as their tool keeps the same file.
function toolPending(tool) {
  if (tool === 'annotate') return !!CARRY.of.annotate && S.annoteSrc === CARRY.of.annotate && S.annoteStrokes.length > 0;
  if (tool === 'redact') return !!CARRY.of.redact && RD.src === CARRY.of.redact && RD.boxes.length > 0;
  if (tool === 'image') return IM.active && !!IM.boxEl;
  if (tool === 'signature') return SIG.active && !!SIG.boxEl && !S.toolPages.signature.some(p => p.overlays.some(o => o.type === 'signature'));
  return typedText(tool);
}
const MAKES_COPY = new Set(['split', 'compress', 'croppdf']);     // these change nothing here; the new version is in Downloads
const toolChanged = tool => !!toolMark(tool) || toolPending(tool) || (!!CARRY.of[tool] && CARRY.made[tool] === CARRY.of[tool].id);

/* Called by dlBytes in core.js: the open tool's PDF is on its way to Downloads */
function toolDownloaded() {
  const tool = S.activeTool; if (!CARRY.of[tool]) return;
  CARRY.saved[tool] = toolMark(tool);
  if (MAKES_COPY.has(tool)) CARRY.made[tool] = CARRY.of[tool].id;
}

const isUnsaved = tool => { if (tool === 'edit' && wsKeepSafe()) return false; const mark = toolMark(tool); return !!(mark && mark !== CARRY.saved[tool]) || toolPending(tool); };
/* The names of the tools holding work that would be lost if the page closed now. The one place that decides
   this: used when leaving the site (below) and by the update notice (update.js). */
function unsavedPlaces() {
  const typed = $('txtInput').value, txt = typed.trim() && typed !== TX.saved ? [toolTitle('txttopdf')] : [];
  return [...new Set(['edit', ...Object.keys(CARRY.of)])].filter(isUnsaved).map(toolTitle).concat(txt);
}
const LEAVE = { agreed: false };                  // true once the person has already agreed to lose unsaved work
window.addEventListener('beforeunload', e => {
  if (LEAVE.agreed || !unsavedPlaces().length) return;
  e.preventDefault(); e.returnValue = 'unsaved';
});

/* ── The line under the file name ── */
// Named as on the home screen, so there is one list of names
const toolTitle = tool => (tool === 'edit' ? document.querySelector('.ws-feature-title')
  : document.querySelector(`.tool-card[data-tool="${tool}"] .card-title`))?.firstChild.textContent.trim() || 'PDF Studio';
const listNames = names => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
// Other tools that changed the same file. Those changes live there and are not part of the file here.
const changedElsewhere = tool => Object.keys(CARRY.of).filter(t => t !== tool && CARRY.of[t] === CARRY.of[tool] && toolChanged(t)).map(toolTitle);

function carryNote(tool) {
  const info = $(tool === 'edit' ? 'wsFileName' : PDF_TOOLS[tool]?.infoId); if (!info) return;
  let note = $(`carryNote-${tool}`);
  if (!note) {
    note = document.createElement('p'); note.id = `carryNote-${tool}`;
    if (tool === 'edit') info.parentElement.appendChild(note); else info.after(note);
  }
  const src = CARRY.of[tool], changed = src ? changedElsewhere(tool) : [];
  note.className = `carry-note${changed.length ? ' is-warning' : ''}`;
  note.textContent = changed.length
    ? `This is the original ${src.name}. Changes made in ${listNames(changed)} are not included. To use them, download that version and add it here.`
    : src && src.from !== tool ? `Using ${src.name} from ${toolTitle(src.from)}.` : '';
  note.classList.toggle('hidden', !note.textContent);
}
// Said out loud once as well, because on a phone the panel can be below the page
function carryWarn(tool) {
  const changed = changedElsewhere(tool);
  if (changed.length) toast(`This is the original file. Changes made in ${listNames(changed)} are not included.`, 'info', 7000);
}

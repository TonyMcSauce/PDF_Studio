'use strict';
/* PDF Studio · Main download button and start-up
   Shares globals (S, CFG, $, helpers) from core.js. */

/* ── DOWNLOAD (main button, current tool's pages) ── */
$('downloadBtn').addEventListener('click',async()=>{
  if(!S.pages.length)return;
  loading(true,'Building PDF…');
  try{ dlBytes(await buildPdf(S.pages),'edited.pdf'); toast(`Your PDF is ready. ${lookFor('edited.pdf')}`,'success',6000); }
  catch(e){ console.error(e); toast(friendlyError(e,'build your PDF'),'error'); }
  finally{ loading(false); }
});

/* ── KEYBOARD SHORTCUTS (ignored while typing in a field or text box) ── */
document.addEventListener('keydown', e => {
  const t = e.target;
  const mod = e.ctrlKey || e.metaKey;
  // Compress leaves the focus on a quality choice, which is not typing, so Ctrl/Cmd + S still works from there
  const choiceSave = mod && e.key.toLowerCase() === 's' && t.matches?.('input[type="radio"]');
  if (!choiceSave && t.closest?.('input, textarea, select, [contenteditable="true"], .img-box')) return;
  if (e.altKey || $('editorScreen').classList.contains('hidden')) return;
  if (mod && e.key.toLowerCase() === 's') {            // Ctrl/Cmd + S downloads the current result
    e.preventDefault();
    if (!$('loadingOverlay').classList.contains('hidden')) return;             // one job at a time
    const save = $(OWN_SAVE_BTN[S.activeTool] || 'downloadBtn');
    if (!save.disabled) save.click();
    return;
  }
  if (mod) return;
  if (e.key === 'PageDown' || e.key === 'ArrowRight' && !e.shiftKey && t === document.body) { if (!$('nextPage').disabled) $('nextPage').click(); }
  else if (e.key === 'PageUp' || e.key === 'ArrowLeft' && !e.shiftKey && t === document.body) { if (!$('prevPage').disabled) $('prevPage').click(); }
  else if (e.key === '+' || e.key === '=') { if (!$('zoomIn').disabled)  $('zoomIn').click(); }
  else if (e.key === '-') { if (!$('zoomOut').disabled) $('zoomOut').click(); }
});

/* ── INIT ── */
showHome();
console.log('%c PDF Studio v' + (self.APP_VERSION || '?') + ' ','background:#e8452c;color:#fff7ea;font-size:1rem;padding:3px 12px;border-radius:2px');

/* Offline support and the "new version" notice live in js/update.js */

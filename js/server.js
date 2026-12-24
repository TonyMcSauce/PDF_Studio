'use strict';
/* PDF Studio · Server-backed tools: Protect (AES-256) and Office conversions
   Shares globals (S, CFG, $, helpers) from core.js. */

/* ── SECURITY, server-side AES-256 encryption via pikepdf ── */

$('applyPwdBtn').addEventListener('click', async () => {
  const pages = S.toolPages['security']; if (!pages?.length) return;
  const userPwd  = $('userPassword').value.trim();
  const ownerPwd = ($('ownerPassword').value || userPwd).trim();
  if (!userPwd) { toast('Enter a password first.', 'error'); return; }

  loading(true, 'Building PDF…');
  let pdfBytes;
  try {
    pdfBytes = await buildPdf(pages);
  } catch(e) {
    console.error(e);
    toast(friendlyError(e, 'prepare your PDF'), 'error');
    loading(false); return;
  }

  loading(false);
  try {
    const json = await srvRequest({
      path: '/encrypt', working: 'Adding your password…', timeoutMs: 90000,
      form: () => {
        const f = new FormData();
        f.append('file', new Blob([pdfBytes], { type: 'application/pdf' }), 'document.pdf');
        f.append('userPassword', userPwd);
        f.append('ownerPassword', ownerPwd);
        return f;
      },
    });
    dlBytes(srvBytes(json.data), 'protected.pdf');
    $('userPassword').value  = '';
    $('ownerPassword').value = '';
    toast(`Your PDF now needs a password to open. ${lookFor('protected.pdf')}`, 'success', 6000);
  } catch (e) {
    srvReportFailure(e, 'protect this PDF', () => $('applyPwdBtn').click());
  }
});

/* ── UNLOCK, server-side password removal via pikepdf (/decrypt) ──
   The file is never opened in the browser: PDF.js cannot read a locked PDF. */

async function unlockPdf(file, password) {
  const json = await srvRequest({
    path: '/decrypt', working: 'Removing the password…', timeoutMs: 90000,
    form: () => {
      const f = new FormData();
      f.append('file', new File([file], file.name, { type: 'application/pdf' }));   // some systems give a .pdf no type, which the server refuses
      f.append('password', password);               // sent exactly as typed
      return f;
    },
  });
  return srvBytes(json.data);
}

const UL = { file: null };
function ulReset() {
  UL.file = null;
  $('unlockFileInput').value = '';
  show($('unlockUploadZone')); hide($('unlockFileInfo')); hide($('unlockControls'));
}
async function ulSetFile(picked) {
  const file = await asPdf(picked);
  if (!file) { toast(notPdf(...(picked ? [picked.name] : [])), 'error'); return; }
  if (!okSize(file)) return;
  UL.file = file;
  $('unlockFileInfo').innerHTML = `
    <i class="fa-solid fa-file-pdf fi-icon"></i>
    <div style="flex:1;min-width:0">
      <div class="fi-name">${escHtml(file.name)}</div>
      <div class="fi-size">${fmtSize(file.size)}</div>
    </div>
    <button class="fi-change" type="button">Change</button>`;
  $('unlockFileInfo').querySelector('.fi-change').addEventListener('click', ulReset);
  hide($('unlockUploadZone')); show($('unlockFileInfo')); show($('unlockControls'));
}
$('unlockFileInput').addEventListener('change', e => { ulSetFile(e.target.files[0]); e.target.value = ''; });
const ulZone = $('unlockUploadZone');
ulZone.addEventListener('dragover',  e => { e.preventDefault(); ulZone.classList.add('drag-over'); });
ulZone.addEventListener('dragleave', () => ulZone.classList.remove('drag-over'));
ulZone.addEventListener('drop', e => { e.preventDefault(); ulZone.classList.remove('drag-over'); ulSetFile(e.dataTransfer.files[0]); });

$('unlockPassword').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !$('unlockBtn').disabled) { e.preventDefault(); $('unlockBtn').click(); }
});
$('unlockBtn').addEventListener('click', async () => {
  if (!UL.file) return;
  const btn = $('unlockBtn');
  btn.disabled = true;
  try {
    const bytes = await unlockPdf(UL.file, $('unlockPassword').value), name = `${IK.baseName(UL.file.name)}-unlocked.pdf`;
    // The unlocked copy is the file other tools open with from here on. Set before the download, so a quick switch cannot pick up an older file
    try { followSource(await openPdfSource(new File([bytes], name, { type: 'application/pdf' }), 'unlock')); carryShown(); }
    catch (e) { console.warn(e); }
    dlBytes(bytes, name);
    $('unlockPassword').value = '';
    toast(`Your PDF no longer needs a password. ${lookFor(name)}`, 'success', 6000);
  } catch (e) {
    srvReportFailure(e, 'unlock this PDF', () => btn.click());
  } finally {
    btn.disabled = false;
  }
});

/* Shows a preview of the PDF on the Word, Excel and PowerPoint tools. The file is still sent to the server
   exactly as before; this only lets the page draw it. A locked or unreadable PDF gets a plain explanation instead. */
const serverPreviewSeq = {};
async function previewServerFile(tool, file) {
  const run = serverPreviewSeq[tool] = (serverPreviewSeq[tool] || 0) + 1;
  S.previewNote[tool] = null; S.toolPages[tool] = [];
  try {
    const src = await openPdfSource(file, tool);
    if (run !== serverPreviewSeq[tool]) { releaseSource(src); return; }      // a newer file was chosen meanwhile
    useSource(tool, src); S.toolPages[tool] = sourcePages(src);
    followSource(src);                                             // only a file that opens can follow, so never a locked one
  } catch (e) {
    if (run !== serverPreviewSeq[tool]) return;
    console.warn(e);
    S.previewNote[tool] = e && e.name === 'PasswordException'
      ? 'This PDF is locked, so there is no preview. Unlock it first, then convert it.'
      : 'No preview is available for this file.';
  }
  if (S.activeTool !== tool) { carryShown(); return; }
  activatePanel(tool, true);                                             // redraws the preview, placeholder and buttons
}

/* ══════════════════════════════════════════════════
   SERVER-SIDE CONVERSIONS
   PDF → Word / Excel / PowerPoint via Render server
══════════════════════════════════════════════════ */

[
  { tool:'pdftoword',  zoneId:'pdftowordUploadZone',  infoId:'pdftowordFileInfo',  btnId:'pdftowordBtn',  statusId:'pdftowordStatus',  endpoint:'/convert/word',  ext:'docx', label:'Word' },
  { tool:'pdftoexcel', zoneId:'pdftoexcelUploadZone', infoId:'pdftoexcelFileInfo', btnId:'pdftoexcelBtn', statusId:'pdftoexcelStatus', endpoint:'/convert/excel', ext:'xlsx', label:'Excel' },
  { tool:'pdftopptx',  zoneId:'pdftopptxUploadZone',  infoId:'pdftopptxFileInfo',  btnId:'pdftopptxBtn',  statusId:'pdftopptxStatus',  endpoint:'/convert/pptx',  ext:'pptx', label:'PowerPoint' },
].forEach(({ tool, zoneId, infoId, btnId, statusId, endpoint, ext, label }) => {

  let storedFile = null;

  // Create a fresh file input dynamically, avoids hidden input issues across browsers
  function makeInput() {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = PDF_ACCEPT;
    inp.style.cssText = 'position:fixed;top:-999px;left:-999px;opacity:0;';
    document.body.appendChild(inp);
    inp.addEventListener('change', () => {
      if (inp.files[0]) handleFile(inp.files[0]);
      document.body.removeChild(inp);
    });
    return inp;
  }

  function setStatus(type, msg) {
    const el = $(statusId);
    if (!type) { hide(el); return; }
    el.className = `convert-status ${type}`;
    el.textContent = msg;
    show(el);
  }

  // Puts a file in the tool without sending it anywhere: only the Convert button does that
  function setFile(file) {
    storedFile = file;
    $(infoId).innerHTML = `
      <i class="fa-solid fa-file-pdf fi-icon"></i>
      <div style="flex:1;min-width:0">
        <div class="fi-name">${escHtml(file.name)}</div>
        <div class="fi-size">${fmtSize(file.size)}</div>
      </div>
      <button class="fi-change" id="change-${tool}">Change</button>`;
    $(`change-${tool}`).addEventListener('click', () => { storedFile = null; resetServerTool(tool, zoneId, infoId, btnId, statusId); });
    hide($(zoneId)); show($(infoId));
    $(btnId).disabled = false;
    setStatus(null);
  }
  // A file that followed the person from another tool: already open, so there is nothing to wait for
  PDF_TOOLS[tool] = { infoId, attach(src) {
    serverPreviewSeq[tool] = (serverPreviewSeq[tool] || 0) + 1;
    setFile(src.file);
    useSource(tool, src); S.previewNote[tool] = null; S.toolPages[tool] = sourcePages(src);
  } };

  async function handleFile(picked) {
    const file = await asPdf(picked);
    if (!file) { toast(notPdf(picked.name), 'error'); return; }
    if (!okSize(file)) return;
    setFile(file);
    previewServerFile(tool, file);
    toast(`Loaded "${file.name}".`, 'success', 2500);
  }

  // Whole zone is clickable
  const zone = $(zoneId);
  zone.addEventListener('click', e => {
    // Don't trigger if they clicked the inner button (it will trigger too)
    if (e.target.tagName === 'BUTTON') return;
    makeInput().click();
  });
  // The "Choose PDF" button inside the zone
  zone.querySelector('button')?.addEventListener('click', e => {
    e.stopPropagation();
    makeInput().click();
  });

  zone.addEventListener('dragover',  e => { e.preventDefault(); zone.classList.add('drag-over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('drag-over'));
  zone.addEventListener('drop', e => {
    e.preventDefault(); zone.classList.remove('drag-over');
    if (e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]);
  });

  $(btnId).addEventListener('click', async () => {
    if (!storedFile) return;
    const file = storedFile;
    $(btnId).disabled = true;
    setStatus(null);
    try {
      const json = await srvRequest({
        path: endpoint, working: `Converting to ${label}…`, timeoutMs: 180000,
        // The server names the result by swapping .pdf for the new ending, so the name it gets must end in .pdf
        form: () => { const f = new FormData(); f.append('file', file, /\.pdf$/i.test(file.name) ? file.name : `${file.name}.pdf`); return f; },
      });
      const blob = new Blob([srvBytes(json.data)], { type: json.mime });
      const url  = URL.createObjectURL(blob);
      const a    = Object.assign(document.createElement('a'), { href: url, download: json.filename });
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 15000);
      setStatus('done', `Your ${label} file is ready. ${lookFor(json.filename)}`);
      toast(`Your ${label} file is ready. ${lookFor(json.filename)}`, 'success', 6000);
    } catch (err) {
      const msg = srvReportFailure(err, `convert this PDF to ${label}`, () => $(btnId).click());
      if (!(err instanceof SrvCancelled)) setStatus('fail', msg);
    } finally {
      $(btnId).disabled = false;
    }
  });
});

function resetServerTool(tool, zoneId, infoId, btnId, statusId) {
  show($(zoneId)); hide($(infoId));
  $(btnId).disabled = true;
  hide($(statusId));
  serverPreviewSeq[tool] = (serverPreviewSeq[tool] || 0) + 1;      // ignore a preview still loading
  dropSource(tool);
  S.toolPages[tool] = []; S.previewNote[tool] = null;
  if (S.activeTool === tool) activatePanel(tool);
}
window.resetServerTool = resetServerTool;

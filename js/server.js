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

  loading(true, 'Encrypting… (server may take 15s to wake)');
  try {
    const formData = new FormData();
    formData.append('file', new Blob([pdfBytes], { type:'application/pdf' }), 'document.pdf');
    formData.append('userPassword', userPwd);
    formData.append('ownerPassword', ownerPwd);

    const res = await fetch(`${CFG.SERVER_URL}/encrypt`, {
      method: 'POST', body: formData, mode: 'cors',
      signal: mkTimeout(90000),
    });

    // Server sends heartbeat spaces then JSON, strip and parse
    const raw = await res.text();
    let json;
    try { json = JSON.parse(raw.trim()); }
    catch(_) { console.warn('Server reply', res.status, raw.slice(0, 200)); throw userErr('The conversion server is still waking up. Please wait a minute, then try again.'); }

    if (!json.ok) throw userErr(json.error || 'Encryption failed on server');

    // base64 → Uint8Array → download
    const bin = atob(json.data);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    dlBytes(out, 'protected.pdf');

    $('userPassword').value  = '';
    $('ownerPassword').value = '';
    toast('Your protected PDF is ready. protected.pdf is in your Downloads.', 'success');
  } catch(e) {
    console.error(e);
    toast(friendlyError(e, 'protect this PDF'), 'error');
  } finally {
    loading(false);
  }
});

/* ── UNLOCK, server-side password removal via pikepdf (/decrypt) ──
   The file is never opened in the browser: PDF.js cannot read a locked PDF. */

async function unlockPdf(file, password) {
  const asleep = 'Could not reach the conversion server. It may be waking up, so please try again in a minute.';
  // One attempt: resolves the parsed reply, or null when the server was unreachable or answered with an error page
  const attempt = async () => {
    const formData = new FormData();
    formData.append('file', file, file.name);
    formData.append('password', password);            // sent exactly as typed
    try {
      const res = await fetch(`${CFG.SERVER_URL}/decrypt`, { method: 'POST', body: formData, mode: 'cors', signal: mkTimeout(90000) });
      return JSON.parse((await res.text()).trim());   // the server sends heartbeat spaces before the JSON
    } catch (_) { return null; }                      // offline, timed out, still starting, or an error page
  };
  let json = await attempt();
  if (!json) {                                        // Render's free tier sleeps: wake it, then try once more
    try { await fetch(`${CFG.SERVER_URL}/ping`, { method: 'GET', mode: 'cors', signal: mkTimeout(60000) }); }
    catch (_) { await new Promise(r => setTimeout(r, 4000)); }
    json = await attempt();
  }
  if (!json) throw userErr(asleep);
  if (!json.ok) throw userErr(json.error || 'The server could not unlock this file');
  const bin = atob(json.data), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const UL = { file: null };
function ulReset() {
  UL.file = null;
  $('unlockFileInput').value = '';
  show($('unlockUploadZone')); hide($('unlockFileInfo')); hide($('unlockControls'));
}
function ulSetFile(file) {
  if (!file || (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name))) { toast('Please select a valid PDF.', 'error'); return; }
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
  loading(true, 'Unlocking… (server may take 15s to wake)');
  try {
    dlBytes(await unlockPdf(UL.file, $('unlockPassword').value), `${IK.baseName(UL.file.name)}-unlocked.pdf`);
    $('unlockPassword').value = '';
    toast(`Unlocked. ${IK.baseName(UL.file.name)}-unlocked.pdf is in your Downloads.`, 'success');
  } catch (e) {
    console.warn(e);                                  // expected failures (wrong password, server asleep) are not bugs
    toast(friendlyError(e, 'unlock this PDF'), 'error');
  } finally {
    loading(false); btn.disabled = false;
  }
});

/* Shows a preview of the PDF on the Word, Excel and PowerPoint tools. The file is still sent to the server
   exactly as before; this only lets the page draw it. A locked or unreadable PDF gets a plain explanation instead. */
const serverPreviewSeq = {};
async function previewServerFile(tool, file) {
  const run = serverPreviewSeq[tool] = (serverPreviewSeq[tool] || 0) + 1;
  S.previewNote[tool] = null; S.toolPages[tool] = [];
  try {
    const doc = await pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    if (run !== serverPreviewSeq[tool]) return;                    // a newer file was chosen meanwhile
    S.toolPages[tool] = Array.from({ length: doc.numPages }, (_, i) => ({ pdfJsDoc: doc, pageNum: i + 1, rotation: 0, overlays: [] }));
  } catch (e) {
    if (run !== serverPreviewSeq[tool]) return;
    console.warn(e);
    S.previewNote[tool] = e && e.name === 'PasswordException'
      ? 'This PDF is locked, so there is no preview. Unlock it first, then convert it.'
      : 'No preview is available for this file.';
  }
  if (S.activeTool !== tool) return;
  if (S.toolPages[tool].length) { S.curPage = 1; await fitZoomToWidth(S.toolPages[tool][0]); }
  activatePanel(tool);                                             // redraws the preview, placeholder and buttons
}

/* ══════════════════════════════════════════════════
   SERVER-SIDE CONVERSIONS
   PDF → Word / Excel / PowerPoint via Render server
══════════════════════════════════════════════════ */

const SERVER_URL = CFG.SERVER_URL;

[
  { tool:'pdftoword',  zoneId:'pdftowordUploadZone',  infoId:'pdftowordFileInfo',  btnId:'pdftowordBtn',  statusId:'pdftowordStatus',  endpoint:'/convert/word',  ext:'docx', label:'Word' },
  { tool:'pdftoexcel', zoneId:'pdftoexcelUploadZone', infoId:'pdftoexcelFileInfo', btnId:'pdftoexcelBtn', statusId:'pdftoexcelStatus', endpoint:'/convert/excel', ext:'xlsx', label:'Excel' },
  { tool:'pdftopptx',  zoneId:'pdftopptxUploadZone',  infoId:'pdftopptxFileInfo',  btnId:'pdftopptxBtn',  statusId:'pdftopptxStatus',  endpoint:'/convert/pptx',  ext:'pptx', label:'PowerPoint' },
].forEach(({ tool, zoneId, infoId, btnId, statusId, endpoint, ext, label }) => {

  let storedFile = null;

  // Create a fresh file input dynamically, avoids hidden input issues across browsers
  function makeInput() {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'application/pdf';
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

  function handleFile(file) {
    if (!file || file.type !== 'application/pdf') { toast('Please select a valid PDF.', 'error'); return; }
    if (!okSize(file)) return;
    storedFile = file;
    $(infoId).innerHTML = `
      <i class="fa-solid fa-file-pdf fi-icon"></i>
      <div style="flex:1;min-width:0">
        <div class="fi-name">${escHtml(file.name)}</div>
        <div class="fi-size">${fmtSize(file.size)}</div>
      </div>
      <button class="fi-change" id="change-${tool}">Change</button>`;
    $(`change-${tool}`).addEventListener('click', () => resetServerTool(tool, zoneId, infoId, btnId, statusId));
    hide($(zoneId)); show($(infoId));
    $(btnId).disabled = false;
    setStatus(null);
    previewServerFile(tool, file);
    toast(`Loaded "${file.name}"`, 'success');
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
    $(btnId).disabled = true;

    // Step 1: ping to wake server (Render free tier sleeps after 15 min)
    setStatus('working', '⏳ Waking up server…');
    try {
      await fetch(`${SERVER_URL}/ping`, { method: 'GET', mode: 'cors', signal: mkTimeout(60000) });
    } catch (_) {
      await new Promise(r => setTimeout(r, 4000));
    }

    // Step 2: convert, server streams keep-alive spaces then ends with JSON
    setStatus('working', `⚙ Converting to ${label}… please wait`);
    try {
      const formData = new FormData();
      formData.append('file', storedFile, storedFile.name);

      let res;
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          res = await fetch(`${SERVER_URL}${endpoint}`, {
            method: 'POST',
            body:   formData,
            mode:   'cors',
            signal: mkTimeout(180000), // 3 min max
          });
          break;
        } catch (fetchErr) {
          if (attempt === 2) throw fetchErr;
          setStatus('working', `Retrying… (attempt ${attempt}/2)`);
          await new Promise(r => setTimeout(r, 5000));
        }
      }

      // Server always returns 200 with JSON (even on errors), because
      // it uses chunked streaming, parse the text and trim whitespace/spaces
      const raw  = await res.text();
      const json = JSON.parse(raw.trim());

      if (!json.ok) throw userErr(json.error || `Conversion failed`);

      // Decode base64 → Blob → download
      const byteChars = atob(json.data);
      const byteArr   = new Uint8Array(byteChars.length);
      for (let i = 0; i < byteChars.length; i++) byteArr[i] = byteChars.charCodeAt(i);
      const blob   = new Blob([byteArr], { type: json.mime });
      const url    = URL.createObjectURL(blob);
      const a      = Object.assign(document.createElement('a'), { href: url, download: json.filename });
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 15000);

      setStatus('done', `✓ Converted successfully, check your downloads`);
      toast(`Your ${label} file is ready. Look for it in your Downloads.`, 'success');

    } catch (err) {
      console.error('[convert]', err);
      const isCors = err.name === 'TypeError' || err.message.includes('fetch');
      const msg = isCors
        ? `We couldn't reach the conversion server. It may still be waking up, so give it a minute and choose Convert again.`
        : friendlyError(err, `convert this PDF to ${label}`);
      setStatus('fail', `✗ ${msg}`);
      toast(msg, 'error', 7000);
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
  S.toolPages[tool] = []; S.previewNote[tool] = null;
  if (S.activeTool === tool) activatePanel(tool);
}
window.resetServerTool = resetServerTool;

'use strict';
/* PDF Studio · Assemble tools: merge, split, compress, images to PDF, organize pages
   Shares globals (S, CFG, $, helpers) from core.js. */

/* ── MERGE ── */
async function addMergeFiles(files) {
  loading(true, 'Loading…');
  const others = [], problems = [];
  try {
    for (const picked of Array.from(files)) {                       // one at a time, so they stay in the order they were chosen
      const f = await asPdf(picked);
      if (!f) { others.push(picked.name); continue; }
      if (!okSize(f)) continue;
      try {
        const doc = await pdfjsLib.getDocument({ data: new Uint8Array(await f.arrayBuffer()) }).promise;
        if (await isRestricted(doc)) throw restrictedErr();
        S.mergeSources.push({ name: f.name, pdfJsDoc: doc, curPage: 1 });
      } catch (e) { console.error(e); problems.push(`${f.name}: ${friendlyError(e, 'open this PDF')}`); }     // the others still load
    }
    if (others.length) problems.unshift(notPdf(...others));
    if (problems.length) toast(problems.join(' '), 'error');
    S._mergeViewIdx = Math.max(0, S.mergeSources.length - 1);
    refreshMergeList(); await refreshMergePreview();
  } catch(e) { console.error(e); toast(friendlyError(e, 'open this PDF'), 'error'); }
  finally { loading(false); }
}
// Only touch the text when it changed, so screen readers do not hear the same line again
const setText = (el, txt) => { if (el.textContent !== txt) el.textContent = txt; };
const mergeSay = txt => setText($('mergeStatus'), txt);

function refreshMergeList() {
  const list = $('mergeList');
  // Rebuilding the rows drops the focus, so note which button had it and give it back to the same file
  const had = document.activeElement?.closest?.('#mergeList [data-act]');
  const hadSrc = had && had.closest('.merge-item')._src, hadAct = had && had.dataset.act;
  const last = S.mergeSources.length - 1;
  list.innerHTML = '';
  S.mergeSources.forEach((src, i) => {
    const li = document.createElement('li'), name = escHtml(src.name);
    li._src = src;
    li.className = 'merge-item' + (i === S._mergeViewIdx ? ' active' : '');
    li.innerHTML = `<span class="merge-grip" title="Drag to change the order" aria-hidden="true"><i class="fa-solid fa-grip-vertical"></i></span>
      <span class="merge-item-name">${name}</span>
      <small class="merge-item-size">${src.pdfJsDoc.numPages} ${src.pdfJsDoc.numPages === 1 ? 'page' : 'pages'}</small>
      <span class="merge-item-actions">
        <button class="icon-btn" data-act="up" onclick="moveMergeDoc(${i}, -1)" aria-label="Move ${name} up" title="Move up"${i === 0 ? ' disabled' : ''}><i class="fa-solid fa-arrow-up" aria-hidden="true"></i></button>
        <button class="icon-btn" data-act="down" onclick="moveMergeDoc(${i}, 1)" aria-label="Move ${name} down" title="Move down"${i === last ? ' disabled' : ''}><i class="fa-solid fa-arrow-down" aria-hidden="true"></i></button>
        <button class="icon-btn" data-act="view" onclick="viewMergeDoc(${i})" aria-label="Preview ${name}" title="Preview"><i class="fa-solid fa-eye" aria-hidden="true"></i></button>
        <button class="icon-btn danger" data-act="remove" onclick="removeMergeDoc(${i})" aria-label="Remove ${name}" title="Remove"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
      </span>`;
    list.appendChild(li);
  });
  if (hadSrc) focusMergeRow(S.mergeSources.indexOf(hadSrc), hadAct);
  refreshMergeNav();
}
/* Puts the focus on one button of a row. At the ends of the list the arrow just used is switched off,
   so the other arrow takes the focus instead. */
function focusMergeRow(i, act) {
  const row = $('mergeList').children[i]; if (!row) return;
  const btn = a => row.querySelector(`[data-act="${a}"]:not(:disabled)`);
  (btn(act) || btn(act === 'up' ? 'down' : 'up') || btn('view')).focus({ preventScroll: true });
}
// Everything around the list: labels, counters and which buttons can be used
function refreshMergeNav() {
  $('mergeBtn').disabled = S.mergeSources.length < 2;
  const src = S.mergeSources[S._mergeViewIdx];
  const n = S.mergeSources.length;
  setText($('mergeDocLabel'), src ? src.name : 'No PDFs added yet');
  setText($('mergeDocCount'), n ? `File ${S._mergeViewIdx + 1} of ${n}` : 'File – of –');
  setText($('mergePgCount'), src ? `Page ${src.curPage} of ${src.pdfJsDoc.numPages}` : 'Page – of –');
  $('mergeBtn').title = n < 2 ? 'Add at least 2 PDFs to merge' : '';
  setText($('mergeHint'), n === 0 ? '' : n === 1 ? 'Add one more PDF to merge.' : 'Files are joined in the order shown above. To change it, drag a file by its handle or use its arrows.');
  $('mergePrevDoc').disabled = S._mergeViewIdx <= 0;
  $('mergeNextDoc').disabled = S._mergeViewIdx >= S.mergeSources.length - 1;
  $('mergePrevPg').disabled  = !src || src.curPage <= 1;
  $('mergeNextPg').disabled  = !src || src.curPage >= src.pdfJsDoc.numPages;
}
/* Changes the order and keeps showing whichever file was being previewed */
function reorderMerge(from, to) {
  const n = S.mergeSources.length;
  if (from === to || !(from >= 0 && from < n && to >= 0 && to < n)) return;
  const viewed = S.mergeSources[S._mergeViewIdx];
  const [src] = S.mergeSources.splice(from, 1);
  S.mergeSources.splice(to, 0, src);
  S._mergeViewIdx = S.mergeSources.indexOf(viewed);
  refreshMergeList();
  mergeSay(`${src.name} is now file ${to + 1} of ${n}.`);
}
window.moveMergeDoc = (i, by) => { reorderMerge(i, i + by); focusMergeRow(i + by, by < 0 ? 'up' : 'down'); };
// Only the handle starts a drag, so a finger anywhere else on the list still scrolls the page
Sortable.create($('mergeList'), {
  animation: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 150,
  handle: '.merge-grip', draggable: '.merge-item', ghostClass: 'sortable-ghost',
  onEnd: ev => reorderMerge(ev.oldDraggableIndex, ev.newDraggableIndex),
});

window.viewMergeDoc   = i => { S._mergeViewIdx=i; S.mergeSources[i].curPage=1; refreshMergeList(); refreshMergePreview(); };
window.removeMergeDoc = i => {
  const viewed = S.mergeSources[S._mergeViewIdx];
  const [src] = S.mergeSources.splice(i, 1);
  const open = pick => {
    S._mergeViewIdx = Math.max(0, pick);
    refreshMergeList(); refreshMergePreview();
  };
  const left = S.mergeSources.length;
  open(src === viewed ? Math.min(i, left - 1) : S.mergeSources.indexOf(viewed));
  if (left) focusMergeRow(Math.min(i, left - 1), 'remove');
  else $('mergeUploadZone').querySelector('button').focus({ preventScroll: true });
  // Nothing is lost by a slip of the finger: the file goes back where it was, and is shown again if it was open
  toast(`Removed ${src.name}.`, 'success', 4500, { label: 'Undo', run: () => {
    const now = S.mergeSources[S._mergeViewIdx], at = Math.min(i, S.mergeSources.length);
    S.mergeSources.splice(at, 0, src);
    open(src === viewed || !now ? at : S.mergeSources.indexOf(now));
    focusMergeRow(at, 'remove');
    toast(`${src.name} restored.`, 'success', 2500);
  }});
};

let _mergeDraw = 0, _mergeTask = null;
async function refreshMergePreview() {
  const draw = ++_mergeDraw;                          // a newer request replaces one still drawing
  if (_mergeTask) _mergeTask.cancel();
  const cv=$('mergePreviewCanvas'), ph=$('mergePreviewPlaceholder');
  const src = S.mergeSources[S._mergeViewIdx];
  if (!src) { hide(cv); show(ph); refreshMergeNav(); return; }
  src.curPage = Math.max(1, Math.min(src.curPage, src.pdfJsDoc.numPages));
  refreshMergeNav();
  const pg = await src.pdfJsDoc.getPage(src.curPage);
  if (draw !== _mergeDraw) return;
  const vp = pg.getViewport({ scale: CFG.PREVIEW_SCALE });
  cv.width = vp.width; cv.height = vp.height; show(cv); hide(ph);
  const task = _mergeTask = pg.render({ canvasContext: cv.getContext('2d'), viewport: vp });
  try { await task.promise; }
  catch (e) { if (e?.name !== 'RenderingCancelledException') throw e; }
  finally { if (_mergeTask === task) _mergeTask = null; }
}

$('mergeInput').addEventListener('change', async e => { await addMergeFiles(e.target.files); e.target.value=''; });
const muz = $('mergeUploadZone');
muz.addEventListener('dragover',  e => { e.preventDefault(); muz.classList.add('drag-over'); });
muz.addEventListener('dragleave', () => muz.classList.remove('drag-over'));
muz.addEventListener('drop', async e => { e.preventDefault(); muz.classList.remove('drag-over'); await addMergeFiles(e.dataTransfer.files); });
$('mergePrevDoc').addEventListener('click',()=>{S._mergeViewIdx--;S.mergeSources[S._mergeViewIdx].curPage=1;refreshMergeList();refreshMergePreview();});
$('mergeNextDoc').addEventListener('click',()=>{S._mergeViewIdx++;S.mergeSources[S._mergeViewIdx].curPage=1;refreshMergeList();refreshMergePreview();});
$('mergePrevPg').addEventListener('click',()=>{const s=S.mergeSources[S._mergeViewIdx];if(s){s.curPage--;refreshMergePreview();}});
$('mergeNextPg').addEventListener('click',()=>{const s=S.mergeSources[S._mergeViewIdx];if(s){s.curPage++;refreshMergePreview();}});
$('mergeBtn').addEventListener('click', async () => {
  if (S.mergeSources.length < 2) return;
  try {
    const descs = S.mergeSources.flatMap(src =>
      Array.from({length:src.pdfJsDoc.numPages},(_,i)=>({pdfJsDoc:src.pdfJsDoc,pageNum:i+1,rotation:0,overlays:[]})));
    dlBytes(await withCancel('Merging…', job => buildPdf(descs, undefined, { job })), 'merged.pdf');
    toast(`Merged ${S.mergeSources.length} PDFs. ${lookFor('merged.pdf')}`, 'success', 6000);
  } catch(e) {
    if (e.cancelled) toast('Merge cancelled. Nothing was downloaded, and your files are still here.', 'info');
    else { console.error(e); toast(friendlyError(e, 'merge these PDFs'), 'error'); }
  }
  finally { loading(false); $('mergeBtn').focus({ preventScroll: true }); }
});

/* ── SPLIT ── */
function updateSplitHint() {
  const n = S.toolPages['split']?.length || 0;
  $('splitPageCount').textContent = n ? `Document has ${plural(n, 'page')}` : '';
  if (n) { $('splitTo').value=n; $('splitFrom').max=$('splitTo').max=n; }
}
/* "1, 3, 5-8" -> [1,3,5,6,7,8]. Blank gives [] (field not used), anything invalid gives null.
   Pages can be separated by commas, semicolons or spaces, and ranges may have spaces around the dash. */
function parsePageList(text, max) {
  const tokens = String(text || '').replace(/[–—−]/g, '-').replace(/\s*-\s*/g, '-').split(/[,;\s]+/).filter(Boolean);
  const pages = new Set();
  for (const token of tokens) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(token);
    if (!m) return null;
    const a = +m[1], b = m[2] === undefined ? a : +m[2];
    if (a < 1 || b > max || a > b) return null;
    for (let n = a; n <= b; n++) pages.add(n);
  }
  return [...pages].sort((x, y) => x - y);
}

$('splitBtn').addEventListener('click', async () => {
  const pages = S.toolPages['split']; if (!pages?.length) return;
  const list = parsePageList($('splitPages').value, pages.length);
  if (list === null) { toast(`Please use page numbers from 1 to ${pages.length}, such as ${pages.length > 2 ? '1, 3 or 2-3' : '1'}, with the smaller number first in a range.`, 'error', 7000); return; }
  const from=parseInt($('splitFrom').value,10), to=parseInt($('splitTo').value,10);
  if (!list.length && (!Number.isFinite(from)||!Number.isFinite(to)||from<1||to>pages.length||from>to)){toast(`This PDF has ${plural(pages.length, 'page')}. Please choose a range from 1 to ${pages.length}, with the smaller number first.`, 'error', 7000);return;}
  loading(true,'Splitting…');
  try {
    if (list.length) {
      dlBytes(await buildPdf(list.map(n => pages[n-1])), 'pages_selected.pdf');
      toast(`Extracted ${plural(list.length, 'page')}. ${lookFor('pages_selected.pdf')}`,'success',6000);
    } else {
      dlBytes(await buildPdf(pages.slice(from-1,to)), `pages_${from}-${to}.pdf`); toast(`Extracted ${plural(to-from+1, 'page')}. ${lookFor(`pages_${from}-${to}.pdf`)}`,'success',6000);
    }
  }
  catch(e){ console.error(e); toast(friendlyError(e,'split this PDF'),'error'); }
  finally { loading(false); }
});


/* ── COMPRESS ── */
document.querySelectorAll('.compress-opt').forEach(opt => {
  opt.addEventListener('click', () => {
    document.querySelectorAll('.compress-opt').forEach(o => o.classList.remove('active'));
    opt.classList.add('active');
    S.compressQuality = parseFloat(opt.dataset.quality);
  });
});
$('compressBtn').addEventListener('click', async () => {
  const pages = S.toolPages['compress']; if (!pages?.length) return;
  try {
    const out = await withCancel('Compressing…', job => buildPdf(pages, S.compressQuality, { rasterize: true, job }));
    const orig = S.compressOrigSize || 0;
    if (orig && out.byteLength >= orig) {
      const next = S.compressQuality > 0.35
        ? 'A stronger setting may help if your PDF is mostly scans or photos.'
        : 'That is normal for a PDF that is mostly text.';
      toast(`This PDF is already compact. Compressed, it would be ${fmtSize(out.byteLength)} instead of ${fmtSize(orig)}, so nothing was downloaded. ${next}`, 'info', 9000);
    } else {
      dlBytes(out, 'compressed.pdf');
      toast(`Compressed${orig ? ` from ${fmtSize(orig)} to ${fmtSize(out.byteLength)}` : ' your PDF'}. ${lookFor('compressed.pdf')}`, 'success', 6000);
    }
  }
  catch(e){
    if (e.cancelled) toast('Compressing cancelled. Nothing was downloaded, and your PDF is still here.', 'info');
    else { console.error(e); toast(friendlyError(e,'compress this PDF'),'error'); }
  }
  finally { loading(false); $('compressBtn').focus({ preventScroll: true }); }
});

/* ── IMAGES TO PDF ── */
async function addImgToPdfFiles(files) {
  const others = [], broken = [];                    // told together at the end, or one message would replace another
  for (const f of Array.from(files)) {
    if (!okSize(f)) continue;
    const kind = await IK.sniff(f);
    if (!kind) { others.push(f.name); continue; }
    try {
      let file = f;
      if (kind === 'heic') {
        // Browsers other than Safari cannot show HEIC, so turn it into a JPG first
        loading(true, `Reading ${f.name}…`);
        const d = await IK.decode(f, kind);
        const sz = IK.fitSize(d.width, d.height, null);
        const blob = await IK.encode(IK.toCanvas(d, sz.width, sz.height, '#ffffff'), 'image/jpeg', 0.92);
        IK.release(d);
        file = new File([blob], IK.baseName(f.name) + '.jpg', { type: 'image/jpeg' });
      }
      const imgEl = await loadImgEl(file);
      S.imgToPdfFiles.push({ file, imgEl, name: f.name, png: kind === 'png' });
    } catch (e) { console.warn(e); broken.push(f.name); }
    finally { loading(false); }
  }
  const say = [];
  if (others.length) say.push(`${listNames(others)} ${others.length === 1 ? 'is not an image' : 'are not images'}. Please choose photos, such as JPG or PNG.`);
  if (broken.length) say.push(`${listNames(broken)} could not be opened and may be damaged. Try saving ${broken.length === 1 ? 'it' : 'them'} again as JPG or PNG.`);
  if (say.length) toast(say.join(' '), 'error', 7000);
  refreshImgToPdfList();
}
function refreshImgToPdfList() {
  const list = $('imgToPdfList'); list.innerHTML='';
  S.imgToPdfFiles.forEach((item,i) => {
    const li = document.createElement('li');
    li.className = 'img-to-pdf-item';
    li.innerHTML = `<img src="${item.imgEl.src}" alt=""/>
      <span>${escHtml(item.name || item.file.name)}</span>
      <button class="icon-btn danger" type="button" onclick="removeImgFile(${i})" aria-label="Remove ${escHtml(item.name || item.file.name)}" title="Remove"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>`;
    list.appendChild(li);
  });
  $('imgToPdfBtn').disabled = S.imgToPdfFiles.length === 0;
  if (S.imgToPdfFiles.length > 1 && !S._imgSortable) {
    S._imgSortable = Sortable.create(list, { animation:150,
      onEnd(ev){const m=S.imgToPdfFiles.splice(ev.oldIndex,1)[0];S.imgToPdfFiles.splice(ev.newIndex,0,m);refreshImgToPdfList();}   // each row's Remove button knows its place in the list
    });
  }
}
window.removeImgFile = i => { S.imgToPdfFiles.splice(i,1); refreshImgToPdfList(); };
const iuz = $('imgToPdfUploadZone');
$('imgToPdfInput').addEventListener('change', async e => { await addImgToPdfFiles(e.target.files); e.target.value=''; });
iuz.addEventListener('dragover',  e => { e.preventDefault(); iuz.classList.add('drag-over'); });
iuz.addEventListener('dragleave', () => iuz.classList.remove('drag-over'));
iuz.addEventListener('drop', async e => { e.preventDefault(); iuz.classList.remove('drag-over'); await addImgToPdfFiles(e.dataTransfer.files); });
$('imgToPdfBtn').addEventListener('click', async () => {
  if (!S.imgToPdfFiles.length) return;
  loading(true,'Converting images…');
  try {
    const doc = await PDFLib.PDFDocument.create();
    const sizes = { A4:[595.28,841.89], Letter:[612,792] };
    const psize = $('imgToPdfPageSize').value;
    const ori   = $('imgToPdfOrientation').value;
    for (const item of S.imgToPdfFiles) {
      let img;
      if (item.png) {
        // Embed PNGs losslessly, transparency intact
        img = await doc.embedPng(new Uint8Array(await item.file.arrayBuffer()));
      } else {
        // Everything else goes through a canvas, so phone photos keep their EXIF
        // orientation and WebP, AVIF and GIF files become JPGs pdf-lib can embed
        const cv = document.createElement('canvas');
        const sz = IK.fitSize(item.imgEl.naturalWidth, item.imgEl.naturalHeight, null);     // a 48 megapixel photo is over the canvas limit on iPhones
        cv.width=sz.width; cv.height=sz.height;
        const cx = cv.getContext('2d');
        cx.fillStyle='#ffffff'; cx.fillRect(0,0,cv.width,cv.height);
        cx.drawImage(item.imgEl,0,0,cv.width,cv.height);
        img = await doc.embedJpg(dataUrlToBytes(cv.toDataURL('image/jpeg',0.95)));
      }
      const iw=item.imgEl.naturalWidth, ih=item.imgEl.naturalHeight;
      let pw,ph;
      if (psize==='fit') { pw=iw; ph=ih; }
      else { [pw,ph]=(sizes[psize]||sizes.A4); if(ori==='landscape')[pw,ph]=[ph,pw]; }
      const page=doc.addPage([pw,ph]);
      const sc=Math.min(pw/iw,ph/ih);
      page.drawImage(img,{x:(pw-iw*sc)/2,y:(ph-ih*sc)/2,width:iw*sc,height:ih*sc});
    }
    dlBytes(await doc.save(),'images.pdf');
    toast(`Put ${plural(S.imgToPdfFiles.length, 'image')} into one PDF. ${lookFor('images.pdf')}`,'success',6000);
  } catch(e){ console.error(e); toast(friendlyError(e,'turn these images into a PDF'),'error'); }
  finally { loading(false); }
});

/* ── PAGE GRID (pages tool) ── */
let sortable = null;
async function renderGrid() {
  const pages = S.toolPages['pages']; if (!pages?.length) return;
  const grid = $('pageGrid'); grid.innerHTML = '';
  loading(true,'Rendering thumbnails…');
  try {
    for (let i=0;i<pages.length;i++) {
      const {canvas} = await renderPageToCanvas(pages[i], CFG.THUMB_SCALE);
      const thumb = document.createElement('div');
      thumb.className = 'page-thumb'+(S.selectedPgs.has(i)?' selected':'');
      thumb.dataset.idx = i;
      canvas.style.cssText='width:100%;height:auto;display:block';
      const lbl = document.createElement('div');
      lbl.className='page-thumb-label'; lbl.textContent=`Page ${i+1}`;
      const chk = document.createElement('div');
      chk.className='page-thumb-select';
      chk.innerHTML='<i class="fa-solid fa-check" style="font-size:.6rem"></i>';
      thumb.append(canvas,lbl,chk);
      if (pages[i].rotation) {
        const rb=document.createElement('div');
        rb.className='page-rotation-badge'; rb.textContent=`${pages[i].rotation}°`;
        thumb.appendChild(rb);
      }
      thumb.addEventListener('click',()=>{
        const idx=+thumb.dataset.idx;
        if(S.selectedPgs.has(idx)){S.selectedPgs.delete(idx);thumb.classList.remove('selected');}
        else{S.selectedPgs.add(idx);thumb.classList.add('selected');}
        updateGridBtns();
      });
      grid.appendChild(thumb);
    }
    if(sortable) sortable.destroy();
    sortable=Sortable.create(grid,{animation:150,ghostClass:'sortable-ghost',onEnd(ev){
      const p=S.toolPages['pages'];
      const m=p.splice(ev.oldIndex,1)[0]; p.splice(ev.newIndex,0,m);
      grid.querySelectorAll('.page-thumb').forEach((el,i)=>{el.dataset.idx=i;el.querySelector('.page-thumb-label').textContent=`Page ${i+1}`;});
      S.selectedPgs.clear();
      // Update preview to show new page order
      const newCur = Math.min(S.curPage, p.length);
      previewMain(newCur);
      toast(`Page order changed. ${nextDownload()}`,'info');
    }});
  } finally { loading(false); }
  updateGridBtns();
}
function updateGridBtns(){const h=S.selectedPgs.size>0;$('deleteSelectedBtn').disabled=!h;$('rotateLeftBtn').disabled=!h;$('rotateRightBtn').disabled=!h;}
$('selectAllBtn').addEventListener('click',()=>{const p=S.toolPages['pages']||[];p.forEach((_,i)=>S.selectedPgs.add(i));document.querySelectorAll('.page-thumb').forEach(t=>t.classList.add('selected'));updateGridBtns();});
$('deselectAllBtn').addEventListener('click',()=>{S.selectedPgs.clear();document.querySelectorAll('.page-thumb').forEach(t=>t.classList.remove('selected'));updateGridBtns();});
$('deleteSelectedBtn').addEventListener('click',async()=>{
  const p=S.toolPages['pages']||[];
  if(!S.selectedPgs.size)return;
  if(S.selectedPgs.size>=p.length){toast(p.length===1?'This is the only page, and a PDF needs at least one.':'A PDF needs at least one page. Unselect the pages you want to keep, then delete the rest.','error',7000);return;}
  // Delete straight away and offer Undo, rather than a blocking "Are you sure?"
  const removed=[...S.selectedPgs].sort((a,b)=>a-b).map(i=>[i,p[i]]);
  [...removed].reverse().forEach(([i])=>p.splice(i,1));
  S.selectedPgs.clear();
  await renderGrid();
  if(S.activeTool==='pages') previewMain(Math.min(S.curPage,p.length));
  const n=removed.length;
  toast(`Deleted ${n} ${n===1?'page':'pages'}.`,'success',4500,{label:'Undo',run:async()=>{
    removed.forEach(([i,pg])=>p.splice(i,0,pg));
    await renderGrid();
    if(S.activeTool==='pages') previewMain(S.curPage);
    toast(`${n===1?'Page':'Pages'} restored.`,'success',2500);
  }});
});
async function rotateSel(deg){
  const p=S.toolPages['pages']||[]; if(!S.selectedPgs.size)return;
  const n=S.selectedPgs.size;
  S.selectedPgs.forEach(i=>{p[i].rotation=(p[i].rotation+deg+360)%360;});
  S.selectedPgs.clear();
  await renderGrid();
  if(S.activeTool==='pages') previewMain(S.curPage);
  toast(`Rotated ${plural(n, 'page')}. ${nextDownload()}`,'success');
}
$('rotateLeftBtn').addEventListener('click',()=>rotateSel(-90));
$('rotateRightBtn').addEventListener('click',()=>rotateSel(90));

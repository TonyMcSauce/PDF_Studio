'use strict';
/* PDF Studio · Find a tool: filters the home screen as you type.
   Matches the start of words in each tool's name, description and the everyday words below, so
   "word" finds PDF to Word but not Password. Shares $, show, hide and plural from core.js. */

// Words people use for a job that the card itself does not say
const FINDER_WORDS = {
  merge: 'combine join together add append one single file',
  split: 'extract separate divide cut take out range save pages',
  compress: 'shrink reduce smaller size optimise optimize lighter mb kb too big large',
  imagestopdf: 'picture jpeg heic webp scan convert photos combine',
  pages: 'organise sort move order rearrange remove turn rotate delete',
  croppdf: 'cut margins trim whitespace area resize',
  txttopdf: 'text notepad convert paste write create',
  annotate: 'markup comment pen pencil highlighter underline circle note write',
  text: 'write fill form type date name fields',
  image: 'picture photo logo stamp insert jpg jpeg png',
  watermark: 'stamp draft confidential logo copyright',
  pagenumbers: 'numbering count footer header paginate',
  redact: 'hide censor blackout remove cover private confidential',
  signature: 'signature esign autograph initials contract',
  security: 'password encrypt lock secure protection safe',
  unlock: 'password decrypt unlocked open locked restrictions protected',
  pdftoword: 'doc docx convert microsoft office editable document',
  pdftoexcel: 'xls xlsx csv spreadsheet table convert microsoft office',
  pdftopptx: 'ppt pptx slides presentation convert microsoft office',
  heic: 'heif jpeg iphone picture image convert apple',
  convertimg: 'jpeg heic heif avif picture photo change format',
  resizeimg: 'reduce smaller size dimensions pixels picture image jpg jpeg png kb mb',
  cleanimg: 'metadata exif gps privacy hidden data picture image private',
  pdftoimages: 'jpeg picture photo export extract convert png',
  rotateimg: 'turn flip sideways upright picture photo',
  cropimg: 'trim square cut picture photo instagram shape',
};
const FINDER_WORKSPACE = 'edit pdf editor change text correct fix typo replace rewrite workspace';
const FINDER_SKIP = new Set(['a', 'an', 'the', 'to', 'into', 'my', 'of', 'in', 'on', 'from', 'for', 'and', 'or', 'how', 'do', 'i', 'can', 'make', 'file', 'files', 'tool']);

const finderTokens = s => String(s).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/\be-(?=\w)/g, 'e').split(/[^a-z0-9]+/).filter(Boolean);

(function () {
  const input = $('toolSearch'), box = $('tools');
  const groups = [...box.querySelectorAll('.tool-group')];
  const cards = [...box.querySelectorAll('.tool-card')].map(el => {
    const title = el.querySelector('.card-title').firstChild.textContent;
    const tool = el.dataset.tool, about = el.querySelector('.card-desc').textContent;
    const isPhoto = !!el.closest('.g-photo') && tool !== 'pdftoimages';
    return { el, title, words: finderTokens(`${title} ${about} ${FINDER_WORDS[tool] || ''} ${isPhoto ? 'photos' : 'pdf'}`) };
  });
  const workspace = { el: $('finderWorkspace'), title: 'Edit PDF', words: finderTokens(FINDER_WORKSPACE) };
  let first = null, sayTimer = 0;

  // Every word typed has to start a word of the tool. A trailing s is forgiven, so "signatures" finds Sign.
  const fits = (words, asked) => asked.every(t => words.some(w => w.startsWith(t) || (t.length > 3 && t.endsWith('s') && w.startsWith(t.slice(0, -1)))));

  function filter() {
    const typed = input.value.trim(), all = finderTokens(typed);
    const useful = all.filter(t => !FINDER_SKIP.has(t)), asked = useful.length ? useful : all;
    const active = typed !== '';
    const match = item => !active || (asked.length > 0 && fits(item.words, asked));
    if (active) box.classList.add('is-settled');                    // no entrance animation while filtering, nor after it
    box.classList.toggle('is-finding', active);
    // "pdf" alone is every tool, so it should not single out the workspace
    const offerWs = active && asked.some(t => t !== 'pdf') && match(workspace);
    workspace.el.classList.toggle('hidden', !offerWs);
    const found = cards.filter(c => { const ok = match(c); c.el.classList.toggle('hidden', !ok); return ok; });
    groups.forEach(g => g.classList.toggle('hidden', !g.querySelector('.tool-card:not(.hidden)')));

    const hits = [...(offerWs ? [workspace] : []), ...found];
    first?.el.classList.remove('is-first');
    first = active ? hits[0] || null : null;
    first?.el.classList.add('is-first');
    $('finderClear').classList.toggle('hidden', !input.value);
    $('finderNone').classList.toggle('hidden', hits.length > 0);
    $('finderNoneTitle').textContent = hits.length ? '' : `Nothing matches “${typed.length > 40 ? typed.slice(0, 40) + '…' : typed}”.`;
    $('finderCount').textContent = active && hits.length ? `${plural(hits.length, 'match', 'matches')}` : '';
    // Said once typing pauses, so a screen reader is not interrupted at every letter
    clearTimeout(sayTimer);
    sayTimer = setTimeout(() => {
      $('finderLive').textContent = !active ? '' : !hits.length ? 'No tools match. Try another word, or clear the search.'
        : `${plural(hits.length, 'tool')} found. Press Enter to open ${first.title}.`;
    }, 600);
  }
  function clear(focus) {
    if (input.value) { input.value = ''; filter(); }
    if (focus) input.focus({ preventScroll: true });
  }

  input.addEventListener('input', filter);
  input.addEventListener('keydown', e => {
    if (e.isComposing) return;
    if (e.key === 'Escape' && input.value) { e.preventDefault(); clear(true); }
    if (e.key === 'Enter' && first) { e.preventDefault(); input.blur(); first.el.click(); }
  });
  $('finderClear').addEventListener('click', () => clear(true));
  $('finderReset').addEventListener('click', () => clear(true));
  workspace.el.addEventListener('click', () => $('openWorkspace').click());

  // Leaving for a tool, or tapping the logo, puts every tool back, ready for the next visit
  new MutationObserver(() => { if ($('homeScreen').classList.contains('hidden')) clear(false); })
    .observe($('homeScreen'), { attributes: true, attributeFilter: ['class'] });
  $('goHome').addEventListener('click', () => clear(false));
  if (input.value) filter();                                         // the browser restored what was typed after a reload
})();

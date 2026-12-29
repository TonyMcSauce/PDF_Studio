'use strict';
/* PDF Studio · What's new: one small picture card near the top of the home screen after an update.
   It never opens by itself over anything, and either of its buttons puts it away for good.
   With every release, add an entry at the top: the numbers match js/version.js. Shares $ and showEditor from core.js.
     title, line   the headline and one line under it
     art           a drawing from NEWS_ART
     go, button    the tool the main button opens, and the button's words
     more          short extra lines, shown behind "2 more things" */
const NEWS_KEY = 'pdfstudio-seen';
const NEWS_MOST = 4;                                  // things shown at once, however long someone was away
const NEWS = [
  { v: 35, title: 'Menus that feel at home', art: 'menu', go: 'edit', button: 'Open Edit PDF',
    line: 'Lists now open in the app’s own style, with every font shown in its own letters.',
    more: ['On your phone, menus and questions rise from the bottom. Pull one down to close it.', 'Before any work is lost, the app asks you clearly and offers to download it first.'] },
  { v: 34, title: 'Everything within thumb reach', art: 'dock', go: 'edit', button: 'Open Edit PDF',
    line: 'On your phone, Edit PDF now has a bar at the bottom. Tap it or pull it up, and your page stays in view.',
    more: ['Pages is new there, so you can move through a long PDF on your phone.', 'Sign with a photo, and the shadow of your hand or phone is cleared away too.'] },
  { v: 33, title: 'Pick up where you left off', art: 'keep', go: 'edit', button: 'Open Edit PDF',
    line: 'Not finished? Edit PDF can now keep your file and every change in this browser, until you choose to forget it.',
    more: ['Sign with a photo of your signature. The paper is cleared away for you.', 'Edit PDF can add a watermark and page numbers too.'] },
  { v: 32, title: 'A tidier way in', art: 'open', go: 'edit', button: 'Open Edit PDF',
    line: 'The icon on the Choose PDF button in Edit PDF is now the right size.',
    more: [] },
  { v: 31, title: 'Safer redaction, steadier taps', art: 'mark', go: 'edit', button: 'Open Edit PDF',
    line: 'Hidden copies of the words you black out now leave the file too, and every box lands where you draw it.',
    more: ['With Redact on, one finger draws and two fingers scroll.', 'PDFs that do not allow changes now tell you so, and open in Unlock with one tap.'] },
  { v: 30, title: 'Tables, one tap at a time', art: 'cells', go: 'edit', button: 'Open Edit PDF',
    line: 'Tap a cell to change it, step to the next one, and turn a whole row yellow with one button.',
    more: ['Empty cells can be filled in too.'] },
  { v: 29, title: 'Tables that match your PDF', art: 'table', go: 'pdftoword', button: 'Open PDF to Word',
    line: 'Every word in its own column in Word and Excel, and big tables are ready much sooner.',
    more: ['Sideways pages come out upright in Word, Excel and PowerPoint.', 'You can check for updates yourself, at the bottom of this page.'] },
  { v: 28, title: 'Every file, by its full name', art: 'names', go: 'merge', button: 'Open Merge',
    line: 'Long names now show in full, so you can always tell which file is which.',
    more: ['When something goes wrong, the message tells you what to do next.', 'Less to read on every screen, so the next step stands out.'] },
  { v: 27, title: 'Your next step, always in reach', art: 'reach', go: 'signature', button: 'Open Sign',
    line: 'On phones, the main button now stays at the bottom of the screen while you work.',
    more: ['The app opens right away, even on a weak signal.', 'PDFs that arrive without their usual label now open too.'] },
];

// Drawn with the app's own paper, ink and proof red. The colours come from .news-art in style.css.
const NEWS_ART = {
  menu: { box: '20 8 112 92', draw: `<rect class="n-back" x="42" y="14" width="66" height="78" rx="8" transform="rotate(5 75 53)"/>
    <rect class="n-paper" x="40" y="12" width="66" height="84" rx="9"/>
    <path class="n-ink" d="M50 26h34M50 40h40M50 82h30"/>
    <rect class="n-red" x="40" y="52" width="66" height="19"/>
    <path class="n-ink" d="M88 61l4 4 7-8"/>` },
  dock: { box: '20 8 112 92', draw: `<rect class="n-back" x="42" y="16" width="66" height="78" rx="8" transform="rotate(6 75 55)"/>
    <rect class="n-paper" x="40" y="12" width="66" height="84" rx="9"/>
    <path class="n-ink" d="M50 26h34M50 36h44M50 46h28"/>
    <path class="n-red" d="M40 64h66v23a9 9 0 0 1-9 9H49a9 9 0 0 1-9-9z"/>` },
  keep: { box: '20 8 112 92', draw: `<rect class="n-back" x="38" y="16" width="86" height="78" rx="3" transform="rotate(5 81 55)"/>
    <rect class="n-paper" x="24" y="14" width="92" height="82" rx="3"/>
    <path class="n-red" d="M90 12h15v30l-7.5-7L90 42z"/>
    <path class="n-ink" d="M34 30h44M34 41h48M34 52h66"/><path class="n-mark" d="M34 63h38"/>
    <path class="n-sign" d="M36 84c5-9 9-11 11-5s-3 10 2 7 6-11 10-9-1 9 4 7 4-5 7-4"/>` },
  open: { box: '20 8 112 92', draw: `<rect class="n-back" x="38" y="16" width="86" height="78" rx="3" transform="rotate(5 81 55)"/>
    <rect class="n-paper" x="24" y="14" width="92" height="82" rx="3"/>
    <path class="n-ink" d="M50 28h40M42 40h56M48 51h44"/>
    <rect class="n-red" x="42" y="65" width="56" height="17" rx="3"/>` },
  mark: { box: '20 8 112 92', draw: `<rect class="n-back" x="38" y="16" width="86" height="78" rx="3" transform="rotate(5 81 55)"/>
    <rect class="n-paper" x="24" y="14" width="92" height="82" rx="3"/>
    <path class="n-ink" d="M34 28h50M34 40h70M34 76h64M34 87h40"/><path class="n-mark" d="M34 64h22"/>
    <rect class="n-red" x="33" y="48" width="58" height="9" rx="2"/><rect class="n-red" x="62" y="60" width="42" height="9" rx="2"/>` },
  cells: { box: '20 8 112 92', draw: `<rect class="n-back" x="38" y="16" width="86" height="78" rx="3" transform="rotate(5 81 55)"/>
    <rect class="n-paper" x="24" y="14" width="92" height="82" rx="3"/>
    <path class="n-rule" d="M32 35h76M32 55h76M32 75h76M58 22v66M84 22v66"/>
    <path class="n-mark" d="M37 45h15M63 45h14M89 45h13"/><path class="n-ink" d="M37 28h14M63 28h15M89 28h12M37 65h13M89 65h13M37 83h12M63 83h15M89 83h11"/>
    <rect class="n-red" x="58" y="55" width="26" height="20" rx="2"/>` },
  table: { box: '20 8 112 92', draw: `<rect class="n-back" x="38" y="16" width="86" height="78" rx="3" transform="rotate(5 81 55)"/>
    <rect class="n-paper" x="24" y="14" width="92" height="82" rx="3"/>
    <rect class="n-red" x="32" y="23" width="76" height="12" rx="2"/>
    <path class="n-rule" d="M32 49h76M32 63h76M32 77h76M58 35v52M84 35v52"/>
    <path class="n-ink" d="M37 42h14M63 42h15M89 42h12M37 70h15M63 70h12M89 70h14M37 83h12M63 83h15M89 83h11"/><path class="n-mark" d="M37 56h15M63 56h14M89 56h13"/>` },
  names: { box: '20 8 112 92', draw: `<rect class="n-back" x="38" y="16" width="86" height="78" rx="3" transform="rotate(5 81 55)"/>
    <rect class="n-paper" x="24" y="14" width="92" height="82" rx="3"/>
    <rect class="n-red" x="34" y="25" width="13" height="16" rx="2"/><path class="n-ink" d="M54 28h50M54 37h38"/>
    <path class="n-rule" d="M34 50h72"/>
    <rect class="n-teal" x="34" y="59" width="13" height="16" rx="2"/><path class="n-ink" d="M54 60h50M54 69h50"/><path class="n-mark" d="M54 79h24"/>` },
  reach: { box: '26 2 112 106', draw: `<rect class="n-back" x="48" y="10" width="52" height="92" rx="9" transform="rotate(5 74 56)"/>
    <rect class="n-paper" x="42" y="8" width="54" height="94" rx="9"/>
    <path class="n-ink" d="M52 24h34M52 33h26"/><path class="n-mark" d="M52 42h30"/><path class="n-ink" d="M52 51h22"/>
    <path class="n-sign" d="M52 70c5-9 9-11 11-5s-3 10 2 7 6-11 10-9-1 9 4 7 4-5 7-4"/>
    <rect class="n-red" x="49" y="81" width="40" height="13" rx="3"/>
    <path class="n-reach" d="M126 104c0-13-8-18-22-17m6-6-7 6 7 6"/>` },
};

/* What this person has not seen yet, newest first. A missing, damaged or future number shows only the latest release. */
function newsFor(seen, current = self.APP_VERSION, releases = NEWS) {
  const out = releases.filter(r => r.v <= current).sort((a, b) => b.v - a.v);
  const last = /^\d+$/.test(seen ?? '') ? Number(seen) : NaN;
  const fresh = last <= current ? out.filter(r => r.v > last) : out.slice(0, 1);
  if (!fresh.length) return null;
  const [lead, ...older] = fresh;
  return { lead, more: [...lead.more, ...older.flatMap(r => [`${r.title}. ${r.line}`, ...r.more])].slice(0, NEWS_MOST - 1) };
}

(function () {
  const card = $('newsCard');
  const markSeen = () => { try { localStorage.setItem(NEWS_KEY, String(self.APP_VERSION)); } catch (_) {} };
  let seen;
  try { seen = localStorage.getItem(NEWS_KEY); } catch (_) { return; }          // it could never be put away, so leave it out
  // On a first visit everything is new. The service worker is only in charge on later visits.
  if (seen === null && !navigator.serviceWorker?.controller) { markSeen(); return; }
  const news = newsFor(seen);
  if (!news) return;

  const { lead, more } = news;
  const art = NEWS_ART[lead.art];
  card.querySelector('.news-art').innerHTML = `<svg viewBox="${art.box}">${art.draw}</svg>`;
  $('newsTitle').textContent = lead.title;
  card.querySelector('.news-line').textContent = lead.line;
  $('newsGo').firstChild.textContent = `${lead.button} `;
  const extra = card.querySelector('.news-more');
  extra.hidden = !more.length;
  extra.querySelector('summary').textContent = more.length === 1 ? '1 more thing' : `${more.length} more things`;
  extra.querySelector('ul').replaceChildren(...more.map(text => Object.assign(document.createElement('li'), { textContent: text })));
  card.classList.remove('hidden');

  const putAway = () => { markSeen(); card.classList.add('hidden'); };
  $('newsGo').addEventListener('click', () => { putAway(); if (lead.go === 'edit') wsOpen(); else showEditor(lead.go); });
  $('newsOk').addEventListener('click', () => { putAway(); document.querySelector('.btn-hero').focus({ preventScroll: true }); });
})();

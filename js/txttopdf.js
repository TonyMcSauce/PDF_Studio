'use strict';
/* PDF Studio · TXT to PDF
   Turns typed, pasted or opened plain text into a PDF with real, selectable text
   (standard Helvetica). Runs on this device.
   Shares globals (S, $, toast, loading, okSize, dlBytes, IK) from core.js and imagekit.js. */

/* Breaks text into lines no wider than maxWidth. measure(str) gives a width.
   Blank lines stay, tabs become four spaces, and a word too long for a line is cut into pieces that fit. */
function wrapPlainText(text, measure, maxWidth) {
  const lines = [];
  const paragraphs = String(text).replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n');
  for (const para of paragraphs) {
    if (!para.trim()) { lines.push(''); continue; }
    let line = null;
    for (const word of para.split(' ')) {
      const candidate = line === null ? word : line + ' ' + word;
      if (measure(candidate) <= maxWidth) { line = candidate; continue; }
      if (line !== null) lines.push(line);
      // The word does not fit on the current line. Cut it into pieces that do, measuring each character once.
      let rest = word;
      while (rest) {
        let n = 0, w = 0;
        while (n < rest.length) { const cw = measure(rest[n]); if (n > 0 && w + cw > maxWidth) break; w += cw; n++; }
        if (n === rest.length && measure(rest) <= maxWidth) break;           // what is left fits on one line
        while (n > 1 && measure(rest.slice(0, n)) > maxWidth) n--;           // kerning can make a piece slightly wider
        lines.push(rest.slice(0, n)); rest = rest.slice(n);
      }
      line = rest === '' ? null : rest;
    }
    if (line !== null) lines.push(line);
  }
  return lines;
}

/* Reads a text file's bytes: UTF-16 with a byte order mark, UTF-8 (with or without one), else Windows-1252 */
function decodeText(bytes) {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }          // also drops a UTF-8 byte order mark
  catch (_) { return new TextDecoder('windows-1252').decode(bytes); }
}

/* opts: { size: 'a4' | 'letter', fontSize: number, margin: number }  (points)
   Resolves { bytes, pages, replaced }: replaced counts characters Helvetica cannot draw, shown as "?". */
async function buildTextPdf(text, opts) {
  const { PDFDocument, StandardFonts, rgb } = PDFLib;
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const [pw, ph] = opts.size === 'letter' ? [612, 792] : [595.28, 841.89];
  const { fontSize, margin } = opts;

  const known = new Map();
  let replaced = 0;
  const drawable = str => Array.from(str.replace(/\r\n?/g, '\n').replace(/\t/g, '    ')).map(ch => {
    if (ch === '\n') return ch;
    if (!known.has(ch)) { try { font.encodeText(ch); known.set(ch, true); } catch { known.set(ch, false); } }
    if (known.get(ch)) return ch;
    replaced++; return '?';
  }).join('');

  // A form feed starts a new page; one at the very end does not add an empty page
  const sections = String(text).replace(/^\uFEFF/, '').split('\f');
  while (sections.length > 1 && !sections[sections.length - 1].trim()) sections.pop();

  const lineHeight = fontSize * 1.3;
  const perPage = Math.max(1, Math.floor((ph - 2 * margin) / lineHeight));
  let pages = 0;
  for (const section of sections) {
    const lines = wrapPlainText(drawable(section), s => font.widthOfTextAtSize(s, fontSize), pw - 2 * margin);
    const count = Math.max(1, Math.ceil(lines.length / perPage));
    for (let p = 0; p < count; p++) {
      const page = doc.addPage([pw, ph]);
      lines.slice(p * perPage, (p + 1) * perPage).forEach((line, i) => {
        if (line) page.drawText(line, { x: margin, y: ph - margin - fontSize - i * lineHeight, size: fontSize, font, color: rgb(0, 0, 0) });
      });
    }
    pages += count;
  }
  return { bytes: await doc.save(), pages, replaced };
}

/* ── Panel ── */
const TX = { name: '', saved: '' };              // saved: the text as it was opened or last made into a PDF
const txRefresh = () => { $('txtBtn').disabled = !$('txtInput').value.trim(); };
$('txtInput').addEventListener('input', () => { if (!$('txtInput').value.trim()) TX.name = ''; txRefresh(); });

$('txtFileInput').addEventListener('change', async e => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file || !okSize(file)) return;
  try {
    $('txtInput').value = decodeText(new Uint8Array(await file.arrayBuffer()));
    TX.name = IK.baseName(file.name); TX.saved = $('txtInput').value;
    txRefresh();
  } catch (err) { console.warn(err); toast(`${file.name} could not be read as text. Please choose a .txt file, or paste your text instead.`, 'error', 7000); }
});

$('txtBtn').addEventListener('click', async () => {
  const text = $('txtInput').value;
  if (!text.trim()) return;
  const opts = {
    size: $('txtSize').value,
    fontSize: Math.min(24, Math.max(8, +$('txtFontSize').value || 12)),
    margin: +$('txtMargin').value || 54,
  };
  loading(true, 'Creating PDF…');
  try {
    const { bytes, pages, replaced } = await buildTextPdf(text, opts);
    dlBytes(bytes, `${TX.name || 'text'}.pdf`); TX.saved = text;
    const made = `Created a PDF with ${plural(pages, 'page')}. ${lookFor(`${TX.name || 'text'}.pdf`)}`;
    toast(replaced ? `${made} ${replaced} character${replaced === 1 ? '' : 's'} could not be drawn and ${replaced === 1 ? 'was' : 'were'} shown as "?".` : made,
          replaced ? 'info' : 'success', replaced ? 9000 : 6000);
  } catch (e) { console.error(e); toast(friendlyError(e, 'create the PDF'), 'error'); }
  finally { loading(false); }
});

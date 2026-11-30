'use strict';
/* PDF Studio · TXT to PDF
   Turns typed, pasted or opened plain text into a PDF with real, selectable text
   (standard Helvetica). Runs on this device.
   Shares globals (S, $, toast, loading, okSize, dlBytes, IK) from core.js and imagekit.js. */

/* Breaks text into lines no wider than maxWidth. measure(str) gives a width.
   Blank lines stay, tabs become four spaces, and a word too long for a line is cut into pieces that fit. */
function wrapText(text, measure, maxWidth) {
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
  const clean = Array.from(String(text).replace(/^﻿/, '').replace(/\r\n?/g, '\n').replace(/\t/g, '    ')).map(ch => {
    if (ch === '\n') return ch;
    if (!known.has(ch)) { try { font.encodeText(ch); known.set(ch, true); } catch { known.set(ch, false); } }
    if (known.get(ch)) return ch;
    replaced++; return '?';
  }).join('');

  const lines = wrapText(clean, s => font.widthOfTextAtSize(s, fontSize), pw - 2 * margin);
  const lineHeight = fontSize * 1.3;
  const perPage = Math.max(1, Math.floor((ph - 2 * margin) / lineHeight));
  const pages = Math.max(1, Math.ceil(lines.length / perPage));
  for (let p = 0; p < pages; p++) {
    const page = doc.addPage([pw, ph]);
    lines.slice(p * perPage, (p + 1) * perPage).forEach((line, i) => {
      if (line) page.drawText(line, { x: margin, y: ph - margin - fontSize - i * lineHeight, size: fontSize, font, color: rgb(0, 0, 0) });
    });
  }
  return { bytes: await doc.save(), pages, replaced };
}

/* ── Panel ── */
const TX = { name: '' };
const txRefresh = () => { $('txtBtn').disabled = !$('txtInput').value.trim(); };
$('txtInput').addEventListener('input', txRefresh);

$('txtFileInput').addEventListener('change', async e => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file || !okSize(file)) return;
  try {
    $('txtInput').value = await file.text();
    TX.name = IK.baseName(file.name);
    txRefresh();
  } catch (err) { console.warn(err); toast('That file could not be read as text.', 'error'); }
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
    dlBytes(bytes, `${TX.name || 'text'}.pdf`);
    const made = `Created ${pages} page${pages === 1 ? '' : 's'}.`;
    toast(replaced ? `${made} ${replaced} character${replaced === 1 ? '' : 's'} could not be drawn and ${replaced === 1 ? 'was' : 'were'} shown as "?".` : made,
          replaced ? 'info' : 'success', replaced ? 7000 : 4500);
  } catch (e) { console.error(e); toast(`Could not create the PDF: ${e.message}`, 'error'); }
  finally { loading(false); }
});

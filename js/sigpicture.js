'use strict';
/* PDF Studio · A picture of a signature, ready to sign with
   Someone who signed a sheet of paper can use a photo or scan of it instead of drawing. The paper is cleared away so
   only the ink lands on the page. Used by the Sign tool and by Sign in Edit PDF. Nothing leaves this device.
   Shares IK from imagekit.js and $, okSize, toast, friendlyError, userErr from core.js. */

const SIGPIC_READ = 2000;          // the signature may be a small part of the photo, so it is read at this size (long edge, pixels)
const SIGPIC_EDGE = 1200;          // and kept at this size once the empty paper is trimmed off

// Keeps the ink and makes the paper see-through. Paper in a photo is grey, tinted and darker towards one side, so every
// spot is compared with the paper around it and not with white. Resolves a canvas, or null when there is no ink.
function sigCutOut(cv) {
  const w = cv.width, h = cv.height, img = cv.getContext('2d').getImageData(0, 0, w, h), d = img.data, n = w * h;
  const lum = new Float32Array(n);
  for (let i = 0; i < n; i++) lum[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];

  // How bright the paper is, square by square: the bright end of each square, which strokes do not reach
  const cell = Math.max(12, Math.round(Math.max(w, h) / 24)), gw = Math.ceil(w / cell), gh = Math.ceil(h / cell), raw = new Float32Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
    const v = [];
    for (let y = gy * cell; y < Math.min(h, (gy + 1) * cell); y += 2) for (let x = gx * cell; x < Math.min(w, (gx + 1) * cell); x += 2) v.push(lum[y * w + x]);
    v.sort((a, b) => a - b); raw[gy * gw + gx] = v[Math.floor(v.length * 0.85)];
  }
  const paper = raw.map((_, i) => {
    const cx = i % gw, cy = (i - cx) / gw; let sum = 0, k = 0;
    for (let y = Math.max(0, cy - 1); y <= Math.min(gh - 1, cy + 1); y++) for (let x = Math.max(0, cx - 1); x <= Math.min(gw - 1, cx + 1); x++) { sum += raw[y * gw + x]; k++; }
    return sum / k;
  });
  const dark = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    const fy = Math.min(gh - 1, Math.max(0, y / cell - 0.5)), y0 = Math.floor(fy), y1 = Math.min(gh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(gw - 1, Math.max(0, x / cell - 0.5)), x0 = Math.floor(fx), x1 = Math.min(gw - 1, x0 + 1), tx = fx - x0;
      const p = (paper[y0 * gw + x0] * (1 - tx) + paper[y0 * gw + x1] * tx) * (1 - ty) + (paper[y1 * gw + x0] * (1 - tx) + paper[y1 * gw + x1] * tx) * ty;
      dark[y * w + x] = p > 8 ? (p - lum[y * w + x]) / p : 0;
    }
  }
  // A faint pen and a bold one need different limits, so the ink itself sets them
  const strong = Array.from(dark.filter(v => v > 0.14)).sort((a, b) => a - b);
  if (strong.length < 12) return null;
  const full = Math.min(0.5, Math.max(0.2, strong[Math.floor(strong.length * 0.7)] * 0.75)), none = Math.max(0.08, full * 0.4);
  const alpha = dark.map(v => Math.min(1, Math.max(0, (v - none) / (full - none))));

  // Dust and paper grain are specks far smaller than the strokes: they go, dots over letters stay
  const group = new Int32Array(n), sizes = [0], stack = [];
  for (let s = 0; s < n; s++) {
    if (alpha[s] <= 0.1 || group[s]) continue;
    const id = sizes.length; let size = 0; group[s] = id; stack.push(s);
    while (stack.length) {
      const i = stack.pop(), x = i % w; size++;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < n && !group[j] && alpha[j] > 0.1) { group[j] = id; stack.push(j); }
    }
    sizes.push(size);
  }
  // A photo often shows the desk around the sheet. Squares much darker than the paper that reach the picture's border are desk,
  // and whatever is joined to them is not ink.
  const sheet = Float32Array.from(raw).sort()[Math.floor(raw.length * 0.95)], desk = new Uint8Array(raw.length), todo = [];
  const look = (x, y) => { const c = y * gw + x; if (x >= 0 && y >= 0 && x < gw && y < gh && !desk[c] && raw[c] < sheet * 0.5) { desk[c] = 1; todo.push(c); } };
  for (let x = 0; x < gw; x++) { look(x, 0); look(x, gh - 1); }
  for (let y = 0; y < gh; y++) { look(0, y); look(gw - 1, y); }
  while (todo.length) { const c = todo.pop(), x = c % gw, y = (c - x) / gw; look(x - 1, y); look(x + 1, y); look(x, y - 1); look(x, y + 1); }
  for (let i = 0; i < n; i++) if (group[i] && desk[Math.floor(Math.floor(i / w) / cell) * gw + Math.floor((i % w) / cell)]) sizes[group[i]] = 0;

  const least = Math.max(6, sizes.reduce((a, b) => Math.max(a, b), 0) * 0.003), ink = [0, 0, 0]; let k = 0, covered = 0;
  for (let i = 0; i < n; i++) {
    if (sizes[group[i]] < least) alpha[i] = 0;
    if (alpha[i] > 0.1) covered++;
    if (alpha[i] >= 0.95) { ink[0] += d[i * 4]; ink[1] += d[i * 4 + 1]; ink[2] += d[i * 4 + 2]; k++; }
  }
  if (!k || covered > n * 0.4) return null;                            // a signature is mostly empty: this is grain, or light ink on a dark sheet
  for (let i = 0; i < n; i++) {
    const a = alpha[i];
    if (a < 0.95) { d[i * 4] = ink[0] / k; d[i * 4 + 1] = ink[1] / k; d[i * 4 + 2] = ink[2] / k; }       // edges take the ink's colour, so no pale rim of paper is left
    d[i * 4 + 3] = Math.round(a * 255);
  }
  const out = document.createElement('canvas'); out.width = w; out.height = h;
  out.getContext('2d').putImageData(img, 0, 0);
  return out;
}

// Trims the empty space around the ink. Null when there is nothing on the canvas.
function sigTrim(cv) {
  const w = cv.width, h = cv.height, d = cv.getContext('2d').getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < x0) return null;
  const pad = 8; x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
  const out = document.createElement('canvas'); out.width = x1 - x0 + 1; out.height = y1 - y0 + 1;
  out.getContext('2d').drawImage(cv, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

async function sigReadPicture(file) {
  const kind = await IK.sniff(file);
  if (!kind) throw userErr(`${file.name} is not a picture. Please choose a photo, such as a JPG or PNG.`);
  const pic = await IK.decode(file, kind);
  try {
    const k = Math.min(1, SIGPIC_READ / Math.max(pic.width, pic.height));
    const whole = IK.toCanvas(pic, Math.max(1, Math.round(pic.width * k)), Math.max(1, Math.round(pic.height * k)));
    const d = whole.getContext('2d').getImageData(0, 0, whole.width, whole.height).data;
    let open = 0; for (let i = 3; i < d.length; i += 4) if (d[i] < 128) open++;
    // Mostly see-through already: someone cut it out before. Rounded corners alone do not count, and are read as paper.
    const ready = open > d.length / 12;
    return { whole, ready, cut: ready ? whole : sigCutOut(open ? IK.toCanvas({ src: whole, width: whole.width, height: whole.height }, whole.width, whole.height, '#fff') : whole) };
  } finally { IK.release(pic); }
}

/* The Draw and Use a picture tabs, with the picture's preview. root holds [data-sig-tab] buttons, [data-sig-pane] panes,
   a [data-sig-file] input, a [data-sig-shown] preview and a [data-sig-paper] tick box. changed() runs whenever the answer
   to picture() or mode may be different. */
function sigTabs(root, changed) {
  const q = s => root.querySelector(s), input = q('[data-sig-file]'), box = q('[data-sig-shown]'), paper = q('[data-sig-paper]');
  let pic = null, run = 0;
  const me = {
    mode: 'draw', busy: false,                                         // busy: a picture is still being opened
    picture() {
      const cv = pic && sigTrim(paper.checked ? pic.cut || pic.whole : pic.whole); if (!cv) return null;
      const k = SIGPIC_EDGE / Math.max(cv.width, cv.height);
      return k < 1 ? IK.toCanvas({ src: cv, width: cv.width, height: cv.height }, Math.max(1, Math.round(cv.width * k)), Math.max(1, Math.round(cv.height * k))) : cv;
    },
    clear() { run++; me.busy = false; pic = null; paper.checked = true; render(); },
    show(mode) {
      me.mode = mode;
      root.querySelectorAll('[data-sig-tab]').forEach(b => { b.classList.toggle('active', b.dataset.sigTab === mode); b.setAttribute('aria-pressed', String(b.dataset.sigTab === mode)); });
      root.querySelectorAll('[data-sig-pane]').forEach(p => p.classList.toggle('hidden', p.dataset.sigPane !== mode));
      changed();
    },
  };
  function render() {
    const cv = me.picture();
    box.replaceChildren(); box.classList.toggle('hidden', !cv);
    if (cv) box.appendChild(Object.assign(new Image(), { src: cv.toDataURL('image/png'), alt: 'Your signature as it will appear' }));
    paper.closest('label').classList.toggle('hidden', !pic || pic.ready || !pic.cut);
    q('[data-sig-choose] span').textContent = me.busy ? 'Opening the picture…' : pic ? 'Choose another picture' : 'Choose a picture';
  }
  root.querySelectorAll('[data-sig-tab]').forEach(b => b.addEventListener('click', () => { if (me.mode !== b.dataset.sigTab) me.show(b.dataset.sigTab); }));
  q('[data-sig-choose]').addEventListener('click', () => input.click());
  paper.addEventListener('change', () => { render(); changed(); });
  input.addEventListener('change', async () => {
    const file = input.files[0]; input.value = '';
    if (!file || !okSize(file)) return;
    const mine = ++run; me.busy = true; render();
    try {
      const next = await sigReadPicture(file);
      if (mine !== run) return;                                        // another picture was chosen, or the box was closed
      me.busy = false; pic = next; paper.checked = !!next.cut; render(); changed();
      if (!next.cut) toast('We could not tell the ink from the paper, so the whole picture is used. A photo in good light, with a dark pen, works best.', 'info', 7000);
    } catch (e) { if (mine === run) { me.busy = false; render(); toast(friendlyError(e, 'open this picture'), 'error'); } }
  });
  return me;
}

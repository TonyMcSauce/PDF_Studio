'use strict';
/* PDF Studio · The one way to talk to the conversion server.
   The server runs on Render's free tier, which sleeps after about 15 minutes without requests
   and takes 30 to 60 seconds to wake. Every server tool calls srvRequest, so they all wake the
   server the same way, say honestly what is happening while people wait, can be cancelled,
   and end with a clear message instead of a spinner that never stops.
   Shares CFG, $, loading, userErr and mkTimeout from core.js. */

const SRV = {
  awakeUntil: 0,          // until when we trust the server to be awake (it answered recently)
  waking: null,           // a wake already in progress, shared by everyone who needs it
};
const SRV_AWAKE_MS = 10 * 60 * 1000;     // Render sleeps after ~15 minutes idle; trust 10 to be safe
const SRV_WAKE_MS  = 90 * 1000;          // a cold start rarely takes over a minute; give up after 90 s

const srvSleep = ms => new Promise(r => setTimeout(r, ms));
const srvIsAwake = () => Date.now() < SRV.awakeUntil;
const srvMarkAwake = () => { SRV.awakeUntil = Date.now() + SRV_AWAKE_MS; };
const srvMarkAsleep = () => { SRV.awakeUntil = 0; };

/* An error that ends a request. retry: true means trying again later may well work. */
const srvErr = (msg, retry = true) => Object.assign(userErr(msg), { retry });
const SRV_UNREACHABLE = 'Could not reach the conversion server. Check your connection, then try again in a minute.';
const SRV_WONT_WAKE   = `The conversion server didn't wake up in time. It may be restarting, so please try again in a few minutes.`;
const SRV_OFFLINE     = `You're offline. Connect to the internet, then try again. Tools that run on your device still work offline.`;

class SrvCancelled extends Error {
  constructor() { super('Cancelled. Nothing was changed.'); this.name = 'SrvCancelled'; this.friendly = true; }
}

/* A signal that fires on the person's Cancel or after ms, whichever comes first */
function srvSignal(cancel, ms) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(new DOMException('Timed out', 'TimeoutError')), ms);
  const stop = () => ctrl.abort(new SrvCancelled());
  if (cancel) { if (cancel.aborted) stop(); else cancel.addEventListener('abort', stop, { once: true }); }
  return { signal: ctrl.signal, done: () => { clearTimeout(t); cancel?.removeEventListener('abort', stop); } };
}
/* Resolves never, rejects with SrvCancelled when cancel fires: lets one caller stop waiting on a shared wake */
const srvUntilCancelled = cancel => new Promise((_, rej) => {
  if (!cancel) return;
  if (cancel.aborted) rej(new SrvCancelled());
  else cancel.addEventListener('abort', () => rej(new SrvCancelled()), { once: true });
});

/* Wake the server and resolve once it answers. A sleeping Render service holds the connection
   open until it is up, so one long ping usually does it. A quick refusal means the network is
   the problem, so that is retried only a few times. */
function srvWake(cancel) {
  if (srvIsAwake()) return Promise.resolve();
  if (navigator.onLine === false) return Promise.reject(srvErr(SRV_OFFLINE));
  if (!SRV.waking) {
    SRV.waking = (async () => {
      const start = Date.now();
      let refused = 0;
      while (Date.now() - start < SRV_WAKE_MS) {
        try {
          const res = await fetch(`${CFG.SERVER_URL}/ping`, { mode: 'cors', cache: 'no-store', signal: mkTimeout(SRV_WAKE_MS - (Date.now() - start)) });
          if (res.ok) { srvMarkAwake(); return; }
          await srvSleep(3000);                       // 502 or 503 while it starts up: ask again shortly
        } catch (e) {
          if (e && e.name === 'TimeoutError') break;
          if (++refused >= 3) throw srvErr(SRV_UNREACHABLE);
          await srvSleep(2000);
        }
      }
      throw srvErr(SRV_WONT_WAKE);
    })().finally(() => { SRV.waking = null; });
  }
  return Promise.race([SRV.waking, srvUntilCancelled(cancel)]);
}

/* Started when a server tool is opened, so the server is often awake before anyone presses a button */
function srvWarmUp() { srvWake().catch(() => {}); }

/* ── The waiting screen ── */
const SRV_HINT = {
  waking: 'It rests when nobody has used it for a while. Waking it can take up to a minute, and then it stays quick while you work.',
  retrying: 'The converter was still starting up, so we are sending your file once more.',
  working: 'Your file is kept only while it is being worked on, and deleted as soon as the result is back.',
  slow: 'Bigger files take longer. You can keep waiting, or cancel and try a smaller file.',
};
function srvFmtTime(s) { return s < 60 ? `${s}s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }

/* Shows what the request is doing, a timer and a Cancel button, then puts back whatever the
   overlay showed before (the workspace keeps its own "Building PDF…" around a server step). */
function srvWaitScreen(working, ctrl) {
  const overlay = $('loadingOverlay');
  const before = overlay.classList.contains('hidden') ? null : $('loadingText').textContent;
  const started = Date.now();
  let stage = 'working', stageAt = started;
  const draw = () => {
    const now = Date.now(), s = Math.floor((now - started) / 1000);
    const title = stage === 'waking' ? 'Waking up the converter…' : working;
    const hint = stage === 'working' && now - stageAt > 20000 ? SRV_HINT.slow : SRV_HINT[stage];
    loading(true, title, { hint, time: s >= 2 ? srvFmtTime(s) : '', onCancel: () => ctrl.abort() });
  };
  draw();
  const tick = setInterval(draw, 1000);
  return {
    stage(next) { if (next !== stage) { stage = next; stageAt = Date.now(); draw(); } },
    close() { clearInterval(tick); if (before === null) loading(false); else loading(true, before); },
  };
}

/* Sends one request and resolves the server's JSON reply ({ ok: true, ... }).
   path: the route; form: a function that builds the FormData (called again for a retry);
   working: what to tell the person while it runs; timeoutMs: when to stop waiting.
   Throws SrvCancelled when the person cancels, and userErr (with retry) for everything else. */
async function srvRequest({ path, form, working, timeoutMs = 120000 }) {
  const ctrl = new AbortController();
  const screen = srvWaitScreen(working, ctrl);
  const send = async () => {
    const { signal, done } = srvSignal(ctrl.signal, timeoutMs);
    try {
      const res = await fetch(`${CFG.SERVER_URL}${path}`, { method: 'POST', body: form(), mode: 'cors', signal });
      const raw = await res.text();
      try { return JSON.parse(raw.trim()); }      // the server sends heartbeat spaces before the JSON
      catch (_) { console.warn('Server reply', res.status, raw.slice(0, 200)); return 'page'; }   // an error page while it starts up
    } catch (e) {
      if (ctrl.signal.aborted) throw new SrvCancelled();
      if (e && e.name === 'TimeoutError')
        throw srvErr('This is taking much longer than usual, so we stopped waiting. Please try again, or try a smaller file.');
      return 'dropped';                           // the connection dropped: worth one more try
    } finally { done(); }
  };
  try {
    if (navigator.onLine === false) throw srvErr(SRV_OFFLINE);
    if (!srvIsAwake()) { screen.stage('waking'); await srvWake(ctrl.signal); screen.stage('working'); }
    let json = await send();
    if (typeof json === 'string') {               // it was asleep after all, or restarting: wake it, then try once more
      srvMarkAsleep();
      screen.stage('waking'); await srvWake(ctrl.signal);
      screen.stage('retrying');
      json = await send();
      if (json === 'page') throw srvErr('The conversion server is still starting up. Please try again in a minute.');
      if (json === 'dropped') throw srvErr(SRV_UNREACHABLE);
    }
    srvMarkAwake();
    if (!json.ok) throw srvErr(json.error || 'The server could not finish this file.', json.retry === true);
    return json;
  } finally { screen.close(); }
}

/* base64 from the server's JSON → bytes */
function srvBytes(b64) {
  const bin = atob(b64), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/* Tells the person how a server request ended badly: a quiet note for Cancel, and a
   Try again button when trying again could help. Returns the message shown. */
function srvReportFailure(e, action, tryAgain) {
  if (e instanceof SrvCancelled) { toast(e.message, 'info', 3000); return e.message; }
  console.warn(e);                                // expected failures (wrong password, server asleep) are not bugs
  const msg = friendlyError(e, action);
  toast(msg, 'error', 7000, e && e.retry && tryAgain ? { label: 'Try again', run: tryAgain } : null);
  return msg;
}

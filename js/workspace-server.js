'use strict';
/* PDF Studio · Edit PDF workspace: calls to the conversion server
   Everything that talks to the server for the workspace lives here, so the rest of the workspace
   never deals with waking, retrying or parsing. Shares CFG and mkTimeout from core.js.
   Every global starts with ws or Ws so it cannot clash with another script. */

class WsServerError extends Error {
  // code is 'unreachable' (could not get an answer) or 'server' (the server answered with an error)
  constructor(code, message) { super(message); this.name = 'WsServerError'; this.code = code; }
}

const WS_ASLEEP = 'Could not reach the conversion server. It may be waking up, so please try again in a minute.';

// One request with one wake-and-retry. Resolves the parsed reply or throws WsServerError.
async function wsServerPost(route, bytes, name, fields, timeoutMs) {
  const attempt = async () => {
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: 'application/pdf' }), name);
    Object.entries(fields || {}).forEach(([k, v]) => form.append(k, typeof v === 'string' ? v : JSON.stringify(v)));
    try {
      const res = await fetch(`${CFG.SERVER_URL}${route}`, { method: 'POST', body: form, mode: 'cors', signal: mkTimeout(timeoutMs) });
      return JSON.parse((await res.text()).trim());          // the server sends heartbeat spaces before the JSON
    } catch (_) { return null; }                             // offline, timed out, still starting, or an error page
  };
  let json = await attempt();
  if (!json) {                                               // Render's free tier sleeps: wake it, then try once more
    try { await fetch(`${CFG.SERVER_URL}/ping`, { method: 'GET', mode: 'cors', signal: mkTimeout(60000) }); }
    catch (_) { await new Promise(r => setTimeout(r, 4000)); }
    json = await attempt();
  }
  if (!json) throw new WsServerError('unreachable', WS_ASLEEP);
  if (!json.ok) throw new WsServerError('server', json.error || 'The server could not do this.');
  return json;
}

// Every text line of the document: { pages: [{ pageIndex, width, height, rotation, lines: [...] }] }
async function wsServerLines(bytes, name) {
  return (await wsServerPost('/edit-pdf/lines', bytes, name, {}, 90000)).result;
}

// Applies text edits, then redactions. Resolves { bytes: Uint8Array, report: [...] }.
async function wsServerApply(bytes, name, edits, redactions) {
  const json = await wsServerPost('/edit-pdf/apply', bytes, name, { edits: JSON.stringify(edits), redactions: JSON.stringify(redactions) }, 180000);
  const bin = atob(json.data), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return { bytes: out, report: json.report || [] };
}

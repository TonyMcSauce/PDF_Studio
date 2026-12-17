'use strict';
/* PDF Studio · Edit PDF workspace: calls to the conversion server
   Everything that talks to the server for the workspace lives here, so the rest of the workspace
   never deals with waking, retrying or parsing. Shares srvRequest from server-client.js.
   Every global starts with ws or Ws so it cannot clash with another script. */

class WsServerError extends Error {
  // code is 'unreachable' (could not get an answer) or 'server' (the server answered with an error)
  constructor(code, message) { super(message); this.name = 'WsServerError'; this.code = code; }
}

// One request through the shared server client (server-client.js), which wakes the server, shows
// the waiting screen with Cancel, and retries once. Resolves the parsed reply or throws
// WsServerError; a Cancel comes through as SrvCancelled so the workspace can simply stop.
async function wsServerPost(route, bytes, name, fields, timeoutMs, working) {
  try {
    return await srvRequest({
      path: route, working, timeoutMs,
      form: () => {
        const form = new FormData();
        form.append('file', new Blob([bytes], { type: 'application/pdf' }), name);
        Object.entries(fields || {}).forEach(([k, v]) => form.append(k, typeof v === 'string' ? v : JSON.stringify(v)));
        return form;
      },
    });
  } catch (e) {
    if (e instanceof SrvCancelled) throw e;
    throw new WsServerError(e.retry ? 'unreachable' : 'server', friendlyError(e, 'reach the conversion server'));
  }
}

// Every text line of the document: { pages: [{ pageIndex, width, height, rotation, lines: [...] }] }
async function wsServerLines(bytes, name) {
  return (await wsServerPost('/edit-pdf/lines', bytes, name, {}, 90000, 'Finding the text on every page…')).result;
}

// Applies text edits, then redactions. Resolves { bytes: Uint8Array, report: [...] }.
async function wsServerApply(bytes, name, edits, redactions) {
  const json = await wsServerPost('/edit-pdf/apply', bytes, name, { edits: JSON.stringify(edits), redactions: JSON.stringify(redactions) }, 180000, 'Applying your text edits and redactions…');
  return { bytes: srvBytes(json.data), report: json.report || [] };
}

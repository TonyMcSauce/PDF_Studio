# Edit Text in the Workspace: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an Edit text tool to the Edit PDF workspace that changes existing text through the server, plus true server redaction with an on-device fallback, all inside the one Download.

**Architecture:** A new file `js/workspace-server.js` owns every call to the server (wake, retry, parse). `js/workspace.js` gains a `textedit` item kind (stage 1, applied before redactions and added items), the tool UI, and an extended export that sends the original file, text edits and redactions to the server in one request, then draws the remaining on-device items on the returned PDF with the existing second pass. Everything about fonts and removal is decided by the server and reported back.

**Tech Stack:** Plain JS, PDF.js 3.11, pdf-lib 1.17, Playwright (`tests/smoke.spec.js`) with the server mocked at `https://pdf-studio-server-1.onrender.com`.

**Spec:** `docs/superpowers/specs/2026-11-30-edit-pdf-workspace-design.md` (sections "Workspace", "Export order", "Edit Text", "Privacy labelling"). Depends on the server plan `/home/user/pdf-studio-server/docs/superpowers/plans/2026-11-30-edit-text-server.md`, whose Task 6 defines the routes `POST /edit-pdf/lines` and `POST /edit-pdf/apply`. Do not start before those are live on the server, except Tasks 1 to 4 which are fully mocked.

## Global Constraints

- Server steps are labelled with the teal "Server" badge; Add text, Image, Sign and Mark up say "On this device" (spec).
- The first time Edit text is used on a document, a one-time notice says this mode works on our server, the file travels over HTTPS and is deleted straight after, and asks to continue (spec). Nothing is uploaded before the person agrees.
- Download order: one server request with text edits and redactions; then on-device items drawn on the returned PDF as real text and images. Pages are never flattened when the server redacts (spec).
- If the server is unreachable at Download: stop with a clear message and a Retry; a second button, "Download without the server steps", lists what would be left out (text edits) and what falls back (redactions flatten on the device) (spec).
- If the report lists edits that could not be applied, the dialog lists them with two choices: go back and shorten, or download without them (spec).
- Only lines the server marks `editable: true` can be edited; the others show why (rotated page, vertical text, right to left).
- Share globals: every new global starts with `ws`, `WS` or `WS_`. The "no duplicate global names" test must stay green.
- The existing tools and the phase 1 behaviour must not change; the full suite (136 tests today) stays green after every task.
- Copy: no em dashes. Use "the server", not "the cloud".

## Review Focus

1. Server asleep or offline during line detection or at Download: edits and typed text are never lost, and the person can retry or download without server steps.
2. A line edited, then the same page also has a redaction and an added text box: all three appear correctly in the downloaded file, and the old words are not extractable.
3. Typing a replacement the server cannot fit or whose letters the font lacks: the report appears before the file is saved and states the font actually used.
4. Undo, redo and Remove for a text edit restore the original line on screen and in the Changes list, including when the person is on another page.
5. Window resize, page change and loading another PDF while the notice, a line lookup or a server request is pending: no stale lines on the wrong page, no request from a closed document.

## File Structure

- Create `js/workspace-server.js`: server calls only.
- Modify `js/workspace.js`: `textedit` kind, tool, export, dialogs wiring (this file is about 840 lines; keep new UI code for the tool in it, put anything that is server or report specific in the new file).
- Modify `index.html`: Edit text tool button, notice dialog, report area in the download dialog, script tag, privacy copy.
- Modify `style.css`: `.ws-*` additions only.
- Modify `sw.js`: precache `./js/workspace-server.js`, bump `CACHE` to the next `pdfstudio-vN`.
- Modify `tests/smoke.spec.js`, `README.md`.

## Task 1: Server client

**Files:** Create `js/workspace-server.js`; modify `index.html` (script tag after `workspace.js`), `sw.js`; test in `tests/smoke.spec.js`.

**Interfaces:**
- Produces: `class WsServerError extends Error` with `code` in `"unreachable" | "server"`; `wsServerLines(bytes: Uint8Array, name: string): Promise<{pages: Array}>` (shape from the server plan, Task 2); `wsServerApply(bytes: Uint8Array, name: string, edits: Array, redactions: Array): Promise<{bytes: Uint8Array, report: Array}>`.

- [ ] **Step 1: Write failing tests** (mock with the existing `mockServer`; add a fixture for the routes): `server client returns lines`, `server client wakes a sleeping server and retries once` (first request aborted, `/ping` answered, second request answered), `server client throws unreachable after two failed attempts` (`error.code === "unreachable"`), `server client throws a server error with the server's message when ok is false` (`code === "server"`, message copied), `server client ignores the heartbeat spaces before the JSON`.
- [ ] **Step 2:** Run with `-g "server client"`. Expect FAIL.
- [ ] **Step 3: Implement** both functions with the attempt, ping, retry-once pattern already used by `unlockPdf` in `js/server.js` (timeouts 90 s for lines, 180 s for apply, `mkTimeout`); decode the base64 `data` into a `Uint8Array`.
- [ ] **Step 4:** Run, then the full suite. Expect PASS. Commit `feat: workspace server client`.

## Task 2: Text edit items, stage and Changes list

**Files:** Modify `js/workspace.js`, `style.css`; tests.

**Interfaces:**
- Produces: item `{kind: "textedit", page, lineId, x, y, w, h, orig, text, origin: [pt, pt], size, color, fontName, bold, italic, label, meta}` (x, y, w, h are fractions of the page; origin and size are in PDF points as the server sent them); `wsStage("textedit") === 1`; Changes list group "1 Text edits" before "2 Redactions"; `wsEditJobs(): {edits: Array, redactions: Array}` building the exact server input from `WS.items`; `WS.bytes: Uint8Array` set in `wsLoad`.

- [ ] **Step 1: Write failing tests**: `a text edit appears first in the changes list and can be removed and undone`, `wsEditJobs builds edits and redactions in the server's shape` (assert fields `id`, `page`, `bbox` in points, `origin`, `newText`, `size`, `color`, `bold`, `italic`, `font`), `a text edit counts in the Download badge`, `loading another PDF forgets text edits and line detection`.
- [ ] **Step 2:** Run `-g "text edit"`. Expect FAIL.
- [ ] **Step 3: Implement** `wsStage`, the Changes grouping (`names` map gains `1: "Text edits"`), `wsEditJobs` (convert fractions to points with `WS.vp` at the time of the edit, kept on the item so resize cannot change it), and `WS.bytes` and `WS.lineCache = {}`, reset in `wsLoad`.
- [ ] **Step 4:** Run, then the full suite. Expect PASS. Commit `feat: text edit items in the workspace`.

## Task 3: Notice and line detection

**Files:** Modify `index.html`, `js/workspace.js`, `style.css`; tests.

**Interfaces:**
- Consumes: `wsServerLines`.
- Produces: `#wsNotice` dialog (ids `wsNoticeGo`, `wsNoticeCancel`; reuses the modal focus trap and focus return from phase 1); `WS.serverOk: boolean` (per loaded document); `wsEnsureLines(): Promise<boolean>` (true when lines for the whole document are in `WS.lineCache`); tool button `data-ws-tool="edit"` labelled "Edit text" with the Server badge, placed after Select.

- [ ] **Step 1: Write failing tests**: `Edit text asks once before anything is uploaded` (no request to `/edit-pdf/lines` until Continue; second use on the same document does not ask again), `declining the notice leaves the tool on Select and uploads nothing`, `lines are fetched once for the whole document and cached`, `server down during line detection shows a message with Retry and loses nothing`, `loading another PDF closes the notice and ignores a late answer`.
- [ ] **Step 2:** Run `-g "Edit text"`. Expect FAIL.
- [ ] **Step 3: Implement.** Selecting the tool calls `wsEnsureLines`; guard every `await` with the document identity (the same `WS.pages[0].pdfJsDoc !== doc` pattern used for stale thumbnails). Notice copy: "Edit text works on our server. Your PDF travels over HTTPS and is deleted as soon as the answer is back. Everything else in the workspace stays on this device." Buttons "Continue" and "Not now".
- [ ] **Step 4:** Run, then the full suite. Expect PASS. Commit `feat: Edit text notice and line detection`.

## Task 4: Edit a line in place

**Files:** Modify `js/workspace.js`, `style.css`; tests.

**Interfaces:**
- Consumes: `WS.lineCache`, `wsAdd`, `wsUpdate`, `wsRemove`, `wsResolveStyle`, `wsFamilyFor` (preview font).
- Produces: `wsLineHotspots(): void` draws a clickable box over each editable line of the current page while the tool is on (class `ws-line`, `data-line-id`), non-editable lines get class `ws-line off` and a title with the reason; clicking a hotspot creates (or selects) the `textedit` item and makes it editable in place with the line's font family, size and colour; the original line is hidden in the preview by a cover filled with the sampled page background (use the canvas pixels around the line); `wsMayNotFit(it): boolean` measures the typed text in the browser against the room to the next line item to the right and shows "May not fit. The server will tell you at Download." (advice only).

- [ ] **Step 1: Write failing tests**: `hovering shows editable lines and greys out rotated and vertical ones`, `clicking a line makes it editable with the page's font size and colour` (computed style), `typing changes the label in the changes list and one undo step per edit`, `emptying a line is allowed and means remove it`, `Escape leaves the line unchanged and adds no change`, `a long replacement shows the may-not-fit warning`, `editing the same line twice updates one change, not two`, `undo restores the original line on screen`.
- [ ] **Step 2:** Run `-g "text edit line"`. Expect FAIL.
- [ ] **Step 3: Implement** reusing the phase 1 text box pattern (`wsMakeTextSpan`, commit on blur, merge typed updates). Commit-on-blur must keep the existing rule that clicking the style panel does not lose text. The inspector for a `textedit` item shows the original font name, the size, and the note "Fonts: the server keeps the page's font when it can, otherwise a close match, and tells you at Download."
- [ ] **Step 4:** Run, then the full suite. Expect PASS. Commit `feat: edit text lines in place`.

## Task 5: Download with server steps and the report

**Files:** Modify `js/workspace.js`, `index.html`, `style.css`; tests.

**Interfaces:**
- Consumes: `wsEditJobs`, `wsServerApply`, existing `wsExport` second pass.
- Produces: `wsExport` returns `{bytes, report}` and applies items in order: server request (text edits and redactions together) when either exists, then on-device items on the returned PDF; the Download dialog shows steps 1 Text edits (Server badge), 2 Redactions (Server badge), 3 Added items (On this device); `wsShowReport(report): Promise<"go" | "back" | "skip">` lists each skipped or shrunk edit and the font used; failure panel with Retry and "Download without the server steps".

- [ ] **Step 1: Write failing tests** with a mocked `/edit-pdf/apply` that returns a real small PDF built in the test: `download with a text edit sends the file, the edit and the redactions in one request`, `added text and images are drawn on the returned PDF as real items` (pdf-lib parse: text present, image present), `the report lists substituted fonts and shrunk edits before saving`, `a skipped edit offers Go back and Download without them`, `go back keeps every change`, `server unreachable shows Retry and Download without the server steps with the list of what is left out`, `download without the server steps still redacts on the device by flattening and says so`, `nothing is uploaded when there are no text edits or redactions`, `the downloaded file name ends with -edited.pdf`.
- [ ] **Step 2:** Run `-g "download with"`. Expect FAIL (several).
- [ ] **Step 3: Implement** by extending `wsExport` and `wsOpenDialog`; keep the phase 1 path for documents with no server steps byte-for-byte unchanged (existing tests must pass untouched). The fallback path reuses the phase 1 flatten code.
- [ ] **Step 4:** Run, then the full suite. Expect PASS. Commit `feat: Download with server steps and report`.

## Task 6: Redaction through the server

**Files:** Modify `js/workspace.js` (help text for Redact, dialog copy); tests.

- [ ] **Step 1: Write failing tests**: `redaction in the workspace goes to the server and the page stays selectable` (mock returns a PDF with text; export has text on the redacted page), `redact needs no notice but the download dialog says it uses the server`, `help text for Redact no longer says pages become pictures`.
- [ ] **Step 2:** Run `-g "redaction in the workspace"`. Expect FAIL.
- [ ] **Step 3: Implement.** `WS_HELP.redact` and the step description change; the first Download that includes a redaction shows the same one-time notice as Task 3 (reuse `WS.serverOk`).
- [ ] **Step 4:** Run, then the full suite. Expect PASS. Commit `feat: server redaction in the workspace`.

## Task 7: Copy, docs and a real server check

**Files:** Modify `index.html` (privacy strip names the Edit text tool), `README.md`, `sw.js`, tests.

- [ ] **Step 1:** Update the privacy strip so "Uses our conversion server" lists Edit text and Redact in the workspace; update the README workspace section (Edit text, server label, report, fallback) and the keyboard table if anything changed. Run the "nothing contacts a third party" test and the duplicate-name test.
- [ ] **Step 2:** Run the server locally (`PORT=38417 node server.js` in the server repo), then run one Playwright test, `edit text round trip against the real server`, that forwards `https://pdf-studio-server-1.onrender.com/**` requests to `http://localhost:38417/**` with `route.fetch`, edits a line, downloads, and asserts the old words are not extractable and the new words are. Mark it `test.skip(!process.env.SERVER_E2E)` so CI without Python stays green; run it here with `SERVER_E2E=1`.
- [ ] **Step 3:** Run the full suite. Expect all PASS. Commit `docs: Edit text in the workspace`. Merge to `main` only after the owner approves and the server branch is already live.

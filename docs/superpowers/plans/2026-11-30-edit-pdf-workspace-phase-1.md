# Edit PDF Workspace, Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A new "Edit PDF" workspace where Add text, Image, Sign, Mark up and Redact all work on one document, with one Changes list, undo and redo, and one Download.

**Architecture:** A third screen (`#workspaceScreen`) beside Home and the Editor, driven by one new file, `js/workspace.js`. State is model-first: placed items are plain data per page (positions as fractions of the page), the screen is drawn from that data, and export converts the data into the overlay objects the existing `buildPdf` already understands. Existing tools are not touched except two small hooks in `showHome`.

**Tech Stack:** Plain JavaScript (no build), PDF.js 3.11 (render, text positions), pdf-lib 1.17 (via existing `buildPdf`), Playwright tests in `tests/smoke.spec.js`.

**Spec:** `docs/superpowers/specs/2026-11-30-edit-pdf-workspace-design.md` (phase 1 only). Visual reference: `docs/superpowers/mockups/edit-pdf-workspace.html`.

## Global Constraints

- No build step, no new files in `vendor/`, CSP unchanged. Everything on this screen runs on the device. No server calls in phase 1.
- Every global in `js/workspace.js` starts with `ws`, `WS` or `WS_` so it cannot clash with another script (the "no two scripts define the same global name" test must stay green). Add `'use strict';` at the top.
- The existing tools, their markup and tests are unchanged. `.tool-card` count stays at 26; the workspace entry is a separate element (`#openWorkspace`).
- Placed positions are stored as fractions of the page (0 to 1). Text size is stored in PDF points. Page view size is `getViewport({scale:1})` of the page (includes the page's own rotation), the same convention the existing tools use.
- Text box geometry (the same numbers on screen and in export): padding `WS_PAD_X = 3` pt, `WS_PAD_Y = 2` pt, line height `WS_LINE = 1.25`. On screen, lengths are `calc(N * var(--ws-pt))` where `--ws-pt` is CSS pixels per PDF point for the shown page.
- Fonts offered: `Same as page`, `Arial`, `Times New Roman`, `Courier New`. Export maps them through the existing `stdFontName`.
- Copy: professional and warm; no em dashes. Server badge is not used in phase 1; tool help shows an "On this device" badge.
- Test command: `cd /home/user/PDF_Studio/tests && CHROME_PATH=/opt/pw-browsers/chromium npx playwright test --trace off`. Work on branch `claude/loving-brown-qhu48k`; commit after every task. Update `sw.js` (add the new files, bump `CACHE` to `pdfstudio-v13` once) and the README in the task that creates the files.

## Review Focus

- Pages with their own rotation (`/Rotate 90`): placed items must land where they were drawn after export (Task 7).
- Documents whose pages differ in size: positions are fractions, so each page must export in its own size (Task 7).
- Non-Latin text typed into Add text (for example "Ж"): export must still show it (Task 7).
- Long documents: opening a 60 page PDF must not render every thumbnail at once (Task 1).
- Undo and redo coherence: a new change clears redo; deleting a selected item deselects it; items survive page changes; loading a new PDF resets everything (Task 2).

---

### Task 1: Shell, loading and pages

**Files:**
- Modify: `index.html` (home featured card `#openWorkspace` after the hero and before `#tools`; `#workspaceScreen` after `#editorScreen`; script tag after `txttopdf.js`), `style.css` (all rules prefixed `.ws-`), `js/core.js` (`showHome` also hides `#workspaceScreen` and calls `wsExit()` when defined), `sw.js`, `README.md`
- Create: `js/workspace.js`
- Test: `tests/smoke.spec.js`

**Interfaces:**
- Produces globals in `js/workspace.js`:
  - `WS` state object: `{ pages: Desc[], cur: number, tool: string, items: WsItem[], undo: Cmd[], redo: Cmd[], seq: number, selId: number|null }` where `Desc = { pdfJsDoc, pageNum, rotation: 0, overlays: [] }`.
  - `wsOpen(): void`, `wsExit(): void`, `wsLoad(file: File): Promise<void>`, `wsGoto(index: number): Promise<void>`.
- Element ids: `openWorkspace`, `workspaceScreen`, `wsDrop` (empty state with file chooser), `wsFileInput`, `wsTools` (buttons with `data-ws-tool` of `select`, `text`, `image`, `redact`, `sign`, `mark`, each `aria-pressed`), `wsThumbs`, `wsStage`, `wsPageCanvas`, `wsLayer` (positioned exactly over the canvas), `wsInspector`, `wsChanges`, `wsFileName`, `wsUndo`, `wsRedo`, `wsDownload`.
- Page drawing: `renderPageToCanvas({...desc, overlays: []}, scale)`; canvas CSS width is `min(stage width, 760)`; `--ws-pt` is set on `#wsStage` to `cssWidth / viewport.width`. Thumbnails render lazily (only when scrolled into view, through `IntersectionObserver`) at scale 0.2.
- Loading a PDF: same approach as `wirePdfUpload` (PDF.js document, one descriptor per page). A locked PDF shows the toast "This PDF is locked. Use Unlock PDF first." and nothing loads. Files over `CFG.MAX_MB` are refused through `okSize`.

- [ ] **Step 1: Write failing tests**
  - `workspace opens from the home page and returns home`: click `#openWorkspace`, `#workspaceScreen` visible and `#homeScreen` hidden, `#homeBtn` visible; click `#homeBtn`, home visible again.
  - `workspace loads a PDF and shows its pages`: `setInputFiles('#wsFileInput', makePdf('ws', 3))`; `#wsPageCanvas` visible; `#wsThumbs .ws-thumb` has count 3; `#wsFileName` contains `ws.pdf`; click the second thumb, `#wsPageCanvas` redraws and `aria-current` moves to it.
  - `workspace thumbnails render lazily`: a 60 page PDF opens, and after load fewer than 25 thumbnails have a drawn canvas (`.ws-thumb canvas[data-drawn]`).
  - `workspace refuses a locked PDF`: `tests/fixtures/locked.pdf`, toast contains `locked`, `#wsDrop` still visible.
  - `existing home is unchanged`: `.tool-card` count is still 26.
- [ ] **Step 2: Run** `-g "workspace"`. Expected: FAIL (`#openWorkspace` missing).
- [ ] **Step 3: Implement** the markup, styles (tokens from the existing theme variables, layout and sizes from the mockup, responsive rules from the mockup), the loader, thumbnails, page drawing, tool strip toggling (tools do nothing yet), `wsOpen`/`wsExit`, and the `showHome` hook. Add `./js/workspace.js` to `sw.js` and bump the cache name. Add a README row (tool list gets "Edit PDF workspace, new" under a "Workspace" heading, "Your device") and update the privacy sentence.
- [ ] **Step 4: Run the full suite.** Expected: all green, including the duplicate-names test.
- [ ] **Step 5: Commit** `git add -A && git commit -m "feat: Edit PDF workspace shell"`

### Task 2: Items, changes, undo and redo

**Files:** Modify `js/workspace.js`, `style.css`; test in `tests/smoke.spec.js`.

**Interfaces:**
- Consumes: Task 1 state and ids.
- Produces:
  - `WsItem = { id, kind: 'text'|'image'|'sign'|'redact'|'mark', page, x, y, w, h, text?, spec?, ref?, src?, label }` (fractions for x, y, w, h; `spec` is `{font,size,color,bold,italic}` with `'match'` allowed for font, size and colour; `ref` is `{font,size,color}` captured when placed).
  - `wsAdd(item: Omit<WsItem,'id'>): number` (returns the id), `wsRemove(id: number): void`, `wsUpdate(id: number, patch: Partial<WsItem>, label?: string): void`, `wsUndo(): void`, `wsRedo(): void`, `wsItemsOf(page: number): WsItem[]`. Each of add, remove and update is one command on `WS.undo`; a new command clears `WS.redo`.
  - `wsStage(kind): 2 | 3` (redact is 2, everything else 3).
  - Changes panel (`#wsChanges`): grouped by stage with headings "2 Redactions" and "3 Added items", each row has the label, the page, optional style note, and a remove button (`data-ws-rm`). `#wsDownload` shows the count in `.ws-count` and is disabled at zero. Thumbs show a count flag per page.
  - Selecting: clicking a row or an item sets `WS.selId`; removing the selected item sets it to null.

- [ ] **Step 1: Write failing tests** (drive through `page.evaluate` using the globals):
  - `add, undo and redo a change`: `wsAdd` a redact item on page 0; `wsItemsOf(0).length` is 1 and `#wsChanges` lists "Redaction"; `wsUndo()` gives 0 and the list shows the empty message; `wsRedo()` gives 1 again.
  - `a new change clears redo`: add, undo, add another; `WS.redo.length` is 0.
  - `removing the selected item clears the selection`: select then `wsRemove`; `WS.selId` is null.
  - `changes are grouped by the order they apply`: add one redact and one text; headings appear in the order 2 then 3.
  - `thumbnails show per page counts`: items on page 0 and 2 show flags `1` and `2` on those thumbs.
  - `loading another PDF resets everything`: after `wsLoad` of a second file, items, undo and redo are empty.
  - `workspace download is disabled with no changes`.
- [ ] **Step 2: Run** `-g "workspace"`. Expected: FAIL (`wsAdd` is not a function).
- [ ] **Step 3: Implement** the model, commands, panel rendering, selection, and the undo and redo buttons.
- [ ] **Step 4: Run the full suite.** Expected: green.
- [ ] **Step 5: Commit** `git commit -am "feat: workspace changes, undo and redo"`

### Task 3: Placed items, move and resize

**Files:** Modify `js/workspace.js`, `style.css`; test in `tests/smoke.spec.js`.

**Interfaces:**
- Consumes: Task 2 model.
- Produces: `wsRenderLayer(): void` (draws the current page's items from `WS.items` into `#wsLayer` as `.ws-obj` elements with `data-id`), a round move handle `.ws-grip` on every item (button, `aria-label` "Move <what>. Drag, or use the arrow keys."), a square `.ws-rz` resize handle on images and signatures. Dragging updates the element live and commits one `wsUpdate` on pointer up (so one undo step per move). Arrow keys on the focused handle move by 4 CSS pixels, 16 with Shift, one undo step per key press group. Positions clamp so an item stays inside the page. Delete or Backspace removes the selected item (not while typing in a text box).

- [ ] **Step 1: Write failing tests** (items added with `wsAdd`):
  - `dragging the handle moves an item and is one undo step`: drag `.ws-grip` by about (120, 80) px; the item's x and y change by about `120/pageWidth` and `80/pageHeight` (within 0.01); `wsUndo()` restores the first position.
  - `arrow keys nudge a focused handle`: ArrowRight moves x by `4/pageWidth`; Shift+ArrowDown moves y by `16/pageHeight`.
  - `items cannot leave the page`: drag far outside; x and y end between 0 and `1 - w`, `1 - h`.
  - `resizing an image changes w and h and keeps a minimum`: drag `.ws-rz` by (60, 40); w and h grow; dragging back past zero stops at the minimum (w at least 40 px, h at least 30 px worth of fraction).
  - `items follow a window resize`: change the viewport width; the item's on screen box moves in proportion (its centre stays at the same fraction of the page).
  - `Delete removes the selected item`; typing Delete inside a text box does not.
- [ ] **Step 2: Run** `-g "workspace"`. Expected: FAIL.
- [ ] **Step 3: Implement** `wsRenderLayer` and the handles, reusing the geometry from the mockup (grip at top left outside the box, resizer at bottom right).
- [ ] **Step 4: Run the full suite.** Expected: green.
- [ ] **Step 5: Commit** `git commit -am "feat: move and resize placed items in the workspace"`

### Task 4: Add text that matches the page

**Files:** Modify `js/workspace.js`, `style.css`; test in `tests/smoke.spec.js`.

**Interfaces:**
- Consumes: Tasks 2 and 3.
- Produces:
  - `wsFamilyFor(name: string, generic?: string): 'Arial'|'Times New Roman'|'Courier New'`: `/times|georgia|garamond|cambria|palatino|book|serif/` (and not `sans`) gives Times New Roman; `/courier|mono|consolas|typewriter/` gives Courier New; anything else Arial. A real font name wins over the generic family.
  - `wsTextRefAt(pageIdx: number, yFrac: number): Promise<{font, size, color}>`: uses `page.getTextContent()`; picks the visible item whose baseline is nearest to `yFrac` of the page height (ignoring items under 4 pt or with no text); `size` is `Math.hypot(transform[0], transform[1])` rounded to one decimal; the font comes from the real name when PDF.js exposes it (`page.commonObjs.get(fontName).name`, inside a try) else from `styles[fontName].fontFamily`; colour is the darkest pixel inside the item's box on the shown canvas (fallback `#1b1b1b`). Falls back to `{font:'Arial', size:11, color:'#1b1b1b'}` for a page with no text.
  - `wsResolveStyle(spec, ref): {font, size, color, bold, italic}`: `'match'` takes the value from `ref`.
  - Add text tool: clicking the page in text mode adds a `text` item at the click (reference captured with `wsTextRefAt`), focuses it for typing (an editable span; Enter adds a line, Escape stops editing). Typing updates `item.text` and commits one `wsUpdate` when focus leaves. An empty text box is removed when focus leaves. The inspector shows font, size stepper with "Same as page (N pt)", colour (Page plus five swatches), Bold and Italic, and "Use this style for new boxes", exactly as in the mockup. Changing a style while a box is selected updates it; with no box selected it changes the defaults. The size input updates live without redrawing the panel (see the mockup for why). When the page font is not Arial, Times or Courier, the panel says "Page font: <name>. Using <family>, the closest built-in."
  - Rows in the Changes list show `label` ("Text box: first words") and a style note ("Arial 11 pt, bold").

- [ ] **Step 1: Write failing tests**
  - `wsFamilyFor table` via evaluate: `('Times-Roman')`, `('TimesNewRomanPSMT')`, `('Georgia')` give Times New Roman; `('Courier')`, `('Consolas')` give Courier New; `('Calibri')`, `('Helvetica')`, `('')` give Arial; `('', 'serif')` gives Times New Roman, `('', 'monospace')` gives Courier New.
  - `wsResolveStyle takes match values from the page` and keeps explicit values.
  - `added text matches a Helvetica 11 pt page` (page made with pdf-lib Helvetica text at 11 pt): click below the text, `WS.items[0].ref` has size about 11 (within 0.5) and font Arial; the editable span's computed font size equals `11 * --ws-pt` within 0.5 px.
  - `added text matches a Times 12 pt page` (page with Times Roman at 12 pt): ref font is Times New Roman, size about 12.
  - `added text on a page without text uses the default`: ref is Arial 11.
  - `changing the style updates the box and the changes list`: select Courier New, size +2, Bold, red swatch; computed style and the list note update; the box's `spec` holds the explicit values.
  - `use this style for new boxes`: the next box starts with those values.
  - `empty text boxes disappear`; `typing then leaving makes one undo step` (undo removes the typing, a second undo removes the box).
- [ ] **Step 2: Run** `-g "workspace"`. Expected: FAIL.
- [ ] **Step 3: Implement** the helpers, the tool and the inspector. Record the real values PDF.js returns for the three test pages in a comment next to `wsFamilyFor`.
- [ ] **Step 4: Run the full suite.** Expected: green.
- [ ] **Step 5: Commit** `git commit -am "feat: Add text in the workspace matches the page font and size"`

### Task 5: Image and Sign

**Files:** Modify `js/workspace.js`, `index.html` (hidden image file input `wsImageInput`, signature dialog markup), `style.css`; test in `tests/smoke.spec.js`.

**Interfaces:**
- Consumes: Tasks 2 and 3.
- Produces: Image tool: choosing the tool opens the file chooser (`#wsImageInput`, `accept="image/*"`); after a file is chosen, clicking the page places it (default width 25% of the page, height from the picture's aspect ratio) as an `image` item with `src` as a data URL. HEIC is not handled here. Sign tool: the first click opens a "Draw your signature" dialog (`#wsSignDialog`, a canvas `#wsSignPad` drawn with pointer events, Clear and Use buttons); Use stores the signature as a transparent PNG data URL in `WS.sig` and places it at the click; later clicks place the same signature. Both support move and resize (Task 3 handles).

- [ ] **Step 1: Write failing tests**
  - `image tool places a chosen picture`: `setInputFiles('#wsImageInput', gps.jpg)`, click the page; one `image` item whose `w` is about 0.25 and whose aspect matches 240 by 160 (`h * pageHeight / (w * pageWidth)` about 0.667); a thumbnail shows in the changes list.
  - `image tool without a file asks for one`: clicking the page first shows the toast "Choose a picture first."
  - `sign tool draws and places a signature`: click the page, draw a stroke on `#wsSignPad` with the mouse, press Use; a `sign` item exists with a PNG `src`; click again elsewhere, a second item reuses the same `src` and the dialog does not reopen.
  - `an empty signature is refused` (Use with nothing drawn shows "Draw your signature first.").
- [ ] **Step 2: Run** `-g "workspace"`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the full suite.** Expected: green.
- [ ] **Step 5: Commit** `git commit -am "feat: Image and Sign in the workspace"`

### Task 6: Redact and Mark up

**Files:** Modify `js/workspace.js`, `style.css`; test in `tests/smoke.spec.js`.

**Interfaces:**
- Consumes: Tasks 2 and 3, `wsTextRefAt` internals from Task 4 (extract a helper `wsLinesOf(pageIdx): Promise<Array<{x,y,w,h}>>` returning text line boxes as fractions of the page).
- Produces: Redact tool: drag on the page to draw a black box (`redact` item, label "Redaction, W by H pt"); boxes smaller than 8 by 6 CSS pixels are discarded; boxes can be moved afterwards. The inspector says: "On export the text under each box is removed. In this version, pages with redactions become pictures; text you add stays real text." (A later phase removes content without flattening.) Mark up tool: clicking a text line adds a `mark` item over that line (found with `wsLinesOf`), clicking the same line again removes it (as one undo step).

- [ ] **Step 1: Write failing tests**
  - `drawing a redaction adds a movable item`: drag a box; one `redact` item with sensible fractions; `wsUndo()` removes it.
  - `tiny drags are ignored`.
  - `mark up highlights a text line`: on a page with known text, click the line; a `mark` item exists whose box overlaps the text (compare with the text's PDF position from the test PDF within 3 pt); clicking again removes it.
  - `mark up on empty space does nothing`.
- [ ] **Step 2: Run** `-g "workspace"`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the full suite.** Expected: green.
- [ ] **Step 5: Commit** `git commit -am "feat: Redact and Mark up in the workspace"`

### Task 7: Export and the Download dialog

**Files:** Modify `js/workspace.js`, `index.html` (dialog `#wsDialog`), `style.css`; test in `tests/smoke.spec.js`.

**Interfaces:**
- Consumes: everything above; `buildPdf`, `dlBytes`, `hexToRgb`, `stdFontName` from `js/core.js`.
- Produces:
  - `wsToOverlay(item: WsItem, vp: {width, height}, imgEl?: HTMLImageElement): Overlay` (pure mapping, in PDF points):
    - `text` gives `{type:'text', text, size, x: item.x*vp.width, y: item.y*vp.height, padX: WS_PAD_X, padY: WS_PAD_Y, lineHeight: WS_LINE, color, font, bold, italic}` using `wsResolveStyle`.
    - `image` and `sign` give `{type:'image'|'signature', imgEl, x, y, w, h, opacity: 1}` (multiplied by the page view size).
    - `redact` gives `{type:'redact', x, y, w, h, color:'#000000'}`.
    - `mark` gives `{type:'annotation', tool:'highlight', color:'#ffe94d', size:1, x, y, w, h}`.
  - `wsExport(): Promise<Uint8Array>`: builds per page overlays from `WS.items`. With no redactions it is one `buildPdf` call. With any redaction it runs two passes so added content stays real: pass one is `buildPdf` of pages carrying only their redact overlays (those pages are flattened); pass two opens that result with PDF.js and calls `buildPdf` again with the remaining overlays on every page.
  - Download dialog (`#wsDialog`): opens from `#wsDownload`, lists the steps with counts ("Redactions (n)", "Added items (n)"), says everything happens on this device, has "Keep editing" and "Download PDF"; Escape and a click on the backdrop close it. The file is named `<original name>-edited.pdf`. A failure shows the toast "Could not build the PDF: <message>" and keeps the work.

- [ ] **Step 1: Write failing tests**
  - `wsToOverlay table` via evaluate for each kind with a 600 by 800 view: text at x 0.1, y 0.2 gives x 60, y 160; image with w 0.25, h 0.1 gives w 150, h 80; redact and mark map the same way and carry the right `type` and `tool`.
  - `export keeps added text as real text`: add a text box "Typed in the workspace" on a page and download; the result's page text (pdf.js) contains it.
  - `export places text where it was drawn` (Review Focus): on a normal page the text box at fractions (0.2, 0.3) has its text item within 3 pt of (0.2 * 595 + 3, ...) top, using pdf.js positions; on a `/Rotate 90` page (pdf-lib `setRotation(degrees(90))`) the same check holds in the rotated view.
  - `export uses each page's own size` (Review Focus): a 595 by 842 page and a 300 by 400 page each with a box at (0.5, 0.5); positions in each result page are about half of that page's size.
  - `export keeps non-Latin text visible` (Review Focus): box text "Ж test"; the export completes and page text contains `test`; the Ж is drawn (the page image shows ink in the box area; compare with a page without the box).
  - `redaction removes the text under it and added text stays real`: page with "Secret words" and a redact box over it plus an added "Visible note"; export text contains `Visible note` and does not contain `Secret`.
  - `image and signature appear in the export`: the exported page has images (check via pdf-lib page resources, or pixel colour at the item centre from a render).
  - `highlight appears` (pixel colour yellow-ish at a marked line).
  - `download dialog lists counts and closes with Escape`; `a failing build keeps the work` (force `buildPdf` to throw with `page.evaluate` override, toast shown, `WS.items` unchanged).
- [ ] **Step 2: Run** `-g "workspace"`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the full suite.** Expected: green.
- [ ] **Step 5: Commit** `git commit -am "feat: export from the Edit PDF workspace"`

### Task 8: Keyboard, polish and docs

**Files:** Modify `js/workspace.js`, `style.css`, `README.md`, `index.html` (home copy and privacy strip); test in `tests/smoke.spec.js`.

**Interfaces:**
- Consumes: all above.
- Produces: shortcuts active only while the workspace is shown: Ctrl or Cmd + Z undo, Ctrl or Cmd + Shift + Z (and Ctrl+Y) redo, Ctrl or Cmd + S opens the Download dialog, Escape deselects or closes a dialog, Page Up and Page Down change page (not while typing). Text boxes, inputs and the signature pad never trigger shortcuts. At phone width the tool strip becomes a scrolling row and the Changes list sits under the page (rules copied from the mockup). The home page copy gets one sentence about the workspace and the privacy strip text names it as on device. README: project structure lists `js/workspace.js`, the tests paragraph mentions the workspace, and the keyboard table lists the shortcuts.

- [ ] **Step 1: Write failing tests**
  - `undo and redo shortcuts work only inside the workspace`: Ctrl+Z after adding an item removes it; outside the workspace Ctrl+Z does nothing special.
  - `shortcuts do not fire while typing in a text box` (Ctrl+Z while editing text undoes the browser's text edit, not the workspace stack).
  - `Ctrl+S opens the download dialog` and Escape closes it.
  - `Page Down moves to the next page`.
  - `workspace fits a phone`: at 390 by 844 there is no horizontal page overflow and the tool strip is reachable.
  - Final: the whole existing suite still passes unchanged.
- [ ] **Step 2: Run** `-g "workspace"`. Expected: FAIL.
- [ ] **Step 3: Implement** and finish the docs.
- [ ] **Step 4: Run the full suite.** Expected: all green.
- [ ] **Step 5: Commit** `git commit -am "feat: workspace shortcuts, phone layout and docs"` and push the branch.

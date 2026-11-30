# First Feature Batch Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add page picking to Split, Unlock PDF, Rotate Image, Crop Image, Crop PDF and TXT to PDF to PDF Studio.

**Architecture:** Plain JavaScript, no build step. Photo tools plug into the existing `PHOTO_TOOLS` table in `js/photo.js`. Crop PDF and TXT to PDF each get their own file in `js/`, following the "one tool, one file" rule. Unlock reuses the server's existing `/decrypt` route from `js/server.js`.

**Tech Stack:** pdf-lib 1.17, PDF.js 3.11, the `IK` image toolkit in `js/imagekit.js`, Playwright tests in `tests/smoke.spec.js`.

**Spec:** `docs/superpowers/specs/2026-11-30-first-feature-batch-design.md`

## Global Constraints

- No build step, no new libraries in `vendor/`, no change to the Content Security Policy. Every script starts with `'use strict';`.
- Tools 1 to 5 of this batch run on the device. Unlock is the only server tool and must be labelled as one (`tool-card-server`, `server-badge`, `server-notice`, entry in `SERVER_TOOLS`).
- The Playwright `afterEach` fails any request that leaves localhost, so tests of server calls must intercept them (see Task 2).
- New tools are numbered 22 to 26 in task order: Unlock 22, Rotate Image 23, Crop Image 24, Crop PDF 25, TXT to PDF 26. Cards go in the nearest home group: Unlock in 03 Seal, Rotate and Crop Image in 05 Photos, Crop PDF and TXT to PDF in 01 Assemble. Each also gets a `.tool-btn` in the editor rail beside its siblings.
- Copy is professional and warm. No em dashes or spaced hyphens used as dashes in UI text, README or docs.
- Run tests with `cd /home/user/PDF_Studio/tests && npm install && CHROME_PATH=/opt/pw-browsers/chromium npx playwright test --trace off`. Work on branch `claude/loving-brown-qhu48k` and commit after every task.
- Every task updates the `home shows every tool` count in `tests/smoke.spec.js` (currently 21), adds a README tools table row, and fixes the privacy wording in the README and in the home `privacy-strip` where it changes.

## Review Focus

- A locked PDF cannot be opened by PDF.js, so Unlock must never try to load or preview the file (Task 2).
- The Render server may be asleep or unreachable: Unlock must show a readable error and leave the button usable (Task 2).
- Photos with a camera orientation tag, and HEIC photos, must come out upright and as a JPG after Rotate and Crop (Tasks 3 and 4).
- Pages that carry their own `/Rotate` value, or differ in size, must still be cropped where the user drew the box (Task 5).
- Text with characters standard PDF fonts cannot encode, tabs, blank lines and words longer than a line must not crash or run off the page in TXT to PDF; page lists like `5–8` (en dash), `1,,3,` and repeats must not break Split (Tasks 1 and 6).

---

### Task 1: Pick specific pages in Split

**Files:**
- Modify: `js/assemble.js` (SPLIT section, from `updateSplitHint`), `index.html` (`panel-split`, split card text), `README.md`
- Test: `tests/smoke.spec.js`

**Interfaces:**
- Produces: global `parsePageList(text: string, max: number): number[] | null`. Returns `[]` for blank input (field unused), `null` for anything invalid, otherwise unique page numbers in ascending order. Accepts `-` and the en dash `–` for ranges, ignores spaces and empty segments.

- [ ] **Step 1: Write failing tests**
  - `parsePageList table` using `page.evaluate`: `('1, 3, 5-8',10)` gives `[1,3,5,6,7,8]`; `('8,1,1',10)` gives `[1,8]`; `('5–8',10)` gives `[5,6,7,8]`; `('1,,3,',10)` gives `[1,3]`; `('2-2',10)` gives `[2]`; `('',10)` and `(' ',10)` give `[]`; `('0',10)`, `('11',10)`, `('5-3',10)`, `('a',10)`, `('1-',10)` give `null`.
  - `split picks separate pages in page order`: 5-page `makePdf`, upload to `#splitFileInput`, fill `#splitPages` with `4, 2`, download `#splitBtn`; `pageTexts` has length 2, `[0]` contains `page 2`, `[1]` contains `page 4`.
  - `split explains an invalid page list`: fill `#splitPages` with `9`, click `#splitBtn`, `#toast` contains `Invalid page list`.
- [ ] **Step 2: Run** `... playwright test -g "parsePageList|split"`. Expected: FAIL (`parsePageList` not defined, `#splitPages` missing).
- [ ] **Step 3: Implement `parsePageList` in `js/assemble.js`**, add the optional input `#splitPages` (label "Specific pages", placeholder `e.g. 1, 3, 5-8`, hint "Leave empty to use the range above") to `panel-split`, and change the split click handler: a non-empty list wins over From and To, builds `pages.map` from the list, downloads `pages_selected.pdf`, toasts `N pages extracted!`; `null` toasts `Invalid page list. Try something like 1, 3, 5-8.`. Update the card text to "Pull pages or a range into their own file".
- [ ] **Step 4: Run the same command.** Expected: PASS, and the earlier Split behaviour still works (existing suite green).
- [ ] **Step 5: Commit** `git add -A && git commit -m "feat: pick specific pages in Split"`

### Task 2: Unlock PDF (server tool)

**Files:**
- Modify: `js/server.js` (new Unlock section), `js/core.js:76` (`SERVER_TOOLS` gains `'unlock'`), `index.html` (card 22, rail button, `panel-unlock`), `README.md` (table row marked "Conversion server", privacy section), `tests/smoke.spec.js`
- Do not use `wirePdfUpload` or `S.toolPages` for this tool.

**Interfaces:**
- Produces: `unlockPdf(file: File, password: string): Promise<Uint8Array>` in `js/server.js`. POSTs multipart fields `file` and `password` to `${CFG.SERVER_URL}/decrypt`, trims the response text before `JSON.parse` (the server sends heartbeat spaces first), throws `Error(json.error)` when `ok` is false, decodes the base64 `data`.
- Element ids: `unlockUploadZone`, `unlockFileInput`, `unlockFileInfo`, `unlockControls`, `unlockPassword` (type password, with the existing `togglePwd` eye button), `unlockBtn`.

- [ ] **Step 1: Write failing tests** with a helper `mockServer(page, handler)` that does `page.route('https://pdf-studio-server-1.onrender.com/**', ...)`, replies to `/ping` with 200 and to `/decrypt` per test, always sets `access-control-allow-origin: *`, and at the end of each test asserts every entry of `external` starts with that host, then sets `external.length = 0`.
  - `unlock sends the file and password and downloads the result`: upload a file named `locked.pdf` that contains only `%PDF-1.7` plus filler (PDF.js could not open it, which proves it is never parsed), type `secret`, click `#unlockBtn`. The mocked `/decrypt` returns `{ok:true, data:<base64 of makePdf bytes>, filename:'unlocked.pdf'}`; the request `postData()` contains `name="password"` and `secret`; the download is named `locked-unlocked.pdf` and `pageTexts` shows the text.
  - `unlock reports a wrong password`: server returns `{ok:false,error:'Incorrect password.'}`; `#toast` contains `Incorrect password`, no download occurs, `#unlockBtn` is enabled again.
  - `unlock survives an unreachable server`: `route.abort()` on `/decrypt`; `#toast` contains `Unlock failed`, `#unlockBtn` enabled.
  - Update `home shows every tool` to 22.
- [ ] **Step 2: Run** `-g unlock`. Expected: FAIL (no `#unlockFileInput`).
- [ ] **Step 3: Implement the panel, card (class `tool-card tool-card-server`, `server-badge`), rail button (`tool-btn-server`), `server-notice` text ("Unlocking runs on our conversion server. Your PDF and password are sent over HTTPS and deleted straight away."), the upload and drag-drop handling for `application/pdf` with `okSize`, and `unlockPdf`.** The button handler shows `loading(true, 'Unlocking… (server may take 15s to wake)')`, downloads `${IK.baseName(file.name)}-unlocked.pdf` through `dlBytes`, clears the password field, and in `finally` hides the overlay. Password is optional (owner-only restrictions open without one).
- [ ] **Step 4: Update wording:** home `privacy-strip` server column to name Unlock; README table row 22 and the privacy list (server tools are 13 to 16 and 22).
- [ ] **Step 5: Run the full suite.** Expected: all green.
- [ ] **Step 6: Commit** `git commit -am "feat: Unlock PDF through the conversion server"`

### Task 3: Rotate Image

**Files:**
- Modify: `js/imagekit.js` (new helpers and exports), `js/photo.js` (`PHOTO_TOOLS`, `phControls`, `phOpts`, `phProcess`, hints), `index.html` (card 23, rail button, `<div id="panel-rotateimg" class="panel photo-panel"></div>`), `README.md`, `tests/smoke.spec.js`

**Interfaces:**
- Produces in `IK`: `rotateCanvas(canvas: HTMLCanvasElement, degrees: 90 | 180 | 270): HTMLCanvasElement` (clockwise, returns a new canvas, width and height swapped for 90 and 270).
- Produces in `js/photo.js`: `phTransform(m: 'rotateimg' | 'cropimg', item, o): Promise<{blob, name, width, height, format}>`, called from the top of `phProcess` when `m` is one of those two. It decodes with `IK.decode`, draws the full image at natural size with `IK.toCanvas(d, d.width, d.height, bg)` (`bg` is `'#ffffff'` for JPG), transforms, then encodes. Output format follows `formatSame` (the source format when the browser can encode it, otherwise JPG), quality from the slider (default 92), file name `<base>-rotated.<ext>` (`-cropped` for crop). Metadata is dropped because the canvas re-encode removes it.
- `phOpts` gains `rotate: number` (from `#<m>Rotate`, default 90).
- Tool entry `rotateimg`: controls `['rotate','formatSame','quality']`, verb `Rotating`, done `Rotated`, action `Rotate &amp; Download`, zip `rotated-images`. `phControls` renders `#rotateimgRotate` with options `90` "Rotate right", `270` "Rotate left", `180` "Turn upside down".
- Extend the test helper `look` so it also returns `top` (pixel at `w>>1, 5`) and `bottom` (pixel at `w>>1, h-6`); existing assertions keep working.

- [ ] **Step 1: Write failing tests** on `tests/fixtures/gps.jpg` (240x160, red left half, blue right half, shown upright):
  - `rotate right makes it tall with red on top`: select `90`, result is `160x240`, `isRed(top)` and `isBlue(bottom)`.
  - `rotate left puts blue on top`: `270` gives `160x240`, `isBlue(top)` and `isRed(bottom)`.
  - `upside down keeps the size and swaps sides`: `180` gives `240x160`, `isBlue(left)` and `isRed(right)`.
  - `rotate turns a HEIC photo and saves a JPG`: `photo.heic`, output starts with bytes `ff d8` and its name ends `-rotated.jpg`.
  - `rotate removes camera details`: output contains none of `iPhone`, `Apple`, `xmpmeta`.
  - Update `home shows every tool` to 23.
- [ ] **Step 2: Run** `-g "rotate"`. Expected: FAIL.
- [ ] **Step 3: Implement `IK.rotateCanvas`, the tool entry, the `rotate` control, `phOpts`, and `phTransform`'s rotate branch.** Add a hint under the controls: "Location and camera details are removed. Photos keep their correct upright orientation."
- [ ] **Step 4: Run the full suite.** Expected: green, including the existing photo tests.
- [ ] **Step 5: Commit** `git commit -am "feat: Rotate Image"`

### Task 4: Crop Image

**Files:**
- Modify: `js/imagekit.js`, `js/photo.js`, `index.html` (card 24, rail button, `panel-cropimg`), `README.md`, `tests/smoke.spec.js`

**Interfaces:**
- Consumes: `phTransform` from Task 3 (adds its `cropimg` branch).
- Produces in `IK`: `cropRect(w: number, h: number, ratio: [number, number], align: 'start' | 'center' | 'end'): {x, y, width, height}` and `cropCanvas(canvas: HTMLCanvasElement, rect): HTMLCanvasElement`. `cropRect` returns the largest integer rectangle with that aspect ratio that fits, offset along the free axis by `align` (start is left or top, end is right or bottom).
- `phOpts` gains `ratio: [number, number]` (parsed from `#cropimgRatio`, values like `1:1`) and `align`. Controls: `['crop','formatSame','quality']`. `phControls` renders `#cropimgRatio` (options `1:1`, `4:3`, `3:2`, `16:9`, `4:5`, `3:4`, `2:3`, `9:16`) and `#cropimgAlign` ("Center", "Left or top", "Right or bottom"). Verb `Cropping`, done `Cropped`, action `Crop &amp; Download`, zip `cropped-images`.
- This is a batch crop by ratio, not a hand-drawn box (a call to confirm with the owner; see the handoff note).

- [ ] **Step 1: Write failing tests.**
  - `cropRect table` via `page.evaluate`: `(240,160,[1,1],'center')` gives `{x:40,y:0,width:160,height:160}`; `(240,160,[16,9],'center')` gives `{x:0,y:12,width:240,height:135}`; `(240,160,[9,16],'end')` gives `{x:150,y:0,width:90,height:160}`; `(100,100,[1,1],'start')` gives `{x:0,y:0,width:100,height:100}`.
  - `crop to a square keeps the left edge when asked`: `gps.jpg`, ratio `1:1`, align `start`, result `160x160`, `isRed(left)`; with `end`, `isBlue(right)`.
  - `crop several photos arrives as a ZIP`: two files, ZIP holds two entries ending `-cropped.jpg`.
  - Update the card count to 24.
- [ ] **Step 2: Run** `-g "crop"`. Expected: FAIL.
- [ ] **Step 3: Implement `IK.cropRect`, `IK.cropCanvas`, the `cropimg` tool entry, controls, `phOpts` fields and the `phTransform` crop branch.** Hint: "Every photo is cut to the same shape. Choose which part to keep with Position."
- [ ] **Step 4: Run the full suite.** Expected: green.
- [ ] **Step 5: Commit** `git commit -am "feat: Crop Image"`

### Task 5: Crop PDF

**Files:**
- Create: `js/croppdf.js`
- Modify: `js/core.js` (`cropBoxFor`, `buildPdf`, `TOOL_ACTION_BTN`, a `wirePdfUpload` call, activate and deactivate hooks beside the `imSync`/`imDeactivate` ones at lines 149, 195, 445), `index.html` (card 25, rail button, `panel-croppdf`, overlay layer modelled on `imgPlacementLayer`, script tag after `image.js`), `style.css` (overlay and dimmed outside area), `sw.js` (add `./js/croppdf.js`, bump `CACHE` to `pdfstudio-v12`), `README.md` (table row, project structure), `tests/smoke.spec.js`

**Interfaces:**
- Produces in `js/core.js`: `cropBoxFor(box: {x, y, width, height}, rotation: 0 | 90 | 180 | 270, frac: {fx, fy, fw, fh}): {x, y, width, height}`. `frac` is a rectangle on the page as it is displayed (origin top left, values 0 to 1, rotation already applied); the result is in the page's unrotated PDF space (origin bottom left) so it can go into `setCropBox`. With `box = {x:0,y:0,width:200,height:100}` and `frac = {fx:0,fy:0,fw:.5,fh:.5}` (displayed top left quarter) it returns: rotation 0 gives `{0,50,100,50}`, 90 gives `{0,0,100,50}`, 180 gives `{100,0,100,50}`, 270 gives `{100,50,100,50}`.
- `buildPdf` change: when a page descriptor has `crop` (`{fx,fy,fw,fh}`) and the page goes through the vector branch, after overlays are drawn call `page.setCropBox(...)` and `page.setMediaBox(...)` with `cropBoxFor(page.getCropBox(), total, d.crop)`. The raster branch ignores `crop`.
- Produces in `js/croppdf.js`: `cpFrac(): {fx,fy,fw,fh} | null` (from the margin inputs; `null` when left plus right or top plus bottom is 95 or more), `cpSync(): void` (positions the overlay over `#previewCanvas`, called from the same place as `imSync`), `cpActivate()`, `cpDeactivate()`.
- Element ids: `cropPdfUploadZone`, `cropPdfFileInput`, `cropPdfFileInfo`, `cropPdfControls`, margin inputs `cropTop`, `cropRight`, `cropBottom`, `cropLeft` (percent, 0 to 90, default 0), radios `name="cropScope"` with values `all` (default) and `page`, `cropResetBtn`, `cropPdfBtn` ("Crop &amp; Download"), overlay `cropLayer`. `TOOL_ACTION_BTN.croppdf = 'cropPdfBtn'`.
- Behaviour: dragging on the overlay draws a rectangle and writes the four margin inputs; editing the inputs redraws the rectangle (the inputs are the source of truth, which also gives a keyboard path). The button copies each target descriptor with `crop: cpFrac()` (all pages or just `S.curPage`), calls `buildPdf`, downloads `cropped.pdf`. With an invalid `cpFrac()` the button is disabled and a hint says "Leave some page showing".

- [ ] **Step 1: Write failing tests.**
  - `cropBoxFor table` via `page.evaluate` using the four values above.
  - `crop PDF sets the crop and media box and keeps text`: 2-page `makePdf` (595x842); margins left 10, top 20, right 10, bottom 0, scope all; read the result with `pdf-lib`: both boxes are about `{x:59.5, y:0, width:476, height:673.6}` on both pages (`toBeCloseTo(…, 1)`); `pageTexts` still contains `page 1`.
  - `crop this page only leaves the other page alone`: scope `page`, page 2 box stays `595x842`.
  - `crop respects a rotated page`: a PDF whose page has `setRotation(degrees(90))`; margins right 50 and bottom 50 (displayed top left quarter); box is about `{x:0,y:0,width:297.5,height:421}`.
  - `drag draws the box`: drag on `#cropLayer` from 20% across and 10% down to 80% across and 60% down; margins read left about 20, top about 10, right about 20, bottom about 40 (within 2).
  - `crop refuses an empty page`: left 60 and right 40 disables `#cropPdfBtn`.
  - Update the card count to 25.
- [ ] **Step 2: Run** `-g "crop PDF|cropBoxFor|drag draws"`. Expected: FAIL.
- [ ] **Step 3: Implement `cropBoxFor` and the `buildPdf` branch in `js/core.js`**, then re-run the table test. Expected: that test passes alone.
- [ ] **Step 4: Implement the panel, overlay, `js/croppdf.js`, hooks, stylesheet rules, `sw.js` entries and `<script>` tag.** Add the new activate and deactivate calls where the image tool's are (`showHome`, `activatePanel`, `previewMain`, `resetToolUpload`) so the overlay follows zoom, page changes and tool switches.
- [ ] **Step 5: Run the full suite.** Expected: green, and the third-party request check still passes.
- [ ] **Step 6: Commit** `git add -A && git commit -m "feat: Crop PDF"`

### Task 6: TXT to PDF

**Files:**
- Create: `js/txttopdf.js`
- Modify: `index.html` (card 26, rail button, `panel-txttopdf`, script tag), `sw.js` (add `./js/txttopdf.js`), `README.md` (table row, project structure, final tool counts and privacy wording), `tests/smoke.spec.js`

**Interfaces:**
- Produces: `wrapText(text: string, measure: (s: string) => number, maxWidth: number): string[]`. Normalises `\r\n` and `\r` to `\n`, turns tabs into four spaces, keeps blank lines as `''`, wraps greedily at spaces, and breaks a word longer than `maxWidth` by characters.
- Produces: `buildTextPdf(text: string, opts: {size: 'a4' | 'letter', fontSize: number, margin: number}): Promise<{bytes: Uint8Array, pages: number, replaced: number}>`. Uses `PDFLib.StandardFonts.Helvetica`, page sizes A4 `[595.28, 841.89]` and Letter `[612, 792]`, line height `fontSize * 1.3`, strips a leading BOM, replaces characters the font cannot encode with `?` and counts them in `replaced`, always yields at least one page.
- Element ids: `txtInput` (textarea), `txtFileInput` (accept `.txt,text/plain`, loads into the textarea through `okSize` and `file.text()`), `txtSize` (A4 default, Letter), `txtFontSize` (number 8 to 24, default 12), `txtMargin` (36 Narrow, 54 Normal default, 72 Wide), `txtBtn` ("Create PDF &amp; Download", disabled while the text is blank). Download name is the loaded file's base name, else `text`, plus `.pdf`.

- [ ] **Step 1: Write failing tests.**
  - `wrapText table` via `page.evaluate` with `measure = s => s.length * 10` and `maxWidth = 50`: `'hello world'` gives `['hello','world']`; `'abcdefghij'` gives `['abcde','fghij']`; `''` gives `['']`; `'a\n\nb'` gives `['a','','b']`; `('a\tb', measure, 500)` gives `['a    b']` (tab became four spaces).
  - `TXT to PDF makes real text across pages`: 200 numbered lines (`line 1` to `line 200`), `pageTexts` has more than 1 page, the first page contains `line 1`, the last contains `line 200`.
  - `TXT to PDF keeps a very long word inside the page`: a 400 character word; the joined page text (spaces removed) contains the whole word.
  - `TXT to PDF replaces characters it cannot draw and says so`: `日本語 test`; `#toast` contains `3 characters`; page text contains `test`.
  - `TXT to PDF needs some text`: `#txtBtn` is disabled when the box is empty or only spaces.
  - `TXT to PDF loads a text file`: `setInputFiles('#txtFileInput', <tmp .txt>)` fills `#txtInput`.
  - Update the card count to 26.
- [ ] **Step 2: Run** `-g "TXT to PDF|wrapText"`. Expected: FAIL.
- [ ] **Step 3: Implement `wrapText`, `buildTextPdf`, the panel and handlers**, then the card, rail button, `sw.js` entry and script tag.
- [ ] **Step 4: Finish documentation:** README tools table has rows 22 to 26, project structure lists `js/croppdf.js` and `js/txttopdf.js`, and the privacy list reads "Tools 01 to 12, 17 to 21 and 23 to 26 never send your file anywhere; tools 13 to 16 and 22 use the conversion server". Match the same wording in the home `privacy-strip`.
- [ ] **Step 5: Run the full suite.** Expected: all green (the original 21 tools plus every new test).
- [ ] **Step 6: Commit** `git add -A && git commit -m "feat: TXT to PDF"` and push the branch.

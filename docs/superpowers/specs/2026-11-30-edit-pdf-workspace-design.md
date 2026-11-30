# Edit PDF workspace and Edit Text: design

Date: 2026-11-30. Status: awaiting approval. Size: a project, built in phases. Covers two repos: `PDF_Studio` (front end) and `pdf-studio-server`.

Visual reference: `docs/superpowers/mockups/edit-pdf-workspace.html` (a clickable mockup the owner has seen and liked, including draggable placed items and added text that matches the page's font).

## Intent and why

The owner wants PDF Studio to feel professional when changing a PDF:

1. **Edit existing text so it looks native.** The replacement uses the font, size, colour and baseline already on the page, and the old words are actually gone from the file, not covered.
2. **Work on one document with several tools in one place.** Edit text, redact, add text, place images, sign and mark up on the same PDF without switching tools or re-uploading, then download once.
3. **Added text fits the page by default.** A new text box copies the nearby font, size and colour, and the owner can change all three.

The existing single tools keep working exactly as they do now (the owner's words: "so far it looks great", and they use them).

## Decisions the owner made

- Edit Text may send the file to the server, the way Word and Excel do ("staying on device isn't much of a big deal to me"). The owner asked me to choose the best approach.
- Build a separate "Edit PDF" workspace, not a change to the existing tools.

## Goals

- One workspace with a tool strip, page thumbnails, the page, a context panel and a Changes list (as in the mockup).
- Every edit is listed, can be removed, and can be undone. One Download applies them all.
- Redaction in the workspace truly removes content without flattening the whole page to a picture.
- Edit Text reuses the page's embedded font whenever it has the needed letters, and a close metric-compatible font otherwise, and tells the user when it had to substitute.
- Placed items (text, images, signatures, redaction boxes) can be dragged and nudged with the arrow keys; images can be resized.

## Non-goals

- No reflowing paragraphs, no editing text inside scanned images (no OCR), no editing rotated or vertical text, no form-field editing, no real-time collaboration, no saving a session for later.
- The existing tools are not rewritten and not removed.
- No offline Edit Text.

## Anti-goals (a failure even if it technically works)

- Old text still selectable or extractable after an edit or redaction.
- Added or edited text that looks pasted on (wrong font or size).
- A page flattened to a picture because it contains one redaction, losing selectable text elsewhere on it.
- Export that surprises the user: what they saw in the workspace differs from the downloaded file.
- Any regression in the existing tools, including shared-name clashes between scripts (see the `wrapText` incident; a test now guards this).

## Constraints that decide the approach (facts about PDFs and this codebase)

- Embedded fonts are usually subsets. "The page's own font" only works for letters already in the file. Everything else needs a close substitute.
- Truly removing text means editing the page's content stream. pdf-lib cannot do this. PyMuPDF on the server can. The server already has `/edit-text/extract`, `/edit-text/apply` and `/redact/apply`.
- Today `buildPdf` (js/core.js, around line 726) rasterizes any page that has a redaction, and draws every other overlay on that page into the picture too.
- Overlays already share one model: types `text`, `image`, `signature`, `watermark`, `pagenumber`, `annotation`, `redact` on each page descriptor, and one `buildPdf` exports them together.
- Each existing tool keeps its own page list (`S.toolPages[tool]`) and assumes it is the only tool open, so tools cannot simply be shown side by side.
- PyMuPDF and MuPDF are AGPL (or Artifex commercial). PyMuPDF already runs on the production server (PowerPoint, Edit Text routes, Redact). The server repo has no LICENSE file. See the open question below.
- Font licences: Liberation (Arial, Times New Roman, Courier New stand-ins), Carlito (Calibri) and Caladea (Cambria) are open fonts designed to be metric-compatible. Their exact fit and the Debian packages (`fonts-liberation` is already installed; `fonts-crosextra-carlito` and `fonts-crosextra-caladea` are to confirm) must be checked on the image. Embedding permissions of a PDF's own fonts are to confirm.
- To confirm: whether pdf.js exposes the real font name of text near a click, or only an internal id plus a generic family.

## Approaches considered

**Edit Text:**

- **A. Server, using PyMuPDF (chosen).** Real removal, accurate fonts. Labelled as a server tool.
- **B. On device, MuPDF compiled to WebAssembly.** Keeps privacy, but about 14 MB of download and an AGPL decision for the browser code. Rejected because the owner does not need on-device.
- **C. Cover with a box and draw on top, on device.** Not real editing, old text remains. Rejected.

**Workspace:**

- **New module with one shared page list (chosen).** A new "Edit PDF" card opens `js/workspace.js`, with its own interaction layer, one page list and one change stack. It reuses core renderers, the overlay model and `buildPdf`.
- **Alias every existing tool onto one shared page list.** Tempting, but each tool's activate and deactivate hooks assume it is alone, so this risks regressions in tools people already use. Rejected.
- **Tabs inside one panel that call the existing tools.** Keeps the separate-document problem. Rejected.

## The design

### Workspace (front end)

- **Entry:** a new card "Edit PDF" at the top of the home screen. One PDF loads at a time; Change replaces it.
- **Layout:** tool strip, thumbnails (with a count of changes per page), the page, a context panel, and a Changes list, as in the mockup. Phone width stacks these.
- **Tools in the first phase:** Select, Add text, Image, Redact, Sign, Mark up.
- **State:** one array of page descriptors, each with an `overlays` list in the existing model. A new overlay kind `textedit` is added in the second phase.
- **Changes list and undo:** one stack across all tools. Each change has a label, a page, and an undo. Changes are grouped by the order they are applied.
- **Placed items:** each has a round move handle (also operable with the arrow keys, Shift for bigger steps); images also have a corner resize handle. Positions are stored as fractions of the page so they survive resizing.
- **Added text matches the page:** on click, find the nearest text line and copy its font, size and colour ("Same as page" is the default for each). The panel offers font (Same as page, Arial, Times New Roman, Courier New), size stepper, colour (Page plus swatches), bold and italic, and "Use this style for new boxes".
- **Pages that use another font (for example Calibri):** phase 1 exports with pdf-lib's built-in fonts only, so "Same as page" picks the closest of Arial, Times New Roman and Courier New. The preview uses the same family, so it matches the export, and the panel says so (for example "Page font: Calibri. Using Arial, the closest built-in"). Bundling open fonts in the browser would match more pages but adds several megabytes and a font library, so it is not part of this approval.

### Export order

1. **Server step, only if there are text edits or redactions:** one request carrying the original PDF, the edits and the redactions. The server applies text edits first (so it can sample backgrounds before anything is removed), then redactions with true removal, and returns the PDF plus a short report.
2. **On device:** the returned PDF is drawn on with the remaining overlays (added text, images, signatures, mark up) through the existing `buildPdf` path, as vector where possible.
3. Because the server removes redacted content itself, the workspace never needs to flatten a page. If the server cannot be reached, the user is offered on-device redaction instead (the existing flatten method, which turns affected pages into pictures), and told that.
4. If the document has only on-device overlays, nothing leaves the device.
5. If the server cannot be reached while text edits or redactions are pending, Download stops with a clear message and a Retry (the same wake and retry the Unlock tool uses). A second button, "Download without the server steps", lists exactly what would be left out (text edits) and what falls back (redactions flatten on the device).
6. If the report says some edits could not be applied, the Download dialog lists them with two choices: go back and shorten, or download without them.

### Edit Text (second phase)

- **When the file is sent:** the first time Edit text is used on a document, a one-time notice explains that this mode works on our server (the file travels over HTTPS and is deleted straight after) and asks to continue. The file goes up for line detection at that point and again with the edits at Download; nothing is kept between the two.
- **Client:** hovering a line shows its font and size; clicking makes it editable in place. The original line is covered in the preview only; the real removal happens on the server at export.
- **Server:**
  - `/edit-text/extract` returns, per line, its box, baseline origin, font name, size, colour, bold and italic flags, whether the font is embedded, and direction. Only left to right lines are editable.
  - A new combined route (name left to the builder) takes `edits` and `redactions` together and returns the PDF and a per-edit report: font used, letters substituted, size reduced.
  - **Font choice for an edited line, in order:** the page's embedded font if it contains every letter the edited line needs (checked with PyMuPDF's font tools); otherwise a metric-compatible open font matching the family and weight (Liberation, Carlito or Caladea) for the whole line; otherwise the built-in Helvetica, Times or Courier mapping that exists today. One font per edited line, never a mix inside a line.
  - **Bold and italic** can be switched on edited text. They always use the substitute font's matching variant, and the report says so.
  - **Placement:** draw at the original baseline origin, not an approximation from the box bottom.
  - **Fit:** if the new text is wider than the old, let it run into free space to the right when nothing else is there; otherwise shrink down to 80% of the original size, and report it. Below that, that one edit is not applied (the old text stays) and the report says so. Nothing is clipped silently. The preview shows an approximate "may not fit" warning, measured in the browser; the server's answer is the final word.
- **Result:** the client shows the report ("Used Arial from this page", "Line uses Liberation Sans because the page font does not include 3 of its letters", "Shrunk to 90%", "Could not fit, left unchanged").

### Privacy labelling

Edit Text and server redaction are labelled Server (teal badge, as in the mockup). Add text, Image, Sign and Mark up are labelled On this device. The Download dialog says which steps use the server.

## Phases

1. **Workspace shell and the on-device tools.** Entry card, layout, page list, change stack, Add text with matching, Image, Sign, Mark up, move and resize handles, on-device Redact (existing method) as an interim, export through `buildPdf`. Tests for each, plus the "no duplicate global names" test stays green.
2. **Server work, then Edit Text.** New server route and font handling first (with its own tests against generated PDFs), then the Edit Text mode, then switching workspace Redact to server removal with the on-device fallback.
3. **Later:** page tools inside the workspace (rotate, delete, reorder), keyboard shortcuts, touch tuning. Not part of this approval.

## Testing

- **Front end (Playwright, mocked server like the Unlock tests):** each tool's change appears in the list and can be removed or undone; moving and resizing keeps positions; added text matches the page font and size (read from computed styles and from the exported PDF text); export order; the Download dialog; server failure offers the on-device option.
- **Server (`unittest` with PyMuPDF-generated PDFs):** edited text is gone from extraction; new text is present; embedded font reused when it has the letters, substituted when it does not; baseline within 1 point; rotated and vertical text refused; redaction removes text under a box and keeps other text selectable; the report is accurate.
- **Real-file check by the owner** on the live site after each phase.

## Open question for the owner (does not block phase 1)

Licence. PyMuPDF is AGPL-3.0 or a paid commercial licence from Artifex, and it already runs on the production server. Phase 2, and server redaction in the workspace, assume the owner is comfortable publishing the server's source under AGPL-3.0 (adding a LICENSE file) or buying the commercial licence. If neither is acceptable, phase 2 needs a different engine and would be redesigned before it starts. Phase 1 uses no server code and can go ahead either way.

## Calls I made (please check these)

- New module and new card, not a change to the existing tools.
- Workspace redaction uses the server with an on-device fallback, so pages stay selectable. This is a change from the existing Redact tool, which stays as it is.
- One PDF at a time; no saved sessions.
- Fit rule for longer replacement text: grow into free space, else shrink to 80%, always reported.
- Font fallback order: embedded, then metric-compatible open font, then built-in family.
- The fonts offered for new text are Arial, Times New Roman and Courier New, plus Same as page. In phase 1, pages in other fonts map to the closest of those three, and the panel says so.
- One font per edited line (never mixed inside a line). Bold and italic are allowed on edited text and use the substitute font.
- A replacement that cannot fit at 80% is not applied and is reported, never clipped silently.
- If the server is unreachable at Download, the download stops with Retry; a separate button downloads without the server steps and lists what is left out.
- The server sees the file when Edit text is first used (with a one-time notice) and again at Download.

## Left to the builder

Names of the new server route and its JSON shape, exact visual details beyond the mockup, how line grouping is done when text sits in several spans, keyboard shortcuts, the order of test writing, and the precise wording of the report messages.

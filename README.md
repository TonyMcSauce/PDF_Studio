# PDF Studio

**Private PDF and photo tools that run in your browser.** Merge, split, compress, organise, annotate, sign, redact and watermark PDFs, and convert, resize and clean up photos (HEIC included) without uploading them anywhere. No sign-up, no tracking and no build step.

![PDF Studio](og-image.png)

## Tools

| | Tool | Where it runs |
|---|---|---|
| 01 | Merge PDF | Your device |
| 02 | Split PDF (a range or specific pages like 1, 3, 5-8) | Your device |
| 03 | Compress PDF | Your device |
| 04 | Images to PDF | Your device |
| 05 | Organize Pages (reorder, rotate, delete) | Your device |
| 06 | Annotate (pen, highlighter, shapes, arrows) | Your device |
| 07 | Add Text | Your device |
| 08 | Add Image | Your device |
| 09 | Watermark (text or image, live preview) | Your device |
| 10 | Page Numbers | Your device |
| 11 | Redact | Your device |
| 12 | Sign PDF (draw it, or use a photo of your signature) | Your device |
| 13 | Protect PDF (AES-256 password) | Conversion server |
| 14 | PDF to Word | Conversion server |
| 15 | PDF to Excel | Conversion server |
| 16 | PDF to PowerPoint | Conversion server |
| 17 | HEIC to JPG | Your device |
| 18 | Convert Image (HEIC, JPG, PNG, WebP, AVIF to JPG, PNG or WebP) | Your device |
| 19 | Resize & Compress (by size, percentage or target file size) | Your device |
| 20 | Remove Photo Details (GPS location, camera, dates) | Your device |
| 21 | PDF to Images (JPG or PNG, 72 to 300 DPI) | Your device |
| 22 | Unlock PDF (remove a password you already know) | Conversion server |
| 23 | Rotate Image (right, left or upside down) | Your device |
| 24 | Crop Image (square, 4:3, 3:2, 16:9 and more, in batches) | Your device |
| 25 | Crop PDF (drag a box or trim margins; text stays selectable) | Your device |
| 26 | TXT to PDF (real, selectable text) | Your device |

Images to PDF also accepts HEIC and WebP photos. Several results download together as a ZIP.

Files up to 100 MB are supported.

## Edit PDF workspace

Open it from the top of the home page. One PDF, several tools, one list of changes and one download.

- **On this device:** Add text (it copies the nearby font, size and colour), Image, Sign, Mark up, Watermark and Numbers never send anything anywhere. A signature can be drawn or taken from a photo of a signed sheet, whose paper is cleared away. A watermark or page numbers are one item in the list of changes and cover every page, or the ones you choose.
- **On our server (labelled Server):** Edit text and Redact. Redact has three ways in: click a line to cover it, drag a box over anything else (such as a picture), or type a word in Find text to mark every match on every page as one undo step. Each box can be removed in the Changes list before you download. Edit text asks once per document before the file is uploaded, then finds every line, and you click a line to change it in place. At Download, one request carries the text edits and the redactions; the server removes the old content for real, so redacted pages stay selectable, and returns a report of the font it used for each edited line. Fonts exported as subsets (most Word and Google files) cannot be extended, so the server uses a close open font such as Carlito for Calibri or Liberation Sans for Arial, and says so. Text that does not fit is shrunk to at most 80%, or left unchanged and reported. Rotated, vertical and right to left lines are not editable.
- **If the server cannot be reached,** Download stops with Retry. "Download without the server steps" lists what would be left out: text edits are dropped, and redactions are done on the device by turning those pages into pictures.
- On a phone or tablet the panels sit in a drawer at the foot of the screen, opened by tapping or pulling up a bar that also holds the pages, the list of changes, Undo and Redo. The page scrolls by itself above it (`js/workspace-dock.js`).
- Dropdown lists and questions are the app's own, never the browser's (`js/sheet.js`). On a phone they are sheets that rise from the bottom and pull down to close.
- **Keep for later** is off until you press it. It then keeps that one PDF, with every change and its Undo history, in this browser's own storage (IndexedDB), and saves again as you work. Come back to Edit PDF or the home page to carry on, or press Forget this file to remove it. One PDF is kept at a time, and a second tab that opens it takes over from the first.
- Added text, images, signatures, highlights, watermarks and page numbers are always drawn on this device, on top of the file the server returns.

## Privacy

- **Tools 01 to 12, 17 to 21 and 23 to 26** never send your file anywhere. Once the page has loaded, they also work offline thanks to a service worker (the HEIC decoder joins the offline cache the first time it is used).
- **Edit text and Redact in the Edit PDF workspace** send the file to the same server, only at the moment you agree to the notice (Edit text) or press Download (Redact). Everything else in the workspace stays on this device.
- **Tools 13 to 16 and 22** send the file to the companion server ([pdf-studio-server](https://github.com/TonyMcSauce/pdf-studio-server)) over HTTPS. It is kept in a temporary folder while it is being worked on and deleted once the result is returned. For Protect and Unlock, the password is sent along with the file. Word, Excel and PowerPoint draw a preview of your PDF in the browser, and the file only travels to the server when you press Convert.
- No analytics, no ads and no cookies. The app remembers your theme and the last What's new card you saw, in local storage. A PDF is only ever kept if you press **Keep this PDF** in Edit PDF. It then stays in this browser until you press **Forget this file**, and is never uploaded because of it.
- Every library and font is bundled in `vendor/`, so the page makes no requests to third parties. A Content Security Policy enforces that, and only allows connections to the page itself and the companion server.

## How output quality is preserved

Pages are copied into the new file as real PDF objects with [pdf-lib](https://pdf-lib.js.org/), so text stays selectable and searchable, and links, fonts and vector graphics come through untouched. Rotation is saved as page metadata, which loses nothing. Text you add (Add Text, page numbers, text watermarks) is written as real, selectable text using the standard PDF fonts. Characters those fonts cannot encode fall back to an image. Images, signatures, annotations and image watermarks are drawn on a transparent layer at 3× resolution and stamped on top.

Compress never makes a file bigger: if the result would not be smaller, nothing is downloaded and your original stands.

## How photos are handled

- **HEIC** files open natively where the browser can (Safari), and otherwise through [libheif](https://github.com/strukturag/libheif) compiled to WebAssembly. It runs in a Web Worker, so large iPhone photos never freeze the page, and it is only downloaded the first time someone opens a HEIC file.
- **Rotation** from the camera is always respected, so photos never come out sideways.
- **Remove Photo Details** edits JPG, PNG and WebP files directly instead of re-saving them: the location, camera, date, XMP, IPTC and comment blocks are cut out and the compressed picture is left byte for byte untouched. A tiny orientation tag is kept so the photo still shows upright.
- **Convert Image** removes those details by default. Untick the option to carry them over (JPG output only).
- **Resize & Compress** can aim for a file size such as "under 1 MB". It finds the best quality that fits and only shrinks the picture if quality alone is not enough. Re-saving a photo in its own format and size never makes it bigger.

A page is flattened to an image in only two cases (Redact only when you choose to download without the server steps):

- **Redact.** On Download the text and pictures under each box are removed for real on the server, and the page stays selectable. If the server cannot be reached you can download without the server steps, and the pages with redactions become pictures instead.
- **Compress.** This tool re-renders pages at the quality you pick.

## Project structure

```
index.html            Layout and markup
style.css             "Proof Room" design system (light and dark themes)
js/core.js            Config, state, helpers, rendering, preview, buildPdf()
js/news.js            What's new card on the home screen: add an entry with every release
js/shell.js           Tool rail position and the header promise for each tool
js/finder.js          Tool search on the home screen
js/carry.js           The open file following from tool to tool, and what is not saved yet
js/nav.js             An address for every tool, Back and Forward
js/assemble.js        Merge, split, compress, images to PDF, organize pages
js/annotate.js        Annotate
js/text.js            Add Text and Add Image
js/watermark.js       Watermark
js/pagenumbers.js     Page numbers
js/redact.js          Redact
js/signature.js       Sign
js/croppdf.js         Crop PDF
js/txttopdf.js        TXT to PDF
js/workspace.js       Edit PDF workspace
js/workspace-server.js  Edit PDF workspace: calls to the server (lines, apply)
js/server.js          Protect, Unlock and Office conversions (server-backed)
js/imagekit.js        Photo decoding, encoding, metadata and ZIP helpers
js/heic-worker.js     HEIC decoder (runs libheif in a Web Worker)
js/photo.js           HEIC to JPG, Convert, Resize & Compress, Remove Photo Details
js/pdftoimages.js     PDF to Images
js/init.js            Main download button, start-up, service worker
js/theme-init.js      Sets the theme before first paint
vendor/               Bundled libraries and fonts
sw.js                 Offline cache
manifest.webmanifest  Install as an app (PWA)
favicon.svg, icon-*.png, og-image.png
```

Each tool lives in its own file and shares the globals set up in `core.js`. If one tool ever throws an error while loading, the others keep working.

## Libraries

| Library | Purpose |
|---|---|
| [PDF.js 3.11](https://mozilla.github.io/pdf.js/) | Render pages to canvas |
| [pdf-lib 1.17](https://pdf-lib.js.org/) | Build, copy and edit PDFs |
| [SortableJS 1.15](https://sortablejs.github.io/Sortable/) | Drag-to-reorder |
| [libheif 1.23](https://github.com/strukturag/libheif) via [libheif-js](https://github.com/catdad-experiments/libheif-js) | Decode HEIC and HEIF photos |
| [Font Awesome 6 (free)](https://fontawesome.com/) | Icons |
| Instrument Serif, Bricolage Grotesque, IBM Plex Mono | Typefaces |

All of these are served from `vendor/` (licences in `vendor/LICENSES.md`).

## Touch and pen

Drawing, redacting, signing, dragging watermarks and moving text boxes use Pointer Events, so a mouse, a pen and a finger all work the same way.

## Keyboard shortcuts

| Keys | Action |
|---|---|
| Ctrl/Cmd + S | Download the current result |
| Page Up / Page Down | Previous / next page |
| + / - | Zoom in / out |
| Arrow keys (image selected) | Nudge the image. Add Shift to resize |
| Delete (image selected) | Discard the image before placing it |

In the Edit PDF workspace:

| Keys | Action |
|---|---|
| Ctrl/Cmd + Z | Undo |
| Ctrl/Cmd + Shift + Z, or Ctrl + Y | Redo |
| Ctrl/Cmd + S | Open the Download dialog |
| Page Up / Page Down | Previous / next page |
| Delete | Remove the selected item |
| Escape | Deselect, or close a dialog |
| Arrow keys (move handle focused) | Nudge the item. Add Shift for bigger steps |

## Tests

A Playwright suite in `tests/` checks the main tools end to end (merge, page numbers, watermark, redact, compress, add image, shortcuts, every photo tool with real HEIC and JPG fixtures, PDF to Images, the Edit PDF workspace (text matching, move and resize, undo, export positions on rotated and mixed size pages, redaction), Split page lists, Crop PDF including rotated pages, TXT to PDF, Unlock and the workspace's Edit text, report and failure flows against a mocked server), that added text is real text, and that nothing contacts a third party. It runs on every push and pull request through GitHub Actions.

```bash
cd tests && npm install && npx playwright install chromium && npx playwright test
```

## Deploy on GitHub Pages

1. Go to **Settings → Pages** and set the source to the `main` branch, root folder.
2. The site goes live at `https://<username>.github.io/<repo>/`.

There's no build step: it's plain HTML, CSS and JavaScript. To point the server tools at a different backend, change `CFG.SERVER_URL` in `js/core.js`.

## Run locally

```bash
python3 -m http.server 8000
# open http://localhost:8000
```

Opening `index.html` straight from disk also works, but offline caching needs a real `http://` origin.

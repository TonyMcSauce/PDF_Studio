# First feature batch: design

Date: 2026-11-30. Status: awaiting approval. Size: a small change per feature, six features in total.

## Intent and why

Close the most visible gaps against files-editor.com (menu reviewed from the owner's screenshots) while keeping PDF Studio's main advantage: files stay on the device, tools work offline, and nothing contacts a third party. Every feature in this batch is chosen because it either runs fully in the browser or reuses a server route that already exists.

## Features

| # | Feature | Runs | Approach |
|---|---------|------|----------|
| 1 | Crop PDF | Device | New tool. Drag a rectangle on the page preview. Apply to all pages or the current page. Sets the crop box and media box with pdf-lib, so content is hidden but not destroyed, and text stays selectable. |
| 2 | Pick specific pages (Split) | Device | Add a "Pages" field to Split that accepts `1, 3, 5-8`. The existing From and To range keeps working. Output is one PDF in page order. |
| 3 | Crop Image | Device | New photo tool built on the existing photo tool framework in `js/photo.js`. Output keeps the input format, and EXIF handling follows Convert Image. |
| 4 | Rotate Image | Device | New photo tool on the same framework. Left, right and 180 degrees, with orientation baked into the pixels. |
| 5 | TXT to PDF | Device | New tool. Paste or upload text, choose page size, font size and margins. Written as real, selectable text with pdf-lib standard fonts, with line wrapping and pagination. |
| 6 | Unlock PDF | Server | New tool that calls the existing `/decrypt` route (multipart `file` and `password`, JSON reply with base64 data). Labelled as a server tool the way Protect is, and added to `SERVER_TOOLS`. |

## Goals

- Each tool follows the existing patterns: a tool card, a panel in `index.html`, a file in `js/`, a precache entry in `sw.js`, and a README row.
- Each tool gets a Playwright test next to the existing ones.
- The README privacy section stays accurate: tools 1 to 5 are "Your device", Unlock is "Conversion server".

## Non-goals

- OCR, Remove Background, Object Remover, Image Enhancer, TIFF or HEIF output, real text editing, Repair PDF and Office to PDF. These are a later round.
- No server changes. The server is not modified in this batch.
- No new third party libraries.

## Anti-goals

- Anything that sends a file off the device without the tool being labelled as a server tool.
- Anything that breaks offline use, or adds a request to a third party host. The CSP and the existing "nothing contacts a third party" test must keep passing.

## Approaches considered

1. **Six separate tool files, one per feature (chosen).** Matches how the project is already organised ("each tool lives in its own file", so one failing tool cannot break the others), and keeps each change easy to review.
2. **Fold the image tools into `photo.js` and the PDF tools into `assemble.js`.** Fewer files, but those files are already large and a load error would then affect existing tools.
3. **One generic "page tools" panel with modes.** Less markup, but it breaks the tool card pattern and makes each tool harder to find.

Image Crop and Rotate are the exception to approach 1: they plug into the existing `PHOTO_TOOLS` table in `photo.js`, because that framework already handles upload, galleries, HEIC input, ZIP download and metadata, and duplicating it would be worse.

## Calls I made (please check these)

- Crop PDF crops by setting boxes, not by flattening to an image, so quality and selectable text are kept.
- Page picking lives inside Split, not as a separate "Extract pages" card, because it is the same job.
- Unlock asks the user for the password and says plainly that the file goes to the conversion server. A wrong password shows "Incorrect password." from the server's existing message.
- New tools are numbered after the current 21 and slotted into the nearest existing group on the home page.

## Left to the builder

Exact layout and copy for each panel, the crop handle design, the default page size for TXT to PDF, the test fixtures, and the order of implementation. Suggested order: Split page picking, Unlock, Rotate Image, Crop Image, Crop PDF, TXT to PDF.

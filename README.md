# PDF Tools

**English** · [한국어](README.ko.md) · [中文](README.zh-CN.md)

Make PDFs smaller, put every page on A4 (or US Letter), turn photos into a PDF, and merge or split files, right in your browser.

**Open the app: https://tektones.github.io/pdf-tools/**

- **Nothing is uploaded.** Files are read and rewritten inside your browser. After the first visit it also works offline.
- **Photos to PDF**: JPG, PNG, WebP, GIF (first frame) and HEIC/HEIF where the browser can read it (Safari can; other browsers ask you to convert HEIC to JPG first). Each photo becomes one page, turned upright by its EXIF orientation.
- **One PDF or separate files**: mix PDFs and photos into one file, or get one output per input. In One PDF mode a grid of page thumbnails lets you drag pages into order (on a phone, press and hold first), rotate or delete pages, and sort by file name or by date taken.
- **Page size**: every page is put on A4 or US Letter, portrait or landscape to match the page. *Fit* shows the whole page with white margins; *Fill* covers the paper and crops the edges. Or keep the original size (photos then get a page in their own shape).
- **Compression**: *Standard* (150 dpi) and *Smaller* (110 dpi) save photos and scanned pages as JPEG, never above their own resolution, with optional black and white. *Original* keeps images and pages as they are (JPEG bytes unchanged, PNG stays PNG) and only changes the page size.
- **Pages with real text** stay text: they are only scaled onto the new paper, so text stays selectable and links keep working.
- **Size limit**: "Keep under ... MB" rebuilds photos and scanned pages at lower settings (down to 72 dpi) until the file fits, or tells you the smallest size it could reach.
- **Split**: by page ranges (e.g. `1-10, 11-20, 21-`) or by size (each part under ... MB). Parts are named `name_part1.pdf`, `name_part2.pdf`, ...
- If re-encoding would make a file bigger, the app keeps the images as they were and only changes the page size.
- Works on Windows, macOS, Linux, iPhone/iPad and Android in a current browser. It can be installed as an app from the browser menu.

Limits: an OCR text layer on scanned pages is not kept (run OCR again if you need to search them). Password-protected PDFs cannot be opened. A size limit can only shrink photos and scanned pages, not text pages. Very large photos are reduced to fit the browser's canvas limit when re-encoded. Everything is held in the browser's memory, so very large batches may be slow on a phone.

## How it works

[pdf.js](https://github.com/mozilla/pdf.js) reads and renders pages; [pdf-lib](https://github.com/Hopding/pdf-lib) writes the new file; photos are decoded by the browser itself. A page counts as scanned when images cover most of it and it has no visible text. Both libraries are bundled in `vendor/` (Apache-2.0 and MIT; licences included), so the page loads nothing from other sites.

To run it locally, serve this folder with any static web server, e.g. `python -m http.server`, and open http://localhost:8000.

## License

MIT

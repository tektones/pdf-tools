# PDF Tools

**English** · [한국어](README.ko.md) · [中文](README.zh-CN.md)

Make scanned PDFs smaller and put every page on A4 (or US Letter), right in your browser.

**Open the app: https://tektones.github.io/pdf-tools/**

- **Nothing is uploaded.** The PDF is read and rewritten inside your browser. After the first visit it also works offline.
- **Scanned pages** are re-encoded as JPEG at a sensible resolution (Standard 150 dpi, Smaller 110 dpi, optional black and white). Scans are never enlarged beyond their own resolution.
- **Pages with real text** stay text: they are only scaled onto the new paper size, so text stays selectable and links keep working.
- **Page size**: every page is fitted and centred on A4 or US Letter, portrait or landscape to match the page. Or keep the original size and only compress.
- If re-encoding would make a file bigger, the app falls back to resizing only.
- Works on Windows, macOS, Linux, iPhone/iPad and Android in a current browser. It can be installed as an app from the browser menu.

Limits: an OCR text layer on scanned pages is not kept (run OCR again if you need to search them). Password-protected PDFs cannot be opened.

## How it works

[pdf.js](https://github.com/mozilla/pdf.js) reads and renders pages; [pdf-lib](https://github.com/Hopding/pdf-lib) writes the new file. A page counts as scanned when images cover most of it and it has no visible text. Both libraries are bundled in `vendor/` (Apache-2.0 and MIT; licences included), so the page loads nothing from other sites.

To run it locally, serve this folder with any static web server, e.g. `python -m http.server`, and open http://localhost:8000.

## License

MIT

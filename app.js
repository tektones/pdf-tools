// PDF Tools: compress scanned PDFs and put every page on A4 / Letter, entirely in the browser.
// pdf.js reads and renders pages; pdf-lib writes the new file. Nothing is uploaded.
import * as pdfjs from './vendor/pdf.min.mjs';
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFNumber } from './vendor/pdf-lib.esm.min.js';

pdfjs.GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.mjs';
const OPS = pdfjs.OPS;

const PAPER = { a4: [595.28, 841.89], letter: [612, 792] };
const QUALITY = { std: { dpi: 150, q: 0.72 }, small: { dpi: 110, q: 0.55 } };
const MAX_SIDE = 5000;                       // canvas limit per side (Safari is strict)

// ---------- interface language ----------
const $ = s => document.querySelector(s);
const params = new URLSearchParams(location.search);
const pick = l => (l && I18N[l.slice(0, 2)] ? l.slice(0, 2) : null);
let lang = pick(params.get('lang')) || pick(localStorage.getItem('pt_ui')) || pick(localStorage.getItem('lang'))
  || pick(navigator.language) || 'en';
const t = (k, v = {}) => (I18N[lang][k] ?? I18N.en[k] ?? k).replace(/\{(\w+)\}/g, (_, x) => v[x] ?? '');
function applyLang() {
  document.documentElement.lang = lang;
  document.title = t('title');
  document.querySelectorAll('[data-t]').forEach(el => { el.textContent = t(el.dataset.t); });
  $('#ui').value = lang;
  items.forEach(renderItem);
}
$('#ui').addEventListener('change', e => { lang = e.target.value; localStorage.setItem('pt_ui', lang); applyLang(); });

// ---------- options ----------
const opts = Object.assign({ size: 'a4', q: 'std', gray: false }, JSON.parse(localStorage.getItem('pt_opts') || '{}'));
function bindSeg(id, key) {
  const seg = $(id);
  const paint = () => seg.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === opts[key]));
  seg.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    opts[key] = b.dataset.v; saveOpts(); paint();
  });
  paint();
}
const saveOpts = () => localStorage.setItem('pt_opts', JSON.stringify(opts));
bindSeg('#optSize', 'size'); bindSeg('#optQ', 'q');
$('#optGray').checked = opts.gray;
$('#optGray').addEventListener('change', e => { opts.gray = e.target.checked; saveOpts(); });

// ---------- file list ----------
const items = [];   // { file, li, state, msg, progress, url, outName, err }
let busy = false;

function addFiles(files) {
  for (const f of files) {
    if (!/\.pdf$/i.test(f.name) && f.type !== 'application/pdf') continue;
    const li = document.createElement('li');
    const it = { file: f, li, state: 'wait' };
    items.push(it); $('#list').append(li); renderItem(it);
  }
  $('#go').disabled = busy || !items.some(i => i.state === 'wait');
}

function renderItem(it) {
  const li = it.li; li.replaceChildren();
  const name = Object.assign(document.createElement('div'), { className: 'name', textContent: it.file.name });
  const info = Object.assign(document.createElement('div'), { className: 'info' });
  const act = Object.assign(document.createElement('div'), { className: 'act' });
  if (it.state === 'wait') {
    info.textContent = `${fmtSize(it.file.size)} · ${t('waiting')}`;
    const x = Object.assign(document.createElement('button'), { className: 'x', textContent: t('remove') });
    x.onclick = () => { items.splice(items.indexOf(it), 1); li.remove(); $('#go').disabled = !items.some(i => i.state === 'wait'); $('#zone').classList.toggle('has', items.length > 0); };
    act.append(x);
  } else if (it.state === 'run') {
    info.textContent = it.msg || t('reading');
  } else if (it.state === 'err') {
    info.className += ' err'; info.textContent = it.err;
  } else if (it.state === 'done') {
    const pct = Math.round((1 - it.outSize / it.file.size) * 100);
    info.append(t('done', { a: fmtSize(it.file.size), b: fmtSize(it.outSize) }) + ' · ');
    if (pct > 0) info.append(Object.assign(document.createElement('b'), { textContent: t('smaller', { p: pct }) }));
    else info.append(!it.url ? t('biggerKeep') : it.stats && it.stats.s ? t('bigger') : t('resized'));
    if (it.stats) info.append(' · ' + [it.stats.s && t('nScan', it.stats), it.stats.t && t('nText', it.stats)].filter(Boolean).join(', '));
    if (it.url) act.append(Object.assign(document.createElement('a'),
      { className: 'dl', href: it.url, download: it.outName, textContent: t('download') }));
  }
  li.append(name, info, act);
  if (it.state === 'run') {
    const p = document.createElement('progress'); p.max = 1; p.value = it.progress || 0; li.append(p);
  }
  $('#all').classList.toggle('hidden', items.filter(i => i.url).length < 2);
  $('#zone').classList.toggle('has', items.length > 0);
}

function fmtSize(n) { return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }

const drop = $('#zone');
['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
drop.addEventListener('dragleave', e => { if (!drop.contains(e.relatedTarget)) drop.classList.remove('over'); });
drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); });
drop.addEventListener('drop', e => addFiles(e.dataTransfer.files));
document.addEventListener('dragover', e => e.preventDefault());
document.addEventListener('drop', e => { e.preventDefault(); if (!drop.contains(e.target)) addFiles(e.dataTransfer.files); });
$('#file').addEventListener('change', e => { addFiles(e.target.files); e.target.value = ''; });

$('#go').addEventListener('click', async () => {
  busy = true; $('#go').disabled = true;
  for (const it of items) if (it.state === 'wait') await processItem(it);
  busy = false; $('#go').disabled = !items.some(i => i.state === 'wait');
});
$('#all').addEventListener('click', async () => {
  for (const it of items) if (it.url) { const a = document.createElement('a'); a.href = it.url; a.download = it.outName; a.click(); await sleep(400); }
});
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- page analysis ----------
// Walks the operator list to find how much of the page images cover, the images' native resolution,
// and whether the page has visible text (real text) or only invisible text (an OCR layer on a scan).
function mul(m, c) {
  return [m[0] * c[0] + m[1] * c[2], m[0] * c[1] + m[1] * c[3], m[2] * c[0] + m[3] * c[2], m[2] * c[1] + m[3] * c[3],
    m[4] * c[0] + m[5] * c[2] + c[4], m[4] * c[1] + m[5] * c[3] + c[5]];
}
async function analyze(page) {
  const ol = await page.getOperatorList();
  let ctm = [1, 0, 0, 1, 0, 0]; const stack = [];
  let cover = 0, density = 0, visibleText = 0, textMode = 0; const tmStack = [];
  const SHOW = new Set([OPS.showText, OPS.showSpacedText, OPS.nextLineShowText, OPS.nextLineSetSpacingShowText]);
  for (let i = 0; i < ol.fnArray.length; i++) {
    const fn = ol.fnArray[i], a = ol.argsArray[i];
    if (fn === OPS.save) { stack.push(ctm); tmStack.push(textMode); }
    else if (fn === OPS.restore) { ctm = stack.pop() || ctm; textMode = tmStack.pop() ?? textMode; }
    else if (fn === OPS.transform) ctm = mul(a, ctm);
    else if (fn === OPS.paintFormXObjectBegin) { stack.push(ctm); if (a && a[0]) ctm = mul(a[0], ctm); }
    else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || ctm;
    else if (fn === OPS.setTextRenderingMode) textMode = a[0];
    else if (SHOW.has(fn)) { if (textMode !== 3 && textMode !== 7) visibleText++; }
    else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintImageMaskXObject
      || fn === OPS.paintImageXObjectRepeat) {
      const area = Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]);
      cover += area;
      const w = fn === OPS.paintImageXObject ? a[1] : (a[0] && a[0].width) || 0;
      const wpt = Math.hypot(ctm[0], ctm[1]);
      if (w && wpt) density = Math.max(density, w / wpt);            // image pixels per PDF point
    }
  }
  const [x0, y0, x1, y1] = page.view;
  const pageArea = Math.abs((x1 - x0) * (y1 - y0)) || 1;
  const coverage = cover / pageArea;
  return { scan: coverage > 0.5 && visibleText < 3, density };
}

// ---------- processing ----------
async function processItem(it) {
  it.state = 'run'; it.msg = t('reading'); it.progress = 0; renderItem(it);
  try {
    const bytes = new Uint8Array(await it.file.arrayBuffer());
    const doc = await pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
    let src = null;
    try {
      src = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
      if (src.isEncrypted) src = null;                   // can't copy encrypted pages: render them instead
    } catch { src = null; }

    const n = doc.numPages, infos = [];
    for (let i = 1; i <= n; i++) {
      it.msg = t('reading'); it.progress = (i - 1) / n / 3; renderItem(it);
      const page = await doc.getPage(i);
      infos.push(await analyze(page)); page.cleanup();
    }
    const stats = { s: infos.filter(x => x.scan).length, t: infos.filter(x => !x.scan).length };

    const build = async (allowRaster) => {
      const out = await PDFDocument.create();
      const raster = infos.map(x => !src || (allowRaster && opts.q !== 'off' && x.scan));
      const keepIdx = raster.map((r, i) => (r ? -1 : i)).filter(i => i >= 0);
      // Copy all kept pages in one call so shared fonts and images are copied only once.
      const copied = keepIdx.length ? await out.copyPages(src, keepIdx) : [];
      const copiedOf = new Map(keepIdx.map((i, k) => [i, copied[k]]));
      for (let i = 1; i <= n; i++) {
        it.msg = t('page', { i, n }); it.progress = 1 / 3 + (2 / 3) * (i - 1) / n; renderItem(it);
        if (raster[i - 1]) {
          const page = await doc.getPage(i);
          await rasterPage(out, page, infos[i - 1]);
          page.cleanup();
        } else {
          const pg = out.addPage(copiedOf.get(i - 1));
          if (opts.size !== 'keep') fitPage(out, pg);
        }
      }
      it.msg = t('saving'); renderItem(it);
      return await out.save({ useObjectStreams: true });
    };

    let data = await build(true);
    if (data.length >= bytes.length && opts.q !== 'off' && src && stats.s) {
      const alt = await build(false);                    // re-encoding made it bigger: just resize instead
      if (alt.length < data.length) data = alt;
    }
    await doc.destroy();
    it.outSize = data.length; it.stats = stats;
    const resized = opts.size !== 'keep';
    if (data.length < bytes.length || resized) {
      it.url = URL.createObjectURL(new Blob([data], { type: 'application/pdf' }));
      it.outName = it.file.name.replace(/\.pdf$/i, '') + (resized ? `_${opts.size}` : '_small') + '.pdf';
    }
    it.state = 'done';
  } catch (e) {
    it.state = 'err';
    it.err = e && e.name === 'PasswordException' ? t('errPw') : t('err') + (e && e.message || e);
    console.error(e);
  }
  renderItem(it);
}

// Paper size for a page shown w x h (after rotation): same orientation as the page.
function paperFor(w, h) {
  const [a, b] = PAPER[opts.size];
  return w > h ? [b, a] : [a, b];
}

// Resize a copied (text/vector) page onto the paper: scale its content, centre it, move its links.
function fitPage(out, pg) {
  const cb = pg.getCropBox();
  const rot = ((pg.getRotation().angle % 360) + 360) % 360;
  const side = rot === 90 || rot === 270;
  const shown = side ? [cb.height, cb.width] : [cb.width, cb.height];
  let P = paperFor(shown[0], shown[1]);
  if (side) P = [P[1], P[0]];                           // work in the page's unrotated space
  const s = Math.min(P[0] / cb.width, P[1] / cb.height);
  const tx = (P[0] - cb.width * s) / 2 - s * cb.x, ty = (P[1] - cb.height * s) / 2 - s * cb.y;
  pg.scaleContent(s, s);
  pg.translateContent(tx, ty);
  for (const k of ['MediaBox', 'CropBox', 'TrimBox', 'BleedBox', 'ArtBox']) pg.node.delete(PDFName.of(k));
  pg.setMediaBox(0, 0, P[0], P[1]);
  const annots = pg.node.Annots();
  if (annots) for (let i = 0; i < annots.size(); i++) {
    const an = annots.lookup(i, PDFDict), r = an && an.lookup(PDFName.of('Rect'), PDFArray);
    if (!r || r.size() !== 4) continue;
    const v = [0, 1, 2, 3].map(j => r.lookup(j, PDFNumber).asNumber());
    an.set(PDFName.of('Rect'), out.context.obj([v[0] * s + tx, v[1] * s + ty, v[2] * s + tx, v[3] * s + ty]));
  }
}

// Render a scanned page to JPEG and place it on a new page.
async function rasterPage(out, page, info) {
  const v = page.getViewport({ scale: 1 });              // includes /Rotate and the crop box
  let P, s, dx, dy;
  if (opts.size === 'keep') { P = [v.width, v.height]; s = 1; dx = dy = 0; }
  else {
    P = paperFor(v.width, v.height);
    s = Math.min(P[0] / v.width, P[1] / v.height);
    dx = (P[0] - v.width * s) / 2; dy = (P[1] - v.height * s) / 2;
  }
  const outPage = out.addPage(P);
  const Q = QUALITY[opts.q] || QUALITY.std;
  let scale = (Q.dpi / 72) * s;                          // pixels per source point
  if (info.density) scale = Math.min(scale, info.density); // never upsample past the scan's own resolution
  scale = Math.min(scale, MAX_SIDE / v.width, MAX_SIDE / v.height);
  scale = Math.max(scale, 0.5);
  const vp = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: opts.gray });
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  if (opts.gray) {
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height), d = img.data;
    for (let i = 0; i < d.length; i += 4) { const g = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0; d[i] = d[i + 1] = d[i + 2] = g; }
    ctx.putImageData(img, 0, 0);
  }
  const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', opts.gray ? Q.q - 0.05 : Q.q));
  canvas.width = canvas.height = 0;
  const jpg = await out.embedJpg(new Uint8Array(await blob.arrayBuffer()));
  outPage.drawImage(jpg, { x: dx, y: dy, width: v.width * s, height: v.height * s });
}

applyLang();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');

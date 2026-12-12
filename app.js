// PDF Tools: compress PDFs, put every page on A4 / Letter, turn photos into a PDF, merge and split, entirely in the browser.
// pdf.js reads and renders pages; pdf-lib writes the new file. Nothing is uploaded.
import * as pdfjs from './vendor/pdf.min.mjs';
import {
  PDFDocument, PDFName, PDFDict, PDFArray, PDFNumber, degrees,
  pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject,
} from './vendor/pdf-lib.esm.min.js';

pdfjs.GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.mjs';
const OPS = pdfjs.OPS;

const PAPER = { a4: [595.28, 841.89], letter: [612, 792] };
const QUALITY = { std: { dpi: 150, q: 0.72 }, small: { dpi: 110, q: 0.55 } };
const STEPS = [[150, 0.72], [120, 0.6], [100, 0.5], [85, 0.42], [72, 0.42]];   // tried in turn for a size limit
const MAX_SIDE = 5000;                       // canvas limit per side (Safari is strict)
const MAX_PIX = 16e6;                        // canvas pixel limit (iOS)
const THUMB = 200;                           // thumbnail long side in pixels
const KEEP_LONG = 841.89;                    // "Keep original" for photos: page in the photo's shape, A4 long side
const MB = 1048576;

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
  document.querySelectorAll('[data-tp]').forEach(el => { el.placeholder = t(el.dataset.tp); });
  $('#ui').value = lang;
  items.forEach(paint);
  if (res) paint(res);
  pages.forEach(labelCell);
  paintOpts();
}
$('#ui').addEventListener('change', e => { lang = e.target.value; localStorage.setItem('pt_ui', lang); applyLang(); });

// ---------- options ----------
const DEF = { size: 'a4', fit: 'fit', q: 'std', gray: false, target: '', split: 'none', ranges: '', splitMB: '' };
const opts = Object.assign({}, DEF, JSON.parse(localStorage.getItem('pt_opts') || '{}'));
if (opts.q === 'off') opts.q = 'orig';                 // v1 name
opts.mode = 'sep'; let modeChosen = false;             // output mode is chosen per visit
const saveOpts = () => { const { mode, ...o } = opts; localStorage.setItem('pt_opts', JSON.stringify(o)); };
const segs = [];
function bindSeg(id, key) {
  const seg = $(id);
  const paintSeg = () => seg.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === opts[key]));
  seg.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b || opts[key] === b.dataset.v) return;
    opts[key] = b.dataset.v; if (key === 'mode') modeChosen = true;
    saveOpts(); optionsChanged();
  });
  segs.push(paintSeg);
}
bindSeg('#optMode', 'mode'); bindSeg('#optSize', 'size'); bindSeg('#optFit', 'fit'); bindSeg('#optQ', 'q'); bindSeg('#optSplit', 'split');
$('#optGray').checked = opts.gray;
$('#optGray').addEventListener('change', e => { opts.gray = e.target.checked; saveOpts(); optionsChanged(); });
for (const [id, key] of [['#optTarget', 'target'], ['#optRanges', 'ranges'], ['#optSplitMB', 'splitMB']]) {
  $(id).value = opts[key];
  $(id).addEventListener('input', e => { opts[key] = e.target.value.trim(); saveOpts(); optionsChanged(); });
}
function paintOpts() {
  segs.forEach(f => f());
  document.querySelectorAll('.rowFit').forEach(el => el.classList.toggle('hidden', opts.size === 'keep'));
  document.querySelectorAll('.rowGray').forEach(el => el.classList.toggle('hidden', opts.q === 'orig'));
  document.querySelectorAll('.rowRange').forEach(el => el.classList.toggle('hidden', opts.split !== 'range'));
  document.querySelectorAll('.rowSplitMB').forEach(el => el.classList.toggle('hidden', opts.split !== 'size'));
  $('#qHint').textContent = t('qHint_' + opts.q);
  const one = opts.mode === 'one';
  $('#zone').classList.toggle('one', one);
  $('#gridWrap').classList.toggle('hidden', !one || !pages.length);
  $('#out').classList.toggle('hidden', !one);
  $('#gInfo').textContent = t('nPages', { n: pages.length });
  updateButtons();
}
// Results always match the current options: changing one clears earlier results.
function optionsChanged() { clearResults(); paintOpts(); }
function clearResults() {
  for (const it of items) if (it.state === 'done') { revoke(it); it.state = 'wait'; paint(it); }
  if (res) { revoke(res); res.li.remove(); res = null; }
  updateButtons();
}
const revoke = r => { (r.outs || []).forEach(o => URL.revokeObjectURL(o.url)); r.outs = null; };
const mbOf = v => { const x = parseFloat(String(v).replace(',', '.')); return x > 0 ? x * MB : 0; };

// ---------- files and pages ----------
const items = [];   // one per input file: { id, file, kind:'pdf'|'img', li, state, ... }
const pages = [];   // the page grid, in output order: { item, idx, rot, el, thumb }
let res = null;     // the "One PDF" result row
let busy = false, nextId = 1, prepChain = Promise.resolve();

const isPdf = f => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';
const isImg = f => /^image\//.test(f.type) || /\.(jpe?g|png|webp|gif|hei[cf]|avif|bmp)$/i.test(f.name);

function addFiles(files) {
  for (const f of files) {
    const kind = isPdf(f) ? 'pdf' : isImg(f) ? 'img' : null;
    if (!kind) continue;
    const it = { id: nextId++, file: f, kind, li: document.createElement('li'), state: 'prep', infos: [], inSize: f.size, name: f.name };
    items.push(it); $('#list').append(it.li); paint(it);
    prepChain = prepChain.then(() => prepare(it));
  }
  if (!modeChosen) opts.mode = items.some(i => i.kind === 'img') ? 'one' : 'sep';
  clearResults(); paintOpts();
}

async function prepare(it) {
  if (it.dead) return;
  try {
    if (it.kind === 'pdf') {
      const bytes = new Uint8Array(await it.file.arrayBuffer());
      it.doc = await pdfjs.getDocument({ data: bytes, isEvalSupported: false }).promise;
      it.n = it.doc.numPages;
      if (it.dead) return void it.doc.destroy();
      for (let i = 0; i < it.n; i++) addPage(it, i);
    } else {
      const head = new Uint8Array(await it.file.slice(0, 262144).arrayBuffer());
      it.fmt = sniff(head, it.file);
      if (it.fmt === 'jpeg') Object.assign(it, readExif(head));
      let bmp;
      try { bmp = await decodeImage(it.file); } catch { throw { key: it.fmt === 'heic' ? 'errHeic' : 'errImg' }; }
      it.w = bmp.width; it.h = bmp.height; it.n = 1;
      const thumb = await toThumb(bmp, bmp.width, bmp.height); bmp.close();
      if (it.dead) return;
      addPage(it, 0, thumb);
    }
    it.state = 'wait';
  } catch (e) {
    it.state = 'err';
    it.err = e && e.key ? t(e.key) : e && e.name === 'PasswordException' ? t('errPw') : t('err') + (e && e.message || e);
    it.errKey = e && e.key ? e.key : e && e.name === 'PasswordException' ? 'errPw' : null;
    if (!(e && e.key)) console.error(e);
  }
  paint(it); paintOpts();
}

function removeItem(it) {
  it.dead = true;
  items.splice(items.indexOf(it), 1); it.li.remove(); revoke(it);
  for (let i = pages.length - 1; i >= 0; i--) if (pages[i].item === it) dropPage(i);
  if (it.doc) it.doc.destroy();
  clearResults(); paintOpts();
}

// ---------- rows (input files and results) ----------
function paint(r) {
  const li = r.li; li.replaceChildren(); li.className = r.state === 'err' ? 'err' : '';
  const name = Object.assign(document.createElement('div'), { className: 'name', textContent: r.res ? t('combined') : r.name });
  const info = Object.assign(document.createElement('div'), { className: 'info' });
  const act = Object.assign(document.createElement('div'), { className: 'act' });
  const pagesTxt = r.kind === 'pdf' && r.n ? ' · ' + t('nPages', { n: r.n }) : '';
  if (r.state === 'prep' || r.state === 'wait') {
    info.textContent = `${fmtSize(r.inSize)}${pagesTxt} · ${t(r.state === 'prep' ? 'preparing' : 'waiting')}`;
  } else if (r.state === 'run') {
    info.textContent = r.msg || t('reading');
  } else if (r.state === 'err') {
    info.className += ' err'; info.textContent = r.errKey ? t(r.errKey, r.errVars || {}) : r.err;
  } else if (r.state === 'done') {
    const pct = Math.round((1 - r.outSize / r.inSize) * 100);
    info.append(t('done', { a: fmtSize(r.inSize), b: fmtSize(r.outSize) }));
    const bits = [];
    if (pct > 0) bits.push(Object.assign(document.createElement('b'), { textContent: t('smaller', { p: pct }) }));
    else if (!r.res && r.kind === 'pdf') bits.push(!r.outs ? t('biggerKeep') : r.stats.s ? t('bigger') : t('resized'));
    const st = [r.stats.s && t('nScan', r.stats), r.stats.t && t('nText', r.stats), r.stats.m && t('nImg', r.stats)].filter(Boolean);
    if (st.length) bits.push(st.join(', '));
    if (r.outs && r.outs.length > 1) bits.push(t('parts', { k: r.outs.length }));
    for (const b of bits) info.append(' · ', b);
    for (const n of r.notes || []) {
      const p = Object.assign(document.createElement('div'), { className: 'note' });
      p.textContent = n.k === 'targetFail' ? t('targetFail', { a: +(n.a / MB).toFixed(2) + ' MB', b: fmtSize(n.b) }) : t('overPart', n);
      info.append(p);
    }
    if (r.outs && r.outs.length === 1) act.append(dlLink(r.outs[0], t('download')));
  }
  if (!r.res && r.state !== 'run' && r.state !== 'done' && !busy) {
    const x = Object.assign(document.createElement('button'), { className: 'x', textContent: t('remove') });
    x.onclick = () => removeItem(r);
    act.append(x);
  }
  li.append(name, info, act);
  if (r.state === 'done' && r.outs && r.outs.length > 1) {
    const links = Object.assign(document.createElement('div'), { className: 'links' });
    r.outs.forEach((o, i) => links.append(dlLink(o, `${t('part', { i: i + 1 })} · ${fmtSize(o.size)}`)));
    li.append(links);
  }
  if (r.state === 'run') {
    const p = document.createElement('progress'); p.max = 1; p.value = r.progress || 0; li.append(p);
  }
  updateButtons();
}
const dlLink = (o, text) => Object.assign(document.createElement('a'), { className: 'dl', href: o.url, download: o.name, textContent: text });

function visibleOuts() {
  return opts.mode === 'one' ? (res && res.outs) || [] : items.flatMap(i => i.outs || []);
}
function updateButtons() {
  const go = $('#go');
  const preparing = items.some(i => i.state === 'prep');
  go.disabled = busy || (opts.mode === 'one' ? !pages.length && !preparing : !items.some(i => i.state === 'wait' || i.state === 'prep'));
  $('#all').classList.toggle('hidden', visibleOuts().length < 2);
  $('#zone').classList.toggle('has', items.length > 0);
}

function fmtSize(n) { return n >= MB ? (Math.floor(n / MB * 10) / 10).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }

const drop = $('#zone');
['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { e.preventDefault(); drop.classList.add('over'); } }));
drop.addEventListener('dragleave', e => { if (!drop.contains(e.relatedTarget)) drop.classList.remove('over'); });
drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); addFiles(e.dataTransfer.files); });
document.addEventListener('dragover', e => e.preventDefault());
document.addEventListener('drop', e => { e.preventDefault(); if (!drop.contains(e.target)) addFiles(e.dataTransfer.files); });
$('#file').addEventListener('change', e => { addFiles(e.target.files); e.target.value = ''; });

$('#go').addEventListener('click', async () => {
  busy = true; document.body.classList.add('busy'); updateButtons();
  await prepChain;
  if (opts.mode === 'one') await runOne();
  else for (const it of items) if (it.state === 'wait') await processItem(it);
  busy = false; document.body.classList.remove('busy');
  items.forEach(paint); updateButtons();
});
$('#all').addEventListener('click', async () => {
  for (const o of visibleOuts()) { const a = document.createElement('a'); a.href = o.url; a.download = o.name; a.click(); await sleep(400); }
});
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- page grid ----------
const grid = $('#grid');
const io = new IntersectionObserver(es => {
  for (const e of es) if (e.isIntersecting && e.target._p && !e.target._p.thumb) { thumbQueue.push(e.target._p); pumpThumbs(); }
}, { rootMargin: '300px' });

function addPage(item, idx, thumb) {
  const p = { item, idx, rot: 0, thumb };
  const el = p.el = document.createElement('li'); el.className = 'cell'; el._p = p;
  el.innerHTML = '<div class="th"><img alt="" draggable="false"></div><div class="fn"></div><div class="meta"><span class="no"></span>'
    + '<button class="rot" type="button">↻</button><button class="del" type="button">✕</button></div>';
  if (thumb) el.querySelector('img').src = thumb; else io.observe(el);
  pages.push(p); grid.append(el); labelCell(p);
}
function labelCell(p) {
  const n = pages.indexOf(p) + 1;
  const what = p.item.kind === 'pdf' && p.item.n > 1 ? `${p.item.name} p.${p.idx + 1}` : p.item.name;
  p.el.querySelector('.no').textContent = n;
  p.el.querySelector('.fn').textContent = what;
  p.el.title = what;
  p.el.querySelector('.rot').title = t('rotate'); p.el.querySelector('.rot').ariaLabel = t('rotate');
  p.el.querySelector('.del').title = t('del'); p.el.querySelector('.del').ariaLabel = t('del');
  p.el.querySelector('img').style.transform = p.rot ? `rotate(${p.rot}deg)` : '';
}
function dropPage(i) {
  const [p] = pages.splice(i, 1);
  p.dead = true; io.unobserve(p.el); p.el.remove();
  if (p.thumb) URL.revokeObjectURL(p.thumb);
}
function gridChanged() {
  pages.forEach(p => grid.append(p.el));
  pages.forEach(labelCell);
  if (res) { revoke(res); res.li.remove(); res = null; }
  paintOpts();
}
grid.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b || busy) return;
  const p = b.closest('.cell')._p;
  if (b.classList.contains('rot')) { p.rot = (p.rot + 90) % 360; gridChanged(); }
  else if (b.classList.contains('del')) {
    dropPage(pages.indexOf(p));
    if (!pages.some(q => q.item === p.item)) removeItem(p.item); else gridChanged();
  }
});
const coll = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const byName = (a, b) => coll.compare(a.item.name, b.item.name) || a.item.id - b.item.id || a.idx - b.idx;
$('#sortName').addEventListener('click', () => { pages.sort(byName); gridChanged(); });
$('#sortDate').addEventListener('click', () => {
  const when = p => p.item.date || p.item.file.lastModified || 0;
  pages.sort((a, b) => when(a) - when(b) || byName(a, b)); gridChanged();
});
grid.addEventListener('contextmenu', e => { if (e.target.closest('.cell')) e.preventDefault(); });

// Drag to reorder with pointer events. Mouse: drag starts after a small move. Touch and pen: press and hold first,
// so that a normal swipe still scrolls the page.
let dragging = false;
grid.addEventListener('touchmove', e => { if (dragging) e.preventDefault(); }, { passive: false });
grid.addEventListener('pointerdown', e => {
  const cell = e.target.closest('.cell');
  if (!cell || busy || e.button !== 0 || e.target.closest('button')) return;
  const touch = e.pointerType !== 'mouse';
  const x0 = e.clientX, y0 = e.clientY;
  let ghost = null, timer = null, last = e, offX = 0, offY = 0;
  const begin = () => {
    const r = cell.getBoundingClientRect(); offX = x0 - r.left; offY = y0 - r.top;
    ghost = cell.cloneNode(true); ghost.classList.add('ghost'); ghost.style.width = r.width + 'px';
    document.body.append(ghost); cell.classList.add('ph'); dragging = true; place(last);
    if (touch && navigator.vibrate) navigator.vibrate(15);
  };
  const place = ev => {
    ghost.style.left = ev.clientX - offX + 'px'; ghost.style.top = ev.clientY - offY + 'px';
    const over = document.elementFromPoint(ev.clientX, ev.clientY);
    const target = over && over.closest && over.closest('.cell');
    if (target && target !== cell && target.parentNode === grid) {
      const r = target.getBoundingClientRect();
      const after = ev.clientX > r.left + r.width / 2;
      grid.insertBefore(cell, after ? target.nextSibling : target);
    }
    if (ev.clientY < 50) scrollBy(0, -14); else if (ev.clientY > innerHeight - 50) scrollBy(0, 14);
  };
  const move = ev => {
    if (ev.pointerId !== e.pointerId) return;
    last = ev;
    if (!ghost) {
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) > 6) { if (touch) end(); else begin(); }
      if (!ghost) return;
    }
    ev.preventDefault(); place(ev);
  };
  const end = () => {
    clearTimeout(timer); dragging = false;
    removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end);
    if (!ghost) return;
    ghost.remove(); cell.classList.remove('ph');
    const order = [...grid.children].map(el => el._p);
    pages.splice(0, pages.length, ...order); gridChanged();
  };
  addEventListener('pointermove', move, { passive: false }); addEventListener('pointerup', end); addEventListener('pointercancel', end);
  if (touch) timer = setTimeout(begin, 300);
});

// Thumbnails: rendered small, one at a time, only when the cell is near the screen.
const thumbQueue = []; let thumbBusy = false;
async function pumpThumbs() {
  if (thumbBusy) return; thumbBusy = true;
  while (thumbQueue.length) {
    const p = thumbQueue.shift();
    if (p.thumb || p.dead || !p.item.doc) continue;
    try {
      const page = await p.item.doc.getPage(p.idx + 1);
      const v = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: THUMB / Math.max(v.width, v.height) });
      const c = document.createElement('canvas'); c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
      const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      p.thumb = await canvasUrl(c); page.cleanup();
      if (p.dead) URL.revokeObjectURL(p.thumb); else { p.el.querySelector('img').src = p.thumb; io.unobserve(p.el); }
    } catch (e) { console.warn(e); }
  }
  thumbBusy = false;
}
async function toThumb(src, w, h) {
  const k = Math.min(1, THUMB / Math.max(w, h));
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.imageSmoothingQuality = 'high'; ctx.drawImage(src, 0, 0, c.width, c.height);
  return canvasUrl(c);
}
async function canvasUrl(c) {
  const b = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.75)); c.width = c.height = 0;
  return URL.createObjectURL(b);
}

// ---------- images ----------
function sniff(b, file) {
  const s = (o, n) => String.fromCharCode(...b.subarray(o, o + n));
  if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return 'jpeg';
  if (b[0] === 0x89 && s(1, 3) === 'PNG') return 'png';
  if (s(0, 4) === 'GIF8') return 'gif';
  if (s(0, 4) === 'RIFF' && s(8, 4) === 'WEBP') return 'webp';
  if (s(4, 4) === 'ftyp' && /^(hei[cxms]|hev[cmsx]|mif1|msf1)$/.test(s(8, 4))) return 'heic';
  if (/\.hei[cf]$/i.test(file.name) || /hei[cf]/.test(file.type)) return 'heic';
  return 'other';
}
// Orientation and date taken from a JPEG's EXIF block.
function readExif(b) {
  const r = {};
  try {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    for (let p = 2; p + 10 < b.length;) {
      if (b[p] !== 0xFF) break;
      const m = b[p + 1], len = dv.getUint16(p + 2);
      if (m === 0xDA || m === 0xD9) break;
      if (m === 0xE1 && dv.getUint32(p + 4) === 0x45786966) {          // "Exif"
        const T = p + 10, le = dv.getUint16(T) === 0x4949;
        const u16 = o => dv.getUint16(T + o, le), u32 = o => dv.getUint32(T + o, le);
        const str = (o, n) => String.fromCharCode(...b.subarray(T + o, T + o + n));
        const ifd = (o, f) => { const n = u16(o); for (let i = 0; i < n; i++) { const e = o + 2 + i * 12; f(u16(e), e); } };
        let exif = 0, dt = null, dto = null;
        ifd(u32(4), (tag, e) => {
          if (tag === 0x0112) r.orient = u16(e + 8);
          else if (tag === 0x8769) exif = u32(e + 8);
          else if (tag === 0x0132) dt = str(u32(e + 8), 19);
        });
        if (exif) ifd(exif, (tag, e) => { if (tag === 0x9003) dto = str(u32(e + 8), 19); });
        const d = (dto || dt || '').match(/(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/);
        if (d) r.date = new Date(+d[1], d[2] - 1, +d[3], +d[4], +d[5], +d[6]).getTime();
        break;
      }
      p += 2 + len;
    }
  } catch { /* unreadable EXIF: ignore */ }
  if (!(r.orient >= 1 && r.orient <= 8)) r.orient = 1;
  return r;
}
// Decoded image, already turned upright by its EXIF orientation.
async function decodeImage(file) {
  try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* try an <img> */ }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode();
    return await createImageBitmap(img);
  } finally { URL.revokeObjectURL(url); }
}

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
function startRow(r) { r.state = 'run'; r.msg = t('reading'); r.progress = 0; paint(r); }
function finishRow(r, out, base) {
  r.outSize = out.size; r.stats = out.stats; r.notes = out.notes;
  r.outs = out.parts.map((d, i) => ({
    name: out.parts.length > 1 ? `${base}_part${i + 1}.pdf` : `${base}.pdf`,
    size: d.length, url: URL.createObjectURL(new Blob([d], { type: 'application/pdf' })),
  }));
  r.state = 'done';
}
function failRow(r, e) {
  r.state = 'err'; r.errKey = e && e.key || null; r.errVars = e;
  r.err = e && e.name === 'PasswordException' ? t('errPw') : t('err') + (e && e.message || e);
  if (!r.errKey) console.error(e);
}
const baseOf = name => name.replace(/\.[^.]+$/, '');
const suffix = () => (opts.size !== 'keep' ? `_${opts.size}` : '_small');

// Separate files: one output per input file.
async function processItem(it) {
  startRow(it);
  try {
    const refs = Array.from({ length: it.n }, (_, idx) => ({ item: it, idx, rot: 0 }));
    const out = await makeOutputs(refs, it.file.size, (msg, p) => { it.msg = msg; it.progress = p; paint(it); });
    // A PDF that got no smaller and kept its page size is not offered again (same as before).
    finishRow(it, out, baseOf(it.name) + (it.kind === 'pdf' ? suffix() : ''));
    if (it.kind === 'pdf' && opts.size === 'keep' && out.size >= it.file.size && out.parts.length < 2) revoke(it);
  } catch (e) { failRow(it, e); }
  paint(it);
}

// One PDF: everything in the grid, in grid order.
async function runOne() {
  if (res) { revoke(res); res.li.remove(); }
  const refs = pages.map(p => ({ item: p.item, idx: p.idx, rot: p.rot }));
  const used = [...new Set(refs.map(r => r.item))];
  res = { res: true, li: document.createElement('li'), inSize: used.reduce((s, i) => s + i.file.size, 0) };
  $('#out').append(res.li); startRow(res);
  const r = res;
  try {
    const out = await makeOutputs(refs, r.inSize, (msg, p) => { r.msg = msg; r.progress = p; paint(r); });
    const base = used.length === 1 ? baseOf(used[0].name) + (used[0].kind === 'pdf' ? suffix() : '') : 'combined' + suffix();
    finishRow(r, out, base);
  } catch (e) { failRow(r, e); }
  paint(r);
  r.li.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

// Builds the file for a list of pages, then applies the size limit and the split.
async function makeOutputs(refs, inBytes, report) {
  const pdfItems = [...new Set(refs.filter(r => r.item.kind === 'pdf').map(r => r.item))];
  try {
    for (const it of pdfItems) {
      try {
        const src = await PDFDocument.load(new Uint8Array(await it.file.arrayBuffer()), { ignoreEncryption: true, updateMetadata: false });
        it.src = src.isEncrypted ? null : src;           // can't copy encrypted pages: render them instead
      } catch { it.src = null; }
    }
    const todo = refs.filter(r => r.item.kind === 'pdf' && !r.item.infos[r.idx]);
    for (let k = 0; k < todo.length; k++) {
      report(t('reading'), k / todo.length / 4);
      const r = todo[k], page = await r.item.doc.getPage(r.idx + 1);
      r.item.infos[r.idx] = await analyze(page); page.cleanup();
    }
    const stats = { s: 0, t: 0, m: 0 };
    for (const r of refs) stats[r.item.kind === 'img' ? 'm' : r.item.infos[r.idx].scan ? 's' : 't']++;
    const shrinkable = stats.s + stats.m > 0 || pdfItems.some(it => !it.src);

    const R0 = opts.q === 'orig' ? null : QUALITY[opts.q];
    let data = await build(refs, R0, report);
    if (R0 && data.length >= inBytes && shrinkable) {
      const alt = await build(refs, null, report);         // re-encoding made it bigger: keep the images as they were
      if (alt.length < data.length) data = alt;
    }
    const notes = [];
    const target = mbOf(opts.target);
    if (target && data.length > target) {
      if (shrinkable) for (const [dpi, q] of STEPS) {
        if (R0 && dpi >= R0.dpi) continue;
        const d = await build(refs, { dpi, q }, (msg, p) => report(t('shrinking', { d: dpi }), p));
        if (d.length < data.length) data = d;
        if (data.length <= target) break;
      }
      if (data.length > target) notes.push({ k: 'targetFail', a: target, b: data.length });
    }
    let parts = [data];
    if (opts.split === 'range' && opts.ranges) { report(t('splitting'), 1); parts = await splitRanges(data, opts.ranges); }
    else if (opts.split === 'size' && mbOf(opts.splitMB)) { report(t('splitting'), 1); parts = await splitSize(data, mbOf(opts.splitMB), notes); }
    return { size: data.length, parts, stats, notes };
  } finally {
    for (const it of pdfItems) it.src = undefined;
  }
}

// R = { dpi, q } re-encodes photos and scanned pages; R = null keeps them as they are.
async function build(refs, R, report) {
  const out = await PDFDocument.create();
  const how = r => (r.item.kind === 'img' ? 'img' : !r.item.src || (R && r.item.infos[r.idx].scan) ? 'scan' : 'copy');
  // Copy each file's kept pages in one call so shared fonts and images are copied only once.
  const groups = new Map();
  for (const r of refs) if (how(r) === 'copy') { if (!groups.has(r.item)) groups.set(r.item, []); groups.get(r.item).push(r.idx); }
  const copied = new Map();
  for (const [it, idxs] of groups) {
    const ps = await out.copyPages(it.src, idxs);
    idxs.forEach((i, k) => copied.set(it.id + ':' + i, ps[k]));
  }
  for (let k = 0; k < refs.length; k++) {
    const r = refs[k];
    report(t('page', { i: k + 1, n: refs.length }), 0.25 + 0.75 * k / refs.length);
    const h = how(r);
    if (h === 'copy') {
      const pg = out.addPage(copied.get(r.item.id + ':' + r.idx));
      if (r.rot) pg.setRotation(degrees((((pg.getRotation().angle + r.rot) % 360) + 360) % 360));
      if (opts.size !== 'keep') fitPage(out, pg);
    } else if (h === 'scan') {
      const page = await r.item.doc.getPage(r.idx + 1);
      await rasterPage(out, page, r.item.infos[r.idx], R || QUALITY.std, r.rot);
      page.cleanup();
    } else await placeImage(out, r.item, r.rot, R);
  }
  report(t('saving'), 1);
  return await out.save({ useObjectStreams: true });
}

// Paper for content shown w x h (after rotation): same orientation as the content.
function paperFor(w, h) {
  const [a, b] = PAPER[opts.size];
  return w > h ? [b, a] : [a, b];
}
// Scale that puts w x h on paper P: Fit shows all of it, Fill covers the paper and crops the edges.
const scaleFor = (P, w, h) => (opts.fit === 'fill' ? Math.max : Math.min)(P[0] / w, P[1] / h);

// Resize a copied (text/vector) page onto the paper: scale its content, centre it, move its links.
function fitPage(out, pg) {
  const cb = pg.getCropBox();
  const rot = ((pg.getRotation().angle % 360) + 360) % 360;
  const side = rot === 90 || rot === 270;
  const shown = side ? [cb.height, cb.width] : [cb.width, cb.height];
  let P = paperFor(shown[0], shown[1]);
  if (side) P = [P[1], P[0]];                           // work in the page's unrotated space
  const s = scaleFor(P, cb.width, cb.height);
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

// Render a scanned page to JPEG and place it on a new page. Only the part that shows on the paper is rendered.
async function rasterPage(out, page, info, Q, rot) {
  const rotation = (page.rotate + rot) % 360;
  const v = page.getViewport({ scale: 1, rotation });    // includes /Rotate and the crop box
  let P, s;
  if (opts.size === 'keep') { P = [v.width, v.height]; s = 1; }
  else { P = paperFor(v.width, v.height); s = scaleFor(P, v.width, v.height); }
  const vw = Math.min(v.width, P[0] / s), vh = Math.min(v.height, P[1] / s);   // visible part, in source points
  const outPage = out.addPage(P);
  let scale = (Q.dpi / 72) * s;                          // pixels per source point
  if (info.density) scale = Math.min(scale, info.density); // never upsample past the scan's own resolution
  scale = Math.min(scale, MAX_SIDE / vw, MAX_SIDE / vh);
  scale = Math.max(scale, 0.5);
  const vp = page.getViewport({ scale, rotation });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(vw * scale); canvas.height = Math.ceil(vh * scale);
  const ctx = canvas.getContext('2d', { willReadFrequently: opts.gray });
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  const ox = (v.width - vw) / 2 * scale, oy = (v.height - vh) / 2 * scale;
  await page.render({ canvasContext: ctx, viewport: vp, transform: ox || oy ? [1, 0, 0, 1, -ox, -oy] : null }).promise;
  const jpg = await out.embedJpg(await canvasJpeg(canvas, ctx, Q.q));
  outPage.drawImage(jpg, { x: (P[0] - vw * s) / 2, y: (P[1] - vh * s) / 2, width: vw * s, height: vh * s });
}

async function canvasJpeg(canvas, ctx, q) {
  if (opts.gray) {
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height), d = img.data;
    for (let i = 0; i < d.length; i += 4) { const g = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0; d[i] = d[i + 1] = d[i + 2] = g; }
    ctx.putImageData(img, 0, 0);
  }
  const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', opts.gray ? q - 0.05 : q));
  canvas.width = canvas.height = 0;
  return new Uint8Array(await blob.arrayBuffer());
}

// EXIF orientation: where a point (u, v) of the stored image (0..1, v up) appears in the upright image.
const ORIENT = {
  1: (u, v) => [u, v], 2: (u, v) => [1 - u, v], 3: (u, v) => [1 - u, 1 - v], 4: (u, v) => [u, 1 - v],
  5: (u, v) => [1 - v, 1 - u], 6: (u, v) => [v, 1 - u], 7: (u, v) => [v, u], 8: (u, v) => [1 - v, u],
};

// Put a photo on its own page.
async function placeImage(out, it, rot, R) {
  const side = rot % 180 !== 0;
  const SW = side ? it.h : it.w, SH = side ? it.w : it.h;            // shown size in image pixels
  let P, s;
  if (opts.size === 'keep') { s = KEEP_LONG / Math.max(SW, SH); P = [SW * s, SH * s]; }
  else { P = paperFor(SW, SH); s = scaleFor(P, SW, SH); }
  const page = out.addPage(P);
  if (!R) {
    // Original: JPEG bytes go in unchanged (turned upright by the drawing matrix), PNG stays PNG.
    const bytes = new Uint8Array(await it.file.arrayBuffer());
    let img, o = it.orient || 1;
    if (it.fmt === 'jpeg') { try { img = await out.embedJpg(bytes); } catch { img = null; } }
    else if (it.fmt === 'png') { try { img = await out.embedPng(bytes); o = 1; } catch { img = null; } }
    if (!img) {                                                     // WebP, GIF, HEIC…: convert at full size
      const bmp = await decodeImage(it.file); o = 1;
      const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
      const ctx = c.getContext('2d');
      if (it.fmt !== 'gif') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); }
      ctx.drawImage(bmp, 0, 0); bmp.close();
      const type = it.fmt === 'gif' ? 'image/png' : 'image/jpeg';
      const b = new Uint8Array(await (await new Promise(r => c.toBlob(r, type, 0.92))).arrayBuffer());
      c.width = c.height = 0;
      img = type === 'image/png' ? await out.embedPng(b) : await out.embedJpg(b);
    }
    const X0 = (P[0] - SW * s) / 2, Y0 = (P[1] - SH * s) / 2, DW = SW * s, DH = SH * s;
    const f = (u, v) => {
      let [x, y] = ORIENT[o](u, v);
      for (let r = rot; r > 0; r -= 90) [x, y] = [y, 1 - x];        // each step turns 90° clockwise
      return [X0 + x * DW, Y0 + y * DH];
    };
    const [e, g] = f(0, 0), [ax, ay] = f(1, 0), [cx, cy] = f(0, 1);
    const name = page.node.newXObject('Image', img.ref);
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(ax - e, ay - g, cx - e, cy - g, e, g), drawObject(name), popGraphicsState());
    return;
  }
  // Re-encode only the part that shows on the paper, at R.dpi, never above the photo's own pixels.
  const vw = Math.min(SW, P[0] / s), vh = Math.min(SH, P[1] / s);
  let k = Math.min(1, (R.dpi / 72) * s);
  k = Math.min(k, Math.sqrt(MAX_PIX / (vw * vh)), MAX_SIDE * 2 / Math.max(vw, vh));
  const bmp = await decodeImage(it.file);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(vw * k)); canvas.height = Math.max(1, Math.round(vh * k));
  const ctx = canvas.getContext('2d', { willReadFrequently: opts.gray });
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.scale(canvas.width / vw, canvas.height / vh);
  ctx.translate(-(SW - vw) / 2, -(SH - vh) / 2);
  ctx.translate(SW / 2, SH / 2); ctx.rotate(rot * Math.PI / 180);
  ctx.drawImage(bmp, -bmp.width / 2, -bmp.height / 2);
  bmp.close();
  const jpg = await out.embedJpg(await canvasJpeg(canvas, ctx, R.q));
  page.drawImage(jpg, { x: (P[0] - vw * s) / 2, y: (P[1] - vh * s) / 2, width: vw * s, height: vh * s });
}

// ---------- split ----------
async function subDoc(src, from, to) {                 // pages from..to-1 (0-based)
  const d = await PDFDocument.create();
  const ps = await d.copyPages(src, Array.from({ length: to - from }, (_, i) => from + i));
  ps.forEach(p => d.addPage(p));
  return d.save({ useObjectStreams: true });
}
function parseRanges(str, n) {
  const out = [];
  for (const raw of str.split(/[,;]+/).map(s => s.trim()).filter(Boolean)) {
    const m = raw.match(/^(\d*)\s*[-–~]\s*(\d*)$/) || raw.match(/^(\d+)$/);
    if (!m) throw { key: 'errRange', r: raw };
    const a = m[1] ? +m[1] : 1, b = m.length > 2 ? (m[2] ? +m[2] : n) : a;
    if (a < 1 || b < a) throw { key: 'errRange', r: raw };
    if (a <= n) out.push([a, Math.min(b, n)]);
  }
  if (!out.length) throw { key: 'errRange', r: str };
  return out;
}
async function splitRanges(data, str) {
  const src = await PDFDocument.load(data);
  const parts = [];
  for (const [a, b] of parseRanges(str, src.getPageCount())) parts.push(await subDoc(src, a - 1, b));
  return parts;
}
// Greedy by page: each part takes as many following pages as fit under the limit (found by doubling, then halving).
async function splitSize(data, limit, notes) {
  if (data.length <= limit) return [data];
  const src = await PDFDocument.load(data), n = src.getPageCount();
  const parts = [];
  for (let a = 0; a < n;) {
    let ok = a + 1, okData = await subDoc(src, a, a + 1), bad = 0;
    if (okData.length > limit) notes.push({ k: 'overPart', p: a + 1 });
    else {
      for (let step = 2; ok < n; step *= 2) {
        const b = Math.min(n, a + step), d = await subDoc(src, a, b);
        if (d.length <= limit) { ok = b; okData = d; } else { bad = b; break; }
      }
      while (bad && bad - ok > 1) {
        const m = (ok + bad) >> 1, d = await subDoc(src, a, m);
        if (d.length <= limit) { ok = m; okData = d; } else bad = m;
      }
    }
    parts.push(okData); a = ok;
  }
  return parts;
}

applyLang();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');

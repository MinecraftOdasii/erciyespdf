(() => {
'use strict';
const pdfjsLib = window['pdfjs-dist/build/pdf'];
pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';

const NS = 'http://www.w3.org/2000/svg';
const FONT = 'Arial, "Liberation Sans", "DejaVu Sans", sans-serif';
const $ = (s) => document.querySelector(s);
const viewer = $('#viewer'), pagesEl = $('#pages'), thumbsEl = $('#thumbs'), mainEl = $('#main');
const pageInput = $('#pageInput');

const COLORS = ['#111111', '#d62828', '#1d4ed8', '#15803d', '#f59e0b', '#ffeb3b'];
const SIZES = { pen: [2, 4, 8], hl: [14, 24, 36], text: [16, 24, 36], eraser: [16, 28, 44] };
const THUMB_W = 150;

const state = {
  pdf: null, bytes: null, name: '', n: 0, zoom: 1, fit: 'width', cur: -1,
  pages: [], thumbs: [],
  edit: false, tool: 'pan', sizeIdx: 1,
  colors: { text: '#111111', pen: '#1d4ed8', hl: '#ffeb3b' },
  anns: {}, hist: ['{}'], hi: 0, savedHi: 0,
};
const dirty = () => state.hi !== state.savedHi;

/* ---------- yardımcılar ---------- */
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}
const busy = (b) => { $('#busy').hidden = !b; };

/* ---------- PDF açma ---------- */
async function openPdf(data, name) {
  if (state.pdf && dirty() && !confirm('Kaydedilmemiş değişiklikler var. Yeni dosya yine de açılsın mı?')) return;
  busy(true);
  try {
    const bytes = new Uint8Array(data);
    const pdf = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
    const recs = new Array(pdf.numPages);
    for (let s = 0; s < pdf.numPages; s += 40) {
      const len = Math.min(40, pdf.numPages - s);
      await Promise.all(Array.from({ length: len }, async (_, j) => {
        const page = await pdf.getPage(s + j + 1);
        const vp = page.getViewport({ scale: 1 });
        recs[s + j] = { page, w: vp.width, h: vp.height };
      }));
    }
    if (state.pdf) { try { state.pdf.destroy(); } catch (e) {} }
    state.pdf = pdf; state.bytes = bytes; state.name = name || 'belge.pdf'; state.n = pdf.numPages;
    state.anns = {}; state.hist = ['{}']; state.hi = 0; state.savedHi = 0;
    build(recs);
  } catch (err) {
    console.error(err);
    toast(err && err.name === 'PasswordException' ? 'Şifreli PDF dosyaları desteklenmiyor.' : 'PDF açılamadı.');
  } finally { busy(false); }
}

function build(recs) {
  pagesEl.innerHTML = ''; thumbsEl.innerHTML = ''; state.pages = []; state.thumbs = [];
  recs.forEach((r, i) => {
    const div = document.createElement('div'); div.className = 'page'; div.dataset.i = i;
    const ann = document.createElement('div'); ann.className = 'ann'; div.appendChild(ann);
    pagesEl.appendChild(div);
    state.pages.push({ ...r, div, ann, canvas: null, key: null, tok: 0, task: null });

    const t = document.createElement('div'); t.className = 'thumb';
    const box = document.createElement('div'); box.className = 'tbox';
    box.style.width = THUMB_W + 'px'; box.style.height = Math.round(THUMB_W * r.h / r.w) + 'px';
    const num = document.createElement('div'); num.className = 'tnum'; num.textContent = i + 1;
    t.append(box, num); t.addEventListener('click', () => goTo(i));
    thumbsEl.appendChild(t);
    state.thumbs.push({ div: t, box, canvas: null, key: null, tok: 0, task: null });
  });
  sr.texts = null; sr.hits = []; sr.idx = -1; sr.q = ''; updateSearchUI();
  mainEl.classList.add('loaded');
  $('#fileName').textContent = state.name; document.title = state.name + ' — Erciyes PDF';
  $('#pageTotal').textContent = '/ ' + state.n; pageInput.max = state.n;
  state.fit = 'width'; state.cur = -1;
  state.zoom = computeFit(); layout();
  viewer.scrollTop = 0; viewer.scrollLeft = 0; thumbsEl.scrollTop = 0;
  updateZoomLabel(); updateVisible(); updateCurrent(); updateThumbs(); updateEditUI();
}

/* ---------- yerleşim & render ---------- */
function computeFit() {
  const p = state.pages[0]; if (!p) return 1;
  let z = (viewer.clientWidth - 44) / p.w;
  if (state.fit === 'page') z = Math.min(z, (viewer.clientHeight - 36) / p.h);
  return Math.max(0.2, Math.min(5, z));
}
function layout() {
  const z = state.zoom;
  for (const p of state.pages) {
    p.div.style.width = p.w * z + 'px'; p.div.style.height = p.h * z + 'px';
    if (p.canvas) { p.canvas.style.width = p.w * z + 'px'; p.canvas.style.height = p.h * z + 'px'; }
  }
}
async function renderPage(p) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const key = state.zoom + '|' + dpr;
  if (p.key === key) return;
  p.key = key; const tok = ++p.tok;
  let s = state.zoom * dpr;
  while (p.w * s * p.h * s > 16e6) s *= 0.9;
  const vp = p.page.getViewport({ scale: s });
  const c = document.createElement('canvas');
  c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
  c.style.width = p.w * state.zoom + 'px'; c.style.height = p.h * state.zoom + 'px';
  if (p.task) { try { p.task.cancel(); } catch (e) {} }
  p.task = p.page.render({ canvasContext: c.getContext('2d'), viewport: vp });
  try { await p.task.promise; } catch (e) { if (tok === p.tok) p.key = null; return; }
  if (tok !== p.tok) return;
  if (p.canvas) p.canvas.remove();
  p.div.insertBefore(c, p.ann); p.canvas = c;
}
function release(p) {
  p.tok++; if (p.task) { try { p.task.cancel(); } catch (e) {} }
  if (p.canvas) { p.canvas.width = 0; p.canvas.remove(); p.canvas = null; }
  p.key = null;
}
function updateVisible() {
  const top = viewer.scrollTop, h = viewer.clientHeight, bot = top + h;
  for (const p of state.pages) {
    const t = p.div.offsetTop, b = t + p.div.offsetHeight;
    if (b > top - h && t < bot + h) renderPage(p);
    else if (p.canvas && (b < top - 3 * h || t > bot + 3 * h)) release(p);
  }
}
async function renderThumb(i) {
  const th = state.thumbs[i], p = state.pages[i];
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (th.key === dpr) return; th.key = dpr; const tok = ++th.tok;
  const vp = p.page.getViewport({ scale: THUMB_W / p.w * dpr });
  const c = document.createElement('canvas'); c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
  const task = p.page.render({ canvasContext: c.getContext('2d'), viewport: vp }); th.task = task;
  try { await task.promise; } catch (e) { if (tok === th.tok) th.key = null; return; }
  if (tok !== th.tok) return;
  if (th.canvas) th.canvas.remove(); th.box.appendChild(c); th.canvas = c;
}
function updateThumbs() {
  const top = thumbsEl.scrollTop, h = thumbsEl.clientHeight, bot = top + h;
  state.thumbs.forEach((th, i) => {
    const t = th.div.offsetTop, b = t + th.div.offsetHeight;
    if (b > top - h && t < bot + h) renderThumb(i);
    else if (th.canvas && (b < top - 4 * h || t > bot + 4 * h)) {
      th.tok++; th.canvas.width = 0; th.canvas.remove(); th.canvas = null; th.key = null;
    }
  });
}
function updateCurrent() {
  if (!state.pages.length) return;
  const y = viewer.scrollTop + viewer.clientHeight * 0.35;
  let c = 0;
  for (let i = 0; i < state.pages.length; i++) { if (state.pages[i].div.offsetTop <= y) c = i; else break; }
  if (c === state.cur) return;
  state.cur = c;
  if (document.activeElement !== pageInput) pageInput.value = c + 1;
  state.thumbs.forEach((t, i) => t.div.classList.toggle('cur', i === c));
  const t = state.thumbs[c].div;
  if (t.offsetTop < thumbsEl.scrollTop + 8 || t.offsetTop + t.offsetHeight > thumbsEl.scrollTop + thumbsEl.clientHeight - 8) {
    thumbsEl.scrollTop = t.offsetTop - thumbsEl.clientHeight / 2 + t.offsetHeight / 2;
  }
}
function goTo(i) {
  i = Math.max(0, Math.min(state.n - 1, i));
  if (!state.pages[i]) return;
  viewer.scrollTop = state.pages[i].div.offsetTop - 12;
}
let raf = 0;
viewer.addEventListener('scroll', () => {
  if (!raf) raf = requestAnimationFrame(() => { raf = 0; updateVisible(); updateCurrent(); });
});
let traf = 0;
thumbsEl.addEventListener('scroll', () => {
  if (!traf) traf = requestAnimationFrame(() => { traf = 0; updateThumbs(); });
});

/* ---------- yakınlaştırma ---------- */
function updateZoomLabel() { $('#zoomLabel').textContent = (state.zoom * 100).toLocaleString('tr-TR', { maximumFractionDigits: 1 }) + '%'; }
function setZoom(z, anchor) {
  if (!state.pdf) return;
  z = Math.max(0.2, Math.min(5, z));
  const vw = viewer.clientWidth, vh = viewer.clientHeight;
  const a = anchor || { cx: viewer.scrollLeft + vw / 2, cy: viewer.scrollTop + vh / 2, mx: vw / 2, my: vh / 2 };
  let pi = 0;
  for (let i = 0; i < state.pages.length; i++) { if (state.pages[i].div.offsetTop <= a.cy) pi = i; else break; }
  const pd = state.pages[pi].div;
  const frac = (a.cy - pd.offsetTop) / Math.max(pd.offsetHeight, 1);
  const xr = a.cx / Math.max(viewer.scrollWidth, 1);
  state.zoom = z; layout();
  viewer.scrollTop = pd.offsetTop + frac * pd.offsetHeight - a.my;
  viewer.scrollLeft = xr * viewer.scrollWidth - a.mx;
  renderAllOverlays(); paintSearch(); updateVisible(); updateCurrent(); updateZoomLabel();
}
function applyFit(mode) { state.fit = mode; if (state.pdf) setZoom(computeFit()); }
function manualZoom(f) { state.fit = null; setZoom(state.zoom * f); }

let ro;
new ResizeObserver(() => {
  clearTimeout(ro);
  ro = setTimeout(() => { if (state.pdf && state.fit) setZoom(computeFit()); else updateVisible(); }, 120);
}).observe(viewer);

/* iki parmakla yakınlaştırma (dokunmatik) */
let pinch = null;
const tdist = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
const tmid = (a, b) => {
  const r = viewer.getBoundingClientRect();
  return [(a.clientX + b.clientX) / 2 - r.left, (a.clientY + b.clientY) / 2 - r.top];
};
viewer.addEventListener('touchstart', (e) => {
  if (e.touches.length !== 2 || !state.pdf) return;
  const [a, b] = e.touches, [mx, my] = tmid(a, b);
  pinch = { d0: tdist(a, b) || 1, z0: state.zoom, ratio: 1, lmx: mx, lmy: my, cx: viewer.scrollLeft + mx, cy: viewer.scrollTop + my };
  pagesEl.style.transformOrigin = pinch.cx + 'px ' + pinch.cy + 'px';
  cancelGesture();
}, { passive: true });
viewer.addEventListener('touchmove', (e) => {
  if (!pinch || e.touches.length !== 2) return;
  const [a, b] = e.touches, [mx, my] = tmid(a, b);
  pinch.ratio = Math.max(0.2 / pinch.z0, Math.min(5 / pinch.z0, tdist(a, b) / pinch.d0));
  if (e.cancelable) {
    viewer.scrollLeft -= mx - pinch.lmx; viewer.scrollTop -= my - pinch.lmy;
    e.preventDefault();
  }
  pinch.lmx = mx; pinch.lmy = my;
  pagesEl.style.transform = 'scale(' + pinch.ratio + ')';
}, { passive: false });
function endPinch(e) {
  if (!pinch || e.touches.length >= 2) return;
  const p = pinch; pinch = null;
  pagesEl.style.transform = ''; pagesEl.style.transformOrigin = '';
  if (Math.abs(p.ratio - 1) > 0.01) { state.fit = null; setZoom(p.z0 * p.ratio, { cx: p.cx, cy: p.cy, mx: p.lmx, my: p.lmy }); }
}
viewer.addEventListener('touchend', endPinch);
viewer.addEventListener('touchcancel', endPinch);
viewer.addEventListener('wheel', (e) => {
  if (!e.ctrlKey || !state.pdf) return;
  e.preventDefault();
  const r = viewer.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
  state.fit = null;
  setZoom(state.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1), { cx: viewer.scrollLeft + mx, cy: viewer.scrollTop + my, mx, my });
}, { passive: false });

/* ---------- düzenleme: model ---------- */
function pathD(pts) {
  if (pts.length < 2) { const p = pts[0]; return `M${p[0]} ${p[1]}l0.01 0`; }
  let d = `M${pts[0][0]} ${pts[0][1]}`;
  for (let i = 1; i < pts.length - 1; i++) {
    d += `Q${pts[i][0]} ${pts[i][1]} ${(pts[i][0] + pts[i + 1][0]) / 2} ${(pts[i][1] + pts[i + 1][1]) / 2}`;
  }
  const l = pts[pts.length - 1];
  return d + `L${l[0]} ${l[1]}`;
}
function pushHistory() {
  state.hist = state.hist.slice(0, state.hi + 1);
  state.hist.push(JSON.stringify(state.anns)); state.hi = state.hist.length - 1; updateEditUI();
}
function restore() { state.anns = JSON.parse(state.hist[state.hi]); renderAllOverlays(); updateEditUI(); }
function undo() { blurEditing(); if (state.hi > 0) { state.hi--; restore(); } }
function redo() { blurEditing(); if (state.hi < state.hist.length - 1) { state.hi++; restore(); } }
function updateEditUI() {
  $('#btnUndo').disabled = state.hi === 0;
  $('#btnRedo').disabled = state.hi >= state.hist.length - 1;
  $('#btnSave').disabled = !state.pdf || !dirty();
}
function makeTxt(a, i, k) {
  const d = document.createElement('div'); d.className = 'txt'; d.dataset.k = k;
  d.style.left = a.x * state.zoom + 'px'; d.style.top = a.y * state.zoom + 'px';
  d.style.fontSize = a.size * state.zoom + 'px'; d.style.color = a.color; d.textContent = a.text;
  return d;
}
function renderOverlay(i) {
  const p = state.pages[i]; if (!p) return;
  p.ann.innerHTML = '';
  const list = state.anns[i] || [];
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${p.w} ${p.h}`); svg.setAttribute('preserveAspectRatio', 'none');
  list.forEach((a) => { if (a.type === 'stroke') svg.appendChild(strokeEl(a)); });
  p.ann.appendChild(svg);
  list.forEach((a, k) => { if (a.type === 'text') p.ann.appendChild(makeTxt(a, i, k)); });
}
function strokeEl(a) {
  const el = document.createElementNS(NS, 'path');
  el.setAttribute('d', pathD(a.pts)); el.setAttribute('fill', 'none'); el.setAttribute('stroke', a.color);
  el.setAttribute('stroke-width', a.width); el.setAttribute('stroke-linecap', 'round');
  el.setAttribute('stroke-linejoin', 'round'); el.setAttribute('opacity', a.alpha);
  return el;
}
function renderAllOverlays() {
  state.pages.forEach((p, i) => { if (state.anns[i] || p.ann.firstChild) renderOverlay(i); });
}
function removeAnn(i, k) {
  state.anns[i].splice(k, 1); if (!state.anns[i].length) delete state.anns[i]; renderOverlay(i);
}
function toPt(e, i) {
  const r = state.pages[i].div.getBoundingClientRect();
  return [+((e.clientX - r.left) / state.zoom).toFixed(2), +((e.clientY - r.top) / state.zoom).toFixed(2)];
}

/* ---------- düzenleme: araçlar ---------- */
function setTool(t) {
  blurEditing(); state.tool = t;
  document.querySelectorAll('.tool').forEach((b) => b.classList.toggle('active', b.dataset.tool === t));
  viewer.classList.toggle('draw', t === 'pen' || t === 'hl' || t === 'eraser');
  viewer.dataset.tool = t;
  $('#colorGrp').hidden = !(t in state.colors); $('#sizeGrp').hidden = t === 'pan';
  renderSwatches(); renderSizes();
}
function renderSwatches() {
  const g = $('#colorGrp'); g.innerHTML = '';
  if (!(state.tool in state.colors)) return;
  COLORS.forEach((c) => {
    const b = document.createElement('button'); b.className = 'swatch' + (state.colors[state.tool] === c ? ' sel' : '');
    b.style.background = c; b.setAttribute('aria-label', 'Renk ' + c);
    b.onclick = () => { state.colors[state.tool] = c; renderSwatches(); };
    g.appendChild(b);
  });
}
function renderSizes() {
  const g = $('#sizeGrp'); g.innerHTML = '';
  if (state.tool === 'pan') return;
  [10, 18, 28].forEach((d, idx) => {
    const b = document.createElement('button'); b.className = 'szbtn' + (state.sizeIdx === idx ? ' sel' : '');
    b.innerHTML = `<i style="width:${d}px;height:${d}px"></i>`; b.setAttribute('aria-label', 'Boyut ' + (idx + 1));
    b.onclick = () => { state.sizeIdx = idx; renderSizes(); };
    g.appendChild(b);
  });
}
function toggleEdit(on) {
  blurEditing(); state.edit = on;
  document.body.classList.toggle('editing', on);
  $('#editbar').hidden = !on; $('#btnEdit').classList.toggle('on', on);
  setTool('pan'); updateEditUI();
}
function blurEditing() {
  const a = document.activeElement;
  if (a && a.classList && a.classList.contains('txt')) a.blur();
}
function editText(i, k, isNew) {
  const a = state.anns[i][k];
  const el = state.pages[i].ann.querySelector(`.txt[data-k="${k}"]`); if (!el) return;
  el.contentEditable = 'plaintext-only'; el.focus();
  const sel = getSelection(), r = document.createRange(); r.selectNodeContents(el); r.collapse(false);
  sel.removeAllRanges(); sel.addRange(r);
  el.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') el.blur(); });
  el.addEventListener('blur', () => {
    const v = el.innerText.replace(/\n+$/, '');
    if (!v.trim()) { removeAnn(i, k); if (!isNew) pushHistory(); }
    else if (isNew || v !== a.text) { a.text = v; renderOverlay(i); pushHistory(); }
    else renderOverlay(i);
  }, { once: true });
}

const pointers = new Map();
let stroke = null, dragTxt = null, erasing = null, tap = null, multi = false;

function cancelGesture() {
  if (stroke) { stroke.el.remove(); stroke = null; }
  if (erasing && erasing.changed) pushHistory();
  erasing = null; tap = null;
  if (dragTxt) { if (dragTxt.moved) pushHistory(); dragTxt = null; }
}
function segDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
  let t = l ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l : 0; t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}
function eraseAt(i, pt) {
  const list = state.anns[i]; if (!list) return;
  const r = SIZES.eraser[state.sizeIdx] / 2 / state.zoom;
  let changed = false;
  for (let k = list.length - 1; k >= 0; k--) {
    const a = list[k]; if (a.type !== 'stroke') continue;
    const lim = r + a.width / 2; let hit = false;
    if (a.pts.length === 1) hit = Math.hypot(pt[0] - a.pts[0][0], pt[1] - a.pts[0][1]) < lim;
    for (let j = 0; j < a.pts.length - 1 && !hit; j++) hit = segDist(pt, a.pts[j], a.pts[j + 1]) < lim;
    if (hit) { list.splice(k, 1); changed = true; }
  }
  if (changed) {
    if (!list.length) delete state.anns[i];
    renderOverlay(i); if (erasing) erasing.changed = true;
  }
}

pagesEl.addEventListener('pointerdown', (e) => {
  if (!state.edit || state.tool === 'pan') return;
  pointers.set(e.pointerId, e);
  if (pointers.size > 1) { multi = true; cancelGesture(); return; }
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const pageEl = e.target.closest('.page'); if (!pageEl) return;
  const act = document.activeElement;
  if (act && act.classList && act.classList.contains('txt') && !e.target.closest('.txt')) { act.blur(); return; }
  const i = +pageEl.dataset.i, t = state.tool, txtEl = e.target.closest('.txt');
  if (txtEl && txtEl.isContentEditable) return;
  const pt = toPt(e, i);
  if (t === 'text') {
    if (txtEl) {
      const a = state.anns[i][+txtEl.dataset.k];
      dragTxt = { i, k: +txtEl.dataset.k, a, el: txtEl, sx: e.clientX, sy: e.clientY, ox: a.x, oy: a.y, moved: false };
      txtEl.setPointerCapture(e.pointerId);
    } else tap = { i, pt, sx: e.clientX, sy: e.clientY };
  } else if (t === 'eraser') {
    if (txtEl) { removeAnn(i, +txtEl.dataset.k); pushHistory(); return; }
    erasing = { i, changed: false }; pagesEl.setPointerCapture(e.pointerId); eraseAt(i, pt);
  } else {
    const hl = t === 'hl';
    const a = { type: 'stroke', color: state.colors[t], width: SIZES[t][state.sizeIdx], alpha: hl ? 0.35 : 1, pts: [pt] };
    if (!state.pages[i].ann.firstChild) renderOverlay(i);
    const el = strokeEl(a); state.pages[i].ann.querySelector('svg').appendChild(el);
    stroke = { i, a, el }; pagesEl.setPointerCapture(e.pointerId);
  }
  e.preventDefault();
});
pagesEl.addEventListener('pointermove', (e) => {
  if (multi || !pointers.has(e.pointerId)) return;
  if (stroke) {
    const pt = toPt(e, stroke.i), l = stroke.a.pts[stroke.a.pts.length - 1];
    if (Math.hypot(pt[0] - l[0], pt[1] - l[1]) * state.zoom > 1.2) {
      stroke.a.pts.push(pt); stroke.el.setAttribute('d', pathD(stroke.a.pts));
    }
  } else if (erasing) eraseAt(erasing.i, toPt(e, erasing.i));
  else if (dragTxt) {
    const dx = e.clientX - dragTxt.sx, dy = e.clientY - dragTxt.sy;
    if (!dragTxt.moved && Math.hypot(dx, dy) > 8) dragTxt.moved = true;
    if (dragTxt.moved) {
      dragTxt.a.x = +(dragTxt.ox + dx / state.zoom).toFixed(2); dragTxt.a.y = +(dragTxt.oy + dy / state.zoom).toFixed(2);
      dragTxt.el.style.left = dragTxt.a.x * state.zoom + 'px'; dragTxt.el.style.top = dragTxt.a.y * state.zoom + 'px';
    }
  } else if (tap && Math.hypot(e.clientX - tap.sx, e.clientY - tap.sy) > 10) tap = null;
});
function pointerEnd(e) {
  if (!pointers.has(e.pointerId)) return;
  pointers.delete(e.pointerId);
  if (pointers.size > 0) return;
  if (multi) { multi = false; return; }
  const cancelled = e.type === 'pointercancel';
  if (stroke) {
    if (cancelled) stroke.el.remove();
    else { (state.anns[stroke.i] = state.anns[stroke.i] || []).push(stroke.a); pushHistory(); }
    stroke = null;
  } else if (erasing) { if (erasing.changed) pushHistory(); erasing = null; }
  else if (dragTxt) {
    const d = dragTxt; dragTxt = null;
    if (d.moved) pushHistory(); else if (!cancelled) editText(d.i, d.k, false);
  } else if (tap) {
    const t = tap; tap = null;
    if (!cancelled) {
      const a = { type: 'text', x: Math.max(0, t.pt[0] - 4), y: Math.max(0, t.pt[1] - SIZES.text[state.sizeIdx] / 2),
        size: SIZES.text[state.sizeIdx], color: state.colors.text, text: '' };
      (state.anns[t.i] = state.anns[t.i] || []).push(a);
      renderOverlay(t.i); editText(t.i, state.anns[t.i].length - 1, true);
    }
  }
}
pagesEl.addEventListener('pointerup', pointerEnd);
pagesEl.addEventListener('pointercancel', pointerEnd);

/* ---------- kaydetme ---------- */
function drawAnns(ctx, list) {
  for (const a of list) {
    ctx.save();
    if (a.type === 'stroke') {
      ctx.globalAlpha = a.alpha; ctx.strokeStyle = a.color; ctx.lineWidth = a.width;
      ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.stroke(new Path2D(pathD(a.pts)));
    } else {
      ctx.fillStyle = a.color; ctx.font = `${a.size}px ${FONT}`; ctx.textBaseline = 'alphabetic';
      const lh = a.size * 1.25, m = ctx.measureText('Hg');
      const A = m.fontBoundingBoxAscent || a.size * 0.9, D = m.fontBoundingBoxDescent || a.size * 0.25;
      a.text.split('\n').forEach((ln, j) => ctx.fillText(ln, a.x, a.y + j * lh + (lh - (A + D)) / 2 + A));
    }
    ctx.restore();
  }
}
async function save() {
  if (!state.pdf) return;
  blurEditing(); busy(true);
  try {
    const doc = await PDFLib.PDFDocument.load(state.bytes, { ignoreEncryption: true });
    const pgs = doc.getPages(), S = 3; let skipped = 0;
    for (const k of Object.keys(state.anns)) {
      const i = +k, list = state.anns[k], p = state.pages[i];
      if (!list.length || !pgs[i]) continue;
      if (pgs[i].getRotation().angle !== 0) { skipped++; continue; }
      const c = document.createElement('canvas');
      c.width = Math.round(p.w * S); c.height = Math.round(p.h * S);
      const ctx = c.getContext('2d'); ctx.scale(S, S); drawAnns(ctx, list);
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      const img = await doc.embedPng(new Uint8Array(await blob.arrayBuffer()));
      const { width, height } = pgs[i].getSize();
      pgs[i].drawImage(img, { x: 0, y: 0, width, height });
    }
    const out = await doc.save();
    const path = await window.native.saveDialog(state.name.replace(/\.pdf$/i, '') + '_duzenlendi.pdf', out);
    if (path) { state.savedHi = state.hi; updateEditUI(); toast(skipped ? 'Kaydedildi (döndürülmüş ' + skipped + ' sayfa atlandı)' : 'Kaydedildi'); }
  } catch (err) { console.error(err); toast('Kaydedilemedi.'); }
  finally { busy(false); }
}

/* ---------- arama ---------- */
const sr = { texts: null, hits: [], idx: -1, q: '' };
const norm = (t) => t.replace(/[İIı]/g, 'i').toLowerCase();
async function ensureText() {
  if (sr.texts) return true;
  busy(true);
  try {
    const out = [];
    for (let i = 0; i < state.n; i++) {
      const tc = await state.pages[i].page.getTextContent();
      out.push(tc.items.filter((it) => it.str));
    }
    sr.texts = out; return true;
  } catch (err) { console.error(err); toast('Arama yapılamadı.'); return false; }
  finally { busy(false); }
}
async function runSearch() {
  if (!state.pdf) return;
  const q = norm($('#searchInput').value.trim());
  sr.q = q; sr.hits = []; sr.idx = -1;
  if (!q) { updateSearchUI(); paintSearch(); return; }
  if (!(await ensureText())) return;
  sr.texts.forEach((items, i) => {
    const vp = state.pages[i].page.getViewport({ scale: 1 });
    items.forEach((it) => {
      const t = norm(it.str); let from = 0, j;
      while ((j = t.indexOf(q, from)) >= 0) {
        const m = pdfjsLib.Util.transform(vp.transform, it.transform), fh = Math.hypot(m[2], m[3]);
        sr.hits.push({ i, x: m[4] + it.width * (j / t.length), y: m[5] - fh * 0.85, w: it.width * (q.length / t.length), h: fh * 1.1 });
        from = j + q.length;
      }
    });
  });
  if (!sr.hits.length) { updateSearchUI(); paintSearch(); toast('Sonuç bulunamadı'); return; }
  const k = sr.hits.findIndex((h) => h.i >= Math.max(0, state.cur));
  sr.idx = k < 0 ? 0 : k; gotoHit();
}
function gotoHit() {
  const h = sr.hits[sr.idx]; if (!h) return;
  paintSearch(); updateSearchUI();
  const p = state.pages[h.i];
  viewer.scrollTop = Math.max(0, p.div.offsetTop + h.y * state.zoom - viewer.clientHeight / 3);
  const hx = h.x * state.zoom + p.div.offsetLeft;
  if (hx < viewer.scrollLeft || hx > viewer.scrollLeft + viewer.clientWidth - 60) viewer.scrollLeft = hx - viewer.clientWidth / 3;
}
function navHit(d) {
  if (!sr.hits.length) return;
  sr.idx = (sr.idx + d + sr.hits.length) % sr.hits.length; gotoHit();
}
function paintSearch() {
  const by = {};
  sr.hits.forEach((h, k) => { (by[h.i] = by[h.i] || []).push([h, k]); });
  state.pages.forEach((p, i) => {
    let L = p.div.querySelector(':scope > .sl');
    if (!by[i]) { if (L) L.remove(); return; }
    if (!L) { L = document.createElement('div'); L.className = 'sl'; p.div.appendChild(L); }
    L.innerHTML = '';
    by[i].forEach(([h, k]) => {
      const d = document.createElement('div'); d.className = 'shit' + (k === sr.idx ? ' cur' : '');
      d.style.left = h.x * state.zoom + 'px'; d.style.top = h.y * state.zoom + 'px';
      d.style.width = h.w * state.zoom + 'px'; d.style.height = h.h * state.zoom + 'px';
      L.appendChild(d);
    });
  });
}
function updateSearchUI() {
  $('#searchCount').textContent = sr.hits.length ? (sr.idx + 1) + ' / ' + sr.hits.length : (sr.q ? '0 sonuç' : '');
}
function toggleSearch(on) {
  $('#searchbar').hidden = !on; $('#btnSearch').classList.toggle('on', on);
  if (on) { const i = $('#searchInput'); i.focus(); i.select(); }
  else { sr.hits = []; sr.idx = -1; sr.q = ''; paintSearch(); updateSearchUI(); }
}
$('#btnSearch').onclick = () => toggleSearch($('#searchbar').hidden);
$('#searchClose').onclick = () => toggleSearch(false);
$('#searchGo').onclick = runSearch;
$('#searchPrev').onclick = () => navHit(-1);
$('#searchNext').onclick = () => navHit(1);
$('#searchInput').addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Escape') toggleSearch(false);
  else if (e.key === 'Enter') {
    if (norm($('#searchInput').value.trim()) !== sr.q || !sr.hits.length) runSearch(); else navHit(e.shiftKey ? -1 : 1);
  }
});

/* ---------- açılır menüler ---------- */
let openPop = null;
function closePop() { if (openPop) { openPop.remove(); openPop = null; } }
function showPop(btn, name, items, alignRight) {
  if (openPop && openPop.dataset.for === name) { closePop(); return; }
  closePop();
  const pop = document.createElement('div'); pop.className = 'pop'; pop.dataset.for = name;
  items.forEach((it) => {
    if (it === '-') { pop.appendChild(document.createElement('hr')); return; }
    const b = document.createElement('button'); b.textContent = it.label;
    b.onclick = () => { closePop(); it.fn(); };
    pop.appendChild(b);
  });
  document.body.appendChild(pop);
  const r = btn.getBoundingClientRect();
  pop.style.top = r.bottom + 6 + 'px';
  if (alignRight) pop.style.right = Math.max(8, innerWidth - r.right) + 'px'; else pop.style.left = r.left + 'px';
  openPop = pop;
}
document.addEventListener('pointerdown', (e) => {
  if (openPop && !e.target.closest('.pop') && !e.target.closest('#btnZoom,#btnMenu')) closePop();
}, true);

/* ---------- yan panel (önizlemeler) ---------- */
const store = { get: (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } },
                set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} } };
function applySide() {
  const left = store.get('ep.sideLeft') === '1';
  mainEl.classList.toggle('side-left', left);
  document.body.classList.toggle('side-right', !left);
}
function toggleSidebar() {
  mainEl.classList.toggle('nosidebar'); updateThumbs();
}
applySide();

/* ---------- arayüz bağlantıları ---------- */
async function pickFile() { const f = await window.native.openDialog(); if (f) openPdf(f.data, f.name); }
$('#btnOpen2').onclick = pickFile;
$('#btnSidebar').onclick = toggleSidebar;
pageInput.addEventListener('change', () => { goTo((parseInt(pageInput.value, 10) || 1) - 1); pageInput.blur(); });
pageInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') pageInput.blur(); e.stopPropagation(); });
$('#btnZoom').onclick = () => showPop($('#btnZoom'), 'zoom', [
  { label: 'Genişliğe sığdır', fn: () => applyFit('width') },
  { label: 'Sayfaya sığdır', fn: () => applyFit('page') },
  '-',
  ...[50, 75, 100, 125, 150, 200, 300, 400].map((v) => ({ label: v + '%', fn: () => { state.fit = null; setZoom(v / 100); } })),
], false);
$('#btnMenu').onclick = () => showPop($('#btnMenu'), 'menu', [
  { label: 'PDF aç…', fn: pickFile },
  { label: 'PDF içinde ara', fn: () => toggleSearch(true) },
  '-',
  { label: mainEl.classList.contains('side-left') ? 'Önizlemeleri sağa taşı' : 'Önizlemeleri sola taşı',
    fn: () => { store.set('ep.sideLeft', mainEl.classList.contains('side-left') ? '0' : '1'); applySide(); } },
  { label: mainEl.classList.contains('nosidebar') ? 'Önizlemeleri göster' : 'Önizlemeleri gizle', fn: toggleSidebar },
  '-',
  { label: 'Erciyes PDF hakkında', fn: () => toast('Erciyes PDF 1.0 — akıllı tahta uyumlu PDF okuyucu') },
], true);
$('#btnEdit').onclick = () => toggleEdit(!state.edit);
document.querySelectorAll('.tool').forEach((b) => { b.onclick = () => setTool(b.dataset.tool); });
$('#btnUndo').onclick = undo; $('#btnRedo').onclick = redo; $('#btnSave').onclick = save;

document.addEventListener('keydown', (e) => {
  const a = document.activeElement;
  if (a && (a.isContentEditable || a.tagName === 'INPUT')) return;
  if (e.ctrlKey && e.key.toLowerCase() === 'o') { e.preventDefault(); pickFile(); }
  else if (e.ctrlKey && e.key.toLowerCase() === 'f') { e.preventDefault(); toggleSearch(true); }
  else if (e.ctrlKey && (e.key === '=' || e.key === '+')) { e.preventDefault(); manualZoom(1.25); }
  else if (e.ctrlKey && e.key === '-') { e.preventDefault(); manualZoom(0.8); }
  else if (e.ctrlKey && e.key === '0') { e.preventDefault(); applyFit('width'); }
  else if (state.edit && e.ctrlKey && e.key.toLowerCase() === 's') { e.preventDefault(); save(); }
  else if (state.edit && e.ctrlKey && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
  else if (state.edit && e.ctrlKey && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
  else if (e.key === 'PageDown') { e.preventDefault(); viewer.scrollBy({ top: viewer.clientHeight * 0.9 }); }
  else if (e.key === 'PageUp') { e.preventDefault(); viewer.scrollBy({ top: -viewer.clientHeight * 0.9 }); }
  else if (e.key === 'Home') goTo(0);
  else if (e.key === 'End') goTo(state.n - 1);
});
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', async (e) => {
  e.preventDefault();
  const f = e.dataTransfer.files[0];
  if (f && /\.pdf$/i.test(f.name)) openPdf(await f.arrayBuffer(), f.name);
});
window.addEventListener('contextmenu', (e) => { if (state.edit && state.tool !== 'pan') e.preventDefault(); });

window.native.onOpenFile((f) => openPdf(f.data, f.name));
window.native.getInitialFile().then((f) => { if (f) openPdf(f.data, f.name); });
updateEditUI();
})();

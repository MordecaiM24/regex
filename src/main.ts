import '@fontsource/roboto/latin-300.css';
import { compile, layout, type Graph, type GNode } from './regex';
import { Lightning } from './lightning';
import { FLASH_TIME, Sim, type Fx } from './sim';

const FONT = 'Roboto, "Helvetica Neue", Helvetica, Arial, sans-serif';
const REF_S = 121.3; // node spacing in the reference layout
const DEFAULT_RE = 'hi (foo|bar|baz) !+';

const glCanvas = document.getElementById('gl') as HTMLCanvasElement;
const uiCanvas = document.getElementById('ui') as HTMLCanvasElement;
const reInput = document.getElementById('re') as HTMLInputElement;
const strInput = document.getElementById('str') as HTMLInputElement;
const ctx = uiCanvas.getContext('2d')!;

const lightning = new Lightning(glCanvas);

// ---- state -----------------------------------------------------------------

let graph: Graph;
let sim: Sim;
let reError = false;
let active: HTMLInputElement = strInput;
let usedRegexField = false;
let fontReady = false;

// view: everything is laid out in "design" units, then scaled by `zoom`
let W = 0, H = 0, dpr = 1, zoom = 1, DW = 0, DH = 0;
let S = REF_S;
const unit = () => S / REF_S;

let baseline = 467;
const gapRe = 120, gapStr = 102;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

// effects come later; for now a dead thread just flashes its node
const fx: Fx = {
  explode() {},
  splash() {},
};

function setGraph(g: Graph) {
  graph = g;
  relayout();
  sim = new Sim(graph, fx, unit);
  sim.replay(strInput.value);
  sim.snap();
}

function relayout() {
  const marginX = 86;
  const below = gapRe + gapStr + 31;
  S = Math.min(REF_S, (DW - 2 * marginX) / Math.max(1, graph.cols - 1));
  if (graph.rows > 1) S = Math.min(S, Math.max((DH - below - 74) / (graph.rows - 1), 34));
  const above = (graph.rows - 1) * S + S * 0.372 + 14;
  baseline = Math.max(Math.min(DH - below, (DH - above - below) / 2 + above), above);
  const graphW = (graph.cols - 1) * S;
  layout(graph, (DW - graphW) / 2, baseline, S);
  lightning.setGraph(graph, unit());
}

function resize() {
  W = window.innerWidth; H = window.innerHeight;
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  zoom = clamp(Math.min(W / 1386, H / 720), 0.5, 1.6);
  DW = W / zoom; DH = H / zoom;
  for (const c of [glCanvas, uiCanvas]) {
    c.width = Math.round(W * dpr); c.height = Math.round(H * dpr);
  }
  if (graph) { relayout(); sim.snap(); }
}

function onRegexChange() {
  try {
    const g = compile(reInput.value);
    reError = false;
    setGraph(g);
  } catch {
    reError = true; // keep showing the last good machine
  }
}

// ---- text lines ------------------------------------------------------------

interface Line { x: number; base: number; size: number; glyphs: string[]; xs: number[]; off: number; }

const widths = new Map<string, number>();
function charWidth(ch: string): number {
  // measured once at 100px, scaled as needed
  let w = widths.get(ch);
  if (w === undefined) {
    ctx.font = `300 100px ${FONT}`;
    w = ctx.measureText(ch).width / 100;
    if (fontReady) widths.set(ch, w);
  }
  return w;
}

/** Lay a text line out glyph by glyph: light sans, generously tracked. */
function lineFor(input: HTMLInputElement): Line {
  const isRe = input === reInput;
  const text = isRe ? '/' + input.value + '/' : input.value;
  const x = 70;
  let size = 31;
  const track = 0.172;
  let total = 0;
  const glyphs = [...text];
  for (const g of glyphs) total += charWidth(g) + track;
  const room = DW - 2 * x - 20;
  if (total * size > room) size = Math.max(10, room / total);
  const xs: number[] = [];
  let pen = x;
  for (const g of glyphs) {
    xs.push(pen);
    pen += (charWidth(g) + track) * size;
  }
  xs.push(pen);
  return { x, base: baseline + (isRe ? gapRe : gapRe + gapStr), size, glyphs, xs, off: isRe ? 1 : 0 };
}

function drawLine(input: HTMLInputElement) {
  const isRe = input === reInput;
  const L = lineFor(input);
  ctx.font = `300 ${L.size}px ${FONT}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = isRe && reError ? '#ff8a73' : '#ffffff';
  for (let i = 0; i < L.glyphs.length; i++) ctx.fillText(L.glyphs[i], L.xs[i], L.base);
  if (active === input) {
    // the caret: a low ^ where the next character will go
    const col = (input.selectionEnd ?? 0) + L.off;
    const cx = L.xs[col] + L.size * 0.1;
    const top = L.base + L.size * 0.16, h = L.size * 0.34, w = L.size * 0.23;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = Math.max(1.1, L.size * 0.062);
    ctx.beginPath();
    ctx.moveTo(cx - w, top + h); ctx.lineTo(cx, top); ctx.lineTo(cx + w, top + h);
    ctx.stroke();
  }
}

// ---- nodes -----------------------------------------------------------------

type RGB = [number, number, number];
interface Pal { outer: RGB; inner: RGB; line: RGB; }
const CYAN: Pal = { outer: [26, 204, 226], inner: [27, 205, 220], line: [13, 139, 154] };
const GREEN: Pal = { outer: [20, 255, 112], inner: [27, 250, 111], line: [14, 196, 88] };
const CURSOR: Pal = { outer: [26, 208, 220], inner: [24, 205, 217], line: [15, 150, 169] };
const HOT: RGB = [250, 255, 214];

const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const css = (c: RGB, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;

function disc(x: number, y: number, r: number, pal: Pal, heat: number, ringAlpha: number, inner: number) {
  if (r < 0.5) return;
  const outer = mix(pal.outer, HOT, heat), inn = mix(pal.inner, HOT, heat), line = mix(pal.line, HOT, heat * 0.8);
  // translucent outer band lets the lightning underneath glint through
  ctx.fillStyle = css(outer, ringAlpha);
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = css(line, 0.35);
  ctx.lineWidth = Math.max(0.6, r * 0.045);
  ctx.beginPath(); ctx.arc(x, y, r - ctx.lineWidth / 2, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = css(inn);
  ctx.beginPath(); ctx.arc(x, y, r * inner, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = css(line, 0.7);
  ctx.lineWidth = Math.max(0.7, r * 0.06);
  ctx.beginPath(); ctx.arc(x, y, r * inner, 0, Math.PI * 2); ctx.stroke();
}

function label(n: GNode, r: number) {
  if (!n.label || n.label === ' ') return;
  const len = n.label.length;
  const size = Math.min(S * 0.26, (r * 1.75) / (len * 0.56));
  ctx.font = `300 ${size}px ${FONT}`;
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(n.label, n.x, n.y + size * 0.03);
}

function drawScene() {
  ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, 0, 0);
  ctx.clearRect(0, 0, DW, DH);

  const r = S * 0.25;
  for (const n of graph.nodes) {
    const green = n.kind === 'accept' || sim.matched.has(n.id);
    const heat = Math.pow((sim.flash.get(n.id) ?? 0) / FLASH_TIME, 1.5) * 0.85;
    disc(n.x, n.y, r, green ? GREEN : CYAN, heat, 0.9, 0.72);
  }
  const cr = S * 0.372;
  for (const c of sim.ghosts) disc(c.x, c.y, cr * Math.max(0, c.scale), CURSOR, 0, 0.96, 0.78);
  for (const c of sim.cursors) disc(c.x, c.y, cr * c.scale, CURSOR, 0, 0.96, 0.78);
  for (const n of graph.nodes) label(n, r);

  drawLine(reInput);
  drawLine(strInput);

  if (!usedRegexField) {
    ctx.font = `300 14px ${FONT}`;
    ctx.fillStyle = 'rgba(160, 170, 195, 0.32)';
    ctx.textAlign = 'right';
    ctx.fillText('type to match  ·  tab to edit the regex', DW - 24, DH - 22);
  }
}

// ---- input -----------------------------------------------------------------

function focusField(f: HTMLInputElement) {
  active = f;
  if (f === reInput) usedRegexField = true;
  if (document.activeElement !== f) f.focus({ preventScroll: true });
}

strInput.addEventListener('input', () => sim.setText(strInput.value));
reInput.addEventListener('input', onRegexChange);

window.addEventListener('keydown', (e) => {
  if (e.key === 'Tab') {
    e.preventDefault();
    focusField(active === strInput ? reInput : strInput);
    return;
  }
  if (document.activeElement !== active) focusField(active);
});

uiCanvas.addEventListener('mousedown', (e) => e.preventDefault()); // keep the hidden input focused
window.addEventListener('focus', () => focusField(active));
window.addEventListener('resize', resize);

// ---- boot ------------------------------------------------------------------

reInput.value = DEFAULT_RE;
resize();
setGraph(compile(reInput.value));
focusField(strInput);

let last = performance.now();
let boltTime = 17;
function frame(now: number) {
  const dt = Math.max(0, Math.min(0.05, (now - last) / 1000));
  last = now;
  sim.update(dt);
  boltTime += dt;
  lightning.draw(boltTime, DW, DH);
  drawScene();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
document.fonts?.load(`300 30px ${FONT}`).then(() => { widths.clear(); fontReady = true; }, () => { fontReady = true; });

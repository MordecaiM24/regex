import '@fontsource/roboto/latin-300.css';
import { compile, layout, type Graph, type GNode } from './regex';
import { Lightning } from './lightning';
import { Particles } from './particles';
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
const particles = new Particles();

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

// "comically explosive" mode: whatever was chosen last time
let comical = (() => { try { return localStorage.getItem('boom') === '1'; } catch { return false; } })();

// blasts knock nodes about; they spring back (offset x,y and velocity x,y per node)
let koff = new Float32Array(0), kvel = new Float32Array(0), kActive = false;

function blast(x: number, y: number, power: number, radius: number) {
  for (const n of graph.nodes) {
    let dx = n.x - x, dy = n.y - y;
    const d = Math.hypot(dx, dy);
    if (d >= radius) continue;
    if (d < 1) { dx = Math.random() - 0.5; dy = -1; } // ground zero: hop
    const f = power * (1 - d / radius) ** 2 / Math.max(1, Math.hypot(dx, dy));
    kvel[n.id * 2] += dx * f; kvel[n.id * 2 + 1] += dy * f;
    kActive = true;
  }
}

function updateKicks(dt: number) {
  if (!kActive) return;
  let energy = 0;
  for (let i = 0; i < koff.length; i++) {
    kvel[i] += (-260 * koff[i] - 9 * kvel[i]) * dt;
    koff[i] += kvel[i] * dt;
    energy += Math.abs(koff[i]) + Math.abs(kvel[i]) * 0.05;
  }
  if (energy < 0.08) { koff.fill(0); kvel.fill(0); kActive = false; }
  lightning.setGraph(graph, unit(), kActive ? koff : undefined); // the bolts stay attached
}

const fx: Fx = {
  explode(n) {
    const k = unit();
    if (comical) { particles.kaboom(n.x, n.y, k); blast(n.x, n.y, 950 * k, 420 * k); }
    else { particles.explode(n.x, n.y, k); blast(n.x, n.y, 120 * k, 190 * k); }
  },
  splash(x, y) {
    const k = unit();
    particles.splash(x, y, k);
    if (comical) { particles.fireworks(x, y, k); blast(x, y, 300 * k, 260 * k); }
  },
  match(n) {
    if (!comical) return;
    particles.pop(n.x, n.y, unit());
    kvel[n.id * 2 + 1] -= 260 * unit(); kActive = true; // a happy little hop
  },
  wipeout() {
    if (!comical) return;
    // no threads left: the whole machine goes up, domino style
    const k = unit(), g = graph;
    const nodes = [...g.nodes].sort((a, b) => a.x - b.x);
    const step = Math.min(0.035, 1.2 / nodes.length);
    nodes.forEach((n, i) => particles.later(0.14 + i * step, () => {
      if (g !== graph) return;
      particles.explode(n.x, n.y, k * 0.8, true);
      particles.shake = Math.min(46, particles.shake + 2.5);
      kvel[n.id * 2] += (Math.random() - 0.5) * 500 * k; kvel[n.id * 2 + 1] -= (200 + Math.random() * 500) * k;
      kActive = true;
    }));
    particles.finale(DW / 2, DH * 0.4, k);
  },
};

function setComical(on: boolean) {
  comical = on;
  try { localStorage.setItem('boom', on ? '1' : '0'); } catch { /* private mode */ }
}

function setGraph(g: Graph) {
  graph = g;
  relayout();
  koff = new Float32Array(graph.nodes.length * 2); kvel = new Float32Array(graph.nodes.length * 2); kActive = false;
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

function label(n: GNode, r: number, ox: number, oy: number) {
  if (!n.label || n.label === ' ') return;
  const len = n.label.length;
  const size = Math.min(S * 0.26, (r * 1.75) / (len * 0.56));
  ctx.font = `300 ${size}px ${FONT}`;
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(n.label, n.x + ox, n.y + oy + size * 0.03);
}

let toggleRect = { x: 0, y: 0, w: 0, h: 0 };
let toggleHover = false;
let pageTint = '';

function drawScene(now: number) {
  ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, 0, 0);
  ctx.clearRect(0, 0, DW, DH);

  const r = S * 0.25;
  for (const n of graph.nodes) {
    const green = n.kind === 'accept' || sim.matched.has(n.id);
    const heat = Math.pow((sim.flash.get(n.id) ?? 0) / FLASH_TIME, 1.5) * 0.85;
    disc(n.x + koff[n.id * 2], n.y + koff[n.id * 2 + 1], r, green ? GREEN : CYAN, heat, 0.9, 0.72);
  }
  const cr = S * 0.372;
  for (const c of sim.ghosts) disc(c.x + koff[c.node * 2], c.y + koff[c.node * 2 + 1], cr * Math.max(0, c.scale), CURSOR, 0, 0.96, 0.78);
  for (const c of sim.cursors) disc(c.x + koff[c.node * 2], c.y + koff[c.node * 2 + 1], cr * c.scale, CURSOR, 0, 0.96, 0.78);
  for (const n of graph.nodes) label(n, r, koff[n.id * 2], koff[n.id * 2 + 1]);
  particles.floor = DH - 3;
  particles.textRoom = DW * 0.86;
  particles.draw(ctx);

  drawLine(reInput);
  drawLine(strInput);

  if (!usedRegexField) {
    ctx.font = `300 14px ${FONT}`;
    ctx.fillStyle = 'rgba(160, 170, 195, 0.32)';
    ctx.textAlign = 'right';
    ctx.fillText('type to match  ·  tab to edit the regex', DW - 24, DH - 22);
  }

  // the explosiveness switch, top right
  const text = comical ? '\u{1F4A5} explosions: COMICAL' : '\u{1F4A5} explosions: normal';
  ctx.font = `${comical ? 400 : 300} 14px ${FONT}`;
  ctx.textAlign = 'right';
  const tw = ctx.measureText(text).width;
  const tx = DW - 24, ty = 34;
  toggleRect = { x: tx - tw - 12, y: ty - 14 * 1.4, w: tw + 24, h: 14 * 2.3 };
  if (comical) {
    const pulse = 0.82 + 0.18 * Math.sin(now / 160);
    ctx.fillStyle = `rgba(255, ${150 + 50 * pulse | 0}, 70, ${pulse})`;
  } else {
    ctx.fillStyle = `rgba(160, 170, 195, ${toggleHover ? 0.95 : 0.45})`;
  }
  ctx.fillText(text, tx, ty);

  // full-screen flash; the page behind is tinted to match so a shaken canvas shows no edges
  const gl = particles.glare > 0.004 ? particles.glare : 0;
  if (gl) {
    ctx.fillStyle = `rgba(255, 238, 205, ${gl})`;
    ctx.fillRect(0, 0, DW, DH);
  }
  const page = gl ? `rgb(${23 + (255 - 23) * gl | 0}, ${24 + (238 - 24) * gl | 0}, ${32 + (205 - 32) * gl | 0})` : '';
  if (page !== pageTint) { pageTint = page; document.documentElement.style.background = document.body.style.background = page; }

  // screen shake: the page behind the canvases is the same colour, so they can just be shoved around
  const sh = particles.shake;
  const tf = sh > 0.3
    ? `translate(${((Math.random() * 2 - 1) * sh).toFixed(1)}px, ${((Math.random() * 2 - 1) * sh).toFixed(1)}px) rotate(${((Math.random() * 2 - 1) * sh * 0.0007).toFixed(4)}rad)`
    : '';
  if (glCanvas.style.transform !== tf) { glCanvas.style.transform = tf; uiCanvas.style.transform = tf; }
}

// ---- input -----------------------------------------------------------------

function fxDemo(x: number, y: number) {
  const k = Math.max(0.6, unit()) * 0.8;
  particles.kaboom(x, y, k);
  blast(x, y, 700 * k, 900 * k);
}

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

const inToggle = (x: number, y: number) =>
  x >= toggleRect.x && x <= toggleRect.x + toggleRect.w && y >= toggleRect.y && y <= toggleRect.y + toggleRect.h;

uiCanvas.addEventListener('mousedown', (e) => e.preventDefault()); // keep the hidden input focused
uiCanvas.addEventListener('mousemove', (e) => {
  toggleHover = inToggle(e.clientX / zoom, e.clientY / zoom);
  uiCanvas.style.cursor = toggleHover ? 'pointer' : 'default';
});
uiCanvas.addEventListener('click', (e) => {
  const x = e.clientX / zoom, y = e.clientY / zoom;
  if (inToggle(x, y)) {
    setComical(!comical);
    // a taste of what you just signed up for
    if (comical) fxDemo(toggleRect.x + toggleRect.w * 0.3, toggleRect.y + toggleRect.h / 2 + 150 * Math.max(0.6, unit()));
  }
  focusField(active);
});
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
  particles.update(dt);
  updateKicks(dt);
  boltTime += dt * (1 + 3.5 * particles.surge); // bolts thrash faster while things are blowing up
  lightning.draw(boltTime, DW, DH, 0, 0, particles.surge);
  drawScene(now);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
document.fonts?.load(`300 30px ${FONT}`).then(() => { widths.clear(); fontReady = true; }, () => { fontReady = true; });

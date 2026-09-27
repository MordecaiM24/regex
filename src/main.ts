import '@fontsource/roboto/latin-300.css';
import '@fontsource/roboto/latin-400.css';
import '@fontsource/roboto/greek-300.css'; // for the Σ on implicit nodes
import { compile, layout, LOOP_RISE, type Graph, type GNode } from './regex';
import { Lightning } from './lightning';
import { Particles } from './particles';
import { FLASH_TIME, Sim, type Fx } from './sim';

const FONT = 'Roboto, "Helvetica Neue", Helvetica, Arial, sans-serif';
const REF_S = 121.3; // node spacing in the reference layout
const DEFAULT_RE = '^hi (foo|bar|baz) !+$';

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
let reError = '';                   // why the regex doesn't parse (the last good machine stays up)
let spans: [number, number][] = []; // the parts of the line egrep would colour in
let active: HTMLInputElement = strInput;
let usedRegexField = false;
let fontReady = false;

// view: everything is laid out in "design" units, then scaled by `zoom`
let W = 0, H = 0, dpr = 1, zoom = 1, DW = 0, DH = 0;
let S = REF_S;
const unit = () => S / REF_S;
const coarse = matchMedia('(pointer: coarse)').matches;

// vertical rhythm below the baseline (tightens up when the window is short,
// e.g. a phone with its keyboard open)
let baseline = 467, gapRe = 120, gapStr = 102;

// camera: when the machine is wider than the window, the view pans to follow
// the live threads (or your finger)
let camX = 0, camMax = 0, camManual = false, focusX = 0;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

const params = new URLSearchParams(location.search);

// "comically explosive" mode: ?boom=1 in the URL, else whatever was chosen last time
const stored = (() => { try { return localStorage.getItem('boom'); } catch { return null; } })();
let comical = params.has('boom') ? params.get('boom') === '1' : stored === '1';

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
    particles.finale(camX + DW / 2, DH * 0.4, k);
  },
};

function setComical(on: boolean) {
  comical = on;
  try { localStorage.setItem('boom', on ? '1' : '0'); } catch { /* private mode */ }
  syncUrl();
}

reInput.value = params.get('re') ?? DEFAULT_RE;
strInput.value = params.get('s') ?? '';

function setGraph(g: Graph) {
  graph = g;
  relayout();
  koff = new Float32Array(graph.nodes.length * 2); kvel = new Float32Array(graph.nodes.length * 2); kActive = false;
  sim = new Sim(graph, fx, unit);
  sim.replay(strInput.value);
  sim.snap();
  spans = sim.spans(strInput.value);
  focusX = graph.nodes[graph.starts[0]].x;
  camManual = false;
  camX = camTarget();
}

function relayout() {
  const marginX = Math.min(86, DW * 0.09);
  const roomy = clamp((DH - 420) / 300, 0, 1);
  gapRe = 78 + 42 * roomy; gapStr = 62 + 40 * roomy;
  const below = gapRe + gapStr + 16 + 15 * roomy; // 253 in the reference frame

  // nodes never get smaller than a comfortable tap-sized dot; if the machine
  // doesn't fit at that size, the camera pans instead
  const minS = Math.min(REF_S, 58 / zoom);
  S = Math.min(REF_S, Math.max((DW - 2 * marginX) / Math.max(1, graph.cols - 1), minS));
  // headroom over the top row: a cursor, or a self-loop if one sits up there
  const loopOnTop = graph.edges.some((e) => e.from === e.to && graph.nodes[e.from].row === graph.rows - 1);
  const head = loopOnTop ? LOOP_RISE + 0.2 : 0.372;
  if (graph.rows > 1) S = Math.min(S, Math.max((DH - below - 38) / (graph.rows - 1 + head), 34 / zoom));

  // the reference frame is 1386x720 with the baseline 253 above the bottom;
  // taller windows keep that bottom-heavy feel instead of hugging the floor
  const above = (graph.rows - 1 + head) * S + 14;
  baseline = Math.max(Math.min(DH - below, (DH - above - below) / 2 + above + 83 * roomy), above);

  const graphW = (graph.cols - 1) * S;
  const overflow = graphW + 2 * marginX > DW + 1;
  camMax = overflow ? graphW + 2 * marginX - DW : 0;
  layout(graph, overflow ? marginX : (DW - graphW) / 2, baseline, S);
  lightning.setGraph(graph, unit());
}

function camTarget(): number {
  if (!camMax) return 0;
  // follow the thread that has got furthest (an unanchored search always
  // keeps one parked at the start); with none left, stay where the last one died
  let hi = -Infinity;
  for (const c of sim.cursors) hi = Math.max(hi, graph.nodes[c.node].x);
  if (hi > -Infinity) focusX = hi;
  return clamp(focusX - DW * 0.6, 0, camMax);
}

let tallest = 0; // tallest viewport seen: lets us tell when a soft keyboard is up
function keyboardUp() { return H < tallest - 120; }

function resize() {
  const vv = window.visualViewport;
  const w = window.innerWidth, h = vv ? vv.height : window.innerHeight;
  for (const c of [glCanvas, uiCanvas]) {
    c.style.top = (vv ? vv.offsetTop : 0) + 'px';
    c.style.height = h + 'px';
  }
  if (w === W && h === H) return;
  if (w !== W) tallest = 0; // rotated
  W = w; H = h;
  tallest = Math.max(tallest, H);
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  // phones in portrait get a fixed, readable scale (it must not change when the keyboard opens)
  const floor = W < 700 ? 0.68 : 0.5;
  zoom = clamp(Math.min(W / 1386, H / 720), floor, 1.6);
  DW = W / zoom; DH = H / zoom;
  for (const c of [glCanvas, uiCanvas]) {
    c.width = Math.round(W * dpr); c.height = Math.round(H * dpr);
  }
  if (graph) { relayout(); sim.snap(); camX = camTarget(); }
}

function onRegexChange() {
  try {
    const g = compile(reInput.value);
    reError = '';
    setGraph(g);
  } catch (err) {
    reError = err instanceof Error ? err.message : 'invalid regex';
  }
  syncUrl();
}

function syncUrl() {
  const q = new URLSearchParams();
  if (reInput.value !== DEFAULT_RE) q.set('re', reInput.value);
  if (strInput.value) q.set('s', strInput.value);
  if (comical) q.set('boom', '1');
  const qs = q.toString();
  history.replaceState(null, '', qs ? '?' + qs : location.pathname);
}

// ---- text lines ------------------------------------------------------------

interface Line { x: number; base: number; size: number; glyphs: string[]; xs: number[]; cs: number[]; off: number; }

/** One entry per UTF-16 unit (matching input selection offsets); a surrogate pair is drawn by its first half. */
function glyphsOf(text: string): string[] {
  const out: string[] = [];
  for (const ch of text) { out.push(ch); for (let k = 1; k < ch.length; k++) out.push(''); }
  return out;
}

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
  const x = Math.min(70, DW * 0.06);
  let size = 31;
  const track = 0.172;
  let total = 0;
  const glyphs = glyphsOf(text);
  const adv = (g: string) => (g ? charWidth(g) + track : 0);
  for (const g of glyphs) total += adv(g);
  const room = DW - 2 * x - 20;
  if (total * size > room) size = Math.max(10, room / total);
  // pen position of every glyph (xs) and of the caret before it (cs); when the
  // caret sits at the end of the regex, the closing slash steps aside for it
  const gapAt = isRe && active === reInput && (input.selectionEnd ?? 0) === input.value.length ? text.length - 1 : -1;
  const xs: number[] = [], cs: number[] = [];
  let pen = x, i = 0;
  for (const g of glyphs) {
    cs.push(pen);
    if (i++ === gapAt) pen += size * 0.5;
    xs.push(pen);
    pen += adv(g) * size;
  }
  xs.push(pen); cs.push(pen);
  return { x, base: baseline + (isRe ? gapRe : gapRe + gapStr), size, glyphs, xs, cs, off: isRe ? 1 : 0 };
}

function drawLine(input: HTMLInputElement) {
  const isRe = input === reInput;
  const L = lineFor(input);
  ctx.font = `300 ${L.size}px ${FONT}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  const focused = active === input;
  const live = document.activeElement === input;
  const a = (input.selectionStart ?? 0) + L.off, b = (input.selectionEnd ?? 0) + L.off;
  if (focused && b > a) {
    ctx.fillStyle = 'rgba(40, 200, 220, 0.28)';
    ctx.fillRect(L.xs[a] - 1, L.base - L.size * 0.92, L.xs[b] - L.xs[a], L.size * 1.22);
  }
  ctx.fillStyle = isRe && reError ? ERROR : '#ffffff';
  let span = 0, hot = false;
  for (let i = 0; i < L.glyphs.length; i++) {
    if (!L.glyphs[i]) continue;
    if (!isRe) {
      // matched text in bold red, the way egrep --color prints it
      while (span < spans.length && spans[span][1] <= i) span++;
      const inside = span < spans.length && spans[span][0] <= i;
      if (inside !== hot) {
        hot = inside;
        ctx.fillStyle = hot ? MATCH : '#ffffff';
        ctx.font = `${hot ? 400 : 300} ${L.size}px ${FONT}`;
      }
    }
    ctx.fillText(L.glyphs[i], L.xs[i], L.base);
  }
  if (isRe && reError) {
    ctx.font = `300 ${Math.max(15, 12.5 / zoom)}px ${FONT}`;
    ctx.fillText(reError, L.x, L.base + Math.min(30, gapStr * 0.42), DW - 2 * L.x);
  }
  if (focused) {
    // the caret: a low ^ where the next character will go
    const col = input.selectionDirection === 'backward' ? a : b;
    // (mid-text it drops just below the baseline so it doesn't sit on a glyph)
    const atEnd = col >= L.glyphs.length - L.off;
    const cx = L.cs[col] + (atEnd ? L.size * 0.29 : -L.size * 0.086);
    const top = L.base + (atEnd ? -L.size * 0.1 : L.size * 0.16), h = L.size * 0.34, w = L.size * 0.23;
    ctx.strokeStyle = live ? '#ffffff' : 'rgba(255,255,255,0.35)';
    ctx.lineWidth = Math.max(1.1, L.size * 0.062);
    ctx.lineJoin = 'miter'; ctx.lineCap = 'butt';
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
const ERROR = '#ff8a73', MATCH = '#ff4f45';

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

  ctx.save();
  ctx.translate(-camX, 0);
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
  ctx.restore();

  drawLine(reInput);
  drawLine(strInput);

  const narrow = W < 700;
  const small = Math.max(14, 12.5 / zoom);
  const typing = document.activeElement === reInput || document.activeElement === strInput;
  const hint = coarse
    ? (!typing ? 'tap anywhere to type' : !usedRegexField ? 'tap the regex to edit it' : '')
    : (!usedRegexField ? 'type to match  ·  tab to edit the regex' : '');
  ctx.textBaseline = 'alphabetic';
  if (hint) {
    ctx.font = `300 ${small}px ${FONT}`;
    ctx.fillStyle = `rgba(160, 170, 195, ${coarse ? 0.55 : 0.32})`;
    if (narrow) { ctx.textAlign = 'left'; ctx.fillText(hint, 16 / zoom, 62 / zoom); } // under the corner links
    else { ctx.textAlign = 'right'; ctx.fillText(hint, DW - 24, DH - 22); }
  }

  // the explosiveness switch, top right
  const text = comical ? '\u{1F4A5} explosions: COMICAL' : '\u{1F4A5} explosions: normal';
  ctx.font = `${comical ? 400 : 300} ${small}px ${FONT}`;
  ctx.textAlign = 'right';
  const tw = ctx.measureText(text).width;
  const tx = DW - (narrow ? 16 / zoom : 24), ty = narrow ? 30 / zoom : 34;
  toggleRect = { x: tx - tw - 12, y: ty - small * 1.4, w: tw + 24, h: small * 2.3 };
  if (comical) {
    const pulse = 0.82 + 0.18 * Math.sin(now / 160);
    ctx.fillStyle = `rgba(255, ${150 + 50 * pulse | 0}, 70, ${pulse})`;
  } else {
    ctx.fillStyle = `rgba(160, 170, 195, ${toggleHover ? 0.95 : coarse ? 0.6 : 0.45})`;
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
  const sh = particles.shake * Math.min(1, zoom / 0.9);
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

function focusField(f: HTMLInputElement, gesture = false) {
  active = f;
  if (f === reInput) usedRegexField = true;
  if (gesture && coarse && !keyboardUp()) {
    // a soft keyboard only opens for a fresh focus() made inside a tap
    f.blur();
    f.focus({ preventScroll: true });
  } else if (document.activeElement !== f) {
    f.focus({ preventScroll: true });
  }
}

strInput.addEventListener('input', () => {
  camManual = false;
  sim.setText(strInput.value);
  spans = sim.spans(strInput.value);
  syncUrl();
});
reInput.addEventListener('input', onRegexChange);

window.addEventListener('keydown', (e) => {
  if (e.key === 'Tab') {
    e.preventDefault();
    focusField(active === strInput ? reInput : strInput);
    return;
  }
  if (e.key === 'Enter') { e.preventDefault(); return; }
  if (document.activeElement !== active) focusField(active);
});

const overLine = (L: Line, y: number) => Math.abs(y - (L.base - L.size * 0.3)) < 38;
const inToggle = (x: number, y: number) =>
  x >= toggleRect.x && x <= toggleRect.x + toggleRect.w && y >= toggleRect.y && y <= toggleRect.y + toggleRect.h;

// drag to pan (when the machine overflows), tap/click to focus a line
let drag: { id: number; x0: number; cam0: number; moved: boolean } | null = null;
let suppressClick = false;

uiCanvas.addEventListener('mousedown', (e) => e.preventDefault()); // keep the hidden input focused
uiCanvas.addEventListener('pointerdown', (e) => {
  drag = { id: e.pointerId, x0: e.clientX, cam0: camX, moved: false };
  suppressClick = false;
});
uiCanvas.addEventListener('pointermove', (e) => {
  if (drag && drag.id === e.pointerId && camMax > 0) {
    const dx = e.clientX - drag.x0;
    if (!drag.moved && Math.abs(dx) > 6) {
      drag.moved = true;
      uiCanvas.setPointerCapture(e.pointerId);
    }
    if (drag.moved) { camManual = true; camX = clamp(drag.cam0 - dx / zoom, 0, camMax); }
  }
  const x = e.clientX / zoom, y = e.clientY / zoom;
  toggleHover = inToggle(x, y);
  uiCanvas.style.cursor = drag?.moved ? 'grabbing' : toggleHover ? 'pointer'
    : overLine(lineFor(reInput), y) || overLine(lineFor(strInput), y) ? 'text' : 'default';
});
const endDrag = (e: PointerEvent) => {
  if (drag && drag.id === e.pointerId) { suppressClick = drag.moved; drag = null; }
};
uiCanvas.addEventListener('pointerup', endDrag);
uiCanvas.addEventListener('pointercancel', endDrag);

uiCanvas.addEventListener('click', (e) => {
  if (suppressClick) { suppressClick = false; return; }
  const x = e.clientX / zoom, y = e.clientY / zoom;
  if (inToggle(x, y)) {
    setComical(!comical);
    // a taste of what you just signed up for
    if (comical) fxDemo(camX + toggleRect.x + toggleRect.w * 0.3, toggleRect.y + toggleRect.h / 2 + 150 * Math.max(0.6, unit()));
    return;
  }
  const lr = lineFor(reInput), ls = lineFor(strInput);
  const onRe = overLine(lr, y), onStr = !onRe && overLine(ls, y);
  const f = onRe ? reInput : onStr ? strInput : active;
  focusField(f, true);
  if (onRe || onStr) {
    const L = onRe ? lr : ls;
    let col = 0;
    while (col < L.glyphs.length && x > (L.xs[col] + L.xs[col + 1]) / 2) col++;
    const p = clamp(col - L.off, 0, f.value.length);
    f.setSelectionRange(p, p);
  }
});
window.addEventListener('focus', () => { if (!coarse) focusField(active); });
window.addEventListener('resize', resize);
window.visualViewport?.addEventListener('resize', resize);
window.visualViewport?.addEventListener('scroll', resize);

// ---- boot ------------------------------------------------------------------

resize();
try {
  setGraph(compile(reInput.value));
} catch (err) {
  reError = err instanceof Error ? err.message : 'invalid regex';
  setGraph(compile(DEFAULT_RE));
}
strInput.setSelectionRange(strInput.value.length, strInput.value.length);
if (!coarse) focusField(strInput); // on touch devices, wait for a tap (it brings up the keyboard)

const timeScale = +(params.get('slow') ?? 1) || 1; // debugging aid: ?slow=0.2
let last = performance.now();
let boltTime = 17;
function frame(now: number) {
  const dt = Math.max(0, Math.min(0.05, (now - last) / 1000)) * timeScale;
  last = now;
  sim.update(dt);
  particles.update(dt);
  if (!drag?.moved && !camManual) camX += (camTarget() - camX) * (1 - Math.exp(-7 * dt));
  camX = clamp(camX, 0, camMax);
  updateKicks(dt);
  boltTime += dt * (1 + 3.5 * particles.surge); // bolts thrash faster while things are blowing up
  lightning.draw(boltTime, DW, DH, camX, 0, particles.surge);
  drawScene(now);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
document.fonts?.load(`300 30px ${FONT}`).then(() => { widths.clear(); fontReady = true; }, () => { fontReady = true; });

// handy for poking at things from the console
(window as any).__app = { get sim() { return sim; }, get graph() { return graph; }, particles };

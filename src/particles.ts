// Gratuitous explosions. And, optionally, comically gratuitous ones.

type RGB = [number, number, number];

const enum K {
  Ember,    // square that cools from yellow to red
  Blob,     // soft cyan droplet (accept splash)
  Drop,     // small cyan square (accept splash)
  Smoke,    // dark puff that rises and swells
  Streak,   // fast burning debris with a tail; bounces off the floor
  Fireball, // big soft additive ball of fire
  Spark,    // coloured spark with a tail (fireworks, pops)
  Rocket,   // firework shell: bursts when its fuse runs out
}

interface P {
  x: number; y: number; vx: number; vy: number;
  life: number; max: number; size: number;
  kind: K; drag: number; grav: number;
  rgb?: RGB; k?: number;
}

interface Flash { x: number; y: number; life: number; max: number; r: number; rgb: RGB | null; }
interface Ring { x: number; y: number; life: number; max: number; r0: number; r1: number; w: number; rgb: RGB; a: number; }
interface Txt {
  x: number; y: number; text: string; life: number; max: number;
  rot: number; size: number; spikes: number[]; good: boolean;
}

const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const pick = <T,>(xs: T[]): T => xs[(Math.random() * xs.length) | 0];

function lerp3(a: number[], b: number[], t: number) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

// ember colour over normalised age
const EMBER = [[255, 170, 50], [255, 140, 24], [240, 100, 12], [170, 55, 8]];
function ember(t: number) {
  const f = Math.min(0.999, Math.max(0, t)) * (EMBER.length - 1);
  const i = Math.floor(f);
  return lerp3(EMBER[i], EMBER[i + 1], f - i);
}

const BOOMS = ['BOOM!', 'KABOOM!', 'BLAM!', 'KAPOW!', 'BANG!', 'WHAM!', 'KRAK!', 'POW!', 'BLAMMO!', 'KA-BLOOEY!'];
const CHEERS = ['NICE!', 'MATCH!', 'YES!', 'ZAP!', 'BINGO!', 'WOO!'];
const FINALES = ['K.O.!', 'NO MATCH!', 'REJECTED!', 'KABOOOOM!'];
const FIREWORK: RGB[] = [[90, 245, 250], [60, 255, 130], [255, 230, 90], [255, 110, 200], [235, 245, 255], [255, 150, 60]];
const MAX_PARTICLES = 9000;
const COMIC_FONT = 'Impact, "Arial Black", "Helvetica Neue", Arial, sans-serif';

export class Particles {
  ps: P[] = [];
  flashes: Flash[] = [];
  rings: Ring[] = [];
  texts: Txt[] = [];
  queue: { t: number; fn: () => void }[] = [];

  // read by the renderer
  shake = 0;   // screen shake amplitude
  glare = 0;   // full-screen flash alpha
  surge = 0;   // lightning goes berserk
  floor = 1e9; // y of the floor that debris bounces on
  textRoom = 1e9; // widest a comic starburst may be

  /** honour prefers-reduced-motion: no screen shake, no full-screen flash */
  calm = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  private lastText = -1;
  private clock = 0;

  private embers(x: number, y: number, k: number, n: number, speed: number, size: [number, number], life: [number, number], drag: [number, number]) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = Math.pow(Math.random(), 0.8) * speed * k;
      const r = Math.random() * 8 * k;
      this.ps.push({
        x: x + Math.cos(a) * r, y: y + Math.sin(a) * r,
        vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 30 * k,
        life: 0, max: rnd(life[0], life[1]), size: rnd(size[0], size[1]) * k,
        kind: K.Ember, drag: rnd(drag[0], drag[1]), grav: rnd(350, 800) * k,
      });
    }
  }

  private dust(x: number, y: number, k: number, n: number, speed: number) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = Math.pow(Math.random(), 0.6) * speed * k;
      this.ps.push({
        x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 30 * k,
        life: 0, max: rnd(0.7, 1.4), size: rnd(1.8, 3) * k,
        kind: K.Ember, drag: rnd(7, 10), grav: rnd(420, 760) * k,
      });
    }
  }

  private say(x: number, y: number, k: number, words: string[], good: boolean, size = 62) {
    if (this.clock - this.lastText < 0.22 || this.texts.length >= 5) return;
    this.lastText = this.clock;
    const spikes: number[] = [];
    for (let i = 0; i < 18; i++) spikes.push(Math.random());
    const text = pick(words);
    // keep the whole starburst on screen, even on a phone
    const fit = this.textRoom / (0.96 * text.length + 0.9);
    this.texts.push({
      x: x + rnd(-30, 30) * k, y: y - rnd(50, 95) * k, text, life: 0, max: rnd(0.75, 1.0),
      rot: rnd(-0.3, 0.3), size: Math.min(size * Math.max(k, 0.62), fit), spikes, good,
    });
  }

  /** Run something a little later (chain reactions). */
  later(delay: number, fn: () => void) { this.queue.push({ t: delay, fn }); }

  /** A thread just died here. */
  explode(x: number, y: number, k: number, quiet = false) {
    this.flashes.push({ x, y, life: 0, max: 0.18, r: 36 * k, rgb: null });
    this.embers(x, y, k, quiet ? 200 : 340, 680, [4.2, 7.2], [0.3, 0.95], [9, 13]);
    this.dust(x, y, k, quiet ? 60 : 120, 640);
    this.rings.push({ x, y, life: 0, max: 0.34, r0: 12 * k, r1: 84 * k, w: 3.2 * k, rgb: [255, 200, 120], a: 0.55 });
    if (!quiet) {
      this.shake = Math.min(7, this.shake + 3.5);
      this.surge = Math.max(this.surge, 0.45);
    }
  }

  /** A thread just died here, and we are not being subtle about it. */
  kaboom(x: number, y: number, k: number) {
    this.flashes.push({ x, y, life: 0, max: 0.34, r: 135 * k, rgb: null });
    for (let i = 0; i < 9; i++) {
      const a = Math.random() * Math.PI * 2, sp = rnd(60, 400) * k;
      this.ps.push({
        x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 60 * k,
        life: 0, max: rnd(0.35, 0.75), size: rnd(40, 95) * k,
        kind: K.Fireball, drag: rnd(3, 5), grav: -120 * k,
      });
    }
    this.embers(x, y, k, 520, 1500, [4.5, 9.5], [0.4, 1.35], [5.5, 9]);
    this.dust(x, y, k, 160, 1300);
    for (let i = 0; i < 46; i++) {
      const a = rnd(-Math.PI, 0) + rnd(-0.5, 0.5); // mostly up and out
      const sp = rnd(500, 1750) * k;
      this.ps.push({
        x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
        life: 0, max: rnd(1.2, 2.5), size: rnd(2.4, 4.6) * k,
        kind: K.Streak, drag: rnd(0.4, 0.9), grav: rnd(1300, 1900) * k,
      });
    }
    for (let i = 0; i < 12; i++) {
      this.ps.push({
        x: x + rnd(-30, 30) * k, y: y + rnd(-25, 25) * k,
        vx: rnd(-130, 130) * k, vy: rnd(-170, -40) * k,
        life: 0, max: rnd(1.0, 2.1), size: rnd(30, 62) * k,
        kind: K.Smoke, drag: rnd(1.2, 2.2), grav: -rnd(20, 70) * k,
      });
    }
    this.rings.push({ x, y, life: 0, max: 0.45, r0: 20 * k, r1: 235 * k, w: 10 * k, rgb: [255, 215, 150], a: 0.75 });
    this.rings.push({ x, y, life: 0, max: 0.75, r0: 20 * k, r1: 360 * k, w: 4 * k, rgb: [255, 150, 70], a: 0.5 });
    this.say(x, y, k, BOOMS, false);
    this.shake = Math.min(46, this.shake + 20);
    this.glare = Math.max(this.glare, 0.2);
    this.surge = Math.max(this.surge, 1.3);
    // secondary detonations
    for (let i = 0; i < 4; i++) {
      const dx = rnd(-140, 140) * k, dy = rnd(-120, 90) * k;
      this.later(rnd(0.07, 0.5), () => this.explode(x + dx, y + dy, k * rnd(0.55, 0.85), true));
    }
  }

  /** Everything is dead: one more for the road, centre stage. */
  finale(x: number, y: number, k: number) {
    this.later(0.28, () => {
      this.lastText = -1;
      this.say(x, y + 70 * k, k, FINALES, false, 96);
      this.shake = Math.min(60, this.shake + 26);
      this.glare = Math.max(this.glare, 0.24);
    });
  }

  /** A little celebratory pop when a node consumes a character (comical mode). */
  pop(x: number, y: number, k: number) {
    for (let i = 0; i < 16; i++) {
      const a = Math.random() * Math.PI * 2, sp = rnd(90, 330) * k;
      this.ps.push({
        x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 60 * k,
        life: 0, max: rnd(0.25, 0.55), size: rnd(2.6, 4.4) * k,
        kind: K.Spark, drag: rnd(3, 5), grav: 500 * k, rgb: Math.random() < 0.5 ? [80, 255, 140] : [110, 245, 250],
      });
    }
    this.rings.push({ x, y, life: 0, max: 0.25, r0: 24 * k, r1: 58 * k, w: 2.4 * k, rgb: [90, 255, 170], a: 0.5 });
  }

  /** A thread just reached the accept state. */
  splash(x: number, y: number, k: number) {
    this.flashes.push({ x, y, life: 0, max: 0.2, r: 30 * k, rgb: [70, 240, 245] });
    for (let i = 0; i < 24; i++) {
      // a clump of soft droplets that sags downward like liquid
      this.ps.push({
        x: x + rnd(-10, 12) * k, y: y + rnd(-6, 12) * k,
        vx: rnd(-90, 130) * k, vy: rnd(-40, 300) * k,
        life: 0, max: rnd(0.45, 1.0), size: rnd(14, 31) * k,
        kind: K.Blob, drag: rnd(4.5, 6.5), grav: rnd(260, 620) * k,
      });
    }
    for (let i = 0; i < 34; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = rnd(60, 420) * k;
      this.ps.push({
        x, y, vx: Math.cos(a) * sp + 40 * k, vy: Math.sin(a) * sp - 60 * k,
        life: 0, max: rnd(0.45, 1.1), size: rnd(2.4, 4.4) * k,
        kind: K.Drop, drag: rnd(4, 6.5), grav: rnd(600, 1000) * k,
      });
    }
  }

  /** Accept state reached, comical edition: launch the fireworks. */
  fireworks(x: number, y: number, k: number) {
    for (let i = 0; i < 5; i++) {
      this.ps.push({
        x, y, vx: rnd(-300, 300) * k, vy: -rnd(620, 1080) * k,
        life: 0, max: rnd(0.36, 0.75), size: 3.6 * k,
        kind: K.Rocket, drag: 0.7, grav: 520 * k, rgb: pick(FIREWORK), k,
      });
    }
    this.rings.push({ x, y, life: 0, max: 0.4, r0: 20 * k, r1: 150 * k, w: 6 * k, rgb: [90, 245, 250], a: 0.6 });
    this.say(x, y, k, CHEERS, true, 54);
    this.shake = Math.min(46, this.shake + 5);
    this.surge = Math.max(this.surge, 0.8);
  }

  private burst(x: number, y: number, k: number, rgb: RGB) {
    this.flashes.push({ x, y, life: 0, max: 0.22, r: 46 * k, rgb });
    this.rings.push({ x, y, life: 0, max: 0.35, r0: 8 * k, r1: 80 * k, w: 2.6 * k, rgb, a: 0.5 });
    for (let i = 0; i < 70; i++) {
      const a = Math.random() * Math.PI * 2, sp = Math.pow(Math.random(), 0.5) * 470 * k;
      this.ps.push({
        x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
        life: 0, max: rnd(0.5, 1.25), size: rnd(2.6, 4.6) * k,
        kind: K.Spark, drag: rnd(2.6, 3.6), grav: 270 * k, rgb,
      });
    }
  }

  update(dt: number) {
    this.clock += dt;
    if (this.queue.length) {
      const due: (() => void)[] = [];
      this.queue = this.queue.filter((q) => { q.t -= dt; if (q.t <= 0) due.push(q.fn); return q.t > 0; });
      for (const fn of due) fn();
    }
    const ps = this.ps;
    if (ps.length > MAX_PARTICLES) ps.splice(0, ps.length - MAX_PARTICLES);
    const shells: P[] = [];
    let n = 0;
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i];
      p.life += dt;
      if (p.life >= p.max) { if (p.kind === K.Rocket) shells.push(p); continue; }
      const d = Math.exp(-p.drag * dt);
      p.vx *= d; p.vy = p.vy * d + p.grav * dt;
      p.x += p.vx * dt; p.y += p.vy * dt;
      if (p.kind === K.Streak && p.y > this.floor && p.vy > 0) {
        p.y = this.floor; p.vy *= -rnd(0.35, 0.6); p.vx *= 0.7;
      }
      ps[n++] = p;
    }
    ps.length = n;
    for (const p of shells) this.burst(p.x, p.y, p.k ?? 1, p.rgb ?? [255, 255, 255]);

    for (const f of this.flashes) f.life += dt;
    this.flashes = this.flashes.filter((f) => f.life < f.max);
    for (const r of this.rings) r.life += dt;
    this.rings = this.rings.filter((r) => r.life < r.max);
    for (const t of this.texts) t.life += dt;
    this.texts = this.texts.filter((t) => t.life < t.max);

    this.shake *= Math.exp(-6.5 * dt);
    this.glare *= Math.exp(-9 * dt);
    this.surge *= Math.exp(-2.6 * dt);
    if (this.calm) { this.shake = 0; this.glare = 0; }
  }

  get busy() { return this.ps.length > 0 || this.flashes.length > 0 || this.rings.length > 0 || this.texts.length > 0; }

  private layer = document.createElement('canvas');

  /**
   * Particles add up among themselves on an offscreen layer (so a dense
   * cluster burns white-hot), then that layer is laid over the scene.
   */
  draw(target: CanvasRenderingContext2D) {
    if (!this.busy) return;
    const tc = target.canvas, layer = this.layer;
    if (layer.width !== tc.width || layer.height !== tc.height) { layer.width = tc.width; layer.height = tc.height; }
    const ctx = layer.getContext('2d')!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, layer.width, layer.height);
    ctx.setTransform(target.getTransform());
    const TAU = Math.PI * 2;

    // smoke and the cyan splash are laid over each other normally (they never burn white)
    ctx.globalCompositeOperation = 'source-over';
    for (const p of this.ps) {
      if (p.kind !== K.Smoke) continue;
      const t = p.life / p.max;
      const r = p.size * (1 + 1.7 * t);
      const a = 0.42 * (1 - t) * Math.min(1, t * 7);
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
      g.addColorStop(0, `rgba(52,46,50,${a})`);
      g.addColorStop(0.6, `rgba(40,38,46,${a * 0.75})`);
      g.addColorStop(1, 'rgba(30,30,40,0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, TAU); ctx.fill();
    }
    for (const f of this.flashes) {
      if (!f.rgb) continue;
      const t = f.life / f.max;
      const r = f.r * (0.5 + 0.7 * t);
      const a = 1 - t * t;
      const [cr, cg, cb] = f.rgb;
      const g = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, r);
      g.addColorStop(0, `rgba(${(cr + 255) >> 1},${(cg + 255) >> 1},${(cb + 255) >> 1},${0.85 * a})`);
      g.addColorStop(0.6, `rgba(${cr},${cg},${cb},${0.55 * a})`);
      g.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(f.x, f.y, r, 0, TAU); ctx.fill();
    }
    for (const p of this.ps) {
      if (p.kind !== K.Blob) continue;
      const t = p.life / p.max;
      const r = p.size * (1 - 0.8 * t * t);
      const a = 0.8 * (1 - t * t * t);
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
      g.addColorStop(0, `rgba(100,248,250,${a})`);
      g.addColorStop(0.7, `rgba(58,234,242,${a * 0.9})`);
      g.addColorStop(1, 'rgba(34,216,234,0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, TAU); ctx.fill();
    }

    // everything else adds up, so a dense cluster burns white-hot
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    for (const p of this.ps) {
      if (p.kind !== K.Fireball) continue;
      const t = p.life / p.max;
      const r = p.size * (0.45 + 0.95 * t);
      const a = 0.85 * Math.pow(1 - t, 1.4);
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
      g.addColorStop(0, `rgba(255,244,180,${a})`);
      g.addColorStop(0.5, `rgba(255,160,40,${a * 0.75})`);
      g.addColorStop(1, 'rgba(220,60,0,0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, TAU); ctx.fill();
    }
    for (const f of this.flashes) {
      if (f.rgb) continue;
      const t = f.life / f.max;
      const r = f.r * (0.55 + 0.75 * t);
      const a = 1 - t * t;
      const g = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, r);
      g.addColorStop(0, `rgba(255,255,220,${a})`);
      g.addColorStop(0.45, `rgba(255,225,90,${0.95 * a})`);
      g.addColorStop(0.8, `rgba(255,120,20,${0.6 * a})`);
      g.addColorStop(1, 'rgba(255,80,0,0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(f.x, f.y, r, 0, TAU); ctx.fill();
    }
    for (const r of this.rings) {
      const t = r.life / r.max;
      const e = 1 - Math.pow(1 - t, 3);
      ctx.strokeStyle = `rgba(${r.rgb[0]},${r.rgb[1]},${r.rgb[2]},${r.a * Math.pow(1 - t, 1.5)})`;
      ctx.lineWidth = r.w * (1 - t) + 0.5;
      ctx.beginPath(); ctx.arc(r.x, r.y, r.r0 + (r.r1 - r.r0) * e, 0, TAU); ctx.stroke();
    }
    for (const p of this.ps) {
      const t = p.life / p.max;
      switch (p.kind) {
        case K.Ember: {
          const c = ember(t * 1.05);
          const s = p.size * (1 - 0.72 * t);
          ctx.fillStyle = `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${Math.min(0.85, 1.7 * (1 - t))})`;
          ctx.fillRect(p.x - s / 2, p.y - s / 2, s, s);
          break;
        }
        case K.Drop: {
          const s = p.size * (1 - 0.5 * t);
          ctx.fillStyle = `rgba(90,245,250,${Math.min(1, 1.6 * (1 - t))})`;
          ctx.fillRect(p.x - s / 2, p.y - s / 2, s, s);
          break;
        }
        case K.Streak: {
          const c = ember(t * 0.9);
          ctx.strokeStyle = `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${Math.min(1, 2.2 * (1 - t))})`;
          ctx.lineWidth = p.size * (1 - 0.5 * t);
          ctx.beginPath(); ctx.moveTo(p.x - p.vx * 0.028, p.y - p.vy * 0.028); ctx.lineTo(p.x, p.y); ctx.stroke();
          break;
        }
        case K.Spark: {
          const c = p.rgb!;
          ctx.strokeStyle = `rgba(${c[0]},${c[1]},${c[2]},${Math.min(1, 1.8 * (1 - t))})`;
          ctx.lineWidth = p.size * (1 - 0.6 * t);
          ctx.beginPath(); ctx.moveTo(p.x - p.vx * 0.035, p.y - p.vy * 0.035); ctx.lineTo(p.x, p.y); ctx.stroke();
          break;
        }
        case K.Rocket: {
          const c = p.rgb!;
          ctx.strokeStyle = `rgba(${((c[0] + 510) / 3) | 0},${((c[1] + 510) / 3) | 0},${((c[2] + 510) / 3) | 0},1)`;
          ctx.lineWidth = p.size;
          ctx.beginPath(); ctx.moveTo(p.x - p.vx * 0.06, p.y - p.vy * 0.06); ctx.lineTo(p.x, p.y); ctx.stroke();
          break;
        }
      }
    }

    target.save();
    target.setTransform(1, 0, 0, 1, 0, 0);
    target.drawImage(layer, 0, 0);
    target.restore();

    for (const t of this.texts) this.drawText(target, t);
  }

  /** Comic-book onomatopoeia on a spiky starburst. */
  private drawText(ctx: CanvasRenderingContext2D, t: Txt) {
    const u = t.life / t.max;
    const p = Math.min(1, u / 0.16);
    const back = 1 + 2.7 * Math.pow(p - 1, 3) + 1.7 * Math.pow(p - 1, 2); // ease-out-back
    const alpha = u > 0.72 ? 1 - (u - 0.72) / 0.28 : 1;
    const s = Math.max(0.01, back) * (1 + 0.12 * u);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(t.x, t.y - 34 * u);
    ctx.rotate(t.rot + Math.sin(t.life * 38) * 0.035 * (1 - u));
    ctx.scale(s, s);
    ctx.font = `italic 900 ${t.size}px ${COMIC_FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    const w = ctx.measureText(t.text).width;
    const rx = w * 0.74 + t.size * 0.35, ry = t.size * 1.05;
    const n = t.spikes.length;
    ctx.beginPath();
    for (let i = 0; i < n * 2; i++) {
      const a = (i / (n * 2)) * Math.PI * 2;
      const r = i % 2 ? 0.7 : 1.02 + t.spikes[i >> 1] * 0.34;
      const px = Math.cos(a) * rx * r, py = Math.sin(a) * ry * r;
      if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
    }
    ctx.closePath();
    ctx.fillStyle = t.good ? '#2df58a' : '#ffe53b';
    ctx.strokeStyle = t.good ? '#0a8f52' : '#ff3d1a';
    ctx.lineWidth = t.size * 0.09;
    ctx.fill(); ctx.stroke();
    ctx.strokeStyle = t.good ? '#06402a' : '#3a0900';
    ctx.lineWidth = t.size * 0.13;
    ctx.strokeText(t.text, 0, t.size * 0.04);
    ctx.fillStyle = t.good ? '#ffffff' : '#ff3324';
    ctx.fillText(t.text, 0, t.size * 0.04);
    ctx.restore();
  }
}

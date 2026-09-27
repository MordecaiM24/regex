// Thread simulation: one big "cursor" per live NFA thread, sitting on the node
// that will consume the next character.

import { bez, type Curve, type GEdge, type Graph, type GNode } from './regex';

/** What the simulation tells the effects layer about. */
export interface Fx {
  explode(n: GNode): void;              // a thread died on this node
  splash(x: number, y: number): void;   // a thread set off for the accept node from here
  match?(n: GNode): void;               // this node consumed a character
  wipeout?(): void;                     // the last live thread just died
}


export interface Cursor {
  node: number;
  x: number; y: number;   // drawn position (chases the target point)
  tx: number; ty: number; // target point, runs along the queued path
  segs: Curve[];
  t: number;
  scale: number;
  ghost: boolean;         // visual only: disappears once it arrives
  fade: boolean;          // visual only: shrinking away
}

const SEG_TIME = 0.065;
const CHASE = 23;
export const FLASH_TIME = 0.5;

export class Sim {
  cursors: Cursor[] = [];
  ghosts: Cursor[] = [];
  matched = new Set<number>();
  flash = new Map<number, number>();
  text = '';

  constructor(public g: Graph, public fx: Fx, public unit: () => number) {
    this.replay('');
  }

  get accepted() { return this.cursors.some((c) => c.node === this.g.accept); }

  /** Epsilon closure over a set of out-edges: the consuming nodes reachable, with the path taken. */
  private closure(edges: GEdge[], mark: Set<number>) {
    const g = this.g;
    const out: { target: number; path: GEdge[] }[] = [];
    const seenEps = new Set<number>(), seenT = new Set<number>();
    const walk = (e: GEdge, path: GEdge[]) => {
      const n = g.nodes[e.to];
      const p = path.concat(e);
      if (n.kind === 'eps') {
        if (seenEps.has(n.id)) return;
        seenEps.add(n.id);
        mark.add(n.id);
        for (const o of n.out) walk(o, p);
      } else if (!seenT.has(n.id)) {
        seenT.add(n.id);
        out.push({ target: n.id, path: p });
      }
    };
    for (const e of edges) walk(e, []);
    return out;
  }

  private initial(mark: Set<number>): number[] {
    const g = this.g;
    const res: number[] = [];
    const seen = new Set<number>();
    const visit = (id: number) => {
      if (seen.has(id)) return;
      seen.add(id);
      const n = g.nodes[id];
      if (n.kind === 'eps') { mark.add(id); for (const e of n.out) visit(e.to); }
      else res.push(id);
    };
    for (const s of g.starts) visit(s);
    return res;
  }

  private spawn(node: number, x: number, y: number, scale = 1): Cursor {
    return { node, x, y, tx: x, ty: y, segs: [], t: 0, scale, ghost: false, fade: false };
  }

  private kill(n: GNode) {
    this.fx.explode(n);
    this.flash.set(n.id, FLASH_TIME);
  }

  setText(text: string) {
    if (text === this.text) return;
    // append-only edits get the full show; anything else (or a half-typed
    // surrogate pair) is recomputed quietly
    const half = /[\uD800-\uDBFF]$/.test(this.text);
    if (text.startsWith(this.text) && !half) {
      for (const ch of text.slice(this.text.length)) this.step(ch);
    } else {
      this.replay(text);
    }
    this.text = text;
  }

  /** Can a thread sitting on `n` consume `ch`? (A sticky accept state swallows anything.) */
  private eats(n: GNode, ch: string) {
    return n.kind === 'accept' ? this.g.sticky : n.test!(ch);
  }

  /** Consume one character, with full fanfare. */
  private step(ch: string) {
    const g = this.g;
    const alive = this.cursors.length;
    const claimed = new Map<number, Cursor>();
    const next: Cursor[] = [];
    const stuck: Cursor[] = [];
    for (const c of this.cursors) {
      const n = g.nodes[c.node];
      if (!this.eats(n, ch)) { stuck.push(c); continue; }
      this.matched.add(n.id);
      const quiet = n.kind === 'accept' || n.implicit !== undefined; // the Σ loops just tick over
      if (!quiet) this.fx.match?.(n);
      const targets = this.closure(n.out, this.matched);
      const fresh = targets.filter((t) => !claimed.has(t.target));
      if (!fresh.length) {
        // every continuation is already covered by another thread: merge into it
        if (targets.length) { c.segs.push(...targets[0].path); c.ghost = true; this.ghosts.push(c); }
        continue;
      }
      const main = fresh[0];
      c.node = main.target;
      c.segs.push(...main.path);
      claimed.set(main.target, c);
      next.push(c);
      if (main.target === g.accept && !quiet) this.fx.splash(n.x, n.y);
      for (const t of fresh.slice(1)) {
        // forked threads appear where their path leaves the main one
        let i = 0;
        while (i < t.path.length - 1 && i < main.path.length && t.path[i] === main.path[i]) i++;
        const from = g.nodes[t.path[i].from];
        const nc = this.spawn(t.target, from.x, from.y);
        nc.segs.push(...t.path.slice(i));
        claimed.set(t.target, nc);
        next.push(nc);
        if (t.target === g.accept && !quiet) this.fx.splash(from.x, from.y);
      }
    }
    for (const c of stuck) {
      const arriving = claimed.get(c.node);
      if (arriving) {
        // its place is immediately retaken (a loop feeding it, or the search
        // starting over): nothing has really changed, so the cursor stays
        // put and the new arrival merges into it
        next[next.indexOf(arriving)] = c;
        claimed.set(c.node, c);
        arriving.ghost = true;
        this.ghosts.push(arriving);
      } else {
        this.kill(g.nodes[c.node]);
      }
    }
    this.cursors = next;
    if (alive && !next.length) this.fx.wipeout?.();
  }

  /** Recompute everything for `text` without effects (used for deletions / edits). */
  replay(text: string) {
    const g = this.g;
    const matched = new Set<number>();
    let active = this.initial(matched);
    for (const ch of text) {
      const nextSet: number[] = [];
      for (const id of active) {
        const n = g.nodes[id];
        if (!this.eats(n, ch)) continue;
        matched.add(id);
        for (const t of this.closure(n.out, matched)) if (!nextSet.includes(t.target)) nextSet.push(t.target);
      }
      active = nextSet;
    }
    this.matched = matched;
    this.text = text;

    // reuse existing cursors where possible so they glide to their new homes
    const want = new Set(active);
    const keep: Cursor[] = [], free: Cursor[] = [];
    for (const c of this.cursors) {
      if (want.has(c.node)) { keep.push(c); want.delete(c.node); } else free.push(c);
    }
    for (const id of want) {
      const n = g.nodes[id];
      const c = free.shift();
      if (c) {
        c.node = id;
        c.segs = [{ ax: c.x, ay: c.y, cx: (c.x + n.x) / 2, cy: (c.y + n.y) / 2, bx: n.x, by: n.y }];
        c.t = 0;
        keep.push(c);
      } else {
        keep.push(this.spawn(id, n.x, n.y, 0.3));
      }
    }
    for (const c of free) { c.fade = true; this.ghosts.push(c); }
    this.cursors = keep;
  }

  /**
   * What egrep would colour in: the leftmost-longest matches of the pattern
   * itself (without the implicit Σ loops), as [start, end) UTF-16 offsets.
   */
  spans(text: string): [number, number][] {
    const g = this.g;
    const scratch = new Set<number>();
    const real = (id: number) => g.nodes[id].kind === 'char' && !g.nodes[id].implicit;
    const out: [number, number][] = [];
    const chars = Array.from(text);
    const offs = [0];
    for (const ch of chars) offs.push(offs[offs.length - 1] + ch.length);

    // where a match may begin: anywhere via a leading Σ, or only at 0 via `^`
    const later = this.closure(g.nodes.filter((n) => n.implicit === 'pre').flatMap((n) => n.out), scratch).map((t) => t.target);
    const first = this.initial(scratch);
    for (let i = 0; i <= chars.length;) {
      let active = i === 0 ? first : later;
      let end = -1;
      for (let j = i; ; j++) {
        // the pattern is satisfied here if a thread has come out the far side
        const done = active.some((id) => g.nodes[id].implicit === 'post'
          || (id === g.accept && (g.sticky || j === chars.length)));
        if (done) end = j;
        if (j === chars.length) break;
        const nextSet = new Set<number>();
        for (const id of active) {
          if (!real(id) || !g.nodes[id].test!(chars[j])) continue;
          for (const t of this.closure(g.nodes[id].out, scratch)) nextSet.add(t.target);
        }
        if (!nextSet.size) break;
        active = [...nextSet];
      }
      if (end > i) { out.push([offs[i], offs[end]]); i = end; } else i++;
    }
    return out;
  }

  /** Positions changed (resize / relayout): snap everything home. */
  snap() {
    for (const c of this.cursors) {
      const n = this.g.nodes[c.node];
      c.segs = []; c.x = c.tx = n.x; c.y = c.ty = n.y;
    }
    this.ghosts = [];
  }

  update(dt: number) {
    const g = this.g;
    const move = (c: Cursor) => {
      if (c.segs.length) {
        c.t += (dt / SEG_TIME) * (1 + 0.6 * (c.segs.length - 1));
        while (c.t >= 1 && c.segs.length > 1) { c.segs.shift(); c.t -= 1; }
        const s = c.segs[0];
        const p = bez(s, Math.min(1, c.t));
        c.tx = p.x; c.ty = p.y;
        if (c.t >= 1) { c.segs.shift(); c.t = 0; }
      } else if (!c.fade) {
        const n = g.nodes[c.node];
        c.tx = n.x; c.ty = n.y;
      }
      const a = 1 - Math.exp(-CHASE * dt);
      c.x += (c.tx - c.x) * a;
      c.y += (c.ty - c.y) * a;
      c.scale = c.fade ? c.scale - dt * 9 : Math.min(1, c.scale + dt * 9);
    };
    for (const c of this.cursors) move(c);
    for (const c of this.ghosts) move(c);
    const R = 10 * this.unit();
    this.ghosts = this.ghosts.filter((c) =>
      c.fade ? c.scale > 0.05 : c.segs.length > 0 || Math.hypot(c.tx - c.x, c.ty - c.y) > R);
    for (const [id, t] of this.flash) {
      if (t - dt <= 0) this.flash.delete(id); else this.flash.set(id, t - dt);
    }
  }
}

// egrep-flavoured regex -> AST -> node graph (a Glushkov-style position
// automaton with a few visible epsilon nodes for `|`, `+`, `*`, `?`), laid out
// on a grid.
//
// The dialect is deliberately small: one line of input, literals, `.`,
// bracket expressions, groups, `|`, `* + ?`, `{n,m}`, and `^` / `$`. Like
// egrep, a pattern matches anywhere in the line unless it is anchored; that
// is drawn the way an automata textbook draws it, as "any symbol" self-loops
// on the way in and on the accept state.

type Test = (c: string) => boolean;

export type Ast =
  | { t: 'char'; label: string; test: Test }
  | { t: 'any'; role: 'pre' | 'post' } // implicit Σ* around an unanchored pattern
  | { t: 'cat'; items: Ast[] }
  | { t: 'alt'; items: Ast[] }
  | { t: 'rep'; min: number; max: number; item: Ast };

/** A quadratic bezier, or a cubic one when the second control point is set. */
export interface Curve {
  ax: number; ay: number; cx: number; cy: number; bx: number; by: number;
  c2x?: number; c2y?: number;
}

export interface GNode {
  id: number;
  kind: 'char' | 'eps' | 'accept';
  label: string;
  test?: Test;
  implicit?: 'pre' | 'post'; // not typed by the user: the Σ loop of an unanchored search
  col: number;
  row: number;
  x: number;
  y: number;
  out: GEdge[];
}

export interface GEdge extends Curve {
  id: number;
  from: number;
  to: number;
}

export interface Graph {
  nodes: GNode[];
  edges: GEdge[];
  starts: number[];
  accept: number;
  sticky: boolean; // no `$`: once matched, the rest of the line cannot un-match it
  cols: number;
  rows: number;
}

const MAX_COUNT = 50; // largest {n,m} worth drawing
const MAX_NODES = 400;

// self-loop shape, in units of the node spacing: control points this far out and up
const LOOP_W = 1.45, LOOP_H = 1.25;
/** How far a self-loop rises above its node, as a fraction of the node spacing. */
export const LOOP_RISE = 0.75 * LOOP_H;

const POSIX: Record<string, RegExp> = {
  alpha: /\p{L}/u, digit: /[0-9]/, alnum: /[\p{L}0-9]/u, upper: /\p{Lu}/u, lower: /\p{Ll}/u,
  space: /\s/, blank: /[ \t]/, punct: /[!-\/:-@\[-`{-~]/, xdigit: /[0-9A-Fa-f]/,
  cntrl: /[\x00-\x1f\x7f]/, print: /[^\x00-\x1f\x7f]/, graph: /[^\s\x00-\x1f\x7f]/,
};

const SHORTHAND: Record<string, RegExp> = { d: /[0-9]/, w: /\w/, s: /\s/ };
const CONTROL: Record<string, string> = { t: '\t', n: '\n', r: '\r' };

const isDigit = (c: string | undefined) => c !== undefined && c >= '0' && c <= '9';
const lit = (c: string, label = c): Ast => ({ t: 'char', label, test: (x) => x === c });
const seq = (items: (Ast | null)[]): Ast => {
  const kept = items.filter((a): a is Ast => a !== null);
  return kept.length === 1 ? kept[0] : { t: 'cat', items: kept };
};

class Parser {
  private i = 0;
  private depth = 0;
  private dollar = false;
  private s: string[]; // code points, so astral characters stay whole

  constructor(src: string) { this.s = Array.from(src); }

  private peek() { return this.s[this.i]; }
  private eof() { return this.i >= this.s.length; }
  private take(c: string) {
    if (this.peek() !== c) return false;
    this.i++;
    return true;
  }

  /**
   * The whole pattern. Each top-level alternative may start with `^` and end
   * with `$`; wherever an anchor is missing, an implicit "anything" loop takes
   * its place (shared by all alternatives when none of them is anchored).
   */
  pattern(): { ast: Ast; sticky: boolean } {
    const branches: { caret: boolean; dollar: boolean; body: Ast }[] = [];
    do {
      const caret = this.take('^');
      this.dollar = false;
      const body = this.cat();
      branches.push({ caret, dollar: this.dollar, body });
    } while (this.take('|'));
    if (!this.eof()) throw new Error('unmatched )');

    const sharedPre = branches.every((b) => !b.caret);
    const sticky = branches.every((b) => !b.dollar); // then the accept state itself loops
    const alts = branches.map((b) => seq([
      b.caret || sharedPre ? null : { t: 'any', role: 'pre' },
      b.body,
      b.dollar || sticky ? null : { t: 'any', role: 'post' },
    ]));
    const body: Ast = alts.length === 1 ? alts[0] : { t: 'alt', items: alts };
    return { ast: seq([sharedPre ? { t: 'any', role: 'pre' } : null, body]), sticky };
  }

  private alt(): Ast {
    const items = [this.cat()];
    while (this.take('|')) items.push(this.cat());
    return items.length === 1 ? items[0] : { t: 'alt', items };
  }

  private cat(): Ast {
    const items: (Ast | null)[] = [];
    while (!this.eof() && this.peek() !== '|' && this.peek() !== ')') items.push(this.repeat());
    return seq(items);
  }

  private repeat(): Ast | null {
    let a = this.atom();
    for (;;) {
      let min: number, max: number;
      const c = this.peek();
      if (c === '*') { min = 0; max = Infinity; this.i++; }
      else if (c === '+') { min = 1; max = Infinity; this.i++; }
      else if (c === '?') { min = 0; max = 1; this.i++; }
      else if (c === '{' && isDigit(this.s[this.i + 1])) {
        const m = /^\{(\d+)(,(\d*))?\}/.exec(this.s.slice(this.i).join(''));
        if (!m) throw new Error('unterminated {');
        this.i += m[0].length;
        min = +m[1];
        max = m[2] ? (m[3] ? +m[3] : Infinity) : min;
        if (max < min) throw new Error(`bad repeat range {${min},${max}}`);
        if (min > MAX_COUNT || (max !== Infinity && max > MAX_COUNT)) {
          throw new Error(`repeat counts above ${MAX_COUNT} are too big to draw`);
        }
      } else break;
      if (!a) throw new Error('nothing to repeat');
      a = { t: 'rep', min, max, item: a };
    }
    return a;
  }

  private atom(): Ast | null {
    const c = this.s[this.i++];
    switch (c) {
      case '(': {
        if (this.peek() === '?') {
          if (this.s[this.i + 1] !== ':') throw new Error('(?...) groups are not supported');
          this.i += 2;
        }
        this.depth++;
        const a = this.alt();
        if (!this.take(')')) throw new Error('missing )');
        this.depth--;
        return a;
      }
      case '[': return this.bracket();
      case '.': return { t: 'char', label: '.', test: () => true };
      case '^': throw new Error('^ only works at the start of the pattern');
      case '$':
        if (this.depth || !(this.eof() || this.peek() === '|')) throw new Error('$ only works at the end of the pattern');
        this.dollar = true;
        return null;
      case '\\': return this.escape();
      case '*': case '+': case '?': throw new Error('nothing to repeat');
      case '{':
        if (isDigit(this.peek())) throw new Error('nothing to repeat');
        return lit(c);
      default: return lit(c);
    }
  }

  private escape(): Ast {
    const c = this.s[this.i++];
    if (c === undefined) throw new Error('trailing backslash');
    const shorthand = SHORTHAND[c.toLowerCase()];
    if (shorthand) {
      const want = c === c.toLowerCase();
      return { t: 'char', label: '\\' + c, test: (x) => shorthand.test(x) === want };
    }
    if ('<>bB'.includes(c)) throw new Error(`word boundaries (\\${c}) are not supported`);
    if (c >= '1' && c <= '9') throw new Error('backreferences are not regular, so no automaton can match them');
    if (CONTROL[c]) return lit(CONTROL[c], '\\' + c);
    // an escaped dot keeps its backslash so it cannot be mistaken for the wildcard
    return lit(c, c === '.' || c === '\\' ? '\\' + c : c);
  }

  /** POSIX bracket expression: no escapes inside, `]` first and `-` first/last are literal. */
  private bracket(): Ast {
    const start = this.i - 1;
    const negated = this.take('^');
    const tests: Test[] = [];
    for (;;) {
      if (this.eof()) throw new Error('missing ]');
      if (tests.length && this.take(']')) break;
      const lo = this.bracketItem();
      if (this.peek() === '-' && this.s[this.i + 1] !== undefined && this.s[this.i + 1] !== ']') {
        this.i++;
        const hi = this.bracketItem();
        if (typeof lo !== 'string' || typeof hi !== 'string') throw new Error('a class cannot be a range endpoint');
        const from = lo.codePointAt(0)!, to = hi.codePointAt(0)!;
        if (to < from) throw new Error(`bad range ${lo}-${hi}`);
        tests.push((x) => { const p = x.codePointAt(0)!; return p >= from && p <= to; });
      } else if (typeof lo === 'string') {
        tests.push((x) => x === lo);
      } else {
        tests.push(lo);
      }
    }
    // a lone named class is labelled by its name, which actually fits in a node
    const source = this.s.slice(start, this.i).join('');
    const lone = /^\[(\^?)\[:(\w+):\]\]$/.exec(source);
    const label = lone ? lone[1] + lone[2] : source;
    return { t: 'char', label, test: (x) => tests.some((f) => f(x)) !== negated };
  }

  /** One member of a bracket expression: a character, or a named class like [:alpha:]. */
  private bracketItem(): string | Test {
    const c = this.s[this.i++];
    const kind = this.peek();
    if (c !== '[' || (kind !== ':' && kind !== '.' && kind !== '=')) return c;
    const end = this.s.findIndex((x, j) => j > this.i && x === kind && this.s[j + 1] === ']');
    if (end < 0) throw new Error('missing ]');
    const name = this.s.slice(this.i + 1, end).join('');
    this.i = end + 2;
    if (kind !== ':') throw new Error(`[${kind}${name}${kind}] is not supported`);
    const re = POSIX[name];
    if (!re) throw new Error(`unknown class [:${name}:]`);
    return (x) => re.test(x);
  }
}

interface Frag { starts: number[]; ends: number[]; nullable: boolean; w: number; h: number; }

export function compile(src: string): Graph {
  const { ast, sticky } = new Parser(src).pattern();
  const nodes: GNode[] = [];
  const edges: GEdge[] = [];
  const seen = new Set<string>();

  const node = (kind: GNode['kind'], label: string, col: number, row: number, test?: Test, implicit?: GNode['implicit']) => {
    if (nodes.length >= MAX_NODES) throw new Error('too big to draw');
    const n: GNode = { id: nodes.length, kind, label, test, implicit, col, row, x: 0, y: 0, out: [] };
    nodes.push(n);
    return n.id;
  };
  const connect = (from: number[], to: number[]) => {
    for (const a of from) for (const b of to) {
      const key = a + '>' + b;
      if (seen.has(key)) continue;
      seen.add(key);
      const e: GEdge = { id: edges.length, from: a, to: b, ax: 0, ay: 0, cx: 0, cy: 0, bx: 0, by: 0 };
      edges.push(e);
      nodes[a].out.push(e);
    }
  };

  const build = (a: Ast, col: number, row: number): Frag => {
    switch (a.t) {
      case 'char': {
        const n = node('char', a.label, col, row, a.test);
        return { starts: [n], ends: [n], nullable: false, w: 1, h: 1 };
      }
      case 'cat': {
        let starts: number[] = [], ends: number[] = [], nullable = true, w = 0, h = 0;
        for (const item of a.items) {
          const f = build(item, col + w, row);
          connect(ends, f.starts);
          if (nullable) starts = starts.concat(f.starts);
          ends = f.nullable ? ends.concat(f.ends) : f.ends;
          nullable = nullable && f.nullable;
          w += f.w;
          h = Math.max(h, f.h);
        }
        return { starts, ends, nullable, w, h };
      }
      case 'alt': {
        const s = node('eps', '|', col, row);
        let r = row, w = 0, ends: number[] = [], anyNull = false;
        for (const item of a.items) {
          const f = build(item, col + 1, r);
          connect([s], f.starts);
          ends = ends.concat(f.ends);
          if (f.nullable) anyNull = true;
          r += f.h;
          w = Math.max(w, f.w);
        }
        if (anyNull) ends.push(s);
        return { starts: [s], ends, nullable: false, w: w + 1, h: Math.max(1, r - row) };
      }
      case 'any': {
        // "any symbol, any number of times": one node that loops on itself
        const n = node('char', 'Σ', col, row, () => true, a.role);
        connect([n], [n]);
        return { starts: [n], ends: [n], nullable: true, w: 1, h: 1 };
      }
      case 'rep': {
        // min..max copies in a row, then one node that every optional exit
        // funnels into (and, for an unbounded repeat, that loops back)
        const loop = a.max === Infinity;
        const copies = loop ? Math.max(1, a.min) : a.max;
        let starts: number[] = [], ends: number[] = [], nullable = true, w = 0, h = 0;
        let last: number[] = [];
        const exits: number[][] = [];
        for (let i = 0; i < copies; i++) {
          const f = build(a.item, col + w, row);
          if (!f.w) return f; // repeating nothing is still nothing
          connect(ends, f.starts);
          if (nullable) starts = starts.concat(f.starts);
          ends = f.nullable ? ends.concat(f.ends) : f.ends;
          nullable = nullable && f.nullable;
          w += f.w;
          h = Math.max(h, f.h);
          last = f.starts;
          if (i + 1 >= a.min) exits.push(ends);
        }
        if (!copies || a.min === a.max) return { starts, ends, nullable, w, h };
        const p = node('eps', loop ? (a.min ? '+' : '*') : '?', col + w, row);
        if (loop) connect([p], last); // looping back is the preferred branch
        for (const e of exits) connect(e, [p]);
        return {
          starts: a.min === 0 || nullable ? starts.concat(p) : starts,
          ends: [p], nullable: false, w: w + 1, h: Math.max(1, h),
        };
      }
    }
  };

  const top = build(ast, 0, 0);
  const accept = node('accept', '', top.w, 0);
  connect(top.ends, [accept]);
  if (sticky) connect([accept], [accept]);
  const starts = top.nullable ? top.starts.concat(accept) : top.starts;
  return { nodes, edges, starts, accept, sticky, cols: top.w + 1, rows: Math.max(1, top.h) };
}

/** Assign pixel positions and edge curves. Rows grow upward from the baseline. */
export function layout(g: Graph, x0: number, baseline: number, S: number) {
  for (const n of g.nodes) {
    n.x = x0 + n.col * S;
    n.y = baseline - n.row * S;
  }
  for (const e of g.edges) {
    const a = g.nodes[e.from], b = g.nodes[e.to];
    const dx = b.x - a.x, dy = b.y - a.y;
    e.ax = a.x; e.ay = a.y; e.bx = b.x; e.by = b.y;
    if (a === b) {
      // self-loop: a teardrop above the node
      e.cx = a.x - LOOP_W * S; e.c2x = a.x + LOOP_W * S;
      e.cy = e.c2y = a.y - LOOP_H * S;
    } else if (Math.abs(dy) < 0.5) {
      const adjacent = Math.abs(dx) < S * 1.01;
      e.cx = (a.x + b.x) / 2;
      if (dx > 0) e.cy = a.y - (adjacent ? 0.54 * S : Math.min(1.25 * S, 0.8 * S + 0.05 * dx));
      else e.cy = a.y + (adjacent ? 0.6 * S : Math.min(1.3 * S, 0.9 * S + 0.04 * -dx));
    } else if (dy < 0) {
      // going up: rise first, then run
      e.cx = a.x; e.cy = b.y;
    } else {
      // coming down: run first, then drop
      e.cx = b.x; e.cy = a.y;
    }
  }
}

export function bez(e: Curve, t: number) {
  const u = 1 - t;
  if (e.c2x !== undefined && e.c2y !== undefined) {
    const p = u * u * u, q = 3 * u * u * t, r = 3 * u * t * t, s = t * t * t;
    return { x: p * e.ax + q * e.cx + r * e.c2x + s * e.bx, y: p * e.ay + q * e.cy + r * e.c2y + s * e.by };
  }
  return {
    x: u * u * e.ax + 2 * u * t * e.cx + t * t * e.bx,
    y: u * u * e.ay + 2 * u * t * e.cy + t * t * e.by,
  };
}

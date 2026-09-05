// Regex -> AST -> node graph (a Glushkov-style position automaton with a few
// visible epsilon nodes for `|`, `+`, `*`, `?`), laid out on a grid.

export type Ast =
  | { t: 'char'; label: string; test: (c: string) => boolean }
  | { t: 'cat'; items: Ast[] }
  | { t: 'alt'; items: Ast[] }
  | { t: 'rep'; kind: '+' | '*' | '?'; item: Ast };

export interface GNode {
  id: number;
  kind: 'char' | 'eps' | 'accept';
  label: string;
  test?: (c: string) => boolean;
  col: number;
  row: number;
  x: number;
  y: number;
  out: GEdge[];
}

export interface GEdge {
  id: number;
  from: number;
  to: number;
  // quadratic bezier, filled in by layout()
  ax: number; ay: number; cx: number; cy: number; bx: number; by: number;
}

export interface Graph {
  nodes: GNode[];
  edges: GEdge[];
  starts: number[];
  accept: number;
  cols: number;
  rows: number;
}

const MAX_REPEAT = 12;
const MAX_NODES = 400;

class Parser {
  i = 0;
  s: string[]; // code points, so astral characters stay whole
  constructor(src: string) { this.s = Array.from(src); }
  rest() { return this.s.slice(this.i).join(''); }

  peek() { return this.s[this.i]; }
  eof() { return this.i >= this.s.length; }

  parse(): Ast {
    const a = this.alt();
    if (!this.eof()) throw new Error(`unexpected '${this.peek()}'`);
    return a;
  }

  alt(): Ast {
    const items = [this.cat()];
    while (this.peek() === '|') { this.i++; items.push(this.cat()); }
    return items.length === 1 ? items[0] : { t: 'alt', items };
  }

  cat(): Ast {
    const items: Ast[] = [];
    while (!this.eof() && this.peek() !== '|' && this.peek() !== ')') {
      const r = this.repeat();
      if (r) items.push(r);
    }
    return items.length === 1 ? items[0] : { t: 'cat', items };
  }

  repeat(): Ast | null {
    let a = this.atom();
    for (;;) {
      const c = this.peek();
      if (c === '*' || c === '+' || c === '?') {
        this.i++;
        if (!a) throw new Error('nothing to repeat');
        a = { t: 'rep', kind: c, item: a };
        if (this.peek() === '?') this.i++; // lazy modifier: same language
      } else if (c === '{') {
        const m = /^\{(\d+)(?:(,)(\d*))?\}/.exec(this.rest());
        if (!m) break; // literal brace, handled by atom()
        if (!a) throw new Error('nothing to repeat');
        this.i += m[0].length;
        if (this.peek() === '?') this.i++;
        const lo = Math.min(+m[1], MAX_REPEAT);
        const hi = m[2] ? (m[3] === '' ? Infinity : Math.min(+m[3], MAX_REPEAT)) : lo;
        if (hi < lo) throw new Error('bad repeat range');
        const items: Ast[] = [];
        for (let k = 0; k < lo; k++) items.push(a);
        if (hi === Infinity) {
          if (lo === 0) items.push({ t: 'rep', kind: '*', item: a });
          else items[items.length - 1] = { t: 'rep', kind: '+', item: a };
        } else {
          // nested optionals: a{1,3} = a(a(a)?)?
          let tail: Ast | null = null;
          for (let k = lo; k < hi; k++) {
            tail = { t: 'rep', kind: '?', item: tail ? { t: 'cat', items: [a, tail] } : a };
          }
          if (tail) items.push(tail);
        }
        a = { t: 'cat', items };
      } else break;
    }
    return a;
  }

  atom(): Ast | null {
    const c = this.s[this.i++];
    switch (c) {
      case '(': {
        if (this.s[this.i] === '?' && this.s[this.i + 1] === ':') this.i += 2;
        else if (this.s[this.i] === '?' && this.s[this.i + 1] === '<' && !/^\?<[=!]/.test(this.rest())) {
          const end = this.s.indexOf('>', this.i);
          if (end < 0) throw new Error('bad group name');
          this.i = end + 1;
        } else if (this.peek() === '?') throw new Error('lookaround is not supported');
        const a = this.alt();
        if (this.s[this.i++] !== ')') throw new Error('missing )');
        return a;
      }
      case '[': return this.klass();
      case '.': return { t: 'char', label: '.', test: (ch) => ch !== '\n' };
      case '^': case '$': return null; // matching is always anchored
      case '\\': return this.escape();
      case '*': case '+': case '?': throw new Error('nothing to repeat');
      default: return lit(c);
    }
  }

  escape(): Ast {
    if (this.eof()) throw new Error('trailing \\');
    const c = this.s[this.i++];
    const cls = classEscape(c);
    if (cls) return { t: 'char', label: '\\' + c, test: cls };
    const ch = charEscape(c);
    return { t: 'char', label: ch === c ? (/[.\\]/.test(c) ? '\\' + c : c) : '\\' + c, test: (x) => x === ch };
  }

  klass(): Ast {
    const start = this.i - 1;
    let neg = false;
    if (this.peek() === '^') { neg = true; this.i++; }
    const tests: ((c: string) => boolean)[] = [];
    let first = true;
    for (;;) {
      if (this.eof()) throw new Error('missing ]');
      let c = this.s[this.i++];
      if (c === ']' && !first) break;
      first = false;
      let single: string | null = c;
      if (c === '\\') {
        if (this.eof()) throw new Error('trailing \\');
        const e = this.s[this.i++];
        const cls = classEscape(e);
        if (cls) { tests.push(cls); single = null; }
        else single = charEscape(e);
      }
      if (single !== null) {
        if (this.peek() === '-' && this.s[this.i + 1] !== undefined && this.s[this.i + 1] !== ']') {
          this.i++;
          let hi = this.s[this.i++];
          if (hi === '\\') hi = charEscape(this.s[this.i++] ?? '\\');
          const lo = single;
          if (hi < lo) throw new Error('bad class range');
          tests.push((x) => x >= lo && x <= hi);
        } else {
          const ch = single;
          tests.push((x) => x === ch);
        }
      }
    }
    const label = this.s.slice(start, this.i).join('');
    return { t: 'char', label, test: (x) => tests.some((f) => f(x)) !== neg };
  }
}

function lit(c: string): Ast {
  return { t: 'char', label: c, test: (x) => x === c };
}

function charEscape(c: string): string {
  switch (c) {
    case 'n': return '\n';
    case 't': return '\t';
    case 'r': return '\r';
    default: return c;
  }
}

function classEscape(c: string): ((x: string) => boolean) | null {
  switch (c) {
    case 'd': return (x) => x >= '0' && x <= '9';
    case 'D': return (x) => !(x >= '0' && x <= '9');
    case 'w': return (x) => /\w/.test(x);
    case 'W': return (x) => !/\w/.test(x);
    case 's': return (x) => /\s/.test(x);
    case 'S': return (x) => !/\s/.test(x);
    default: return null;
  }
}

interface Frag { starts: number[]; ends: number[]; nullable: boolean; w: number; h: number; }

export function compile(src: string): Graph {
  const ast = new Parser(src).parse();
  const nodes: GNode[] = [];
  const edges: GEdge[] = [];
  const seen = new Set<string>();

  const node = (kind: GNode['kind'], label: string, col: number, row: number, test?: GNode['test']) => {
    if (nodes.length >= MAX_NODES) throw new Error('regex is too large');
    const n: GNode = { id: nodes.length, kind, label, test, col, row, x: 0, y: 0, out: [] };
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
      case 'rep': {
        const f = build(a.item, col, row);
        const p = node('eps', a.kind, col + f.w, row);
        connect(f.ends, [p]);
        if (a.kind !== '?') connect([p], f.starts); // loop back (preferred branch)
        const skip = a.kind !== '+' || f.nullable;
        return {
          starts: skip ? f.starts.concat(p) : f.starts,
          ends: [p], nullable: false, w: f.w + 1, h: Math.max(1, f.h),
        };
      }
    }
  };

  const top = build(ast, 0, 0);
  const accept = node('accept', '', top.w, 0);
  connect(top.ends, [accept]);
  const starts = top.nullable ? top.starts.concat(accept) : top.starts;
  return { nodes, edges, starts, accept, cols: top.w + 1, rows: Math.max(1, top.h) };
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
    if (Math.abs(dy) < 0.5) {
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

export function bez(e: { ax: number; ay: number; cx: number; cy: number; bx: number; by: number }, t: number) {
  const u = 1 - t;
  return {
    x: u * u * e.ax + 2 * u * t * e.cx + t * t * e.bx,
    y: u * u * e.ay + 2 * u * t * e.cy + t * t * e.by,
  };
}

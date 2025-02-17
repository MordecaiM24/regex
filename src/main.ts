// Tiny finite state machine playground.
//
// Machine format, one thing per line:
//   start q0
//   accept q2 q3
//   q0 a q1        (transition: from, symbol, to)
//
// Multiple transitions on the same symbol are allowed (nondeterministic),
// `*` as a symbol matches anything.
// TODO: drag states around, the circle layout gets messy fast

interface Edge { from: string; sym: string; to: string; }

interface Machine {
  states: string[];
  start: string;
  accept: Set<string>;
  edges: Edge[];
}

function parse(text: string): Machine {
  const m: Machine = { states: [], start: '', accept: new Set(), edges: [] };
  const addState = (s: string) => { if (!m.states.includes(s)) m.states.push(s); };
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const parts = lines[i].trim().split(/\s+/);
    if (parts[0] === '' || parts[0].startsWith('#')) continue;
    if (parts[0] === 'start') {
      m.start = parts[1];
      addState(parts[1]);
    } else if (parts[0] === 'accept') {
      for (const s of parts.slice(1)) { m.accept.add(s); addState(s); }
    } else if (parts.length === 3) {
      m.edges.push({ from: parts[0], sym: parts[1], to: parts[2] });
      addState(parts[0]);
      addState(parts[2]);
    } else {
      throw new Error('line ' + (i + 1) + ': expected "from symbol to"');
    }
  }
  if (!m.start) throw new Error('no start state');
  return m;
}

/** Returns the set of states we're in after each prefix of the input. */
function run(m: Machine, input: string): Set<string>[] {
  let cur = new Set([m.start]);
  const history = [cur];
  for (const ch of input) {
    const next = new Set<string>();
    for (const s of cur) {
      for (const e of m.edges) {
        if (e.from === s && (e.sym === ch || e.sym === '*')) next.add(e.to);
      }
    }
    cur = next;
    history.push(cur);
  }
  return history;
}

// --- drawing ----------------------------------------------------------------

const canvas = document.getElementById('c') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;
const specInput = document.getElementById('spec') as HTMLTextAreaElement;
const strInput = document.getElementById('str') as HTMLInputElement;
const statusEl = document.getElementById('status')!;
const errEl = document.getElementById('err')!;

const R = 24;

function positions(m: Machine) {
  // states evenly around a circle
  const pos = new Map<string, { x: number; y: number }>();
  const cx = canvas.width / 2, cy = canvas.height / 2;
  const rad = Math.min(cx, cy) - 60;
  m.states.forEach((s, i) => {
    const a = (i / m.states.length) * Math.PI * 2 - Math.PI;
    pos.set(s, { x: cx + Math.cos(a) * rad, y: cy + Math.sin(a) * rad });
  });
  return pos;
}

function draw(m: Machine, active: Set<string>) {
  ctx.fillStyle = '#222';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const pos = positions(m);

  ctx.font = '14px monospace';
  for (const e of m.edges) {
    const a = pos.get(e.from)!, b = pos.get(e.to)!;
    ctx.strokeStyle = '#999';
    ctx.fillStyle = '#999';
    if (e.from === e.to) {
      // self loop
      ctx.beginPath();
      ctx.arc(a.x, a.y - R - 12, 14, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#fff';
      ctx.fillText(e.sym, a.x - 4, a.y - R - 32);
      continue;
    }
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    const x1 = a.x + Math.cos(ang) * R, y1 = a.y + Math.sin(ang) * R;
    const x2 = b.x - Math.cos(ang) * R, y2 = b.y - Math.sin(ang) * R;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - Math.cos(ang - 0.4) * 10, y2 - Math.sin(ang - 0.4) * 10);
    ctx.lineTo(x2 - Math.cos(ang + 0.4) * 10, y2 - Math.sin(ang + 0.4) * 10);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.fillText(e.sym, (x1 + x2) / 2 + 4, (y1 + y2) / 2 - 4);
  }

  for (const s of m.states) {
    const p = pos.get(s)!;
    ctx.beginPath();
    ctx.arc(p.x, p.y, R, 0, Math.PI * 2);
    ctx.fillStyle = active.has(s) ? '#e8c547' : '#444';
    ctx.fill();
    ctx.strokeStyle = '#ccc';
    ctx.stroke();
    if (m.accept.has(s)) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, R - 5, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (s === m.start) {
      ctx.beginPath();
      ctx.moveTo(p.x - R - 30, p.y);
      ctx.lineTo(p.x - R, p.y);
      ctx.stroke();
    }
    ctx.fillStyle = active.has(s) ? '#000' : '#fff';
    ctx.font = '13px sans-serif';
    ctx.fillText(s, p.x - ctx.measureText(s).width / 2, p.y + 5);
  }
}

function update() {
  let m: Machine;
  try {
    m = parse(specInput.value);
    errEl.textContent = '';
  } catch (err) {
    errEl.textContent = (err as Error).message;
    return;
  }
  const history = run(m, strInput.value);
  const cur = history[history.length - 1];
  draw(m, cur);
  if ([...cur].some((s) => m.accept.has(s))) {
    statusEl.textContent = 'ACCEPT';
    statusEl.style.color = '#4f4';
  } else if (cur.size === 0) {
    statusEl.textContent = 'REJECT (stuck)';
    statusEl.style.color = '#f66';
  } else {
    statusEl.textContent = 'REJECT';
    statusEl.style.color = '#f66';
  }
}

specInput.addEventListener('input', update);
strInput.addEventListener('input', update);
update();

// WebGL lightning: every edge is a ribbon mesh along its bezier curve; the
// fragment shader draws a glowing iso-line of an animated noise field in
// ribbon space (u = arc length, y = signed distance across).

import { bez, type Curve, type Graph } from './regex';

const VERT = `#version 300 es
in vec2 aPos;
in vec4 aData; // u (arc length), y (across), length, seed
in float aAmp; // how wild this bolt is (self-loops are kept tidy)
uniform vec2 uView;   // design-space size
uniform vec2 uCam;    // camera offset
out vec4 vData;
out float vAmp;
void main() {
  vData = aData;
  vAmp = aAmp;
  vec2 c = (aPos - uCam) / uView * 2.0 - 1.0;
  gl_Position = vec4(c.x, -c.y, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
in vec4 vData;
in float vAmp;
uniform float uTime;
uniform float uHalf;  // ribbon half width
uniform float uUnit;  // size unit (1 == reference layout)
uniform float uBoost; // 0 = calm; explosions push it up and the bolts go berserk
out vec4 outColor;

// Simplex 3D noise (Ian McEwan / Ashima Arts, MIT)
vec4 permute(vec4 x){ return mod(((x*34.0)+1.0)*x, 289.0); }
vec4 taylorInvSqrt(vec4 r){ return 1.79284291400159 - 0.85373472095314 * r; }
float snoise(vec3 v){
  const vec2 C = vec2(1.0/6.0, 1.0/3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i  = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod(i, 289.0);
  vec4 p = permute(permute(permute(
            i.z + vec4(0.0, i1.z, i2.z, 1.0))
          + i.y + vec4(0.0, i1.y, i2.y, 1.0))
          + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 1.0/7.0;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0,p0), dot(p1,p1), dot(p2,p2), dot(p3,p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.6 - vec4(dot(x0,x0), dot(x1,x1), dot(x2,x2), dot(x3,x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m * m, vec4(dot(p0,x0), dot(p1,x1), dot(p2,x2), dot(p3,x3)));
}

// piecewise-linear noise along the bolt: straight strokes joined at sharp corners
float knot(float i, float seed, float t) {
  return snoise(vec3(i * 1.71 + seed * 13.1, seed * 3.7 + i * 0.37, t));
}
float zigzag(float x, float seed, float t) {
  float i = floor(x), fr = fract(x);
  return mix(knot(i, seed, t), knot(i + 1.0, seed, t), fr);
}

void main() {
  float u = vData.x / uUnit, y = vData.y / uUnit, len = vData.z / uUnit, seed = vData.w;
  float t = uTime;

  // pinned at both ends, free in the middle
  float env = smoothstep(0.0, 30.0, u) * smoothstep(0.0, 30.0, len - u);
  env = 0.08 + 0.92 * env;

  float wander = snoise(vec3(u * 0.011 + seed * 5.0, seed * 7.3, t * 0.45));
  float big    = zigzag(u / 21.0 + seed * 3.0, seed, t * 0.75);
  float gate   = smoothstep(-0.5, 0.4, snoise(vec3(u * 0.012 - seed * 2.0, seed, t * 0.3 + 3.0)));
  float small  = zigzag(u / 8.5 - seed * 5.0, seed + 4.0, t * 1.25 + 7.0);
  // a little y-dependence makes the iso-line pinch, fatten and shed islands
  float curl   = snoise(vec3(u * 0.034 + seed * 3.1, y * 0.036 + seed, t * 0.9));
  float f = y - (wander * 5.0 + big * 24.0 + small * 19.0 * mix(gate, 1.0, min(uBoost, 1.0)) + curl * 10.0) * env * vAmp * (1.0 + 0.55 * uBoost);
  float d = abs(f);

  // thickness breathes along the bolt
  float fat = snoise(vec3(u * 0.025 + 9.0, seed * 11.0, t * 0.8));
  float w = (2.0 + 3.0 * smoothstep(-0.2, 0.9, fat)) * (1.0 + 0.5 * uBoost);

  float core = 1.0 - smoothstep(w, w + 1.4, d);
  float g = max(d - w, 0.0);
  float halo = 0.9 * exp(-g / 3.6) + 0.2 * exp(-g / 11.0);

  // fade out at the ribbon borders so the mesh never shows
  float edge = 1.0 - smoothstep(0.62, 1.0, abs(vData.y) / uHalf);
  vec3 col = vec3(0.14, 0.66, 0.88) * halo + vec3(0.86, 0.99, 1.0) * core;
  outColor = vec4(col * edge * (1.0 + 0.45 * uBoost), 1.0);
}`;

export class Lightning {
  gl: WebGL2RenderingContext;
  prog: WebGLProgram;
  vao: WebGLVertexArrayObject;
  buf: WebGLBuffer;
  count = 0;
  half = 36;
  unit = 1;
  uView: WebGLUniformLocation; uTime: WebGLUniformLocation; uHalf: WebGLUniformLocation; uUnit: WebGLUniformLocation; uBoost: WebGLUniformLocation; uCam: WebGLUniformLocation;

  constructor(public canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader error');
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG));
    gl.bindAttribLocation(prog, 0, 'aPos');
    gl.bindAttribLocation(prog, 1, 'aData');
    gl.bindAttribLocation(prog, 2, 'aAmp');
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || 'link error');
    this.prog = prog;
    this.uView = gl.getUniformLocation(prog, 'uView')!;
    this.uTime = gl.getUniformLocation(prog, 'uTime')!;
    this.uHalf = gl.getUniformLocation(prog, 'uHalf')!;
    this.uUnit = gl.getUniformLocation(prog, 'uUnit')!;
    this.uBoost = gl.getUniformLocation(prog, 'uBoost')!;
    this.uCam = gl.getUniformLocation(prog, 'uCam')!;
    this.vao = gl.createVertexArray()!;
    this.buf = gl.createBuffer()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 8);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 28, 24);
  }

  /**
   * Rebuild ribbon meshes for the laid-out graph. `unit` is S / reference S.
   * `off` optionally displaces each node (x, y pairs) - used when blasts knock them about.
   */
  setGraph(g: Graph, unit: number, off?: Float32Array) {
    const gl = this.gl;
    this.unit = unit;
    this.half = 38 * unit;
    const N = 28;
    const verts: number[] = [];
    for (const e of g.edges) {
      // sample the curve
      const pts: { x: number; y: number }[] = [];
      let c: Curve = e;
      if (off) {
        const ax = off[e.from * 2], ay = off[e.from * 2 + 1], bx = off[e.to * 2], by = off[e.to * 2 + 1];
        const mx = (ax + bx) / 2, my = (ay + by) / 2;
        c = { ...e, ax: e.ax + ax, ay: e.ay + ay, bx: e.bx + bx, by: e.by + by, cx: e.cx + mx, cy: e.cy + my };
        if (e.c2x !== undefined && e.c2y !== undefined) { c.c2x = e.c2x + mx; c.c2y = e.c2y + my; }
      }
      for (let i = 0; i <= N; i++) pts.push(bez(c, i / N));
      const arc = [0];
      for (let i = 1; i <= N; i++) arc.push(arc[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
      const len = arc[N];
      const seed = ((e.id * 0.6180339887) % 1) * 10 + 1;
      const amp = e.from === e.to ? 0.45 : 1;
      const side = (i: number, s: number) => {
        const a = pts[Math.max(0, i - 1)], b = pts[Math.min(N, i + 1)];
        const tx = b.x - a.x, ty = b.y - a.y, tl = Math.hypot(tx, ty) || 1;
        // normal points "up" for a left-to-right edge
        const nx = ty / tl, ny = -tx / tl;
        return [pts[i].x + nx * this.half * s, pts[i].y + ny * this.half * s, arc[i], this.half * s, len, seed, amp];
      };
      for (let i = 0; i < N; i++) {
        const a0 = side(i, -1), a1 = side(i, 1), b0 = side(i + 1, -1), b1 = side(i + 1, 1);
        verts.push(...a0, ...a1, ...b0, ...b0, ...a1, ...b1);
      }
    }
    this.count = verts.length / 7;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.DYNAMIC_DRAW);
  }

  draw(time: number, viewW: number, viewH: number, camX = 0, camY = 0, boost = 0) {
    const gl = this.gl;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0x17 / 255, 0x18 / 255, 0x20 / 255, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!this.count) return;
    gl.useProgram(this.prog);
    gl.uniform2f(this.uView, viewW, viewH);
    gl.uniform1f(this.uTime, time);
    gl.uniform1f(this.uHalf, this.half);
    gl.uniform1f(this.uUnit, this.unit);
    gl.uniform2f(this.uCam, camX, camY);
    gl.uniform1f(this.uBoost, boost);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, this.count);
  }
}

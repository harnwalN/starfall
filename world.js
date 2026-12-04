// world.js — rendering: sky, terrain, water, clouds, aircraft meshes, effects, camera.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// ---------------------------------------------------------------------------
// Deterministic noise (value noise, inline)
// ---------------------------------------------------------------------------
function hash2(ix, iz) {
  let h = (Math.imul(ix | 0, 374761393) + Math.imul(iz | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}
function vnoise(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const a = hash2(ix, iz), b = hash2(ix + 1, iz), c = hash2(ix, iz + 1), d = hash2(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz; // 0..1
}
function fbm(x, z, oct) {
  let s = 0, a = 0.5, f = 1, n = 0;
  for (let i = 0; i < oct; i++) {
    s += a * (vnoise(x * f + i * 17.31, z * f - i * 9.73) * 2 - 1);
    n += a; a *= 0.5; f *= 2.03;
  }
  return s / n; // ~ -1..1
}
function ridged(x, z, oct) {
  let s = 0, a = 0.5, f = 1, n = 0;
  for (let i = 0; i < oct; i++) {
    let r = 1 - Math.abs(vnoise(x * f + i * 31.7, z * f + i * 5.13) * 2 - 1);
    r *= r;
    s += a * r; n += a; a *= 0.5; f *= 2.1;
  }
  return s / n; // 0..1
}
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (a, b, v) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };

// Terrain constants
const T_HALF = 45000;          // terrain spans ±45 km
const T_SEG = 400;             // segments per side
const T_CELL = (T_HALF * 2) / T_SEG;
const T_N = T_SEG + 1;

function terrainRaw(x, z) {
  const c = fbm(x * 0.00004 + 7.3, z * 0.00004 - 2.1, 4);           // continents
  let h = 230 + c * 900;
  const mask = smoothstep(-0.05, 0.4, c);                             // mountains inland
  const r = ridged(x * 0.00012 + 1.7, z * 0.00012 + 9.2, 5);
  h += Math.pow(r, 2.2) * 1700 * mask;
  h += fbm(x * 0.0007 + 3.3, z * 0.0007 + 1.1, 3) * 70;               // hills
  // fall off to ocean near the edge of the mesh
  const e = Math.max(Math.abs(x), Math.abs(z));
  const f = 1 - smoothstep(T_HALF - 9000, T_HALF - 800, e);
  return h * f + -90 * (1 - f);
}

// ---------------------------------------------------------------------------
// Shader helpers (log depth support for custom materials)
// ---------------------------------------------------------------------------
const VS_HEAD = '#include <common>\n#include <logdepthbuf_pars_vertex>\n';
const VS_TAIL = '#include <logdepthbuf_vertex>\n';
const FS_HEAD = '#include <common>\n#include <logdepthbuf_pars_fragment>\n';
const FS_TAIL = '#include <logdepthbuf_fragment>\n';

function srgbVec(hex) {
  return new THREE.Vector3(((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255);
}

function makePuffTexture() {
  const S = 128;
  const cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const ctx = cv.getContext('2d');
  const img = ctx.createImageData(S, S);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = (x + 0.5) / S * 2 - 1, v = (y + 0.5) / S * 2 - 1;
      const d = Math.sqrt(u * u + v * v);
      const n = fbm(u * 3 + 10, v * 3 + 4, 4) * 0.5 + 0.5;
      let a = clamp01(1 - d * (1.05 - 0.45 * (n - 0.5) * 2));
      a = a * a * (3 - 2 * a);
      a *= 0.55 + 0.45 * n;
      const shade = 0.86 + 0.14 * clamp01(1 - (v + 1) * 0.5) + 0.05 * n;
      const i = (y * S + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = Math.min(255, shade * 255);
      img.data[i + 3] = a * 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

// ---------------------------------------------------------------------------
// GPU point particle system (CPU-simulated, single draw call)
// ---------------------------------------------------------------------------
class ParticleSystem {
  constructor(cap, additive, tex, fogColor, fogDensity) {
    this.cap = cap; this.n = 0;
    this.p = new Float32Array(cap * 3); this.v = new Float32Array(cap * 3);
    this.age = new Float32Array(cap); this.life = new Float32Array(cap);
    this.s0 = new Float32Array(cap); this.s1 = new Float32Array(cap);
    this.c0 = new Float32Array(cap * 3); this.c1 = new Float32Array(cap * 3);
    this.a0 = new Float32Array(cap); this.drag = new Float32Array(cap);
    this.grav = new Float32Array(cap); this.fin = new Float32Array(cap);
    this.gPos = new Float32Array(cap * 3); this.gCol = new Float32Array(cap * 4); this.gSize = new Float32Array(cap);
    const geo = new THREE.BufferGeometry();
    this.aPos = new THREE.BufferAttribute(this.gPos, 3).setUsage(THREE.DynamicDrawUsage);
    this.aCol = new THREE.BufferAttribute(this.gCol, 4).setUsage(THREE.DynamicDrawUsage);
    this.aSize = new THREE.BufferAttribute(this.gSize, 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.aPos);
    geo.setAttribute('aColor', this.aCol);
    geo.setAttribute('aSize', this.aSize);
    geo.setDrawRange(0, 0);
    this.uniforms = {
      uTex: { value: tex }, uScale: { value: 800 },
      uFogColor: { value: fogColor }, uFogDensity: { value: fogDensity },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      defines: additive ? { ADDITIVE: 1 } : {},
      transparent: true, depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      vertexShader: VS_HEAD + `
        uniform float uScale; uniform float uFogDensity;
        attribute vec4 aColor; attribute float aSize;
        varying vec4 vColor; varying float vFog;
        void main(){
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          float d = max(-mv.z, 0.1);
          gl_PointSize = min(aSize * uScale / d, 1500.0);
          gl_Position = projectionMatrix * mv;
          float fd = uFogDensity * d;
          vFog = 1.0 - exp(-fd * fd);
          vColor = aColor;
          ${VS_TAIL}
        }`,
      fragmentShader: FS_HEAD + `
        uniform sampler2D uTex; uniform vec3 uFogColor;
        varying vec4 vColor; varying float vFog;
        void main(){
          vec4 t = texture2D(uTex, gl_PointCoord);
          float a = t.a * vColor.a;
          if (a < 0.004) discard;
          vec3 c = vColor.rgb * t.rgb;
          #ifdef ADDITIVE
            c *= (1.0 - vFog);
          #else
            c = mix(c, uFogColor, vFog);
          #endif
          gl_FragColor = vec4(c, a);
          ${FS_TAIL}
        }`,
    });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = additive ? 3 : 2;
  }
  emit(px, py, pz, vx, vy, vz, life, s0, s1, r0, g0, b0, r1, g1, b1, a0, drag, grav, fadeIn) {
    if (this.n >= this.cap) return;
    const i = this.n++, i3 = i * 3;
    this.p[i3] = px; this.p[i3 + 1] = py; this.p[i3 + 2] = pz;
    this.v[i3] = vx; this.v[i3 + 1] = vy; this.v[i3 + 2] = vz;
    this.age[i] = 0; this.life[i] = life; this.s0[i] = s0; this.s1[i] = s1;
    this.c0[i3] = r0; this.c0[i3 + 1] = g0; this.c0[i3 + 2] = b0;
    this.c1[i3] = r1; this.c1[i3 + 1] = g1; this.c1[i3 + 2] = b1;
    this.a0[i] = a0; this.drag[i] = drag; this.grav[i] = grav; this.fin[i] = fadeIn;
  }
  _copy(dst, src) {
    const d3 = dst * 3, s3 = src * 3;
    for (let k = 0; k < 3; k++) {
      this.p[d3 + k] = this.p[s3 + k]; this.v[d3 + k] = this.v[s3 + k];
      this.c0[d3 + k] = this.c0[s3 + k]; this.c1[d3 + k] = this.c1[s3 + k];
    }
    this.age[dst] = this.age[src]; this.life[dst] = this.life[src];
    this.s0[dst] = this.s0[src]; this.s1[dst] = this.s1[src]; this.a0[dst] = this.a0[src];
    this.drag[dst] = this.drag[src]; this.grav[dst] = this.grav[src]; this.fin[dst] = this.fin[src];
  }
  update(dt) {
    let i = 0;
    while (i < this.n) {
      this.age[i] += dt;
      if (this.age[i] >= this.life[i]) { this.n--; if (i !== this.n) this._copy(i, this.n); continue; }
      const i3 = i * 3;
      const dr = Math.exp(-this.drag[i] * dt);
      this.v[i3] *= dr; this.v[i3 + 1] = this.v[i3 + 1] * dr - this.grav[i] * dt; this.v[i3 + 2] *= dr;
      this.p[i3] += this.v[i3] * dt; this.p[i3 + 1] += this.v[i3 + 1] * dt; this.p[i3 + 2] += this.v[i3 + 2] * dt;
      const t = this.age[i] / this.life[i];
      const i4 = i * 4;
      this.gPos[i3] = this.p[i3]; this.gPos[i3 + 1] = this.p[i3 + 1]; this.gPos[i3 + 2] = this.p[i3 + 2];
      this.gCol[i4] = this.c0[i3] + (this.c1[i3] - this.c0[i3]) * t;
      this.gCol[i4 + 1] = this.c0[i3 + 1] + (this.c1[i3 + 1] - this.c0[i3 + 1]) * t;
      this.gCol[i4 + 2] = this.c0[i3 + 2] + (this.c1[i3 + 2] - this.c0[i3 + 2]) * t;
      this.gCol[i4 + 3] = this.a0[i] * Math.min(1, t * this.fin[i]) * (1 - t);
      this.gSize[i] = this.s0[i] + (this.s1[i] - this.s0[i]) * Math.sqrt(t);
      i++;
    }
    this.points.geometry.setDrawRange(0, this.n);
    if (this.n > 0) {
      this.aPos.needsUpdate = true; this.aCol.needsUpdate = true; this.aSize.needsUpdate = true;
    }
  }
}

// ---------------------------------------------------------------------------
// Camera-facing ribbon trail (contrails / wingtip vapor)
// ---------------------------------------------------------------------------
class Ribbon {
  constructor(scene, cap, interval, maxAge, width, growth, alpha) {
    this.cap = cap; this.interval = interval; this.maxAge = maxAge;
    this.width = width; this.growth = growth; this.alpha = alpha;
    this.pts = new Float32Array(cap * 3); this.t = new Float32Array(cap); this.k = new Float32Array(cap);
    this.head = -1; this.count = 0; this.lastPush = -1e9;
    const geo = new THREE.BufferGeometry();
    this.pos = new Float32Array(cap * 2 * 3);
    this.col = new Float32Array(cap * 2 * 4);
    this.aPos = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.aCol = new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.aPos);
    geo.setAttribute('color', this.aCol);
    const idx = new Uint16Array((cap - 1) * 6);
    for (let i = 0; i < cap - 1; i++) {
      const a = i * 2;
      idx.set([a, a + 1, a + 2, a + 1, a + 3, a + 2], i * 6);
    }
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    this.mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    this.mesh.visible = false;
    this.scene = scene;
    scene.add(this.mesh);
  }
  add(p, k, now) {
    if (now - this.lastPush >= this.interval || this.count === 0) {
      this.head = (this.head + 1) % this.cap;
      this.count = Math.min(this.count + 1, this.cap);
      this.lastPush = now;
    }
    const h3 = this.head * 3;
    this.pts[h3] = p.x; this.pts[h3 + 1] = p.y; this.pts[h3 + 2] = p.z;
    this.t[this.head] = now; this.k[this.head] = k;
  }
  build(cam, now) {
    let n = 0, maxA = 0;
    const P = this.pts;
    for (let i = 0; i < this.count; i++) {
      const id = (this.head - i + this.cap) % this.cap;
      const age = now - this.t[id];
      if (age > this.maxAge) break;
      const prev = i > 0 ? (this.head - i + 1 + this.cap) % this.cap : id;
      const next = i < this.count - 1 ? (this.head - i - 1 + this.cap) % this.cap : id;
      let tx = P[prev * 3] - P[next * 3], ty = P[prev * 3 + 1] - P[next * 3 + 1], tz = P[prev * 3 + 2] - P[next * 3 + 2];
      const px = P[id * 3], py = P[id * 3 + 1], pz = P[id * 3 + 2];
      const cx = cam.x - px, cy = cam.y - py, cz = cam.z - pz;
      let sx = ty * cz - tz * cy, sy = tz * cx - tx * cz, sz = tx * cy - ty * cx;
      const sl = Math.hypot(sx, sy, sz) || 1;
      const w = this.width * (1 + age * this.growth) * 0.5 / sl;
      sx *= w; sy *= w; sz *= w;
      const o = i * 6;
      this.pos[o] = px + sx; this.pos[o + 1] = py + sy; this.pos[o + 2] = pz + sz;
      this.pos[o + 3] = px - sx; this.pos[o + 4] = py - sy; this.pos[o + 5] = pz - sz;
      let a = this.k[id] * this.alpha * (1 - age / this.maxAge);
      if (i === 0) a = 0;
      if (a > maxA) maxA = a;
      const c = i * 8;
      this.col[c] = this.col[c + 1] = this.col[c + 2] = 1; this.col[c + 3] = a;
      this.col[c + 4] = this.col[c + 5] = this.col[c + 6] = 1; this.col[c + 7] = a;
      n++;
    }
    if (n < 2 || maxA < 0.002) { this.mesh.visible = false; return; }
    this.mesh.visible = true;
    this.mesh.geometry.setDrawRange(0, (n - 1) * 6);
    this.aPos.needsUpdate = true; this.aCol.needsUpdate = true;
  }
  dispose() {
    this.scene.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

// ---------------------------------------------------------------------------
// Procedural aircraft geometry
// ---------------------------------------------------------------------------
function prep(g) {
  if (g.index) g = g.toNonIndexed();
  if (g.getAttribute('uv')) g.deleteAttribute('uv');
  if (g.getAttribute('uv1')) g.deleteAttribute('uv1');
  g.computeVertexNormals();
  return g;
}

function mirrorX(g) {
  const m = g.clone();
  const p = m.attributes.position.array;
  for (let i = 0; i < p.length; i += 3) p[i] = -p[i];
  for (let t = 0; t < p.length; t += 9) {
    for (let k = 0; k < 3; k++) { const tmp = p[t + 3 + k]; p[t + 3 + k] = p[t + 6 + k]; p[t + 6 + k] = tmp; }
  }
  m.computeVertexNormals();
  return m;
}

function pushTri(out, a, b, c, dx, dy, dz) {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  if (nx * dx + ny * dy + nz * dz < 0) { const t = b; b = c; c = t; }
  out.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
}

// Flat plate with thickness (in x-z plane, thickness along y), tapering toward max x.
function prism(pts, t, taper = 0.6) {
  let minX = Infinity, maxX = -Infinity, cx = 0, cz = 0;
  for (const p of pts) { minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); cx += p[0]; cz += p[1]; }
  cx /= pts.length; cz /= pts.length;
  const th = (p) => t * (1 - taper * ((p[0] - minX) / ((maxX - minX) || 1))) * 0.5;
  const tris = THREE.ShapeUtils.triangulateShape(pts.map((p) => new THREE.Vector2(p[0], p[1])), []);
  const out = [];
  const top = pts.map((p) => [p[0], th(p), p[1]]);
  const bot = pts.map((p) => [p[0], -th(p), p[1]]);
  for (const [a, b, c] of tris) {
    pushTri(out, top[a], top[b], top[c], 0, 1, 0);
    pushTri(out, bot[a], bot[b], bot[c], 0, -1, 0);
  }
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length;
    const dx = (pts[i][0] + pts[j][0]) * 0.5 - cx, dz = (pts[i][1] + pts[j][1]) * 0.5 - cz;
    pushTri(out, top[i], top[j], bot[j], dx, 0, dz);
    pushTri(out, top[i], bot[j], bot[i], dx, 0, dz);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
  g.computeVertexNormals();
  return g;
}

// Lofted body: rings [z, rx, ry, yCenter], nose first (most negative z).
function loft(rings, seg, xOff = 0) {
  const pos = [], idx = [];
  for (const [z, rx, ry, yc] of rings) {
    for (let j = 0; j < seg; j++) {
      const a = (j / seg) * Math.PI * 2;
      pos.push(xOff + Math.cos(a) * rx, yc + Math.sin(a) * ry, z);
    }
  }
  for (let i = 0; i < rings.length - 1; i++) {
    for (let j = 0; j < seg; j++) {
      const j1 = (j + 1) % seg;
      const a = i * seg + j, b = i * seg + j1, c = (i + 1) * seg + j, d = (i + 1) * seg + j1;
      idx.push(a, b, c, b, d, c);
    }
  }
  const last = rings[rings.length - 1];
  const ci = pos.length / 3;
  pos.push(xOff, last[3], last[0]);
  const base = (rings.length - 1) * seg;
  for (let j = 0; j < seg; j++) idx.push(ci, base + j, base + (j + 1) % seg);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return prep(g);
}

function starGeo(R) {
  const s = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const a = Math.PI / 2 + (i * Math.PI) / 5;
    const r = i % 2 === 0 ? R : R * 0.4;
    const x = Math.cos(a) * r, y = Math.sin(a) * r;
    if (i === 0) s.moveTo(x, y); else s.lineTo(x, y);
  }
  return prep(new THREE.ShapeGeometry(s));
}

const trap = (xr, span, zLE, rootC, tipC, sweepZ) =>
  [[xr, zLE], [span, zLE + sweepZ], [span, zLE + sweepZ + tipC], [xr, zLE + rootC]];

// Per-type design (nominal meters; final mesh rescaled to spec.length).
const SU27 = {
  seg: 10,
  fus: [[-10.95, 0, 0, -0.1], [-9.8, 0.3, 0.3, -0.05], [-8.0, 0.55, 0.6, 0.05], [-6.0, 0.7, 0.78, 0.15],
    [-3.5, 0.95, 0.8, 0.1], [1, 1.0, 0.7, 0], [6, 0.75, 0.55, 0], [9.5, 0.45, 0.4, 0], [10.95, 0.3, 0.3, 0]],
  nacelles: { x: 1.25, rings: [[-3.6, 0.55, 0.6, -0.65], [2, 0.65, 0.62, -0.55], [7.5, 0.6, 0.55, -0.4], [8.8, 0.55, 0.5, -0.4]] },
  nozzles: [{ x: 1.25, y: -0.4, z: 8.8, len: 0.8, r: 0.55, r2: 0.5 }, { x: -1.25, y: -0.4, z: 8.8, len: 0.8, r: 0.55, r2: 0.5 }],
  canopy: { z: -6.4, len: 3.4, w: 0.55, h: 0.7, y: 0.65 },
  intakes: [{ x: 1.25, y: -0.8, z: -2.6, w: 1.0, h: 1.0, len: 2.4 }],
  plates: [{ pts: [[0, -7.0], [1.4, -3.5], [2.4, -1.5], [2.4, 6.5], [0, 8.0]], y: 0, t: 0.35 }],
  wing: { pts: [[2.2, -1.6], [7.35, 3.6], [7.35, 4.7], [2.2, 5.0]], y: 0.05, t: 0.24, dih: -2 },
  stab: { pts: [[2.0, 6.8], [5.0, 9.0], [5.0, 10.0], [2.0, 10.2]], y: -0.1, t: 0.12, dih: 0 },
  tails: { pts: trap(0, 3.5, 4.9, 3.6, 1.3, 3.0), x: 2.1, y: 0.15, t: 0.16, cant: 0 },
};

const DESIGNS = {
  f16: {
    seg: 10,
    fus: [[-7.5, 0, 0, 0.1], [-6.6, 0.28, 0.28, 0.1], [-5.2, 0.5, 0.55, 0.12], [-3.6, 0.62, 0.68, 0.12],
      [-1, 0.75, 0.72, 0.05], [3, 0.72, 0.68, 0], [6.4, 0.58, 0.58, 0], [7.0, 0.5, 0.5, 0]],
    nozzles: [{ x: 0, y: 0, z: 7.0, len: 0.7, r: 0.5, r2: 0.45 }],
    canopy: { z: -3.9, len: 3.2, w: 0.5, h: 0.62, y: 0.62 },
    intakes: [{ x: 0, y: -0.72, z: -1.6, w: 1.0, h: 0.75, len: 3.2 }],
    plates: [{ pts: [[0.4, -4.2], [0.75, -2.2], [0.95, -0.9], [0.95, 1.5], [0.4, 1.5]], y: -0.02, t: 0.15 }],
    wing: { pts: trap(0.6, 4.72, -0.9, 4.6, 1.1, 3.46), y: -0.05, t: 0.22, dih: 0 },
    stab: { pts: trap(0.45, 2.8, 4.9, 2.0, 0.8, 1.2), y: -0.05, t: 0.12, dih: -10 },
    tails: { pts: trap(0, 3.0, 3.6, 3.4, 1.0, 2.5), x: 0, y: 0.55, t: 0.16, cant: 0 },
  },
  f15: {
    seg: 10,
    fus: [[-9.7, 0, 0, 0], [-8.6, 0.32, 0.32, 0.05], [-7.0, 0.58, 0.62, 0.12], [-5.2, 0.72, 0.8, 0.2],
      [-3.4, 1.6, 0.85, 0.05], [2, 1.75, 0.78, 0], [7.5, 1.55, 0.66, 0], [8.9, 1.35, 0.55, 0]],
    nozzles: [{ x: 0.62, y: 0, z: 8.9, len: 0.7, r: 0.6, r2: 0.55 }, { x: -0.62, y: 0, z: 8.9, len: 0.7, r: 0.6, r2: 0.55 }],
    canopy: { z: -5.4, len: 3.6, w: 0.58, h: 0.68, y: 0.72 },
    intakes: [{ x: 1.55, y: 0, z: -2.3, w: 0.9, h: 1.35, len: 4.5 }],
    plates: [],
    wing: { pts: trap(1.4, 6.5, -1.6, 5.2, 1.6, 5.1), y: 0.1, t: 0.25, dih: -1 },
    stab: { pts: trap(1.3, 4.3, 6.3, 2.7, 1.2, 1.9), y: -0.05, t: 0.12, dih: 0 },
    tails: { pts: trap(0, 3.3, 4.9, 3.6, 1.3, 2.7), x: 1.35, y: 0.5, t: 0.16, cant: 2 },
  },
  f18: {
    seg: 10,
    fus: [[-9.15, 0, 0, 0], [-8.2, 0.3, 0.3, 0.05], [-6.6, 0.55, 0.6, 0.12], [-4.5, 0.7, 0.78, 0.15],
      [-1.5, 1.25, 0.8, 0.05], [3, 1.35, 0.75, 0], [7.6, 1.05, 0.6, 0], [8.5, 0.95, 0.55, 0]],
    nozzles: [{ x: 0.5, y: 0, z: 8.5, len: 0.65, r: 0.52, r2: 0.48 }, { x: -0.5, y: 0, z: 8.5, len: 0.65, r: 0.52, r2: 0.48 }],
    canopy: { z: -4.9, len: 3.4, w: 0.55, h: 0.62, y: 0.72 },
    intakes: [{ x: 1.15, y: -0.45, z: -0.6, w: 0.8, h: 0.9, len: 3.6 }],
    plates: [{ pts: [[0.3, -6.3], [1.4, -2.0], [1.6, 0.5], [0.3, 0.5]], y: 0.1, t: 0.15 }],
    wing: { pts: trap(1.4, 6.8, -0.6, 4.0, 1.7, 2.87), y: 0.1, t: 0.22, dih: -3 },
    stab: { pts: trap(1.0, 3.4, 6.2, 2.6, 1.1, 1.7), y: 0, t: 0.12, dih: -2 },
    tails: { pts: trap(0, 3.0, 2.8, 3.0, 1.2, 2.2), x: 1.0, y: 0.6, t: 0.15, cant: 20 },
  },
  f22: {
    seg: 8, gold: true,
    fus: [[-9.45, 0, 0, 0], [-8.4, 0.32, 0.26, 0], [-6.6, 0.62, 0.55, 0.08], [-4.5, 0.8, 0.7, 0.12],
      [-2.5, 1.8, 0.75, 0], [3, 2.0, 0.7, 0], [7, 1.6, 0.55, 0], [8.4, 1.3, 0.45, 0]],
    nozzles: [{ x: 0.65, y: 0, z: 8.4, len: 0.8, r: 0.5, r2: 0.5, flat: true }, { x: -0.65, y: 0, z: 8.4, len: 0.8, r: 0.5, r2: 0.5, flat: true }],
    canopy: { z: -5.0, len: 3.6, w: 0.58, h: 0.62, y: 0.6 },
    intakes: [{ x: 1.55, y: -0.05, z: -3.0, w: 0.9, h: 1.2, len: 4.0 }],
    plates: [],
    wing: { pts: [[1.6, -2.4], [6.8, 2.6], [6.8, 3.6], [1.6, 5.0]], y: 0, t: 0.2, dih: -3 },
    stab: { pts: [[1.2, 6.2], [4.3, 8.6], [4.0, 9.5], [1.2, 9.2]], y: 0, t: 0.1, dih: 0 },
    tails: { pts: trap(0, 3.0, 4.6, 3.4, 1.2, 2.6), x: 1.45, y: 0.45, t: 0.14, cant: 28 },
  },
  f35: {
    seg: 8,
    fus: [[-7.85, 0, 0, 0], [-7.0, 0.3, 0.28, 0], [-5.6, 0.62, 0.6, 0.08], [-3.8, 0.85, 0.8, 0.15],
      [-1.5, 1.55, 0.9, 0.05], [3, 1.6, 0.85, 0], [6.2, 1.0, 0.7, 0], [7.0, 0.75, 0.65, 0]],
    nozzles: [{ x: 0, y: 0, z: 7.0, len: 0.85, r: 0.6, r2: 0.55 }],
    canopy: { z: -4.2, len: 3.0, w: 0.55, h: 0.62, y: 0.72 },
    intakes: [{ x: 1.25, y: 0.1, z: -2.3, w: 0.7, h: 1.0, len: 3.0 }],
    plates: [],
    wing: { pts: [[1.4, -1.2], [5.35, 2.6], [5.35, 3.6], [1.4, 4.6]], y: 0, t: 0.22, dih: -2 },
    stab: { pts: [[0.9, 5.0], [3.4, 6.9], [3.3, 7.7], [0.9, 7.6]], y: 0, t: 0.1, dih: 0 },
    tails: { pts: trap(0, 2.4, 3.8, 2.6, 1.0, 1.9), x: 1.1, y: 0.6, t: 0.13, cant: 25 },
  },
  su27: SU27,
  mig29: {
    ...SU27,
    fus: [[-8.7, 0, 0, -0.1], [-7.8, 0.28, 0.28, -0.05], [-6.4, 0.5, 0.55, 0.05], [-4.8, 0.65, 0.72, 0.15],
      [-2.8, 0.85, 0.72, 0.1], [1, 0.9, 0.62, 0], [5, 0.68, 0.5, 0], [7.6, 0.42, 0.36, 0], [8.4, 0.3, 0.28, 0]],
    nacelles: { x: 1.1, rings: [[-2.8, 0.5, 0.55, -0.6], [1.6, 0.6, 0.56, -0.5], [6.0, 0.55, 0.5, -0.38], [7.0, 0.5, 0.46, -0.38]] },
    nozzles: [{ x: 1.1, y: -0.38, z: 7.0, len: 0.7, r: 0.5, r2: 0.46 }, { x: -1.1, y: -0.38, z: 7.0, len: 0.7, r: 0.5, r2: 0.46 }],
    canopy: { z: -4.9, len: 3.0, w: 0.5, h: 0.62, y: 0.62 },
    intakes: [{ x: 1.1, y: -0.75, z: -2.0, w: 0.9, h: 0.9, len: 2.0 }],
    plates: [{ pts: [[0, -5.8], [1.2, -2.6], [2.1, -1.0], [2.1, 5.2], [0, 6.4]], y: 0, t: 0.32 }],
    wing: { pts: [[1.9, -1.0], [5.7, 2.4], [5.7, 3.5], [1.9, 4.2]], y: 0.05, t: 0.22, dih: -2 },
    stab: { pts: [[1.7, 5.4], [4.1, 7.2], [4.1, 8.0], [1.7, 8.2]], y: -0.1, t: 0.12, dih: 0 },
    tails: { pts: trap(0, 2.9, 3.8, 3.0, 1.1, 2.4), x: 1.75, y: 0.15, t: 0.15, cant: 8 },
  },
  su57: {
    seg: 8,
    fus: [[-10.05, 0, 0, 0], [-9.0, 0.3, 0.26, 0], [-7.2, 0.6, 0.55, 0.08], [-5.2, 0.75, 0.68, 0.12],
      [-2.5, 1.0, 0.65, 0.05], [3, 0.95, 0.55, 0], [7.5, 0.6, 0.45, 0], [9.4, 0.4, 0.35, 0]],
    nacelles: { x: 1.5, rings: [[-3.0, 0.6, 0.55, -0.45], [3, 0.68, 0.55, -0.4], [8, 0.6, 0.5, -0.35], [9.2, 0.55, 0.48, -0.35]] },
    nozzles: [{ x: 1.5, y: -0.35, z: 9.2, len: 0.7, r: 0.52, r2: 0.48 }, { x: -1.5, y: -0.35, z: 9.2, len: 0.7, r: 0.52, r2: 0.48 }],
    canopy: { z: -5.6, len: 3.4, w: 0.55, h: 0.62, y: 0.6 },
    intakes: [{ x: 1.5, y: -0.6, z: -2.0, w: 1.0, h: 0.9, len: 2.4 }],
    plates: [{ pts: [[0, -6.5], [1.6, -3.6], [2.6, -1.0], [2.6, 7.5], [0, 8.5]], y: 0, t: 0.35 }],
    wing: { pts: [[2.4, -1.8], [7.05, 2.9], [7.05, 4.0], [2.4, 5.4]], y: 0.05, t: 0.22, dih: -2 },
    stab: { pts: [[2.2, 6.6], [5.0, 9.0], [4.8, 10.0], [2.2, 9.6]], y: -0.05, t: 0.12, dih: 0 },
    tails: { pts: trap(0, 2.8, 6.0, 2.6, 1.0, 2.0), x: 2.0, y: 0.2, t: 0.13, cant: 26 },
  },
};

const PALETTES = {
  blue: { c: [0x8d969f, 0x737e89, 0x9aa2aa], belly: 0xaab1b7 },
  blueStealth: { c: [0x6f777f, 0x656d75, 0x777f87], belly: 0x7d848b },
  red: { c: [0xa9c1d5, 0x6f95b8, 0x5b7389], belly: 0xc6d4df },
  redStealth: { c: [0x8fa7bd, 0x5f7a96, 0x42566a], belly: 0xb2c2ce },
};

function colorizeBody(g, pal, modelType) {
  const p = g.attributes.position.array;
  const cols = new Float32Array(p.length);
  const pc = pal.c.map((h) => new THREE.Color(h));
  const belly = new THREE.Color(pal.belly);
  const seed = modelType.length * 3.7;
  for (let t = 0; t < p.length; t += 9) {
    const ax = p[t], ay = p[t + 1], az = p[t + 2];
    const ux = p[t + 3] - ax, uy = p[t + 4] - ay, uz = p[t + 5] - az;
    const vx = p[t + 6] - ax, vy = p[t + 7] - ay, vz = p[t + 8] - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    const cx = (ax + p[t + 3] + p[t + 6]) / 3, cy = (ay + p[t + 4] + p[t + 7]) / 3, cz = (az + p[t + 5] + p[t + 8]) / 3;
    let c;
    if (ny / nl < -0.4) c = belly;
    else {
      const v = vnoise(Math.abs(cx) * 0.32 + seed, cz * 0.32 + cy * 0.5);
      c = v < 0.42 ? pc[0] : v < 0.66 ? pc[1] : pc[2];
    }
    for (let k = 0; k < 3; k++) { cols[t + k * 3] = c.r; cols[t + k * 3 + 1] = c.g; cols[t + k * 3 + 2] = c.b; }
  }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
}

function buildAircraftGeometry(modelType, team) {
  const D = DESIGNS[modelType] || DESIGNS.f16;
  const body = [], dark = [], glass = [], insig = [];
  const M = new THREE.Matrix4();

  body.push(loft(D.fus, D.seg));
  if (D.nacelles) {
    body.push(loft(D.nacelles.rings, D.seg, D.nacelles.x));
    body.push(loft(D.nacelles.rings, D.seg, -D.nacelles.x));
  }
  // canopy
  const cg = prep(new THREE.SphereGeometry(1, 14, 7, 0, Math.PI * 2, 0, Math.PI / 2));
  cg.scale(D.canopy.w, D.canopy.h, D.canopy.len / 2);
  cg.translate(0, D.canopy.y, D.canopy.z);
  glass.push(cg);
  // intakes
  for (const it of D.intakes) {
    const xs = it.x === 0 ? [0] : [it.x, -it.x];
    for (const x of xs) {
      const b = prep(new THREE.BoxGeometry(it.w, it.h, it.len));
      b.translate(x, it.y, it.z);
      body.push(b);
      const m = prep(new THREE.BoxGeometry(it.w * 0.82, it.h * 0.75, 0.12));
      m.translate(x, it.y, it.z - it.len / 2 - 0.02);
      dark.push(m);
    }
  }
  // nozzles
  const nozzles = [];
  for (const n of D.nozzles) {
    let g;
    if (n.flat) g = prep(new THREE.BoxGeometry(n.r * 2, n.r * 1.1, n.len));
    else { g = prep(new THREE.CylinderGeometry(n.r2, n.r, n.len, 12, 1, true)); g.rotateX(Math.PI / 2); }
    g.translate(n.x, n.y, n.z + n.len / 2);
    dark.push(g);
    nozzles.push({ pos: new THREE.Vector3(n.x, n.y, n.z + n.len), r: n.r2, flat: !!n.flat });
  }
  // plates (LERX / body blend)
  for (const pl of D.plates) {
    const g = prism(pl.pts, pl.t, 0.3);
    g.translate(0, pl.y, 0);
    body.push(g, mirrorX(g));
  }
  // wings & stabs
  const surfaces = (s, starR) => {
    const g = prism(s.pts, s.t);
    M.makeRotationZ(THREE.MathUtils.degToRad(s.dih || 0)).setPosition(0, s.y, 0);
    g.applyMatrix4(M);
    body.push(g, mirrorX(g));
    if (starR) {
      let minX = Infinity, maxX = -Infinity, zs = 0;
      for (const p of s.pts) { minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); zs += p[1]; }
      const st = starGeo(starR);
      st.rotateX(-Math.PI / 2);
      st.translate(minX + (maxX - minX) * 0.62, s.t * 0.5 + 0.03, zs / s.pts.length + 0.3);
      st.applyMatrix4(M);
      insig.push(st, mirrorX(st));
    }
    return g;
  };
  const scaleRef = Math.abs(D.fus[D.fus.length - 1][0] - D.fus[0][0]) / 18;
  surfaces(D.wing, team === 'red' ? 0.55 * scaleRef : 0);
  surfaces(D.stab, 0);
  // vertical tails
  {
    const T = D.tails;
    const g = prism(T.pts, T.t, 0.5);
    let zs = 0, maxX = 0;
    for (const p of T.pts) { zs += p[1]; maxX = Math.max(maxX, p[0]); }
    const R = 0.42 * scaleRef;
    const s1 = starGeo(R); s1.rotateX(-Math.PI / 2); s1.translate(maxX * 0.55, T.t * 0.5 + 0.03, zs / T.pts.length + 0.35);
    const s2 = starGeo(R); s2.rotateX(Math.PI / 2); s2.translate(maxX * 0.55, -T.t * 0.5 - 0.03, zs / T.pts.length + 0.35);
    const R1 = new THREE.Matrix4().makeRotationZ(Math.PI / 2);
    const R2 = new THREE.Matrix4().makeRotationZ(-THREE.MathUtils.degToRad(T.cant));
    M.copy(R2).multiply(R1).setPosition(T.x, T.y, 0);
    for (const x of [g, s1, s2]) x.applyMatrix4(M);
    body.push(g);
    insig.push(s1, s2);
    if (T.x !== 0) { body.push(mirrorX(g)); insig.push(mirrorX(s1), mirrorX(s2)); }
  }

  const merged = {
    body: mergeGeometries(body),
    dark: mergeGeometries(dark),
    glass: mergeGeometries(glass),
    insig: mergeGeometries(insig),
  };
  const stealth = modelType === 'f22' || modelType === 'f35' || modelType === 'su57';
  colorizeBody(merged.body, PALETTES[(team === 'red' ? 'red' : 'blue') + (stealth ? 'Stealth' : '')], modelType);
  merged.body.computeBoundingBox();
  const bb = merged.body.boundingBox;
  let wx = 0, wz = 0;
  for (const p of D.wing.pts) if (p[0] >= wx) { wx = p[0]; wz = p[1]; }
  merged.info = {
    minZ: bb.min.z, maxZ: bb.max.z,
    nozzles,
    wingtip: new THREE.Vector3(wx, D.wing.y + Math.sin(THREE.MathUtils.degToRad(D.wing.dih || 0)) * wx, wz + 0.4),
    eye: new THREE.Vector3(0, D.canopy.y + D.canopy.h * 0.5, D.canopy.z - D.canopy.len * 0.05),
    tail: new THREE.Vector3(0, 0, bb.max.z),
    gold: !!D.gold,
  };
  return merged;
}

// Flame (afterburner) cone: base at origin, tip at +z (aft), radius 1, length 1.
const FLAME_GEO = (() => {
  const g = new THREE.ConeGeometry(1, 1, 14, 1, true);
  g.translate(0, 0.5, 0);
  g.rotateX(Math.PI / 2);
  return g;
})();

function makeFlameMaterial(color) {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: color }, uIntensity: { value: 0 } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    vertexShader: VS_HEAD + `
      varying vec2 vUv; varying vec3 vN; varying vec3 vV;
      void main(){
        vUv = uv;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
        ${VS_TAIL}
      }`,
    fragmentShader: FS_HEAD + `
      uniform vec3 uColor; uniform float uIntensity;
      varying vec2 vUv; varying vec3 vN; varying vec3 vV;
      void main(){
        float along = pow(1.0 - vUv.y, 1.3);
        float rim = abs(dot(normalize(vN), normalize(vV)));
        float a = along * (0.35 + 0.65 * rim) * uIntensity;
        gl_FragColor = vec4(uColor, clamp(a, 0.0, 1.0));
        ${FS_TAIL}
      }`,
  });
}

// ---------------------------------------------------------------------------
// World
// ---------------------------------------------------------------------------
const SKY_HORIZON = 0xbfd5e8;
const SKY_ZENITH = 0x3b73c2;
const FOG_DENSITY = 0.000028;

const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();
const _q1 = new THREE.Quaternion();

export class World {
  constructor(container) {
    this.container = container;
    this.groundHeight = this.groundHeight.bind(this);
    this.time = 0;

    const renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.style.display = 'block';
    container.appendChild(renderer.domElement);
    this.renderer = renderer;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(SKY_HORIZON);
    this.scene.fog = new THREE.FogExp2(SKY_HORIZON, FOG_DENSITY);

    this.camera = new THREE.PerspectiveCamera(70, 1, 1, 80000);
    this.camera.position.set(0, 3000, 50);

    this.fogColorSRGB = srgbVec(SKY_HORIZON);
    this.sunDir = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - 38), THREE.MathUtils.degToRad(140));

    this._buildLights();
    this._buildSky();
    this._buildTerrain();
    this._buildWater();
    this.puffTex = makePuffTexture();
    this._buildClouds();

    this.fire = new ParticleSystem(4000, true, this.puffTex, this.fogColorSRGB, FOG_DENSITY);
    this.smoke = new ParticleSystem(6000, false, this.puffTex, this.fogColorSRGB, FOG_DENSITY);
    this.scene.add(this.smoke.points, this.fire.points);

    this.flares = [];
    this.debris = [];
    this.aircraft = [];
    this.geoCache = new Map();
    this.mats = {
      body: new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.62, metalness: 0.15 }),
      dark: new THREE.MeshStandardMaterial({ color: 0x2b2d30, flatShading: true, roughness: 0.5, metalness: 0.5, side: THREE.DoubleSide }),
      glass: new THREE.MeshStandardMaterial({ color: 0x18222c, roughness: 0.08, metalness: 0.6, flatShading: true }),
      glassGold: new THREE.MeshStandardMaterial({ color: 0x6a5524, roughness: 0.08, metalness: 0.75, flatShading: true }),
      insigRed: new THREE.MeshLambertMaterial({ color: 0xc8161b }),
      insigBlue: new THREE.MeshLambertMaterial({ color: 0x41484f }),
    };
    this.flameGeo = FLAME_GEO;

    this._camQ = new THREE.Quaternion();
    this._camMode = null; this._camFm = null;
    this._orbit = 0;
    this._cloudSortT = 0;

    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
    this.resize();
  }

  resize() {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this._updatePointScale();
  }

  _updatePointScale() {
    const s = this.renderer.domElement.height / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2));
    if (this.fire) { this.fire.uniforms.uScale.value = s; this.smoke.uniforms.uScale.value = s; }
  }

  // ---------------- environment ----------------
  _buildLights() {
    const hemi = new THREE.HemisphereLight(0xcfe2ff, 0x5a5040, 1.1);
    const sun = new THREE.DirectionalLight(0xfff0d8, 2.6);
    sun.position.copy(this.sunDir).multiplyScalar(1000);
    this.scene.add(hemi, sun, sun.target);
    this.sun = sun;
  }

  _buildSky() {
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uZenith: { value: srgbVec(SKY_ZENITH) },
        uHorizon: { value: srgbVec(SKY_HORIZON) },
        uSunDir: { value: this.sunDir },
      },
      side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false,
      vertexShader: `varying vec3 vDir;
        void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform vec3 uZenith; uniform vec3 uHorizon; uniform vec3 uSunDir; varying vec3 vDir;
        void main(){
          vec3 d = normalize(vDir);
          float h = max(d.y, 0.0);
          vec3 col = mix(uHorizon, uZenith, pow(h, 0.55));
          float s = max(dot(d, uSunDir), 0.0);
          col += vec3(1.0, 0.92, 0.75) * (pow(s, 6.0) * 0.12 + pow(s, 60.0) * 0.3);
          col = mix(col, vec3(1.0, 0.98, 0.92), smoothstep(0.99955, 0.99975, s));
          gl_FragColor = vec4(min(col, vec3(1.0)), 1.0);
        }`,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(50000, 32, 16), mat);
    this.sky.renderOrder = -1000;
    this.sky.frustumCulled = false;
    this.scene.add(this.sky);
  }

  _buildTerrain() {
    const N = T_N;
    const H = new Float32Array(N * N);
    for (let j = 0; j < N; j++) {
      const z = -T_HALF + j * T_CELL;
      for (let i = 0; i < N; i++) H[j * N + i] = terrainRaw(-T_HALF + i * T_CELL, z);
    }
    this.heights = H;
    const pos = new Float32Array(N * N * 3);
    const col = new Float32Array(N * N * 3);
    const C = (h) => new THREE.Color(h);
    const sand = C(0xd8c99a), seabed = C(0x8a8060), grass = C(0x5e7d3a), forest = C(0x3b5a2a),
      dry = C(0x8f8a55), rock = C(0x6f675d), rock2 = C(0x857c70), snow = C(0xf3f5f8);
    const c = new THREE.Color(), tmp = new THREE.Color();
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const k = j * N + i, h = H[k];
        const x = -T_HALF + i * T_CELL, z = -T_HALF + j * T_CELL;
        pos[k * 3] = x; pos[k * 3 + 1] = h; pos[k * 3 + 2] = z;
        const hl = H[j * N + Math.max(i - 1, 0)], hr = H[j * N + Math.min(i + 1, N - 1)];
        const hd = H[Math.max(j - 1, 0) * N + i], hu = H[Math.min(j + 1, N - 1) * N + i];
        const dx = (hr - hl) / (2 * T_CELL), dz = (hu - hd) / (2 * T_CELL);
        const slope = 1 - 1 / Math.sqrt(1 + dx * dx + dz * dz);
        const n1 = vnoise(x * 0.0011, z * 0.0011), n2 = vnoise(x * 0.004 + 50, z * 0.004);
        if (h < 3) {
          c.copy(sand).lerp(seabed, clamp01(-h / 60));
        } else {
          c.copy(grass).lerp(forest, smoothstep(0.35, 0.7, n1));
          c.lerp(dry, smoothstep(500, 1000, h + n2 * 200) * 0.7);
          c.lerp(sand, 1 - smoothstep(3, 22, h));
          tmp.copy(rock).lerp(rock2, n2);
          c.lerp(tmp, clamp01(smoothstep(0.06, 0.16, slope) + smoothstep(950, 1350, h) * 0.7));
          c.lerp(snow, smoothstep(1250, 1450, h + (n1 - 0.5) * 220) * (1 - smoothstep(0.18, 0.32, slope)));
        }
        const jit = 0.93 + 0.14 * n2;
        col[k * 3] = c.r * jit; col[k * 3 + 1] = c.g * jit; col[k * 3 + 2] = c.b * jit;
      }
    }
    const idx = new Uint32Array(T_SEG * T_SEG * 6);
    let o = 0;
    for (let j = 0; j < T_SEG; j++) {
      for (let i = 0; i < T_SEG; i++) {
        const a = j * N + i, b = (j + 1) * N + i, cc = (j + 1) * N + i + 1, d = j * N + i + 1;
        idx[o++] = a; idx[o++] = b; idx[o++] = cc;
        idx[o++] = a; idx[o++] = cc; idx[o++] = d;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    this.terrain = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true }));
    this.terrain.matrixAutoUpdate = false;
    this.scene.add(this.terrain);
  }

  _buildWater() {
    const g = new THREE.PlaneGeometry(400000, 400000, 1, 1);
    g.rotateX(-Math.PI / 2);
    this.water = new THREE.Mesh(g, new THREE.MeshPhongMaterial({
      color: 0x2c6787, specular: 0x8899aa, shininess: 90, transparent: true, opacity: 0.84,
    }));
    this.water.renderOrder = 0;
    this.scene.add(this.water);
  }

  _buildClouds() {
    let seed = 1337;
    const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) | 0; return (seed >>> 0) / 4294967296; };
    const off = [], sc = [], sh = [], rot = [];
    const clusters = 55;
    for (let c = 0; c < clusters; c++) {
      const cx = (rnd() * 2 - 1) * 42000, cz = (rnd() * 2 - 1) * 42000;
      const cy = 2000 + rnd() * 2000;
      const n = 6 + Math.floor(rnd() * 8);
      const spread = 350 + rnd() * 450;
      for (let k = 0; k < n; k++) {
        const dy = (rnd() * 2 - 1) * spread * 0.25;
        off.push(cx + (rnd() * 2 - 1) * spread * 1.4, cy + dy, cz + (rnd() * 2 - 1) * spread);
        sc.push(300 + rnd() * 450);
        sh.push(clamp01(0.5 + dy / (spread * 0.5)));
        rot.push(rnd() * Math.PI * 2);
      }
    }
    const count = sc.length;
    this.cloudSrc = { off: new Float32Array(off), sc: new Float32Array(sc), sh: new Float32Array(sh), rot: new Float32Array(rot) };
    this.cloudOrder = Array.from({ length: count }, (_, i) => i);
    this.cloudDist = new Float32Array(count);
    const base = new THREE.PlaneGeometry(1, 1);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = base.index;
    geo.setAttribute('position', base.attributes.position);
    geo.setAttribute('uv', base.attributes.uv);
    this.cOff = new THREE.InstancedBufferAttribute(new Float32Array(off), 3).setUsage(THREE.DynamicDrawUsage);
    this.cSc = new THREE.InstancedBufferAttribute(new Float32Array(sc), 1).setUsage(THREE.DynamicDrawUsage);
    this.cSh = new THREE.InstancedBufferAttribute(new Float32Array(sh), 1).setUsage(THREE.DynamicDrawUsage);
    this.cRot = new THREE.InstancedBufferAttribute(new Float32Array(rot), 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iOffset', this.cOff);
    geo.setAttribute('iScale', this.cSc);
    geo.setAttribute('iShade', this.cSh);
    geo.setAttribute('iRot', this.cRot);
    geo.instanceCount = count;
    const mat = new THREE.ShaderMaterial({
      uniforms: { uTex: { value: this.puffTex }, uFogColor: { value: this.fogColorSRGB }, uFogDensity: { value: FOG_DENSITY } },
      transparent: true, depthWrite: false,
      vertexShader: VS_HEAD + `
        attribute vec3 iOffset; attribute float iScale; attribute float iShade; attribute float iRot;
        uniform float uFogDensity;
        varying vec2 vUv; varying float vShade; varying float vFog; varying float vNear;
        void main(){
          vUv = uv;
          vec4 mv = viewMatrix * vec4(iOffset, 1.0);
          float c = cos(iRot), s = sin(iRot);
          mv.xy += vec2(c * position.x - s * position.y, s * position.x + c * position.y) * iScale;
          gl_Position = projectionMatrix * mv;
          float d = length(mv.xyz);
          float fd = uFogDensity * d * 0.8;
          vFog = 1.0 - exp(-fd * fd);
          vNear = smoothstep(iScale * 0.15, iScale * 0.9, d);
          vShade = iShade;
          ${VS_TAIL}
        }`,
      fragmentShader: FS_HEAD + `
        uniform sampler2D uTex; uniform vec3 uFogColor;
        varying vec2 vUv; varying float vShade; varying float vFog; varying float vNear;
        void main(){
          vec4 t = texture2D(uTex, vUv);
          float a = t.a * 0.9 * vNear;
          if (a < 0.004) discard;
          vec3 col = mix(vec3(0.70, 0.74, 0.80), vec3(1.0), 0.35 + 0.65 * vShade) * t.rgb;
          col = mix(col, uFogColor, vFog);
          gl_FragColor = vec4(col, a);
          ${FS_TAIL}
        }`,
    });
    this.clouds = new THREE.Mesh(geo, mat);
    this.clouds.frustumCulled = false;
    this.clouds.renderOrder = 4;
    this.scene.add(this.clouds);
  }

  _sortClouds() {
    const cam = this.camera.position, S = this.cloudSrc, ord = this.cloudOrder, dist = this.cloudDist;
    for (let i = 0; i < ord.length; i++) {
      const dx = S.off[i * 3] - cam.x, dy = S.off[i * 3 + 1] - cam.y, dz = S.off[i * 3 + 2] - cam.z;
      dist[i] = dx * dx + dy * dy + dz * dz;
    }
    ord.sort((a, b) => dist[b] - dist[a]);
    const O = this.cOff.array, Sc = this.cSc.array, Sh = this.cSh.array, R = this.cRot.array;
    for (let k = 0; k < ord.length; k++) {
      const i = ord[k];
      O[k * 3] = S.off[i * 3]; O[k * 3 + 1] = S.off[i * 3 + 1]; O[k * 3 + 2] = S.off[i * 3 + 2];
      Sc[k] = S.sc[i]; Sh[k] = S.sh[i]; R[k] = S.rot[i];
    }
    this.cOff.needsUpdate = this.cSc.needsUpdate = this.cSh.needsUpdate = this.cRot.needsUpdate = true;
  }

  // ---------------- terrain query (exactly matches rendered triangles) ----------------
  groundHeight(x, z) {
    const gx = (x + T_HALF) / T_CELL, gz = (z + T_HALF) / T_CELL;
    if (!(gx >= 0 && gz >= 0 && gx < T_SEG && gz < T_SEG)) return 0;
    const i = Math.floor(gx), j = Math.floor(gz);
    const fx = gx - i, fz = gz - j;
    const H = this.heights, N = T_N;
    const ha = H[j * N + i], hb = H[(j + 1) * N + i], hc = H[(j + 1) * N + i + 1], hd = H[j * N + i + 1];
    const h = fz > fx ? ha + fx * (hc - hb) + fz * (hb - ha) : ha + fx * (hd - ha) + fz * (hc - hd);
    return h > 0 ? h : 0;
  }

  // ---------------- aircraft ----------------
  addAircraft(fm, team = 'blue') {
    const spec = fm.spec || {};
    const type = DESIGNS[spec.modelType] ? spec.modelType : 'f16';
    const key = type + '|' + team;
    let G = this.geoCache.get(key);
    if (!G) { G = buildAircraftGeometry(type, team); this.geoCache.set(key, G); }
    const info = G.info;
    const length = spec.length || 15;
    const scale = length / (info.maxZ - info.minZ);

    const group = new THREE.Group();
    group.add(new THREE.Mesh(G.body, this.mats.body));
    group.add(new THREE.Mesh(G.dark, this.mats.dark));
    group.add(new THREE.Mesh(G.glass, info.gold ? this.mats.glassGold : this.mats.glass));
    group.add(new THREE.Mesh(G.insig, team === 'red' ? this.mats.insigRed : this.mats.insigBlue));
    group.scale.setScalar(scale);

    const outerMat = makeFlameMaterial(new THREE.Vector3(1.0, 0.45, 0.15));
    const innerMat = makeFlameMaterial(new THREE.Vector3(1.0, 0.85, 0.55));
    const flames = [];
    for (const n of info.nozzles) {
      const outer = new THREE.Mesh(this.flameGeo, outerMat);
      const inner = new THREE.Mesh(this.flameGeo, innerMat);
      outer.position.copy(n.pos); inner.position.copy(n.pos);
      outer.renderOrder = inner.renderOrder = 5;
      group.add(outer, inner);
      flames.push({ outer, inner, r: n.r, flat: n.flat });
    }
    group.position.copy(fm.position);
    group.quaternion.copy(fm.quaternion);
    this.scene.add(group);

    const ribbons = {
      tipL: new Ribbon(this.scene, 48, 0.02, 0.9, 0.7 * scale, 1.8, 0.5),
      tipR: new Ribbon(this.scene, 48, 0.02, 0.9, 0.7 * scale, 1.8, 0.5),
      con: info.nozzles.slice(0, 2).map(() => new Ribbon(this.scene, 60, 0.12, 7, 2.2, 1.0, 0.55)),
    };
    const handle = {
      fm, team, group, scale, info, flames, outerMat, innerMat, ribbons,
      ab: 0, smokeAcc: 0, fireAcc: 0, length,
    };
    this.aircraft.push(handle);
    return handle;
  }

  removeAircraft(handle) {
    const i = this.aircraft.findIndex((h) => h === handle || h.fm === handle);
    if (i < 0) return;
    const h = this.aircraft[i];
    this.aircraft.splice(i, 1);
    this.scene.remove(h.group);
    h.outerMat.dispose(); h.innerMat.dispose();
    h.ribbons.tipL.dispose(); h.ribbons.tipR.dispose();
    for (const r of h.ribbons.con) r.dispose();
  }

  _local(h, local, out) {
    return out.copy(local).multiplyScalar(h.scale).applyQuaternion(h.fm.quaternion).add(h.fm.position);
  }

  // ---------------- effects ----------------
  spawnExplosion(position, size = 1) {
    const s = Math.max(0.2, size);
    const F = this.fire, S = this.smoke, R = Math.random;
    const px = position.x, py = position.y, pz = position.z;
    F.emit(px, py, pz, 0, 0, 0, 0.3, 30 * s, 70 * s, 1, 1, 0.9, 1, 0.7, 0.3, 1, 0, 0, 50);
    const nf = Math.round(26 * Math.min(2, s) + 6);
    for (let i = 0; i < nf; i++) {
      _v1.randomDirection().multiplyScalar((8 + R() * 22) * s);
      F.emit(px, py, pz, _v1.x, _v1.y, _v1.z, 0.7 + R() * 0.9, (6 + R() * 6) * s, (16 + R() * 14) * s,
        1, 0.85, 0.5, 0.85, 0.22, 0.04, 0.95, 2.2, -3, 12);
    }
    for (let i = 0; i < 40; i++) {
      _v1.randomDirection().multiplyScalar((60 + R() * 110) * Math.sqrt(s));
      F.emit(px, py, pz, _v1.x, _v1.y, _v1.z, 0.8 + R() * 1.4, 1.6 * s, 0.6 * s, 1, 0.9, 0.6, 1, 0.4, 0.1, 1, 0.6, 9.8, 30);
    }
    const ns = Math.round(22 * Math.min(2, s) + 6);
    for (let i = 0; i < ns; i++) {
      _v1.randomDirection().multiplyScalar((5 + R() * 14) * s);
      const g = 0.12 + R() * 0.1;
      S.emit(px + _v1.x * 0.5, py + _v1.y * 0.5, pz + _v1.z * 0.5, _v1.x, _v1.y + 3, _v1.z, 3.5 + R() * 3,
        (9 + R() * 6) * s, (30 + R() * 20) * s, g, g, g, g + 0.25, g + 0.25, g + 0.26, 0.8, 1.0, -2.5, 4);
    }
    const nd = Math.round(5 + 3 * s);
    for (let i = 0; i < nd; i++) {
      _v1.randomDirection().multiplyScalar((40 + R() * 70) * Math.sqrt(s));
      _v1.y += 20;
      this.debris.push({ p: position.clone(), v: _v1.clone(), life: 0, max: 1.6 + R() * 1.8, s });
    }
  }

  spawnFlare(position, velocity) {
    this.flares.push({ p: position.clone(), v: (velocity ? velocity.clone() : new THREE.Vector3()), life: 0, max: 3.5 });
  }

  // ---------------- per-frame ----------------
  update(dt) {
    dt = Math.min(Math.max(dt || 0, 0), 0.1);
    this.time += dt;
    const now = this.time, R = Math.random;
    const F = this.fire, S = this.smoke;

    for (const h of this.aircraft) {
      const fm = h.fm;
      h.group.position.copy(fm.position);
      h.group.quaternion.copy(fm.quaternion);
      const alive = fm.alive !== false;

      // afterburner / exhaust
      const thr = alive ? (fm.throttle || 0) : 0;
      const abTarget = alive && fm.afterburner ? 1 : 0;
      h.ab += (abTarget - h.ab) * (1 - Math.exp(-8 * dt));
      const flick = 0.9 + 0.1 * Math.sin(now * 53 + h.scale * 7) + 0.06 * Math.sin(now * 91);
      const dryLen = 0.6 + 2.2 * thr, abLen = 7.5 * flick;
      for (const f of h.flames) {
        const len = f.r * (dryLen + (abLen - dryLen) * h.ab);
        const rx = f.r * 0.85, ry = f.flat ? f.r * 0.5 : rx;
        f.outer.scale.set(rx, ry, len);
        f.inner.scale.set(rx * 0.6, ry * 0.6, len * 0.55);
        f.outer.visible = f.inner.visible = thr > 0.02 || h.ab > 0.02;
      }
      h.outerMat.uniforms.uIntensity.value = (0.18 * thr + 0.9 * h.ab) * flick;
      h.innerMat.uniforms.uIntensity.value = (0.25 * thr + 0.8 * h.ab) * flick;

      // wingtip vapor at high g, contrails at altitude
      const g = Math.abs(fm.gLoad || 1);
      const vap = alive ? clamp01((g - 4.5) / 3.5) : 0;
      _v2.copy(h.info.wingtip);
      h.ribbons.tipR.add(this._local(h, _v2, _v1), vap, now);
      _v2.x = -_v2.x;
      h.ribbons.tipL.add(this._local(h, _v2, _v1), vap, now);
      const con = alive ? smoothstep(8000, 9500, fm.position.y) : 0;
      for (let k = 0; k < h.ribbons.con.length; k++) {
        _v2.copy(h.info.nozzles[k].pos); _v2.z += 6;
        h.ribbons.con[k].add(this._local(h, _v2, _v1), con, now);
      }

      // damage smoke / fire
      const hp = fm.health == null ? 100 : fm.health;
      if (!alive || hp < 50) {
        const dmg = alive ? clamp01((50 - hp) / 50) : 1;
        this._local(h, h.info.tail, _v3);
        const vx = fm.velocity ? fm.velocity.x * 0.15 : 0, vy = fm.velocity ? fm.velocity.y * 0.15 : 0, vz = fm.velocity ? fm.velocity.z * 0.15 : 0;
        h.smokeAcc += dt * (25 + 45 * dmg);
        const sz = h.length / 15;
        while (h.smokeAcc >= 1) {
          h.smokeAcc -= 1;
          const gcol = 0.42 - 0.3 * dmg + R() * 0.05;
          const back = R();
          S.emit(_v3.x - vx * back * 0.1, _v3.y - vy * back * 0.1, _v3.z - vz * back * 0.1,
            vx + (R() - 0.5) * 4, vy + (R() - 0.5) * 4 + 2, vz + (R() - 0.5) * 4,
            2.5 + R() * 2 + dmg * 2, 2 * sz, (10 + 10 * dmg) * sz, gcol, gcol, gcol, gcol + 0.2, gcol + 0.2, gcol + 0.2,
            0.55 + 0.3 * dmg, 0.8, -1.5, 8);
        }
        if (!alive || hp < 25) {
          h.fireAcc += dt * 40;
          while (h.fireAcc >= 1) {
            h.fireAcc -= 1;
            F.emit(_v3.x, _v3.y, _v3.z, vx + (R() - 0.5) * 5, vy + (R() - 0.5) * 5, vz + (R() - 0.5) * 5,
              0.25 + R() * 0.25, 3 * sz, 6 * sz, 1, 0.8, 0.4, 0.9, 0.25, 0.05, 0.9, 1, 0, 20);
          }
        }
      }
    }

    // flares
    for (let i = this.flares.length - 1; i >= 0; i--) {
      const f = this.flares[i];
      f.life += dt;
      if (f.life >= f.max || f.p.y < this.groundHeight(f.p.x, f.p.z)) { this.flares.splice(i, 1); continue; }
      const dr = Math.exp(-1.2 * dt);
      f.v.multiplyScalar(dr); f.v.y -= 9.8 * dt;
      f.p.addScaledVector(f.v, dt);
      const k = 1 - f.life / f.max;
      F.emit(f.p.x, f.p.y, f.p.z, 0, 0, 0, 0.12, 9 * k + 3, 4, 1, 0.95, 0.8, 1, 0.6, 0.2, 1, 0, 0, 50);
      S.emit(f.p.x, f.p.y, f.p.z, (R() - 0.5) * 2, 1, (R() - 0.5) * 2, 1.8 + R(), 1.5, 7, 0.85, 0.85, 0.85, 0.75, 0.75, 0.75, 0.45 * k, 0.5, -0.5, 6);
    }
    // explosion debris (smoking fragments)
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i];
      d.life += dt;
      if (d.life >= d.max || d.p.y < this.groundHeight(d.p.x, d.p.z)) { this.debris.splice(i, 1); continue; }
      d.v.multiplyScalar(Math.exp(-0.8 * dt)); d.v.y -= 9.8 * dt;
      d.p.addScaledVector(d.v, dt);
      const k = 1 - d.life / d.max;
      S.emit(d.p.x, d.p.y, d.p.z, 0, 0.5, 0, 1.2 + R() * 1.2, 2 * d.s, 8 * d.s, 0.12, 0.12, 0.12, 0.35, 0.35, 0.36, 0.7 * k, 0.5, -1, 8);
      F.emit(d.p.x, d.p.y, d.p.z, 0, 0, 0, 0.15, 3 * d.s * k + 1, 1, 1, 0.75, 0.35, 0.9, 0.3, 0.05, 0.9, 0, 0, 50);
    }

    F.update(dt);
    S.update(dt);
  }

  updateCamera(playerFm, mode = 'chase', dt = 1 / 60, lookTarget) {
    const cam = this.camera, fm = playerFm;
    if (!fm) return;
    dt = Math.min(Math.max(dt || 0, 0), 0.1);
    const h = this.aircraft.find((a) => a.fm === fm);
    const L = (fm.spec && fm.spec.length) || 15;
    const snap = this._camMode !== mode || this._camFm !== fm;
    this._camMode = mode; this._camFm = fm;
    if (h) h.group.visible = mode !== 'cockpit';

    const near = mode === 'cockpit' ? 0.2 : 1;
    if (cam.near !== near) { cam.near = near; cam.updateProjectionMatrix(); }

    if (mode === 'cockpit') {
      if (h) this._local(h, h.info.eye, cam.position);
      else cam.position.copy(_v1.set(0, 0.9, -0.3 * L).applyQuaternion(fm.quaternion).add(fm.position));
      cam.quaternion.copy(fm.quaternion);
      cam.up.set(0, 1, 0).applyQuaternion(fm.quaternion);
      this._camQ.copy(fm.quaternion);
    } else if (mode === 'free') {
      if (snap) this._orbit = 0;
      this._orbit += dt * 0.18;
      const Rr = Math.max(40, L * 4);
      cam.position.set(fm.position.x + Math.cos(this._orbit) * Rr, fm.position.y + Rr * 0.3, fm.position.z + Math.sin(this._orbit) * Rr);
      const gh = this.groundHeight(cam.position.x, cam.position.z) + 5;
      if (cam.position.y < gh) cam.position.y = gh;
      cam.up.set(0, 1, 0);
      cam.lookAt(fm.position);
    } else {
      if (snap) this._camQ.copy(fm.quaternion);
      else this._camQ.slerp(fm.quaternion, 1 - Math.exp(-5 * dt));
      const q = this._camQ;
      _v1.set(0, 0.42 * L, 2.5 * L).applyQuaternion(q);
      cam.position.copy(fm.position).add(_v1);
      const gh = this.groundHeight(cam.position.x, cam.position.z) + 3;
      if (cam.position.y < gh) cam.position.y = gh;
      const up = _v2.set(0, 1, 0).applyQuaternion(q);
      const fwd = _v3.set(0, 0, -1).applyQuaternion(q);
      cam.up.copy(up);
      _v1.copy(fm.position).addScaledVector(fwd, 4 * L).addScaledVector(up, 0.25 * L);
      cam.lookAt(_v1);
    }
  }

  render() {
    const cam = this.camera;
    cam.updateMatrixWorld();
    this.sky.position.copy(cam.position);
    this._cloudSortT -= 1 / 60;
    if (this._cloudSortT <= 0) { this._cloudSortT = 0.25; this._sortClouds(); }
    for (const h of this.aircraft) {
      h.ribbons.tipL.build(cam.position, this.time);
      h.ribbons.tipR.build(cam.position, this.time);
      for (const r of h.ribbons.con) r.build(cam.position, this.time);
    }
    this.renderer.render(this.scene, cam);
  }
}

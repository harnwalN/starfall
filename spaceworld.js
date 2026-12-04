// spaceworld.js — STARFALL rendering world: deep-space map + alien planet map, original procedural
// starfighters, effects (explosions, sparks, shields, engine trails), cameras.
// Everything that affects gameplay (asteroids, capital ship colliders, terrain, spawn points) is derived
// deterministically from the seed so two online peers build identical worlds.
import * as THREE from 'three';
import { FleetBattle } from './fleetbattle.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

// ---------------------------------------------------------------------------
// Seeded PRNG + deterministic noise
// ---------------------------------------------------------------------------
function mulberry32(a) {
  a = a >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hash2(ix, iz) {
  let h = (Math.imul(ix | 0, 374761393) + Math.imul(iz | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}
function hash3(ix, iy, iz) {
  let h = (Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263) + Math.imul(iz | 0, 1440662683)) | 0;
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
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}
function vnoise3(x, y, z) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy), uz = fz * fz * (3 - 2 * fz);
  const l = (a, b, t) => a + (b - a) * t;
  return l(
    l(l(hash3(ix, iy, iz), hash3(ix + 1, iy, iz), ux), l(hash3(ix, iy + 1, iz), hash3(ix + 1, iy + 1, iz), ux), uy),
    l(l(hash3(ix, iy, iz + 1), hash3(ix + 1, iy, iz + 1), ux), l(hash3(ix, iy + 1, iz + 1), hash3(ix + 1, iy + 1, iz + 1), ux), uy),
    uz);
}
function fbm(x, z, oct) {
  let s = 0, a = 0.5, f = 1, n = 0;
  for (let i = 0; i < oct; i++) {
    s += a * (vnoise(x * f + i * 17.31, z * f - i * 9.73) * 2 - 1);
    n += a; a *= 0.5; f *= 2.03;
  }
  return s / n;
}
function fbm3(x, y, z, oct) {
  let s = 0, a = 0.5, f = 1, n = 0;
  for (let i = 0; i < oct; i++) {
    s += a * (vnoise3(x * f + i * 7.1, y * f - i * 3.3, z * f + i * 5.7) * 2 - 1);
    n += a; a *= 0.5; f *= 2.07;
  }
  return s / n;
}
function ridged(x, z, oct) {
  let s = 0, a = 0.5, f = 1, n = 0;
  for (let i = 0; i < oct; i++) {
    let r = 1 - Math.abs(vnoise(x * f + i * 31.7, z * f + i * 5.13) * 2 - 1);
    r *= r;
    s += a * r; n += a; a *= 0.5; f *= 2.1;
  }
  return s / n;
}
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (a, b, v) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const DEG = Math.PI / 180;

// ---------------------------------------------------------------------------
// Layout constants
// ---------------------------------------------------------------------------
const SPAWN_Z = 1500;              // teams spawn at z = ±1500 (3 km apart), blue on +z
const SPAWN_Y = 60;
const FIELD_R = 6000;              // asteroid field radius
const ROCK_COUNT = 480;
const HASH_CELL = 250;
const HASH_QMAX = 40;              // max query radius handled by the spatial hash fast path
const CAP_POS = new THREE.Vector3(0, -340, 0);
const CAP_EULER = new THREE.Euler(2 * DEG, 74 * DEG, 6 * DEG, 'YXZ');

// planet terrain (adapted from the old world)
const T_HALF = 45000, T_SEG = 400, T_CELL = (T_HALF * 2) / T_SEG, T_N = T_SEG + 1;

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------
function prep(g) {
  if (g.index) g = g.toNonIndexed();
  for (const k of Object.keys(g.attributes)) if (k !== 'position') g.deleteAttribute(k);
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
  if (m.attributes.color) {
    const c = m.attributes.color.array;
    for (let t = 0; t < c.length; t += 9) for (let k = 0; k < 3; k++) { const tmp = c[t + 3 + k]; c[t + 3 + k] = c[t + 6 + k]; c[t + 6 + k] = tmp; }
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
// Extruded plate in x-z; thickness(p) gives full thickness at that outline point.
function plate(pts, thick) {
  let cx = 0, cz = 0;
  for (const p of pts) { cx += p[0]; cz += p[1]; }
  cx /= pts.length; cz /= pts.length;
  const tris = THREE.ShapeUtils.triangulateShape(pts.map((p) => new THREE.Vector2(p[0], p[1])), []);
  const out = [];
  const top = pts.map((p) => [p[0], thick(p) * 0.5, p[1]]);
  const bot = pts.map((p) => [p[0], -thick(p) * 0.5, p[1]]);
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
// wing-like plate tapering toward max x (span)
function prism(pts, t, taper = 0.6) {
  let minX = Infinity, maxX = -Infinity;
  for (const p of pts) { minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); }
  return plate(pts, (p) => t * (1 - taper * ((p[0] - minX) / ((maxX - minX) || 1))));
}
// symmetric slab, thickest on the centreline
function slab(pts, tc, te) {
  let mx = 0;
  for (const p of pts) mx = Math.max(mx, Math.abs(p[0]));
  return plate(pts, (p) => tc + (te - tc) * Math.pow(Math.abs(p[0]) / (mx || 1), 1.4));
}
function wingPanel(pts, t, taper, dihDeg, x, y, z) {
  const g = prism(pts, t, taper);
  g.rotateZ(dihDeg * DEG);
  g.translate(x, y, z);
  return g;
}
const PROF_CIRCLE = (seg) => Array.from({ length: seg }, (_, j) => [Math.cos((j / seg) * Math.PI * 2), Math.sin((j / seg) * Math.PI * 2)]);
const PROF_CHAMFER = (c) => [[1, -(1 - c)], [1, 1 - c], [1 - c, 1], [-(1 - c), 1], [-1, 1 - c], [-1, -(1 - c)], [-(1 - c), -1], [1 - c, -1]];
const PROF_DIAMOND = [[1, 0], [0, 1], [-1, 0], [0, -1]];
// Lofted body along z: rings [z, rx, ry, yCenter], nose first.
function profLoft(rings, prof, xOff = 0) {
  const seg = prof.length, pos = [], idx = [];
  for (const [z, rx, ry, yc] of rings) for (const [px, py] of prof) pos.push(xOff + px * rx, yc + py * ry, z);
  for (let i = 0; i < rings.length - 1; i++) {
    for (let j = 0; j < seg; j++) {
      const j1 = (j + 1) % seg;
      const a = i * seg + j, b = i * seg + j1, c = (i + 1) * seg + j, d = (i + 1) * seg + j1;
      idx.push(a, b, c, b, d, c);
    }
  }
  const f = rings[0], l = rings[rings.length - 1];
  const c0 = pos.length / 3; pos.push(xOff, f[3], f[0]);
  for (let j = 0; j < seg; j++) idx.push(c0, (j + 1) % seg, j);
  const c1 = pos.length / 3; pos.push(xOff, l[3], l[0]);
  const base = (rings.length - 1) * seg;
  for (let j = 0; j < seg; j++) idx.push(c1, base + j, base + (j + 1) % seg);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return prep(g);
}
const loft = (rings, seg, xOff = 0) => profLoft(rings, PROF_CIRCLE(seg), xOff);
function box(w, h, d, x, y, z, rx = 0, ry = 0, rz = 0) {
  const g = prep(new THREE.BoxGeometry(w, h, d));
  if (rx || ry || rz) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
  g.translate(x, y, z);
  return g;
}
// cylinder along z; rFront at -z end
function cylZ(rFront, rBack, len, x, y, z, seg = 10, open = false) {
  const g = prep(new THREE.CylinderGeometry(rBack, rFront, len, seg, 1, open));
  g.rotateX(Math.PI / 2);
  g.translate(x, y, z);
  return g;
}
function canopy(w, h, len, x, y, z) {
  const g = prep(new THREE.SphereGeometry(1, 10, 5, 0, Math.PI * 2, 0, Math.PI / 2));
  const p = g.attributes.position.array;
  for (let i = 0; i < p.length; i += 3) if (p[i + 2] < 0) p[i + 2] *= 1.35;
  g.scale(w, h, len / 2);
  g.translate(x, y, z);
  g.computeVertexNormals();
  return g;
}

// ---------------------------------------------------------------------------
// Ship kit: collects parts by role, colours and merges them
// ---------------------------------------------------------------------------
const PAINT = {
  blue: { // Vanguard Accord: worn off-white, blue stripes
    hull: [0xcdc8bb, 0xbdb8aa, 0xd8d4c8], accent: 0x2c62c4, metal: 0x6c7076, dark: 0x26282c, lamp: 0x9fd8ff,
  },
  red: { // Hollow Throne: dark gunmetal, blood-red markings
    hull: [0x41454b, 0x383b40, 0x4b4f55], accent: 0xa4231a, metal: 0x585b60, dark: 0x18191c, lamp: 0xff3a22,
  },
};
const _cA = new THREE.Color(), _cB = new THREE.Color();

class Kit {
  constructor() { this.parts = []; this.nozzles = []; this.lamps = []; this.stripe = null; this.eye = new THREE.Vector3(); this.darkHull = 1; }
  add(g, role = 'hull', mirror = false) {
    this.parts.push({ g, role });
    if (mirror) this.parts.push({ g: mirrorX(g), role });
    return g;
  }
  nozzle(x, y, z, r, len, mirror = false, flat = null) {
    const xs = mirror ? [x, -x] : [x];
    for (const xx of xs) {
      if (flat) {
        this.add(box(flat[0] + 0.12, flat[1] + 0.12, len, xx, y, z + len / 2), 'dark');
        const gp = prep(new THREE.PlaneGeometry(flat[0], flat[1]));
        gp.translate(xx, y, z + len * 0.4);
        this.add(gp, 'glow');
      } else {
        this.add(cylZ(r, r * 1.1, len, xx, y, z + len / 2, 12, true), 'dark');
        this.add(cylZ(r * 1.12, r * 1.18, len * 0.3, xx, y, z + len * 0.15, 12, false), 'metal');
        const gc = prep(new THREE.CircleGeometry(r * 0.92, 12));
        gc.translate(xx, y, z + len * 0.45);
        this.add(gc, 'glow');
      }
      this.nozzles.push({ pos: new THREE.Vector3(xx, y, z + len), r: flat ? Math.max(flat[0], flat[1]) * 0.5 : r, flat: flat ? flat[1] / flat[0] : 0 });
    }
  }
  lamp(x, y, z, s = 0.14, mirror = false, col = null) {
    for (const xx of mirror ? [x, -x] : [x]) this.lamps.push({ g: box(s, s, s, xx, y, z), col });
  }
}

function colorizeParts(K, team) {
  const P = PAINT[team === 'red' ? 'red' : 'blue'];
  const hullC = P.hull.map((h) => new THREE.Color(h).multiplyScalar(K.darkHull));
  const acc = new THREE.Color(P.accent), metal = new THREE.Color(P.metal), dark = new THREE.Color(P.dark);
  const hull = [], glass = [], glow = [];
  for (const { g, role } of K.parts) {
    if (role === 'glass') { glass.push(g); continue; }
    if (role === 'glow') { glow.push(g); continue; }
    const p = g.attributes.position.array;
    const cols = new Float32Array(p.length);
    for (let t = 0; t < p.length; t += 9) {
      const cx = (p[t] + p[t + 3] + p[t + 6]) / 3, cy = (p[t + 1] + p[t + 4] + p[t + 7]) / 3, cz = (p[t + 2] + p[t + 5] + p[t + 8]) / 3;
      let c;
      if (role === 'hull') {
        if (K.stripe && K.stripe(Math.abs(cx), cy, cz)) c = acc;
        else {
          // panel grid tint
          const pv = hash3(Math.floor(Math.abs(cx) / 1.1), Math.floor(cy / 0.9), Math.floor(cz / 1.5));
          c = pv < 0.5 ? hullC[0] : pv < 0.8 ? hullC[1] : hullC[2];
        }
      } else if (role === 'accent') c = acc;
      else if (role === 'metal') c = metal;
      else c = dark;
      for (let k = 0; k < 3; k++) { cols[t + k * 3] = c.r; cols[t + k * 3 + 1] = c.g; cols[t + k * 3 + 2] = c.b; }
    }
    g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    hull.push(g);
  }
  return { hull, glass, glow };
}

// grime, scorch, belly shade, paint chips — over the merged hull
function weatherHull(g, minZ, maxZ, seed) {
  const p = g.attributes.position.array, c = g.attributes.color.array;
  const len = maxZ - minZ;
  for (let t = 0; t < p.length; t += 9) {
    const ax = p[t], ay = p[t + 1], az = p[t + 2];
    const ux = p[t + 3] - ax, uy = p[t + 4] - ay, uz = p[t + 5] - az;
    const vx = p[t + 6] - ax, vy = p[t + 7] - ay, vz = p[t + 8] - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    const cx = (ax + p[t + 3] + p[t + 6]) / 3, cy = (ay + p[t + 4] + p[t + 7]) / 3, cz = (az + p[t + 5] + p[t + 8]) / 3;
    let k = 0.82 + 0.18 * (fbm(Math.abs(cx) * 0.9 + seed, cz * 0.9 + cy * 0.7, 3) * 0.5 + 0.5);
    const aft = smoothstep(maxZ - len * 0.3, maxZ, cz);
    k *= 1 - 0.45 * aft * (0.6 + 0.4 * vnoise(cx * 3 + seed, cy * 3));
    if (ny / nl < -0.35) k *= 0.78;
    let r = 1, gg = 1, b = 1;
    const chip = hash3(Math.floor(cx * 7 + 100), Math.floor(cy * 7 + 100), Math.floor(cz * 7 + seed));
    let mixChip = 0;
    if (chip > 0.955) mixChip = 0.55;
    r = k * (1 + 0.06 * aft); gg = k; b = k * (1 - 0.06 * aft);
    for (let v = 0; v < 3; v++) {
      const o = t + v * 3;
      c[o] = (c[o] * (1 - mixChip) + 0.5 * mixChip) * r;
      c[o + 1] = (c[o + 1] * (1 - mixChip) + 0.5 * mixChip) * gg;
      c[o + 2] = (c[o + 2] * (1 - mixChip) + 0.52 * mixChip) * b;
    }
  }
}

// ---------------------------------------------------------------------------
// ORIGINAL ship designs (nominal metres, forward = -Z). Final mesh is rescaled to spec.length.
// ---------------------------------------------------------------------------
const SHIP_BUILDERS = {
  // Balanced fighter: forward-swept gull wings, twin wing-root cannons.
  lancer(K) {
    K.add(loft([[-7.6, 0, 0, 0.05], [-6.8, 0.3, 0.26, 0.05], [-5.2, 0.62, 0.52, 0.12], [-3.2, 0.9, 0.78, 0.18],
      [-0.5, 1.05, 0.88, 0.12], [2.5, 1.0, 0.82, 0.05], [5.0, 0.92, 0.76, 0], [6.4, 0.82, 0.7, 0]], 10));
    K.add(canopy(0.55, 0.52, 2.8, 0, 0.72, -3.5), 'glass');
    K.add(box(0.1, 0.12, 2.2, 0, 1.22, -3.3), 'dark');
    const a1 = 24, a2 = -14;
    K.add(wingPanel([[0, 0.8], [2.6, -0.4], [2.6, 1.8], [0, 3.6]], 0.36, 0.35, a1, 0.75, 0.05, 0), 'hull', true);
    const ix = 0.75 + 2.6 * Math.cos(a1 * DEG), iy = 0.05 + 2.6 * Math.sin(a1 * DEG);
    K.add(wingPanel([[0, -0.4], [3.6, -2.7], [3.6, -1.6], [0, 1.8]], 0.26, 0.55, a2, ix - 0.05, iy, 0), 'hull', true);
    // knuckle fairing
    K.add(box(0.5, 0.42, 2.6, ix, iy, 0.9, 0, 0, 0), 'metal', true);
    // wing-root cannons
    K.add(box(0.46, 0.4, 2.6, 1.3, 0.3, 0.2), 'metal', true);
    K.add(cylZ(0.12, 0.13, 3.6, 1.3, 0.32, -2.6, 8), 'dark', true);
    K.add(cylZ(0.19, 0.19, 0.45, 1.3, 0.32, -4.4, 8), 'dark', true);
    // side intakes
    K.add(box(0.45, 0.6, 2.2, 0.95, -0.15, -1.4), 'metal', true);
    K.add(box(0.36, 0.48, 0.1, 0.98, -0.15, -2.52), 'dark', true);
    // wing nacelles
    const nx = 2.05, ny = 0.05 + (nx - 0.75) * Math.tan(a1 * DEG);
    K.add(loft([[-0.8, 0.05, 0.05, ny], [0, 0.38, 0.36, ny], [3.6, 0.42, 0.4, ny], [4.2, 0.38, 0.36, ny]], 10, nx), 'hull', true);
    K.nozzle(nx, ny, 4.2, 0.32, 0.5, true);
    K.nozzle(0, 0, 6.4, 0.68, 0.8);
    // dorsal fin + ventral strakes
    { const f = prism([[0, 2.2], [1.6, 4.6], [1.6, 5.6], [0, 6.0]], 0.14, 0.5); f.rotateZ(Math.PI / 2); f.translate(0, 0.7, 0); K.add(f); }
    { const f = prism([[0, 3.5], [0.8, 4.6], [0.8, 5.6], [0, 6.0]], 0.1, 0.4); f.rotateZ(-Math.PI / 2 - 0.35); f.translate(0.45, -0.55, 0); K.add(f, 'hull', true); }
    K.add(box(0.7, 0.18, 1.4, 0, 0.88, 1.2), 'metal');
    K.add(box(0.04, 0.9, 0.04, 0.35, 1.3, 2.8), 'dark');
    const tx = ix + 3.6 * Math.cos(a2 * DEG), ty = iy + 3.6 * Math.sin(a2 * DEG);
    K.lamp(tx - 0.05, ty, -2.1, 0.16, true);
    K.stripe = (x, y, z) => (x > tx - 1.4 && x < tx - 0.8 && y < 1.4) || (z > -5.7 && z < -5.1 && y > -0.2) || (x < 0.22 && y > 0.75 && z > -1.5 && z < 4.5);
    K.eye.set(0, 1.05, -3.6);
  },

  // Fast interceptor: slim needle hull, small canards, tiny clipped wings.
  kestrel(K) {
    K.add(loft([[-7.2, 0, 0, 0], [-6.2, 0.16, 0.16, 0], [-4.2, 0.36, 0.34, 0.05], [-1.6, 0.54, 0.54, 0.1],
      [1.5, 0.62, 0.56, 0.05], [3.6, 0.56, 0.5, 0], [4.7, 0.5, 0.45, 0]], 10));
    K.add(canopy(0.36, 0.4, 2.2, 0, 0.42, -2.3), 'glass');
    K.add(wingPanel([[0, -0.2], [0.95, 0.35], [0.95, 0.75], [0, 0.9]], 0.08, 0.4, 4, 0.25, 0.0, -4.6), 'hull', true);
    K.add(wingPanel([[0, 0.4], [2.7, 2.5], [2.7, 3.3], [0, 4.1]], 0.2, 0.5, -6, 0.45, -0.05, 0), 'hull', true);
    const tipY = -0.05 - 2.7 * Math.sin(6 * DEG) + 0.45 * Math.sin(6 * DEG);
    K.add(cylZ(0.06, 0.1, 4.2, 3.12, tipY, 1.5, 6), 'dark', true);
    K.add(cylZ(0.14, 0.14, 1.6, 3.12, tipY, 2.6, 6), 'metal', true);
    // ventral boosters
    K.add(loft([[0.6, 0.05, 0.05, -0.38], [1.2, 0.24, 0.24, -0.38], [4.0, 0.26, 0.26, -0.38], [4.4, 0.24, 0.24, -0.38]], 8, 0.62), 'metal', true);
    K.nozzle(0.62, -0.38, 4.4, 0.2, 0.35, true);
    K.nozzle(0, 0, 4.7, 0.46, 0.7);
    { const f = prism([[0, 1.6], [1.3, 3.4], [1.3, 4.1], [0, 4.6]], 0.1, 0.5); f.rotateZ(Math.PI / 2); f.translate(0, 0.45, 0); K.add(f); }
    K.add(box(0.04, 0.04, 1.4, 0, 0.05, -7.6), 'dark');
    K.lamp(3.12, tipY, 3.5, 0.12, true);
    K.stripe = (x, y, z) => (z > -4.0 && z < -3.4 && y > -0.1) || (x > 2.0 && x < 2.4 && y < 0.2) || (z > -6.6 && z < -6.0);
    K.eye.set(0, 0.68, -2.5);
  },

  // Heavy gunship: broad flat lifting body, twin nacelles, dorsal turret deck.
  warden(K) {
    K.add(slab([[0, -9.6], [2.2, -7.6], [4.6, -3.2], [6.6, 1.8], [6.8, 5.6], [5.2, 9.0], [1.6, 9.6], [-1.6, 9.6],
      [-5.2, 9.0], [-6.8, 5.6], [-6.6, 1.8], [-4.6, -3.2], [-2.2, -7.6]], 1.9, 0.42));
    K.add(profLoft([[-7.6, 0.6, 0.25, 0.85], [-4.5, 1.9, 0.55, 1.0], [4.0, 2.3, 0.62, 1.05], [8.8, 2.0, 0.5, 0.95]], PROF_CHAMFER(0.35)));
    K.add(canopy(1.05, 0.6, 3.4, 0, 1.42, -4.7), 'glass');
    K.add(box(0.12, 0.14, 3.0, 0, 2.04, -4.5), 'dark');
    for (const z of [-2.8, -0.6]) K.add(box(2.4, 0.2, 0.3, 0, 1.62, z), 'metal');
    K.add(loft([[1.0, 0.1, 0.1, 0.05], [2.0, 0.9, 0.85, 0.05], [8.5, 1.05, 0.95, 0.05], [9.6, 0.98, 0.9, 0.05]], 12, 4.6), 'hull', true);
    K.add(box(0.5, 0.4, 6.0, 4.6, 1.0, 5.5), 'metal', true);
    K.nozzle(4.6, 0.05, 9.6, 0.84, 0.9, true);
    K.nozzle(0, 0.45, 9.5, 0.48, 0.6);
    K.add(box(0.62, 0.5, 3.0, 1.45, -0.55, -6.4), 'metal', true);
    K.add(cylZ(0.16, 0.18, 4.2, 1.45, -0.55, -8.6, 8), 'dark', true);
    K.add(cylZ(0.26, 0.26, 0.5, 1.45, -0.55, -10.7, 8), 'dark', true);
    for (let i = 0; i < 4; i++) K.add(box(0.7, 0.18, 1.1, 2.5 + (i % 2) * 0.9, 0.62, -1.5 + i * 1.6), 'metal', true);
    K.add(box(2.2, 0.35, 9.0, 0, -0.9, 0.5), 'metal');
    K.add(box(0.05, 1.4, 0.05, 0.8, 2.0, 7.0), 'dark');
    K.add(box(0.3, 0.3, 2.4, 6.6, 0.0, 3.6), 'dark', true);
    K.lamp(6.75, 0, 5.2, 0.2, true);
    K.lamp(0, 1.55, 8.9, 0.16);
    K.stripe = (x, y, z) => (y > 0.2 && x > 3.0 && x < 3.7 && z > -3 && z < 8.6) || (z < -7.3 && y > 0.0 && z > -8.2);
    K.eye.set(0, 1.85, -4.9);
  },

  // Aggressive interceptor: crescent single wing with forward-clawing tips, central spine.
  talon(K) {
    K.add(profLoft([[-7.4, 0, 0, 0.05], [-6.4, 0.26, 0.2, 0.05], [-4.0, 0.55, 0.45, 0.15], [-1.2, 0.72, 0.62, 0.18],
      [2.0, 0.8, 0.66, 0.1], [4.6, 0.7, 0.6, 0.05], [5.6, 0.62, 0.55, 0.05]], PROF_CIRCLE(6)));
    K.add(canopy(0.42, 0.42, 2.2, 0, 0.6, -2.6), 'glass');
    const pts = [], R = 7.2, r = 4.7, zc = -3.6, s = 0.9;
    for (let a = -82; a <= 82; a += 8) pts.push([R * Math.sin(a * DEG), zc + R * Math.cos(a * DEG) * s]);
    for (let a = 70; a >= -70; a -= 10) pts.push([r * Math.sin(a * DEG), zc + r * Math.cos(a * DEG) * s + 0.25]);
    K.add(slab(pts, 0.55, 0.1));
    K.add(loft([[-0.6, 0.05, 0.05, 0], [0.2, 0.33, 0.3, 0], [3.0, 0.37, 0.34, 0], [3.6, 0.33, 0.3, 0]], 8, 2.5), 'metal', true);
    K.nozzle(2.5, 0, 3.6, 0.28, 0.4, true);
    K.nozzle(0, 0.05, 5.6, 0.5, 0.7);
    const tx = R * Math.sin(82 * DEG), tz = zc + R * Math.cos(82 * DEG) * s;
    { const f = prism([[0, 0], [0.9, 0.5], [0.9, 1.1], [0, 1.6]], 0.08, 0.4); f.rotateZ(-Math.PI / 2 + 0.25); f.translate(tx - 0.35, -0.05, tz - 0.1); K.add(f, 'accent', true); }
    { const f = prism([[0, 2.0], [1.1, 3.6], [1.1, 4.4], [0, 5.0]], 0.1, 0.5); f.rotateZ(-Math.PI / 2); f.translate(0, -0.5, 0); K.add(f); }
    K.add(cylZ(0.08, 0.1, 3.0, 0.55, -0.12, -5.0, 6), 'dark', true);
    K.add(box(0.3, 0.3, 1.6, 0.55, -0.12, -3.0), 'metal', true);
    K.add(box(0.5, 0.16, 2.4, 0, 0.72, 1.6), 'metal');
    K.lamp(tx - 0.2, 0.02, tz + 0.3, 0.15, true);
    K.stripe = (x, y, z) => (x > 5.4) || (x < 0.24 && y > 0.45 && z < -3.6 && z > -6.4) || (x > 3.6 && x < 4.0);
    K.eye.set(0, 0.95, -2.7);
  },

  // Blocky armoured assault craft with four stubby engine pods.
  brute(K) {
    K.add(profLoft([[-7.8, 0.9, 0.55, -0.15], [-6.6, 1.7, 1.0, 0], [-3.0, 2.0, 1.25, 0.1], [3.0, 2.0, 1.3, 0.1], [6.0, 1.7, 1.1, 0.05]], PROF_CHAMFER(0.32)));
    K.add(canopy(0.75, 0.38, 1.8, 0, 1.18, -4.2), 'glass');
    K.add(box(1.7, 0.28, 0.5, 0, 1.3, -3.2), 'dark');
    K.add(box(3.6, 0.35, 1.8, 0, -0.2, -7.0, -0.45, 0, 0), 'metal');
    K.add(box(0.28, 1.9, 7.0, 2.12, 0.15, -0.6, 0, 0, -0.16), 'hull', true);
    for (const y of [1.0, -0.9]) {
      K.add(box(1.2, 0.42, 2.4, 2.2, y, 3.6), 'dark', true);
      K.add(cylZ(0.82, 0.95, 3.8, 2.85, y, 3.4, 10), 'hull', true);
      K.add(cylZ(0.98, 0.98, 0.5, 2.85, y, 2.0, 10), 'accent', true);
      K.nozzle(2.85, y, 5.3, 0.74, 0.55, true);
    }
    K.add(box(0.7, 0.55, 3.2, 1.25, -1.05, -5.6), 'metal', true);
    K.add(cylZ(0.18, 0.2, 3.0, 1.25, -1.05, -8.4, 8), 'dark', true);
    K.add(cylZ(0.28, 0.28, 0.5, 1.25, -1.05, -10.0, 8), 'dark', true);
    K.add(box(1.6, 0.5, 2.4, 0, 1.55, 1.4), 'metal');
    K.add(box(0.5, 0.2, 0.5, 0, 1.9, 1.0), 'dark');
    K.add(box(0.06, 1.2, 0.06, 0.9, 2.2, 2.4), 'dark');
    for (let i = 0; i < 5; i++) K.add(box(0.5, 0.14, 0.8, 1.2, 1.38, -1.8 + i * 1.0), 'metal', true);
    K.lamp(0, 1.95, -0.2, 0.18);
    K.lamp(3.75, 0.05, 3.2, 0.16, true);
    K.stripe = (x, y, z) => (z < -5.8 && y > -0.5 && ((Math.floor((x + z) * 1.6) & 1) === 0)) || (x > 2.15 && z > 1.6 && z < 2.6);
    K.eye.set(0, 1.45, -4.4);
  },

  // Angular stealth fighter: faceted diamond hull, swept blades, flat slot exhaust.
  wraith(K) {
    K.darkHull = 0.5; K.stealth = true;
    K.add(profLoft([[-7.0, 0, 0, 0], [-5.4, 0.36, 0.26, 0], [-2.0, 0.88, 0.5, 0.05], [1.5, 1.15, 0.52, 0.05], [4.2, 0.85, 0.38, 0], [5.0, 0.72, 0.3, 0]], PROF_DIAMOND));
    K.add(canopy(0.42, 0.26, 2.0, 0, 0.38, -2.4), 'glass');
    K.add(wingPanel([[0, -1.2], [5.9, 3.7], [6.2, 4.5], [0, 2.4]], 0.18, 0.7, -6, 0.6, 0, 0), 'hull', true);
    K.add(wingPanel([[0, 2.0], [2.7, 4.6], [2.8, 5.3], [0, 4.4]], 0.12, 0.6, 58, 0.45, 0.2, 0), 'hull', true);
    K.add(wingPanel([[0, -4.6], [1.7, -6.4], [1.8, -6.0], [0, -3.2]], 0.1, 0.5, -10, 0.35, -0.08, 0), 'dark', true);
    K.add(box(0.4, 0.24, 2.6, 1.0, -0.12, -2.2), 'dark', true);
    K.add(cylZ(0.07, 0.09, 2.2, 1.0, -0.12, -4.4, 6), 'dark', true);
    K.nozzle(0, 0.02, 5.0, 0, 0.5, false, [1.3, 0.34]);
    K.add(box(0.6, 0.06, 0.12, 0.55, 0.12, -4.0), 'accent', true);
    K.lamp(6.1, -0.62, 4.3, 0.12, true);
    K.stripe = (x, y, z) => (x > 5.3) || (x > 0.6 && x < 4.8 && Math.abs(z - (x * 0.83 - 1.5)) < 0.18);
    K.eye.set(0, 0.62, -2.5);
  },

  // Campaign NPC: Throne cell courier — flat hauler spine, stub wings, glowing power cell slung under the keel.
  courier(K) {
    K.add(profLoft([[-7.0, 0.3, 0.2, 0.1], [-5.6, 0.9, 0.5, 0.15], [-2.0, 1.2, 0.62, 0.2], [3.5, 1.15, 0.6, 0.15], [6.4, 0.9, 0.5, 0.1]], PROF_CHAMFER(0.4)));
    K.add(canopy(0.45, 0.3, 1.8, 0, 0.62, -4.6), 'glass');
    K.add(wingPanel([[0, 0.5], [2.6, 1.6], [2.6, 2.6], [0, 3.6]], 0.22, 0.5, -4, 1.0, 0.1, 0), 'hull', true);
    K.add(box(0.4, 1.6, 0.3, 1.0, -0.9, -1.8), 'metal', true);          // cell clamps
    K.add(box(0.4, 1.6, 0.3, 1.0, -0.9, 2.0), 'metal', true);
    K.add(cylZ(0.95, 0.95, 4.6, 0, -1.65, 0.1, 12), 'glow');            // the power cell
    K.add(cylZ(1.05, 1.05, 0.4, 0, -1.65, -2.2, 12), 'dark');
    K.add(cylZ(1.05, 1.05, 0.4, 0, -1.65, 2.4, 12), 'dark');
    K.nozzle(0.7, 0.15, 6.4, 0.42, 0.6, true);
    K.add(box(0.12, 0.8, 1.8, 0, 1.0, 4.6), 'accent');
    K.lamp(3.55, 0.0, 2.4, 0.14, true);
    K.stripe = (x, y, z) => (z > -3.4 && z < -2.8 && y > 0.1);
    K.eye.set(0, 0.9, -4.4);
  },

  // Campaign boss: Archon Thale's "Ascendant" — twin stacked crescent blades, armoured spine, crown of fins.
  archon(K) {
    K.darkHull = 0.8;
    K.add(profLoft([[-8.2, 0, 0, 0.05], [-7.0, 0.36, 0.28, 0.05], [-4.4, 0.8, 0.62, 0.12], [-0.8, 1.05, 0.8, 0.15],
      [3.2, 1.05, 0.78, 0.1], [6.2, 0.86, 0.66, 0.05], [7.2, 0.76, 0.6, 0.05]], PROF_CHAMFER(0.3)));
    K.add(canopy(0.5, 0.42, 2.4, 0, 0.82, -3.6), 'glass');
    const blade = (R0, r0, zc, yo, dih) => {
      const pts = [];
      for (let a = -78; a <= 78; a += 8) pts.push([R0 * Math.sin(a * DEG), zc + R0 * Math.cos(a * DEG) * 0.85]);
      for (let a = 66; a >= -66; a -= 11) pts.push([r0 * Math.sin(a * DEG), zc + r0 * Math.cos(a * DEG) * 0.85 + 0.3]);
      const g = slab(pts, 0.5, 0.1); g.rotateZ(dih); g.translate(0, yo, 0); return g;
    };
    K.add(blade(7.6, 5.0, -3.2, 0.25, 0));
    K.add(blade(5.6, 3.8, -1.4, 1.15, 0), 'dark');
    for (const s of [-1, 1]) {                                              // crown fins
      const f = prism([[0, 1.0], [1.8, 2.6], [1.8, 3.4], [0, 4.2]], 0.12, 0.5);
      f.rotateZ(Math.PI / 2 + s * 0.45); f.translate(s * 0.4, 0.9, 0); K.add(f, 'accent');
    }
    { const f = prism([[0, -2.2], [2.2, -0.6], [2.2, 0.2], [0, 0.8]], 0.12, 0.5); f.rotateZ(Math.PI / 2); f.translate(0, 1.0, 0); K.add(f, 'accent'); }
    K.add(cylZ(0.12, 0.14, 3.4, 3.4, -0.2, -5.8, 8), 'dark', true);
    K.add(box(0.5, 0.5, 2.6, 3.4, -0.2, -3.4), 'metal', true);
    K.add(loft([[-0.5, 0.1, 0.1, 0], [0.4, 0.5, 0.45, 0], [5.6, 0.55, 0.5, 0], [6.4, 0.5, 0.45, 0]], 10, 1.5), 'metal', true);
    K.nozzle(1.5, 0, 6.4, 0.42, 0.6, true);
    K.nozzle(0, 0.05, 7.2, 0.6, 0.8);
    K.lamp(7.4, 0.25, -3.0, 0.18, true);
    K.lamp(0, 2.6, 2.6, 0.2);
    K.stripe = (x, y, z) => (x > 6.6) || (x < 0.3 && y > 0.6 && z < -4.0 && z > -7.0) || (x > 4.4 && x < 4.9);
    K.eye.set(0, 1.15, -3.7);
  },

  // Campaign NPC: small pilotless escort drone — diamond pod with three fins.
  drone(K) {
    K.add(profLoft([[-3.8, 0, 0, 0], [-2.6, 0.45, 0.4, 0], [0.6, 0.7, 0.62, 0], [2.6, 0.5, 0.45, 0], [3.2, 0.42, 0.38, 0]], PROF_DIAMOND));
    for (const r of [0, 2.1, -2.1]) {
      const f = prism([[0, -0.6], [1.9, 1.2], [1.9, 2.0], [0, 2.6]], 0.1, 0.5);
      f.rotateZ(Math.PI / 2 + r); K.add(f);
    }
    K.add(box(0.3, 0.3, 0.3, 0, 0, -3.8), 'glow');
    K.nozzle(0, 0, 3.2, 0.36, 0.4);
    K.stripe = (x, y, z) => z < -1.5 && z > -2.0;
    K.eye.set(0, 0.6, -1.5);
  },
};

function buildShipGeometry(modelType, team) {
  const type = SHIP_BUILDERS[modelType] ? modelType : 'lancer';
  const K = new Kit();
  SHIP_BUILDERS[type](K);
  const P = PAINT[team === 'red' ? 'red' : 'blue'];
  const parts = colorizeParts(K, team);
  const hull = mergeGeometries(parts.hull);
  hull.computeBoundingBox();
  const bb = hull.boundingBox;
  weatherHull(hull, bb.min.z, bb.max.z, type.length * 5.3 + (team === 'red' ? 40 : 0));
  const glass = parts.glass.length ? mergeGeometries(parts.glass) : null;
  const glow = parts.glow.length ? mergeGeometries(parts.glow) : null;
  // lamps
  let lamps = null;
  if (K.lamps.length) {
    const lc = new THREE.Color(P.lamp);
    const geos = K.lamps.map((l) => {
      const g = l.g, n = g.attributes.position.count;
      const c = new Float32Array(n * 3), col = l.col ? new THREE.Color(l.col) : lc;
      for (let i = 0; i < n; i++) { c[i * 3] = col.r; c[i * 3 + 1] = col.g; c[i * 3 + 2] = col.b; }
      g.setAttribute('color', new THREE.BufferAttribute(c, 3));
      return g;
    });
    lamps = mergeGeometries(geos);
  }
  return {
    hull, glass, glow, lamps,
    info: {
      type, stealth: !!K.stealth, minZ: bb.min.z, maxZ: bb.max.z, maxX: bb.max.x,
      nozzles: K.nozzles, eye: K.eye.clone(),
      tail: new THREE.Vector3(0, 0, bb.max.z * 0.8),
      lampPos: K.lamps.map((l) => { l.g.computeBoundingBox(); return l.g.boundingBox.getCenter(new THREE.Vector3()); }),
    },
  };
}

// ---------------------------------------------------------------------------
// Asteroid variant geometry (deterministic)
// ---------------------------------------------------------------------------
function buildRockGeometry(variant, seed, detail = 6) {
  let g = new THREE.IcosahedronGeometry(1, detail);
  g.deleteAttribute('uv'); g.deleteAttribute('normal');
  g = mergeVertices(g);
  const p = g.attributes.position.array;
  const o = variant * 13.7 + (seed % 1000) * 0.137;
  const st = [1, 1, 1];
  const r = mulberry32(seed * 31 + variant * 977);
  st[0] = 0.75 + r() * 0.55; st[1] = 0.6 + r() * 0.5; st[2] = 0.75 + r() * 0.55;
  const craters = [];
  for (let i = 0; i < 6; i++) {
    const v = new THREE.Vector3(r() * 2 - 1, r() * 2 - 1, r() * 2 - 1).normalize();
    craters.push([v, 0.25 + r() * 0.35, 0.06 + r() * 0.1]);
  }
  const col = new Float32Array(p.length);
  const v = new THREE.Vector3();
  const base = [new THREE.Color(0x66615c), new THREE.Color(0x4d4a48), new THREE.Color(0x7a6e62)];
  for (let i = 0; i < p.length; i += 3) {
    v.set(p[i], p[i + 1], p[i + 2]).normalize();
    let d = 1 + 0.3 * fbm3(v.x * 1.4 + o, v.y * 1.4, v.z * 1.4, 3) + 0.08 * fbm3(v.x * 5 + o, v.y * 5, v.z * 5, 2) + (detail > 4 ? 0.035 * fbm3(v.x * 14 + o, v.y * 14, v.z * 14, 2) : 0);
    let cr = 0;
    for (const [cv, cs, cd] of craters) {
      const t = v.distanceTo(cv) / cs;
      if (t < 1.25) { const bowl = t < 1 ? -(1 - t * t) : 0; const rim = Math.exp(-((t - 1) * (t - 1)) / 0.02) * 0.35; d += cd * (bowl + rim); cr = Math.max(cr, 1 - t); }
    }
    p[i] = v.x * d * st[0]; p[i + 1] = v.y * d * st[1]; p[i + 2] = v.z * d * st[2];
    const n = vnoise3(v.x * 4 + o, v.y * 4, v.z * 4);
    const c = n < 0.4 ? base[0] : n < 0.7 ? base[1] : base[2];
    const k = (0.75 + 0.35 * (d - 0.8)) * (1 - 0.35 * clamp01(cr * 2));
    col[i] = c.r * k; col[i + 1] = c.g * k; col[i + 2] = c.b * k;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  // normalise so mean radius ~ 1
  let sum = 0;
  for (let i = 0; i < p.length; i += 3) sum += Math.hypot(p[i], p[i + 1], p[i + 2]);
  const mean = sum / (p.length / 3);
  g.scale(1 / mean, 1 / mean, 1 / mean);
  g.computeVertexNormals();
  return g;
}

// ---------------------------------------------------------------------------
// Derelict capital ship (local frame: long axis along z, prow at -z). ~1210 m long.
// ---------------------------------------------------------------------------
class GeoBuilder {
  constructor() { this.p = []; this.c = []; this.a = null; }
  addGeo(g, color, m, attr = null) {
    const src = g.index ? g.toNonIndexed() : g;
    const pa = src.attributes.position;
    const v = new THREE.Vector3();
    for (let i = 0; i < pa.count; i++) {
      v.fromBufferAttribute(pa, i);
      if (m) v.applyMatrix4(m);
      this.p.push(v.x, v.y, v.z);
      this.c.push(color.r, color.g, color.b);
      if (attr !== null) { if (!this.a) this.a = []; this.a.push(attr); }
    }
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    if (this.a) g.setAttribute('aFlick', new THREE.Float32BufferAttribute(this.a, 1));
    g.computeVertexNormals();
    return g;
  }
}
const UNIT_BOX = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();

function buildCapitalShip(seed) {
  const rnd = mulberry32(seed ^ 0x5eed);
  const hull = new GeoBuilder(), glow = new GeoBuilder();
  const colliders = [];   // local AABBs [minx,miny,minz,maxx,maxy,maxz]
  const primaries = [];   // boxes eligible for greebles {c:[x,y,z], s:[w,h,d]}
  const breaches = [];    // {p: Vector3 local, n: Vector3}
  const lights = [];      // {p, color, mode, phase, rate, size}
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), S = new THREE.Vector3(), Pv = new THREE.Vector3();
  const C0 = new THREE.Color(0x5c6064), C1 = new THREE.Color(0x4b4f53), C2 = new THREE.Color(0x6a675f), CD = new THREE.Color(0x2a2c2f);
  const tone = () => { const r = rnd(); return r < 0.45 ? C0 : r < 0.8 ? C1 : C2; };

  const addBox = (x, y, z, w, h, d, col = null, opts = {}) => {
    Q.setFromEuler(new THREE.Euler(opts.rx || 0, opts.ry || 0, opts.rz || 0));
    M.compose(Pv.set(x, y, z), Q, S.set(w, h, d));
    hull.addGeo(UNIT_BOX, col || tone(), M);
    if (opts.collide !== false) {
      // AABB of the (possibly rotated) box
      const bb = new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(w, h, d));
      bb.applyMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(Q));
      colliders.push([x + bb.min.x, y + bb.min.y, z + bb.min.z, x + bb.max.x, y + bb.max.y, z + bb.max.z]);
    }
    if (opts.primary) primaries.push({ c: [x, y, z], s: [w, h, d] });
  };
  const addCyl = (x, y, z, r1, r2, len, seg, col, axis = 'z', collide = true) => {
    const g = new THREE.CylinderGeometry(r2, r1, len, seg, 1, false);
    const R = new THREE.Matrix4();
    if (axis === 'z') R.makeRotationX(Math.PI / 2);
    R.setPosition(x, y, z);
    hull.addGeo(g, col || tone(), R);
    const rr = Math.max(r1, r2);
    if (collide) {
      if (axis === 'z') colliders.push([x - rr, y - rr, z - len / 2, x + rr, y + rr, z + len / 2]);
      else colliders.push([x - rr, y - len / 2, z - rr, x + rr, y + len / 2, z + rr]);
    }
  };

  // prow (chamfered loft)
  {
    const g = profLoft([[-605, 6, 8, -4], [-575, 22, 18, -2], [-510, 34, 28, 0], [-450, 33, 28, 0]], PROF_CHAMFER(0.3));
    hull.addGeo(g, C0, null);
    colliders.push([-24, -22, -605, 24, 22, -540], [-35, -29, -540, 35, 29, -450]);
    addBox(0, -34, -515, 40, 18, 70, CD);
    for (let i = 0; i < 6; i++) addBox(0, 30, -560 + i * 18, 10 + i * 3, 4, 8, null, { collide: false });
  }
  // fore spine (to the break)
  addBox(0, 0, -230, 64, 56, 440, null, { primary: true });
  // habitat collars (octagonal, built from segments; one shattered)
  const collarZ = [-340, -215, -95];
  collarZ.forEach((cz, ci) => {
    for (let k = 0; k < 8; k++) {
      if (ci === 1 && (k === 2 || k === 3)) continue;
      const a = k * Math.PI / 4;
      addBox(Math.cos(a) * 74, Math.sin(a) * 74, cz, 22, 62, 34, null, { rz: a });
    }
    if (ci === 1) { // twisted wreckage
      addBox(Math.cos(1.9) * 92, Math.sin(1.9) * 92, cz + 12, 18, 44, 30, CD, { rz: 2.6, rx: 0.4 });
      breaches.push({ p: new THREE.Vector3(Math.cos(1.95) * 58, Math.sin(1.95) * 58, cz), n: new THREE.Vector3(Math.cos(1.95), Math.sin(1.95), 0) });
    }
    for (let k = 0; k < 4; k++) { const a = k * Math.PI / 2 + Math.PI / 4; addBox(Math.cos(a) * 46, Math.sin(a) * 46, cz, 8, 40, 10, CD, { rz: a, collide: false }); }
  });
  // the broken back: exposed girders between z -10 and 60
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    addBox(sx * 27, sy * 23, 25, 7, 7, 72, CD);
    if (sx * sy > 0) addBox(sx * 27, sy * 23, 70 + rnd() * 10, 6, 6, 24, CD, { rx: 0.3 * sx, ry: 0.2, collide: false });
  }
  for (const z of [-8, 58]) { addBox(0, 23, z, 60, 5, 5, CD); addBox(0, -23, z, 60, 5, 5, CD); addBox(27, 0, z, 5, 46, 5, CD); addBox(-27, 0, z, 5, 46, 5, CD); }
  for (let i = 0; i < 14; i++) { // torn plates
    const z = -6 + rnd() * 66, side = rnd() < 0.5 ? -1 : 1;
    addBox(side * (30 + rnd() * 8), (rnd() * 2 - 1) * 24, z, 2, 10 + rnd() * 18, 8 + rnd() * 18, C1, { rx: rnd() - 0.5, rz: (rnd() - 0.5) * 0.8, collide: false });
  }
  breaches.push({ p: new THREE.Vector3(0, 0, -11), n: new THREE.Vector3(0, 0, 1) });
  breaches.push({ p: new THREE.Vector3(0, 0, 61), n: new THREE.Vector3(0, 0, -1) });
  // aft spine
  addBox(0, 0, 235, 70, 64, 350, null, { primary: true });
  // engine block + nozzles (one sheared away)
  addBox(0, 0, 485, 190, 150, 150, null, { primary: true });
  for (const [ex, ey, broken] of [[-48, -38, false], [48, -38, false], [-48, 38, false], [48, 38, true]]) {
    if (broken) { addCyl(ex, ey, 572, 32, 26, 24, 10, CD); breaches.push({ p: new THREE.Vector3(ex, ey, 586), n: new THREE.Vector3(0, 0, 1) }); continue; }
    addCyl(ex, ey, 585, 30, 36, 50, 14, C1); addCyl(ex, ey, 611, 26, 26, 2, 14, new THREE.Color(0x0a0a0b), 'z', false);
  }
  for (const sx of [-1, 1]) { // radiator fins
    addBox(sx * 128, 0, 470, 66, 4, 120, C1);
    for (let i = 0; i < 5; i++) addBox(sx * (100 + i * 12), 0, 470, 3, 8, 118, CD, { collide: false });
  }
  // dorsal command tower + bridge + mast
  addBox(0, 62, 300, 40, 60, 70, null, { primary: true });
  addBox(0, 103, 290, 92, 22, 46);
  addBox(0, 118, 300, 30, 10, 30);
  addBox(0, 158, 305, 3, 70, 3, CD);
  addBox(0, 180, 305, 26, 2, 2, CD, { collide: false });
  // ventral hangar
  addBox(0, -51, -150, 112, 46, 240, null, { primary: true });
  addBox(0, -53, -271, 80, 26, 4, new THREE.Color(0x0c0d0e), { collide: false });
  // side sponsons with turret domes
  for (const sx of [-1, 1]) for (const [z, len] of [[-250, 150], [150, 180]]) {
    addBox(sx * 52, -4, z, 34, 30, len, null, { primary: true });
    for (let t = 0; t < 3; t++) {
      const tz = z - len / 2 + 30 + t * (len - 60) / 2;
      addCyl(sx * 52, 15, tz, 9, 11, 7, 10, C1, 'y');
      addBox(sx * 52 + sx * 2, 18, tz - 14, 2, 2, 22, CD, { collide: false, ry: sx * 0.2 });
    }
  }
  // greebles
  for (const pb of primaries) {
    const [cx, cy, cz] = pb.c, [w, h, d] = pb.s;
    const n = Math.floor((w * d + h * d * 2) / 220);
    for (let i = 0; i < n; i++) {
      const face = rnd();
      const gw = 2 + rnd() * rnd() * 22, gh = 1 + rnd() * rnd() * 10, gd = 2 + rnd() * rnd() * 30;
      const col = rnd() < 0.12 ? CD : tone();
      const u = rnd() - 0.5, v = rnd() - 0.5;
      if (face < 0.45) addBox(cx + u * (w - gw), cy + h / 2 + gh / 2, cz + v * (d - gd), gw, gh, gd, col, { collide: false });
      else if (face < 0.85) { const s = face < 0.65 ? 1 : -1; addBox(cx + s * (w / 2 + gh / 2), cy + u * (h - gw), cz + v * (d - gd), gh, gw, gd, col, { collide: false }); }
      else addBox(cx + u * (w - gw), cy - h / 2 - gh / 2, cz + v * (d - gd), gw, gh, gd, col, { collide: false });
    }
  }
  // breaches on primary surfaces
  for (let i = 0; i < 7; i++) {
    const pb = primaries[Math.floor(rnd() * primaries.length)];
    const [cx, cy, cz] = pb.c, [w, h, d] = pb.s;
    const side = rnd() < 0.5 ? 1 : -1, up = rnd() < 0.5;
    if (up) breaches.push({ p: new THREE.Vector3(cx + (rnd() - 0.5) * w * 0.7, cy + h / 2, cz + (rnd() - 0.5) * d * 0.8), n: new THREE.Vector3(0, 1, 0) });
    else breaches.push({ p: new THREE.Vector3(cx + side * w / 2, cy + (rnd() - 0.5) * h * 0.6, cz + (rnd() - 0.5) * d * 0.8), n: new THREE.Vector3(side, 0, 0) });
  }
  // breach glow cores + ragged plates
  const FIRE = new THREE.Color(1.0, 0.42, 0.1), EMBER = new THREE.Color(0.7, 0.16, 0.03);
  for (const b of breaches) {
    for (let i = 0; i < 7; i++) {
      const s = 3 + rnd() * 7;
      M.compose(Pv.copy(b.p).addScaledVector(b.n, 0.5 + rnd()).add(new THREE.Vector3((rnd() - 0.5) * 16, (rnd() - 0.5) * 16, (rnd() - 0.5) * 16).projectOnPlane(b.n)),
        Q.setFromEuler(new THREE.Euler(rnd() * 3, rnd() * 3, rnd() * 3)), S.set(s, s, s));
      glow.addGeo(UNIT_BOX, rnd() < 0.5 ? FIRE : EMBER, M, 1);
    }
    for (let i = 0; i < 6; i++) {
      const a = rnd() * Math.PI * 2;
      const off = new THREE.Vector3(Math.cos(a), Math.sin(a), 0);
      if (Math.abs(b.n.z) < 0.5) off.set(Math.cos(a) * (b.n.y ? 1 : 0), Math.sin(a) * (b.n.y ? 0 : 1), Math.sin(a) * (b.n.y ? 1 : 0) + Math.cos(a) * (b.n.x ? 1 : 0));
      const p = b.p.clone().addScaledVector(off, 12 + rnd() * 5).addScaledVector(b.n, 3);
      addBox(p.x, p.y, p.z, 2 + rnd() * 3, 6 + rnd() * 8, 8 + rnd() * 10, CD, { rx: rnd() * 2, ry: rnd() * 2, collide: false });
    }
    lights.push({ p: b.p.clone().addScaledVector(b.n, 4), color: [1.0, 0.45, 0.12], mode: 1, phase: rnd(), rate: 0, size: 70 + rnd() * 40 });
  }
  // windows
  const WARM = new THREE.Color(1.0, 0.78, 0.45), COOL = new THREE.Color(0.6, 0.8, 1.0);
  const winRow = (x, y, z0, z1, nx) => {
    for (let z = z0; z < z1; z += 4.5) {
      if (rnd() < 0.62) continue;
      M.compose(Pv.set(x + nx * 0.4, y, z), Q.identity(), S.set(0.6, 1.4, 2.6));
      glow.addGeo(UNIT_BOX, rnd() < 0.8 ? WARM : COOL, M, 0);
    }
  };
  for (const sx of [-1, 1]) {
    for (const y of [-14, -4, 6, 16]) winRow(sx * 35, y, 65, 405, sx);
    for (const y of [-10, 8]) winRow(sx * 32, y, -440, -15, sx);
  }
  for (let x = -40; x <= 40; x += 3.2) { // bridge viewport strip
    M.compose(Pv.set(x, 106, 266.6), Q.identity(), S.set(2.4, 4, 0.6));
    glow.addGeo(UNIT_BOX, rnd() < 0.85 ? WARM : COOL, M, 0);
  }
  // nav lights
  const RED = [1, 0.12, 0.08], WHITE = [1, 0.95, 0.9];
  const nav = (x, y, z, c, ph, size = 40) => lights.push({ p: new THREE.Vector3(x, y, z), color: c, mode: 0, phase: ph, rate: 0.5, size });
  nav(0, 0, -607, RED, 0); nav(0, 195, 305, RED, 0.5, 50); nav(-162, 0, 470, RED, 0.2); nav(162, 0, 470, WHITE, 0.2);
  nav(-95, 75, 560, WHITE, 0.7); nav(95, 75, 560, WHITE, 0.7); nav(-95, -75, 560, RED, 0.35); nav(95, -75, 560, RED, 0.35);
  for (const cz of collarZ) { nav(0, 106, cz, WHITE, (cz + 400) / 600); nav(0, -106, cz, RED, (cz + 400) / 600 + 0.5); }
  for (let i = 0; i < 10; i++) nav((i & 1 ? 1 : -1) * 70, 16, -260 + i * 60, i & 1 ? WHITE : RED, i * 0.1, 22);

  const hullGeo = hull.build();
  // weathering + faded markings + scorch around breaches
  {
    const p = hullGeo.attributes.position.array, c = hullGeo.attributes.color.array;
    for (let t = 0; t < p.length; t += 9) {
      const cx = (p[t] + p[t + 3] + p[t + 6]) / 3, cy = (p[t + 1] + p[t + 4] + p[t + 7]) / 3, cz = (p[t + 2] + p[t + 5] + p[t + 8]) / 3;
      let k = 0.7 + 0.3 * (fbm(cx * 0.02 + cy * 0.013, cz * 0.012, 4) * 0.5 + 0.5);
      k *= 0.85 + 0.15 * hash3(Math.floor(cx / 14), Math.floor(cy / 14), Math.floor(cz / 22));
      let r = 1, g = 1, b = 1;
      const rust = smoothstep(0.25, 0.6, fbm(cx * 0.05 + 7, cz * 0.008 + cy * 0.03, 3));
      r += rust * 0.18; b -= rust * 0.12;
      let mark = 0;
      if ((cz > -430 && cz < -415) || (cz > -405 && cz < -398) || (cz > 395 && cz < 405 && cy > 0)) mark = 0.75;
      let scorch = 0;
      for (const br of breaches) {
        const dx = cx - br.p.x, dy = cy - br.p.y, dz = cz - br.p.z;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d < 42) scorch = Math.max(scorch, (1 - d / 42) * (0.75 + 0.25 * vnoise(cx * 0.3, cz * 0.3 + cy * 0.2)));
      }
      for (let v = 0; v < 3; v++) {
        const o = t + v * 3;
        let R = c[o], G = c[o + 1], B = c[o + 2];
        if (mark) { R += (0.62 - R) * mark; G += (0.36 - G) * mark; B += (0.14 - B) * mark; }
        R *= k * r; G *= k * g; B *= k * b;
        const sc = 1 - 0.92 * scorch;
        c[o] = R * sc; c[o + 1] = G * sc; c[o + 2] = B * sc;
      }
    }
  }
  return { hullGeo, glowGeo: glow.build(), colliders, breaches, lights };
}

// ---------------------------------------------------------------------------
// WorldLayout — pure, deterministic gameplay geometry (no DOM / WebGL). Shared by peers.
// ---------------------------------------------------------------------------
const _lv = new THREE.Vector3();
export class WorldLayout {
  constructor(map = 'space', seed = 1337) {
    this.map = map === 'planet' ? 'planet' : 'space';
    this.seed = (seed >>> 0) || 1;
    this.groundHeight = this.groundHeight.bind(this);
    this.collide = this.collide.bind(this);
    this.capQ = new THREE.Quaternion().setFromEuler(CAP_EULER);
    this.capQi = this.capQ.clone().invert();
    this.capPos = CAP_POS.clone();
    if (this.map === 'space') {
      this.capital = buildCapitalShip(this.seed);
      this._buildCapitalBroadphase();
      this._buildAsteroids();
    } else {
      this._buildHeights();
    }
    this._buildSpawns();
  }

  _buildCapitalBroadphase() {
    const C = this.capital.colliders;
    this.capBoxes = new Float32Array(C.length * 6);
    let r = 0;
    C.forEach((b, i) => {
      for (let k = 0; k < 6; k++) this.capBoxes[i * 6 + k] = b[k];
      for (const x of [b[0], b[3]]) for (const y of [b[1], b[4]]) for (const z of [b[2], b[5]]) r = Math.max(r, Math.hypot(x, y, z));
    });
    this.capRadius = r;
  }

  // distance-based test of sphere vs capital ship boxes
  _capHit(px, py, pz, rad) {
    const dx = px - this.capPos.x, dy = py - this.capPos.y, dz = pz - this.capPos.z;
    const rr = this.capRadius + rad;
    if (dx * dx + dy * dy + dz * dz > rr * rr) return false;
    _lv.set(dx, dy, dz).applyQuaternion(this.capQi);
    const x = _lv.x, y = _lv.y, z = _lv.z, B = this.capBoxes, r2 = rad * rad;
    for (let i = 0; i < B.length; i += 6) {
      const qx = x < B[i] ? B[i] - x : x > B[i + 3] ? x - B[i + 3] : 0;
      const qy = y < B[i + 1] ? B[i + 1] - y : y > B[i + 4] ? y - B[i + 4] : 0;
      const qz = z < B[i + 2] ? B[i + 2] - z : z > B[i + 5] ? z - B[i + 5] : 0;
      if (qx * qx + qy * qy + qz * qz <= r2) return true;
    }
    return false;
  }

  _buildAsteroids() {
    const rnd = mulberry32(this.seed * 7919 + 17);
    const X = [], Y = [], Z = [], R = [], S = [], V = [], ROT = [], SPIN = [], TINT = [];
    const blue = new THREE.Vector3(0, SPAWN_Y, SPAWN_Z), red = new THREE.Vector3(0, SPAWN_Y, -SPAWN_Z);
    const clusters = [];
    for (let i = 0; i < 7; i++) {
      const a = rnd() * Math.PI * 2, d = 1200 + rnd() * 4200;
      clusters.push([Math.cos(a) * d, (rnd() * 2 - 1) * 700, Math.sin(a) * d, 350 + rnd() * 650]);
    }
    let tries = 0;
    while (X.length < ROCK_COUNT && tries < ROCK_COUNT * 40) {
      tries++;
      const u = rnd();
      const s = 5 + 145 * Math.pow(u, 3.4);
      let x, y, z;
      if (rnd() < 0.35) {
        const c = clusters[Math.floor(rnd() * clusters.length)];
        x = c[0] + (rnd() * 2 - 1) * c[3]; y = c[1] + (rnd() * 2 - 1) * c[3] * 0.6; z = c[2] + (rnd() * 2 - 1) * c[3];
      } else {
        const a = rnd() * Math.PI * 2, d = 500 + Math.sqrt(rnd()) * (FIELD_R - 500);
        x = Math.cos(a) * d; z = Math.sin(a) * d;
        y = (rnd() + rnd() + rnd() - 1.5) * 900;
      }
      if (x * x + y * y + z * z > FIELD_R * FIELD_R) continue;
      const cr = s * 0.92;
      // keep spawn zones and the initial approach lane clear
      if (Math.hypot(x - blue.x, y - blue.y, z - blue.z) < 520 + cr) continue;
      if (Math.hypot(x - red.x, y - red.y, z - red.z) < 520 + cr) continue;
      if (Math.abs(z) < SPAWN_Z + 200 && Math.hypot(x, y - SPAWN_Y) < 200 + cr) continue;
      if (this._capHit(x, y, z, cr + 70)) continue;
      let ok = true;
      for (let j = 0; j < X.length; j++) {
        const dx = X[j] - x, dy = Y[j] - y, dz = Z[j] - z, m = R[j] + cr + 8;
        if (dx * dx + dy * dy + dz * dz < m * m) { ok = false; break; }
      }
      if (!ok) continue;
      X.push(x); Y.push(y); Z.push(z); R.push(cr);
      const sx = 0.85 + rnd() * 0.3, sy = 0.85 + rnd() * 0.3, sz = 0.85 + rnd() * 0.3;
      const k = 3 / (sx + sy + sz);
      S.push(s * sx * k, s * sy * k, s * sz * k);
      V.push(Math.floor(rnd() * 5));
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rnd() * 6.28, rnd() * 6.28, rnd() * 6.28));
      ROT.push(q.x, q.y, q.z, q.w);
      const ax = new THREE.Vector3(rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1).normalize();
      SPIN.push(ax.x, ax.y, ax.z, (rnd() * 2 - 1) * 0.25 * Math.min(1, 12 / s + 0.05));
      TINT.push(rnd());
    }
    const n = X.length;
    this.rocks = {
      n, x: Float32Array.from(X), y: Float32Array.from(Y), z: Float32Array.from(Z), r: Float32Array.from(R),
      scale: Float32Array.from(S), variant: Uint8Array.from(V), rot: Float32Array.from(ROT), spin: Float32Array.from(SPIN), tint: Float32Array.from(TINT),
    };
    // spatial hash: each rock goes in every cell its (r + QMAX) AABB overlaps
    const cells = new Map();
    for (let i = 0; i < n; i++) {
      const e = R[i] + HASH_QMAX;
      const x0 = Math.floor((X[i] - e) / HASH_CELL), x1 = Math.floor((X[i] + e) / HASH_CELL);
      const y0 = Math.floor((Y[i] - e) / HASH_CELL), y1 = Math.floor((Y[i] + e) / HASH_CELL);
      const z0 = Math.floor((Z[i] - e) / HASH_CELL), z1 = Math.floor((Z[i] + e) / HASH_CELL);
      for (let a = x0; a <= x1; a++) for (let b = y0; b <= y1; b++) for (let c = z0; c <= z1; c++) {
        const key = this._key(a, b, c);
        let arr = cells.get(key);
        if (!arr) cells.set(key, (arr = []));
        if (arr[arr.length - 1] !== i) arr.push(i);
      }
    }
    this.cells = new Map();
    for (const [k, v] of cells) this.cells.set(k, Int32Array.from(v));
  }

  _key(a, b, c) { return (Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(c, 83492791)) | 0; }

  _buildHeights() {
    const r = mulberry32(this.seed * 104729 + 3);
    const o = [r() * 900 - 450, r() * 900 - 450, r() * 900 - 450, r() * 900 - 450, r() * 900 - 450, r() * 900 - 450];
    this._terr = (x, z) => {
      const c = fbm(x * 0.00004 + 7.3 + o[0], z * 0.00004 - 2.1 + o[1], 4);
      let h = 180 + c * 850;
      const mask = smoothstep(-0.1, 0.35, c);
      const rr = ridged(x * 0.00013 + 1.7 + o[2], z * 0.00013 + 9.2 + o[3], 5);
      h += Math.pow(rr, 2.4) * 1900 * mask;
      // mesa terraces
      const mesa = smoothstep(0.1, 0.5, fbm(x * 0.00025 + o[4], z * 0.00025 + o[5], 3));
      const tier = 140;
      const terr = Math.floor(h / tier) * tier + tier * smoothstep(0.65, 1, (h / tier) % 1);
      h = h + (terr - h) * mesa * 0.8;
      h += fbm(x * 0.0007 + 3.3, z * 0.0007 + 1.1, 3) * 70;
      const e = Math.max(Math.abs(x), Math.abs(z));
      const f = 1 - smoothstep(T_HALF - 9000, T_HALF - 800, e);
      return h * f + -90 * (1 - f);
    };
    const H = new Float32Array(T_N * T_N);
    for (let j = 0; j < T_N; j++) {
      const z = -T_HALF + j * T_CELL;
      for (let i = 0; i < T_N; i++) H[j * T_N + i] = this._terr(-T_HALF + i * T_CELL, z);
    }
    this.heights = H;
  }

  groundHeight(x, z) {
    if (this.map !== 'planet') return -Infinity;
    const gx = (x + T_HALF) / T_CELL, gz = (z + T_HALF) / T_CELL;
    if (!(gx >= 0 && gz >= 0 && gx < T_SEG && gz < T_SEG)) return 0;
    const i = Math.floor(gx), j = Math.floor(gz);
    const fx = gx - i, fz = gz - j;
    const H = this.heights, N = T_N;
    const ha = H[j * N + i], hb = H[(j + 1) * N + i], hc = H[(j + 1) * N + i + 1], hd = H[j * N + i + 1];
    const h = fz > fx ? ha + fx * (hc - hb) + fz * (hb - ha) : ha + fx * (hd - ha) + fz * (hc - hd);
    return h > 0 ? h : 0;
  }

  collide(position, radius = 0) {
    if (this.map !== 'space') return false;
    const px = position.x, py = position.y, pz = position.z;
    if (this._capHit(px, py, pz, radius)) return true;
    const Rk = this.rocks;
    if (radius <= HASH_QMAX) {
      const arr = this.cells.get(this._key(Math.floor(px / HASH_CELL), Math.floor(py / HASH_CELL), Math.floor(pz / HASH_CELL)));
      if (!arr) return false;
      for (let k = 0; k < arr.length; k++) {
        const i = arr[k];
        const dx = Rk.x[i] - px, dy = Rk.y[i] - py, dz = Rk.z[i] - pz, m = Rk.r[i] + radius;
        if (dx * dx + dy * dy + dz * dz < m * m) return true;
      }
      return false;
    }
    for (let i = 0; i < Rk.n; i++) {
      const dx = Rk.x[i] - px, dy = Rk.y[i] - py, dz = Rk.z[i] - pz, m = Rk.r[i] + radius;
      if (dx * dx + dy * dy + dz * dz < m * m) return true;
    }
    return false;
  }

  _buildSpawns() {
    const offs = [[0, 0, 0], [-170, 35, 70], [170, -35, 70], [0, 90, 140]];
    let y = SPAWN_Y;
    if (this.map === 'planet') {
      let mx = 0;
      for (let x = -2500; x <= 2500; x += 250) for (let z = -SPAWN_Z - 1200; z <= SPAWN_Z + 1200; z += 250) mx = Math.max(mx, this.groundHeight(x, z));
      y = Math.max(900, mx + 600);
    }
    this.spawns = { blue: [], red: [] };
    const qBlue = new THREE.Quaternion();                                              // forward -Z: toward red
    const qRed = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI); // forward +Z
    for (const o of offs) {
      this.spawns.blue.push({ position: new THREE.Vector3(o[0], y + o[1], SPAWN_Z + o[2]), quaternion: qBlue.clone() });
      this.spawns.red.push({ position: new THREE.Vector3(-o[0], y + o[1], -SPAWN_Z - o[2]), quaternion: qRed.clone() });
    }
  }

  spawnPoints(team = 'blue') {
    const list = this.spawns[team === 'red' ? 'red' : 'blue'];
    return list.map((s) => ({ position: s.position.clone(), quaternion: s.quaternion.clone() }));
  }
}

// ---------------------------------------------------------------------------
// Shader helpers (log depth)
// ---------------------------------------------------------------------------
const VS_HEAD = '#include <common>\n#include <logdepthbuf_pars_vertex>\n';
const VS_TAIL = '\n#include <logdepthbuf_vertex>\n';
const FS_HEAD = '#include <common>\n#include <logdepthbuf_pars_fragment>\n';
const FS_TAIL = '\n#include <logdepthbuf_fragment>\n';
const GLSL_NOISE = `
  float h31(vec3 p){ p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3)); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float n3(vec3 x){ vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(h31(i), h31(i + vec3(1,0,0)), f.x), mix(h31(i + vec3(0,1,0)), h31(i + vec3(1,1,0)), f.x), f.y),
               mix(mix(h31(i + vec3(0,0,1)), h31(i + vec3(1,0,1)), f.x), mix(h31(i + vec3(0,1,1)), h31(i + vec3(1,1,1)), f.x), f.y), f.z); }
  float fbm3(vec3 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 6; i++){ s += a * n3(p); p = p * 2.03 + vec3(1.7, 9.2, 3.1); a *= 0.5; } return s; }
`;

function srgbVec(hex) { return new THREE.Vector3(((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255); }

function makePuffTexture() {
  const S = 128, cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const ctx = cv.getContext('2d'), img = ctx.createImageData(S, S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = (x + 0.5) / S * 2 - 1, v = (y + 0.5) / S * 2 - 1;
    const d = Math.sqrt(u * u + v * v);
    const n = fbm(u * 3 + 10, v * 3 + 4, 4) * 0.5 + 0.5;
    let a = clamp01(1 - d * (1.05 - 0.45 * (n - 0.5) * 2));
    a = a * a * (3 - 2 * a); a *= 0.55 + 0.45 * n;
    const shade = 0.86 + 0.14 * clamp01(1 - (v + 1) * 0.5) + 0.05 * n;
    const i = (y * S + x) * 4;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = Math.min(255, shade * 255);
    img.data[i + 3] = a * 255;
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.NoColorSpace;
  return tex;
}
function makeGlowTexture(stops) {
  const S = 128, cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const ctx = cv.getContext('2d');
  const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  for (const [o, c] of stops) g.addColorStop(o, c);
  ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeRayTexture() {
  const S = 256, cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const ctx = cv.getContext('2d');
  ctx.translate(S / 2, S / 2);
  ctx.globalCompositeOperation = 'lighter';
  const r = mulberry32(42);
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2 + r() * 0.2, len = S * (0.25 + r() * 0.25), w = 1 + r() * 2.5;
    const g = ctx.createLinearGradient(0, 0, Math.cos(a) * len, Math.sin(a) * len);
    g.addColorStop(0, 'rgba(255,255,255,0.9)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.strokeStyle = g; ctx.lineWidth = w;
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(Math.cos(a) * len, Math.sin(a) * len); ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ---------------------------------------------------------------------------
// Particle systems (pooled, single draw call each)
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
    geo.setAttribute('position', this.aPos); geo.setAttribute('aColor', this.aCol); geo.setAttribute('aSize', this.aSize);
    geo.setDrawRange(0, 0);
    this.uniforms = { uTex: { value: tex }, uScale: { value: 800 }, uFogColor: { value: fogColor }, uFogDensity: { value: fogDensity } };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms, defines: additive ? { ADDITIVE: 1 } : {},
      transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      vertexShader: VS_HEAD + `
        uniform float uScale; uniform float uFogDensity;
        attribute vec4 aColor; attribute float aSize;
        varying vec4 vColor; varying float vFog;
        void main(){
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          float d = max(-mv.z, 0.1);
          gl_PointSize = min(aSize * uScale / d, 1500.0);
          gl_Position = projectionMatrix * mv;
          float fd = uFogDensity * d; vFog = 1.0 - exp(-fd * fd);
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
            c *= (1.0 - vFog) * a; gl_FragColor = vec4(c, 1.0);
          #else
            c = mix(c, uFogColor, vFog); gl_FragColor = vec4(c, a);
          #endif
          ${FS_TAIL}
        }`,
    });
    if (additive) mat.blending = THREE.CustomBlending, mat.blendSrc = THREE.OneFactor, mat.blendDst = THREE.OneFactor;
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = additive ? 6 : 5;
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
      const i3 = i * 3, dr = Math.exp(-this.drag[i] * dt);
      this.v[i3] *= dr; this.v[i3 + 1] = this.v[i3 + 1] * dr - this.grav[i] * dt; this.v[i3 + 2] *= dr;
      this.p[i3] += this.v[i3] * dt; this.p[i3 + 1] += this.v[i3 + 1] * dt; this.p[i3 + 2] += this.v[i3 + 2] * dt;
      const t = this.age[i] / this.life[i], i4 = i * 4;
      this.gPos[i3] = this.p[i3]; this.gPos[i3 + 1] = this.p[i3 + 1]; this.gPos[i3 + 2] = this.p[i3 + 2];
      this.gCol[i4] = this.c0[i3] + (this.c1[i3] - this.c0[i3]) * t;
      this.gCol[i4 + 1] = this.c0[i3 + 1] + (this.c1[i3 + 1] - this.c0[i3 + 1]) * t;
      this.gCol[i4 + 2] = this.c0[i3 + 2] + (this.c1[i3 + 2] - this.c0[i3 + 2]) * t;
      this.gCol[i4 + 3] = this.a0[i] * Math.min(1, t * this.fin[i]) * (1 - t);
      this.gSize[i] = this.s0[i] + (this.s1[i] - this.s0[i]) * Math.sqrt(t);
      i++;
    }
    this.points.geometry.setDrawRange(0, this.n);
    if (this.n > 0) { this.aPos.needsUpdate = true; this.aCol.needsUpdate = true; this.aSize.needsUpdate = true; }
  }
}

// Velocity-stretched line sparks
class StreakSystem {
  constructor(cap) {
    this.cap = cap; this.n = 0;
    this.p = new Float32Array(cap * 3); this.v = new Float32Array(cap * 3);
    this.age = new Float32Array(cap); this.life = new Float32Array(cap);
    this.col = new Float32Array(cap * 3); this.len = new Float32Array(cap); this.grav = new Float32Array(cap);
    this.gPos = new Float32Array(cap * 6); this.gCol = new Float32Array(cap * 8);
    const geo = new THREE.BufferGeometry();
    this.aPos = new THREE.BufferAttribute(this.gPos, 3).setUsage(THREE.DynamicDrawUsage);
    this.aCol = new THREE.BufferAttribute(this.gCol, 4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.aPos); geo.setAttribute('aColor', this.aCol);
    geo.setDrawRange(0, 0);
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: VS_HEAD + `attribute vec4 aColor; varying vec4 vC;
        void main(){ vC = aColor; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); ${VS_TAIL} }`,
      fragmentShader: FS_HEAD + `varying vec4 vC; void main(){ gl_FragColor = vec4(vC.rgb * vC.a, vC.a); ${FS_TAIL} }`,
    });
    this.lines = new THREE.LineSegments(geo, mat);
    this.lines.frustumCulled = false; this.lines.renderOrder = 7;
  }
  emit(px, py, pz, vx, vy, vz, life, r, g, b, len, grav) {
    if (this.n >= this.cap) return;
    const i = this.n++, i3 = i * 3;
    this.p[i3] = px; this.p[i3 + 1] = py; this.p[i3 + 2] = pz;
    this.v[i3] = vx; this.v[i3 + 1] = vy; this.v[i3 + 2] = vz;
    this.age[i] = 0; this.life[i] = life; this.col[i3] = r; this.col[i3 + 1] = g; this.col[i3 + 2] = b;
    this.len[i] = len; this.grav[i] = grav;
  }
  update(dt) {
    let i = 0;
    while (i < this.n) {
      this.age[i] += dt;
      if (this.age[i] >= this.life[i]) {
        this.n--;
        if (i !== this.n) {
          const s = this.n, s3 = s * 3, d3 = i * 3;
          for (let k = 0; k < 3; k++) { this.p[d3 + k] = this.p[s3 + k]; this.v[d3 + k] = this.v[s3 + k]; this.col[d3 + k] = this.col[s3 + k]; }
          this.age[i] = this.age[s]; this.life[i] = this.life[s]; this.len[i] = this.len[s]; this.grav[i] = this.grav[s];
        }
        continue;
      }
      const i3 = i * 3, dr = Math.exp(-1.6 * dt);
      this.v[i3] *= dr; this.v[i3 + 1] = this.v[i3 + 1] * dr - this.grav[i] * dt; this.v[i3 + 2] *= dr;
      this.p[i3] += this.v[i3] * dt; this.p[i3 + 1] += this.v[i3 + 1] * dt; this.p[i3 + 2] += this.v[i3 + 2] * dt;
      const t = this.age[i] / this.life[i], L = this.len[i];
      const o = i * 6, c = i * 8;
      this.gPos[o] = this.p[i3]; this.gPos[o + 1] = this.p[i3 + 1]; this.gPos[o + 2] = this.p[i3 + 2];
      this.gPos[o + 3] = this.p[i3] - this.v[i3] * L; this.gPos[o + 4] = this.p[i3 + 1] - this.v[i3 + 1] * L; this.gPos[o + 5] = this.p[i3 + 2] - this.v[i3 + 2] * L;
      const a = 1 - t, cool = 1 - t * 0.6;
      this.gCol[c] = this.col[i3]; this.gCol[c + 1] = this.col[i3 + 1] * cool; this.gCol[c + 2] = this.col[i3 + 2] * cool * cool; this.gCol[c + 3] = a;
      this.gCol[c + 4] = this.col[i3] * 0.8; this.gCol[c + 5] = this.col[i3 + 1] * 0.4; this.gCol[c + 6] = this.col[i3 + 2] * 0.1; this.gCol[c + 7] = 0;
      i++;
    }
    this.lines.geometry.setDrawRange(0, this.n * 2);
    if (this.n > 0) { this.aPos.needsUpdate = true; this.aCol.needsUpdate = true; }
  }
}

// Camera-facing ribbon trail (engine trails)
class Ribbon {
  constructor(scene, mat, cap, interval, maxAge, width, growth) {
    this.cap = cap; this.interval = interval; this.maxAge = maxAge; this.width = width; this.growth = growth;
    this.pts = new Float32Array(cap * 3); this.t = new Float32Array(cap); this.k = new Float32Array(cap);
    this.head = -1; this.count = 0; this.lastPush = -1e9;
    this.r = 1; this.g = 1; this.b = 1; this.nearFade = 12;
    const geo = new THREE.BufferGeometry();
    this.pos = new Float32Array(cap * 2 * 3); this.col = new Float32Array(cap * 2 * 4);
    this.aPos = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.aCol = new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.aPos); geo.setAttribute('color', this.aCol);
    const idx = new Uint16Array((cap - 1) * 6);
    for (let i = 0; i < cap - 1; i++) { const a = i * 2; idx.set([a, a + 1, a + 2, a + 1, a + 3, a + 2], i * 6); }
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 4; this.mesh.visible = false;
    this.scene = scene; scene.add(this.mesh);
  }
  reset() { this.count = 0; this.head = -1; }
  add(p, k, now) {
    if (now - this.lastPush >= this.interval || this.count === 0) {
      this.head = (this.head + 1) % this.cap; this.count = Math.min(this.count + 1, this.cap); this.lastPush = now;
    }
    const h3 = this.head * 3;
    this.pts[h3] = p.x; this.pts[h3 + 1] = p.y; this.pts[h3 + 2] = p.z;
    this.t[this.head] = now; this.k[this.head] = k;
  }
  build(cam, now) {
    let n = 0, maxA = 0;
    const P = this.pts;
    for (let i = 0; i < this.count; i++) {
      const id = (this.head - i + this.cap) % this.cap, age = now - this.t[id];
      if (age > this.maxAge) break;
      const prev = i > 0 ? (this.head - i + 1 + this.cap) % this.cap : id;
      const next = i < this.count - 1 ? (this.head - i - 1 + this.cap) % this.cap : id;
      const tx = P[prev * 3] - P[next * 3], ty = P[prev * 3 + 1] - P[next * 3 + 1], tz = P[prev * 3 + 2] - P[next * 3 + 2];
      const px = P[id * 3], py = P[id * 3 + 1], pz = P[id * 3 + 2];
      const cx = cam.x - px, cy = cam.y - py, cz = cam.z - pz;
      let sx = ty * cz - tz * cy, sy = tz * cx - tx * cz, sz = tx * cy - ty * cx;
      const sl = Math.hypot(sx, sy, sz) || 1;
      const u = age / this.maxAge;
      const w = this.width * (1 - u * 0.6 + age * this.growth) * 0.5 / sl;
      sx *= w; sy *= w; sz *= w;
      const o = i * 6;
      this.pos[o] = px + sx; this.pos[o + 1] = py + sy; this.pos[o + 2] = pz + sz;
      this.pos[o + 3] = px - sx; this.pos[o + 4] = py - sy; this.pos[o + 5] = pz - sz;
      const cd = Math.sqrt(cx * cx + cy * cy + cz * cz);
      let a = this.k[id] * (1 - u) * (1 - u) * clamp01((cd - this.nearFade) / (this.nearFade * 2));
      if (i === 0) a = 0;
      if (a > maxA) maxA = a;
      const c = i * 8;
      this.col[c] = this.col[c + 4] = this.r * a; this.col[c + 1] = this.col[c + 5] = this.g * a; this.col[c + 2] = this.col[c + 6] = this.b * a;
      this.col[c + 3] = this.col[c + 7] = a;
      n++;
    }
    if (n < 2 || maxA < 0.002) { this.mesh.visible = false; return; }
    this.mesh.visible = true;
    this.mesh.geometry.setDrawRange(0, (n - 1) * 6);
    this.aPos.needsUpdate = true; this.aCol.needsUpdate = true;
  }
  dispose() { this.scene.remove(this.mesh); this.mesh.geometry.dispose(); }
}

// Engine flame cone: base at origin, tip at +z, radius 1, length 1.
const FLAME_GEO = (() => { const g = new THREE.ConeGeometry(1, 1, 14, 1, true); g.translate(0, 0.5, 0); g.rotateX(Math.PI / 2); return g; })();
function makeFlameMaterial(color) {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: color }, uIntensity: { value: 0 } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    vertexShader: VS_HEAD + `varying vec2 vUv; varying vec3 vN; varying vec3 vV;
      void main(){ vUv = uv; vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; ${VS_TAIL} }`,
    fragmentShader: FS_HEAD + `uniform vec3 uColor; uniform float uIntensity; varying vec2 vUv; varying vec3 vN; varying vec3 vV;
      void main(){ float along = pow(1.0 - vUv.y, 1.5); float rim = abs(dot(normalize(vN), normalize(vV)));
        float a = along * (0.25 + 0.75 * rim * rim) * uIntensity;
        gl_FragColor = vec4(uColor * a, clamp(a, 0.0, 1.0)); ${FS_TAIL} }`,
  });
}
const TEAM_FX = {
  blue: { flameOuter: new THREE.Vector3(0.25, 0.55, 1.0), flameInner: new THREE.Vector3(0.8, 0.93, 1.0), glow: new THREE.Color(0.45, 0.75, 1.0), trail: [0.35, 0.6, 1.0], shield: new THREE.Vector3(0.35, 0.8, 1.0) },
  red: { flameOuter: new THREE.Vector3(1.0, 0.36, 0.1), flameInner: new THREE.Vector3(1.0, 0.82, 0.5), glow: new THREE.Color(1.0, 0.5, 0.2), trail: [1.0, 0.45, 0.18], shield: new THREE.Vector3(1.0, 0.55, 0.22) },
};

// ---------------------------------------------------------------------------
// SpaceWorld
// ---------------------------------------------------------------------------
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _v4 = new THREE.Vector3();
const _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
const _m1 = new THREE.Matrix4();
const _s1 = new THREE.Vector3();
const _col = new THREE.Color();
const SUN_DIST = 150000;
const SHIELD_POOL = 8, RING_POOL = 6, DEBRIS_CAP = 140, BURST_POOL = 24;

export class SpaceWorld {
  constructor(container, map = 'space', seed = 1337) {
    this.container = container;
    this.map = map === 'planet' ? 'planet' : 'space';
    this.seed = seed;
    this.layout = new WorldLayout(this.map, seed);
    this.groundHeight = this.layout.groundHeight;
    this.collide = this.layout.collide;
    this.time = 0;
    this._dt = 1 / 60;

    const renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = this.map === 'space' ? 1.15 : 1.0;
    renderer.domElement.style.display = 'block';
    container.appendChild(renderer.domElement);
    this.renderer = renderer;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x000000);
    this.camera = new THREE.PerspectiveCamera(70, 1, 0.5, 200000);
    this.baseFov = 70;
    this.camera.position.set(0, SPAWN_Y + 20, SPAWN_Z + 40);

    this.puffTex = makePuffTexture();
    this.glowTex = makeGlowTexture([[0, 'rgba(255,255,255,1)'], [0.18, 'rgba(255,255,255,0.55)'], [0.45, 'rgba(255,255,255,0.12)'], [1, 'rgba(255,255,255,0)']]);

    this.skyGroup = new THREE.Group();
    this.scene.add(this.skyGroup);
    if (this.map === 'space') {
      this.sunDir = new THREE.Vector3(0.62, 0.32, 0.72).normalize();
      this.fogColor = new THREE.Vector3(0, 0, 0); this.fogDensity = 0;
      this._buildSpaceLights();
      this._buildNebula();
      this._buildStars();
      this._buildSun();
      this._buildDistantPlanet();
      this._buildAsteroids();
      this._buildCapital();
      this.fleet = new FleetBattle(this.scene, this.seed);
    } else {
      this.sunDir = new THREE.Vector3(-0.55, 0.22, -0.8).normalize();
      const FOG = 0xb4768a;
      this.fogColor = srgbVec(FOG); this.fogDensity = 0.000034;
      this.scene.fog = new THREE.FogExp2(FOG, this.fogDensity);
      this.scene.background = new THREE.Color(FOG);
      this._buildPlanetLights();
      this._buildPlanetSky();
      this._buildTerrain();
      this._buildWater();
    }
    this._buildDust();

    // effects (all pooled, created up front)
    this.fire = new ParticleSystem(5000, true, this.puffTex, this.fogColor, this.fogDensity);
    this.smoke = new ParticleSystem(5000, false, this.puffTex, this.fogColor, this.fogDensity);
    this.sparks = new StreakSystem(2500);
    this.scene.add(this.smoke.points, this.fire.points, this.sparks.lines);
    this.gravity = this.map === 'planet' ? 9.8 : 0;
    this._buildDebrisPool();
    this._buildShockwaves();
    this._buildShieldPool();
    this.flashLights = [new THREE.PointLight(0xffaa66, 0, 900, 2), new THREE.PointLight(0xffaa66, 0, 900, 2)];
    this.flashLights.forEach((l) => { l.userData.t = 1; this.scene.add(l); });
    this._flashIdx = 0;
    this.bursts = Array.from({ length: BURST_POOL }, () => ({ t: -1, p: new THREE.Vector3(), s: 1 }));

    this.aircraft = [];
    this.geoCache = new Map();
    this.mats = {
      hull: new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.55, metalness: 0.45, side: THREE.DoubleSide, envMapIntensity: 0.7 }),
      hullStealth: new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.32, metalness: 0.8, side: THREE.DoubleSide, envMapIntensity: 0.9 }),
      glassBlue: new THREE.MeshStandardMaterial({ color: 0x0f1a24, emissive: 0x0a2030, roughness: 0.12, metalness: 0.9, flatShading: true }),
      glassRed: new THREE.MeshStandardMaterial({ color: 0x1c0c0a, emissive: 0x2a0806, roughness: 0.12, metalness: 0.9, flatShading: true }),
      lamp: new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }),
      trail: new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, toneMapped: false }),
      ring: new THREE.MeshStandardMaterial({ color: 0x4a4e54, metalness: 0.7, roughness: 0.4, flatShading: true }),
    };
    this.flameGeo = FLAME_GEO;
    this.turretRingGeo = (() => {
      const t = new THREE.TorusGeometry(1.05, 0.13, 6, 24); t.rotateX(Math.PI / 2); t.translate(0, 1.32, 0);
      const c = new THREE.CylinderGeometry(1.2, 1.35, 1.0, 16); c.translate(0, 0.78, 0);
      return mergeGeometries([prep(t), prep(c)]);
    })();

    this._camQ = new THREE.Quaternion();
    this._camMode = null; this._camFm = null; this._orbit = 0;
    this._shake = 0;
    this._camPrev = new THREE.Vector3().copy(this.camera.position);
    this._camVel = new THREE.Vector3();
    this._boostFov = 0;
    this._emberAcc = 0;

    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
    this.resize();
  }

  spawnPoints(team = 'blue') { return this.layout.spawnPoints(team); }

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
    if (this.navUniforms) this.navUniforms.uScale.value = s;
    if (this.starUniforms) this.starUniforms.uPR.value = this.renderer.getPixelRatio();
  }

  // ======================= SPACE ENVIRONMENT =======================
  _buildSpaceLights() {
    const sun = new THREE.DirectionalLight(0xfff0dc, 3.4);
    sun.position.copy(this.sunDir).multiplyScalar(1000);
    const fill = new THREE.DirectionalLight(0x6f58c0, 0.55);
    fill.position.set(-this.sunDir.x, -0.4, -this.sunDir.z).multiplyScalar(1000);
    const hemi = new THREE.HemisphereLight(0x3c5a80, 0x24121c, 0.4);
    this.scene.add(sun, sun.target, fill, fill.target, hemi);
    this.sun = sun;
  }

  _buildNebula() {
    const size = 1024;
    const rt = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
    const r = mulberry32(this.seed * 13 + 5);
    const bake = new THREE.ShaderMaterial({
      uniforms: { uSeed: { value: new THREE.Vector3(r() * 40, r() * 40, r() * 40) }, uSun: { value: this.sunDir } },
      side: THREE.BackSide, depthWrite: false, depthTest: false,
      vertexShader: `varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: GLSL_NOISE + `
        uniform vec3 uSeed; uniform vec3 uSun; varying vec3 vDir;
        float stars(vec3 d, float scale, float thr){
          vec3 sp = d * scale; vec3 id = floor(sp); vec3 f = fract(sp);
          float h = h31(id + uSeed);
          vec3 c = vec3(h31(id + 1.3), h31(id + 2.7), h31(id + 5.1));
          float dd = length(f - c);
          return h > thr ? smoothstep(0.22, 0.0, dd) * (h - thr) / (1.0 - thr) : 0.0;
        }
        void main(){
          vec3 d = normalize(vDir);
          vec3 p = d * 1.7 + uSeed;
          vec3 w = vec3(fbm3(p), fbm3(p + vec3(5.2, 1.3, 2.8)), fbm3(p + vec3(9.1, 4.7, 7.3)));
          float n = fbm3(p * 1.25 + w * 2.4);
          float n2 = fbm3(p * 2.6 - w * 1.6 + 4.0);
          float n3v = fbm3(p * 0.8 + 13.0);
          vec3 bandN = normalize(vec3(0.28, 1.0, -0.4));
          float bd = dot(d, bandN);
          float band = exp(-bd * bd / 0.12);
          float dens = smoothstep(0.34, 0.78, n) * (0.4 + 1.1 * band);
          float lanes = smoothstep(0.48, 0.68, n2);
          vec3 purple = vec3(0.34, 0.09, 0.48), teal = vec3(0.03, 0.34, 0.40), orange = vec3(0.95, 0.36, 0.10), rose = vec3(0.65, 0.12, 0.30);
          vec3 neb = mix(purple, teal, smoothstep(0.38, 0.62, n3v));
          neb = mix(neb, rose, smoothstep(0.5, 0.75, n2) * 0.6);
          neb = mix(neb, orange, smoothstep(0.62, 0.85, n * 0.7 + n3v * 0.5) * 0.85);
          vec3 col = vec3(0.004, 0.005, 0.012);
          col += neb * dens * 0.6;
          col += neb * pow(dens, 2.5) * 0.7;
          col += mix(purple, teal, n3v) * smoothstep(0.3, 0.7, n) * 0.05;
          col += vec3(0.30, 0.26, 0.36) * band * 0.035 * (0.6 + 0.8 * n);
          col *= 1.0 - lanes * 0.75 * smoothstep(0.1, 0.6, dens + band * 0.4);
          float s = stars(d, 260.0, 0.90) * 0.55 + stars(d, 520.0, 0.86) * 0.3 * (0.3 + band);
          vec3 sc = mix(vec3(0.75, 0.85, 1.0), vec3(1.0, 0.85, 0.65), h31(floor(d * 260.0) + 9.0));
          col += sc * s;
          // glow toward the sun
          float sd = max(dot(d, uSun), 0.0);
          col += vec3(1.0, 0.7, 0.45) * pow(sd, 12.0) * 0.06;
          col += (h31(d * 1000.0) - 0.5) / 255.0;
          gl_FragColor = vec4(max(col, 0.0), 1.0);
        }`,
    });
    const bakeScene = new THREE.Scene();
    bakeScene.add(new THREE.Mesh(new THREE.SphereGeometry(10, 64, 32), bake));
    const cubeCam = new THREE.CubeCamera(0.1, 100, rt);
    const tm = this.renderer.toneMapping;
    this.renderer.toneMapping = THREE.NoToneMapping;
    cubeCam.update(this.renderer, bakeScene);
    this.renderer.toneMapping = tm;
    bake.dispose(); bakeScene.children[0].geometry.dispose();
    this.nebulaRT = rt;
    this.scene.environment = rt.texture;
    const mat = new THREE.ShaderMaterial({
      uniforms: { uCube: { value: rt.texture } },
      side: THREE.BackSide, depthWrite: false, depthTest: false,
      vertexShader: `varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform samplerCube uCube; varying vec3 vDir;
        void main(){ gl_FragColor = vec4(textureCube(uCube, normalize(vDir)).rgb, 1.0); }`,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(1000, 32, 16), mat);
    this.sky.renderOrder = -1000; this.sky.frustumCulled = false;
    this.skyGroup.add(this.sky);
  }

  _buildStars() {
    const N = 4500, r = mulberry32(this.seed * 3 + 11);
    const pos = new Float32Array(N * 3), col = new Float32Array(N * 3), size = new Float32Array(N), ph = new Float32Array(N);
    const bandN = new THREE.Vector3(0.28, 1.0, -0.4).normalize(), v = new THREE.Vector3();
    const temps = [new THREE.Color(0.7, 0.8, 1.0), new THREE.Color(1, 1, 1), new THREE.Color(1.0, 0.92, 0.75), new THREE.Color(1.0, 0.7, 0.5)];
    for (let i = 0; i < N; i++) {
      v.set(r() * 2 - 1, r() * 2 - 1, r() * 2 - 1);
      if (v.lengthSq() < 1e-4) v.set(1, 0, 0);
      v.normalize();
      if (i < N * 0.45) { v.addScaledVector(bandN, -v.dot(bandN) * (0.75 + r() * 0.25)); v.normalize(); }
      pos.set([v.x * 900, v.y * 900, v.z * 900], i * 3);
      const m = Math.pow(r(), 6);
      const c = temps[Math.floor(r() * 4)];
      const b = 0.35 + 1.6 * m;
      col.set([c.r * b, c.g * b, c.b * b], i * 3);
      size[i] = 1.4 + 3.2 * m;
      ph[i] = r() * 100;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
    g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    g.setAttribute('aPhase', new THREE.BufferAttribute(ph, 1));
    this.starUniforms = { uPR: { value: 1 }, uTime: { value: 0 } };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.starUniforms, transparent: false, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
      vertexShader: `uniform float uPR; uniform float uTime; attribute vec3 aColor; attribute float aSize; attribute float aPhase; varying vec3 vC;
        void main(){ vC = aColor * (0.85 + 0.15 * sin(uTime * 2.3 + aPhase)); gl_PointSize = aSize * uPR;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `varying vec3 vC; void main(){ vec2 q = gl_PointCoord * 2.0 - 1.0; float r = dot(q, q);
          float a = exp(-r * 4.0); gl_FragColor = vec4(vC * a, a); }`,
    });
    this.stars = new THREE.Points(g, mat);
    this.stars.renderOrder = -999; this.stars.frustumCulled = false;
    this.skyGroup.add(this.stars);
  }

  _buildSun() {
    const core = new THREE.SpriteMaterial({ map: this.glowTex, color: 0xfff2dd, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, fog: false });
    const halo = new THREE.SpriteMaterial({ map: this.glowTex, color: 0xff9a50, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, fog: false });
    this.sunCore = new THREE.Sprite(core); this.sunCore.scale.setScalar(SUN_DIST * 0.16);
    this.sunHalo = new THREE.Sprite(halo); this.sunHalo.scale.setScalar(SUN_DIST * 0.62);
    this.sunCore.renderOrder = this.sunHalo.renderOrder = 1;
    this.sunCore.frustumCulled = this.sunHalo.frustumCulled = false;
    const rays = new THREE.SpriteMaterial({ map: makeRayTexture(), color: 0xffe2c0, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, fog: false });
    this.sunRays = new THREE.Sprite(rays); this.sunRays.scale.setScalar(SUN_DIST * 0.75);
    this.sunRays.renderOrder = 1; this.sunRays.frustumCulled = false;
    this.scene.add(this.sunHalo, this.sunRays, this.sunCore);
    // lens ghosts (screen-space, placed each frame)
    this.ghosts = [];
    const gc = [[0xff8a40, 0.18, 0.06], [0x4fb0ff, 0.12, 0.035], [0xb070ff, 0.10, 0.09], [0xffd080, 0.08, 0.02]];
    for (const [c, op, s] of gc) {
      const m = new THREE.SpriteMaterial({ map: this.glowTex, color: c, opacity: op, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, toneMapped: false, fog: false });
      const sp = new THREE.Sprite(m); sp.userData = { s, op }; sp.renderOrder = 50; sp.visible = false;
      this.scene.add(sp); this.ghosts.push(sp);
    }
  }

  _buildDistantPlanet() {
    const dir = new THREE.Vector3(-0.62, -0.22, -0.75).normalize();
    const R = 26000;
    const center = dir.clone().multiplyScalar(90000);
    const r = mulberry32(this.seed * 17 + 1);
    const uni = { uSun: { value: this.sunDir }, uSeed: { value: new THREE.Vector3(r() * 20, r() * 20, r() * 20) } };
    const surf = new THREE.ShaderMaterial({
      uniforms: uni,
      vertexShader: VS_HEAD + `varying vec3 vObj; varying vec3 vN; varying vec3 vW;
        void main(){ vObj = normalize(position); vN = normalize(mat3(modelMatrix) * normal); vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz;
          gl_Position = projectionMatrix * viewMatrix * w; ${VS_TAIL} }`,
      fragmentShader: FS_HEAD + GLSL_NOISE + `uniform vec3 uSun; uniform vec3 uSeed; varying vec3 vObj; varying vec3 vN; varying vec3 vW;
        void main(){
          vec3 N = normalize(vN); vec3 V = normalize(cameraPosition - vW);
          float warp = fbm3(vObj * 3.0 + uSeed);
          float lat = vObj.y + warp * 0.22;
          float bands = sin(lat * 22.0 + fbm3(vObj * 9.0 + uSeed) * 3.0) * 0.5 + 0.5;
          vec3 c1 = vec3(0.55, 0.34, 0.22), c2 = vec3(0.80, 0.62, 0.42), c3 = vec3(0.22, 0.38, 0.42), c4 = vec3(0.42, 0.18, 0.12);
          vec3 col = mix(c1, c2, bands);
          col = mix(col, c3, smoothstep(0.55, 0.75, fbm3(vObj * 5.0 + uSeed + 3.0)) * 0.7);
          col = mix(col, c4, smoothstep(0.7, 0.9, bands) * 0.5);
          float ndl = dot(N, uSun);
          float lit = smoothstep(-0.08, 0.5, ndl);
          float fres = pow(1.0 - max(dot(N, V), 0.0), 3.0);
          vec3 c = col * (0.012 + lit * 1.05);
          c += vec3(0.35, 0.62, 1.0) * fres * smoothstep(-0.25, 0.4, ndl) * 0.9;
          c += vec3(1.0, 0.45, 0.2) * fres * smoothstep(0.25, -0.05, abs(ndl)) * 0.35;
          gl_FragColor = vec4(c, 1.0); ${FS_TAIL}
        }`,
    });
    const planet = new THREE.Mesh(new THREE.SphereGeometry(R, 96, 64), surf);
    planet.position.copy(center);
    const atm = new THREE.ShaderMaterial({
      uniforms: { uSun: { value: this.sunDir } },
      side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: VS_HEAD + `varying vec3 vN; varying vec3 vW;
        void main(){ vN = normalize(mat3(modelMatrix) * normal); vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz;
          gl_Position = projectionMatrix * viewMatrix * w; ${VS_TAIL} }`,
      fragmentShader: FS_HEAD + `uniform vec3 uSun; varying vec3 vN; varying vec3 vW;
        void main(){ vec3 N = normalize(vN); vec3 V = normalize(cameraPosition - vW);
          float t = abs(dot(N, V));
          float a = pow(clamp(t / 0.29, 0.0, 1.0), 2.2);
          float l = smoothstep(-0.3, 0.5, dot(N, uSun));
          vec3 c = mix(vec3(1.0, 0.5, 0.25), vec3(0.32, 0.6, 1.0), smoothstep(-0.1, 0.4, dot(N, uSun))) * a * (0.04 + l) * 1.6;
          gl_FragColor = vec4(c, 1.0); ${FS_TAIL} }`,
    });
    const shell = new THREE.Mesh(new THREE.SphereGeometry(R * 1.045, 96, 64), atm);
    shell.position.copy(center);
    planet.renderOrder = -10; shell.renderOrder = -9;
    // dusty ring system
    const ringGeo = new THREE.RingGeometry(R * 1.35, R * 2.15, 128, 1);
    const ringMat = new THREE.ShaderMaterial({
      uniforms: { uSun: { value: this.sunDir }, uC: { value: center }, uR: { value: R }, uIn: { value: R * 1.35 }, uOut: { value: R * 2.15 } },
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: VS_HEAD + `varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; ${VS_TAIL} }`,
      fragmentShader: FS_HEAD + GLSL_NOISE + `uniform vec3 uSun; uniform vec3 uC; uniform float uR; uniform float uIn; uniform float uOut; varying vec3 vW;
        void main(){ vec3 rel = vW - uC; float d = length(rel); float t = (d - uIn) / (uOut - uIn);
          float b = n3(vec3(t * 60.0, 0.0, 0.0)) * 0.6 + n3(vec3(t * 220.0, 3.0, 0.0)) * 0.4;
          float a = smoothstep(0.0, 0.06, t) * smoothstep(1.0, 0.85, t) * (0.25 + 0.75 * b) * (1.0 - smoothstep(0.42, 0.47, t) * smoothstep(0.53, 0.48, t) * 0.9);
          // planet shadow on the ring
          float along = dot(rel, uSun); vec3 perp = rel - uSun * along;
          float sh = (along < 0.0 && length(perp) < uR) ? 0.08 : 1.0;
          vec3 c = mix(vec3(0.55, 0.45, 0.38), vec3(0.85, 0.75, 0.62), b) * sh;
          gl_FragColor = vec4(c * 0.9, a * 0.75); ${FS_TAIL} }`,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.copy(center);
    ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0.18, 1, 0.32).normalize());
    ring.renderOrder = -8;
    planet.frustumCulled = shell.frustumCulled = ring.frustumCulled = false;
    this.scene.add(planet, shell, ring);
    this.planetMesh = planet;
  }

  _buildAsteroids() {
    const Rk = this.layout.rocks;
    // 5 shape variants x 2 LODs (small rocks use the low-poly version) -> 10 instanced draws
    const variants = [];
    for (let v = 0; v < 5; v++) variants.push(buildRockGeometry(v, this.seed, 6), buildRockGeometry(v, this.seed, 3));
    this.rockGroup = new Uint8Array(Rk.n);
    for (let i = 0; i < Rk.n; i++) this.rockGroup[i] = Rk.variant[i] * 2 + (Rk.r[i] > 24 ? 0 : 1);
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0.08, envMapIntensity: 0.35 });
    this.rockMat = mat;
    const counts = new Array(10).fill(0);
    for (let i = 0; i < Rk.n; i++) counts[this.rockGroup[i]]++;
    this.rockMeshes = variants.map((g, v) => {
      const m = new THREE.InstancedMesh(g, mat, Math.max(1, counts[v]));
      m.count = counts[v];
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false;
      this.scene.add(m);
      return m;
    });
    this.rockSlot = new Int32Array(Rk.n);
    const fill = new Array(10).fill(0);
    const tints = [new THREE.Color(1, 1, 1), new THREE.Color(0.85, 0.78, 0.72), new THREE.Color(1.05, 0.9, 0.8), new THREE.Color(0.7, 0.72, 0.78), new THREE.Color(0.95, 0.85, 0.95)];
    for (let i = 0; i < Rk.n; i++) {
      const v = this.rockGroup[i];
      this.rockSlot[i] = fill[v]++;
      const t = Rk.tint[i];
      _col.copy(tints[Math.floor(t * 5) % 5]).multiplyScalar(0.8 + 0.3 * ((t * 7.3) % 1));
      this.rockMeshes[v].setColorAt(this.rockSlot[i], _col);
    }
    for (const m of this.rockMeshes) if (m.instanceColor) m.instanceColor.needsUpdate = true;
    this._rockPhase = 0;
    this._updateRocks(true);
  }

  _updateRocks(all) {
    const Rk = this.layout.rocks, t = this.time;
    // tumble half of the rocks per frame (visual only)
    const start = all ? 0 : this._rockPhase, step = all ? 1 : 2;
    this._rockPhase ^= 1;
    for (let i = start; i < Rk.n; i += step) {
      const r4 = i * 4;
      _v1.set(Rk.spin[r4], Rk.spin[r4 + 1], Rk.spin[r4 + 2]);
      _q1.setFromAxisAngle(_v1, Rk.spin[r4 + 3] * t);
      _q2.set(Rk.rot[r4], Rk.rot[r4 + 1], Rk.rot[r4 + 2], Rk.rot[r4 + 3]).multiply(_q1);
      _m1.compose(_v2.set(Rk.x[i], Rk.y[i], Rk.z[i]), _q2, _s1.set(Rk.scale[i * 3], Rk.scale[i * 3 + 1], Rk.scale[i * 3 + 2]));
      this.rockMeshes[this.rockGroup[i]].setMatrixAt(this.rockSlot[i], _m1);
    }
    for (const m of this.rockMeshes) m.instanceMatrix.needsUpdate = true;
  }

  _buildCapital() {
    const C = this.layout.capital;
    const group = new THREE.Group();
    group.position.copy(this.layout.capPos);
    group.quaternion.copy(this.layout.capQ);
    const hull = new THREE.Mesh(C.hullGeo, new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.82, metalness: 0.35, envMapIntensity: 0.5 }));
    this.capGlowUniforms = { uTime: { value: 0 } };
    const glow = new THREE.Mesh(C.glowGeo, new THREE.ShaderMaterial({
      uniforms: this.capGlowUniforms,
      vertexShader: VS_HEAD + `attribute vec3 color; attribute float aFlick; uniform float uTime; varying vec3 vC;
        void main(){ vec4 w = modelMatrix * vec4(position, 1.0);
          float f = 0.65 + 0.35 * sin(uTime * 9.0 + w.x * 0.3) * sin(uTime * 5.3 + w.z * 0.2);
          vC = color * mix(1.0, f * 1.6, aFlick);
          gl_Position = projectionMatrix * viewMatrix * w; ${VS_TAIL} }`,
      fragmentShader: FS_HEAD + `varying vec3 vC; void main(){ gl_FragColor = vec4(vC, 1.0); ${FS_TAIL} }`,
    }));
    // nav + breach glow points
    const L = C.lights, n = L.length;
    const pos = new Float32Array(n * 3), col = new Float32Array(n * 3), prm = new Float32Array(n * 4);
    L.forEach((l, i) => { pos.set([l.p.x, l.p.y, l.p.z], i * 3); col.set(l.color, i * 3); prm.set([l.mode, l.phase, l.rate, l.size], i * 4); });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
    g.setAttribute('aPrm', new THREE.BufferAttribute(prm, 4));
    this.navUniforms = { uTime: { value: 0 }, uScale: { value: 800 }, uTex: { value: this.glowTex } };
    const nav = new THREE.Points(g, new THREE.ShaderMaterial({
      uniforms: this.navUniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: VS_HEAD + `uniform float uTime; uniform float uScale; attribute vec3 aColor; attribute vec4 aPrm; varying vec3 vC;
        void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); float d = max(-mv.z, 1.0);
          float k;
          if (aPrm.x < 0.5) { float f = fract(uTime * aPrm.z + aPrm.y); k = f < 0.08 ? 1.0 : (f > 0.16 && f < 0.22 ? 0.7 : 0.03); }
          else { k = 0.55 + 0.25 * sin(uTime * 7.0 + aPrm.y * 40.0) + 0.2 * sin(uTime * 13.0 + aPrm.y * 17.0); }
          vC = aColor * k;
          gl_PointSize = clamp(aPrm.w * uScale / d, 2.0, 400.0);
          gl_Position = projectionMatrix * mv; ${VS_TAIL} }`,
      fragmentShader: FS_HEAD + `uniform sampler2D uTex; varying vec3 vC;
        void main(){ float a = texture2D(uTex, gl_PointCoord).a; gl_FragColor = vec4(vC * a, a); ${FS_TAIL} }`,
    }));
    nav.frustumCulled = false; nav.renderOrder = 8;
    group.add(hull, glow, nav);
    this.scene.add(group);
    this.capital = group;
    this.breachWorld = C.breaches.map((b) => ({
      p: b.p.clone().applyQuaternion(this.layout.capQ).add(this.layout.capPos),
      n: b.n.clone().applyQuaternion(this.layout.capQ),
    }));
  }

  // ======================= PLANET ENVIRONMENT =======================
  _buildPlanetLights() {
    const sun = new THREE.DirectionalLight(0xffc48e, 2.7);
    sun.position.copy(this.sunDir).multiplyScalar(1000);
    const hemi = new THREE.HemisphereLight(0xb48ad8, 0x6a3424, 1.0);
    this.scene.add(sun, sun.target, hemi);
    this.sun = sun;
  }

  _buildPlanetSky() {
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uZenith: { value: srgbVec(0x2a1446) }, uMid: { value: srgbVec(0x8a4a86) }, uHorizon: { value: srgbVec(0xe8905a) },
        uFog: { value: this.fogColor }, uSunDir: { value: this.sunDir },
      },
      side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false,
      vertexShader: `varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform vec3 uZenith; uniform vec3 uMid; uniform vec3 uHorizon; uniform vec3 uFog; uniform vec3 uSunDir; varying vec3 vDir;
        void main(){ vec3 d = normalize(vDir); float h = max(d.y, 0.0);
          float s = max(dot(d, uSunDir), 0.0);
          vec3 hor = mix(uFog, uHorizon, pow(s, 3.0));
          vec3 col = mix(hor, uMid, smoothstep(0.0, 0.25, h));
          col = mix(col, uZenith, smoothstep(0.2, 0.85, h));
          col += vec3(1.0, 0.75, 0.45) * (pow(s, 8.0) * 0.25 + pow(s, 90.0) * 0.5);
          col = mix(col, vec3(1.0, 0.95, 0.85), smoothstep(0.9993, 0.9996, s));
          if (d.y < 0.0) col = uFog;
          gl_FragColor = vec4(min(col, vec3(1.0)), 1.0); }`,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(1000, 32, 16), mat);
    this.sky.renderOrder = -1000; this.sky.frustumCulled = false;
    this.skyGroup.add(this.sky);
    // two large moons (sky-attached, lit by the sun)
    const moonMat = (c1, c2, seed) => new THREE.ShaderMaterial({
      uniforms: { uSun: { value: this.sunDir }, uC1: { value: srgbVec(c1) }, uC2: { value: srgbVec(c2) }, uSeed: { value: seed }, uHaze: { value: this.fogColor }, uSkyTint: { value: srgbVec(0x7a3f78) } },
      depthWrite: false, depthTest: false, transparent: false,
      vertexShader: `varying vec3 vObj; varying vec3 vN; varying vec3 vW; void main(){ vObj = normalize(position); vN = normalize(mat3(modelMatrix) * normal);
        vW = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: GLSL_NOISE + `uniform vec3 uSun; uniform vec3 uC1; uniform vec3 uC2; uniform float uSeed; uniform vec3 uHaze; uniform vec3 uSkyTint; varying vec3 vObj; varying vec3 vN; varying vec3 vW;
        void main(){ vec3 N = normalize(vN); float n = fbm3(vObj * 4.0 + uSeed); float cr = fbm3(vObj * 11.0 + uSeed * 2.0);
          vec3 col = mix(uC1, uC2, smoothstep(0.3, 0.7, n) * 0.7) * (0.85 + 0.25 * smoothstep(0.4, 0.65, cr));
          float lit = smoothstep(-0.05, 0.35, dot(N, uSun));
          vec3 c = col * (0.02 + lit) + uSkyTint * 0.55;
          vec3 dir = normalize(vW - cameraPosition);
          float haze = 1.0 - smoothstep(0.02, 0.35, dir.y);
          c = mix(c, uHaze, haze * 0.75 + 0.05);
          gl_FragColor = vec4(c, 1.0); }`,
    });
    const m1 = new THREE.Mesh(new THREE.SphereGeometry(90, 48, 32), moonMat(0xc9b9a8, 0x8a7a72, 3.0));
    m1.position.set(0.55, 0.3, -0.78).normalize().multiplyScalar(700);
    const m2 = new THREE.Mesh(new THREE.SphereGeometry(42, 40, 24), moonMat(0x9fb8c0, 0x5f6f86, 9.0));
    m2.position.set(0.02, 0.45, -0.89).normalize().multiplyScalar(720);
    m1.renderOrder = m2.renderOrder = -999;
    m1.frustumCulled = m2.frustumCulled = false;
    this.skyGroup.add(m1, m2);
  }

  _buildTerrain() {
    const N = T_N, H = this.layout.heights;
    const pos = new Float32Array(N * N * 3), col = new Float32Array(N * N * 3);
    const C = (h) => new THREE.Color(h);
    const shore = C(0x4c5550), plains = C(0xb0703a), ochre = C(0xc9954a), rust = C(0x8c3c1e), rust2 = C(0x6a2c18),
      violet = C(0x5c4672), violet2 = C(0x7a5c8a), frost = C(0xd8c6dc), seabed = C(0x1e4a4c);
    const c = new THREE.Color(), tmp = new THREE.Color();
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const k = j * N + i, h = H[k];
      const x = -T_HALF + i * T_CELL, z = -T_HALF + j * T_CELL;
      pos[k * 3] = x; pos[k * 3 + 1] = h; pos[k * 3 + 2] = z;
      const hl = H[j * N + Math.max(i - 1, 0)], hr = H[j * N + Math.min(i + 1, N - 1)];
      const hd = H[Math.max(j - 1, 0) * N + i], hu = H[Math.min(j + 1, N - 1) * N + i];
      const dx = (hr - hl) / (2 * T_CELL), dz = (hu - hd) / (2 * T_CELL);
      const slope = 1 - 1 / Math.sqrt(1 + dx * dx + dz * dz);
      const n1 = vnoise(x * 0.0009, z * 0.0009), n2 = vnoise(x * 0.004 + 50, z * 0.004);
      if (h < 4) c.copy(shore).lerp(seabed, clamp01(-h / 50));
      else {
        c.copy(plains).lerp(ochre, smoothstep(0.3, 0.75, n1));
        c.lerp(rust, smoothstep(350, 900, h + n2 * 250) * 0.8);
        c.lerp(shore, 1 - smoothstep(4, 30, h));
        tmp.copy(violet).lerp(violet2, n2);
        c.lerp(tmp, clamp01(smoothstep(0.05, 0.15, slope) + smoothstep(1100, 1600, h) * 0.6));
        // strata banding on cliffs
        const band = 0.5 + 0.5 * Math.sin(h * 0.09 + n1 * 4);
        if (slope > 0.08) c.lerp(rust2, band * 0.35);
        c.lerp(frost, smoothstep(1700, 1950, h + (n1 - 0.5) * 260) * (1 - smoothstep(0.2, 0.35, slope)));
      }
      const jit = 0.9 + 0.18 * n2;
      col[k * 3] = c.r * jit; col[k * 3 + 1] = c.g * jit; col[k * 3 + 2] = c.b * jit;
    }
    const idx = new Uint32Array(T_SEG * T_SEG * 6);
    let o = 0;
    for (let j = 0; j < T_SEG; j++) for (let i = 0; i < T_SEG; i++) {
      const a = j * N + i, b = (j + 1) * N + i, cc = (j + 1) * N + i + 1, d = j * N + i + 1;
      idx[o++] = a; idx[o++] = b; idx[o++] = cc; idx[o++] = a; idx[o++] = cc; idx[o++] = d;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeVertexNormals(); geo.computeBoundingSphere();
    this.terrain = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true }));
    this.terrain.matrixAutoUpdate = false;
    this.scene.add(this.terrain);
  }

  _buildWater() {
    const g = new THREE.PlaneGeometry(400000, 400000, 1, 1);
    g.rotateX(-Math.PI / 2);
    this.water = new THREE.Mesh(g, new THREE.MeshPhongMaterial({ color: 0x1b8a86, emissive: 0x06302e, specular: 0xffc89a, shininess: 120, transparent: true, opacity: 0.86 }));
    this.scene.add(this.water);
  }

  // speed dust: line segments wrapped around the camera on the GPU
  _buildDust() {
    const N = this.map === 'space' ? 1400 : 500, box = 360, r = mulberry32(99);
    const pos = new Float32Array(N * 2 * 3), seedA = new Float32Array(N * 2 * 3), end = new Float32Array(N * 2);
    for (let i = 0; i < N; i++) {
      const x = r() * box, y = r() * box, z = r() * box;
      seedA.set([x, y, z, x, y, z], i * 6);
      end[i * 2] = 0; end[i * 2 + 1] = 1;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aSeed', new THREE.BufferAttribute(seedA, 3));
    g.setAttribute('aEnd', new THREE.BufferAttribute(end, 1));
    this.dustUniforms = {
      uCam: { value: new THREE.Vector3() }, uVel: { value: new THREE.Vector3() }, uBox: { value: box },
      uColor: { value: this.map === 'space' ? new THREE.Vector3(0.55, 0.6, 0.7) : new THREE.Vector3(0.75, 0.55, 0.45) }, uAlpha: { value: 0 },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.dustUniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: VS_HEAD + `attribute vec3 aSeed; attribute float aEnd; uniform vec3 uCam; uniform vec3 uVel; uniform float uBox; varying float vA;
        void main(){ vec3 p = mod(aSeed - uCam, uBox) - 0.5 * uBox; float d = length(p);
          vA = (1.0 - smoothstep(0.2 * uBox, 0.5 * uBox, d)) * smoothstep(4.0, 20.0, d) * (1.0 - aEnd);
          vec3 w = uCam + p - uVel * aEnd;
          gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0); ${VS_TAIL} }`,
      fragmentShader: FS_HEAD + `uniform vec3 uColor; uniform float uAlpha; varying float vA;
        void main(){ float a = vA * uAlpha; gl_FragColor = vec4(uColor * a, a); ${FS_TAIL} }`,
    });
    this.dust = new THREE.LineSegments(g, mat);
    this.dust.frustumCulled = false; this.dust.renderOrder = 9;
    this.scene.add(this.dust);
  }

  // ======================= EFFECT POOLS =======================
  _buildDebrisPool() {
    const g = prep(new THREE.DodecahedronGeometry(1, 0));
    const p = g.attributes.position.array, r = mulberry32(7);
    for (let i = 0; i < p.length; i += 3) { p[i] *= 0.6 + r() * 0.8; p[i + 1] *= 0.25 + r() * 0.3; p[i + 2] *= 0.8 + r() * 0.9; }
    g.computeVertexNormals();
    this.debrisMesh = new THREE.InstancedMesh(g, new THREE.MeshStandardMaterial({ color: 0x55585c, roughness: 0.6, metalness: 0.6, flatShading: true }), DEBRIS_CAP);
    this.debrisMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.debrisMesh.frustumCulled = false;
    _m1.makeScale(0, 0, 0);
    for (let i = 0; i < DEBRIS_CAP; i++) this.debrisMesh.setMatrixAt(i, _m1);
    this.scene.add(this.debrisMesh);
    this.debris = Array.from({ length: DEBRIS_CAP }, () => ({
      on: false, p: new THREE.Vector3(), v: new THREE.Vector3(), q: new THREE.Quaternion(), ax: new THREE.Vector3(1, 0, 0), w: 0, s: 1, life: 0, max: 1, hot: 0,
    }));
    this._debrisNext = 0; this._debrisDirty = false;
  }

  _buildShockwaves() {
    const geo = new THREE.PlaneGeometry(2, 2);
    this.rings = [];
    for (let i = 0; i < RING_POOL; i++) {
      const mat = new THREE.ShaderMaterial({
        uniforms: { uT: { value: 0 }, uI: { value: 0 } },
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
        vertexShader: VS_HEAD + `varying vec2 vUv; void main(){ vUv = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); ${VS_TAIL} }`,
        fragmentShader: FS_HEAD + `uniform float uT; uniform float uI; varying vec2 vUv;
          void main(){ float r = length(vUv); float w = 0.03 + 0.12 * uT;
            float ring = smoothstep(w, 0.0, abs(r - 0.82)) ; float inner = smoothstep(0.85, 0.0, r) * 0.25 * (1.0 - uT);
            vec3 c = mix(vec3(1.0, 0.8, 0.55), vec3(0.55, 0.3, 0.2), uT) * (ring * 0.8 + inner) * uI;
            gl_FragColor = vec4(c, 1.0); ${FS_TAIL} }`,
      });
      const m = new THREE.Mesh(geo, mat);
      m.visible = false; m.frustumCulled = false; m.renderOrder = 7;
      m.userData = { t: 1, max: 0.7, size: 50 };
      this.scene.add(m); this.rings.push(m);
    }
    this._ringNext = 0;
  }

  _buildShieldPool() {
    const geo = new THREE.SphereGeometry(1, 32, 20);
    this.shields = [];
    for (let i = 0; i < SHIELD_POOL; i++) {
      const mat = new THREE.ShaderMaterial({
        uniforms: { uColor: { value: new THREE.Vector3(0.35, 0.8, 1.0) }, uI: { value: 0 }, uHit: { value: new THREE.Vector3(0, 0, -1) }, uT: { value: 0 } },
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
        vertexShader: VS_HEAD + `varying vec3 vP; varying vec3 vN; varying vec3 vV;
          void main(){ vP = position; vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz);
            gl_Position = projectionMatrix * mv; ${VS_TAIL} }`,
        fragmentShader: FS_HEAD + `uniform vec3 uColor; uniform float uI; uniform vec3 uHit; uniform float uT; varying vec3 vP; varying vec3 vN; varying vec3 vV;
          void main(){ float fres = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.2);
            float dh = distance(normalize(vP), uHit);
            float hit = exp(-dh * dh * 6.0);
            float wave = smoothstep(0.12, 0.0, abs(dh - uT * 2.2)) * (1.0 - uT);
            vec3 q = normalize(vP) * 9.0;
            float hex = max(max(abs(fract(q.x + q.y * 0.5) - 0.5), abs(fract(q.y - q.z * 0.5) - 0.5)), abs(fract(q.z + q.x * 0.5) - 0.5));
            float grid = smoothstep(0.42, 0.5, hex);
            float a = uI * (fres * 0.55 + hit * (0.9 + grid * 0.8) + wave * 0.8 + grid * fres * 0.4);
            gl_FragColor = vec4(uColor * a, a); ${FS_TAIL} }`,
      });
      const m = new THREE.Mesh(geo, mat);
      m.visible = false; m.frustumCulled = false; m.renderOrder = 6;
      m.userData = { t: 9, h: null };
      this.scene.add(m); this.shields.push(m);
    }
  }

  // ======================= SHIPS =======================
  _findHandle(x) {
    if (!x) return null;
    for (const h of this.aircraft) if (h === x || h.fm === x) return h;
    return null;
  }

  addAircraft(ship, team) {
    const spec = ship.spec || {};
    team = team || ship.team || spec.team || 'blue';
    team = team === 'red' ? 'red' : 'blue';
    const type = SHIP_BUILDERS[spec.modelType] ? spec.modelType : (SHIP_BUILDERS[(spec.key || '').toLowerCase()] ? spec.key.toLowerCase() : 'lancer');
    const key = type + '|' + team;
    let G = this.geoCache.get(key);
    if (!G) { G = buildShipGeometry(type, team); this.geoCache.set(key, G); }
    const info = G.info, FX = TEAM_FX[team];
    const length = spec.length || 14;
    const scale = length / (info.maxZ - info.minZ);

    const group = new THREE.Group();
    const model = new THREE.Group();
    model.scale.setScalar(scale);
    group.add(model);
    model.add(new THREE.Mesh(G.hull, info.stealth ? this.mats.hullStealth : this.mats.hull));
    if (G.glass) model.add(new THREE.Mesh(G.glass, team === 'red' ? this.mats.glassRed : this.mats.glassBlue));
    if (G.lamps) model.add(new THREE.Mesh(G.lamps, this.mats.lamp));
    const glowMat = new THREE.MeshBasicMaterial({ color: FX.glow.clone(), toneMapped: false });
    if (G.glow) model.add(new THREE.Mesh(G.glow, glowMat));
    const outerMat = makeFlameMaterial(FX.flameOuter.clone()), innerMat = makeFlameMaterial(FX.flameInner.clone());
    const spriteMat = new THREE.SpriteMaterial({ map: this.glowTex, color: FX.glow.clone(), blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, fog: false, opacity: 0.8 });
    const flames = [];
    for (const n of info.nozzles) {
      const outer = new THREE.Mesh(this.flameGeo, outerMat), inner = new THREE.Mesh(this.flameGeo, innerMat);
      outer.position.copy(n.pos); inner.position.copy(n.pos);
      outer.renderOrder = inner.renderOrder = 5;
      const spr = new THREE.Sprite(spriteMat);
      spr.position.copy(n.pos); spr.position.z += n.r * 0.3; spr.renderOrder = 6;
      model.add(outer, inner, spr);
      flames.push({ outer, inner, spr, r: n.r, flat: n.flat });
    }
    if (type === 'warden' || spec.hasTurret) {
      const ring = new THREE.Mesh(this.turretRingGeo, this.mats.ring);
      ring.position.set(0, 0, 0.12 * length);
      group.add(ring);
    }
    group.position.copy(ship.position);
    group.quaternion.copy(ship.quaternion);
    this.scene.add(group);

    // engine trails from the two largest nozzles
    const big = info.nozzles.map((n, i) => [n.r, i]).sort((a, b) => b[0] - a[0]).slice(0, 2).map((x) => x[1]);
    const trails = big.map((i) => {
      const rb = new Ribbon(this.scene, this.mats.trail, 40, 0.03, 0.6, info.nozzles[i].r * scale * 1.6, 0.6);
      rb.r = FX.trail[0]; rb.g = FX.trail[1]; rb.b = FX.trail[2]; rb.nearFade = length * 1.4;
      return { rb, i };
    });
    const handle = {
      fm: ship, team, type, group, model, scale, info, flames, outerMat, innerMat, glowMat, spriteMat, trails,
      boost: 0, thr: 0, smokeAcc: 0, fireAcc: 0, sparkT: 0, length, wasAlive: true,
    };
    this.aircraft.push(handle);
    return handle;
  }

  removeAircraft(handleOrShip) {
    const h = this._findHandle(handleOrShip);
    if (!h) return;
    this.aircraft.splice(this.aircraft.indexOf(h), 1);
    this.scene.remove(h.group);
    h.outerMat.dispose(); h.innerMat.dispose(); h.glowMat.dispose(); h.spriteMat.dispose();
    for (const t of h.trails) t.rb.dispose();
    for (const s of this.shields) if (s.userData.h === h) { s.userData.h = null; s.visible = false; }
  }

  _local(h, local, out) {
    return out.copy(local).multiplyScalar(h.scale).applyQuaternion(h.fm.quaternion).add(h.fm.position);
  }

  shieldFlash(handleOrShip, hitPos) {
    const h = this._findHandle(handleOrShip);
    if (!h) return;
    let m = null;
    for (const s of this.shields) if (s.userData.h === h) { m = s; break; }
    if (!m) { m = this.shields[0]; for (const s of this.shields) if (s.userData.t > m.userData.t) m = s; }
    m.userData.h = h; m.userData.t = 0;
    const u = m.material.uniforms;
    u.uColor.value.copy(TEAM_FX[h.team].shield);
    const sx = Math.max(h.info.maxX * h.scale * 1.15, h.length * 0.35), sy = h.length * 0.3, sz = h.length * 0.62;
    m.scale.set(sx, sy, sz);
    if (hitPos) {
      _v1.copy(hitPos).sub(h.fm.position).applyQuaternion(_q1.copy(h.fm.quaternion).invert());
      _v1.set(_v1.x / sx, _v1.y / sy, _v1.z / sz);
      if (_v1.lengthSq() < 1e-6) _v1.set(0, 0, -1);
      u.uHit.value.copy(_v1.normalize());
      // a few blue-white sparks off the bubble
      _v2.copy(hitPos);
      const c = TEAM_FX[h.team].shield, hv = h.fm.velocity || _v4.set(0, 0, 0);
      for (let i = 0; i < 6; i++) {
        _v3.randomDirection().multiplyScalar(30 + Math.random() * 50);
        this.sparks.emit(_v2.x, _v2.y, _v2.z, _v3.x + hv.x, _v3.y + hv.y, _v3.z + hv.z, 0.25 + Math.random() * 0.2, c.x, c.y, c.z, 0.03, 0);
      }
    } else u.uHit.value.set(0, 0, -1);
    m.visible = true;
  }

  // ======================= EFFECTS =======================
  spawnExplosion(position, size = 1, _sub = false) {
    const s = Math.max(0.2, size);
    const F = this.fire, S = this.smoke, R = Math.random, G = this.gravity;
    const px = position.x, py = position.y, pz = position.z;
    // white-hot flash
    F.emit(px, py, pz, 0, 0, 0, 0.22, 25 * s, 95 * s, 1, 1, 0.95, 1, 0.75, 0.4, 1.4, 0, 0, 60);
    F.emit(px, py, pz, 0, 0, 0, 0.5, 40 * s, 120 * s, 0.9, 0.55, 0.3, 0.4, 0.1, 0.05, 0.6, 0, 0, 30);
    // fireball
    const nf = Math.round(34 * Math.min(2.2, s) + 8);
    for (let i = 0; i < nf; i++) {
      _v1.randomDirection().multiplyScalar((10 + R() * 30) * s);
      F.emit(px, py, pz, _v1.x, _v1.y, _v1.z, 0.6 + R() * 1.0, (6 + R() * 7) * s, (18 + R() * 16) * s,
        1, 0.82, 0.45, 0.75, 0.18, 0.04, 0.95, 2.4, -G * 0.3, 12);
    }
    // sparks
    const ns = Math.round(70 * Math.min(2, s) + 10);
    for (let i = 0; i < ns; i++) {
      _v1.randomDirection().multiplyScalar((90 + R() * 260) * Math.sqrt(s));
      this.sparks.emit(px, py, pz, _v1.x, _v1.y, _v1.z, 0.5 + R() * 1.1, 1, 0.85 + R() * 0.15, 0.55, 0.035, G);
      if (i % 4 === 0) F.emit(px, py, pz, _v1.x, _v1.y, _v1.z, 0.5 + R() * 0.6, 1.4 * s, 0.4 * s, 1, 0.9, 0.6, 1, 0.4, 0.1, 1, 1.6, G, 30);
    }
    // smoke
    const nsm = Math.round(20 * Math.min(2, s) + 6);
    for (let i = 0; i < nsm; i++) {
      _v1.randomDirection().multiplyScalar((6 + R() * 16) * s);
      const g = 0.1 + R() * 0.08;
      S.emit(px + _v1.x * 0.4, py + _v1.y * 0.4, pz + _v1.z * 0.4, _v1.x, _v1.y + (G ? 3 : 0), _v1.z, 3 + R() * 3.5,
        (9 + R() * 6) * s, (34 + R() * 22) * s, g, g * 0.95, g * 0.95, g + 0.16, g + 0.15, g + 0.17, 0.75, 1.0, G ? -2.5 : 0, 4);
    }
    // debris
    const nd = Math.round(5 + 4 * Math.min(2.5, s));
    for (let i = 0; i < nd; i++) {
      const d = this.debris[this._debrisNext]; this._debrisNext = (this._debrisNext + 1) % DEBRIS_CAP;
      d.on = true; d.p.copy(position);
      d.v.randomDirection().multiplyScalar((35 + R() * 90) * Math.sqrt(s));
      d.q.set(R() - 0.5, R() - 0.5, R() - 0.5, R() - 0.5).normalize();
      d.ax.randomDirection(); d.w = (R() * 2 - 1) * 9;
      d.s = (0.4 + R() * 1.1) * Math.min(2.5, s); d.life = 0; d.max = 1.8 + R() * 2.5; d.hot = R() < 0.6 ? 1 : 0;
    }
    // shockwave
    const ring = this.rings[this._ringNext]; this._ringNext = (this._ringNext + 1) % RING_POOL;
    ring.position.copy(position); ring.userData.t = 0; ring.userData.size = 70 * s; ring.userData.max = 0.55 + 0.15 * s; ring.visible = true;
    // light flash
    const L = this.flashLights[this._flashIdx]; this._flashIdx = (this._flashIdx + 1) % this.flashLights.length;
    L.position.copy(position); L.userData.t = 0; L.userData.s = s; L.distance = 900 * Math.sqrt(s);
    // delayed secondary bursts for big ones
    if (s >= 0.8 && !_sub) {
      const nb = s >= 1.6 ? 3 : 2;
      for (let k = 0; k < nb; k++) {
        const b = this.bursts.find((x) => x.t < 0);
        if (!b) break;
        b.t = 0.12 + k * 0.16 + R() * 0.1; b.s = s * (0.35 + R() * 0.2);
        b.p.copy(position).add(_v1.randomDirection().multiplyScalar(6 * s));
      }
    }
    // camera shake
    const d = this.camera.position.distanceTo(position);
    this._shake = Math.min(1.5, this._shake + s * 0.9 * clamp01(1 - d / (900 * Math.sqrt(s))));
  }

  spawnSparks(position, normal) {
    const R = Math.random, px = position.x, py = position.y, pz = position.z;
    for (let i = 0; i < 14; i++) {
      _v1.randomDirection();
      if (normal) { if (_v1.dot(normal) < 0) _v1.reflect(normal); _v1.addScaledVector(normal, 0.6).normalize(); }
      _v1.multiplyScalar(40 + R() * 120);
      this.sparks.emit(px, py, pz, _v1.x, _v1.y, _v1.z, 0.18 + R() * 0.35, 1, 0.8 + R() * 0.2, 0.45, 0.03, this.gravity);
    }
    this.fire.emit(px, py, pz, 0, 0, 0, 0.12, 2.5, 6, 1, 0.9, 0.7, 1, 0.5, 0.2, 1, 0, 0, 60);
    this.smoke.emit(px, py, pz, (R() - 0.5) * 4, (R() - 0.5) * 4, (R() - 0.5) * 4, 0.9, 1.5, 6, 0.3, 0.3, 0.3, 0.45, 0.45, 0.46, 0.4, 1, 0, 8);
  }

  spawnFlare(position) { this.spawnSparks(position); } // legacy no-op-ish

  // ======================= PER FRAME =======================
  update(dt) {
    dt = Math.min(Math.max(dt || 0, 0), 0.1);
    this._dt = dt;
    if (this.fleet) this.fleet.update(dt);
    this.time += dt;
    const now = this.time, R = Math.random, F = this.fire, S = this.smoke, G = this.gravity;

    for (const h of this.aircraft) {
      const fm = h.fm;
      h.group.position.copy(fm.position);
      h.group.quaternion.copy(fm.quaternion);
      const alive = fm.alive !== false;
      h.group.visible = alive && h.group.userData.hideCockpit !== true;
      if (alive && !h.wasAlive) for (const t of h.trails) t.rb.reset();
      h.wasAlive = alive;
      if (!alive) { for (const t of h.trails) t.rb.add(fm.position, 0, now); continue; }

      const thrT = clamp01(fm.throttle == null ? 0.6 : fm.throttle);
      h.thr += (thrT - h.thr) * (1 - Math.exp(-6 * dt));
      h.boost += ((fm.boost ? 1 : 0) - h.boost) * (1 - Math.exp(-7 * dt));
      const flick = 0.92 + 0.08 * Math.sin(now * 61 + h.scale * 7) + 0.05 * Math.sin(now * 97);
      const thr = h.thr, bo = h.boost;
      const len0 = 1.2 + 4.5 * thr, len1 = 11 * flick;
      for (const f of h.flames) {
        const len = f.r * (len0 + (len1 - len0) * bo);
        const rx = f.r * (0.8 + 0.15 * bo), ry = f.flat ? rx * Math.max(0.3, f.flat) : rx;
        f.outer.scale.set(rx, ry, len);
        f.inner.scale.set(rx * 0.55, ry * 0.55, len * 0.5);
        const ss = f.r * (1.7 + 1.4 * thr + 3.0 * bo) * flick;
        f.spr.scale.set(ss, ss, 1);
      }
      h.outerMat.uniforms.uIntensity.value = (0.35 + 0.55 * thr + 0.9 * bo) * flick;
      h.innerMat.uniforms.uIntensity.value = (0.4 + 0.5 * thr + 0.8 * bo) * flick;
      const gk = 0.35 + 0.7 * thr + 1.2 * bo;
      h.glowMat.color.copy(TEAM_FX[h.team].glow).multiplyScalar(gk);
      h.spriteMat.opacity = Math.min(1, 0.25 + 0.3 * thr + 0.5 * bo);

      for (const t of h.trails) {
        _v2.copy(h.info.nozzles[t.i].pos); _v2.z += 0.3;
        t.rb.maxAge = 0.35 + 0.6 * bo;
        t.rb.add(this._local(h, _v2, _v1), 0.15 + 0.25 * thr + 0.6 * bo, now);
      }

      // damage smoke / sparks / fire
      const hp = fm.health == null ? 100 : fm.health;
      if (hp < 50) {
        const dmg = clamp01((50 - hp) / 50);
        _v4.set((R() - 0.5) * h.info.maxX, (R() - 0.3) * 0.8, h.info.minZ * 0.2 + R() * h.info.maxZ * 0.8);
        this._local(h, _v4, _v3);
        const vx = fm.velocity ? fm.velocity.x : 0, vy = fm.velocity ? fm.velocity.y : 0, vz = fm.velocity ? fm.velocity.z : 0;
        h.smokeAcc += dt * (18 + 40 * dmg);
        const sz = h.length / 14;
        while (h.smokeAcc >= 1) {
          h.smokeAcc -= 1;
          const gc = 0.32 - 0.22 * dmg + R() * 0.05;
          S.emit(_v3.x, _v3.y, _v3.z, vx * 0.6 + (R() - 0.5) * 6, vy * 0.6 + (R() - 0.5) * 6, vz * 0.6 + (R() - 0.5) * 6,
            1.6 + R() * 1.6 + dmg * 1.5, 1.4 * sz, (7 + 8 * dmg) * sz, gc, gc, gc, gc + 0.18, gc + 0.18, gc + 0.2, 0.5 + 0.3 * dmg, 1.2, G ? -1.5 : 0, 8);
        }
        h.sparkT -= dt;
        if (h.sparkT <= 0) {
          h.sparkT = 0.15 + R() * (0.9 - 0.6 * dmg);
          for (let i = 0; i < 6; i++) {
            _v1.randomDirection().multiplyScalar(25 + R() * 50);
            this.sparks.emit(_v3.x, _v3.y, _v3.z, vx + _v1.x, vy + _v1.y, vz + _v1.z, 0.2 + R() * 0.3, 1, 0.75, 0.4, 0.02, G);
          }
        }
        if (hp < 25) {
          h.fireAcc += dt * 35;
          while (h.fireAcc >= 1) {
            h.fireAcc -= 1;
            F.emit(_v3.x, _v3.y, _v3.z, vx * 0.8 + (R() - 0.5) * 5, vy * 0.8 + (R() - 0.5) * 5, vz * 0.8 + (R() - 0.5) * 5,
              0.22 + R() * 0.25, 2 * sz, 5 * sz, 1, 0.75, 0.35, 0.9, 0.25, 0.05, 0.9, 1.5, 0, 20);
          }
        }
      }
    }

    // shields
    for (const m of this.shields) {
      const u = m.userData;
      if (!m.visible) continue;
      u.t += dt;
      const I = Math.exp(-u.t * 5.5) * 1.1;
      if (!u.h || I < 0.02 || u.h.fm.alive === false) { m.visible = false; u.h = null; continue; }
      m.position.copy(u.h.fm.position); m.quaternion.copy(u.h.fm.quaternion);
      m.material.uniforms.uI.value = I;
      m.material.uniforms.uT.value = Math.min(1, u.t * 2.2);
    }

    // delayed bursts
    for (const b of this.bursts) {
      if (b.t < 0) continue;
      b.t -= dt;
      if (b.t <= 0) { b.t = -1; this.spawnExplosion(b.p, b.s, true); }
    }

    // debris chunks
    let anyDebris = false;
    for (let i = 0; i < DEBRIS_CAP; i++) {
      const d = this.debris[i];
      if (!d.on) continue;
      d.life += dt;
      if (d.life >= d.max || (G && d.p.y < this.groundHeight(d.p.x, d.p.z))) {
        d.on = false; _m1.makeScale(0, 0, 0); this.debrisMesh.setMatrixAt(i, _m1); this._debrisDirty = true; continue;
      }
      anyDebris = true;
      d.v.multiplyScalar(Math.exp(-0.35 * dt)); d.v.y -= G * dt;
      d.p.addScaledVector(d.v, dt);
      _q1.setFromAxisAngle(d.ax, d.w * dt); d.q.multiply(_q1);
      const k = 1 - d.life / d.max;
      _m1.compose(d.p, d.q, _s1.setScalar(d.s));
      this.debrisMesh.setMatrixAt(i, _m1);
      if (R() < 0.7) S.emit(d.p.x, d.p.y, d.p.z, 0, G ? 0.5 : 0, 0, 0.9 + R(), 1.2 * d.s, 6 * d.s, 0.12, 0.12, 0.12, 0.32, 0.32, 0.34, 0.6 * k, 0.5, 0, 8);
      if (d.hot) F.emit(d.p.x, d.p.y, d.p.z, 0, 0, 0, 0.14, 2.2 * d.s * k + 0.6, 0.8, 1, 0.75, 0.35, 0.9, 0.3, 0.05, 0.9, 0, 0, 50);
    }
    if (anyDebris || this._debrisDirty) { this.debrisMesh.instanceMatrix.needsUpdate = true; this._debrisDirty = anyDebris; }

    // shockwave rings
    for (const m of this.rings) {
      if (!m.visible) continue;
      const u = m.userData;
      u.t += dt;
      const t = u.t / u.max;
      if (t >= 1) { m.visible = false; continue; }
      const e = 1 - Math.pow(1 - t, 3);
      m.scale.setScalar(u.size * (0.1 + e));
      m.material.uniforms.uT.value = t;
      m.material.uniforms.uI.value = (1 - t) * (1 - t) * 1.3;
    }
    // explosion flash lights
    for (const L of this.flashLights) {
      if (L.userData.t > 1) { L.intensity = 0; continue; }
      L.userData.t += dt;
      const k = Math.max(0, 1 - L.userData.t / 0.45);
      L.intensity = k * k * 60000 * (L.userData.s || 1);
    }

    // environment animation
    if (this.map === 'space') {
      this._updateRocks(false);
      this.capGlowUniforms.uTime.value = now;
      this.navUniforms.uTime.value = now;
      this.starUniforms.uTime.value = now;
      // embers drifting out of hull breaches when close
      const cp = this.camera.position;
      this._emberAcc += dt * 30;
      while (this._emberAcc >= 1) {
        this._emberAcc -= 1;
        const b = this.breachWorld[Math.floor(R() * this.breachWorld.length)];
        if (b.p.distanceToSquared(cp) > 3500 * 3500) continue;
        _v1.randomDirection().multiplyScalar(3).addScaledVector(b.n, 4 + R() * 6);
        F.emit(b.p.x + _v1.x, b.p.y + _v1.y, b.p.z + _v1.z, _v1.x, _v1.y, _v1.z, 1.2 + R() * 1.5, 3 + R() * 4, 1, 1, 0.6, 0.2, 0.8, 0.15, 0.03, 0.8, 0.2, 0, 10);
        if (R() < 0.3) S.emit(b.p.x, b.p.y, b.p.z, _v1.x * 1.5, _v1.y * 1.5, _v1.z * 1.5, 4 + R() * 3, 8, 30, 0.08, 0.08, 0.08, 0.18, 0.17, 0.18, 0.35, 0.1, 0, 4);
      }
    }

    F.update(dt);
    S.update(dt);
    this.sparks.update(dt);
  }

  updateCamera(ship, mode = 'chase', dt = 1 / 60) {
    const cam = this.camera, fm = ship;
    if (!fm) return;
    dt = Math.min(Math.max(dt || 0, 0), 0.1);
    const h = this._findHandle(fm);
    const L = (fm.spec && fm.spec.length) || 14;
    const snap = this._camMode !== mode || this._camFm !== fm;
    this._camMode = mode; this._camFm = fm;
    if (h) { h.group.userData.hideCockpit = mode === 'cockpit'; h.group.visible = fm.alive !== false && mode !== 'cockpit'; }

    const near = mode === 'cockpit' ? 0.15 : 0.5;
    const boostK = fm.boost ? 1 : 0;
    this._boostFov += (boostK - this._boostFov) * (1 - Math.exp(-4 * dt));
    const fov = this.baseFov + 9 * this._boostFov;
    if (cam.near !== near || Math.abs(cam.fov - fov) > 0.01) { cam.near = near; cam.fov = fov; cam.updateProjectionMatrix(); this._updatePointScale(); }

    if (mode === 'cockpit') {
      if (h) this._local(h, h.info.eye, cam.position);
      else cam.position.copy(_v1.set(0, 0.25 * L, -0.25 * L).applyQuaternion(fm.quaternion).add(fm.position));
      cam.quaternion.copy(fm.quaternion);
      cam.up.set(0, 1, 0).applyQuaternion(fm.quaternion);
      this._camQ.copy(fm.quaternion);
    } else if (mode === 'free') {
      if (snap) this._orbit = 0;
      this._orbit += dt * 0.18;
      const Rr = Math.max(40, L * 4);
      cam.position.set(fm.position.x + Math.cos(this._orbit) * Rr, fm.position.y + Rr * 0.3, fm.position.z + Math.sin(this._orbit) * Rr);
      if (this.map === 'planet') { const gh = this.groundHeight(cam.position.x, cam.position.z) + 5; if (cam.position.y < gh) cam.position.y = gh; }
      cam.up.set(0, 1, 0);
      cam.lookAt(fm.position);
    } else {
      if (snap) this._camQ.copy(fm.quaternion);
      else this._camQ.slerp(fm.quaternion, 1 - Math.exp(-6 * dt));
      const q = this._camQ;
      const back = 2.3 + 0.35 * this._boostFov;
      _v1.set(0, 0.36 * L, back * L).applyQuaternion(q);
      cam.position.copy(fm.position).add(_v1);
      if (this.map === 'planet') { const gh = this.groundHeight(cam.position.x, cam.position.z) + 3; if (cam.position.y < gh) cam.position.y = gh; }
      const up = _v2.set(0, 1, 0).applyQuaternion(q);
      const fwd = _v3.set(0, 0, -1).applyQuaternion(q);
      cam.up.copy(up);
      _v1.copy(fm.position).addScaledVector(fwd, 4 * L).addScaledVector(up, 0.22 * L);
      cam.lookAt(_v1);
    }
    // shake (explosions nearby + boost rumble)
    this._shake *= Math.exp(-3.2 * dt);
    const sh = this._shake * 0.9 + (mode !== 'free' ? this._boostFov * 0.04 : 0);
    if (sh > 0.002) {
      const t = this.time;
      _v1.set(Math.sin(t * 47.3) + Math.sin(t * 23.1), Math.sin(t * 39.7) + Math.cos(t * 29.3), 0).multiplyScalar(sh * 0.5);
      _v1.applyQuaternion(cam.quaternion);
      cam.position.add(_v1);
    }
  }

  render() {
    const cam = this.camera;
    cam.updateMatrixWorld();
    this.skyGroup.position.copy(cam.position);
    // camera velocity for dust streaks
    const dt = Math.max(this._dt, 1e-3);
    _v1.copy(cam.position).sub(this._camPrev).divideScalar(dt);
    if (_v1.lengthSq() > 4000 * 4000) _v1.set(0, 0, 0);
    this._camVel.lerp(_v1, 0.35);
    this._camPrev.copy(cam.position);
    const sp = this._camVel.length();
    const du = this.dustUniforms;
    du.uCam.value.copy(cam.position);
    du.uVel.value.copy(this._camVel).multiplyScalar(0.045);
    if (sp < 4) du.uVel.value.set(0, 0.15, 0);
    du.uAlpha.value = (this.map === 'space' ? 0.55 : 0.3) * clamp01(sp / 60);

    if (this.map === 'space') {
      this.sunCore.position.copy(cam.position).addScaledVector(this.sunDir, SUN_DIST);
      this.sunHalo.position.copy(cam.position).addScaledVector(this.sunDir, SUN_DIST * 1.01);
      this.sunRays.position.copy(this.sunCore.position);
      this.sunRays.material.rotation = this.time * 0.01;
      this._updateGhosts();
    }
    for (const m of this.rings) if (m.visible) m.quaternion.copy(cam.quaternion);
    for (const h of this.aircraft) for (const t of h.trails) t.rb.build(cam.position, this.time);
    this.renderer.render(this.scene, cam);
  }

  _updateGhosts() {
    const cam = this.camera;
    _v1.copy(this.sunDir).applyMatrix4(_m1.copy(cam.matrixWorldInverse).setPosition(0, 0, 0));
    let vis = _v1.z < 0;
    if (vis) {
      _v2.copy(cam.position).addScaledVector(this.sunDir, 1000).project(cam);
      vis = Math.abs(_v2.x) < 1.3 && Math.abs(_v2.y) < 1.3;
      // planet occlusion (ray-sphere)
      if (vis && this.planetMesh) {
        const c = this.planetMesh.position, R = 26000;
        _v3.copy(c).sub(cam.position);
        const tca = _v3.dot(this.sunDir);
        if (tca > 0 && _v3.lengthSq() - tca * tca < R * R) vis = false;
      }
    }
    const fade = vis ? clamp01(1.2 - Math.hypot(_v2.x, _v2.y) * 0.7) : 0;
    const tlist = [0.45, -0.25, -0.7, -1.1];
    for (let i = 0; i < this.ghosts.length; i++) {
      const g = this.ghosts[i];
      g.visible = fade > 0.01;
      if (!g.visible) continue;
      const t = tlist[i];
      _v3.set(_v2.x * t, _v2.y * t, 0.5).unproject(cam).sub(cam.position).normalize().multiplyScalar(10).add(cam.position);
      g.position.copy(_v3);
      g.scale.setScalar(10 * g.userData.s * 2.5);
      g.material.opacity = g.userData.op * fade;
    }
  }

  dispose() {
    window.removeEventListener('resize', this._onResize);
    for (const h of this.aircraft.slice()) this.removeAircraft(h);
    this.scene.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
    });
    if (this.nebulaRT) this.nebulaRT.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode) this.renderer.domElement.parentNode.removeChild(this.renderer.domElement);
  }
}

// Alias so code written against the old API (`new World(container)`) keeps working.
export { SpaceWorld as World };
export const __test = { buildShipGeometry, buildRockGeometry, buildCapitalShip, SHIP_BUILDERS, mulberry32 };

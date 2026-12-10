// groundworld.js — STARFALL: GROUND ASSAULT battlefield.
// An original sci-fi infantry arena (~680 x 680 m) on a rust/ochre alien world: two team bases, three lanes,
// five control points (A fuel depot, B comms array, C crash site, D sunken temple, E bunker line), lots of cover.
// All gameplay geometry (terrain, colliders, points, spawns) comes deterministically from the seed (GroundLayout,
// pure data / no DOM), and the visuals are built from the very same AABBs so collision matches what you see.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildSoldierMesh } from './soldier.js';
import { buildingMethods } from './groundbuild.js';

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
function vnoise(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz), b = hash2(ix + 1, iz), c = hash2(ix, iz + 1), d = hash2(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}
function fbm(x, z, oct) {
  let s = 0, a = 0.5, f = 1, n = 0;
  for (let i = 0; i < oct; i++) {
    s += a * (vnoise(x * f + i * 17.31, z * f - i * 9.73) * 2 - 1);
    n += a; a *= 0.5; f *= 2.03;
  }
  return s / n;
}
function ridged(x, z, oct) {
  let s = 0, a = 0.5, f = 1, n = 0;
  for (let i = 0; i < oct; i++) {
    let r = 1 - Math.abs(vnoise(x * f + i * 31.7, z * f + i * 5.13) * 2 - 1);
    r *= r; s += a * r; n += a; a *= 0.5; f *= 2.1;
  }
  return s / n;
}
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (a, b, v) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
const HALF = 400;                 // heightfield / broad-phase extent (±400 m)
const HSTEP = 2;                  // heightfield spacing (m)
const HN = (HALF * 2) / HSTEP + 1; // 401 samples per side
const CELL = 8;                   // collider grid cell (m)
const GN = (HALF * 2) / CELL;     // 100 cells per side
const ARENA = 336;                // playable bounds (±)
const STEP_H = 0.5;               // walkable step height (soldier.js steps up via groundY)
const FEET_EPS = 0.05;            // resolveCollision ignores boxes whose top is at/below the feet
const POINT_RADIUS = 12;
const BASE_Z = 300;

const TEAM_HEX = { blue: 0x44ccff, red: 0xff5533 };
const LAMP = { amber: 0xffa040, cyan: 0x55ddff, red: 0xff3a22, teal: 0x3affc8, white: 0xfff1d8, green: 0x9dff6a };

// ===========================================================================
// GroundLayout — pure gameplay data (no DOM / WebGL). Used by GroundWorld and headless tests.
// ===========================================================================
export class GroundLayout {
  constructor(seed = 7, opts = {}) {
    this.mode = opts.mode === 'siege' ? 'siege' : 'conquest';
    this.seed = seed >>> 0;
    this.rng = mulberry32((this.seed * 2654435761) ^ 0x9e3779b9);
    this.bounds = { minX: -ARENA, maxX: ARENA, minZ: -ARENA, maxZ: ARENA };
    this.pointRadius = POINT_RADIUS;
    this.boxes = [];     // { min, max, mat, collide, tint }
    this.lamps = [];     // { min, max, color, blink }
    this.decor = [];     // non-box decorative shapes { type, ... }
    this.colliders = []; // [{min, max}] (the colliding boxes)
    this._noiseOff = [this.rng() * 1000, this.rng() * 1000];
    this._initV3();
    this._defineZones();
    this._buildHeights();
    this._buildStructures();
    this._buildProps();
    this._buildGrid();
    this._buildNavGraph();
  }

  // ------------------------------------------------------------ terrain ----
  _rawH(x, z, noCut = false) {
    const [o1, o2] = this._noiseOff;
    let h = 1.3 * fbm(x * 0.009 + o1, z * 0.009 + o2, 4) + 0.3 * fbm(x * 0.05 + o2, z * 0.05 - o1, 3);
    const ax = Math.abs(x), az = Math.abs(z);
    // tall lane-separating ridges (x ≈ ±85, 17–24 m), open at the centre crossing and toward the bases.
    // A tunnel is cut through two of them (point-symmetric, z ≈ ±72) and roofed with rock slabs (see _tunnels).
    let ridge = Math.exp(-(((ax - 85) / 15) ** 2)) * smoothstep(20, 38, az) * (1 - smoothstep(122, 148, az))
      * (17 + 7 * (fbm(x * 0.03 + 11, z * 0.03 - 4, 2) + 0.5));
    if (!noCut) ridge *= 1 - this._tunnelCut(x, z);
    h += ridge;
    // outer rolling hills between the outer lanes and the rim (6–15 m)
    h += smoothstep(205, 240, ax) * (1 - smoothstep(318, 345, ax)) * (6 + 9 * (fbm(x * 0.012 + 3, z * 0.012 - 5, 3) + 0.5));
    // flat-topped mesas with long sloped ramps down to the outer lanes (sniper overlooks)
    h += this._mesa(x, z) + this._mesa(-x, -z);
    // centre trench lane between the points (sloped ends, steep walls) — keeps the middle lane readable but sunk
    h -= 7 * smoothstep(36, 54, az) * (1 - smoothstep(112, 132, az)) * (1 - smoothstep(8, 16, ax));
    const d = Math.max(ax, az);
    // dunes toward the rim
    h += smoothstep(255, 334, d) * (2.5 + 2.5 * (fbm(x * 0.02 + 7, z * 0.02 - 3, 3) + 1));
    // impassable cliffs around the border, flattening off to a plateau at the very edge
    const c = smoothstep(338, 370, d);
    h += c * c * (16 + 16 * ridged(x * 0.013 + o1, z * 0.013, 4) + 6 * fbm(x * 0.06, z * 0.06, 2));
    const e = smoothstep(384, 400, d);
    h = h * (1 - e) + 22 * e;
    return h;
  }
  /** 0..1 slot through the ridge for the tunnels at (-85, 72) and (85, -72). */
  _tunnelCut(x, z) {
    const s = x < 0 ? 1 : -1;
    if (z * s < 0) return 0;
    const dz = Math.abs(z - s * 72), dx = Math.abs(Math.abs(x) - 85);
    return (1 - smoothstep(3.2, 5.5, dz)) * (1 - smoothstep(30, 34, dx));
  }
  /** Mesa centred at (-250, 70): 15 m flat top, steep sides, two ramps (east to the lane, south). */
  _mesa(x, z) {
    const cx = -250, cz = 70, R = 30, H = 15;
    const dx = x - cx, dz = z - cz, d = Math.hypot(dx, dz);
    if (d > 110) return 0;
    let m = H * (1 - smoothstep(R, R + 10, d));
    const ramp = (along, lat) => (along < -4 || along > 52) ? 0 : H * (1 - smoothstep(0, 50, along)) * (1 - smoothstep(5, 9, Math.abs(lat)));
    m = Math.max(m, ramp(dx - R + 4, dz), ramp(-dz - R + 4, dx));
    return m;
  }

  _defineZones() {
    // control points (B..D mid lanes; A near blue (+Z) side, E near red (-Z) side)
    const P = [
      { id: 'A', name: 'FUEL DEPOT', x: 0, z: 170, r: 30 },
      { id: 'B', name: 'COMMS ARRAY', x: -170, z: 12, r: 30 },
      { id: 'C', name: 'CRASH SITE', x: 0, z: 0, r: 60 },
      { id: 'D', name: 'SUNKEN TEMPLE', x: 170, z: -12, r: 30 },
      { id: 'E', name: 'BUNKER LINE', x: 0, z: -170, r: 32 },
    ];
    this.zones = [];
    for (const p of P) {
      // the crash site is long and thin: flatten a rectangle so the centre trench can start close to it
      if (p.id === 'C') this.zones.push({ kind: 'rect', x: p.x, z: p.z, x0: -64, x1: 64, z0: -26, z1: 26, f: 16, level: this._rawH(p.x, p.z) });
      else this.zones.push({ kind: 'circle', x: p.x, z: p.z, r: p.r, f: 18, level: this._rawH(p.x, p.z) });
    }
    for (const s of [1, -1]) this.zones.push({ kind: 'rect', x0: -136, x1: 136, z0: s > 0 ? 252 : -342, z1: s > 0 ? 342 : -252, f: 22, level: this._rawH(0, s * BASE_Z) });
    // flat mesa tops
    for (const m of [1, -1]) this.zones.push({ kind: 'circle', x: -250 * m, z: 70 * m, r: 24, f: 8, level: this._rawH(-250 * m, 70 * m) });
    // v3: the outpost district between B and C, scattered hangars + flank bunkers (flat building pads)
    this._districtLevel = this._rawH(-116, 4);
    this.zones.push({ kind: 'rect', x0: -142, x1: -90, z0: -20, z1: 28, f: 10, level: this._districtLevel });
    this._hangarLevel = [this._rawH(-122, 128), this._rawH(122, -128)];
    this._bunkerLevel = [this._rawH(-214, -20), this._rawH(214, 20)];
    for (const m of [1, -1]) {
      this.zones.push({ kind: 'circle', x: -122 * m, z: 128 * m, r: 15, f: 8, level: this._hangarLevel[m > 0 ? 0 : 1] });
      this.zones.push({ kind: 'circle', x: -214 * m, z: -20 * m, r: 9, f: 6, level: this._bunkerLevel[m > 0 ? 0 : 1] });
    }
    this._pointDefs = P;
  }

  _flatH(x, z) {
    let h = this._rawH(x, z);
    for (const zn of this.zones) {
      let d;
      if (zn.kind === 'circle') d = Math.hypot(x - zn.x, z - zn.z) - zn.r;
      else {
        const dx = Math.max(zn.x0 - x, 0, x - zn.x1), dz = Math.max(zn.z0 - z, 0, z - zn.z1);
        d = Math.hypot(dx, dz);
      }
      const w = 1 - smoothstep(0, zn.f, d);
      if (w > 0) h += (zn.level - h) * w;
    }
    return h;
  }

  _buildHeights() {
    const H = new Float32Array(HN * HN);
    for (let j = 0; j < HN; j++) for (let i = 0; i < HN; i++) H[j * HN + i] = this._flatH(-HALF + i * HSTEP, -HALF + j * HSTEP);
    this.H = H;
    this.heightAt = this.heightAt.bind(this);
  }

  heightAt(x, z) {
    let fx = (x + HALF) / HSTEP, fz = (z + HALF) / HSTEP;
    if (fx < 0) fx = 0; else if (fx > HN - 1.0001) fx = HN - 1.0001;
    if (fz < 0) fz = 0; else if (fz > HN - 1.0001) fz = HN - 1.0001;
    const i = fx | 0, j = fz | 0, u = fx - i, v = fz - j, H = this.H, k = j * HN + i;
    const a = H[k], b = H[k + 1], c = H[k + HN], d = H[k + HN + 1];
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }

  terrainNormal(x, z, out = new THREE.Vector3()) {
    const e = 1.0;
    const dx = this.heightAt(x + e, z) - this.heightAt(x - e, z);
    const dz = this.heightAt(x, z + e) - this.heightAt(x, z - e);
    return out.set(-dx, 2 * e, -dz).normalize();
  }

  _minTerrain(x0, z0, x1, z1) {
    let m = Infinity;
    const nx = Math.max(1, Math.ceil((x1 - x0) / 2)), nz = Math.max(1, Math.ceil((z1 - z0) / 2));
    for (let a = 0; a <= nx; a++) for (let b = 0; b <= nz; b++) {
      const h = this.heightAt(x0 + (x1 - x0) * a / nx, z0 + (z1 - z0) * b / nz);
      if (h < m) m = h;
    }
    return m;
  }

  // --------------------------------------------------------- builder -------
  // A frame = origin + rotation (multiple of 90°) + base height. Local boxes are mapped exactly to world AABBs.
  _frame(ox, oz, rot = 0, baseY = null) {
    this.F = { ox, oz, rot: ((rot % 4) + 4) % 4, y: baseY == null ? this.heightAt(ox, oz) : baseY };
  }
  _tx(lx, lz) {
    const F = this.F;
    switch (F.rot) {
      case 1: return [F.ox - lz, F.oz + lx];
      case 2: return [F.ox - lx, F.oz - lz];
      case 3: return [F.ox + lz, F.oz - lx];
      default: return [F.ox + lx, F.oz + lz];
    }
  }
  _rect(lx, lz, sx, sz) {
    const [x, z] = this._tx(lx, lz);
    const odd = this.F.rot & 1;
    const w = odd ? sz : sx, d = odd ? sx : sz;
    return [x - w / 2, z - d / 2, x + w / 2, z + d / 2];
  }
  // Box: local center (lx,lz), size (sx,sz), bottom y0 (relative to frame base) and height sy.
  B(lx, lz, sx, sz, y0, sy, mat = 'concrete', collide = true, tint = null) {
    const [x0, z0, x1, z1] = this._rect(lx, lz, sx, sz);
    let bot = this.F.y + y0;
    const top = this.F.y + y0 + sy;
    if (y0 <= 0.001) bot = Math.min(bot, this._minTerrain(x0, z0, x1, z1) - 0.3); // sink ground boxes into terrain
    const b = { min: new THREE.Vector3(x0, bot, z0), max: new THREE.Vector3(x1, top, z1), mat, collide, tint };
    this.boxes.push(b);
    if (collide) this.colliders.push(b);
    return b;
  }
  // Emissive light strip (decorative, non-colliding, small)
  L(lx, lz, sx, sz, y0, sy, color, blink = 0) {
    const [x0, z0, x1, z1] = this._rect(lx, lz, sx, sz);
    this.lamps.push({ min: new THREE.Vector3(x0, this.F.y + y0, z0), max: new THREE.Vector3(x1, this.F.y + y0 + sy, z1), color, blink });
  }
  // Stepped ramp leaving a platform edge at local (ex,ez), going outward along (dx,dz) and DOWN to the base.
  stairs(ex, ez, dx, dz, width, topH, mat = 'concrete', y0 = 0, run = 0.55) {
    const n = Math.max(1, Math.ceil(topH / 0.3));
    for (let k = 0; k < n; k++) {
      const top = topH * (n - k) / n;
      const c = (k + 0.5) * run;
      const cx = ex + dx * c, cz = ez + dz * c;
      const sx = dx !== 0 ? run : width, sz = dz !== 0 ? run : width;
      this.B(cx, cz, sx, sz, y0, top, mat);
    }
    return n * run;
  }
  // Straight wall along local X (from x0 to x1 at z) with door gaps [[a,b],...]; doors get lintels above 2.6 m.
  wallX(x0, x1, z, thick, h, gaps, mat, y0 = 0) {
    let cur = x0;
    const gs = (gaps || []).slice().sort((a, b) => a[0] - b[0]);
    for (const [a, b] of gs) {
      if (a > cur) this.B((cur + a) / 2, z, a - cur, thick, y0, h, mat);
      if (h > 2.9) this.B((a + b) / 2, z, b - a, thick, y0 + 2.6, h - 2.6, mat);
      cur = b;
    }
    if (x1 > cur) this.B((cur + x1) / 2, z, x1 - cur, thick, y0, h, mat);
  }
  wallZ(z0, z1, x, thick, h, gaps, mat, y0 = 0) {
    let cur = z0;
    const gs = (gaps || []).slice().sort((a, b) => a[0] - b[0]);
    for (const [a, b] of gs) {
      if (a > cur) this.B(x, (cur + a) / 2, thick, a - cur, y0, h, mat);
      if (h > 2.9) this.B(x, (a + b) / 2, thick, b - a, y0 + 2.6, h - 2.6, mat);
      cur = b;
    }
    if (z1 > cur) this.B(x, (cur + z1) / 2, thick, z1 - cur, y0, h, mat);
  }
  _decor(d) {
    // decor in local frame coords -> world
    const [x, z] = this._tx(d.lx || 0, d.lz || 0);
    d.x = x; d.z = z; d.y = this.F.y + (d.ly || 0); d.rot = this.F.rot;
    this.decor.push(d);
  }

  // ------------------------------------------------------- structures ------
  _buildStructures() {
    const pts = this._pointDefs;
    this.controlPoints = pts.map((p) => {
      const zn = this.zones.find((z) => z.x === p.x && z.z === p.z);
      return { id: p.id, name: p.name, position: new THREE.Vector3(p.x, zn.level, p.z), radius: POINT_RADIUS };
    });
    const lv = (id) => this.controlPoints.find((c) => c.id === id).position.y;

    this._base('blue', 0, BASE_Z, 0, this.zones[5].level);
    this._base('red', 0, -BASE_Z, 2, this.zones[6].level);
    this._frame(0, 170, 0, lv('A')); this._fuelDepot();
    this._frame(-170, 12, 0, lv('B')); this._commsArray();
    this._frame(0, 0, 0, lv('C')); this._crashSite();
    this._frame(170, -12, 0, lv('D')); this._temple();
    this._frame(0, -170, 0, lv('E'));
    this._cluster = this.perchClusters.length; this.perchClusters.push({ id: this._cluster, name: 'BUNKER LINE', x: 0, z: -170, r: 24 });
    this._bunkers();
    this._cluster = -1;
    this._ridges();
    this._tunnels();
    for (const m of [1, -1]) {
      this._cluster = this.perchClusters.length; this.perchClusters.push({ id: this._cluster, name: 'RELAY TOWERS', x: -170 * m, z: 95 * m, r: 26 });
      this._frame(-170 * m, 95 * m, m > 0 ? 0 : 2, this._minTerrain(-170 * m - 26, 95 * m - 8, -170 * m + 26, 95 * m + 8)); this._towerPair(m > 0 ? 'TW' : 'TE');
      this._cluster = -1;
    }
    for (const m of [1, -1]) { this._frame(0, 92 * m, m > 0 ? 0 : 2, this.heightAt(22, 92 * m) - 0.36); this._trenchBridge(); }
    for (const m of [1, -1]) {
      this._cluster = this.perchClusters.length; this.perchClusters.push({ id: this._cluster, name: 'MESA NEST', x: -250 * m, z: 70 * m, r: 18 });
      this._frame(-250 * m, 70 * m, m > 0 ? 0 : 2, this.heightAt(-250 * m, 70 * m)); this._mesaNest();
      this._cluster = -1;
    }
    this._district(-116, 4);
    this._scattered();
    this._laneCover();
    this._scatterRocks();
  }

  _pedestal() {
    this.B(0, 0, 2.4, 2.4, 0, 0.35, 'darkmetal');
    this.L(0, 1.21, 1.6, 0.04, 0.12, 0.1, LAMP.white);
    this.L(0, -1.21, 1.6, 0.04, 0.12, 0.1, LAMP.white);
    this.L(1.21, 0, 0.04, 1.6, 0.12, 0.1, LAMP.white);
    this.L(-1.21, 0, 0.04, 1.6, 0.12, 0.1, LAMP.white);
  }
  _crates(lx, lz, n, s = 1.4, mat = 'crate') {
    const r = this.rng;
    const off = [[0, 0, 0], [s + 0.1, 0.15, 0], [0.4, -s - 0.1, 0], [s * 0.5, -0.4, s]];
    for (let i = 0; i < Math.min(n, 4); i++) {
      const o = off[i];
      this.B(lx + o[0] + (r() - 0.5) * 0.2, lz + o[1], s, s, o[2], s, mat, true, i % 2 ? 0x8a8f5a : null);
    }
  }
  _barrels(lx, lz, n) {
    for (let i = 0; i < n; i++) this.B(lx + (i % 2) * 1.0, lz + Math.floor(i / 2) * 1.0, 0.9, 0.9, 0, 1.2, 'barrel');
  }
  _lightPole(lx, lz, h, color) {
    this.B(lx, lz, 0.3, 0.3, 0, h, 'darkmetal');
    this.B(lx, lz, 0.9, 0.5, h, 0.3, 'darkmetal', false);
    this.L(lx, lz, 0.8, 0.4, h - 0.04, 0.05, color);
  }

  // ---- team base (authored for blue, local -Z faces the battlefield) ----
  _base(team, ox, oz, rot, level) {
    this._frame(ox, oz, rot, level);
    const tc = team === 'blue' ? LAMP.cyan : LAMP.red;
    const M = team === 'blue' ? 'metal' : 'darkmetal';
    // command building + annexes (backed against the cliffs)
    this.B(0, 24, 34, 12, 0, 8, M);
    this.B(0, 24, 26, 9, 8, 2.2, M);
    this.B(-23, 26, 12, 8, 0, 5, 'concrete');
    this.B(23, 26, 12, 8, 0, 5, 'concrete');
    this.L(0, 17.97, 30, 0.06, 6.2, 0.18, tc);
    this.L(0, 17.97, 4, 0.06, 0.2, 3.0, tc);
    this.L(-23, 21.97, 10, 0.06, 4.2, 0.12, tc); this.L(23, 21.97, 10, 0.06, 4.2, 0.12, tc);
    this._decor({ type: 'antenna', lx: 9, lz: 24, ly: 10.2, h: 9, color: tc });
    this._decor({ type: 'antenna', lx: -9, lz: 25, ly: 10.2, h: 6, color: tc });
    // front wall with three gates + baffles that shield the spawn plaza
    for (const [a, b] of [[-72, -38], [-26, -7], [7, 26], [38, 72]]) {
      this.B((a + b) / 2, -24, b - a, 1.2, 0, 3.4, 'concrete');
      this.L((a + b) / 2, -24.63, (b - a) - 1, 0.06, 2.9, 0.12, tc);
    }
    this.B(0, -15, 12, 1.2, 0, 3.4, 'concrete');
    this.B(-32, -15, 10, 1.2, 0, 3.4, 'concrete');
    this.B(32, -15, 10, 1.2, 0, 3.4, 'concrete');
    for (const s of [-1, 1]) {
      this.wallZ(-24, 14, s * 72, 1.2, 3.4, [[-10, -2]], 'concrete');
      // gate pylons
      this.B(s * 8.5, -25.4, 1.4, 1.4, 0, 5.5, M); this.L(s * 8.5, -26.13, 0.5, 0.06, 0.5, 4.5, tc);
      this.B(s * 39, -25.4, 1.4, 1.4, 0, 5.5, M); this.L(s * 39, -26.13, 0.5, 0.06, 0.5, 4.5, tc);
      // watchtowers
      this.B(s * 50, -13, 6, 6, 0, 3.6, 'concrete');
      this.B(s * 50, -15.7, 6, 0.6, 3.6, 1.1, 'concrete');
      this.B(s * 52.7, -12, 0.6, 4, 3.6, 1.1, 'concrete');
      this.stairs(s * 49, -10, 0, 1, 2.6, 3.6, 'metal');
      this.L(s * 50, -16.03, 5, 0.06, 4.45, 0.1, tc);
      this._lightPole(s * 66, 8, 9, LAMP.white);
      // crates around the plaza
      this._crates(s * 22, 6, 2);
      this.B(s * 14, -4, 3, 0.8, 0, 1.15, 'concrete');
    }
    // landing pad + parked cargo
    this.B(-48, 14, 16, 16, 0, 0.3, 'concrete');
    for (const [x, z, w, d] of [[-48, 6.1, 15, 0.05], [-48, 21.9, 15, 0.05], [-55.9, 14, 0.05, 15], [-40.1, 14, 0.05, 15]]) this.L(x, z, w, d, 0.3, 0.03, tc);
    this._decor({ type: 'padMark', lx: -48, lz: 14, ly: 0.31, r: 5, color: tc });
    this.B(48, 10, 6, 2.6, 0, 2.7, 'container', true, team === 'blue' ? 0x3d6a86 : 0x8a3020);
    this.B(48, 13.2, 6, 2.6, 0, 2.7, 'container', true, 0xa65a2a);
    this.B(48, 11.6, 6, 2.6, 2.7, 2.7, 'container', true, 0x6b7444);
    this.B(58, 12, 2.6, 6, 0, 2.7, 'container', true, 0x7a7a70);
    // spawn plaza markers
    for (let i = -4; i <= 4; i++) this.L(i * 6, 0, 1.6, 0.12, 0.0, 0.03 + (this.F.y - this.F.y), tc);
    const spawns = [];
    for (let i = 0; i < 10; i++) {
      const lx = -27 + i * 6, lz = i % 2 ? 4 : 1;
      const [x, z] = this._tx(lx, lz);
      spawns.push({ position: new THREE.Vector3(x, level, z), yaw: team === 'blue' ? 0 : Math.PI });
    }
    (this._spawns || (this._spawns = {}))[team] = spawns;
    // motor pool outside the front gate: hover tank + two skimmers
    const fy = team === 'blue' ? 0 : Math.PI;
    const pads = [];
    for (const [lx, lz, type] of [[-10, -38, 'BASTION'], [10, -38, 'BASTION'], [-25, -33, 'SKIMMER'], [25, -33, 'SKIMMER'], [-33, -40, 'SKIMMER'], [33, -40, 'SKIMMER']]) {
      const [x, z] = this._tx(lx, lz);
      pads.push({ type, team, x, z, y: this.heightAt(x, z), yaw: fy });
    }
    (this.pads || (this.pads = [])).push(...pads);
  }

  // ---- A: fuel depot ----
  _fuelDepot() {
    this._pedestal();
    for (const tz of [-7, 7]) {
      const x = -18;
      this.B(x, tz, 6.4, 6.4, 0, 0.6, 'concrete');
      this.B(x, tz, 5.4, 5.4, 0.6, 6.6, 'tank');
      this.B(x, tz, 5.6, 5.6, 2.2, 0.3, 'hazard', false);
      this.B(x, tz, 5.6, 5.6, 5.4, 0.3, 'darkmetal', false);
      this.B(x, tz, 3.2, 3.2, 7.2, 0.6, 'metal');
      this.L(x + 2.72, tz, 0.04, 0.5, 6.5, 0.25, LAMP.amber, 1);
    }
    this.B(-25, 0, 2, 4, 0, 1.6, 'metal');  // valve manifold between tanks
    this.L(-23.98, 0, 0.04, 2.5, 1.3, 0.1, LAMP.amber);
    // pump house with a walkable roof + parapets
    this.B(16, 0, 12, 9, 0, 2.7, 'metal');
    this.B(16, 4.2, 12, 0.6, 2.7, 1.0, 'metal');
    this.B(16, -4.2, 12, 0.6, 2.7, 1.0, 'metal');
    this.B(21.7, 0, 0.6, 7.8, 2.7, 1.0, 'metal');
    this.B(10.3, 2.85, 0.6, 2.1, 2.7, 1.0, 'metal');
    this.B(10.3, -2.85, 0.6, 2.1, 2.7, 1.0, 'metal');
    this.stairs(10, 0, -1, 0, 3.4, 2.7, 'metal');
    this.L(16, -4.53, 10, 0.06, 2.2, 0.12, LAMP.cyan);
    this.L(16, 4.53, 10, 0.06, 2.2, 0.12, LAMP.cyan);
    // overhead fuel duct (walk under, blocks shots)
    this.B(-3, -11.5, 26, 0.9, 2.5, 0.9, 'rust');
    for (const x of [-14, -5, 4]) this.B(x, -11.5, 0.4, 0.4, 0, 2.5, 'darkmetal');
    this.B(-15.5, -9, 0.9, 4.2, 2.5, 0.9, 'rust');
    // cover around the point
    this.B(-6, 4, 3, 0.7, 0, 1.1, 'concrete');
    this.B(6, -5, 3, 0.7, 0, 1.1, 'concrete');
    this.B(5.5, 6, 0.7, 3, 0, 1.1, 'concrete');
    this.B(-5.5, -6, 0.7, 3, 0, 1.1, 'concrete');
    this._barrels(-10, -2, 4);
    this._barrels(8, 9, 3);
    this.B(-2, 13.5, 6, 2.6, 0, 2.7, 'container', true, 0xa65a2a);
    this.B(5, -17, 6, 2.6, 0, 2.7, 'container', true, 0x3d5a6a);
    this._crates(-11, 13, 3);
    this._crates(13, -10, 2);
    this.B(26, 8, 3, 3, 0, 2.2, 'metal');
    this._lightPole(-9, 9, 8, LAMP.amber);
    this._lightPole(9, -9, 8, LAMP.amber);
  }

  // ---- B: comms array on a raised platform ----
  _commsArray() {
    this._pedestal();
    this.B(-11, 0, 12, 12, 0, 3.0, 'concrete');
    this.B(-5.3, 0, 0.6, 12, 3.0, 1.0, 'concrete');
    this.B(-16.7, 0, 0.6, 12, 3.0, 1.0, 'concrete');
    for (const s of [-1, 1]) {
      this.B(-15, s * 5.7, 3.4, 0.6, 3.0, 1.0, 'concrete');
      this.B(-7, s * 5.7, 3.4, 0.6, 3.0, 1.0, 'concrete');
      this.stairs(-11, s * 6, 0, s, 3.0, 3.0, 'metal');
      this.B(-14.5, s * 2.8, 1.2, 1.8, 3.0, 1.8, 'metal');
      this.L(-13.88, s * 2.8, 0.04, 1.2, 4.2, 0.2, LAMP.cyan, 1);
    }
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) this.B(-11 + sx * 1.6, sz * 1.6, 0.35, 0.35, 3.0, 19, 'darkmetal');
    this._decor({ type: 'lattice', lx: -11, lz: 0, ly: 3.0, h: 19, w: 3.2 });
    this._decor({ type: 'dish', lx: -11, lz: 0, ly: 18.5, r: 3.4, color: LAMP.red });
    this.L(-11, 0, 0.6, 0.6, 22.0, 0.6, LAMP.red, 2);
    this.L(-5.0, 0, 0.04, 10, 2.5, 0.12, LAMP.cyan);
    // generators + shack
    this.B(8, -7, 3.6, 2.2, 0, 2.2, 'metal'); this.L(8, -8.13, 2.8, 0.06, 1.6, 0.15, LAMP.cyan);
    this.B(-2, -12, 2.2, 3.6, 0, 2.0, 'metal');
    this.B(-3, 15, 5, 4, 0, 3.0, 'metal'); this.L(-3, 12.97, 1.2, 0.06, 0.1, 2.1, LAMP.cyan);
    this._decor({ type: 'antenna', lx: -4, lz: 15.5, ly: 3.0, h: 5, color: LAMP.red });
    this.B(9, 2, 0.7, 4, 0, 1.15, 'concrete');
    this.B(3, 9, 4, 0.7, 0, 1.15, 'concrete');
    this.B(4, -3, 0.7, 3, 0, 1.15, 'concrete');
    this._crates(7, 7, 2);
    this._crates(-21, 7, 3);
    this.B(12, -14, 0.3, 0.3, 0, 9, 'darkmetal'); this.L(12, -14, 0.4, 0.4, 9, 0.4, LAMP.red, 2);
    this.B(-22, -6, 3, 0.8, 0, 1.15, 'concrete');
    this._lightPole(14, 12, 8, LAMP.white);
  }

  // ---- C: crashed starship hull, broken in two; walk through the halves, point in the breach ----
  _crashSite() {
    this._pedestal();
    const W = 'hull', IN = 'darkmetal';
    // west (nose) half: x -46..-9
    this.B(-27.5, 0, 37, 13, 0, 0.35, IN);
    this.wallX(-46, -9, 6.05, 0.9, 7.0, [[-31, -27], [-17, -14]], W);
    this.wallX(-46, -9, -6.05, 0.9, 7.0, [[-36, -32], [-22, -19]], W);
    this.B(-35, 0, 22, 13, 7.0, 0.8, W);
    this.B(-14, 0, 10, 13, 7.0, 0.8, W);
    this.B(-8, 3.5, 2, 6, 7.0, 0.8, W); // torn roof overhang
    this.wallZ(-5.6, 5.6, -28.5, 0.6, 7.0, [[-1.3, 1.3]], IN);
    this.B(-49, 0, 6, 11.5, 0, 5.6, W);
    this.B(-53.5, 0, 3, 8, 0, 3.6, W);
    this.B(-56, 0, 2, 4.5, 0, 2.0, W);
    this.L(-52.0, 0, 0.04, 6, 4.2, 0.15, LAMP.amber);
    this.B(-38, -3.6, 2.2, 1.0, 0.35, 1.1, 'metal'); this.L(-38, -3.08, 1.6, 0.04, 1.1, 0.15, LAMP.cyan, 1);
    this.B(-20, 3.6, 1.2, 3, 0.35, 1.1, 'metal');
    this.B(-24, -3.5, 1.4, 1.4, 0.35, 1.4, 'crate');
    this.B(-42, 3.4, 1.4, 1.4, 0.35, 1.4, 'crate');
    this.L(-27.5, 5.58, 30, 0.04, 6.3, 0.1, LAMP.amber);
    for (const s of [-1, 1]) {
      // painted livery band + hull plating ridge (thin, non-colliding)
      this.B(-27.5, s * 6.52, 37, 0.04, 4.6, 0.9, 'paint', false);
      this.B(26.5, s * 6.52, 35, 0.04, 4.6, 0.9, 'paint', false);
      this.B(-49, s * 5.77, 6, 0.04, 3.6, 0.7, 'paint', false);
    }
    for (let x = -44; x <= 42; x += 6) if (x < -10 || x > 10) this.B(x, 0, 0.5, 13.3, 7.8, 0.12, 'darkmetal', false); // roof ribs
    this.L(-52.03, 0, 0.04, 4, 4.9, 0.35, 0x9adfff);   // cockpit glazing glow
    this.L(-55.03, 0, 0.04, 2.5, 2.6, 0.25, 0x9adfff);
    // east (engine) half: x 9..44 + engine block
    this.B(26.5, 0, 35, 13, 0, 0.35, IN);
    this.wallX(9, 44, 6.05, 0.9, 7.0, [[16, 19], [27, 31]], W);
    this.wallX(9, 44, -6.05, 0.9, 7.0, [[13, 16], [24, 28]], W);
    this.B(12, 0, 6, 13, 7.0, 0.8, W);
    this.B(32, 0, 24, 13, 7.0, 0.8, W);
    this.wallZ(-5.6, 5.6, 33.5, 0.6, 7.0, [[-1.3, 1.3]], IN);
    this.B(31, 0, 14, 0.8, 7.8, 5.0, W); // dorsal fin
    for (const s of [-1, 1]) {
      this.B(50, s * 3.6, 12, 5.4, 0, 6.6, 'metal');
      this.L(56.03, s * 3.6, 0.06, 3.2, 1.7, 3.2, 0xff6a20);
    }
    this.B(20, -3.5, 2.2, 1.0, 0.35, 1.1, 'metal'); this.L(20, -2.98, 1.6, 0.04, 1.1, 0.15, LAMP.cyan, 1);
    this.B(39, 3.5, 1.4, 1.4, 0.35, 1.4, 'crate');
    this.B(25, 3.6, 1.2, 2.6, 0.35, 1.1, 'metal');
    this.L(26.5, -5.58, 30, 0.04, 6.3, 0.1, LAMP.amber);
    // breach courtyard debris
    this.B(-3, -9.5, 5, 0.7, 0, 2.2, W);
    this.B(4, 9, 0.7, 4, 0, 1.3, W);
    this.B(5, -4, 1.4, 1.4, 0, 1.4, 'crate');
    this.B(-5.5, 4, 2.4, 1.2, 0, 1.0, 'metal');
    this.B(-2, 15, 6, 3, 0, 3.2, W);
    this.B(2, -15, 6, 3, 0, 3.2, W);
    this.B(-12, 16, 1.2, 4, 0, 1.2, IN);
    this.B(12, -16, 1.2, 4, 0, 1.2, IN);
    this._decor({ type: 'wreckPlate', lx: 7, lz: 1, ly: 0, s: 3 });
    this._decor({ type: 'wreckPlate', lx: -7, lz: -2, ly: 0, s: 2.4 });
    // scattered hull chunks along the outside
    for (const [x, z, w, d, h] of [[-30, 11, 3, 2, 1.3], [-18, -12, 2.4, 3.2, 1.6], [22, 12, 3.2, 2, 1.2], [34, -11, 2, 3, 1.5], [-44, -11, 4, 2, 1.1], [46, 12, 3, 2.5, 1.4]]) this.B(x, z, w, d, 0, h, W);
  }

  // ---- D: ruined temple courtyard ----
  _temple() {
    const S = 'stone', r = this.rng;
    const pick = () => { const v = r(); return v < 0.45 ? 4.6 : v < 0.65 ? 2.4 : v < 0.85 ? 1.2 : 0; };
    const sideWall = (axis, s) => {
      for (const [a, b] of [[-15.4, -2.6], [2.6, 15.4]]) {
        let cur = a;
        while (cur < b - 0.1) {
          const len = Math.min(b - cur, 3 + r() * 2.5);
          const h = pick();
          if (h > 0) {
            if (axis === 'x') this.B(cur + len / 2, s * 16.4, len, 1.2, 0, h, S);
            else this.B(s * 16.4, cur + len / 2, 1.2, len, 0, h, S);
            if (h > 4) {
              if (axis === 'x') this.L(cur + len / 2, s * 15.77, len * 0.6, 0.04, 3.2, 0.12, LAMP.teal);
              else this.L(s * 15.77, cur + len / 2, 0.04, len * 0.6, 3.2, 0.12, LAMP.teal);
            }
          }
          cur += len;
        }
      }
    };
    sideWall('x', 1); sideWall('x', -1); sideWall('z', 1); sideWall('z', -1);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      this.B(sx * 16.4, sz * 16.4, 3.4, 3.4, 0, 7.5, S);
      this.B(sx * 16.4, sz * 16.4, 4.0, 4.0, 7.5, 0.6, S);
      this.L(sx * 16.4 - sx * 1.72, sz * 16.4, 0.04, 1.6, 5.6, 0.5, LAMP.teal);
    }
    // gate frames
    for (const [x, z, w, d] of [[0, 16.4, 5.2, 1.4], [0, -16.4, 5.2, 1.4], [16.4, 0, 1.4, 5.2], [-16.4, 0, 1.4, 5.2]]) {
      const ax = w > d;
      this.B(x + (ax ? -2.9 : 0), z + (ax ? 0 : -2.9), ax ? 0.6 : 1.4, ax ? 1.4 : 0.6, 0, 5.4, S);
      this.B(x + (ax ? 2.9 : 0), z + (ax ? 0 : 2.9), ax ? 0.6 : 1.4, ax ? 1.4 : 0.6, 0, 5.4, S);
    }
    // colonnade
    const ring = [[9, 0], [6.4, 6.4], [0, 9], [-6.4, 6.4], [-9, 0], [-6.4, -6.4], [0, -9], [6.4, -6.4]];
    const ph = [5.5, 5.5, 3.2, 5.5, 2.0, 5.5, 4.0, 1.4];
    ring.forEach(([x, z], i) => {
      this.B(x, z, 1.1, 1.1, 0, ph[i], S);
      if (ph[i] > 5) { this.B(x, z, 1.5, 1.5, ph[i], 0.4, S); this.L(x + 0.56, z, 0.04, 0.5, 2.0, 1.2, LAMP.teal); }
    });
    this.B(-11.5, 4, 1.1, 5, 0, 1.1, S);
    this.B(11, -3.5, 5, 1.1, 0, 1.1, S);
    this.B(4, 12, 2.5, 1.6, 0, 1.0, S);
    this.B(-4, -12.5, 1.6, 2.5, 0, 1.0, S);
    // stepped dais (the point)
    this.B(0, 0, 10, 10, 0, 0.45, S);
    this.B(0, 0, 7, 7, 0.45, 0.45, S);
    this.B(0, 0, 4, 4, 0.9, 0.45, S);
    for (const [x, z, w, d] of [[0, 3.52, 6, 0.04], [0, -3.52, 6, 0.04], [3.52, 0, 0.04, 6], [-3.52, 0, 0.04, 6]]) this.L(x, z, w, d, 0.6, 0.12, LAMP.teal);
    // braziers + rubble outside
    for (const [x, z] of [[-22, 6], [22, -6], [6, 22], [-6, -22]]) { this.B(x, z, 1.1, 1.1, 0, 1.3, S); this.L(x, z, 0.7, 0.7, 1.3, 0.12, 0xff7a2a, 3); }
    for (const [x, z, w, d, h] of [[-24, -10, 3, 2, 1.1], [25, 11, 2.2, 3, 1.4], [-10, 24, 3.4, 1.4, 0.9], [11, -25, 1.6, 3, 1.2]]) this.B(x, z, w, d, 0, h, S);
    this._decor({ type: 'statue', lx: 0, lz: -27, ly: 0 });
    this.B(0, -27, 3, 3, 0, 1.5, S);
  }

  // ---- E: bunker line ----
  _bunker(cx, cz, rot, tag = null) {
    const save = this.F;
    const [wx, wz] = this._tx(cx, cz);
    this._frame(wx, wz, (save.rot + rot) % 4, save.y);
    const C = 'concrete';
    // long walls with door + slit windows
    for (const s of [-1, 1]) {
      const z = s * 3.6, door = s > 0 ? [-1.2, 1.2] : [3, 5.4];
      const pieces = s > 0 ? [[-6, -5, 1], [-5, -2.2, 0], [-2.2, -1.2, 1], [1.2, 2.2, 1], [2.2, 5, 0], [5, 6, 1]]
        : [[-6, -5, 1], [-5, -1, 0], [-1, 3, 1], [5.4, 6, 1]];
      for (const [a, b, full] of pieces) {
        if (full) this.B((a + b) / 2, z, b - a, 0.8, 0, 3.0, C);
        else { this.B((a + b) / 2, z, b - a, 0.8, 0, 1.25, C); this.B((a + b) / 2, z, b - a, 0.8, 1.85, 1.15, C); }
      }
      this.B((door[0] + door[1]) / 2, z, door[1] - door[0], 0.8, 2.3, 0.7, C);
    }
    this.wallZ(-3.2, 3.2, -5.6, 0.8, 3.0, [], C);
    this.wallZ(-3.2, 3.2, 5.6, 0.8, 3.0, [[-1.1, 1.1]], C);
    this.B(0, 0, 12, 8, 3.0, 0.4, C);            // roof (walkable)
    this.B(0, 3.75, 12, 0.5, 3.4, 0.9, C);       // roof parapets
    this.B(0, -3.75, 12, 0.5, 3.4, 0.9, C);
    this.B(5.75, 0, 0.5, 7, 3.4, 0.9, C);
    this.stairs(-6, 0, -1, 0, 2.6, 3.4, 'metal');
    this.B(-3.5, 1.6, 1.2, 1.2, 0, 1.2, 'crate');
    this.B(2.5, -1.8, 2, 1, 0, 1.0, 'metal');
    this.L(0, 3.18, 3, 0.04, 2.6, 0.1, LAMP.amber, 1);
    this.L(0, -3.18, 3, 0.04, 2.6, 0.1, LAMP.amber);
    this.L(0, 4.01, 1.6, 0.04, 2.45, 0.1, LAMP.red);
    if (tag) this._bunkerNodes(tag);
    this.F = save;
  }
  _bunkers() {
    this._pedestal();
    this._bunker(-15, -3, 0, 'BKE1');
    this._bunker(15, 3, 2, 'BKE2');
    const SB = 'sandbag';
    this.B(-4, 8, 6, 0.9, 0, 1.0, SB);
    this.B(4.5, 10.5, 5, 0.9, 0, 1.0, SB);
    this.B(3, -9, 6, 0.9, 0, 1.0, SB);
    this.B(-5, -11.5, 5, 0.9, 0, 1.0, SB);
    this.B(-9, 2.5, 0.9, 4, 0, 1.0, SB);
    this.B(9, -2.5, 0.9, 4, 0, 1.0, SB);
    for (const [x, z] of [[-6, -18], [1, -21], [8, -17], [-8, 18], [-1, 21], [6, 17], [24, -12], [-24, 12]]) {
      this.B(x, z, 2.2, 0.45, 0, 0.45, 'rust');
      this.B(x, z, 0.45, 2.2, 0.45, 0.45, 'rust');
      this.B(x, z, 0.45, 0.45, 0, 1.4, 'rust');
    }
    this._crates(-2, 14, 2);
    this._crates(2, -15, 2);
    this._lightPole(-9, -8, 8, LAMP.white);
    this._lightPole(9, 8, 8, LAMP.white);
    this.B(26, -6, 3, 3, 0, 2.6, 'metal'); this.L(24.48, -6, 0.04, 2, 2.0, 0.12, LAMP.red, 1);
    this.B(-26, 6, 3, 3, 0, 2.6, 'metal'); this.L(-24.48, 6, 0.04, 2, 2.0, 0.12, LAMP.red, 1);
  }

  // ---- tunnels: a slot cut through the ridge (terrain) roofed with stepped rock slabs ----
  _tunnels() {
    for (const s of [1, -1]) {
      const zc = 72 * s;
      for (let ax = 54; ax <= 116; ax += 3) {
        const x = -ax * s;
        const top = this._rawH(x, zc, true);
        const floor = this.heightAt(x, zc);
        if (top - floor < 5.6) continue;          // open entrances where the ridge is low
        const b = { min: new THREE.Vector3(x - 1.55, floor + 4.3, zc - 6), max: new THREE.Vector3(x + 1.55, top + 0.3, zc + 6), mat: 'rock', collide: true, tint: null };
        this.boxes.push(b); this.colliders.push(b);
      }
      // amber guide lights inside
      for (let ax = 70; ax <= 100; ax += 10) { const x = -ax * s, f = this.heightAt(x, zc); this.lamps.push({ min: new THREE.Vector3(x - 0.3, f + 3.6, zc - 3.3), max: new THREE.Vector3(x + 0.3, f + 3.75, zc - 3.1), color: LAMP.amber, blink: 0 }); }
    }
  }

  // ---- multi-level relay towers flanking the outer lane, joined by a sky-bridge over the lane ----
  _relayTower(lx, rot) {
    const save = this.F;
    const [wx, wz] = this._tx(lx, 0);
    this._frame(wx, wz, (save.rot + rot) % 4, save.y);
    const C = 'concrete', M = 'metal';
    // ground floor: 10x10 room, doors on two sides
    this.wallX(-5, 5, 4.7, 0.6, 4.0, [[-1.3, 1.3]], C);
    this.wallX(-5, 5, -4.7, 0.6, 4.0, [[0.8, 3.2]], C);
    this.wallZ(-4.4, 4.4, 4.7, 0.6, 4.0, [], C);
    this.wallZ(-4.4, 4.4, -4.7, 0.6, 4.0, [[-1.3, 1.3]], C);
    this.B(0, 0, 10, 10, 4.0, 0.4, C);                                   // terrace slab (top 4.4)
    // terrace parapets with gaps for the stairs
    this.B(0, 4.75, 10, 0.5, 4.4, 0.9, C);
    this.B(2.0, -4.75, 6, 0.5, 4.4, 0.9, C);
    this.B(4.75, 0, 0.5, 9, 4.4, 0.9, C);
    this.B(-4.75, 3.1, 0.5, 3.8, 4.4, 0.9, C);
    // outside stairs: ground -> terrace (west side, south end)
    this.stairs(-5, -3.1, -1, 0, 2.2, 4.4, M, 0, 0.42);
    // upper room 5.4 x 4.4 on the terrace (door faces south)
    this.wallZ(-2.2, 2.2, -1.0, 0.4, 3.2, [], C, 4.4);
    this.wallZ(-2.2, 2.2, 4.4, 0.4, 3.2, [], C, 4.4);
    this.wallX(-1.0, 4.4, 2.2, 0.4, 3.2, [], C, 4.4);
    this.wallX(-1.0, 4.4, -2.2, 0.4, 3.2, [[0.6, 2.4]], C, 4.4);
    this.B(1.7, 0, 5.8, 4.8, 7.6, 0.4, M);                               // roof (top 8.0)
    // terrace -> roof stairs (west of the upper room)
    this.stairs(-1.2, 0, -1, 0, 1.8, 3.6, M, 4.4, 0.33);
    this.L(4.62, 0, 0.04, 3, 6.2, 0.15, LAMP.cyan);
    this._decor({ type: 'antenna', lx: 3.5, lz: 1.8, ly: 8.0, h: 6, color: LAMP.red });
    if (this._towerTag) this._towerNodes(this._towerTag + (lx < 0 ? 'a' : 'b'));
    this.F = save;
  }
  _towerPair(tag) {
    this._towerTag = tag;
    this._relayTower(-16, 0);
    this._relayTower(16, 2);
    this._towerTag = null;
    if (tag) for (let x = -10.5; x <= 10.6; x += 3) this._node(x, 8.0, 0, 'bridge', { bld: tag + 'br', perch: [0, x < 0 ? -1 : 1], perchKind: 'bridge' });
    // sky-bridge between the two roofs (deck top 8.0 above the frame base) + rails
    this.B(0, 0, 24, 2.2, 7.7, 0.3, 'metal');
    this.B(0, 1.15, 24, 0.12, 8.0, 0.95, 'darkmetal');
    this.B(0, -1.15, 24, 0.12, 8.0, 0.95, 'darkmetal');
    this.L(0, 1.22, 20, 0.04, 8.6, 0.06, LAMP.amber);
    this.L(0, -1.22, 20, 0.04, 8.6, 0.06, LAMP.amber);
  }
  // ---- footbridge across the centre trench ----
  _trenchBridge() {
    this.B(0, 0, 34, 2.6, 0.01, 0.35, 'rust');
    this.B(0, 1.3, 34, 0.1, 0.36, 1.0, 'darkmetal');
    this.B(0, -1.3, 34, 0.1, 0.36, 1.0, 'darkmetal');
    for (const x of [-5, 5]) this.B(x, 0, 0.6, 0.6, -7.5, 7.5, 'darkmetal');   // pylons down to the trench floor
    this.L(0, 1.36, 28, 0.04, 1.3, 0.06, LAMP.amber, 1);
  }
  // ---- sandbag sniper nest on top of each mesa ----
  _mesaNest() {
    const SB = 'sandbag';
    this.B(8, -6, 6, 0.9, 0, 1.0, SB); this.B(11, -2, 0.9, 6, 0, 1.0, SB);
    this.B(-6, 8, 6, 0.9, 0, 1.0, SB); this.B(-2, 11, 0.9, 5, 0, 1.0, SB);
    this.B(0, 0, 3, 3, 0, 2.2, 'metal'); this.L(1.52, 0, 0.04, 1.6, 1.6, 0.12, LAMP.amber, 1);
    this._decor({ type: 'antenna', lx: 0, lz: 0, ly: 2.2, h: 5, color: LAMP.amber });
    // sniper perches behind the sandbags (reachable over the mesa ramps on foot)
    this._node(8, 0, -4.8, 'nest', { bld: null, perch: [0, -1], perchKind: 'nest' });
    this._node(9.8, 0, -2, 'nest', { bld: null, perch: [1, 0], perchKind: 'nest' });
    this._node(-6, 0, 6.8, 'nest', { bld: null, perch: [0, 1], perchKind: 'nest' });
    this._node(-0.8, 0, 11, 'nest', { bld: null, perch: [1, 0], perchKind: 'nest' });
  }

  // ---- rocky ridges separating lanes (sightline breakers) — authored for x=-85, mirrored ----
  _place(spec, fn) {
    // build once at (x,z,rot) and once point-reflected (fair, symmetric layout)
    for (const m of [1, -1]) {
      const x = spec.x * m, z = spec.z * m, rot = (spec.rot + (m < 0 ? 2 : 0)) % 4;
      const fp = spec.fp || 6;
      this._frame(x, z, rot, this._minTerrain(x - fp, z - fp, x + fp, z + fp));
      fn.call(this, spec);
    }
  }
  _rockStack(sp) {
    const r = mulberry32(sp.seed);
    let w = sp.w, d = sp.d, y = 0, lx = 0, lz = 0;
    const tiers = sp.tiers;
    for (let t = 0; t < tiers; t++) {
      const h = sp.h / tiers * (0.8 + r() * 0.4);
      this.B(lx, lz, w, d, y, h + (t === 0 ? 0.6 : 0), 'rock', true, null);
      y += h + (t === 0 ? 0.6 : 0);
      w *= 0.6 + r() * 0.25; d *= 0.6 + r() * 0.25;
      lx += (r() - 0.5) * 0.25 * sp.w; lz += (r() - 0.5) * 0.25 * sp.d;
    }
    if (sp.side) this.B(sp.w * 0.5 + 1, (r() - 0.5) * sp.d * 0.5, 2.2, 2.6, 0, 1.1 + r() * 0.5, 'rock');
  }
  _ridges() {
    const segs = [[25, 65], [78, 120], [-120, -82], [-68, -15]];
    for (const [a, b] of segs) {
      let z = a;
      while (z < b - 3) {
        const len = 6 + this.rng() * 5;
        const sp = { x: -85 + (this.rng() - 0.5) * 6, z: z + len / 2, rot: 0, w: 5 + this.rng() * 4, d: len, h: 4 + this.rng() * 6, tiers: 2 + (this.rng() * 2 | 0), seed: (this.rng() * 1e9) | 0, side: this.rng() < 0.4, fp: 5 };
        this._place(sp, this._rockStack);
        z += len - 0.5;
      }
    }
  }

  // ---- lane cover ----
  _coverPiece(sp) {
    const r = mulberry32(sp.seed);
    switch (sp.type) {
      case 'low': this.B(0, 0, sp.len, 0.8, 0, 1.15, 'concrete'); if (r() < 0.5) this.B(sp.len / 2 + 0.4, 0.9, 0.8, 2.6, 0, 1.15, 'concrete'); break;
      case 'tall': this.B(0, 0, sp.len, 1.0, 0, 3.2, 'concrete'); this.B(-sp.len / 2 - 1.2, -1.0, 2.6, 0.8, 0, 1.15, 'concrete'); this.L(0, -0.53, sp.len * 0.7, 0.04, 2.6, 0.1, LAMP.amber); break;
      case 'crates': this._crates(0, 0, 2 + (r() * 3 | 0)); break;
      case 'barricade': this.B(0, 0, 3.4, 0.5, 0, 1.2, 'rust'); this.B(2.4, 1.6, 0.5, 3.0, 0, 1.2, 'rust'); this.B(-2.6, 2.4, 3.0, 0.5, 0, 1.2, 'rust'); break;
      case 'wreck': {
        this.B(0, 0, 2.8, 6, 0, 1.6, 'rust');
        this.B(0, -1.4, 2.4, 2.2, 1.6, 1.0, 'darkmetal');
        this.B(0, 2.2, 3.2, 1.2, 0, 0.9, 'rust');
        this.L(0, -2.51, 1.8, 0.04, 2.0, 0.1, LAMP.amber, 3);
        break;
      }
      case 'container': this.B(0, 0, 6, 2.6, 0, 2.7, 'container', true, [0xa65a2a, 0x3d5a6a, 0x6b7444, 0x7a2a22][r() * 4 | 0]); this.B(3.8, 1.5, 1.4, 1.4, 0, 1.4, 'crate'); break;
      case 'rocks': this._rockStack({ w: 3 + r() * 2, d: 2.5 + r() * 2, h: 1.6 + r() * 2.5, tiers: 2, seed: sp.seed + 1, side: false }); break;
      case 'pillar': this.B(0, 0, 1.4, 1.4, 0, 2.5 + r() * 2, 'stone'); this.B(1.8, 0.6, 3.4, 1.0, 0, 1.0, 'stone'); break;
      default: break;
    }
  }
  _laneCover() {
    const types = ['low', 'low', 'tall', 'crates', 'barricade', 'wreck', 'container', 'rocks', 'pillar', 'low', 'tall'];
    const avoid = [[0, 170, 30], [-170, 12, 30], [0, 0, 26], [170, -12, 30], [0, -170, 32],
      [-170, 95, 30], [170, -95, 30], [0, 92, 8], [0, -92, 8], [-250, 70, 62], [250, -70, 62], [-85, 72, 34], [85, -72, 34],
      [-116, 4, 41], [116, -4, 41], [-122, 128, 22], [122, -128, 22], [-214, -20, 17], [214, 20, 17]];
    const clear = (x, z) => {
      for (const [ax, az, ar] of avoid) if (Math.hypot(x - ax, z - az) < ar) return false;
      if (Math.abs(z) < 22 && Math.abs(x) < 64) return false;           // crash site
      if (Math.abs(Math.abs(x) - 85) < 9 && Math.abs(z) < 125) return false; // ridges
      if (z > 246) return false;                                         // base
      return true;
    };
    const lanes = [-170, 0, 170];
    for (const lx of lanes) {
      let z = 24 + this.rng() * 6, side = this.rng() < 0.5 ? 1 : -1;
      while (z < 244) {
        const type = types[(this.rng() * types.length) | 0];
        let x = lx + side * (3 + this.rng() * 9);
        // the outer lanes bend toward the bases above z=140
        if (lx !== 0 && z > 150) x = lx * (1 - (z - 150) / 220) + side * (3 + this.rng() * 8);
        const sp = { type, x, z, rot: (this.rng() * 4) | 0, len: 3.5 + this.rng() * 3, seed: (this.rng() * 1e9) | 0, fp: 4 };
        if (clear(x, z)) this._place(sp, this._coverPiece);
        side = -side;
        z += 13 + this.rng() * 9;
      }
    }
    // off-lane cover between lanes and toward the flanks
    for (let i = 0; i < 36; i++) {
      const x = (this.rng() * 2 - 1) * 300, z = 20 + this.rng() * 225;
      if (!clear(x, z)) continue;
      if (lanes.some((l) => Math.abs(x - l) < 14)) continue;
      const sp = { type: ['rocks', 'low', 'crates', 'pillar', 'rocks', 'wreck'][(this.rng() * 6) | 0], x, z, rot: (this.rng() * 4) | 0, len: 3 + this.rng() * 3, seed: (this.rng() * 1e9) | 0, fp: 4 };
      this._place(sp, this._coverPiece);
    }
  }

  _scatterRocks() {
    // big mesa-like boulders out at the flanks (not on lanes)
    for (let i = 0; i < 18; i++) {
      const x = (this.rng() < 0.5 ? -1 : 1) * (240 + this.rng() * 85), z = this.rng() * 240;
      if (Math.abs(x + 170) < 25 || Math.abs(x - 170) < 25) continue;
      if (Math.hypot(Math.abs(x) - 250, z - 70 * Math.sign(-x || 1)) < 70) continue; // keep the mesas + ramps clear
      const sp = { x, z, rot: 0, w: 6 + this.rng() * 8, d: 6 + this.rng() * 8, h: 5 + this.rng() * 10, tiers: 3, seed: (this.rng() * 1e9) | 0, side: true, fp: 7 };
      this._place(sp, this._rockStack);
    }
  }

  // ------------------------------------------------------------ props -----
  // Destructible light cover (crates), explosive fuel barrels, supply crates, Warden Post emplacement spots and
  // point vehicle pads. Deterministic from the seed (+ mode); their colliders join the static grid and can be
  // disabled later (disableCollider) when the prop is destroyed.
  _boxFree(x0, z0, x1, z1, pad = 0.4) {
    for (const c of this.colliders) {
      if (c.max.x < x0 - pad || c.min.x > x1 + pad || c.max.z < z0 - pad || c.min.z > z1 + pad) continue;
      const g = this.heightAt((c.min.x + c.max.x) / 2, (c.min.z + c.max.z) / 2);
      if (c.max.y < g + 0.15) continue; // flat slabs (pads) don't block
      return false;
    }
    for (const r of this._reserved || []) if (Math.hypot((x0 + x1) / 2 - r[0], (z0 + z1) / 2 - r[1]) < r[2]) return false;
    return Math.abs(x0) < ARENA - 6 && Math.abs(x1) < ARENA - 6 && Math.abs(z0) < ARENA - 6 && Math.abs(z1) < ARENA - 6;
  }
  _findClear(x, z, hw, rMin, rMax, rng, tries = 24, slopeMax = 0.6) {
    for (let k = 0; k < tries; k++) {
      const a = rng() * Math.PI * 2, r = rMin + rng() * (rMax - rMin);
      const px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
      if (!this._boxFree(px - hw, pz - hw, px + hw, pz + hw)) continue;
      const h0 = this.heightAt(px - hw, pz - hw), h1 = this.heightAt(px + hw, pz + hw), h2 = this.heightAt(px - hw, pz + hw), h3 = this.heightAt(px + hw, pz - hw);
      if (Math.max(h0, h1, h2, h3) - Math.min(h0, h1, h2, h3) > slopeMax) continue;
      return [px, pz];
    }
    return null;
  }
  _prop(kind, x, z, sx, sy, sz) {
    const y = this._minTerrain(x - sx / 2, z - sz / 2, x + sx / 2, z + sz / 2);
    const top = this.heightAt(x, z);
    const b = { min: new THREE.Vector3(x - sx / 2, y - 0.2, z - sz / 2), max: new THREE.Vector3(x + sx / 2, Math.max(y, top) + sy, z + sz / 2), mat: kind === 'barrel' ? 'barrel' : 'crate', collide: true, prop: true };
    this.colliders.push(b);
    const p = { id: this.props.length, kind, collider: b, x, z, y: Math.max(y, top), sx, sy, sz };
    b.propRef = p;
    this.props.push(p);
    this._reserved.push([x, z, Math.max(sx, sz) * 0.5 + 0.2]);
    return p;
  }
  _buildProps() {
    const rng = mulberry32((this.seed * 97 + 13) >>> 0);
    this.props = []; this.emplacements = []; this.pointPads = [];
    if (!this.pads) this.pads = [];
    this._reserved = [[-116, 4, 27], [-122, 128, 14], [122, -128, 14], [-214, -20, 13], [214, 20, 13]];
    // destructible building panels (boards / doors / partitions) come first: deterministic ids 0..n-1
    for (const pn of this._panels) {
      const c = pn.collider;
      this.colliders.push(c);
      const p = { id: this.props.length, kind: 'panel', collider: c, x: (c.min.x + c.max.x) / 2, z: (c.min.z + c.max.z) / 2, y: c.min.y,
        sx: c.max.x - c.min.x, sy: c.max.y - c.min.y, sz: c.max.z - c.min.z, tint: pn.tint };
      c.propRef = p;
      this.props.push(p);
    }
    for (const pd of this.pads) this._reserved.push([pd.x, pd.z, pd.type === 'BASTION' ? 6 : 3.5]);
    for (const cp of this.controlPoints) this._reserved.push([cp.position.x, cp.position.z, 3.2]);
    for (const t of ['blue', 'red']) for (const sp of this._spawns[t]) this._reserved.push([sp.position.x, sp.position.z, 2]);
    const siege = this.mode === 'siege';
    // supply crates: two per base, one per point
    for (const sgn of [1, -1]) {
      for (const sx of [-1, 1]) {
        const c = this._findClear(sx * 12, sgn * 309, 0.8, 0, 4, rng, 30);
        if (c) this._prop('supply', c[0], c[1], 1.3, 0.9, 0.9);
      }
    }
    for (const cp of this.controlPoints) {
      const c = this._findClear(cp.position.x, cp.position.z, 0.8, 5, 10, rng, 40);
      if (c) this._prop('supply', c[0], c[1], 1.3, 0.9, 0.9);
    }
    // point vehicle pads: every point spawns a skimmer for its owner, B and D (the outer lanes) also a Bastion
    for (const cp of this.controlPoints) {
      const want = cp.id === 'B' || cp.id === 'D' ? ['SKIMMER', 'BASTION'] : ['SKIMMER'];
      const toward = cp.position.x < -60 ? 1 : cp.position.x > 60 ? -1 : 0;   // lane side away from the cliffs
      for (const type of want) {
        const hw = type === 'BASTION' ? 3.6 : 2.2;
        const bx = cp.position.x + (toward ? toward * 24 : (type === 'SKIMMER' ? 20 : -20)), bz = cp.position.z + (toward ? (type === 'BASTION' ? 14 : -10) : (cp.position.z > 0 ? 18 : -18));
        const c = this._findClear(bx, bz, hw, 0, 14, rng, 60, type === 'BASTION' ? 0.7 : 0.5);
        if (!c) continue;
        const yaw = cp.position.z > 60 ? 0 : cp.position.z < -60 ? Math.PI : (toward > 0 ? -Math.PI / 2 : Math.PI / 2);
        this.pointPads.push({ type, pointId: cp.id, x: c[0], z: c[1], y: this.heightAt(c[0], c[1]), yaw });
        this._reserved.push([c[0], c[1], hw + 1.5]);
      }
    }
    // Warden Post emplacements: one per point (siege: a second at the defended points)
    for (const cp of this.controlPoints) {
      const want = siege && cp.id !== 'A' ? 2 : 1;
      for (let n = 0; n < want; n++) {
        const towardZ = siege ? 1 : (cp.position.z > 60 ? -1 : cp.position.z < -60 ? 1 : (n ? -1 : 1));
        const c = this._findClear(cp.position.x + (n ? 8 : -8) * (rng() < 0.5 ? 1 : -1), cp.position.z + towardZ * 9, 1.4, 0, 6, rng, 40, 0.5);
        if (!c) continue;
        const yaw = Math.atan2(0, -towardZ) + (rng() - 0.5) * 0.3; // facing +-Z
        this.emplacements.push({ x: c[0], z: c[1], y: this.heightAt(c[0], c[1]), yaw: towardZ > 0 ? Math.PI : 0, pointId: cp.id, siegeOnly: n > 0 });
        this._reserved.push([c[0], c[1], 2.2]);
      }
    }
    // explosive fuel barrels: clusters near points + along the lanes
    const placeBarrels = (x, z, n, r0, r1) => {
      const c = this._findClear(x, z, 1.2, r0, r1, rng, 30);
      if (!c) return;
      for (let i = 0; i < n; i++) {
        const bx = c[0] + (i % 2) * 1.0 - 0.5, bz = c[1] + Math.floor(i / 2) * 1.0;
        if (this._boxFree(bx - 0.45, bz - 0.45, bx + 0.45, bz + 0.45, 0.05)) this._prop('barrel', bx, bz, 0.85, 1.25, 0.85);
      }
    };
    for (const cp of this.controlPoints) { placeBarrels(cp.position.x, cp.position.z, 2, 7, 16); placeBarrels(cp.position.x, cp.position.z, 1 + (rng() * 2 | 0), 12, 22); }
    for (let i = 0; i < 10; i++) {
      const lane = [-170, 0, 170][i % 3];
      placeBarrels(lane + (rng() - 0.5) * 30, (rng() * 2 - 1) * 230, 1 + (rng() * 2 | 0), 0, 6);
    }
    // destructible light cover crates (stacks of 1–2 big crates)
    const placeCrates = (x, z, r0, r1, n = 2) => {
      const c = this._findClear(x, z, 1.6, r0, r1, rng, 30);
      if (!c) return;
      for (let i = 0; i < n; i++) {
        const cx = c[0] + (i ? 1.45 : 0), cz = c[1] + (i === 2 ? 1.45 : 0);
        if (this._boxFree(cx - 0.7, cz - 0.7, cx + 0.7, cz + 0.7, 0.02)) this._prop('crate', cx, cz, 1.35, 1.3, 1.35);
      }
    };
    for (const cp of this.controlPoints) { placeCrates(cp.position.x, cp.position.z, 6, 13); placeCrates(cp.position.x, cp.position.z, 9, 18, 1); }
    for (let i = 0; i < 14; i++) placeCrates([-170, 0, 170][i % 3] + (rng() - 0.5) * 26, (rng() * 2 - 1) * 220, 0, 6, 1 + (rng() * 2 | 0));
    if (siege) {
      // defenders dug in: extra cover rows on the attacker-facing (+Z) side of B..E
      for (const cp of this.controlPoints) {
        if (cp.id === 'A') continue;
        for (let k = 0; k < 4; k++) placeCrates(cp.position.x + (k - 1.5) * 7, cp.position.z + 15, 0, 3, 2);
      }
    }
    this._reserved = null;
  }
  /** Material name of the surface under (x, z) at height y ('dirt' for terrain). */
  surfaceAt(x, z, y) {
    const i = Math.floor((x + HALF) / CELL), j = Math.floor((z + HALF) / CELL);
    if (i < 0 || j < 0 || i >= GN || j >= GN) return 'dirt';
    const list = this.cells[j * GN + i], cb = this.cb;
    for (let q = 0; q < list.length; q++) {
      const o = list[q] * 6;
      if (x < cb[o] || x > cb[o + 3] || z < cb[o + 2] || z > cb[o + 5]) continue;
      if (Math.abs(cb[o + 4] - y) < 0.12) return this.colliders[list[q]].mat || 'concrete';
    }
    return 'dirt';
  }
  /** Remove a collider from all queries (destroyed prop). */
  disableCollider(c) {
    if (!c || c._ci === undefined || c.disabled) return;
    const o = c._ci * 6;
    this.cb[o + 1] = -1e4; this.cb[o + 4] = -1e4;
    c.disabled = true;
  }

  // ---------------------------------------------------------- broad-phase --
  _buildGrid() {
    const n = this.colliders.length;
    const cb = new Float64Array(n * 6);
    const cells = Array.from({ length: GN * GN }, () => []);
    let maxTop = -Infinity;
    for (let i = 0; i < n; i++) {
      const c = this.colliders[i];
      c._ci = i;
      cb.set([c.min.x, c.min.y, c.min.z, c.max.x, c.max.y, c.max.z], i * 6);
      if (c.max.y > maxTop) maxTop = c.max.y;
      const i0 = Math.max(0, Math.floor((c.min.x + HALF) / CELL)), i1 = Math.min(GN - 1, Math.floor((c.max.x + HALF) / CELL));
      const j0 = Math.max(0, Math.floor((c.min.z + HALF) / CELL)), j1 = Math.min(GN - 1, Math.floor((c.max.z + HALF) / CELL));
      for (let j = j0; j <= j1; j++) for (let k = i0; k <= i1; k++) cells[j * GN + k].push(i);
    }
    this.cb = cb;
    this.cells = cells.map((a) => Int32Array.from(a));
    this.mark = new Uint32Array(n);
    this.stamp = 0;
    // terrain max per cell (bilinear never exceeds node max)
    const per = CELL / HSTEP, hmax = new Float32Array(GN * GN);
    let tMax = -Infinity;
    for (let j = 0; j < GN; j++) for (let i = 0; i < GN; i++) {
      let m = -Infinity;
      for (let b = 0; b <= per; b++) for (let a = 0; a <= per; a++) { const h = this.H[(j * per + b) * HN + i * per + a]; if (h > m) m = h; }
      hmax[j * GN + i] = m; if (m > tMax) tMax = m;
    }
    this.cellHMax = hmax;
    this.maxTop = Math.max(maxTop, tMax) + 0.01;
    this.groundY = this.groundY.bind(this);
    this.resolveCollision = this.resolveCollision.bind(this);
    this.raycast = this.raycast.bind(this);
    this.lineOfSight = this.lineOfSight.bind(this);
  }

  // ------------------------------------------------------------- queries ---
  groundY(x, z, feetY) {
    let best = this.heightAt(x, z);
    const i = Math.floor((x + HALF) / CELL), j = Math.floor((z + HALF) / CELL);
    if (i < 0 || j < 0 || i >= GN || j >= GN) return best;
    const lim = feetY + 0.55, list = this.cells[j * GN + i], cb = this.cb;
    for (let q = 0; q < list.length; q++) {
      const o = list[q] * 6;
      if (x < cb[o] || x > cb[o + 3] || z < cb[o + 2] || z > cb[o + 5]) continue;
      const top = cb[o + 4];
      if (top <= lim && top > best) best = top;
    }
    return best;
  }

  // Push a vertical capsule (feet pos) out of collider sides. Boxes whose top is at/below the feet (+0.05) are
  // ignored (standing on them); soldier.js handles step-up onto ledges <= 0.5 m before calling this.
  resolveCollision(pos, radius = 0.4, height = 1.8) {
    const cb = this.cb;
    for (let pass = 0; pass < 2; pass++) {
      const i0 = Math.max(0, Math.floor((pos.x - radius + HALF) / CELL)), i1 = Math.min(GN - 1, Math.floor((pos.x + radius + HALF) / CELL));
      const j0 = Math.max(0, Math.floor((pos.z - radius + HALF) / CELL)), j1 = Math.min(GN - 1, Math.floor((pos.z + radius + HALF) / CELL));
      const st = ++this.stamp;
      let moved = false;
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const list = this.cells[j * GN + i];
        for (let q = 0; q < list.length; q++) {
          const id = list[q];
          if (this.mark[id] === st) continue;
          this.mark[id] = st;
          const o = id * 6;
          if (cb[o + 4] <= pos.y + FEET_EPS || cb[o + 1] >= pos.y + height) continue;
          const cx = pos.x < cb[o] ? cb[o] : pos.x > cb[o + 3] ? cb[o + 3] : pos.x;
          const cz = pos.z < cb[o + 2] ? cb[o + 2] : pos.z > cb[o + 5] ? cb[o + 5] : pos.z;
          const dx = pos.x - cx, dz = pos.z - cz, d2 = dx * dx + dz * dz;
          if (d2 >= radius * radius) continue;
          if (d2 > 1e-10) {
            const d = Math.sqrt(d2), k = (radius - d) / d;
            pos.x += dx * k; pos.z += dz * k;
          } else {
            // center inside the footprint: exit along the shallowest side
            const l = pos.x - cb[o] + radius, rr = cb[o + 3] - pos.x + radius, b = pos.z - cb[o + 2] + radius, f = cb[o + 5] - pos.z + radius;
            const m = Math.min(l, rr, b, f);
            if (m === l) pos.x -= l; else if (m === rr) pos.x += rr; else if (m === b) pos.z -= b; else pos.z += f;
          }
          moved = true;
        }
      }
      if (!moved) break;
    }
    return pos;
  }

  raycast(origin, dir, maxDist = 1000) {
    let dx = dir.x, dy = dir.y, dz = dir.z;
    const L = Math.hypot(dx, dy, dz);
    if (!(L > 0)) return null;
    dx /= L; dy /= L; dz /= L;
    const ox = origin.x, oy = origin.y, oz = origin.z;
    if (oy > this.maxTop && dy >= 0) return null;
    // clip to grid rect in xz
    let t0 = 0, t1 = maxDist;
    if (Math.abs(dx) < 1e-12) { if (ox < -HALF || ox > HALF) return null; }
    else { let a = (-HALF - ox) / dx, b = (HALF - ox) / dx; if (a > b) { const t = a; a = b; b = t; } t0 = Math.max(t0, a); t1 = Math.min(t1, b); }
    if (Math.abs(dz) < 1e-12) { if (oz < -HALF || oz > HALF) return null; }
    else { let a = (-HALF - oz) / dz, b = (HALF - oz) / dz; if (a > b) { const t = a; a = b; b = t; } t0 = Math.max(t0, a); t1 = Math.min(t1, b); }
    if (dy > 0 && oy < this.maxTop) t1 = Math.min(t1, (this.maxTop - oy) / dy);
    if (t0 > t1) return null;
    const ex = ox + dx * (t0 + 1e-7), ez = oz + dz * (t0 + 1e-7);
    let ci = Math.min(GN - 1, Math.max(0, Math.floor((ex + HALF) / CELL)));
    let cj = Math.min(GN - 1, Math.max(0, Math.floor((ez + HALF) / CELL)));
    const si = dx > 0 ? 1 : -1, sj = dz > 0 ? 1 : -1;
    const tdx = Math.abs(dx) > 1e-12 ? CELL / Math.abs(dx) : Infinity, tdz = Math.abs(dz) > 1e-12 ? CELL / Math.abs(dz) : Infinity;
    let tmx = Math.abs(dx) > 1e-12 ? ((-HALF + (ci + (dx > 0 ? 1 : 0)) * CELL) - ox) / dx : Infinity;
    let tmz = Math.abs(dz) > 1e-12 ? ((-HALF + (cj + (dz > 0 ? 1 : 0)) * CELL) - oz) / dz : Infinity;
    const st = ++this.stamp, cb = this.cb;
    let best = t1, nx = 0, ny = 0, nz = 0, terr = false, hit = false;
    const idx = 1 / dx, idy = 1 / dy, idz = 1 / dz;
    let t = t0, prevAbove = null;
    while (t <= best) {
      const tn = Math.min(tmx, tmz, t1);
      const cell = cj * GN + ci;
      // colliders (slab test)
      const list = this.cells[cell];
      for (let q = 0; q < list.length; q++) {
        const id = list[q];
        if (this.mark[id] === st) continue;
        this.mark[id] = st;
        const o = id * 6;
        let ta = (cb[o] - ox) * idx, tb = (cb[o + 3] - ox) * idx, an = 0;
        let tmin = Math.min(ta, tb), tmax = Math.max(ta, tb);
        let ya = (cb[o + 1] - oy) * idy, yb = (cb[o + 4] - oy) * idy;
        let ymin = Math.min(ya, yb), ymax = Math.max(ya, yb);
        if (ymin > tmin) { tmin = ymin; an = 1; }
        if (ymax < tmax) tmax = ymax;
        let za = (cb[o + 2] - oz) * idz, zb = (cb[o + 5] - oz) * idz;
        let zmin = Math.min(za, zb), zmax = Math.max(za, zb);
        if (zmin > tmin) { tmin = zmin; an = 2; }
        if (zmax < tmax) tmax = zmax;
        if (tmax < tmin || tmin < 0 || tmin >= best || Number.isNaN(tmin)) continue;
        best = tmin; hit = true; terr = false;
        nx = an === 0 ? -Math.sign(dx) : 0; ny = an === 1 ? -Math.sign(dy) : 0; nz = an === 2 ? -Math.sign(dz) : 0;
      }
      // terrain within this cell's span
      const segEnd = Math.min(tn, best);
      if (segEnd > t) {
        const ya = oy + dy * t, yb = oy + dy * segEnd;
        if (Math.min(ya, yb) <= this.cellHMax[cell] + 1e-3) {
          const step = 0.9;
          let s = t;
          let pa = prevAbove == null ? (oy + dy * s - this.heightAt(ox + dx * s, oz + dz * s)) > 0 : prevAbove, ps = s;
          if (prevAbove == null) prevAbove = pa;
          while (s < segEnd) {
            const s2 = Math.min(s + step, segEnd);
            const above = (oy + dy * s2 - this.heightAt(ox + dx * s2, oz + dz * s2)) > 0;
            if (pa && !above) {
              let lo = ps, hi = s2;
              for (let it = 0; it < 12; it++) {
                const m = (lo + hi) * 0.5;
                if (oy + dy * m - this.heightAt(ox + dx * m, oz + dz * m) > 0) lo = m; else hi = m;
              }
              if (hi < best) {
                best = hi; hit = true; terr = true;
                const n = this.terrainNormal(ox + dx * hi, oz + dz * hi, _tmpN);
                nx = n.x; ny = n.y; nz = n.z;
              }
              break;
            }
            pa = above; ps = s2; s = s2;
          }
          prevAbove = pa;
        } else prevAbove = true;
      }
      if (tn >= t1 || tn >= best) break;
      t = tn;
      if (tmx < tmz) { ci += si; tmx += tdx; } else { cj += sj; tmz += tdz; }
      if (ci < 0 || cj < 0 || ci >= GN || cj >= GN) break;
    }
    if (!hit) return null;
    return {
      dist: best,
      point: new THREE.Vector3(ox + dx * best, oy + dy * best, oz + dz * best),
      normal: new THREE.Vector3(nx, ny, nz),
      hitTerrain: terr,
    };
  }

  lineOfSight(a, b) {
    _tmpD.subVectors(b, a);
    const d = _tmpD.length();
    if (d < 1e-4) return true;
    return this.raycast(a, _tmpD, d - 0.05) === null;
  }

  spawnZones(team) {
    const list = this._spawns[team === 'red' ? 'red' : 'blue'];
    return list.map((s) => ({ position: s.position.clone(), yaw: s.yaw }));
  }
}
const _tmpN = new THREE.Vector3(), _tmpD = new THREE.Vector3();
Object.assign(GroundLayout.prototype, buildingMethods);

// ===========================================================================
// Rendering helpers
// ===========================================================================
const MATS = {
  concrete: { color: 0xa39985, tex: 'concrete', rough: 0.95, metal: 0.0 },
  metal: { color: 0x737678, tex: 'metal', rough: 0.62, metal: 0.45 },
  darkmetal: { color: 0x45474d, tex: 'metal', rough: 0.55, metal: 0.55 },
  rust: { color: 0x8e5236, tex: 'metal', rough: 0.85, metal: 0.25 },
  hull: { color: 0xb4b8b2, tex: 'hull', rough: 0.45, metal: 0.5 },
  paint: { color: 0xb8582a, tex: 'hull', rough: 0.6, metal: 0.3 },
  stone: { color: 0xc08452, tex: 'stone', rough: 0.95, metal: 0.0 },
  rock: { color: 0x9a5233, tex: 'rock', rough: 0.95, metal: 0.0 },
  crate: { color: 0x6e7848, tex: 'crate', rough: 0.7, metal: 0.25 },
  container: { color: 0xffffff, tex: 'crate', rough: 0.7, metal: 0.3 },
  tank: { color: 0xcfc6b2, tex: 'metal', rough: 0.6, metal: 0.3 },
  barrel: { color: 0x9a3a26, tex: 'crate', rough: 0.7, metal: 0.3 },
  sandbag: { color: 0x9e8a64, tex: 'sand', rough: 1.0, metal: 0.0 },
  hazard: { color: 0xffffff, tex: 'hazard', rough: 0.7, metal: 0.2 },
  adobe: { color: 0xb88c62, tex: 'concrete', rough: 0.98, metal: 0.0 },
  plank: { color: 0x7a5a3c, tex: 'crate', rough: 0.85, metal: 0.05 },
};

function makeCanvas(S) { const cv = document.createElement('canvas'); cv.width = cv.height = S; return cv; }
function makeTexture(kind) {
  const S = 256, cv = makeCanvas(S), ctx = cv.getContext('2d'), img = ctx.createImageData(S, S), d = img.data;
  const r = mulberry32(kind.length * 7919 + kind.charCodeAt(0));
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = x / S, v = y / S;
    const n1 = fbm(u * 8, v * 8, 4) * 0.5 + 0.5, n2 = fbm(u * 32 + 5, v * 32, 2) * 0.5 + 0.5, grain = hash2(x, y);
    let g = 0.8, cr = 1, cg = 1, cbl = 1;
    // wrap-safe noise via sin-based tiling for the low freq part
    const lf = 0.5 + 0.25 * Math.sin(u * Math.PI * 2 * 2 + n1 * 3) * Math.cos(v * Math.PI * 2 * 2 + n2);
    switch (kind) {
      case 'concrete': {
        g = 0.78 + 0.12 * (n2 - 0.5) + 0.1 * (grain - 0.5) - 0.1 * smoothstep(0.6, 0.9, n1 * 1.3);
        if ((x % 128) < 2 || (y % 128) < 2) g *= 0.72;
        break;
      }
      case 'metal': {
        g = 0.74 + 0.1 * (n2 - 0.5) + 0.05 * (grain - 0.5);
        const px = x % 64, py = y % 64;
        if (px < 2 || py < 2) g *= 0.55;
        if ((px - 5) ** 2 + (py - 5) ** 2 < 3) g *= 0.6;
        const streak = fbm(u * 40, v * 3, 3) * 0.5 + 0.5;
        g *= 1 - 0.22 * smoothstep(0.55, 0.8, streak);
        cr = 1 + 0.12 * smoothstep(0.6, 0.85, streak); cbl = 1 - 0.12 * smoothstep(0.6, 0.85, streak);
        break;
      }
      case 'hull': {
        g = 0.8 + 0.07 * (n2 - 0.5);
        const px = x % 128, py = (y + (Math.floor(x / 128) * 40)) % 96;
        if (px < 2 || py < 2) g *= 0.6;
        g *= 1 - 0.18 * smoothstep(0.7, 0.9, n1 * 1.4); // light scorch
        break;
      }
      case 'stone': {
        const row = Math.floor(y / 42), off = (row % 2) * 40, bx = (x + off) % 80, by = y % 42;
        g = 0.8 + 0.12 * (n2 - 0.5) + 0.08 * (hash2(Math.floor((x + off) / 80), row) - 0.5);
        if (bx < 3 || by < 3) g *= 0.62;
        g *= 1 - 0.15 * smoothstep(0.6, 0.8, n1);
        break;
      }
      case 'rock': {
        const band = Math.sin(v * Math.PI * 2 * 6 + n1 * 2.5) * 0.5 + 0.5;
        g = 0.72 + 0.16 * band + 0.1 * (n2 - 0.5) + 0.06 * (grain - 0.5);
        cr = 1 + 0.08 * band; cbl = 1 - 0.1 * band;
        break;
      }
      case 'crate': {
        g = 0.82 + 0.06 * (n2 - 0.5);
        if ((x % 16) < 3) g *= 0.82;
        if (y < 6 || y > S - 6 || x < 6 || x > S - 6) g *= 0.6;
        g *= 1 - 0.2 * smoothstep(0.6, 0.85, n1 * lf * 1.5);
        break;
      }
      case 'sand': g = 0.82 + 0.1 * (n2 - 0.5) + 0.12 * (grain - 0.5); if ((y % 32) < 3) g *= 0.75; break;
      case 'hazard': {
        const st = Math.floor((x + y) / 32) % 2;
        g = 0.85 + 0.08 * (n2 - 0.5);
        if (st) { cr = 1.0; cg = 0.62; cbl = 0.12; } else { cr = 0.18; cg = 0.17; cbl = 0.16; }
        g *= 1 - 0.25 * smoothstep(0.55, 0.85, n1);
        break;
      }
      case 'ground': {
        g = 0.8 + 0.1 * (n2 - 0.5) + 0.16 * (grain - 0.5) + 0.06 * (n1 - 0.5);
        if (grain > 0.985) g *= 0.6;
        break;
      }
      default: break;
    }
    const i = (y * S + x) * 4;
    d[i] = Math.min(255, g * cr * 255); d[i + 1] = Math.min(255, g * cg * 255); d[i + 2] = Math.min(255, g * cbl * 255); d[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}
function makeGlowTexture() {
  const S = 64, cv = makeCanvas(S), ctx = cv.getContext('2d');
  const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.25, 'rgba(255,255,255,0.6)'); g.addColorStop(0.6, 'rgba(255,255,255,0.12)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
  return new THREE.CanvasTexture(cv);
}
function makePuffTexture() {
  const S = 64, cv = makeCanvas(S), ctx = cv.getContext('2d'), img = ctx.createImageData(S, S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = (x + 0.5) / S * 2 - 1, v = (y + 0.5) / S * 2 - 1, dd = Math.sqrt(u * u + v * v);
    const n = fbm(u * 3 + 10, v * 3 + 4, 4) * 0.5 + 0.5;
    let a = clamp01(1 - dd * (1.05 - 0.45 * (n - 0.5) * 2)); a = a * a * (3 - 2 * a) * (0.55 + 0.45 * n);
    const i = (y * S + x) * 4; img.data[i] = img.data[i + 1] = img.data[i + 2] = 230 + 25 * n; img.data[i + 3] = a * 255;
  }
  ctx.putImageData(img, 0, 0);
  return new THREE.CanvasTexture(cv);
}
function srgbVec(hex) { return new THREE.Vector3(((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255); }

// Box mesh emitter with world-space UVs + vertex colors (bottom grime)
class BoxBatch {
  constructor() { this.p = []; this.n = []; this.uv = []; this.c = []; this.i = []; this.v = 0; }
  face(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz, nx, ny, nz, uvs, cols) {
    this.p.push(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz);
    for (let k = 0; k < 4; k++) this.n.push(nx, ny, nz);
    this.uv.push(...uvs); this.c.push(...cols);
    const v = this.v; this.i.push(v, v + 1, v + 2, v, v + 2, v + 3); this.v += 4;
  }
  box(b, col, s = 0.25, ou = 0, ov = 0, grime = true, bottom = false) {
    const x0 = b.min.x, y0 = b.min.y, z0 = b.min.z, x1 = b.max.x, y1 = b.max.y, z1 = b.max.z;
    const [r, g, bl] = col;
    const gb = grime && (y1 - y0) > 0.6 ? 0.58 : 0.9;
    const top = [r, g, bl], bot = [r * gb, g * gb, bl * gb];
    const side = [...bot, ...bot, ...top, ...top];
    const tc = [r * 1.05, g * 1.05, bl * 1.05]; const topc = [...tc, ...tc, ...tc, ...tc];
    this.face(x1, y0, z1, x1, y0, z0, x1, y1, z0, x1, y1, z1, 1, 0, 0, [-z1 * s + ou, y0 * s + ov, -z0 * s + ou, y0 * s + ov, -z0 * s + ou, y1 * s + ov, -z1 * s + ou, y1 * s + ov], side);
    this.face(x0, y0, z0, x0, y0, z1, x0, y1, z1, x0, y1, z0, -1, 0, 0, [z0 * s + ou, y0 * s + ov, z1 * s + ou, y0 * s + ov, z1 * s + ou, y1 * s + ov, z0 * s + ou, y1 * s + ov], side);
    this.face(x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1, 0, 0, 1, [x0 * s + ou, y0 * s + ov, x1 * s + ou, y0 * s + ov, x1 * s + ou, y1 * s + ov, x0 * s + ou, y1 * s + ov], side);
    this.face(x1, y0, z0, x0, y0, z0, x0, y1, z0, x1, y1, z0, 0, 0, -1, [-x1 * s + ou, y0 * s + ov, -x0 * s + ou, y0 * s + ov, -x0 * s + ou, y1 * s + ov, -x1 * s + ou, y1 * s + ov], side);
    this.face(x0, y1, z1, x1, y1, z1, x1, y1, z0, x0, y1, z0, 0, 1, 0, [x0 * s + ou, -z1 * s + ov, x1 * s + ou, -z1 * s + ov, x1 * s + ou, -z0 * s + ov, x0 * s + ou, -z0 * s + ov], topc);
    if (bottom) this.face(x0, y0, z0, x1, y0, z0, x1, y0, z1, x0, y0, z1, 0, -1, 0, [0, 0, 1, 0, 1, 1, 0, 1], [...bot, ...bot, ...bot, ...bot]);
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setIndex(this.v > 65535 ? new THREE.Uint32BufferAttribute(this.i, 1) : new THREE.Uint16BufferAttribute(this.i, 1));
    g.computeBoundingSphere(); g.computeBoundingBox();
    return g;
  }
}

// Particle system (pooled; one draw call). Fog-aware.
class ParticleSystem {
  constructor(cap, additive, tex, fogColor, fogDensity) {
    this.cap = cap; this.n = 0;
    this.p = new Float32Array(cap * 3); this.v = new Float32Array(cap * 3);
    this.age = new Float32Array(cap); this.life = new Float32Array(cap);
    this.s0 = new Float32Array(cap); this.s1 = new Float32Array(cap);
    this.c0 = new Float32Array(cap * 3); this.c1 = new Float32Array(cap * 3);
    this.a0 = new Float32Array(cap); this.drag = new Float32Array(cap); this.grav = new Float32Array(cap);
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
      transparent: true, depthWrite: false,
      vertexShader: `uniform float uScale; uniform float uFogDensity; attribute vec4 aColor; attribute float aSize;
        varying vec4 vColor; varying float vFog;
        void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); float d = max(-mv.z, 0.05);
          gl_PointSize = min(aSize * uScale / d, 900.0); gl_Position = projectionMatrix * mv;
          float fd = uFogDensity * d; vFog = 1.0 - exp(-fd * fd); vColor = aColor; }`,
      fragmentShader: `uniform sampler2D uTex; uniform vec3 uFogColor; varying vec4 vColor; varying float vFog;
        void main(){ vec4 t = texture2D(uTex, gl_PointCoord); float a = t.a * vColor.a; if (a < 0.004) discard;
          vec3 c = vColor.rgb * t.rgb;
          #ifdef ADDITIVE
            gl_FragColor = vec4(c * a * (1.0 - vFog), 1.0);
          #else
            gl_FragColor = vec4(mix(c, uFogColor, vFog), a);
          #endif
        }`,
    });
    if (additive) { mat.blending = THREE.CustomBlending; mat.blendSrc = THREE.OneFactor; mat.blendDst = THREE.OneFactor; }
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false; this.points.renderOrder = additive ? 6 : 5;
  }
  emit(px, py, pz, vx, vy, vz, life, s0, s1, r0, g0, b0, r1, g1, b1, a0, drag, grav) {
    if (this.n >= this.cap) return;
    const i = this.n++, i3 = i * 3;
    this.p[i3] = px; this.p[i3 + 1] = py; this.p[i3 + 2] = pz;
    this.v[i3] = vx; this.v[i3 + 1] = vy; this.v[i3 + 2] = vz;
    this.age[i] = 0; this.life[i] = life; this.s0[i] = s0; this.s1[i] = s1;
    this.c0[i3] = r0; this.c0[i3 + 1] = g0; this.c0[i3 + 2] = b0; this.c1[i3] = r1; this.c1[i3 + 1] = g1; this.c1[i3 + 2] = b1;
    this.a0[i] = a0; this.drag[i] = drag; this.grav[i] = grav;
  }
  update(dt) {
    let i = 0;
    while (i < this.n) {
      this.age[i] += dt;
      if (this.age[i] >= this.life[i]) {
        const s = --this.n;
        if (i !== s) {
          const d3 = i * 3, s3 = s * 3;
          for (let k = 0; k < 3; k++) { this.p[d3 + k] = this.p[s3 + k]; this.v[d3 + k] = this.v[s3 + k]; this.c0[d3 + k] = this.c0[s3 + k]; this.c1[d3 + k] = this.c1[s3 + k]; }
          this.age[i] = this.age[s]; this.life[i] = this.life[s]; this.s0[i] = this.s0[s]; this.s1[i] = this.s1[s];
          this.a0[i] = this.a0[s]; this.drag[i] = this.drag[s]; this.grav[i] = this.grav[s];
        }
        continue;
      }
      const i3 = i * 3, dr = Math.exp(-this.drag[i] * dt);
      this.v[i3] *= dr; this.v[i3 + 1] = this.v[i3 + 1] * dr - this.grav[i] * dt; this.v[i3 + 2] *= dr;
      this.p[i3] += this.v[i3] * dt; this.p[i3 + 1] += this.v[i3 + 1] * dt; this.p[i3 + 2] += this.v[i3 + 2] * dt;
      const t = this.age[i] / this.life[i], i4 = i * 4;
      this.gPos[i3] = this.p[i3]; this.gPos[i3 + 1] = this.p[i3 + 1]; this.gPos[i3 + 2] = this.p[i3 + 2];
      this.gCol[i4] = this.c0[i3] + (this.c1[i3] - this.c0[i3]) * t;
      this.gCol[i4 + 1] = this.c0[i3 + 1] + (this.c1[i3 + 1] - this.c0[i3 + 1]) * t;
      this.gCol[i4 + 2] = this.c0[i3 + 2] + (this.c1[i3 + 2] - this.c0[i3 + 2]) * t;
      this.gCol[i4 + 3] = this.a0[i] * Math.min(1, t * 12) * (1 - t);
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
    geo.setAttribute('position', this.aPos); geo.setAttribute('aColor', this.aCol); geo.setDrawRange(0, 0);
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `attribute vec4 aColor; varying vec4 vC; void main(){ vC = aColor; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `varying vec4 vC; void main(){ gl_FragColor = vec4(vC.rgb * vC.a, vC.a); }`,
    });
    this.lines = new THREE.LineSegments(geo, mat);
    this.lines.frustumCulled = false; this.lines.renderOrder = 7;
  }
  emit(px, py, pz, vx, vy, vz, life, r, g, b, len, grav) {
    if (this.n >= this.cap) return;
    const i = this.n++, i3 = i * 3;
    this.p[i3] = px; this.p[i3 + 1] = py; this.p[i3 + 2] = pz;
    this.v[i3] = vx; this.v[i3 + 1] = vy; this.v[i3 + 2] = vz;
    this.age[i] = 0; this.life[i] = life; this.col[i3] = r; this.col[i3 + 1] = g; this.col[i3 + 2] = b; this.len[i] = len; this.grav[i] = grav;
  }
  update(dt) {
    let i = 0;
    while (i < this.n) {
      this.age[i] += dt;
      if (this.age[i] >= this.life[i]) {
        const s = --this.n;
        if (i !== s) {
          const s3 = s * 3, d3 = i * 3;
          for (let k = 0; k < 3; k++) { this.p[d3 + k] = this.p[s3 + k]; this.v[d3 + k] = this.v[s3 + k]; this.col[d3 + k] = this.col[s3 + k]; }
          this.age[i] = this.age[s]; this.life[i] = this.life[s]; this.len[i] = this.len[s]; this.grav[i] = this.grav[s];
        }
        continue;
      }
      const i3 = i * 3, dr = Math.exp(-2.0 * dt);
      this.v[i3] *= dr; this.v[i3 + 1] = this.v[i3 + 1] * dr - this.grav[i] * dt; this.v[i3 + 2] *= dr;
      this.p[i3] += this.v[i3] * dt; this.p[i3 + 1] += this.v[i3 + 1] * dt; this.p[i3 + 2] += this.v[i3 + 2] * dt;
      const t = this.age[i] / this.life[i], L = this.len[i], o = i * 6, c = i * 8;
      this.gPos[o] = this.p[i3]; this.gPos[o + 1] = this.p[i3 + 1]; this.gPos[o + 2] = this.p[i3 + 2];
      this.gPos[o + 3] = this.p[i3] - this.v[i3] * L; this.gPos[o + 4] = this.p[i3 + 1] - this.v[i3 + 1] * L; this.gPos[o + 5] = this.p[i3 + 2] - this.v[i3 + 2] * L;
      const a = 1 - t;
      this.gCol[c] = this.col[i3]; this.gCol[c + 1] = this.col[i3 + 1]; this.gCol[c + 2] = this.col[i3 + 2]; this.gCol[c + 3] = a;
      this.gCol[c + 4] = this.col[i3] * 0.7; this.gCol[c + 5] = this.col[i3 + 1] * 0.4; this.gCol[c + 6] = this.col[i3 + 2] * 0.2; this.gCol[c + 7] = 0;
      i++;
    }
    this.lines.geometry.setDrawRange(0, this.n * 2);
    if (this.n > 0) { this.aPos.needsUpdate = true; this.aCol.needsUpdate = true; }
  }
}

const SKY_FS = `uniform vec3 uZenith; uniform vec3 uMid; uniform vec3 uHorizon; uniform vec3 uFog; uniform vec3 uSunDir; varying vec3 vDir;
  void main(){ vec3 d = normalize(vDir); float h = max(d.y, 0.0); float s = max(dot(d, uSunDir), 0.0);
    vec3 hor = mix(uFog, uHorizon, 0.35 + 0.65 * pow(s, 2.0));
    vec3 col = mix(hor, uMid, smoothstep(0.02, 0.32, h));
    col = mix(col, uZenith, smoothstep(0.25, 0.9, h));
    col += vec3(1.0, 0.7, 0.4) * (pow(s, 6.0) * 0.3 + pow(s, 120.0) * 0.45);
    col = mix(col, vec3(1.25, 1.1, 0.9), smoothstep(0.99955, 0.99975, s));
    if (d.y < 0.0) col = uFog;
    gl_FragColor = vec4(col, 1.0); }`;
const MOON_NOISE = `
  float h31(vec3 p){ p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3)); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float n3(vec3 x){ vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(h31(i), h31(i + vec3(1,0,0)), f.x), mix(h31(i + vec3(0,1,0)), h31(i + vec3(1,1,0)), f.x), f.y),
               mix(mix(h31(i + vec3(0,0,1)), h31(i + vec3(1,0,1)), f.x), mix(h31(i + vec3(0,1,1)), h31(i + vec3(1,1,1)), f.x), f.y), f.z); }
  float fbm3(vec3 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++){ s += a * n3(p); p = p * 2.03 + vec3(1.7, 9.2, 3.1); a *= 0.5; } return s; }`;

const OWNER_COL = { blue: new THREE.Color(TEAM_HEX.blue), red: new THREE.Color(TEAM_HEX.red), none: new THREE.Color(0xe8dcc8) };
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();
const _m4 = new THREE.Matrix4(), _q1 = new THREE.Quaternion(), _s1 = new THREE.Vector3(), _col = new THREE.Color();
const DEBRIS_CAP = 360;

// ===========================================================================
// GroundWorld
// ===========================================================================
export class GroundWorld {
  constructor(container, seed = 7, opts = {}) {
    this.container = container;
    this.seed = seed;
    const L = this.layout = new GroundLayout(seed, opts);
    this.surfaceAt = (x, z, y) => L.surfaceAt(x, z, y);
    this.disableCollider = (c) => L.disableCollider(c);
    this.bounds = L.bounds;
    this.colliders = L.colliders;
    this.controlPoints = L.controlPoints;
    this.pointRadius = POINT_RADIUS;
    this.heightAt = L.heightAt;
    this.groundY = L.groundY;
    this.resolveCollision = L.resolveCollision;
    this.raycast = L.raycast;
    this.lineOfSight = L.lineOfSight;
    this.ladders = L.ladders || [];
    this.ziplines = L.ziplines || [];
    this.storm = 0;
    this.time = 0;

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.style.display = 'block';
    container.appendChild(renderer.domElement);
    this.renderer = renderer;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(70, 1, 0.1, 4000);
    this.camera.position.set(0, 4, BASE_Z - 10);

    this.sunDir = new THREE.Vector3(0.52, 0.42, -0.74).normalize();
    const FOG = 0xc08a7a;
    this.fogHex = FOG;
    this.fogColor = srgbVec(FOG);
    this.fogDensity = 0.0014;
    this.scene.fog = new THREE.FogExp2(FOG, this.fogDensity);
    this.scene.background = new THREE.Color(FOG);

    this.glowTex = makeGlowTexture();
    this.puffTex = makePuffTexture();
    this.tex = {};
    for (const k of ['concrete', 'metal', 'hull', 'stone', 'rock', 'crate', 'sand', 'hazard', 'ground']) this.tex[k] = makeTexture(k);

    this._buildLights();
    this._buildSky();
    this._buildEnv();
    this._buildTerrain();
    this._buildOuter();
    this._buildStructures();
    this._buildTraversal();
    this._buildDecals();
    this._buildScatter();
    this._buildDust();
    this._buildPoints();
    this._buildEffects();

    this.soldiers = [];
    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
    this.resize();
  }

  // ------------------------------------------------------------ lights ----
  _buildLights() {
    const sun = new THREE.DirectionalLight(0xffc690, 2.9);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const S = 70;
    Object.assign(sun.shadow.camera, { left: -S, right: S, top: S, bottom: -S, near: 1, far: 700 });
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.04;
    this._shadowSpan = S * 2;
    this.scene.add(sun, sun.target);
    this.sun = sun;
    this.hemi = new THREE.HemisphereLight(0xa486d0, 0x7a3e26, 0.85);
    this.scene.add(this.hemi);
  }

  _skyMaterial() {
    return new THREE.ShaderMaterial({
      uniforms: {
        uZenith: { value: srgbVec(0x2c1650) }, uMid: { value: srgbVec(0x8e4c8c) }, uHorizon: { value: srgbVec(0xf0a060) },
        uFog: { value: this.fogColor }, uSunDir: { value: this.sunDir },
      },
      side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false,
      vertexShader: `varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: SKY_FS,
    });
  }

  _buildSky() {
    this.skyGroup = new THREE.Group();
    this.scene.add(this.skyGroup);
    const sky = new THREE.Mesh(new THREE.SphereGeometry(1800, 32, 16), this._skyMaterial());
    sky.renderOrder = -1000; sky.frustumCulled = false;
    this.skyGroup.add(sky);
    const moonMat = (c1, c2, seed) => new THREE.ShaderMaterial({
      uniforms: { uSun: { value: this.sunDir }, uC1: { value: srgbVec(c1) }, uC2: { value: srgbVec(c2) }, uSeed: { value: seed }, uHaze: { value: this.fogColor }, uSkyTint: { value: srgbVec(0x6a3a72) } },
      depthWrite: false, depthTest: false, fog: false,
      vertexShader: `varying vec3 vObj; varying vec3 vN; varying vec3 vW; void main(){ vObj = normalize(position); vN = normalize(mat3(modelMatrix) * normal);
        vW = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: MOON_NOISE + `uniform vec3 uSun; uniform vec3 uC1; uniform vec3 uC2; uniform float uSeed; uniform vec3 uHaze; uniform vec3 uSkyTint; varying vec3 vObj; varying vec3 vN; varying vec3 vW;
        void main(){ vec3 N = normalize(vN); float n = fbm3(vObj * 4.0 + uSeed); float cr = fbm3(vObj * 12.0 + uSeed * 2.0);
          vec3 col = mix(uC1, uC2, smoothstep(0.3, 0.7, n) * 0.8) * (0.8 + 0.3 * smoothstep(0.4, 0.65, cr));
          float lit = smoothstep(-0.05, 0.4, dot(N, uSun));
          vec3 c = col * (0.03 + lit * 1.1) + uSkyTint * 0.45;
          vec3 dir = normalize(vW - cameraPosition); float haze = 1.0 - smoothstep(0.03, 0.35, dir.y);
          gl_FragColor = vec4(mix(c, uHaze, haze * 0.7), 1.0); }`,
    });
    const m1 = new THREE.Mesh(new THREE.SphereGeometry(110, 48, 32), moonMat(0xd2c0ac, 0x8a7a72, 3.0));
    m1.position.set(-0.42, 0.36, -0.83).normalize().multiplyScalar(1300);
    const m2 = new THREE.Mesh(new THREE.SphereGeometry(48, 40, 24), moonMat(0xa8c4cc, 0x5f6f86, 9.0));
    m2.position.set(-0.12, 0.52, -0.85).normalize().multiplyScalar(1320);
    m1.renderOrder = m2.renderOrder = -999;
    m1.frustumCulled = m2.frustumCulled = false;
    this.skyGroup.add(m1, m2);
  }

  _buildEnv() {
    try {
      const pm = new THREE.PMREMGenerator(this.renderer);
      const s = new THREE.Scene();
      s.add(new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), this._skyMaterial()));
      const ground = new THREE.Mesh(new THREE.CircleGeometry(90, 24).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x6a3a26 }));
      ground.position.y = -5; s.add(ground);
      this.envRT = pm.fromScene(s, 0.02);
      this.scene.environment = this.envRT.texture;
      pm.dispose();
    } catch (e) { /* env optional */ }
  }

  // ------------------------------------------------------------ terrain ---
  _buildTerrain() {
    const L = this.layout, H = L.H, N = HN;
    const pos = new Float32Array(N * N * 3), col = new Float32Array(N * N * 3), uv = new Float32Array(N * N * 2);
    const C = (h) => new THREE.Color(h);
    const ochre = C(0xc4884a), rust = C(0x96462a), rust2 = C(0x6e3420), sand = C(0xd8a466), lane = C(0xd9b080), cliff = C(0x7a4030), violet = C(0x6a4a66);
    const c = new THREE.Color();
    // lanes (packed light dust) for readability
    const lanes = [
      [[0, 300], [0, -300]],
      [[-60, 262], [-150, 200], [-170, 140], [-170, -140], [-150, -200], [-60, -262]],
      [[60, 262], [150, 200], [170, 140], [170, -140], [150, -200], [60, -262]],
      [[-170, 150], [0, 170], [170, 150]], [[-170, -150], [0, -170], [170, -150]],
      [[-170, 12], [-85, 6], [0, 0], [85, -6], [170, -12]],
    ];
    const segDist = (x, z, a, b) => {
      const vx = b[0] - a[0], vz = b[1] - a[1], wx = x - a[0], wz = z - a[1];
      const t = clamp01((wx * vx + wz * vz) / (vx * vx + vz * vz));
      return Math.hypot(wx - vx * t, wz - vz * t);
    };
    // structure footprint darkening (contact AO)
    const ao = new Float32Array(N * N);
    for (const b of L.colliders) {
      const i0 = Math.max(0, Math.floor((b.min.x - 2 + HALF) / HSTEP)), i1 = Math.min(N - 1, Math.ceil((b.max.x + 2 + HALF) / HSTEP));
      const j0 = Math.max(0, Math.floor((b.min.z - 2 + HALF) / HSTEP)), j1 = Math.min(N - 1, Math.ceil((b.max.z + 2 + HALF) / HSTEP));
      if (b.min.y > L.heightAt((b.min.x + b.max.x) / 2, (b.min.z + b.max.z) / 2) + 0.3) continue;
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const x = -HALF + i * HSTEP, z = -HALF + j * HSTEP;
        const dx = Math.max(b.min.x - x, 0, x - b.max.x), dz = Math.max(b.min.z - z, 0, z - b.max.z);
        const d = Math.hypot(dx, dz);
        const v = 1 - smoothstep(0, 2.5, d);
        if (v > ao[j * N + i]) ao[j * N + i] = v;
      }
    }
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const k = j * N + i, x = -HALF + i * HSTEP, z = -HALF + j * HSTEP, h = H[k];
      pos[k * 3] = x; pos[k * 3 + 1] = h; pos[k * 3 + 2] = z;
      uv[k * 2] = x / 7; uv[k * 2 + 1] = z / 7;
      const n1 = fbm(x * 0.012 + 3, z * 0.012, 4), n2 = fbm(x * 0.06, z * 0.06 + 9, 3), n3 = fbm(x * 0.25, z * 0.25, 2);
      c.copy(ochre).lerp(rust, clamp01(0.5 + n1 * 1.2));
      c.lerp(rust2, clamp01(n2 * 1.4 - 0.2) * 0.6);
      c.lerp(sand, clamp01((h - 2.5) * 0.15) * 0.6 + clamp01(n3) * 0.15);
      const hl = H[j * N + Math.max(i - 1, 0)], hr = H[j * N + Math.min(i + 1, N - 1)], hd = H[Math.max(j - 1, 0) * N + i], hu = H[Math.min(j + 1, N - 1) * N + i];
      const slope = Math.hypot(hr - hl, hu - hd) / (2 * HSTEP);
      c.lerp(cliff, smoothstep(0.35, 0.9, slope));
      c.lerp(violet, smoothstep(0.5, 1.2, slope) * 0.35 * (0.5 + 0.5 * n2));
      let lm = 0;
      for (const pl of lanes) for (let s = 0; s < pl.length - 1; s++) lm = Math.max(lm, 1 - smoothstep(3 + 2 * n2, 10 + 4 * n3, segDist(x, z, pl[s], pl[s + 1])));
      c.lerp(lane, lm * 0.45);
      const shade = (1 - ao[k] * 0.35) * (0.92 + 0.12 * n3);
      col[k * 3] = c.r * shade; col[k * 3 + 1] = c.g * shade; col[k * 3 + 2] = c.b * shade;
    }
    const idx = new Uint32Array((N - 1) * (N - 1) * 6);
    let q = 0;
    for (let j = 0; j < N - 1; j++) for (let i = 0; i < N - 1; i++) {
      const a = j * N + i, b = a + 1, cc = a + N, d = cc + 1;
      idx[q++] = a; idx[q++] = cc; idx[q++] = b; idx[q++] = b; idx[q++] = cc; idx[q++] = d;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, map: this.tex.ground, roughness: 0.96, metalness: 0, envMapIntensity: 0.35 });
    const mesh = new THREE.Mesh(g, mat);
    mesh.receiveShadow = true;
    this.scene.add(mesh);
    this.terrain = mesh;
  }

  // Distant plateau + mesas with their own (thinner) aerial perspective so they read through the haze.
  _buildOuter() {
    const hazeMat = new THREE.ShaderMaterial({
      uniforms: { uSun: { value: this.sunDir }, uHaze: { value: srgbVec(0xc89082) }, uSky: { value: srgbVec(0x9a6aa0) }, uLight: { value: srgbVec(0xffc690) } },
      vertexShader: `attribute vec3 color; varying vec3 vC; varying vec3 vN; varying vec3 vW;
        void main(){ vC = color; vN = normalize(mat3(modelMatrix) * normal); vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: `uniform vec3 uSun; uniform vec3 uHaze; uniform vec3 uSky; uniform vec3 uLight; varying vec3 vC; varying vec3 vN; varying vec3 vW;
        void main(){ vec3 N = normalize(vN); float l = max(dot(N, uSun), 0.0);
          vec3 c = vC * (uLight * l * 1.25 + uSky * (0.35 + 0.25 * N.y));
          float d = length(vW - cameraPosition); float f = 1.0 - exp(-d * 0.00075);
          f = mix(f, 1.0, (1.0 - smoothstep(0.0, 220.0, vW.y)) * 0.25 * f);
          gl_FragColor = vec4(mix(c, uHaze, clamp(f, 0.0, 0.94)), 1.0);
        }`,
    });
    const parts = [];
    // plateau ring beyond the cliffs
    const plat = new THREE.RingGeometry(388, 3600, 96, 6).rotateX(-Math.PI / 2);
    const pp = plat.attributes.position, pc = new Float32Array(pp.count * 3);
    for (let i = 0; i < pp.count; i++) {
      const x = pp.getX(i), z = pp.getZ(i), r = Math.hypot(x, z);
      pp.setY(i, 22 + (r > 420 ? 10 * fbm(x * 0.004, z * 0.004, 3) + 8 : 0) * smoothstep(400, 600, r));
      const n = fbm(x * 0.01, z * 0.01, 2) * 0.5 + 0.5;
      pc.set([0.62 + 0.1 * n, 0.33 + 0.06 * n, 0.2], i * 3);
    }
    plat.setAttribute('color', new THREE.BufferAttribute(pc, 3)); plat.computeVertexNormals();
    parts.push(plat);
    const r = mulberry32(this.seed * 31 + 5);
    for (let m = 0; m < 34; m++) {
      const ang = r() * Math.PI * 2, dist = 950 + r() * 1700;
      const cx = Math.cos(ang) * dist, cz = Math.sin(ang) * dist;
      let rad = 50 + r() * 180, y = 20;
      const tiers = 1 + (r() * 3 | 0), hTot = 60 + r() * 220;
      for (let t = 0; t < tiers; t++) {
        const h = hTot / tiers * (t === 0 ? 1.2 : 0.8);
        const g = new THREE.CylinderGeometry(rad * (0.82 + r() * 0.08), rad, h, 9, 4);
        const p = g.attributes.position, cc = new Float32Array(p.count * 3);
        const sd = r() * 100;
        for (let i = 0; i < p.count; i++) {
          const x = p.getX(i), yy = p.getY(i), z = p.getZ(i);
          const a = Math.atan2(z, x), k = 1 + 0.18 * fbm(Math.cos(a) * 2 + sd, Math.sin(a) * 2 + yy * 0.01, 3);
          p.setX(i, x * k); p.setZ(i, z * k);
          const band = 0.5 + 0.5 * Math.sin((yy + y) * 0.12 + sd);
          cc.set([0.68 + 0.12 * band, 0.36 + 0.06 * band, 0.24 + 0.04 * band], i * 3);
        }
        g.translate(cx, y + h / 2, cz);
        g.setAttribute('color', new THREE.BufferAttribute(cc, 3));
        g.deleteAttribute('uv');
        parts.push(g.toNonIndexed());
        y += h; rad *= 0.55 + r() * 0.2;
      }
    }
    for (const p of parts) { if (p.index) { const q = p.toNonIndexed(); parts[parts.indexOf(p)] = q; } }
    parts.forEach((p) => { if (p.attributes.uv) p.deleteAttribute('uv'); p.computeVertexNormals(); });
    const merged = mergeGeometries(parts.map((p) => (p.index ? p.toNonIndexed() : p)));
    const mesh = new THREE.Mesh(merged, hazeMat);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    this.outer = mesh;
  }

  // ---------------------------------------------------------- structures ---
  _buildStructures() {
    const L = this.layout, r = mulberry32(this.seed * 7 + 1);
    this.mats = {};
    for (const [k, m] of Object.entries(MATS)) {
      this.mats[k] = new THREE.MeshStandardMaterial({ vertexColors: true, map: this.tex[m.tex], roughness: m.rough, metalness: m.metal, envMapIntensity: 0.6 });
    }
    // chunked batches per material (frustum culling + shadow culling friendly)
    const CH = 4, chunk = (HALF * 2) / CH;
    const batches = new Map();
    const tmpC = new THREE.Color();
    for (const b of L.boxes) {
      const cx = (b.min.x + b.max.x) / 2, cz = (b.min.z + b.max.z) / 2;
      const ci = Math.min(CH - 1, Math.max(0, Math.floor((cx + HALF) / chunk))), cj = Math.min(CH - 1, Math.max(0, Math.floor((cz + HALF) / chunk)));
      const key = b.mat + ':' + ci + ':' + cj;
      let bb = batches.get(key);
      if (!bb) { bb = { mat: b.mat, batch: new BoxBatch() }; batches.set(key, bb); }
      tmpC.set(b.tint != null ? b.tint : MATS[b.mat].color);
      const t = 0.88 + r() * 0.2;
      const hueJ = b.mat === 'rock' || b.mat === 'stone' ? (r() - 0.5) * 0.08 : 0;
      bb.batch.box(b, [tmpC.r * t * (1 + hueJ), tmpC.g * t, tmpC.b * t * (1 - hueJ)], 0.25, r() * 4, r() * 4, true, b.min.y > L.heightAt(cx, cz) + 0.2);
    }
    this.structureMeshes = [];
    for (const { mat, batch } of batches.values()) {
      const m = new THREE.Mesh(batch.geometry(), this.mats[mat]);
      m.castShadow = true; m.receiveShadow = true;
      this.scene.add(m); this.structureMeshes.push(m);
    }
    // emissive lamps: steady + blinking groups
    const lampBatches = [new BoxBatch(), new BoxBatch(), new BoxBatch(), new BoxBatch()];
    for (const l of L.lamps) {
      _col.set(l.color);
      const k = 2.2;
      lampBatches[l.blink || 0].box(l, [_col.r * k, _col.g * k, _col.b * k], 1, 0, 0, false, true);
    }
    this.lampMats = [];
    lampBatches.forEach((lb, i) => {
      if (!lb.v) return;
      const mat = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false, fog: true });
      const m = new THREE.Mesh(lb.geometry(), mat);
      this.scene.add(m);
      this.lampMats[i] = mat;
    });
    // lamp glow halos (additive sprites on bigger lamps)
    const halo = [];
    for (const l of L.lamps) {
      const sx = l.max.x - l.min.x, sy = l.max.y - l.min.y, sz = l.max.z - l.min.z;
      if (Math.max(sx, sy, sz) < 0.35) continue;
      halo.push(l);
    }
    const hp = new Float32Array(halo.length * 3), hc = new Float32Array(halo.length * 3), hs = new Float32Array(halo.length);
    halo.forEach((l, i) => {
      hp.set([(l.min.x + l.max.x) / 2, (l.min.y + l.max.y) / 2, (l.min.z + l.max.z) / 2], i * 3);
      _col.set(l.color); hc.set([_col.r, _col.g, _col.b], i * 3);
      hs[i] = Math.min(3.5, 0.8 + Math.max(l.max.x - l.min.x, l.max.y - l.min.y, l.max.z - l.min.z) * 0.35);
    });
    const hg = new THREE.BufferGeometry();
    hg.setAttribute('position', new THREE.BufferAttribute(hp, 3));
    hg.setAttribute('aColor', new THREE.BufferAttribute(hc, 3));
    hg.setAttribute('aSize', new THREE.BufferAttribute(hs, 1));
    this.haloUniforms = { uTex: { value: this.glowTex }, uScale: { value: 800 }, uTime: { value: 0 } };
    const halos = new THREE.Points(hg, new THREE.ShaderMaterial({
      uniforms: this.haloUniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `uniform float uScale; attribute vec3 aColor; attribute float aSize; varying vec3 vC;
        void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); float d = max(-mv.z, 0.5);
          vC = aColor * 0.55 * (1.0 - smoothstep(60.0, 260.0, d)); gl_PointSize = min(aSize * uScale / d, 300.0); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform sampler2D uTex; varying vec3 vC; void main(){ float a = texture2D(uTex, gl_PointCoord).a; gl_FragColor = vec4(vC * a, 1.0); }`,
    }));
    halos.frustumCulled = false; halos.renderOrder = 4;
    this.scene.add(halos);
    this._buildDecor();
  }

  _buildDecor() {
    const L = this.layout;
    const metal = [], dark = [], lamp = [];
    const put = (arr, g, x, y, z, ry = 0, col = [0.5, 0.5, 0.52]) => {
      g = g.index ? g.toNonIndexed() : g;
      if (ry) g.rotateY(ry);
      g.translate(x, y, z);
      const c = new Float32Array(g.attributes.position.count * 3);
      for (let i = 0; i < c.length; i += 3) c.set(col, i);
      g.setAttribute('color', new THREE.BufferAttribute(c, 3));
      if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      arr.push(g);
    };
    for (const d of L.decor) {
      const ry = d.rot * Math.PI / 2;
      switch (d.type) {
        case 'antenna': {
          put(dark, new THREE.CylinderGeometry(0.06, 0.12, d.h, 6), d.x, d.y + d.h / 2, d.z);
          put(dark, new THREE.BoxGeometry(1.4, 0.06, 0.06), d.x, d.y + d.h * 0.7, d.z, ry);
          put(dark, new THREE.BoxGeometry(0.9, 0.06, 0.06), d.x, d.y + d.h * 0.85, d.z, ry + Math.PI / 2);
          _col.set(d.color); put(lamp, new THREE.SphereGeometry(0.16, 8, 6), d.x, d.y + d.h + 0.1, d.z, 0, [_col.r * 3, _col.g * 3, _col.b * 3]);
          break;
        }
        case 'lattice': {
          const w = d.w / 2;
          for (let y = 1.2; y < d.h - 0.5; y += 2.4) {
            for (const [ax, az, rx] of [[0, w, 0], [0, -w, 0], [w, 0, 1], [-w, 0, 1]]) {
              const len = Math.hypot(d.w, 2.4);
              const g = new THREE.BoxGeometry(0.08, len, 0.08);
              g.rotateZ((rx ? 0 : 1) * Math.atan2(d.w, 2.4) * (y % 4.8 < 2.4 ? 1 : -1));
              g.rotateX((rx ? 1 : 0) * Math.atan2(d.w, 2.4) * (y % 4.8 < 2.4 ? 1 : -1));
              put(dark, g, d.x + ax, d.y + y, d.z + az);
            }
            put(dark, new THREE.BoxGeometry(d.w, 0.08, d.w), d.x, d.y + y + 1.2, d.z);
          }
          break;
        }
        case 'dish': {
          const g = new THREE.SphereGeometry(d.r, 20, 8, 0, Math.PI * 2, 0, 0.75);
          g.scale(1, 0.45, 1); g.rotateX(-0.9); g.rotateY(ry + 0.6);
          put(metal, g, d.x, d.y + 1.2, d.z, 0, [0.8, 0.79, 0.76]);
          put(dark, new THREE.CylinderGeometry(0.15, 0.15, 1.6, 6), d.x, d.y + 0.6, d.z);
          break;
        }
        case 'padMark': {
          _col.set(d.color);
          const g = new THREE.RingGeometry(d.r - 0.25, d.r, 40).rotateX(-Math.PI / 2);
          put(lamp, g, d.x, d.y + 0.01, d.z, 0, [_col.r * 1.5, _col.g * 1.5, _col.b * 1.5]);
          break;
        }
        case 'wreckPlate': {
          const g = new THREE.BoxGeometry(d.s, 0.12, d.s * 0.7); g.rotateZ(0.12); g.rotateY(0.5);
          put(metal, g, d.x, d.y + 0.08, d.z, 0, [0.55, 0.57, 0.57]);
          break;
        }
        case 'statue': {
          // weathered abstract monolith on its plinth (original design): tall tapered slab with a ring
          const g = new THREE.CylinderGeometry(0.5, 1.1, 5.5, 4); g.rotateY(Math.PI / 4);
          put(metal, g, d.x, d.y + 1.5 + 2.75, d.z, 0, [0.62, 0.42, 0.3]);
          const t = new THREE.TorusGeometry(1.4, 0.18, 6, 20); t.rotateY(ry);
          put(metal, t, d.x, d.y + 5.6, d.z, 0, [0.5, 0.36, 0.26]);
          break;
        }
        default: break;
      }
    }
    const mk = (arr, mat, shadow) => {
      if (!arr.length) return;
      const g = mergeGeometries(arr.map((a) => { for (const k of Object.keys(a.attributes)) if (!['position', 'normal', 'uv', 'color'].includes(k)) a.deleteAttribute(k); return a; }));
      const m = new THREE.Mesh(g, mat); m.castShadow = shadow; m.receiveShadow = shadow; this.scene.add(m);
    };
    mk(metal, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.5, flatShading: true }), true);
    mk(dark, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.6 }), true);
    mk(lamp, new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false, side: THREE.DoubleSide }), false);
  }

  // Decorative small debris + alien scrub (non-colliding, tiny)
  _buildScatter() {
    const L = this.layout, r = mulberry32(this.seed * 13 + 3);
    const free = (x, z, pad) => {
      const i = Math.floor((x + HALF) / CELL), j = Math.floor((z + HALF) / CELL);
      for (const id of L.cells[j * GN + i]) { const o = id * 6; if (x > L.cb[o] - pad && x < L.cb[o + 3] + pad && z > L.cb[o + 2] - pad && z < L.cb[o + 5] + pad) return false; }
      return true;
    };
    const rockG = new THREE.DodecahedronGeometry(1, 0);
    const pebbles = new THREE.InstancedMesh(rockG, new THREE.MeshStandardMaterial({ color: 0x8a4a30, roughness: 0.95, flatShading: true }), 2600);
    let n = 0;
    while (n < 2600) {
      const x = (r() * 2 - 1) * 345, z = (r() * 2 - 1) * 345;
      if (!free(x, z, 0.3)) { r(); continue; }
      const s = 0.06 + Math.pow(r(), 3) * 0.28;
      _q1.setFromEuler(new THREE.Euler(r() * 3, r() * 3, r() * 3));
      _s1.set(s * (0.8 + r() * 0.6), s * (0.4 + r() * 0.4), s * (0.8 + r() * 0.6));
      _m4.compose(_v1.set(x, L.heightAt(x, z) + s * 0.15, z), _q1, _s1);
      pebbles.setMatrixAt(n, _m4);
      _col.setHSL(0.04 + r() * 0.04, 0.45 + r() * 0.2, 0.22 + r() * 0.18); pebbles.setColorAt(n, _col);
      n++;
    }
    pebbles.receiveShadow = true;
    this.scene.add(pebbles);
    // metal scrap near structures
    const scrapG = new THREE.BoxGeometry(1, 1, 1);
    const scrap = new THREE.InstancedMesh(scrapG, new THREE.MeshStandardMaterial({ color: 0x5a5c60, roughness: 0.6, metalness: 0.6 }), 700);
    n = 0;
    let tries = 0;
    while (n < 700 && tries++ < 20000) {
      const b = L.colliders[(r() * L.colliders.length) | 0];
      const x = b.min.x - 3 + r() * (b.max.x - b.min.x + 6), z = b.min.z - 3 + r() * (b.max.z - b.min.z + 6);
      if (Math.abs(x) > 335 || Math.abs(z) > 335 || !free(x, z, 0.15)) continue;
      _q1.setFromEuler(new THREE.Euler((r() - 0.5) * 0.4, r() * 6, (r() - 0.5) * 0.4));
      _s1.set(0.15 + r() * 0.6, 0.03 + r() * 0.06, 0.1 + r() * 0.4);
      _m4.compose(_v1.set(x, L.heightAt(x, z) + 0.02, z), _q1, _s1);
      scrap.setMatrixAt(n, _m4);
      _col.setHSL(r() < 0.3 ? 0.05 : 0.6, r() < 0.3 ? 0.4 : 0.05, 0.22 + r() * 0.2); scrap.setColorAt(n, _col);
      n++;
    }
    scrap.count = n; scrap.receiveShadow = true;
    this.scene.add(scrap);
    // alien scrub tufts (spiky violet/teal-tipped)
    const tuft = (() => {
      const parts = [];
      for (let i = 0; i < 5; i++) { const c = new THREE.ConeGeometry(0.06, 0.6 + i * 0.07, 3); c.translate(0, 0.3, 0); c.rotateZ((i - 2) * 0.28); c.rotateY(i * 1.3); parts.push(c.toNonIndexed()); }
      return mergeGeometries(parts);
    })();
    const scrub = new THREE.InstancedMesh(tuft, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8 }), 1800);
    n = 0;
    while (n < 1800) {
      const x = (r() * 2 - 1) * 340, z = (r() * 2 - 1) * 340;
      if (!free(x, z, 0.6)) continue;
      if (fbm(x * 0.02 + 40, z * 0.02, 2) < -0.05) continue;
      const s = 0.5 + r() * 0.9;
      _q1.setFromEuler(new THREE.Euler(0, r() * 6, 0));
      _m4.compose(_v1.set(x, L.heightAt(x, z) - 0.05, z), _q1, _s1.set(s, s * (0.7 + r() * 0.6), s));
      scrub.setMatrixAt(n, _m4);
      _col.setHSL(0.78 + r() * 0.1, 0.35, 0.28 + r() * 0.12); if (r() < 0.2) _col.setHSL(0.47, 0.4, 0.35);
      scrub.setColorAt(n, _col);
      n++;
    }
    this.scene.add(scrub);
  }

  _buildDust() {
    const N = 1400, box = 70, r = mulberry32(99);
    const pos = new Float32Array(N * 3), sd = new Float32Array(N);
    for (let i = 0; i < N; i++) { pos.set([r() * box, r() * 18, r() * box], i * 3); sd[i] = r(); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aSeed', new THREE.BufferAttribute(sd, 1));
    this.dustUniforms = { uCam: { value: new THREE.Vector3() }, uTime: { value: 0 }, uBox: { value: box }, uScale: { value: 800 }, uTex: { value: this.glowTex }, uGround: { value: 0 } };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.dustUniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `attribute float aSeed; uniform vec3 uCam; uniform float uTime; uniform float uBox; uniform float uScale; uniform float uGround; varying float vA;
        void main(){ vec3 p = position + vec3(uTime * 1.6, sin(uTime * 0.7 + aSeed * 30.0) * 0.6, uTime * 0.6 + sin(uTime * 0.4 + aSeed * 11.0));
          p.xz = mod(p.xz - uCam.xz, uBox) - 0.5 * uBox;
          vec3 w = vec3(uCam.x + p.x, uGround + p.y, uCam.z + p.z);
          vec4 mv = viewMatrix * vec4(w, 1.0); float d = max(-mv.z, 0.1);
          vA = (1.0 - smoothstep(0.25 * uBox, 0.5 * uBox, length(p.xz))) * smoothstep(0.5, 3.0, d) * (0.5 + 0.5 * aSeed);
          gl_PointSize = clamp(0.07 * uScale / d, 1.0, 12.0); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform sampler2D uTex; varying float vA; void main(){ float a = texture2D(uTex, gl_PointCoord).a * vA * 0.55; gl_FragColor = vec4(vec3(1.0, 0.78, 0.55) * a, 1.0); }`,
    });
    this.dust = new THREE.Points(g, mat);
    this.dust.frustumCulled = false; this.dust.renderOrder = 9;
    this.scene.add(this.dust);
  }

  // ------------------------------------------- v3: ladders, ziplines, decals, storm ----
  _buildTraversal() {
    const parts = [], glow = [];
    const box = (arr, w, h, d, x, y, z, ry = 0) => { const g = new THREE.BoxGeometry(w, h, d); if (ry) g.rotateY(ry); g.translate(x, y, z); arr.push(g.index ? g.toNonIndexed() : g); };
    for (const L of this.ladders) {
      const tx = -L.nz, tz = L.nx, ry = Math.atan2(L.nx, L.nz);
      const ox = L.x + L.nx * 0.08, oz = L.z + L.nz * 0.08, h = L.y1 - L.y0 + 0.9;
      for (const sd of [-0.42, 0.42]) box(parts, 0.07, h, 0.07, ox + tx * sd, L.y0 + h / 2, oz + tz * sd, ry);
      for (let y = L.y0 + 0.3; y < L.y1 + 0.05; y += 0.32) box(parts, 0.84, 0.05, 0.05, ox, y, oz, ry);
    }
    for (const Z of this.ziplines) {
      const a = new THREE.Vector3(...Z.a), b = new THREE.Vector3(...Z.b), d = b.clone().sub(a), len = d.length();
      const cyl = new THREE.CylinderGeometry(0.03, 0.03, len, 5);
      cyl.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize()));
      cyl.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
      parts.push(cyl.toNonIndexed());
      const gy = this.heightAt(b.x, b.z);
      box(parts, 0.25, b.y - gy + 0.3, 0.25, b.x, (b.y + gy) / 2 + 0.15, b.z);
      box(glow, 0.3, 0.12, 0.3, a.x, a.y + 0.15, a.z); box(glow, 0.3, 0.12, 0.3, b.x, b.y + 0.4, b.z);
    }
    const strip = (arr) => arr.map((g) => { for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k); return g; });
    if (parts.length) {
      const m = new THREE.Mesh(mergeGeometries(strip(parts)), new THREE.MeshStandardMaterial({ color: 0x3e4045, metalness: 0.6, roughness: 0.45 }));
      m.castShadow = true; this.scene.add(m); this.traversalMesh = m;
    }
    if (glow.length) { const m = new THREE.Mesh(mergeGeometries(strip(glow)), new THREE.MeshBasicMaterial({ color: 0xffa040, toneMapped: false })); this.scene.add(m); }
  }
  _buildDecals() {
    const cv = makeCanvas(64), c = cv.getContext('2d');
    const g = c.createRadialGradient(32, 32, 2, 32, 32, 30);
    g.addColorStop(0, 'rgba(10,8,6,0.95)'); g.addColorStop(0.45, 'rgba(25,18,12,0.6)'); g.addColorStop(1, 'rgba(30,20,12,0)');
    c.fillStyle = g; c.fillRect(0, 0, 64, 64);
    const mat = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(cv), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, toneMapped: false });
    this.decalN = 360; this._decalI = 0;
    this.decals = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), mat, this.decalN);
    this.decals.count = 0; this.decals.frustumCulled = false; this.decals.renderOrder = 2;
    this.decals.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.scene.add(this.decals);
  }
  /** Scorch / bolt-impact decal on a surface (ring buffer). */
  addDecal(pos, normal, size = 0.35) {
    if (!this.decals || !normal) return;
    _q1.setFromUnitVectors(_v3.set(0, 0, 1), normal);
    _v2.copy(pos).addScaledVector(normal, 0.02);
    const sz = size * (0.8 + Math.random() * 0.5);
    _m4.compose(_v2, _q1, _s1.set(sz, sz, 1));
    this.decals.setMatrixAt(this._decalI, _m4);
    this._decalI = (this._decalI + 1) % this.decalN;
    this.decals.count = Math.min(this.decalN, this.decals.count + 1);
    this.decals.instanceMatrix.needsUpdate = true;
  }
  /** Sandstorm amount 0..1: thick ochre fog, stronger dust. */
  setStorm(k) {
    k = Math.max(0, Math.min(1, k || 0));
    if (Math.abs(k - this.storm) < 0.002 && k !== 0) return;
    this.storm = k;
    this.scene.fog.density = this.fogDensity * (1 + 13 * k);
    _col.setHex(this.fogHex).lerp(new THREE.Color(0xb98a5a), k);
    this.scene.fog.color.copy(_col);
    if (this.scene.background && this.scene.background.isColor) this.scene.background.copy(_col);
    if (this.skyGroup) this.skyGroup.visible = k < 0.85;
    if (this.dust) this.dust.material.uniforms.uScale.value = 800 * (1 + 2.5 * k);
  }

  // ----------------------------------------------------- control points ----
  _buildPoints() {
    this.pointVis = {};
    const pillarGeo = new THREE.CylinderGeometry(0.75, 1.0, 18, 28, 1, true); pillarGeo.translate(0, 9, 0);
    const discGeo = new THREE.CircleGeometry(POINT_RADIUS, 96).rotateX(-Math.PI / 2);
    const fenceGeo = new THREE.CylinderGeometry(POINT_RADIUS, POINT_RADIUS, 1.6, 96, 1, true); fenceGeo.translate(0, 0.8, 0);
    for (const cp of this.controlPoints) {
      const base = this.groundY(cp.position.x, cp.position.z, cp.position.y + 3);
      const pu = { uColor: { value: OWNER_COL.none.clone() }, uTime: { value: 0 }, uPulse: { value: 0 }, uFill: { value: 0 }, uFillCol: { value: OWNER_COL.none.clone() }, uContest: { value: 0 } };
      const pillar = new THREE.Mesh(pillarGeo, new THREE.ShaderMaterial({
        uniforms: pu, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
        vertexShader: `varying vec3 vN; varying vec3 vV; varying float vY; void main(){ vY = position.y; vec4 w = modelMatrix * vec4(position, 1.0);
          vN = normalize(mat3(modelMatrix) * normal); vV = normalize(cameraPosition - w.xyz); gl_Position = projectionMatrix * viewMatrix * w; }`,
        fragmentShader: `uniform vec3 uColor; uniform float uTime; uniform float uPulse; uniform float uFill; uniform vec3 uFillCol; uniform float uContest; varying vec3 vN; varying vec3 vV; varying float vY;
          void main(){ float f = 1.0 - abs(dot(normalize(vN), vV)); float edge = 0.25 + pow(f, 2.0) * 1.2;
            float bands = 0.65 + 0.35 * sin(vY * 2.2 - uTime * (3.0 + uPulse * 9.0));
            float fade = (1.0 - smoothstep(4.0, 18.0, vY)) * smoothstep(0.0, 0.6, vY);
            float h = vY / 18.0;
            float filled = step(h, uFill);
            float front = smoothstep(0.03, 0.0, abs(h - uFill)) * step(0.001, uFill) * step(uFill, 0.999);
            vec3 col = mix(uColor, uFillCol * 1.3, filled * step(0.001, uFill));
            vec3 contest = vec3(1.0, 0.6, 0.2) * uContest * (0.5 + 0.5 * sin(uTime * 12.0));
            float a = edge * bands * fade * (0.55 + 0.45 * uPulse);
            gl_FragColor = vec4((col + contest) * a * 1.6 + uFillCol * front * 2.5, 1.0); }`,
      }));
      pillar.position.set(cp.position.x, base, cp.position.z);
      pillar.renderOrder = 8; pillar.frustumCulled = false;
      const du = { uOwner: { value: OWNER_COL.none.clone() }, uProgCol: { value: OWNER_COL.none.clone() }, uProg: { value: 0 }, uTime: { value: 0 }, uPulse: { value: 0 }, uDash: { value: 1 } };
      const disc = new THREE.Mesh(discGeo, new THREE.ShaderMaterial({
        uniforms: du, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
        polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
        vertexShader: `varying vec2 vP; void main(){ vP = position.xz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: `uniform vec3 uOwner; uniform vec3 uProgCol; uniform float uProg; uniform float uTime; uniform float uPulse; uniform float uDash; varying vec2 vP;
          void main(){ float r = length(vP); float a01 = fract(atan(vP.x, -vP.y) / 6.2831853 + 1.0);
            float band = smoothstep(${(POINT_RADIUS - 0.75).toFixed(2)}, ${(POINT_RADIUS - 0.55).toFixed(2)}, r) * (1.0 - smoothstep(${(POINT_RADIUS - 0.12).toFixed(2)}, ${POINT_RADIUS.toFixed(2)}, r));
            float dash = mix(1.0, step(0.45, fract(a01 * 36.0 - uTime * 0.2)), uDash);
            float prog = step(a01, uProg) * smoothstep(${(POINT_RADIUS - 1.7).toFixed(2)}, ${(POINT_RADIUS - 1.5).toFixed(2)}, r) * (1.0 - smoothstep(${(POINT_RADIUS - 1.05).toFixed(2)}, ${(POINT_RADIUS - 0.9).toFixed(2)}, r));
            float wave = smoothstep(0.85, 1.0, fract(r / 4.0 - uTime * (0.35 + uPulse))) * (1.0 - smoothstep(${(POINT_RADIUS - 2.0).toFixed(2)}, ${(POINT_RADIUS - 0.8).toFixed(2)}, r));
            vec3 c = uOwner * band * dash * (0.9 + 0.5 * uPulse) + uProgCol * prog * 1.8 + uOwner * wave * (0.12 + 0.25 * uPulse) + uOwner * 0.035;
            gl_FragColor = vec4(c, 1.0); }`,
      }));
      disc.position.set(cp.position.x, cp.position.y + 0.06, cp.position.z);
      disc.renderOrder = 3;
      // letter billboard
      const cv = makeCanvas(128), ctx = cv.getContext('2d');
      ctx.font = 'bold 92px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.lineWidth = 6; ctx.strokeStyle = 'rgba(255,255,255,0.9)';
      ctx.beginPath(); ctx.moveTo(64, 6); ctx.lineTo(122, 64); ctx.lineTo(64, 122); ctx.lineTo(6, 64); ctx.closePath(); ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.fillText(cp.id, 64, 68);
      const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, color: OWNER_COL.none.clone(), transparent: true, depthWrite: false, toneMapped: false, fog: false }));
      sprite.scale.set(3.2, 3.2, 1);
      sprite.position.set(cp.position.x, base + 19.5, cp.position.z);
      sprite.renderOrder = 9;
      // emitter ring on the pedestal
      const emitter = new THREE.Mesh(new THREE.TorusGeometry(0.85, 0.07, 6, 28).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: OWNER_COL.none.clone(), toneMapped: false }));
      emitter.position.set(cp.position.x, base + 0.05, cp.position.z);
      // glowing boundary fence (short additive curtain at the capture radius)
      const fu = { uColor: { value: OWNER_COL.none.clone() }, uTime: { value: 0 }, uContest: { value: 0 }, uAlpha: { value: 1 } };
      const fence = new THREE.Mesh(fenceGeo, new THREE.ShaderMaterial({
        uniforms: fu, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
        vertexShader: `varying vec2 vU; void main(){ vU = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: `uniform vec3 uColor; uniform float uTime; uniform float uContest; uniform float uAlpha; varying vec2 vU;
          void main(){ float g = pow(1.0 - vU.y, 2.2); float scan = 0.75 + 0.25 * sin(vU.x * 6.2831853 * 24.0 - uTime * 2.0);
            vec3 c = mix(uColor, vec3(1.0, 0.55, 0.15), uContest * (0.5 + 0.5 * sin(uTime * 10.0)));
            gl_FragColor = vec4(c * g * scan * 0.55 * uAlpha, 1.0); }`,
      }));
      fence.position.set(cp.position.x, cp.position.y - 0.1, cp.position.z);
      fence.renderOrder = 7; fence.frustumCulled = false;
      this.scene.add(pillar, disc, sprite, emitter, fence);
      this.pointVis[cp.id] = { pillar, disc, sprite, emitter, fence, fu, pu, du, owner: null, progress: 0, lastProg: 0, activity: 0, contested: false, locked: false, active: true, fill: 0 };
    }
  }

  setPointState(id, owner, progress = 0, flags = {}) {
    const v = this.pointVis[id];
    if (!v) return;
    v.owner = owner === 'blue' || owner === 'red' ? owner : null;
    v.progress = Math.max(-1, Math.min(1, progress || 0));
    v.contested = !!flags.contested; v.locked = !!flags.locked; v.active = flags.active !== false;
  }

  _updatePoints(dt) {
    for (const id in this.pointVis) {
      const v = this.pointVis[id];
      const delta = Math.abs(v.progress - v.lastProg);
      v.lastProg = v.progress;
      v.activity += ((delta > 1e-5 ? 1 : 0) - v.activity) * Math.min(1, dt * 4);
      const oc = OWNER_COL[v.owner || 'none'];
      const pc = v.progress > 0 ? OWNER_COL.blue : v.progress < 0 ? OWNER_COL.red : OWNER_COL.none;
      const pulse = v.activity * (0.6 + 0.4 * Math.sin(this.time * 10));
      const dim = v.owner ? 1 : 0.28;
      v.pu.uColor.value.copy(oc).multiplyScalar(dim); v.pu.uTime.value = this.time; v.pu.uPulse.value = Math.max(0, pulse);
      v.du.uOwner.value.copy(oc).multiplyScalar(dim); v.du.uProgCol.value.copy(pc); v.du.uProg.value = Math.abs(v.progress);
      v.du.uTime.value = this.time; v.du.uPulse.value = Math.max(0, pulse); v.du.uDash.value = v.owner ? 0 : 1;
      v.sprite.material.color.copy(oc);
      // rising / color-sweeping pillar: fill = progress toward the team currently gaining it
      const fillT = v.owner ? (Math.sign(v.progress) === (v.owner === 'blue' ? 1 : -1) ? Math.abs(v.progress) : 0) : Math.abs(v.progress);
      v.fill += (fillT - v.fill) * Math.min(1, dt * 6);
      v.pu.uFill.value = v.owner && fillT > 0.999 ? 1 : v.fill;
      v.pu.uFillCol.value.copy(pc);
      v.pu.uContest.value = v.contested ? 1 : 0;
      const k = v.owner ? 0.45 + 0.55 * v.fill : 0.3 + 0.7 * v.fill;
      v.pillar.scale.set(1, Math.max(0.3, k), 1);
      v.fu.uColor.value.copy(v.contested ? OWNER_COL.none : oc).multiplyScalar(v.owner ? 1 : 0.5);
      v.fu.uTime.value = this.time; v.fu.uContest.value = v.contested ? 1 : 0;
      v.fu.uAlpha.value = v.active ? (v.locked ? 0.35 : 1) : 0.15;
      v.pu.uColor.value.multiplyScalar(v.active ? 1 : 0.35);
      v.sprite.position.y = v.pillar.position.y + 19.5 + Math.sin(this.time * 1.5 + id.charCodeAt(0)) * 0.3;
      v.emitter.material.color.copy(oc).multiplyScalar(1.5 + pulse);
    }
  }

  // ------------------------------------------------------------ soldiers ---
  addSoldier(soldier, team) {
    const t = team || soldier.team;
    const mesh = buildSoldierMesh(t, soldier.classKey);
    mesh.group.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    this.scene.add(mesh.group);
    const handle = { soldier, mesh, team: t, classKey: soldier.classKey, visible: true };
    this.soldiers.push(handle);
    return handle;
  }
  removeSoldier(handle) {
    const i = this.soldiers.indexOf(handle);
    if (i < 0) return;
    this.soldiers.splice(i, 1);
    this.scene.remove(handle.mesh.group);
    if (handle.mesh.dispose) try { handle.mesh.dispose(); } catch (_) { /* ignore */ }
  }
  /** Render handle of a soldier (or null). */
  handleOf(soldier) { return this.soldiers.find((h) => h.soldier === soldier) || null; }
  setSoldierVisible(handle, b) {
    if (!handle) return;
    handle.visible = !!b;
    if (handle.mesh.setVisible) handle.mesh.setVisible(!!b); else handle.mesh.group.visible = !!b;
  }
  _updateSoldiers(dt) {
    for (const h of this.soldiers) {
      const s = h.soldier;
      if (s.classKey !== h.classKey || (s.team && s.team !== h.team)) {
        // class (or team) changed on respawn / hero transform: rebuild the mesh
        this.scene.remove(h.mesh.group);
        if (h.mesh.dispose) try { h.mesh.dispose(); } catch (_) { /* ignore */ }
        h.classKey = s.classKey; h.team = s.team || h.team;
        h.mesh = buildSoldierMesh(h.team, h.classKey);
        h.mesh.group.traverse((o) => { if (o.isMesh) o.castShadow = true; });
        this.scene.add(h.mesh.group);
        this.setSoldierVisible(h, h.visible);
      }
      if (h.visible) h.mesh.animate(s, dt);
      // jump-jet exhaust particles
      const a = s.anim;
      if (h.visible && a && a.jet > 0.25 && s.alive !== false && dt > 0) {
        const cp = this.camera.position;
        const dx = s.position.x - cp.x, dz = s.position.z - cp.z;
        if (dx * dx + dz * dz < 140 * 140) {
          const k = (s.spec && s.spec.scale) || 1;
          const bx = Math.sin(s.yaw) * 0.32 * k, bz = Math.cos(s.yaw) * 0.32 * k;
          const n = a.jet > 0.6 ? 3 : 1;
          for (let i = 0; i < n; i++) {
            const side = (i & 1 ? 1 : -1) * 0.1 * k;
            const px = s.position.x + bx + Math.cos(s.yaw) * side, pz = s.position.z + bz - Math.sin(s.yaw) * side;
            const py = s.position.y + 1.15 * k;
            this.fire.emit(px, py, pz, bx * 3 + (Math.random() - 0.5), -7 - Math.random() * 4, bz * 3 + (Math.random() - 0.5),
              0.18 + Math.random() * 0.12, 0.35, 0.1, 2.0, 1.2, 0.5, 0.9, 0.25, 0.06, a.jet, 2, 0);
            if (Math.random() < 0.5) this.smoke.emit(px, py - 0.3, pz, (Math.random() - 0.5) * 1.5, -3, (Math.random() - 0.5) * 1.5,
              0.6 + Math.random() * 0.4, 0.3, 1.4, 0.5, 0.45, 0.42, 0.55, 0.5, 0.46, 0.35 * a.jet, 2.5, -0.6);
          }
        }
      }
    }
  }

  // ------------------------------------------------------------- effects ---
  _buildEffects() {
    this.fire = new ParticleSystem(2500, true, this.puffTex, this.fogColor, this.fogDensity);
    this.smoke = new ParticleSystem(2500, false, this.puffTex, this.fogColor, this.fogDensity);
    this.sparks = new StreakSystem(1500);
    this.scene.add(this.smoke.points, this.fire.points, this.sparks.lines);
    const dg = new THREE.BoxGeometry(1, 1, 1);
    this.debrisMesh = new THREE.InstancedMesh(dg, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, metalness: 0.5 }), DEBRIS_CAP);
    this.debrisMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.debrisMesh.frustumCulled = false;
    this.debrisMesh.castShadow = false;
    for (let i = 0; i < DEBRIS_CAP; i++) { this.debrisMesh.setMatrixAt(i, _m4.makeScale(0, 0, 0)); this.debrisMesh.setColorAt(i, _col.set(0x555555)); }
    this.scene.add(this.debrisMesh);
    this.debris = Array.from({ length: DEBRIS_CAP }, () => ({ t: -1, life: 1, p: new THREE.Vector3(), v: new THREE.Vector3(), r: new THREE.Euler(), w: new THREE.Vector3(), s: 0.1 }));
    this._debrisIdx = 0;
    this.flashLights = [0, 1, 2].map(() => { const l = new THREE.PointLight(0xffaa66, 0, 30, 2); l.userData.t = 1; l.userData.life = 0.1; l.userData.peak = 0; this.scene.add(l); return l; });
    this._flashIdx = 0;
    // shockwave rings
    this.rings = Array.from({ length: 6 }, () => {
      const m = new THREE.Mesh(new THREE.RingGeometry(0.85, 1, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffc890, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }));
      m.visible = false; m.userData.t = 1; this.scene.add(m); return m;
    });
  }

  _flash(pos, color, peak, life, dist) {
    const l = this.flashLights[this._flashIdx++ % this.flashLights.length];
    l.position.copy(pos); l.color.set(color); l.distance = dist; l.userData.t = 0; l.userData.life = life; l.userData.peak = peak; l.intensity = peak;
  }
  _spawnDebris(pos, n, speed, size, colorHex, life = 2.5) {
    for (let i = 0; i < n; i++) {
      const k = this._debrisIdx++ % DEBRIS_CAP, d = this.debris[k];
      d.t = 0; d.life = life * (0.7 + Math.random() * 0.6);
      d.p.copy(pos);
      d.v.set((Math.random() - 0.5) * 2, Math.random() * 1.2 + 0.4, (Math.random() - 0.5) * 2).normalize().multiplyScalar(speed * (0.4 + Math.random() * 0.8));
      d.r.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
      d.w.set((Math.random() - 0.5) * 20, (Math.random() - 0.5) * 20, (Math.random() - 0.5) * 20);
      d.s = size * (0.5 + Math.random());
      this.debrisMesh.setColorAt(k, _col.set(colorHex).multiplyScalar(0.7 + Math.random() * 0.5));
    }
    if (this.debrisMesh.instanceColor) this.debrisMesh.instanceColor.needsUpdate = true;
  }

  spawnImpact(pos, normal, color = 0xffaa55) {
    const n = normal || _v3.set(0, 1, 0);
    _col.set(color);
    const cr = _col.r, cg = _col.g, cb = _col.b;
    for (let i = 0; i < 9; i++) {
      _v1.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(1.4).add(n).normalize().multiplyScalar(5 + Math.random() * 9);
      const hot = Math.random() < 0.5;
      this.sparks.emit(pos.x, pos.y, pos.z, _v1.x, _v1.y, _v1.z, 0.18 + Math.random() * 0.3, hot ? 1.6 : cr * 1.8, hot ? 1.3 : cg * 1.8, hot ? 0.8 : cb * 1.8, 0.025, 9);
    }
    this.fire.emit(pos.x + n.x * 0.05, pos.y + n.y * 0.05, pos.z + n.z * 0.05, 0, 0, 0, 0.12, 0.9, 0.3, cr * 2, cg * 2, cb * 2, cr, cg, cb, 1, 0, 0);
    for (let i = 0; i < 2; i++) this.smoke.emit(pos.x, pos.y, pos.z, n.x * 1.2 + (Math.random() - 0.5), n.y * 1.2 + 0.4, n.z * 1.2 + (Math.random() - 0.5), 0.7 + Math.random() * 0.5, 0.25, 1.3, 0.55, 0.42, 0.34, 0.6, 0.48, 0.4, 0.45, 2.2, -0.3);
    this._spawnDebris(_v2.copy(pos).addScaledVector(n, 0.05), 2, 4, 0.05, 0x5a5552, 1.5);
  }

  spawnExplosion(pos, size = 1) {
    const s = size;
    for (let i = 0; i < 26 * s; i++) {
      _v1.set(Math.random() - 0.5, Math.random() * 0.8, Math.random() - 0.5).normalize().multiplyScalar((2 + Math.random() * 7) * s);
      this.fire.emit(pos.x, pos.y + 0.3, pos.z, _v1.x, _v1.y, _v1.z, 0.35 + Math.random() * 0.45, 1.2 * s, 3.4 * s, 2.0, 1.25, 0.55, 0.9, 0.25, 0.08, 1, 3.2, -1.5);
    }
    for (let i = 0; i < 20 * s; i++) {
      _v1.set(Math.random() - 0.5, Math.random() * 0.9 + 0.1, Math.random() - 0.5).normalize().multiplyScalar((1 + Math.random() * 5) * s);
      const g = 0.22 + Math.random() * 0.12;
      this.smoke.emit(pos.x, pos.y + 0.4, pos.z, _v1.x, _v1.y, _v1.z, 2 + Math.random() * 2.5, 1.5 * s, 6 * s, g * 1.2, g, g * 0.9, 0.62, 0.5, 0.44, 0.75, 1.4, -0.5);
    }
    // ground dust skirt
    for (let i = 0; i < 14 * s; i++) {
      const a = Math.random() * Math.PI * 2;
      this.smoke.emit(pos.x, pos.y + 0.2, pos.z, Math.cos(a) * 9 * s, 0.4, Math.sin(a) * 9 * s, 1.4 + Math.random(), 1 * s, 3.5 * s, 0.7, 0.5, 0.36, 0.72, 0.55, 0.42, 0.55, 2.6, 0);
    }
    for (let i = 0; i < 40 * s; i++) {
      _v1.set(Math.random() - 0.5, Math.random() * 0.9, Math.random() - 0.5).normalize().multiplyScalar(10 + Math.random() * 22);
      this.sparks.emit(pos.x, pos.y + 0.3, pos.z, _v1.x, _v1.y, _v1.z, 0.4 + Math.random() * 0.7, 1.8, 1.1, 0.5, 0.03, 14);
    }
    this._spawnDebris(_v2.copy(pos).setY(pos.y + 0.3), Math.round(10 * s), 12 * s, 0.12, 0x4a4542, 3);
    this._flash(_v2.copy(pos).setY(pos.y + 1.2), 0xffa060, 60 * s, 0.35, 28 * s);
    const ring = this.rings.find((m) => m.userData.t >= 1) || this.rings[0];
    ring.position.set(pos.x, this.groundY(pos.x, pos.z, pos.y + 0.5) + 0.12, pos.z);
    ring.userData.t = 0; ring.userData.s = s; ring.visible = true;
  }

  muzzleFlash(pos, dir, color = 0xffcc88) {
    _col.set(color);
    const cr = _col.r, cg = _col.g, cb = _col.b;
    const d = dir || _v3.set(0, 0, -1);
    this.fire.emit(pos.x, pos.y, pos.z, d.x * 2, d.y * 2, d.z * 2, 0.06, 0.45, 0.2, 1.6 + cr, 1.4 + cg, 1.2 + cb, cr, cg, cb, 1, 0, 0);
    this.fire.emit(pos.x + d.x * 0.18, pos.y + d.y * 0.18, pos.z + d.z * 0.18, d.x * 5, d.y * 5, d.z * 5, 0.05, 0.3, 0.12, cr * 2, cg * 2, cb * 2, cr, cg, cb, 0.9, 0, 0);
    for (let i = 0; i < 3; i++) {
      _v1.copy(d).multiplyScalar(14 + Math.random() * 10).add(_v2.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(5));
      this.sparks.emit(pos.x, pos.y, pos.z, _v1.x, _v1.y, _v1.z, 0.06 + Math.random() * 0.05, cr * 1.8, cg * 1.8, cb * 1.8, 0.012, 0);
    }
    if (pos.distanceToSquared(this.camera.position) < 40 * 40) this._flash(pos, color, 6, 0.06, 9);
  }

  _updateEffects(dt) {
    this.fire.update(dt); this.smoke.update(dt); this.sparks.update(dt);
    let any = false;
    for (let i = 0; i < DEBRIS_CAP; i++) {
      const d = this.debris[i];
      if (d.t < 0) continue;
      d.t += dt;
      if (d.t >= d.life) { d.t = -1; this.debrisMesh.setMatrixAt(i, _m4.makeScale(0, 0, 0)); any = true; continue; }
      d.v.y -= 22 * dt;
      d.p.addScaledVector(d.v, dt);
      const gy = this.groundY(d.p.x, d.p.z, d.p.y + 0.3);
      if (d.p.y < gy + d.s * 0.5) {
        d.p.y = gy + d.s * 0.5;
        if (d.v.y < 0) d.v.y *= -0.35;
        d.v.x *= 0.6; d.v.z *= 0.6; d.w.multiplyScalar(0.6);
      }
      d.r.x += d.w.x * dt; d.r.y += d.w.y * dt; d.r.z += d.w.z * dt;
      const k = d.s * Math.min(1, (d.life - d.t) * 3);
      _q1.setFromEuler(d.r);
      _m4.compose(d.p, _q1, _s1.set(k, k * 0.5, k * 1.4));
      this.debrisMesh.setMatrixAt(i, _m4);
      any = true;
    }
    if (any) this.debrisMesh.instanceMatrix.needsUpdate = true;
    for (const l of this.flashLights) {
      if (l.userData.t >= 1) { l.intensity = 0; continue; }
      l.userData.t = Math.min(1, l.userData.t + dt / l.userData.life);
      l.intensity = l.userData.peak * (1 - l.userData.t) * (1 - l.userData.t);
    }
    for (const m of this.rings) {
      if (m.userData.t >= 1) { m.visible = false; continue; }
      m.userData.t = Math.min(1, m.userData.t + dt / 0.5);
      const t = m.userData.t;
      m.scale.setScalar(1 + t * 9 * m.userData.s);
      m.material.opacity = (1 - t) * 0.7;
    }
  }

  // ---------------------------------------------------------- frame loop ---
  update(dt) {
    dt = Math.min(Math.max(dt || 0, 0), 0.1);
    this.time += dt;
    this._updateSoldiers(dt);
    this._updateEffects(dt);
    this._updatePoints(dt);
    if (this.lampMats[1]) { const k = 0.55 + 0.45 * Math.sin(this.time * 3.0); this.lampMats[1].color.setScalar(k); }
    if (this.lampMats[2]) { const f = (this.time * 0.8) % 1; this.lampMats[2].color.setScalar(f < 0.12 ? 1 : 0.15); }
    if (this.lampMats[3]) { const k = 0.7 + 0.2 * Math.sin(this.time * 11) + 0.1 * Math.sin(this.time * 23); this.lampMats[3].color.setScalar(k); }
  }

  render() {
    const cam = this.camera;
    cam.updateMatrixWorld();
    this.skyGroup.position.copy(cam.position);
    // shadow frustum follows the camera (centered a little ahead), snapped to shadow texels to avoid shimmer
    cam.getWorldDirection(_v1); _v1.y = 0;
    if (_v1.lengthSq() < 1e-6) _v1.set(0, 0, -1);
    _v1.normalize();
    const fx = cam.position.x + _v1.x * 30, fz = cam.position.z + _v1.z * 30;
    const fy = this.heightAt(fx, fz);
    const texel = this._shadowSpan / this.sun.shadow.mapSize.x;
    // snap in light space
    const lq = _q1.setFromUnitVectors(_v2.set(0, 0, 1), this.sunDir).invert();
    _v3.set(fx, fy, fz).applyQuaternion(lq);
    _v3.x = Math.round(_v3.x / texel) * texel; _v3.y = Math.round(_v3.y / texel) * texel;
    _v3.applyQuaternion(lq.invert());
    this.sun.target.position.copy(_v3);
    this.sun.position.copy(_v3).addScaledVector(this.sunDir, 350);
    this.sun.target.updateMatrixWorld();
    // particle scales follow fov (aiming zoom)
    const sc = this.renderer.domElement.height / (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2));
    this.fire.uniforms.uScale.value = sc; this.smoke.uniforms.uScale.value = sc;
    this.haloUniforms.uScale.value = sc;
    const du = this.dustUniforms;
    du.uScale.value = sc; du.uCam.value.copy(cam.position); du.uTime.value = this.time;
    du.uGround.value = this.heightAt(cam.position.x, cam.position.z) - 1;
    this.renderer.render(this.scene, cam);
  }

  resize() {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  spawnZones(team) { return this.layout.spawnZones(team); }

  dispose() {
    window.removeEventListener('resize', this._onResize);
    for (const h of this.soldiers.slice()) this.removeSoldier(h);
    this.scene.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => { if (m.map) m.map.dispose(); m.dispose(); });
    });
    for (const t of Object.values(this.tex)) t.dispose();
    if (this.envRT) this.envRT.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode) this.renderer.domElement.parentNode.removeChild(this.renderer.domElement);
  }
}

export const __test = { GroundLayout, mulberry32 };

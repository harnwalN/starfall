// STARFALL: SKYFALL DUEL — arena layouts (pure data, no DOM): axis-aligned colliders, jump pads, pickup pads,
// spawns, kill-zone / barrier limits, plus fast collision (vertical capsule vs AABBs) and ray casts.
// Both online peers build the exact same arena from the variant key. The renderer (duelworld.js) draws
// the very same boxes, so what you see is what you collide with.
//
// Units: meters, +Y up. Layouts are point-symmetric about the arena centre ((x, z) -> (-x, -z)), so side A and
// side B are identical; every "S" piece below is mirrored automatically.

export const DUEL_GRAVITY = 24;

export const ARENAS = {
  sunspire: { key: 'sunspire', name: 'SUNSPIRE', description: 'A hardlight duel ring above the cloud sea at sunset — central spire, crown power-up, glass bridges and sky perches.' },
  halo: { key: 'halo', name: 'TWIN HALO', description: 'Two floating rings around an open chasm at dusk — long glass lanes, stepping stones and a high bridge between twin pylons.' },
};
export const ARENA_ORDER = ['sunspire', 'halo'];

/** Launch velocity that carries a body from S to T under gravity g with an apex `extra` m above the higher end. */
export function padVelocity(S, T, g = DUEL_GRAVITY, extra = 3) {
  const apex = Math.max(S[1], T[1]) + extra;
  const vy = Math.sqrt(2 * g * (apex - S[1]));
  const tu = vy / g, td = Math.sqrt(2 * Math.max(0.01, apex - T[1]) / g);
  const tt = tu + td;
  return [(T[0] - S[0]) / tt, vy, (T[2] - S[2]) / tt, tt];
}

// ------------------------------------------------------------------------------------------------ layouts
// box(x0,x1, y0,y1, z0,z1, kind)  kind: 'deck' | 'stone' | 'metal' | 'glass' | 'pillar' | 'trim' | 'core'
function B(x0, x1, y0, y1, z0, z1, kind = 'stone', extra) {
  return Object.assign({ x0: Math.min(x0, x1), x1: Math.max(x0, x1), y0: Math.min(y0, y1), y1: Math.max(y0, y1), z0: Math.min(z0, z1), z1: Math.max(z0, z1), kind }, extra || {});
}
const mirrorBox = (b) => Object.assign({}, b, { x0: -b.x1, x1: -b.x0, z0: -b.z1, z1: -b.z0 });
const mirrorPt = (p) => [-p[0], p[1], -p[2]];

function sunspire() {
  const S = [], C = [], padsS = [], padsC = [], itemsS = [];
  // ---- side A (z > 0): spawn deck, wings, glass bridges
  S.push(B(-12, 12, -2.2, 0, 42, 56, 'deck', { name: 'SPAWN DECK' }));
  S.push(B(-7, -3, 0, 1.3, 42.4, 43.2, 'trim'), B(3, 7, 0, 1.3, 42.4, 43.2, 'trim'));          // front lip cover
  S.push(B(-10.5, -8.5, 0, 5, 50, 52, 'pillar'), B(8.5, 10.5, 0, 5, 50, 52, 'pillar'));       // deck pillars
  S.push(B(-46, -30, -2.2, 0, 38, 54, 'stone', { name: 'WEST WING' }), B(30, 46, -2.2, 0, 38, 54, 'stone', { name: 'EAST WING' }));
  S.push(B(-41, -38, 0, 2.3, 44, 46, 'metal'), B(38, 41, 0, 2.3, 44, 46, 'metal'));          // wing cover blocks
  S.push(B(-30, -12, -0.45, 0, 45, 49, 'glass'), B(12, 30, -0.45, 0, 45, 49, 'glass'));       // glass bridges deck<->wings
  S.push(B(-2, 2, -0.45, 0, 10, 42, 'glass', { name: 'SPIRE BRIDGE' }));                       // long glass bridge to the plaza
  // arch over the spire bridge
  S.push(B(-4.6, -2.6, -3, 7, 25, 27, 'pillar'), B(2.6, 4.6, -3, 7, 25, 27, 'pillar'), B(-4.6, 4.6, 7, 8.2, 25, 27, 'trim', { name: 'BRIDGE ARCH' }));
  // stepping columns rising out of the clouds
  S.push(B(-24, -21, -30, 2, 22, 25, 'pillar'), B(14, 17, -30, 1, 28, 31, 'pillar'));
  // ---- mid platform (west; mirrored to east)
  S.push(B(-50, -34, 6.4, 8, -12, 12, 'stone', { name: 'WEST TERRACE' }));
  S.push(B(-45, -43, 8, 13, -6, -4, 'pillar'), B(-45, -43, 8, 13, 4, 6, 'pillar'), B(-45, -43, 13, 14, -6, 6, 'trim', { name: 'TERRACE ARCH' }));
  S.push(B(-37.6, -36.4, 8, 9.4, -9, -3, 'metal'), B(-37.6, -36.4, 8, 9.4, 3, 9, 'metal'));   // inner-edge cover
  // ---- sky perch (A side, high)
  S.push(B(20, 28, 17, 18, 18, 26, 'metal', { name: 'SKY PERCH' }));
  S.push(B(20.5, 23.5, 18, 19.6, 18.2, 19, 'trim'));
  // plaza corner cover (A side)
  S.push(B(-9.6, -6, 0, 1.3, 8.6, 9.4, 'trim'), B(6, 9.6, 0, 1.3, 8.6, 9.4, 'trim'));
  // ---- centre (self-symmetric): plaza, spire core, balcony ring, crown
  C.push(B(-10, 10, -2.2, 0, -10, 10, 'deck', { name: 'PLAZA' }));
  C.push(B(-3, 3, 0, 27, -3, 3, 'core', { name: 'SPIRE' }));
  C.push(B(-8, 8, 11.2, 12, 3, 8, 'metal', { name: 'BALCONY' }), B(-8, 8, 11.2, 12, -8, -3, 'metal', { name: 'BALCONY' }),
    B(3, 8, 11.2, 12, -3, 3, 'metal', { name: 'BALCONY' }), B(-8, -3, 11.2, 12, -3, 3, 'metal', { name: 'BALCONY' }));
  C.push(B(-5, 5, 27, 28, -5, 5, 'metal', { name: 'CROWN' }));

  // jump pads: [x, y(top surface), z] -> target [x, y, z]
  padsS.push({ p: [-42, 0, 41], t: [-40, 8, 9] }, { p: [42, 0, 41], t: [40, 8, 9] });            // wings -> terraces
  padsS.push({ p: [0, 0, 9.3], t: [0, 12, 7.2], extra: 4 });                                                // plaza -> balcony
  padsS.push({ p: [-9, 0, 0.0001], t: [-40, 8, -1] });                                            // plaza -> west terrace
  padsS.push({ p: [7.3, 12, 0.0001], t: [4, 28, 0.5], extra: 2.5 });                              // balcony -> crown
  padsS.push({ p: [-46, 8, -9], t: [-24, 18, -21] });                                             // terrace -> perch

  // pickups (A side; mirrored): weapons, health, armor
  itemsS.push({ kind: 'weapon', item: 'smg', p: [-38, 0, 49] });
  itemsS.push({ kind: 'weapon', item: 'scatter', p: [38, 0, 49] });
  itemsS.push({ kind: 'weapon', item: 'disc', p: [-40, 8, 1.5] });
  itemsS.push({ kind: 'weapon', item: 'swarm', p: [0, 12, 5.6] });
  itemsS.push({ kind: 'weapon', item: 'rail', p: [24, 18, 23] });
  itemsS.push({ kind: 'health', item: 'health', p: [-7.5, 0, 6.5] });
  itemsS.push({ kind: 'health', item: 'health', p: [-46, 8, 9.5] });
  itemsS.push({ kind: 'armor', item: 'armor', p: [0, 0, 26] });
  itemsS.push({ kind: 'armor', item: 'armor', p: [-44, 14, 0.0001] });
  const power = { p: [0, 28, 0] };
  const spawns = [{ p: [0, 0, 50], yaw: 0 }, { p: [0, 0, -50], yaw: Math.PI }];
  return finish({ S, C, padsS, padsC, itemsS, power, spawns, bound: 60, ceil: 50, killY: -22 });
}

function halo() {
  const S = [], C = [], padsS = [], padsC = [], itemsS = [];
  // ring segments (A side ring around (0, z=30)): built as 4 boxes around an open hole
  const ring = (cx, cz, R, w, y, kind) => {
    S.push(B(cx - R, cx + R, y - 1.6, y, cz + R - w, cz + R, kind, { name: 'HALO RING' }));
    S.push(B(cx - R, cx + R, y - 1.6, y, cz - R, cz - R + w, kind, { name: 'HALO RING' }));
    S.push(B(cx - R, cx - R + w, y - 1.6, y, cz - R + w, cz + R - w, kind, { name: 'HALO RING' }));
    S.push(B(cx + R - w, cx + R, y - 1.6, y, cz - R + w, cz + R - w, kind, { name: 'HALO RING' }));
  };
  ring(0, 34, 16, 6, 0, 'deck');
  // spawn alcove on the far side of the ring, with cover
  S.push(B(-6, 6, -1.6, 0, 50, 56, 'deck', { name: 'SPAWN DECK' }));
  S.push(B(-5, -2, 0, 1.3, 44.2, 45, 'trim'), B(2, 5, 0, 1.3, 44.2, 45, 'trim'));
  // pylon (tall tower on the ring's west side) with two landings
  S.push(B(-19, -13, 0, 30, 31, 37, 'core', { name: 'PYLON' }));
  S.push(B(-22, -10, 13, 14, 28, 42, 'metal', { name: 'PYLON LANDING' }));
  S.push(B(-20, -12, 30, 31, 30, 38, 'metal', { name: 'PYLON TOP' }));
  // long glass lane from the ring's east side to the centre island
  S.push(B(14, 18, -0.45, 0, 4, 28, 'glass', { name: 'GLASS LANE' }));
  // stepping stones over the chasm (west)
  S.push(B(-30, -26, -24, 2, 18, 22, 'pillar'), B(-34, -30, -24, 4, 8, 12, 'pillar'), B(-30, -26, -24, 6, -2, 2.0001, 'pillar'));
  // outer wing platform (east) with arch
  S.push(B(30, 46, 4.4, 6, 20, 40, 'stone', { name: 'EAST SHELF' }));
  S.push(B(36, 38, 6, 11, 24, 26, 'pillar'), B(36, 38, 6, 11, 34, 36, 'pillar'), B(36, 38, 11, 12, 24, 36, 'trim', { name: 'SHELF ARCH' }));
  S.push(B(31, 32.2, 6, 7.4, 26, 34, 'metal'));
  // high bridge between the pylons: half of it (A side), meets its mirror at the centre
  S.push(B(-16, -12, 21.6, 22, 0.0001, 28, 'glass', { name: 'HIGH BRIDGE' }));
  // centre island (self-symmetric) with cover and a low tower
  C.push(B(-12, 12, -1.6, 0, -8, 8, 'deck', { name: 'ISLAND' }));
  C.push(B(-2.5, 2.5, 0, 9, -2.5, 2.5, 'core', { name: 'BEACON' }));
  C.push(B(-4.5, 4.5, 9, 10, -4.5, 4.5, 'metal', { name: 'BEACON TOP' }));
  C.push(B(-16, 16, 21.6, 22, -2, 2, 'glass', { name: 'HIGH BRIDGE' }));
  S.push(B(-11, -8, 0, 1.3, 4.4, 5.2, 'trim'), B(8, 11, 0, 1.3, 4.4, 5.2, 'trim'));
  // jump pads
  padsS.push({ p: [-12, 0, 26], t: [-16, 14, 29.5] });         // ring -> pylon landing
  padsS.push({ p: [-16, 14, 41], t: [-16, 31, 37], extra: 2.5 }); // landing -> pylon top
  padsS.push({ p: [13, 0, 30], t: [38, 6, 30] });              // ring -> east shelf
  padsS.push({ p: [-10, 0, -3], t: [-1.5, 10, 0.0001], extra: 4 }); // island -> beacon top
  // pickups
  itemsS.push({ kind: 'weapon', item: 'smg', p: [-13, 0, 47] });
  itemsS.push({ kind: 'weapon', item: 'scatter', p: [16, 0, 22] });
  itemsS.push({ kind: 'weapon', item: 'disc', p: [-16, 14, 29.5] });
  itemsS.push({ kind: 'weapon', item: 'swarm', p: [40, 6, 38] });
  itemsS.push({ kind: 'weapon', item: 'rail', p: [-16, 31, 36] });
  itemsS.push({ kind: 'health', item: 'health', p: [-10, 0, -6.5] });
  itemsS.push({ kind: 'health', item: 'health', p: [44, 6, 30] });
  itemsS.push({ kind: 'armor', item: 'armor', p: [-28, 2, 20] });
  itemsS.push({ kind: 'armor', item: 'armor', p: [16, 0, 12] });
  const power = { p: [0, 10, 0] };
  const spawns = [{ p: [0, 0, 53], yaw: 0 }, { p: [0, 0, -53], yaw: Math.PI }];
  return finish({ S, C, padsS, padsC, itemsS, power, spawns, bound: 60, ceil: 50, killY: -22 });
}

function finish(L) {
  const boxes = [];
  for (const b of L.S) { boxes.push(b); boxes.push(mirrorBox(b)); }
  for (const b of L.C) boxes.push(b);
  boxes.forEach((b, i) => { b.id = i; });
  const pads = [];
  const addPad = (d) => {
    const p = [d.p[0], d.p[1], d.p[2]];
    const v = padVelocity([p[0], p[1] + 0.05, p[2]], d.t, DUEL_GRAVITY, d.extra ?? 3);
    pads.push({ id: pads.length, p, t: d.t.slice(), r: 1.0, v: v.slice(0, 3), flight: v[3] });
  };
  for (const d of L.padsS) { addPad(d); addPad({ p: mirrorPt(d.p), t: mirrorPt(d.t), extra: d.extra }); }
  for (const d of L.padsC) addPad(d);
  const items = [];
  for (const it of L.itemsS) {
    items.push({ id: items.length, kind: it.kind, item: it.item, p: it.p.slice() });
    items.push({ id: items.length, kind: it.kind, item: it.item, p: mirrorPt(it.p) });
  }
  return { boxes, pads, items, power: L.power, spawns: L.spawns, bound: L.bound, ceil: L.ceil, killY: L.killY };
}

const BUILDERS = { sunspire, halo };

// ------------------------------------------------------------------------------------------------ arena
const EPS = 1e-6;
export class DuelArena {
  constructor(variant = 'sunspire') {
    this.variant = BUILDERS[variant] ? variant : 'sunspire';
    const L = BUILDERS[this.variant]();
    this.info = ARENAS[this.variant];
    this.boxes = L.boxes; this.pads = L.pads; this.items = L.items; this.power = L.power;
    this.spawns = L.spawns; this.bound = L.bound; this.ceil = L.ceil; this.killY = L.killY;
    // broad-phase: uniform XZ grid of box indices
    this.cell = 8;
    this.gx0 = -this.bound - 8; this.gz0 = -this.bound - 8;
    this.gn = Math.ceil((2 * this.bound + 16) / this.cell);
    this.grid = Array.from({ length: this.gn * this.gn }, () => []);
    for (const b of this.boxes) {
      const [i0, k0] = this._cellOf(b.x0, b.z0), [i1, k1] = this._cellOf(b.x1, b.z1);
      for (let i = i0; i <= i1; i++) for (let k = k0; k <= k1; k++) this.grid[k * this.gn + i].push(b);
    }
    this._stamp = 0;
    for (const b of this.boxes) b._s = 0;
    this._tmpList = [];
  }
  _cellOf(x, z) {
    const n = this.gn - 1;
    let i = Math.floor((x - this.gx0) / this.cell), k = Math.floor((z - this.gz0) / this.cell);
    return [i < 0 ? 0 : i > n ? n : i, k < 0 ? 0 : k > n ? n : k];
  }
  /** Boxes whose XZ footprint may touch the rectangle [x0,x1]x[z0,z1] (deduplicated). */
  query(x0, z0, x1, z1, out = this._tmpList) {
    out.length = 0;
    const st = ++this._stamp;
    const [i0, k0] = this._cellOf(x0, z0), [i1, k1] = this._cellOf(x1, z1);
    for (let k = k0; k <= k1; k++) for (let i = i0; i <= i1; i++) {
      const c = this.grid[k * this.gn + i];
      for (let j = 0; j < c.length; j++) { const b = c[j]; if (b._s !== st) { b._s = st; out.push(b); } }
    }
    return out;
  }

  /** Highest box top at (x,z) with top <= y + tol (and the box covering the point within radius r). -Infinity if none. */
  groundY(x, z, y, r = 0, tol = 0.05) {
    let best = -Infinity, kind = null;
    const list = this.query(x - r, z - r, x + r, z + r, []);
    for (const b of list) {
      if (b.y1 > y + tol || b.y1 <= best) continue;
      if (x + r < b.x0 || x - r > b.x1 || z + r < b.z0 || z - r > b.z1) continue;
      best = b.y1; kind = b.kind;
    }
    this.lastGroundKind = kind;
    return best;
  }

  /** Is the point inside any box (footprint grown by `pad` horizontally)? */
  pointInside(x, y, z, pad = 0) {
    const list = this.query(x - pad, z - pad, x + pad, z + pad, []);
    for (const b of list) if (x > b.x0 - pad && x < b.x1 + pad && y > b.y0 && y < b.y1 && z > b.z0 - pad && z < b.z1 + pad) return b;
    return null;
  }

  /**
   * Vertical cylinder (feet at pos, radius r, height h) vs boxes. Mutates pos {x,y,z} and vel {x,y,z}.
   * st: { grounded, groundKind, wallNx, wallNz, ceiling, stepped } (written). dtStep: the sub-step length (for landing tolerance).
   */
  collide(pos, vel, r, h, st, dtStep = 1 / 120) {
    st.grounded = false; st.ceiling = false; st.hitWall = false; st.wallNx = 0; st.wallNz = 0; st.groundKind = null;
    const list = this.query(pos.x - r - 0.6, pos.z - r - 0.6, pos.x + r + 0.6, pos.z + r + 0.6);
    for (let pass = 0; pass < 3; pass++) {
      let moved = false;
      for (let j = 0; j < list.length; j++) {
        const b = list[j];
        const py = pos.y;
        if (py >= b.y1 || py + h <= b.y0) continue;
        const cx = pos.x < b.x0 ? b.x0 : pos.x > b.x1 ? b.x1 : pos.x;
        const cz = pos.z < b.z0 ? b.z0 : pos.z > b.z1 ? b.z1 : pos.z;
        let dx = pos.x - cx, dz = pos.z - cz;
        const d2 = dx * dx + dz * dz;
        if (d2 >= r * r) continue;
        // candidate resolutions
        const up = b.y1 - py;                 // push up onto the top
        const down = py + h - b.y0;           // push down below
        let hpen, nx, nz;
        if (d2 > EPS) {
          const d = Math.sqrt(d2); hpen = r - d; nx = dx / d; nz = dz / d;
        } else {
          // centre inside the footprint: exit through the nearest side
          const ex0 = pos.x - b.x0, ex1 = b.x1 - pos.x, ez0 = pos.z - b.z0, ez1 = b.z1 - pos.z;
          const m = Math.min(ex0, ex1, ez0, ez1);
          if (m === ex0) { nx = -1; nz = 0; } else if (m === ex1) { nx = 1; nz = 0; } else if (m === ez0) { nx = 0; nz = -1; } else { nx = 0; nz = 1; }
          hpen = m + r;
        }
        const stepTol = Math.max(0.55, -vel.y * dtStep * 1.5 + 0.06);
        const canUp = up <= stepTol && vel.y <= 6;
        const canDown = vel.y > 0 && down <= vel.y * dtStep * 1.5 + 0.08;
        if (canUp && (up <= 0.55 || up < hpen + 0.25)) {
          pos.y = b.y1;
          if (vel.y < 0) vel.y = 0;
          st.grounded = true; st.groundKind = b.kind; st.groundBox = b;
          if (up > 0.06) st.stepped = true;
        } else if (canDown && down < hpen + 0.1) {
          pos.y = b.y0 - h;
          if (vel.y > 0) vel.y = 0;
          st.ceiling = true;
        } else {
          pos.x += nx * (hpen + 1e-4); pos.z += nz * (hpen + 1e-4);
          const vn = vel.x * nx + vel.z * nz;
          if (vn < 0) { vel.x -= nx * vn; vel.z -= nz * vn; }
          st.hitWall = true; st.wallNx = nx; st.wallNz = nz;
        }
        moved = true;
      }
      if (!moved) break;
    }
    // support probe (standing still on a top: gravity sinks us a hair each step, but be robust)
    if (!st.grounded && vel.y <= 0.01) {
      const g = this.groundY(pos.x, pos.z, pos.y, r * 0.7, 0.04);
      if (g > -Infinity && pos.y - g < 0.04) { pos.y = g; if (vel.y < 0) vel.y = 0; st.grounded = true; st.groundKind = this.lastGroundKind; }
    }
    return st;
  }

  /** Nearest vertical wall within `reach` of the cylinder side (mid-body). Returns {nx, nz, dist, box} or null. */
  wallProbe(pos, r, reach = 0.45, y0 = 0.4, y1 = 1.5) {
    let best = null;
    const list = this.query(pos.x - r - reach, pos.z - r - reach, pos.x + r + reach, pos.z + r + reach, []);
    for (const b of list) {
      if (pos.y + y1 <= b.y0 || pos.y + y0 >= b.y1) continue;
      const cx = Math.max(b.x0, Math.min(pos.x, b.x1)), cz = Math.max(b.z0, Math.min(pos.z, b.z1));
      const dx = pos.x - cx, dz = pos.z - cz, d = Math.hypot(dx, dz);
      if (d < EPS) continue;
      const gap = d - r;
      if (gap > reach) continue;
      if (b.y1 - pos.y < 1.2) continue; // too low to kick off (that's a ledge)
      if (!best || gap < best.dist) best = { nx: dx / d, nz: dz / d, dist: gap, box: b };
    }
    return best;
  }

  /** Ray vs boxes. dir must be normalized. Returns {dist, point:[x,y,z], normal:[x,y,z], box} or null. */
  raycast(ox, oy, oz, dx, dy, dz, maxDist = 500, out = null) {
    const ex = ox + dx * maxDist, ez = oz + dz * maxDist;
    const list = this.query(Math.min(ox, ex), Math.min(oz, ez), Math.max(ox, ex), Math.max(oz, ez), this._rayList || (this._rayList = []));
    let best = maxDist, hitB = null, hn = 0;
    const ix = 1 / (Math.abs(dx) < 1e-12 ? 1e-12 : dx), iy = 1 / (Math.abs(dy) < 1e-12 ? 1e-12 : dy), iz = 1 / (Math.abs(dz) < 1e-12 ? 1e-12 : dz);
    for (let j = 0; j < list.length; j++) {
      const b = list[j];
      let t1 = (b.x0 - ox) * ix, t2 = (b.x1 - ox) * ix;
      let tmin = Math.min(t1, t2), tmax = Math.max(t1, t2), ax = 0;
      t1 = (b.y0 - oy) * iy; t2 = (b.y1 - oy) * iy;
      let a = Math.min(t1, t2), c = Math.max(t1, t2);
      if (a > tmin) { tmin = a; ax = 1; }
      if (c < tmax) tmax = c;
      t1 = (b.z0 - oz) * iz; t2 = (b.z1 - oz) * iz;
      a = Math.min(t1, t2); c = Math.max(t1, t2);
      if (a > tmin) { tmin = a; ax = 2; }
      if (c < tmax) tmax = c;
      if (tmax < 0 || tmin > tmax || tmin >= best) continue;
      if (tmin < 0) continue; // origin inside: ignore (shots from inside geometry pass out)
      best = tmin; hitB = b; hn = ax;
    }
    if (!hitB) return null;
    const r = out || {};
    r.dist = best; r.box = hitB;
    r.point = [ox + dx * best, oy + dy * best, oz + dz * best];
    r.normal = hn === 0 ? [dx > 0 ? -1 : 1, 0, 0] : hn === 1 ? [0, dy > 0 ? -1 : 1, 0] : [0, 0, dz > 0 ? -1 : 1];
    return r;
  }

  lineOfSight(a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], d = Math.hypot(dx, dy, dz);
    if (d < 1e-4) return true;
    return !this.raycast(a[0], a[1], a[2], dx / d, dy / d, dz / d, d - 0.05);
  }

  /** Walkable top surfaces (boxes big enough to stand on, with headroom). */
  surfaces() {
    if (this._surfaces) return this._surfaces;
    const out = [];
    for (const b of this.boxes) {
      if (b.x1 - b.x0 < 1.6 || b.z1 - b.z0 < 1.6) continue;
      const cx = (b.x0 + b.x1) / 2, cz = (b.z0 + b.z1) / 2;
      if (this.pointInside(cx, b.y1 + 0.3, cz, 0) && this.pointInside(b.x0 + 0.5, b.y1 + 0.3, b.z0 + 0.5, 0) && this.pointInside(b.x1 - 0.5, b.y1 + 0.3, b.z1 - 0.5, 0)) continue; // capped by another box
      out.push(b);
    }
    return (this._surfaces = out);
  }
  /** Jump pad under feet (grounded at pad height, within radius). */
  padAt(x, y, z) {
    for (const p of this.pads) {
      if (Math.abs(y - p.p[1]) > 0.35) continue;
      const dx = x - p.p[0], dz = z - p.p[2];
      if (dx * dx + dz * dz <= p.r * p.r) return p;
    }
    return null;
  }
  spawn(side) { return this.spawns[side ? 1 : 0]; }
}

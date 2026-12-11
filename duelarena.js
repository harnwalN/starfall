// STARFALL: SKYFALL DUEL — arena layouts (pure data, no DOM): axis-aligned colliders, jump pads, updraft lifts,
// pickup pads, spawns, hazard gaps, kill-zone / barrier limits, plus fast collision (vertical capsule vs AABBs) and
// ray casts. Both online peers build the exact same arena from the variant key. The renderer (duelworld.js) draws
// the very same boxes, so what you see is what you collide with.
//
// Units: meters, +Y up. Both layouts are multi-tier citadels on a solid foundation deck (tiers at ~0 / 8 / 16 / 26 /
// 38 m): falling off a ledge drops you to a lower tier, never into the void — only a couple of small, railed and
// glowing HAZARD GAPS in the foundation open onto the cloud sea. Layouts are mirror-symmetric in X and in Z (so every
// spawn, pickup and route has exact twins — fair for 1v1, 2v2 and 4-pilot brawls); each piece below is written once
// for the x >= 0, z >= 0 quadrant (or centred on an axis) and mirrored automatically, identical copies deduplicated.

export const DUEL_GRAVITY = 24;
export const TIERS = [0, 8, 16, 26, 38];
export const RAIL_H = 1.0;   // railings: low enough to hop over on purpose (a standing jump clears ~1.45 m)
const RAIL_T = 0.3;

export const ARENAS = {
  sunspire: { key: 'sunspire', name: 'SUNSPIRE', description: 'A hardlight citadel above the cloud sea at sunset — corner towers with interior floors, a ring causeway, crossing bridges, a sky lance to the east perches and the spire crown on top.' },
  halo: { key: 'halo', name: 'TWIN HALO', description: 'Two stacked halo rings around a beacon island at dusk — glass lanes, a high span, a sky bridge between the halos and pylon caps over everything.' },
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

// ------------------------------------------------------------------------------------------------ layout kit
// box kinds: 'deck' | 'stone' | 'metal' | 'glass' | 'pillar' | 'trim' | 'core' | 'rail' | 'wall' | 'step'
function B(x0, x1, y0, y1, z0, z1, kind = 'stone', extra) {
  return Object.assign({ x0: Math.min(x0, x1), x1: Math.max(x0, x1), y0: Math.min(y0, y1), y1: Math.max(y0, y1), z0: Math.min(z0, z1), z1: Math.max(z0, z1), kind }, extra || {});
}
const q = (v) => Math.round(v * 1000) / 1000;
const mx = (b) => Object.assign({}, b, { x0: -b.x1, x1: -b.x0 });
const mz = (b) => Object.assign({}, b, { z0: -b.z1, z1: -b.z0 });
const boxKey = (b) => [q(b.x0), q(b.x1), q(b.y0), q(b.y1), q(b.z0), q(b.z1), b.kind].join(',');
const ptKey = (p) => p.map(q).join(',');

/** Collects layout pieces for one quadrant and mirrors them in X and Z (dedupe identical copies). */
class Kit {
  constructor(bound, ceil) {
    this.bound = bound; this.ceil = ceil;
    this.boxes = []; this.keys = new Set();
    this.lifts = []; this.liftKeys = new Set();
    this.pads = []; this.padKeys = new Set();
    this.items = []; this.itemKeys = new Set();
    this.holes = []; this.holeKeys = new Set();
    this.steps = []; this.stepKeys = new Set();   // stair step centres (bot nav hints)
  }
  _addBox(b) { const k = boxKey(b); if (this.keys.has(k)) return; this.keys.add(k); this.boxes.push(b); }
  /** Add a box and its X / Z / XZ mirrors. */
  box(x0, x1, y0, y1, z0, z1, kind, extra) {
    const b = B(x0, x1, y0, y1, z0, z1, kind, extra);
    for (const v of [b, mx(b), mz(b), mz(mx(b))]) this._addBox(v);
    return this;
  }
  _mirrorPts(p) { return [[p[0], p[1], p[2]], [-p[0], p[1], p[2]], [p[0], p[1], -p[2]], [-p[0], p[1], -p[2]]]; }
  lift(x, z, r, y0, y1, name = 'UPDRAFT') {
    for (const [px, , pz] of this._mirrorPts([x, 0, z])) { const k = ptKey([px, pz, r, y0, y1]); if (this.liftKeys.has(k)) continue; this.liftKeys.add(k); this.lifts.push({ x: px, z: pz, r, y0, y1, name }); }
    return this;
  }
  pad(p, t, extra = 3) {
    for (const s of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
      const P = [p[0] * s[0], p[1], p[2] * s[1]], T = [t[0] * s[0], t[1], t[2] * s[1]];
      const k = ptKey(P); if (this.padKeys.has(k)) continue; this.padKeys.add(k); this.pads.push({ p: P, t: T, extra });
    }
    return this;
  }
  item(kind, item, p) {
    for (const P of this._mirrorPts(p)) { const k = ptKey(P); if (this.itemKeys.has(k)) continue; this.itemKeys.add(k); this.items.push({ kind, item, p: P }); }
    return this;
  }
  /** A railed hazard gap in the foundation deck (opens onto the cloud sea). */
  hole(x0, x1, z0, z1) {
    const h = B(x0, x1, -50, 0, z0, z1, 'void');
    for (const v of [h, mx(h), mz(h), mz(mx(h))]) { const k = boxKey(v); if (this.holeKeys.has(k)) continue; this.holeKeys.add(k); this.holes.push(v); }
    return this;
  }
  /** Railing along X at z in [z0,z1] (thickness), from x0 to x1, standing on y; openings = [[a,b], ...] along x. */
  railX(x0, x1, z0, z1, y, openings = [], h = RAIL_H) { for (const [a, b] of spans(x0, x1, openings)) this.box(a, b, y, y + h, z0, z1, 'rail'); return this; }
  railZ(z0, z1, x0, x1, y, openings = [], h = RAIL_H) { for (const [a, b] of spans(z0, z1, openings)) this.box(x0, x1, y, y + h, a, b, 'rail'); return this; }
  /**
   * Deck slab x0..x1 / z0..z1 whose top is at y (thickness t), with optional railings:
   * rails: { n: openings|true|false, s, e, w } (n = +z side, s = -z, e = +x, w = -x; true = closed rail).
   */
  deck(x0, x1, z0, z1, y, opts = {}) {
    const t = opts.t ?? 1, kind = opts.kind || 'stone';
    this.box(x0, x1, y - t, y, z0, z1, kind, opts.name ? { name: opts.name } : undefined);
    this.rails(x0, x1, z0, z1, y, opts.rails || {});
    return this;
  }
  rails(x0, x1, z0, z1, y, R) {
    const op = (v) => (v === true ? [] : v);
    if (R.n) this.railX(x0, x1, z1 - RAIL_T, z1, y, op(R.n));
    if (R.s) this.railX(x0, x1, z0, z0 + RAIL_T, y, op(R.s));
    const za = R.s ? z0 + RAIL_T : z0, zb = R.n ? z1 - RAIL_T : z1;
    if (R.e) this.railZ(za, zb, x1 - RAIL_T, x1, y, op(R.e));
    if (R.w) this.railZ(za, zb, x0, x0 + RAIL_T, y, op(R.w));
    return this;
  }
  /** Deck with a rectangular hatch cut out (for an updraft shaft). */
  deckHatch(x0, x1, z0, z1, y, hx0, hx1, hz0, hz1, opts = {}) {
    const t = opts.t ?? 1, kind = opts.kind || 'stone', ex = opts.name ? { name: opts.name } : undefined;
    this.box(x0, x1, y - t, y, z0, hz0, kind, ex);
    this.box(x0, x1, y - t, y, hz1, z1, kind, ex);
    this.box(x0, hx0, y - t, y, hz0, hz1, kind, ex);
    this.box(hx1, x1, y - t, y, hz0, hz1, kind, ex);
    return this;
  }
  /** Square ring deck centred (cx, cz): outer half-size o, inner half-size i, top y. */
  ring(cx, cz, o, i, y, opts = {}) {
    const t = opts.t ?? 1, kind = opts.kind || 'stone', ex = opts.name ? { name: opts.name } : undefined;
    this.box(cx - o, cx + o, y - t, y, cz + i, cz + o, kind, ex);
    this.box(cx - o, cx + o, y - t, y, cz - o, cz - i, kind, ex);
    this.box(cx + i, cx + o, y - t, y, cz - i, cz + i, kind, ex);
    this.box(cx - o, cx - i, y - t, y, cz - i, cz + i, kind, ex);
    return this;
  }
  /**
   * Wall along `axis` ('x': runs along x, thickness in z) from a0 to a1, thickness c0..c1, height y0..y1, with
   * openings [{a0, a1, y0, y1}] (doors / windows) cut out.
   */
  wall(axis, a0, a1, c0, c1, y0, y1, openings = [], kind = 'wall') {
    const cuts = new Set([a0, a1]);
    for (const o of openings) { cuts.add(Math.max(a0, Math.min(a1, o.a0))); cuts.add(Math.max(a0, Math.min(a1, o.a1))); }
    const xs = [...cuts].sort((a, b) => a - b);
    for (let k = 0; k < xs.length - 1; k++) {
      const s = xs[k], e = xs[k + 1];
      if (e - s < 1e-6) continue;
      const holes = openings.filter((o) => o.a0 <= s + 1e-6 && o.a1 >= e - 1e-6).map((o) => [Math.max(y0, o.y0), Math.min(y1, o.y1)]).sort((a, b) => a[0] - b[0]);
      for (const [ya, yb] of spans(y0, y1, holes)) {
        if (axis === 'x') this.box(s, e, ya, yb, c0, c1, kind); else this.box(c0, c1, ya, yb, s, e, kind);
      }
    }
    return this;
  }
  /**
   * Stairs (solid stepped block from yBase up): steps of `rise` (0.5 m) and `tread` (1 m) along `axis`, starting at a0
   * and climbing in direction dir (+1 / -1), across c0..c1, from y0 (first step top = y0 + rise) to y1.
   */
  stairs(axis, a0, dir, c0, c1, y0, y1, opts = {}) {
    const rise = opts.rise || 0.5, tread = opts.tread || 1, base = opts.base ?? 0;
    const n = Math.round((y1 - y0) / rise);
    for (let i = 0; i < n; i++) {
      const s = a0 + dir * i * tread, e = a0 + dir * (i + 1) * tread, top = y0 + rise * (i + 1);
      if (axis === 'x') this.box(s, e, base, top, c0, c1, 'step'); else this.box(c0, c1, base, top, s, e, 'step');
      const cm = (s + e) / 2, cc = (c0 + c1) / 2;
      for (const P of this._mirrorPts(axis === 'x' ? [cm, top, cc] : [cc, top, cm])) { const k = ptKey(P); if (!this.stepKeys.has(k)) { this.stepKeys.add(k); this.steps.push(P); } }
    }
    return this;
  }
  /** The foundation deck over the whole arena, with the hazard gaps cut out (+ a closed railing around each gap). */
  foundation(y = 0, t = 1.5) {
    const Bd = this.bound;
    const holes = this.holes;
    const zs = [...new Set([-Bd, Bd, ...holes.flatMap((h) => [h.z0, h.z1])])].sort((a, b) => a - b);
    const bands = [];
    for (let k = 0; k < zs.length - 1; k++) {
      const z0 = zs[k], z1 = zs[k + 1];
      const cut = holes.filter((h) => h.z0 <= z0 + 1e-6 && h.z1 >= z1 - 1e-6).map((h) => [h.x0, h.x1]).sort((a, b) => a[0] - b[0]);
      bands.push({ z0, z1, xs: spans(-Bd, Bd, cut) });
    }
    // merge consecutive bands with identical x spans
    const merged = [];
    for (const b of bands) {
      const last = merged[merged.length - 1];
      if (last && JSON.stringify(last.xs) === JSON.stringify(b.xs) && Math.abs(last.z1 - b.z0) < 1e-6) last.z1 = b.z1; else merged.push({ ...b });
    }
    for (const b of merged) for (const [x0, x1] of b.xs) this._addBox(B(x0, x1, y - t, y, b.z0, b.z1, 'deck', { name: 'FOUNDATION' }));
    for (const h of holes) {
      const o = RAIL_T;
      this._addBox(B(h.x0 - o, h.x1 + o, y, y + RAIL_H, h.z1, h.z1 + o, 'rail', { hazard: true }));
      this._addBox(B(h.x0 - o, h.x1 + o, y, y + RAIL_H, h.z0 - o, h.z0, 'rail', { hazard: true }));
      this._addBox(B(h.x1, h.x1 + o, y, y + RAIL_H, h.z0, h.z1, 'rail', { hazard: true }));
      this._addBox(B(h.x0 - o, h.x0, y, y + RAIL_H, h.z0, h.z1, 'rail', { hazard: true }));
    }
    return this;
  }
}
/** [lo, hi] minus the sorted / possibly overlapping intervals `cut` -> list of remaining [a, b] spans. */
function spans(lo, hi, cut) {
  const out = [];
  let a = lo;
  for (const [c0, c1] of [...cut].sort((p, r) => p[0] - r[0])) {
    if (c1 <= a) continue;
    if (c0 > a) out.push([a, Math.min(c0, hi)]);
    a = Math.max(a, c1);
    if (a >= hi) break;
  }
  if (a < hi) out.push([a, hi]);
  return out.filter(([s, e]) => e - s > 1e-6);
}

// ------------------------------------------------------------------------------------------------ SUNSPIRE
function sunspire() {
  const K = new Kit(60, 52);
  K.hole(50, 56, -3, 3);                                                     // east / west hazard gaps
  K.foundation();
  // ---- centre: spire, crown (38), crown terrace (26), spire balcony (16)
  K.box(-3, 3, 0, 37.2, -3, 3, 'core', { name: 'SPIRE' });
  K.box(-4.5, 4.5, 37.2, 38, -4.5, 4.5, 'metal', { name: 'CROWN' });
  K.box(2.6, 4.5, 38, 38.8, 3.9, 4.5, 'trim').box(3.9, 4.5, 38, 38.8, 1.2, 3.9, 'trim');     // crown corner lips
  K.ring(0, 0, 8, 3, 26, { kind: 'metal', name: 'CROWN TERRACE' });
  K.railX(0, 8, 7.7, 8, 26).railZ(2, 7.7, 7.7, 8, 26);                     // terrace rails (east side open for the sky lance)
  K.ring(0, 0, 12, 3, 16, { name: 'SPIRE BALCONY' });
  K.railX(2, 12, 11.7, 12, 16).railZ(2, 11.7, 11.7, 12, 16);              // balcony rails (bridges join on the axes)
  K.box(4.6, 6.6, 0, 1.3, -1, 1, 'trim').box(-1, 1, 0, 1.3, 4.6, 6.6, 'trim');                // spire plinth cover
  K.box(8, 9, 0, 15, 8, 9, 'pillar');                                       // balcony supports
  // ---- updraft lifts around the spire
  K.lift(14, 14, 1.3, 0, 16, 'BALCONY UPDRAFT');                            // courtyard -> spire balcony (16)
  K.lift(10, 7, 1.1, 16, 26, 'TERRACE UPDRAFT');                            // balcony -> crown terrace (26)
  K.lift(0, 6.2, 1.0, 26, 38, 'CROWN UPDRAFT');                             // terrace -> crown (38)
  // ---- north: ring causeway (8), gatehouse (8), watch (16) over the spawn alcove, crossing bridge (16)
  K.deck(-32, 32, 36, 40, 8, { name: 'NORTH CAUSEWAY' });
  K.railX(0, 32, 36, 36.3, 8, [[8, 12]]).railX(10, 32, 39.7, 40, 8);
  K.deck(-10, 10, 40, 50, 8, { name: 'GATEHOUSE' });
  K.railZ(40, 50, 9.7, 10, 8).railX(0, 10, 49.7, 50, 8, [[6.5, 10]]);
  K.box(5.5, 6.5, 0, 7, 40.5, 41.5, 'pillar').box(5.5, 6.5, 0, 7, 48.5, 49.5, 'pillar');
  K.stairs('z', 20, 1, 8, 12, 0, 8);                                        // courtyard -> causeway (x = +-8..12)
  K.stairs('z', 41, 1, 6.5, 9.5, 8, 16);                                    // gatehouse -> watch
  K.deck(-6.5, 6.5, 45, 57, 16, { name: 'NORTH WATCH' });
  K.railX(2, 6.5, 45, 45.3, 16).railX(0, 6.5, 56.7, 57, 16).railZ(45.3, 55, 6.2, 6.5, 16);
  K.box(-1.6, 1.6, 16, 17.2, 52.5, 53.2, 'trim');                           // watch cover
  K.deck(-2, 2, 12, 45, 16, { kind: 'glass', name: 'SPIRE BRIDGE' });
  K.railZ(12, 45, 1.7, 2, 16);
  // ---- east: stairs (0-8), causeway (8), lookout (16), sky lance (26) to the east perch, hazard gap below
  K.deck(36, 40, -32, 32, 8, { name: 'EAST CAUSEWAY' });
  K.railZ(0, 32, 36, 36.3, 8, [[0, 2]]).railZ(0, 32, 39.7, 40, 8);
  K.stairs('x', 20, 1, -2, 2, 0, 8);                                        // courtyard -> east causeway
  K.deck(12, 20, -2, 2, 16, { kind: 'glass', name: 'LOOKOUT BRIDGE' });
  K.railX(12, 20, 1.7, 2, 16);
  K.deck(20, 30, -6, 6, 16, { kind: 'metal', name: 'EAST LOOKOUT' });
  K.railX(20, 30, 5.7, 6, 16).railZ(2, 5.7, 20, 20.3, 16).railZ(0, 5.7, 29.7, 30, 16);
  K.box(22, 23, 0, 15, 4.5, 5.5, 'pillar').box(28, 29, 0, 15, 4.5, 5.5, 'pillar');
  K.box(23, 24.4, 16, 17.3, -1, 1, 'trim');                                 // lookout cover
  K.deck(8, 40, -2, 2, 26, { kind: 'glass', name: 'SKY LANCE' });
  K.railX(8, 40, 1.7, 2, 26);
  K.deck(40, 48, -5, 5, 26, { kind: 'metal', name: 'EAST PERCH' });
  K.railX(40, 48, 4.7, 5, 26).railZ(0, 4.7, 47.7, 48, 26).railZ(2, 4.7, 40, 40.3, 26);
  K.box(44.5, 45.5, 26, 27.4, -2, 2, 'trim');                               // perch cover
  K.lift(44, 9, 1.2, 0, 26, 'PERCH UPDRAFT');                               // courtyard -> east perch (26)
  // ---- corner towers: ground hall (0-7), terrace + upper room (8-15), roof (16), shaft updraft 0 -> 16
  const win = (a0, a1, y = 0) => ({ a0, a1, y0: y + 1.3, y1: y + 2.5 });
  const door = (a0, a1, y = 0) => ({ a0, a1, y0: y, y1: y + 3.2 });
  K.wall('x', 32, 48, 32, 32.6, 0, 7, [door(38, 42), win(34, 36.5), win(43.5, 46)]);
  K.wall('z', 32.6, 48, 32, 32.6, 0, 7, [door(38, 42), win(34, 36.5), win(43.5, 46)]);
  K.wall('x', 32.6, 48, 47.4, 48, 0, 7, [win(35, 38), win(42, 45)]);
  K.wall('z', 32.6, 47.4, 47.4, 48, 0, 7, [win(35, 38), win(42, 45)]);
  K.deckHatch(32, 48, 32, 48, 8, 42.6, 45.4, 42.6, 45.4, { name: 'TOWER TERRACE' });
  K.wall('x', 38, 48, 38, 38.6, 8, 15, [door(39.5, 42, 8), win(44, 46.5, 8)]);
  K.wall('z', 38.6, 48, 38, 38.6, 8, 15, [door(41, 43.5, 8), win(45, 47, 8)]);
  K.wall('x', 38.6, 48, 47.4, 48, 8, 15, [win(40, 43, 8), win(44.5, 46.5, 8)]);
  K.wall('z', 38.6, 47.4, 47.4, 48, 8, 15, [win(40, 43, 8)]);
  K.railZ(32, 38, 47.7, 48, 8).railX(32, 38, 47.7, 48, 8);
  K.railZ(32.3, 47.7, 32, 32.3, 8, [[36, 40]]).railX(32, 48, 32, 32.3, 8, [[36, 40]]);
  K.deckHatch(38, 48, 38, 48, 16, 42.6, 45.4, 42.6, 45.4, { kind: 'metal', name: 'TOWER ROOF' });
  K.rails(38, 48, 38, 48, 16, { n: true, s: true, e: true, w: true });
  K.lift(44, 44, 1.2, 0, 16, 'TOWER SHAFT');
  K.box(34, 36, 0, 1.4, 40, 40.6, 'trim');                                  // hall cover
  // sky perch (26) in each corner, exposed, reached by the roof pad
  K.deck(50, 57, 50, 57, 26, { kind: 'metal', name: 'SKY PERCH' });
  K.box(52, 55, 26, 27.2, 50, 50.6, 'trim').box(50, 50.6, 26, 27.2, 52, 55, 'trim');
  K.pad([40.5, 16, 40.5], [53.5, 26, 53.5], 2.5);                            // tower roof -> sky perch
  K.pad([24, 0, 48], [35, 8, 35], 2.5);                                     // courtyard -> tower terrace
  K.pad([38, 8, 12], [25, 16, 3], 2.5);                                     // east causeway -> lookout
  // ---- courtyard cover (L0)
  K.box(20, 22.4, 0, 2.2, 24, 26.4, 'metal').box(26, 27.6, 0, 1.4, 14, 18, 'trim');
  K.box(14, 20, 0, 1.2, 50, 50.6, 'trim').box(46, 47.4, 0, 2.4, 16, 22, 'metal');
  K.box(26, 28.4, 0, 2.2, 44, 46.4, 'metal');
  // ---- pickups (all axis pairs for weapons — exposed power weapons up high)
  K.item('weapon', 'smg', [0, 0, 28]);
  K.item('weapon', 'scatter', [38, 0, 0]);
  K.item('weapon', 'coil', [0, 0, 46]);
  K.item('weapon', 'lobber', [0, 8, 44]);
  K.item('weapon', 'swarm', [38, 8, 0]);
  K.item('weapon', 'helix', [0, 16, 30]);
  K.item('weapon', 'disc', [25, 16, 0]);
  K.item('weapon', 'vortex', [0, 16, 50]);
  K.item('weapon', 'flak', [5.5, 26, 0]);
  K.item('weapon', 'rail', [42.5, 26, 0]);
  K.item('health', 'health', [35, 0, 35]);
  K.item('health', 'health', [16, 0, 0]);
  K.item('armor', 'armor', [0, 0, 8]);
  K.item('armor', 'armor', [0, 8, 38]);
  const spawns = [{ p: [0, 0, 54], yaw: 0 }, { p: [0, 0, -54], yaw: Math.PI }];
  return finish(K, { power: { p: [0, 38, 0] }, spawns, killY: -22 });
}

// ------------------------------------------------------------------------------------------------ TWIN HALO
function halo() {
  const K = new Kit(60, 52);
  K.hole(-3, 3, 52, 57);                                                    // north / south hazard gaps behind the halos
  K.foundation();
  // ---- halo (centre 0, +-32): L1 ring (8), well stairs, well updrafts, high halo (26), pylons, pylon balconies (16), caps (38)
  K.ring(0, 32, 15, 10, 8, { name: 'HALO RING' });
  K.railX(0, 15, 17, 17.3, 8, [[7, 11]]).railX(0, 15, 46.7, 47, 8).railZ(17.3, 46.7, 14.7, 15, 8, [[24, 28]]);
  K.railX(0, 10, 21.7, 22, 8).railX(0, 10, 42, 42.3, 8, [[6.5, 10]]).railZ(22, 42.3, 10, 10.3, 8);
  K.stairs('z', 26, 1, 6.5, 10, 0, 8);                                      // well -> ring (north strip)
  K.lift(0, 24.2, 1.2, 0, 8, 'WELL UPDRAFT');
  K.lift(0, 39.8, 1.2, 0, 8, 'WELL UPDRAFT');
  K.box(-1.2, 1.2, 0, 1.3, 31.4, 32, 'trim');                               // well cover
  K.ring(0, 32, 10, 6.5, 26, { kind: 'metal', name: 'HIGH HALO' });
  K.railX(2, 10, 22, 22.3, 26).railX(0, 10, 41.7, 42, 26).railZ(22.3, 41.7, 9.7, 10, 26);
  K.railX(0, 6.5, 25.5, 25.8, 26).railX(0, 6.5, 38.2, 38.5, 26).railZ(25.8, 38.2, 6.5, 6.8, 26);
  K.lift(12.5, 32, 1.1, 8, 26, 'HALO UPDRAFT');                             // ring -> high halo
  K.box(11, 15, 0, 37.2, 49, 53, 'core', { name: 'PYLON' });
  K.deck(8, 19, 47.5, 55, 16, { kind: 'metal', name: 'PYLON BALCONY' });
  K.rails(8, 19, 47.5, 55, 16, { n: true, s: true, e: true, w: true });
  K.box(10, 16, 37.2, 38, 48, 54, 'metal', { name: 'PYLON CAP' });
  K.box(10, 12, 38, 39, 53.4, 54, 'trim');
  K.lift(17.6, 51, 1.0, 16, 38, 'PYLON UPDRAFT');
  K.pad([5, 8, 44.5], [9.6, 16, 51], 2.5);                                   // ring -> pylon balcony
  // ---- ring link + shelf walk (8) to the east shelf
  K.deck(15, 48, 24, 28, 8, { name: 'RING LINK' });
  K.railX(15, 48, 27.7, 28, 8).railX(15, 44, 24, 24.3, 8);
  K.deck(44, 48, 13, 24, 8, { name: 'SHELF WALK' });
  K.railZ(13, 24.3, 44, 44.3, 8).railZ(13, 27.7, 47.7, 48, 8);
  K.box(30, 31, 0, 7, 25.5, 26.5, 'pillar');
  // ---- centre: island (8), beacon (16), lanes to the halos, high span (16), sky bridge (26)
  K.deck(-12, 12, -8, 8, 8, { name: 'BEACON ISLAND' });
  K.railX(0, 12, 7.7, 8, 8, [[7, 11]]).railZ(0, 7.7, 11.7, 12, 8, [[0, 2]]);
  K.box(-2.5, 2.5, 0, 15, -2.5, 2.5, 'core', { name: 'BEACON' });
  K.deck(-6, 6, -6, 6, 16, { kind: 'metal', name: 'BEACON TOP' });
  K.railX(0, 6, 5.7, 6, 16).railZ(0, 5.7, 5.7, 6, 16, [[0, 2]]);
  K.lift(0, 6.9, 0.9, 8, 16, 'BEACON UPDRAFT');
  K.deck(7, 11, 8, 17, 8, { kind: 'glass', name: 'GLASS LANE' });
  K.railZ(8, 17, 7, 7.3, 8).railZ(8, 17, 10.7, 11, 8);
  K.stairs('x', 28, -1, -2, 2, 0, 8);                                       // courtyard -> island (east / west)
  K.box(5, 6, 0, 7, 6, 7, 'pillar');
  K.deck(6, 42, -2, 2, 16, { kind: 'glass', name: 'HIGH SPAN' });
  K.railX(6, 42, 1.7, 2, 16);
  K.deck(-2, 2, -22, 22, 26, { kind: 'glass', name: 'SKY BRIDGE' });
  K.railZ(0, 22, 1.7, 2, 26);
  // ---- east shelf (8) + balcony (16) over it, stairs up from the courtyard
  K.deck(44, 56, -13, 13, 8, { name: 'EAST SHELF' });
  K.railZ(0, 12.7, 55.7, 56, 8).railX(48, 56, 12.7, 13, 8).railZ(0, 12.7, 44, 44.3, 8, [[9, 12]]);
  K.stairs('x', 28, 1, 9, 12, 0, 8);                                        // courtyard -> east shelf
  K.deck(42, 52, -7, 7, 16, { kind: 'metal', name: 'EAST BALCONY' });
  K.railX(42, 52, 6.7, 7, 16).railZ(0, 6.7, 51.7, 52, 16).railZ(2, 6.7, 42, 42.3, 16);
  K.box(46, 47, 8, 15, 4.5, 5.5, 'pillar');
  K.box(49, 50.2, 16, 17.3, -1.5, 1.5, 'trim');                             // balcony cover
  K.lift(49, 9, 1.0, 8, 16, 'SHELF UPDRAFT');
  K.box(51, 53, 8, 9.4, -3, 3, 'metal');                                    // shelf cover
  // ---- courtyard cover (L0) + rescue pads
  K.box(20, 22.4, 0, 2.2, 40, 42.4, 'metal').box(36, 37.4, 0, 2.4, 4, 7.5, 'metal');
  K.box(24, 26, 0, 1.3, 14, 14.6, 'trim').box(52, 54.4, 0, 2.2, 30, 32.4, 'metal');
  K.box(18, 19.4, 0, 1.4, 3, 7, 'trim');
  K.pad([30, 0, 38], [28, 8, 26], 2.5);                                     // courtyard -> ring link
  K.pad([53, 0, 20], [52.5, 8, 10.5], 2.5);                                     // courtyard -> east shelf
  // ---- pickups
  K.item('weapon', 'smg', [0, 0, 13]);
  K.item('weapon', 'scatter', [0, 0, 35.5]);
  K.item('weapon', 'coil', [9, 8, 0]);
  K.item('weapon', 'lobber', [0, 8, 44.5]);
  K.item('weapon', 'disc', [50, 8, 0]);
  K.item('weapon', 'swarm', [4, 16, 0]);
  K.item('weapon', 'helix', [25, 16, 0]);
  K.item('weapon', 'vortex', [47, 16, 0]);
  K.item('weapon', 'flak', [0, 26, 40.2]);
  K.item('weapon', 'rail', [0, 26, 12]);
  K.item('health', 'health', [12.5, 8, 19.5]);
  K.item('health', 'health', [38, 0, 0]);
  K.item('armor', 'armor', [13, 38, 51]);
  const spawns = [{ p: [0, 0, 30], yaw: 0 }, { p: [0, 0, -30], yaw: Math.PI }];
  return finish(K, { power: { p: [0, 26, 0] }, spawns, killY: -22 });
}

function finish(K, L) {
  const boxes = K.boxes;
  boxes.forEach((b, i) => { b.id = i; });
  const pads = [];
  for (const d of K.pads) {
    const p = d.p.slice();
    const v = padVelocity([p[0], p[1] + 0.05, p[2]], d.t, DUEL_GRAVITY, d.extra ?? 3);
    pads.push({ id: pads.length, p, t: d.t.slice(), r: 1.0, v: v.slice(0, 3), flight: v[3] });
  }
  const items = K.items.map((it, i) => ({ id: i, kind: it.kind, item: it.item, p: it.p.slice() }));
  const lifts = K.lifts.map((l, i) => Object.assign({ id: i }, l));
  return { boxes, pads, items, lifts, holes: K.holes, steps: K.steps, power: L.power, spawns: L.spawns, bound: K.bound, ceil: K.ceil, killY: L.killY };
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
    this.lifts = L.lifts; this.holes = L.holes; this.steps = L.steps;
    // recovery spots (brawl falls): standable foundation points around each hazard gap
    this.recoverSpots = [];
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
    for (const h of this.holes) {
      const cx = (h.x0 + h.x1) / 2, cz = (h.z0 + h.z1) / 2;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const x = cx + dx * ((h.x1 - h.x0) / 2 + 3), z = cz + dz * ((h.z1 - h.z0) / 2 + 3);
        if (Math.abs(x) > this.bound - 1.5 || Math.abs(z) > this.bound - 1.5) continue;
        const g = this.groundY(x, z, 1, 0.5);
        if (Math.abs(g) < 0.05 && !this.pointInside(x, 1, z, 0.6)) this.recoverSpots.push({ p: [x, 0, z], yaw: Math.atan2(x, z) });
      }
    }
    for (const s of this.spawns) this.recoverSpots.push({ p: s.p.slice(), yaw: s.yaw });
  }
  /** Updraft column containing the point (feet), or null. Lifts carry pilots from y0 up to a hover just above y1. */
  liftAt(x, y, z) {
    const L = this.lifts;
    for (let i = 0; i < L.length; i++) {
      const l = L[i];
      if (y < l.y0 - 0.25 || y > l.y1 + 3.2) continue;
      const dx = x - l.x, dz = z - l.z;
      if (dx * dx + dz * dz <= l.r * l.r) return l;
    }
    return null;
  }
  /** Is (x, z) over one of the hazard gaps? */
  overHazard(x, z, pad = 0) {
    for (const h of this.holes) if (x > h.x0 - pad && x < h.x1 + pad && z > h.z0 - pad && z < h.z1 + pad) return h;
    return null;
  }
  /** Out-of-bounds recovery (brawl): the nearest safe spot to where the pilot fell. */
  recoverPoint(x, z) {
    let best = this.recoverSpots[0], bd = Infinity;
    for (const s of this.recoverSpots) { const d = Math.hypot(s.p[0] - x, s.p[2] - z); if (d < bd) { bd = d; best = s; } }
    return best || this.spawns[0];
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

  /**
   * Ray vs boxes. dir must be normalized. Returns {dist, point:[x,y,z], normal:[x,y,z], box} or null.
   * Walks the broad-phase grid cell by cell along the ray (2D DDA) and stops as soon as the nearest hit lies before
   * the next cell boundary, so long rays across a busy multi-tier arena only test the boxes they actually pass.
   */
  raycast(ox, oy, oz, dx, dy, dz, maxDist = 500, out = null) {
    const c = this.cell, n = this.gn;
    let cx = Math.floor((ox - this.gx0) / c), cz = Math.floor((oz - this.gz0) / c);
    if (cx < 0 || cz < 0 || cx >= n || cz >= n) return this._raycastRect(ox, oy, oz, dx, dy, dz, maxDist, out);
    const st = ++this._stamp;
    const ix = 1 / (Math.abs(dx) < 1e-12 ? 1e-12 : dx), iy = 1 / (Math.abs(dy) < 1e-12 ? 1e-12 : dy), iz = 1 / (Math.abs(dz) < 1e-12 ? 1e-12 : dz);
    const sx = dx > 0 ? 1 : -1, sz = dz > 0 ? 1 : -1;
    let tmx = Math.abs(dx) < 1e-12 ? Infinity : (this.gx0 + (cx + (dx > 0 ? 1 : 0)) * c - ox) / dx;
    let tmz = Math.abs(dz) < 1e-12 ? Infinity : (this.gz0 + (cz + (dz > 0 ? 1 : 0)) * c - oz) / dz;
    const tdx = Math.abs(dx) < 1e-12 ? Infinity : c / Math.abs(dx), tdz = Math.abs(dz) < 1e-12 ? Infinity : c / Math.abs(dz);
    let best = maxDist, hitB = null, hn = 0;
    for (;;) {
      const list = this.grid[cz * n + cx];
      for (let j = 0; j < list.length; j++) {
        const b = list[j];
        if (b._s === st) continue;
        b._s = st;
        let t1 = (b.x0 - ox) * ix, t2 = (b.x1 - ox) * ix;
        let tmin = t1 < t2 ? t1 : t2, tmax = t1 < t2 ? t2 : t1, ax = 0;
        t1 = (b.y0 - oy) * iy; t2 = (b.y1 - oy) * iy;
        let a = t1 < t2 ? t1 : t2, cc = t1 < t2 ? t2 : t1;
        if (a > tmin) { tmin = a; ax = 1; }
        if (cc < tmax) tmax = cc;
        t1 = (b.z0 - oz) * iz; t2 = (b.z1 - oz) * iz;
        a = t1 < t2 ? t1 : t2; cc = t1 < t2 ? t2 : t1;
        if (a > tmin) { tmin = a; ax = 2; }
        if (cc < tmax) tmax = cc;
        if (tmax < 0 || tmin > tmax || tmin >= best) continue;
        if (tmin < 0) continue; // origin inside: ignore (shots from inside geometry pass out)
        best = tmin; hitB = b; hn = ax;
      }
      const tNext = tmx < tmz ? tmx : tmz;
      if (best <= tNext || tNext >= maxDist) break;
      if (tmx < tmz) { cx += sx; tmx += tdx; } else { cz += sz; tmz += tdz; }
      if (cx < 0 || cz < 0 || cx >= n || cz >= n) break;
    }
    if (!hitB) return null;
    const r = out || {};
    r.dist = best; r.box = hitB;
    r.point = [ox + dx * best, oy + dy * best, oz + dz * best];
    r.normal = hn === 0 ? [dx > 0 ? -1 : 1, 0, 0] : hn === 1 ? [0, dy > 0 ? -1 : 1, 0] : [0, 0, dz > 0 ? -1 : 1];
    return r;
  }

  /** Reference ray cast over every box under the ray's bounding rectangle (rays starting outside the grid). */
  _raycastRect(ox, oy, oz, dx, dy, dz, maxDist = 500, out = null) {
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

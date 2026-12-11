// STARFALL: SKYFALL DUEL — solo opponent. Waypoint graph over the arena (walk links on surfaces, jetpack air links
// validated by simulating the bot's own flight controller, jump-pad links), item / power-up goals, strafing,
// dashes, occasional grapples and led, difficulty-scaled aim. Pure logic: drives a DuelPilot like a player would.
import * as THREE from 'three';
import { DuelPilot, MOVE } from './duelpilot.js';
import { DUEL_WEAPONS, WEAPON_ORDER, projSpeed } from './duelweapons.js';

export const BOT_LEVELS = {
  easy: { name: 'ROOKIE', reaction: 0.42, aimErr: 2.8, turn: 230, cone: 4.5, lead: 0.55, strafe: 0.55, dashOnHit: 0.12, dashRand: 0.0, jetDodge: 0.1, grapple: 0.15, railMin: 0.55, hunt: 6, pickSmart: 0.5, burst: 0.6 },
  normal: { name: 'VETERAN', reaction: 0.27, aimErr: 1.35, turn: 420, cone: 3.0, lead: 0.85, strafe: 0.8, dashOnHit: 0.35, dashRand: 0.06, jetDodge: 0.25, grapple: 0.3, railMin: 0.8, hunt: 4, pickSmart: 0.8, burst: 0.85 },
  ace: { name: 'ACE', reaction: 0.16, aimErr: 0.6, turn: 720, cone: 2.0, lead: 1.0, strafe: 1.0, dashOnHit: 0.6, dashRand: 0.14, jetDodge: 0.4, grapple: 0.45, railMin: 0.92, hunt: 2.5, pickSmart: 1, burst: 1 },
};

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const wrapAngle = (a) => { a = (a + Math.PI) % (Math.PI * 2); if (a < 0) a += Math.PI * 2; return a - Math.PI; };

// ------------------------------------------------------------------------------------------------ flight control
/** World-space steering toward point T for pilot P. Returns { wx, wz, jump, jet, dash } (wx/wz world move direction, |.|<=1).
 *  In the air it tracks a desired velocity (speed limited by the stopping distance), so it brakes and cancels drift. */
export function steerToward(P, T, opts = {}) {
  const p = P.position, v = P.velocity;
  const dx = T[0] - p.x, dz = T[2] - p.z, dy = T[1] - p.y;
  const hd = Math.hypot(dx, dz);
  const out = { wx: 0, wz: 0, jump: false, jet: false, dash: false };
  const ux = hd > 1e-3 ? dx / hd : 0, uz = hd > 1e-3 ? dz / hd : 0;
  const air = !P.grounded;
  if (!air) {
    if (hd > 0.35) { out.wx = ux; out.wz = uz; }
    if (opts.fly && (dy > 0.6 || hd > 2)) out.jump = true;
    return out;
  }
  // ---- vertical: hold a margin above the target, cushion falls using the jet's stopping distance
  let alt = T[1] + clamp(hd * 0.12, 0.8, 3.5);
  if (opts.blocked) alt = Math.max(alt, p.y + 3);
  const stopDrop = v.y < 0 ? (v.y * v.y) / (2 * (MOVE.JET_UP * MOVE.JET_RESCUE - MOVE.GRAV)) : 0;
  if (hd > 1.2) out.jet = p.y < alt || p.y - stopDrop < alt - 0.3;
  else out.jet = p.y < T[1] + 0.2 || (v.y < -7 && p.y - stopDrop < T[1] + 0.5);
  if (P.fuel <= 0) out.jet = false;
  // ---- horizontal: desired velocity toward T
  const brakeA = 12;
  let sp = Math.min(opts.vmax || 16, Math.sqrt(2 * brakeA * Math.max(0, hd - 0.25)));
  if (opts.blocked) sp = Math.min(sp, 3);
  let gx = ux, gz = uz;
  if (dy > 2 && p.y < T[1] - 0.5 && hd < 6) {
    // under the target: rise first — or, with a ceiling overhead (under its platform), slide out from beneath it
    if (P._col && P._col.ceiling || (opts.arena && opts.arena.pointInside(p.x, p.y + 2.3, p.z, 0.4))) { gx = -ux; gz = -uz; sp = 6; out.jet = true; }
    else sp = Math.min(sp, 2);
  }
  const dvx = gx * sp - v.x, dvz = gz * sp - v.z, dl = Math.hypot(dvx, dvz);
  if (dl > 1e-3) { const k = Math.min(1, dl / 2) / dl; out.wx = dvx * k; out.wz = dvz * k; }
  const vh = Math.hypot(v.x, v.z);
  if (opts.allowDash && hd > 16 && vh < 9 && P.dashCharges > 0 && p.y > T[1] + 0.5 && !opts.blocked) out.dash = true;
  return out;
}

/** Convert a world move direction into the pilot-local mx/mz for a given yaw. */
export function worldToLocal(wx, wz, yaw) {
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw), rx = Math.cos(yaw), rz = -Math.sin(yaw);
  return [wx * rx + wz * rz, wx * fx + wz * fz];
}

// ------------------------------------------------------------------------------------------------ lift riding
/** Steering for an updraft ride from the column base to a landing node `to`: step in, ride up, step off at the top. */
export function liftSteer(P, lift, to) {
  const p = P.position;
  const inCol = Math.hypot(p.x - lift.x, p.z - lift.z) < lift.r;
  if (P.grounded && Math.abs(p.y - lift.y0) < 0.6 && (!inCol || Math.hypot(P.velocity.x, P.velocity.z) > 3)) {
    // walk in, slowing down near the column so momentum doesn't carry us straight through it
    const s = steerToward(P, [lift.x, lift.y0, lift.z], {});
    const d = Math.hypot(p.x - lift.x, p.z - lift.z);
    if (d < 4) { const k = Math.max(0.2, d / 4); s.wx *= k; s.wz *= k; }
    return s;
  }
  if (p.y < to.y + 0.9 && (inCol || P.lift)) {
    // ride: hold the centre of the column
    const dx = lift.x - p.x, dz = lift.z - p.z, d = Math.hypot(dx, dz);
    const sp = Math.min(4, d * 3), vx = d > 1e-3 ? dx / d * sp : 0, vz = d > 1e-3 ? dz / d * sp : 0;
    const dvx = vx - P.velocity.x, dvz = vz - P.velocity.z, dl = Math.hypot(dvx, dvz);
    return { wx: dl > 1e-3 ? dvx / Math.max(1, dl) : 0, wz: dl > 1e-3 ? dvz / Math.max(1, dl) : 0, jump: false, jet: false, dash: false };
  }
  if (P.grounded && P.groundKind === 'rail') {
    // perched on a railing at the top: keep walking away from the column, off the rail
    const dx = to.x - lift.x, dz = to.z - lift.z, d = Math.hypot(dx, dz) || 1;
    return { wx: dx / d, wz: dz / d, jump: false, jet: false, dash: false };
  }
  const s = steerToward(P, [to.x, to.y, to.z], { fly: true });
  if (p.y > to.y + 0.3) s.jet = P.velocity.y < -6; // glide off the top, cushion only if dropping hard
  return s;
}

// ------------------------------------------------------------------------------------------------ nav graph
const NAV_CACHE = new Map();

/** Binary min-heap keyed by .f */
class Heap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(x) { const a = this.a; a.push(x); let i = a.length - 1; while (i > 0) { const j = (i - 1) >> 1; if (a[j].f <= x.f) break; a[i] = a[j]; i = j; } a[i] = x; }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      let i = 0; const n = a.length;
      for (;;) {
        const l = 2 * i + 1, r = l + 1; let m = i, mf = last.f;
        if (l < n && a[l].f < mf) { m = l; mf = a[l].f; }
        if (r < n && a[r].f < mf) { m = r; mf = a[r].f; }
        if (m === i) break;
        a[i] = a[m]; i = m;
      }
      a[i] = last;
    }
    return top;
  }
}

export class DuelNav {
  constructor(arena) {
    this.arena = arena;
    this.nodes = []; this.edges = [];
  }
  static for(arena) {
    let n = NAV_CACHE.get(arena.variant);
    if (!n) { n = new DuelNav(arena); n.build(); NAV_CACHE.set(arena.variant, n); }
    else if (n.arena !== arena) { const m = Object.create(DuelNav.prototype); Object.assign(m, n); m.arena = arena; n = m; }
    return n;
  }

  build() {
    const A = this.arena;
    const t0 = Date.now();
    // ---- nodes: grid samples on every standable top, stair steps, items / power / spawns, pads, lift bases
    const nodes = this.nodes = [];
    for (const b of A.surfaces()) {
      const w = b.x1 - b.x0, d = b.z1 - b.z0;
      const nx = Math.max(1, Math.round((w - 1.4) / 5) + 1), nz = Math.max(1, Math.round((d - 1.4) / 5) + 1);
      for (let i = 0; i < nx; i++) for (let k = 0; k < nz; k++) {
        const x = nx === 1 ? (b.x0 + b.x1) / 2 : b.x0 + 0.7 + (w - 1.4) * i / (nx - 1);
        const z = nz === 1 ? (b.z0 + b.z1) / 2 : b.z0 + 0.7 + (d - 1.4) * k / (nz - 1);
        this._addNode(x, b.y1, z, b);
      }
    }
    for (const s of A.steps || []) this._addNode(s[0], s[1], s[2], null, { step: true });
    for (const it of A.items) this._addNode(it.p[0], it.p[1], it.p[2], null, { item: it.id });
    this._addNode(A.power.p[0], A.power.p[1], A.power.p[2], null, { power: true });
    for (const s of A.spawns) this._addNode(s.p[0], s.p[1], s.p[2], null);
    for (const pad of A.pads) this._addNode(pad.p[0], pad.p[1], pad.p[2], null, { pad: pad.id }, true);
    for (const l of A.lifts || []) this._addNode(l.x, l.y0, l.z, null, { lift: l.id }, true);
    for (const l of A.lifts || []) for (const q of this._liftExits(l)) this._addNode(q[0], q[1], q[2], null, { liftExit: l.id });
    for (const pad of A.pads) this._addNode(pad.t[0], pad.t[1], pad.t[2], null, { padLand: pad.id });
    for (const n of nodes) n.out = [];
    const special = (n) => n.pad !== undefined || n.lift !== undefined;
    // ---- walk links (you can walk onto a pad / into a lift, never "walk off" one)
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i], b = nodes[j];
      const hd = Math.hypot(a.x - b.x, a.z - b.z);
      if (hd > 7.5 || Math.abs(a.y - b.y) > 0.6) continue;
      if (special(a) && special(b)) continue;
      if (!this._walkable(a, b)) continue;
      if (!special(b)) this._link(b, a, 'walk', hd / MOVE.RUN);
      if (!special(a)) this._link(a, b, 'walk', hd / MOVE.RUN);
    }
    const sim = new DuelPilot(A, { id: 'navsim' });
    const coarse = MOVE.STEP; MOVE.STEP = 1 / 60; // nav validation flights run the pilot at a coarser physics step
    try {
      // ---- pad links (simulate the launch, land on the nearest node)
      for (const n of nodes) {
        if (n.pad === undefined) continue;
        const pad = A.pads[n.pad];
        sim.reset({ p: [pad.p[0], pad.p[1] + 0.02, pad.p[2]], yaw: 0 });
        let t = 0;
        for (; t < 5; t += 1 / 30) { sim.update(1 / 30, {}); sim.events.length = 0; if (t > 0.4 && sim.grounded && sim.speed < 0.5) break; if (!sim.alive) break; }
        if (!sim.alive) continue;
        const land = this.nearest(sim.position.x, sim.position.y, sim.position.z, 3, (m) => !special(m) && Math.abs(m.y - sim.position.y) < 0.3);
        if (land) this._link(n, land, 'pad', t + 0.2);
      }
      // ---- lift links: ride from the base and step off onto every tier the column passes (one landing per surface)
      for (const n of nodes) {
        if (n.lift === undefined) continue;
        const L = A.lifts[n.lift];
        const byBox = new Map();
        for (const m of nodes) {
          if (m.liftExit === L.id) { byBox.set(m, { m, hd: 0 }); continue; }
          if (special(m) || m.y < L.y0 + 2 || m.y > L.y1 + 0.6) continue;
          const hd = Math.hypot(m.x - L.x, m.z - L.z);
          if (hd < L.r + 0.5 || hd > L.r + 5 || A.pointInside(m.x, m.y + 0.5, m.z, 0.65)) continue;
          if (!A.lineOfSight([L.x, m.y + 1.9, L.z], [m.x, m.y + 1.2, m.z])) continue;
          const key = m.box || m;
          const cur = byBox.get(key);
          if (!cur || hd < cur.hd) byBox.set(key, { m, hd });
        }
        for (const { m } of byBox.values()) {
          const t = this.simulateLift(sim, L, m);
          if (t > 0) this._link(n, m, 'lift', t + 0.2);
        }
      }
      // ---- jet links between surfaces: best edge-to-edge hop per surface pair, only where the graph has no
      // comparably fast route yet; each validated by simulating the bot's own flight controller
      const surf = new Map();
      for (const n of nodes) if (n.box && !special(n) && !n.step) { if (!surf.has(n.box)) surf.set(n.box, []); surf.get(n.box).push(n); }
      const boxes = [...surf.keys()];
      const edgeNodes = new Map();
      for (const b of boxes) edgeNodes.set(b, surf.get(b).filter((n) => n.x - b.x0 < 2.6 || b.x1 - n.x < 2.6 || n.z - b.z0 < 2.6 || b.z1 - n.z < 2.6));
      const cands = [];
      const clearUp = (n, toY) => toY <= n.y + 1.9 || !A.raycast(n.x, n.y + 1.7, n.z, 0, 1, 0, toY - n.y - 1.7 + 0.8);
      for (const ba of boxes) for (const bb of boxes) {
        if (ba === bb) continue;
        const dy = bb.y1 - ba.y1;
        if (dy > 13 || dy < -30) continue;
        const gx = Math.max(0, ba.x0 - bb.x1, bb.x0 - ba.x1), gz = Math.max(0, ba.z0 - bb.z1, bb.z0 - ba.z1);
        if (Math.hypot(gx, gz) > 16) continue;
        let best = null, bs = Infinity;
        for (const b of edgeNodes.get(bb)) for (const a of surf.get(ba)) {
          const hd = Math.hypot(a.x - b.x, a.z - b.z);
          if (hd < 1.5 || hd > 16) continue;
          const sc = hd + Math.max(0, dy) * 0.5;
          if (sc >= bs) continue;
          if (!clearUp(a, Math.max(a.y, b.y) + 2.5) || !clearUp(b, Math.max(a.y, b.y) + 2)) continue;
          bs = sc; best = [a, b, hd];
        }
        if (best) cands.push({ a: best[0], b: best[1], hd: best[2], dy, sc: bs });
      }
      cands.sort((p, r) => p.sc - r.sc);
      let tried = 0, ok = 0;
      for (const c of cands) {
        if (tried >= 900) break;
        const est = c.hd / 9 + Math.max(0, c.dy) / 7 + 0.6;
        if (this.costWithin(c.a, c.b, est * 2 + 3)) continue;
        tried++;
        const t = this.simulateHop(sim, c.a, c.b);
        if (t > 0 && sim.fuel > 6) { ok++; const e = this._link(c.a, c.b, 'jet', t * 1.5 + 0.8 + Math.max(0, c.dy) * 0.05); e.fuel = 100 - sim.fuel; }
      }
      this.stats = { nodes: nodes.length, edges: this.edges.length, jetCands: cands.length, jetTried: tried, jetOk: ok, ms: 0 };
    } finally { MOVE.STEP = coarse; }
    this.stats.ms = Date.now() - t0;
    return this;
  }

  /** Step-off points for an updraft column: the closest clear standable spot on each tier it passes. */
  _liftExits(L) {
    const A = this.arena, out = [];
    const heights = [...new Set(A.surfaces().filter((b) => b.y1 >= L.y0 + 2 && b.y1 <= L.y1 + 0.01 &&
      Math.max(0, b.x0 - L.x, L.x - b.x1) < L.r + 3.5 && Math.max(0, b.z0 - L.z, L.z - b.z1) < L.r + 3.5).map((b) => b.y1))];
    for (const y of heights) {
      let best = null;
      for (let d = L.r + 1.2; d <= L.r + 4.2 && !best; d += 0.5) {
        for (let k = 0; k < 24; k++) {
          const a = k / 24 * Math.PI * 2, x = L.x + Math.cos(a) * d, z = L.z + Math.sin(a) * d;
          if (Math.abs(A.groundY(x, z, y + 0.1, 0.3) - y) > 1e-3) continue;
          if (A.pointInside(x, y + 0.5, z, 0.6) || A.pointInside(x, y + 1.3, z, 0.6) || A.pointInside(x, y + 1.9, z, 0.5)) continue;
          if (!A.lineOfSight([L.x, y + 2.6, L.z], [x, y + 1.4, z])) continue;
          if (A.liftAt(x, y + 0.05, z)) continue;
          best = [x, y, z]; break;
        }
      }
      if (best) out.push(best);
    }
    return out;
  }

  _addNode(x, y, z, box, extra, force) {
    const A = this.arena;
    if (!force) {
      if (A.pointInside(x, y + 0.3, z, 0.35) || A.pointInside(x, y + 1.0, z, 0.35) || A.pointInside(x, y + 1.7, z, 0.3)) return null;
      // not on a pad / in a lift column
      for (const p of A.pads) if (Math.hypot(x - p.p[0], z - p.p[2]) < 1.6 && Math.abs(y - p.p[1]) < 0.5) return null;
      if (A.liftAt && A.liftAt(x, y + 0.05, z)) return null;
      for (const l of A.lifts || []) if (Math.hypot(x - l.x, z - l.z) < l.r + 0.5 && y >= l.y0 - 0.3 && y <= l.y1 + 3.2) return null;
    }
    if (!box) {
      const g = A.groundY(x, z, y + 0.1, 0, 0.15);
      box = A.query(x, z, x, z, []).find((b) => Math.abs(b.y1 - g) < 1e-6 && x >= b.x0 && x <= b.x1 && z >= b.z0 && z <= b.z1) || null;
    }
    const n = Object.assign({ id: this.nodes.length, x, y, z, box, out: [] }, extra || {});
    this.nodes.push(n);
    return n;
  }
  _link(a, b, type, cost) { const e = { from: a, to: b, type, cost }; a.out.push(e); this.edges.push(e); return e; }

  _walkable(a, b) {
    const A = this.arena;
    const hd = Math.hypot(a.x - b.x, a.z - b.z), n = Math.max(2, Math.ceil(hd / 0.5));
    for (let i = 0; i <= n; i++) {
      const u = i / n, x = a.x + (b.x - a.x) * u, z = a.z + (b.z - a.z) * u, y = a.y + (b.y - a.y) * u;
      const g = A.groundY(x, z, y + 0.6, 0.15, 0);
      if (!(g > y - 0.6)) return false;
      for (const p of A.pads) {
        if (p.id === a.pad || p.id === b.pad) continue;
        if (Math.hypot(x - p.p[0], z - p.p[2]) < 1.5 && Math.abs(y - p.p[1]) < 0.6) return false;
      }
      for (const l of A.lifts || []) {
        if (l.id === a.lift || l.id === b.lift) continue;
        if (Math.hypot(x - l.x, z - l.z) < l.r + 0.5 && y >= l.y0 - 0.3 && y <= l.y1 + 3.2) return false;
      }
    }
    for (const hy of [0.8, 1.5]) if (!A.lineOfSight([a.x, a.y + hy, a.z], [b.x, b.y + hy, b.z])) return false;
    return true;
  }

  /** Is there a route a -> b in the graph cheaper than maxCost? (bounded Dijkstra) */
  costWithin(a, b, maxCost) {
    const dist = new Map([[a, 0]]);
    const H = new Heap(); H.push({ n: a, f: 0 });
    while (H.size) {
      const { n, f } = H.pop();
      if (n === b) return true;
      if (f > (dist.get(n) ?? Infinity)) continue;
      for (const e of n.out) {
        const g = f + e.cost;
        if (g > maxCost || g >= (dist.get(e.to) ?? Infinity)) continue;
        dist.set(e.to, g); H.push({ n: e.to, f: g });
      }
    }
    return false;
  }

  /** Run the flight controller from a to b; returns the time taken, or 0 on failure. */
  simulateHop(sim, a, b) {
    const A = this.arena;
    sim.reset({ p: [a.x, a.y, a.z], yaw: Math.atan2(-(b.x - a.x), -(b.z - a.z)) });
    const T = [b.x, b.y, b.z];
    const dt = 1 / 30;
    let blockedT = 0;
    const tMax = 3 + Math.hypot(b.x - a.x, b.z - a.z) / 8 + Math.abs(b.y - a.y) / 10;
    for (let t = 0; t < tMax; t += dt) {
      const blocked = !A.lineOfSight([sim.position.x, sim.position.y + 1, sim.position.z], [b.x, b.y + 1, b.z]);
      const s = steerToward(sim, T, { fly: true, blocked, allowDash: true, arena: A });
      const yaw = Math.atan2(-(b.x - sim.position.x), -(b.z - sim.position.z));
      const [mx, mz] = worldToLocal(s.wx, s.wz, yaw);
      sim.update(dt, { mx, mz, yaw, jump: s.jump, jumpHeld: s.jet || s.jump, shiftEdge: s.dash });
      sim.events.length = 0;
      if (!sim.alive || sim.lift) return 0;
      if (blocked) blockedT += dt; if (blockedT > 2) return 0;
      if (sim.grounded && t > 0.2) {
        const near = Math.hypot(sim.position.x - b.x, sim.position.z - b.z) < 1.6 && Math.abs(sim.position.y - b.y) < 0.35;
        if (near) return t;
        if (Math.abs(sim.position.y - b.y) > 0.35 && sim.position.y < b.y - 0.4 && t > 1.5 && sim.fuel < 1) return 0;
      }
    }
    return 0;
  }

  /** Ride lift L from its base to node `to`; returns the time taken, or 0 on failure. */
  simulateLift(sim, L, to) {
    sim.reset({ p: [L.x, L.y0 + 0.02, L.z], yaw: 0 });
    const dt = 1 / 30;
    for (let t = 0; t < 7; t += dt) {
      const s = liftSteer(sim, L, to);
      const [mx, mz] = worldToLocal(s.wx, s.wz, 0);
      sim.update(dt, { mx, mz, yaw: 0, jump: s.jump, jumpHeld: s.jet || s.jump });
      sim.events.length = 0;
      if (!sim.alive) return 0;
      if (sim.grounded && t > 0.3 && sim.groundKind !== 'rail') {
        if (Math.hypot(sim.position.x - to.x, sim.position.z - to.z) < 1.6 && Math.abs(sim.position.y - to.y) < 0.35) return t;
        if (Math.abs(sim.position.y - to.y) > 0.35) return 0;
      }
    }
    return 0;
  }

  nearest(x, y, z, maxD = Infinity, filter = null) {
    let best = null, bd = maxD;
    for (const n of this.nodes) {
      if (filter && !filter(n)) continue;
      const d = Math.hypot(n.x - x, (n.y - y) * 1.5, n.z - z);
      if (d < bd) { bd = d; best = n; }
    }
    return best;
  }
  /** Node the pilot stands on / next to (prefers same height + line of sight). */
  locate(p) {
    const ok = (n) => n.pad === undefined && n.lift === undefined;
    return this.nearest(p.x, p.y, p.z, 12, (n) => ok(n) && Math.abs(n.y - p.y) < 0.7 && this.arena.lineOfSight([p.x, p.y + 0.9, p.z], [n.x, n.y + 0.9, n.z]))
      || this.nearest(p.x, p.y, p.z, Infinity, ok);
  }

  /** A* from node a to node b; returns the edge list. */
  path(a, b) {
    if (!a || !b) return null;
    if (a === b) return [];
    const H = new Heap(), best = new Map();
    const h = (n) => Math.hypot(n.x - b.x, n.y - b.y, n.z - b.z) / 16;
    const start = { n: a, g: 0, f: h(a), e: null, prev: null };
    H.push(start); best.set(a, 0);
    while (H.size) {
      const cur = H.pop();
      if (cur.g > (best.get(cur.n) ?? Infinity)) continue;
      if (cur.n === b) {
        const out = [];
        for (let r = cur; r.e; r = r.prev) out.push(r.e);
        return out.reverse();
      }
      for (const e of cur.n.out) {
        const g = cur.g + e.cost;
        if (g >= (best.get(e.to) ?? Infinity)) continue;
        best.set(e.to, g);
        H.push({ n: e.to, g, f: g + h(e.to), e, prev: cur });
      }
    }
    return null;
  }
  /** Set of nodes reachable from node a. */
  reachable(a) {
    const seen = new Set([a]), q = [a];
    while (q.length) { const n = q.pop(); for (const e of n.out) if (!seen.has(e.to)) { seen.add(e.to); q.push(e.to); } }
    return seen;
  }
}

// ------------------------------------------------------------------------------------------------ bot brain
const _v = new THREE.Vector3(), _d = new THREE.Vector3();
/** Launch pitch that lands a projectile (speed v, gravity g) at horizontal distance dx, height dy (low arc), or null. */
export function ballisticPitch(v, g, dx, dy) {
  const r = v ** 4 - g * (g * dx * dx + 2 * dy * v * v);
  if (r < 0 || dx < 1e-3) return null;
  return Math.atan((v * v - Math.sqrt(r)) / (g * dx));
}

export class DuelBot {
  /** pilot: DuelPilot (with .arsenal); combat: DuelCombat (for fire); difficulty: 'easy'|'normal'|'ace' */
  constructor(pilot, arena, difficulty = 'normal', opts = {}) {
    this.P = pilot; this.arena = arena;
    this.L = BOT_LEVELS[difficulty] || BOT_LEVELS.normal;
    this.difficulty = BOT_LEVELS[difficulty] ? difficulty : 'normal';
    this.nav = opts.nav || DuelNav.for(arena);
    this.rnd = opts.rng || Math.random;
    this.reset();
  }
  reset() {
    this.path = null; this.pathI = 0; this.goal = null; this.goalKind = ''; this.replanT = 0;
    this.seen = false; this.seenT = 0; this.lastSeen = null; this.unseenT = 99;
    this.hist = []; // [t, x, y, z, vx, vy, vz]
    this.time = 0;
    this.err = [0, 0]; this.errV = [0, 0];
    this.strafe = this.rnd() < 0.5 ? 1 : -1; this.strafeT = 0;
    this.switchT = 0; this.reactT = 0;
    this.jetDodgeT = 0; this.lastHp = this.P.hp; this.hurtT = 9;
    this.edgeT = 0; this.stuckT = 0; this.lastPos = this.P.position.clone();
    this.grappling = false;
    this.fireHold = false;
  }

  /** ctx: { target (pilot/proxy), rules (DuelRules, optional), frozen } -> pilot input + trigger */
  think(dt, ctx) {
    const P = this.P, L = this.L, A = this.arena, T = ctx.target;
    this.time += dt;
    const inp = { mx: 0, mz: 0, yaw: P.yaw, pitch: P.pitch, jump: false, jumpHeld: false, sprint: false, shiftEdge: false, dash: false, crouch: false, grapple: false };
    let trigger = false;
    if (!P.alive || ctx.frozen) { this._aim(dt, T, inp, false); return { inp, trigger: false }; }
    // ---- perception (with reaction delay)
    const eye = P.eyePosition(_v);
    const tAlive = T && T.alive !== false;
    let vis = false;
    if (tAlive) {
      vis = A.lineOfSight([eye.x, eye.y, eye.z], [T.position.x, T.position.y + 1.3, T.position.z]) || A.lineOfSight([eye.x, eye.y, eye.z], [T.position.x, T.position.y + 0.6, T.position.z]);
      this.hist.push([this.time, T.position.x, T.position.y, T.position.z, T.velocity.x, T.velocity.y, T.velocity.z]);
      while (this.hist.length > 2 && this.hist[1][0] < this.time - 1) this.hist.shift();
    }
    if (vis && !this.seen) this.reactT = L.reaction * (0.8 + this.rnd() * 0.5);
    this.seen = vis;
    if (vis) { this.unseenT = 0; this.lastSeen = [T.position.x, T.position.y, T.position.z]; } else this.unseenT += dt;
    this.reactT = Math.max(0, this.reactT - dt);
    if (P.hp < this.lastHp - 0.5) this.hurtT = 0; else this.hurtT += dt;
    this.lastHp = P.hp;
    const W = P.arsenal;
    // ---- weapon choice
    const dist = tAlive ? P.position.distanceTo(T.position) : 30;
    this.switchT -= dt;
    if (W && this.switchT <= 0) {
      const best = this._bestWeapon(dist, vis, T);
      if (best && best !== W.cur && !W.charging && !W.salvo) { W.select(best); this.switchT = 1.1 + this.rnd() * 0.6; }
    }
    // ---- goal selection & movement
    let move = null; // world steer result
    const fight = vis && tAlive;
    const goal = this._chooseGoal(ctx, fight, dist);
    if (goal) { move = this._follow(dt, goal); if (move) move.src = 'follow:' + (this.path && this.path[this.pathI] ? this.path[this.pathI].type : 'none'); }
    if (fight && (!goal || this.goalKind === 'fight')) { move = this._combatMove(dt, T, dist, move); move.src = 'combat'; }
    if (!move && P.lift) {
      // drifting in an updraft without a plan: step off at the nearest landing near the top
      const L = P.lift;
      const ex = this.nav.nearest(L.x, L.y1, L.z, L.r + 6, (n) => n.liftExit === L.id) || this.nav.nearest(L.x, L.y1, L.z, L.r + 8, (n) => n.pad === undefined && n.lift === undefined && Math.abs(n.y - L.y1) < 0.6);
      if (ex) { move = liftSteer(P, L, ex); move.src = 'liftexit'; }
    }
    if (!move) move = { wx: 0, wz: 0, jump: false, jet: false, dash: false };
    // airborne over the void: unless a jet hop / pad ride with enough fuel is in progress, head for the best landing spot
    if (!P.grounded && !P.grapple) {
      const e = this.path && this.path[this.pathI];
      let onHop = !!e && (e.type === 'pad' || e.type === 'lift');
      if (e && e.type === 'jet') {
        const total = Math.max(1, Math.hypot(e.to.x - e.from.x, e.to.z - e.from.z) + Math.max(0, e.to.y - e.from.y));
        const left = Math.hypot(e.to.x - P.position.x, e.to.z - P.position.z) + Math.max(0, e.to.y - P.position.y);
        // distance from the hop's straight track (xz)
        const sx = e.to.x - e.from.x, sz = e.to.z - e.from.z, sl = Math.hypot(sx, sz) || 1;
        const off = Math.abs((P.position.x - e.from.x) * sz - (P.position.z - e.from.z) * sx) / sl;
        onHop = P.fuel + 4 >= (e.fuel || 60) * Math.min(1, left / total + 0.15) && off < 6 && this.edgeT < 5;
      }
      if (onHop) this.landT = null;
      else if (!this._ballisticSafe()) {
        if (!this.landT || this.landAge > 1.5) { this.landT = this._landingSpot(); this.landAge = 0; }
        this.landAge += dt;
        const land = this.landT;
        if (land) {
          move = steerToward(P, [land.x, land.y, land.z], { fly: true, arena: A }); move.src = 'land';
          this.path = null;
        }
      } else if (move && !(e && e.type === 'jet')) move.jet = move.jet && P.fuel > 45; // gliding to safe ground: save fuel
    } else this.landT = null;
    // dodges
    if (P.dashCharges > 0 && fight) {
      if ((this.hurtT < 0.1 && this.rnd() < L.dashOnHit) || this.rnd() < L.dashRand * dt) {
        let side = this.strafe;
        const tx = T.position.x - P.position.x, tz = T.position.z - P.position.z, l = Math.hypot(tx, tz) || 1;
        // only dash where there is floor to land on
        const okSide = (sd) => A.groundY(P.position.x - tz / l * sd * 7, P.position.z + tx / l * sd * 7, P.position.y + 0.5, 0.3) > P.position.y - 3;
        if (!okSide(side)) side = -side;
        if (okSide(side) && move.src !== 'land') { move.dashDirW = [-tz / l * side, tx / l * side]; move.dash = true; this.strafe = side; }
      }
    }
    if (fight && P.grounded && P.fuel > 70 && this.rnd() < L.jetDodge * dt && A.groundY(P.position.x, P.position.z, P.position.y + 0.1, 0.3) > A.killY) this.jetDodgeT = 0.35 + this.rnd() * 0.5;
    if (this.jetDodgeT > 0) { this.jetDodgeT -= dt; if (P.grounded) move.jump = true; move.jet = true; move.src = 'dodge'; }
    this._dbgMove = move;
    // ---- aim + trigger
    const aimed = this._aim(dt, T, inp, fight);
    if (fight && this.reactT <= 0 && W) trigger = this._trigger(aimed, dist);
    // ---- compose input (movement is relative to the aim yaw)
    const [mx, mz] = worldToLocal(move.wx, move.wz, inp.yaw);
    inp.mx = clamp(mx, -1, 1); inp.mz = clamp(mz, -1, 1);
    inp.sprint = !fight && P.grounded;
    inp.jump = !!move.jump; inp.jumpHeld = !!(move.jet || move.jump);
    if (move.dash) {
      if (move.dashDirW) { const [dx, dz] = worldToLocal(move.dashDirW[0], move.dashDirW[1], inp.yaw); inp.dash = true; inp.dashDir = [dx, dz]; }
      else inp.shiftEdge = true;
    }
    if (move.grapple) { inp.grapple = true; inp.aimO = move.grapple.o; inp.aimD = move.grapple.d; }
    if (move.crouch) inp.crouch = true;
    // stuck detection
    if (P.position.distanceTo(this.lastPos) < 0.05 && (Math.abs(inp.mx) + Math.abs(inp.mz)) > 0.3 && P.grounded) this.stuckT += dt; else this.stuckT = 0;
    this.lastPos.copy(P.position);
    if (this.stuckT > 0.8) { inp.jump = true; inp.jumpHeld = true; this.stuckT = 0; this.path = null; }
    return { inp, trigger };
  }

  /** Would we land on something if we stopped thrusting now? (ballistic prediction, 3 s) */
  _ballisticSafe() {
    const P = this.P, A = this.arena, p = P.position, v = P.velocity, g = MOVE.GRAV / 2;
    let py = p.y;
    for (let k = 1; k <= 30; k++) {
      const t = k * 0.1, x = p.x + v.x * t, z = p.z + v.z * t, y = p.y + v.y * t - g * t * t;
      const gy = A.groundY(x, z, Math.max(py, y) + 0.1, 0.2);
      if (gy > A.killY + 1 && y <= gy + 0.05) return true;
      if (y < A.killY + 2) return false;
      py = y;
    }
    return false;
  }

  /** Best emergency landing node: the one closest to where momentum carries us, among those we can still correct to. */
  _landingSpot() {
    const P = this.P, p = P.position, v = P.velocity, g = MOVE.GRAV, jetT = P.fuel / MOVE.FUEL_DRAIN;
    const climb = jetT * 7;
    let best = null, bs = Infinity, fb = null, fs = Infinity;
    for (const n of this.nav.nodes) {
      if (n.pad !== undefined) continue;
      const up = n.y - p.y;
      if (up > climb) continue;
      const drop = Math.max(0, -up);
      let t = (v.y + Math.sqrt(Math.max(0, v.y * v.y + 2 * g * drop))) / g;
      if (up > 0) t = up / 9 + 0.4;
      t = Math.min(t, 3) + jetT * 0.4;
      const px = p.x + v.x * Math.min(t, 1.2), pz = p.z + v.z * Math.min(t, 1.2);
      const miss = Math.hypot(n.x - px, n.z - pz);
      const corr = 0.5 * (jetT > 0.15 ? MOVE.JET_HACCEL : MOVE.AIR_ACCEL) * 0.7 * t * t;
      const s = miss + Math.max(0, up) * 0.8;
      if (miss <= corr && s < bs) { bs = s; best = n; }
      if (miss - corr < fs) { fs = miss - corr; fb = n; }
    }
    return best || fb;
  }

  _bestWeapon(d, vis, T) {
    const W = this.P.arsenal, P = this.P;
    const tAir = !!T && T.alive !== false && T.grounded === false;
    const below = !!T && T.position && T.position.y < P.position.y - 2.5;
    const score = (k) => {
      if (!W.has(k)) return -1;
      if (k === 'helix') return d < 30 ? 9 : d < 45 ? 6 : 0;
      if (k === 'coil') return d < 18 ? 9.5 : d < 23 ? 6 : 0;
      if (k === 'lobber') return d < 5 ? 1.5 : d < 30 ? (below ? 9.6 : 7.4) : 1;
      if (k === 'flak') return tAir && d < 60 ? 10.5 : d < 55 ? 7 : 3;
      if (k === 'vortex') return d < 6 ? 1.5 : d < 22 ? (T && T.grounded !== false ? 9.7 : 8.4) : d < 28 ? 7 : 2; // opener: drag a grounded foe out of cover
      if (k === 'scatter') return d < 9 ? 10 : d < 16 ? 4 : 0.5;
      if (k === 'smg') return d < 9 ? 7 : d < 28 ? 8 : 3;
      if (k === 'disc') return d < 9 ? 5 : d < 28 ? 8.5 : 4;
      if (k === 'swarm') return d < 6 ? 2 : d < 30 ? 8 : 6;
      if (k === 'rail') return d < 10 ? 2 : d < 22 ? 6 : 11;
      return d < 25 ? 5 : 6; // arc
    };
    let best = 'arc', bs = -1;
    for (const k of WEAPON_ORDER) { const s = score(k); if (s > bs) { bs = s; best = k; } }
    return best;
  }

  _chooseGoal(ctx, fight, dist) {
    const P = this.P, R = ctx.rules, T = ctx.target, L = this.L;
    this.replanT -= 1 / 60;
    // keep fighting if visible and not in urgent need
    const hpLow = P.hp + P.armor < 80;
    let want = null, kind = '';
    if (R && R.phase === 'live') {
      const items = R.items.filter((it) => it.up && R.canTake(1, it.id, P));
      const near = (it, w) => { const d = Math.hypot(it.p[0] - P.position.x, it.p[1] - P.position.y, it.p[2] - P.position.z); return d / w; };
      let best = null, bs = Infinity, cur = null, cs = Infinity;
      for (const it of items) {
        let w = 0;
        if (it.kind === 'health') w = hpLow ? 3 : P.hp < 120 ? 0.6 : 0;
        else if (it.kind === 'armor') w = P.armor < 50 ? 0.8 : 0.2;
        else if (it.kind === 'weapon') w = !P.arsenal.owned[it.item] ? ({ rail: 1.6, swarm: 1.4, disc: 1.3, smg: 1.0, scatter: 1.0, helix: 1.3, flak: 1.35, lobber: 1.2, vortex: 1.1, coil: 1.15 }[it.item] || 1) * L.pickSmart : 0.25;
        if (w <= 0) continue;
        const s = near(it, w);
        if (s < bs) { bs = s; best = it; }
        if (this.goalItem === it) { cur = it; cs = s; }
      }
      // hysteresis: stick with the item we are already heading for unless another is clearly better
      if (cur && cur !== best && cs < bs * 1.35) { best = cur; bs = cs; }
      if (R.power.up) { const s = Math.hypot(R.power.p[0] - P.position.x, R.power.p[1] - P.position.y, R.power.p[2] - P.position.z) / (1.8 * L.pickSmart); if (s < bs) { bs = s; best = { power: true, p: R.power.p }; } }
      // while fighting only detour for close / urgent items
      if (best && (!fight || bs < (hpLow ? 30 : 12))) { want = best.p; kind = best.power ? 'power' : 'item'; this.goalItem = best.power ? null : best; } else this.goalItem = null;
    }
    if (!want && T && T.alive !== false) {
      if (fight && dist < 38 && Math.abs(T.position.y - P.position.y) < 6) { this.goalKind = 'fight'; this.goal = null; return null; }
      // hunt: last seen position, or (after a while) the target itself
      const tp = this.unseenT > L.hunt || !this.lastSeen ? [T.position.x, T.position.y, T.position.z] : this.lastSeen;
      want = tp; kind = fight ? 'chase' : 'hunt';
    }
    if (!want) return null;
    // never re-plan mid-flight on a lift / pad / jet hop: finish the move first
    const e0 = this.path && this.path[this.pathI];
    const committed = !P.grounded && e0 && (e0.type === 'lift' || e0.type === 'pad' || e0.type === 'jet');
    if (!committed && (!this.goal || this.goalKind !== kind || Math.hypot(this.goal[0] - want[0], this.goal[1] - want[1], this.goal[2] - want[2]) > 3 || this.replanT <= 0 || !this.path)) {
      this.goal = want.slice(); this.goalKind = kind;
      this._plan();
    }
    return this.goal;
  }

  _plan() {
    const P = this.P;
    this.replanT = 1.2;
    const a = this.nav.locate(P.position);
    const b = this.nav.nearest(this.goal[0], this.goal[1], this.goal[2], Infinity, (n) => n.pad === undefined);
    this.path = this.nav.path(a, b);
    this.pathI = 0;
    this.edgeT = 0;
    if (this.path && this.path.length) {
      // skip the first node if we are already past it
      const e0 = this.path[0];
      if (Math.hypot(e0.from.x - P.position.x, e0.from.z - P.position.z) > 2.5 && P.grounded && e0.type === 'walk') {}
    }
  }

  _follow(dt, goal) {
    const P = this.P;
    if (!this.path) { if (P.grounded) this._plan(); if (!this.path) return null; }
    if (this.pathI >= this.path.length) {
      const d = Math.hypot(goal[0] - P.position.x, goal[2] - P.position.z);
      // only walk the last bit on the same level (never chase a point in mid-air)
      if (d < 0.5 || Math.abs(goal[1] - P.position.y) > 0.8 || !P.grounded) return null;
      return steerToward(P, goal, {});
    }
    const e = this.path[this.pathI];
    const to = e.to, T = [to.x, to.y, to.z];
    this.edgeT += dt;
    const hd = Math.hypot(to.x - P.position.x, to.z - P.position.z), dy = to.y - P.position.y;
    const arrived = hd < (e.type === 'walk' ? 1.2 : 1.4) && Math.abs(dy) < 0.6 && (P.grounded || e.type === 'walk');
    if (arrived) { this.pathI++; this.edgeT = 0; return this._follow(0, goal); }
    if (this.edgeT > (e.type === 'walk' ? 4 : e.type === 'lift' ? 9 : 7)) { this.path = null; return steerToward(P, T, { fly: true }); }
    if (e.type === 'lift') return liftSteer(P, this.arena.lifts[e.from.lift], to);
    if (e.type === 'pad') {
      // walk onto the pad, then ride it hands-off
      const pad = this.arena.pads[e.from.pad];
      const onTheWay = Math.hypot(pad.p[0] - P.position.x, pad.p[2] - P.position.z);
      if (P.grounded && onTheWay > 0.6 && Math.abs(P.position.y - pad.p[1]) < 0.5) return steerToward(P, pad.p, {});
      return { wx: 0, wz: 0, jump: false, jet: !P.grounded && P.velocity.y < -8 && P.position.y < to.y - 1, dash: false };
    }
    if (e.type === 'walk') {
      const s = steerToward(P, T, { fly: false });
      if (!P.grounded) {
        // knocked / slipped off a walk link: small hop back up, otherwise re-plan from where we are
        if (P.position.y < to.y - 0.3 && to.y - P.position.y < 2.5 && P.fuel > 25) s.jet = true;
        if (P.airT > 0.7) this.path = null;
      }
      return s;
    }
    // jet hop: take off from the validated spot (within ~0.7 m) once there is enough fuel for it
    if (P.grounded && this.edgeT < 3.5 && Math.hypot(e.from.x - P.position.x, e.from.z - P.position.z) > 0.7 && Math.abs(e.from.y - P.position.y) < 0.6) return steerToward(P, [e.from.x, e.from.y, e.from.z], {});
    if (P.grounded && this.edgeT < 3) {
      const need = Math.min(100, (e.fuel || 60) + 10);
      if (P.fuel < need) { this.edgeT = Math.max(0, this.edgeT - dt * 0.8); return steerToward(P, [e.from.x, e.from.y, e.from.z], {}); }
    }
    // jet hop: occasional grapple on big climbs
    const blocked = !this.arena.lineOfSight([P.position.x, P.position.y + 1, P.position.z], [to.x, to.y + 1, to.z]);
    const s = steerToward(P, T, { fly: true, blocked, allowDash: true, arena: this.arena });
    if (dy > 6 && P.grappleCd <= 0 && !P.grapple && this.edgeT < 0.6 && !this._grappleTried) {
      this._grappleTried = true;
      if (this.rnd() < this.L.grapple) {
        const eye = P.eyePosition(_d);
        const gx = to.x - eye.x, gy = to.y - 0.25 - eye.y, gz = to.z - eye.z, gl = Math.hypot(gx, gy, gz);
        const hit = this.arena.raycast(eye.x, eye.y, eye.z, gx / gl, gy / gl, gz / gl, MOVE.GRAPPLE_RANGE);
        if (hit && Math.hypot(hit.point[0] - to.x, hit.point[1] - to.y, hit.point[2] - to.z) < 3) s.grapple = { o: [eye.x, eye.y, eye.z], d: [gx / gl, gy / gl, gz / gl] };
      }
    }
    if (this.edgeT < 0.05) this._grappleTried = false;
    if (P.grapple) { s.jet = false; s.jump = false; if (P.position.y > to.y + 0.8 && hd < 4) s.jump = true; }
    return s;
  }

  _combatMove(dt, T, dist, fallback) {
    const P = this.P, L = this.L, A = this.arena;
    const W = DUEL_WEAPONS[P.arsenal ? P.arsenal.cur : 'arc'];
    const pref = { scatter: 6, smg: 13, disc: 15, swarm: 17, rail: 30, arc: 17, helix: 17, coil: 11, lobber: 16, flak: 24, vortex: 14 }[W.key] || 16;
    this.strafeT -= dt;
    if (this.strafeT <= 0) { this.strafe = this.rnd() < 0.7 ? -this.strafe : this.strafe; this.strafeT = 0.5 + this.rnd() * 1.1; }
    const tx = T.position.x - P.position.x, tz = T.position.z - P.position.z, l = Math.hypot(tx, tz) || 1;
    const ux = tx / l, uz = tz / l;
    const radial = dist > pref + 5 ? 1 : dist < pref - 4 ? -0.8 : 0;
    let wx = ux * radial + (-uz) * this.strafe * L.strafe, wz = uz * radial + ux * this.strafe * L.strafe;
    const wl = Math.hypot(wx, wz); if (wl > 1) { wx /= wl; wz /= wl; }
    // edge safety: don't run off a platform while strafing
    const safe = (x, z) => A.groundY(P.position.x + x * 1.8, P.position.z + z * 1.8, P.position.y + 0.5, 0.2) > P.position.y - 1.5;
    if (P.grounded && wl > 0.1 && !safe(wx, wz)) {
      this.strafe = -this.strafe;
      wx = ux * radial + (-uz) * this.strafe * L.strafe; wz = uz * radial + ux * this.strafe * L.strafe;
      if (!safe(wx, wz)) { wx = 0; wz = 0; }
    }
    const out = { wx, wz, jump: false, jet: false, dash: false };
    if (!P.grounded) {
      // airborne in a fight: hold altitude near the target, glide back toward ground below
      const g = A.groundY(P.position.x, P.position.z, P.position.y, 0.3);
      const ground = g > A.killY + 1;
      out.jet = (P.velocity.y < -5 && !(g > P.position.y - 6) && P.fuel > 0) || (ground && T.position.y > P.position.y + 2 && P.fuel > 45);
      if (!ground) { out.wx *= 0.3; out.wz *= 0.3; }
    } else if (T.position.y > P.position.y + 3 && P.fuel > 60 && this.rnd() < 0.02) out.jump = true;
    return out;
  }

  /** Turn toward the (delayed, led, noisy) aim point. Returns the angle (deg) between aim and the true target dir. */
  _aim(dt, T, inp, fight) {
    const P = this.P, L = this.L;
    if (!fight || !T || T.alive === false) {
      // look where we move / at the goal
      const v = P.velocity, hs = Math.hypot(v.x, v.z);
      if (hs > 2) inp.yaw = turnTo(P.yaw, Math.atan2(-v.x, -v.z), L.turn * 0.6 * Math.PI / 180 * dt);
      inp.pitch = P.pitch + clamp(-P.pitch, -dt, dt);
      return 180;
    }
    // delayed perception
    const tq = this.time - L.reaction * 0.5;
    let h = this.hist[this.hist.length - 1];
    for (let i = this.hist.length - 1; i >= 0; i--) { if (this.hist[i][0] <= tq) { h = this.hist[i]; break; } }
    const eye = P.eyePosition(_v);
    const W = DUEL_WEAPONS[P.arsenal ? P.arsenal.cur : 'arc'];
    const sp = projSpeed(W.key);
    // perceived position: the delayed sample extrapolated by its own velocity (only changes of motion surprise the bot)
    const lag = Math.max(0, this.time - h[0]);
    let ax = h[1] + h[4] * lag, ay = h[2] + h[5] * lag * 0.5 + (W.key === 'rail' && L.cone < 3 ? 1.45 : 1.05), az = h[3] + h[6] * lag;
    if (W.key === 'swarm' || W.key === 'disc' || W.key === 'flak') ay = h[2] + h[5] * lag * 0.5 + 0.8;
    if (W.key === 'lobber' || W.key === 'vortex') ay = h[2] + 0.3; // lob at the feet: splash does the rest
    if (Number.isFinite(sp)) {
      const d = Math.hypot(ax - eye.x, ay - eye.y, az - eye.z), tf = d / sp * (W.grav ? 1.15 : 1);
      ax += h[4] * tf * L.lead; ay += h[5] * tf * L.lead * 0.6; az += h[6] * tf * L.lead;
    }
    // smooth random aim error (grows with speeds)
    const tsp = Math.hypot(h[4], h[5], h[6]), msp = P.velocity.length();
    const errRad = L.aimErr * Math.PI / 180 * (1 + tsp / 30 + msp / 40);
    for (let k = 0; k < 2; k++) {
      this.errV[k] += ((this.rnd() * 2 - 1) * 6 - this.errV[k] * 3) * dt;
      this.err[k] = clamp(this.err[k] + this.errV[k] * dt, -1.5, 1.5);
    }
    const dx = ax - eye.x, dy = ay - eye.y, dz = az - eye.z, dd = Math.hypot(dx, dz);
    let basePitch = Math.atan2(dy, dd);
    if (W.grav) { const bp = ballisticPitch(W.speed, W.grav, dd, dy); basePitch = bp === null ? 0.7 : bp; }
    const wantYaw = Math.atan2(-dx, -dz) + this.err[0] * errRad, wantPitch = basePitch + this.err[1] * errRad * 0.7;
    const rate = L.turn * Math.PI / 180 * dt;
    inp.yaw = turnTo(P.yaw, wantYaw, rate);
    inp.pitch = clamp(P.pitch + clamp(wantPitch - P.pitch, -rate, rate), -1.4, 1.4);
    // angle between our new aim and the ideal (error-free) direction
    const tYaw = Math.atan2(-dx, -dz), tPitch = basePitch;
    return Math.hypot(wrapAngle(inp.yaw - tYaw) * Math.cos(tPitch), inp.pitch - tPitch) * 180 / Math.PI;
  }

  _trigger(aimErrDeg, dist) {
    const P = this.P, L = this.L, W = P.arsenal;
    const def = W.def;
    const ang = Math.atan2(0.6, Math.max(1, dist)) * 180 / Math.PI; // target angular radius
    const ok = aimErrDeg < Math.max(L.cone, ang * 1.2);
    if (def.charge) {
      if (W.charging) return W.charge < L.railMin || !ok; // hold until charged + on target, then release
      return ok;
    }
    if (def.key === 'scatter' && dist > 20) return false;
    if (def.key === 'swarm' && dist < 4) return false;
    if (def.key === 'coil') return dist < def.range - 1 && aimErrDeg < Math.max(L.cone * 2.2, 7);
    if (def.key === 'helix' && dist > def.range - 1) return false;
    if (def.key === 'lobber' && (dist < 3.5 || dist > 34)) return false;
    if (def.key === 'vortex' && (dist < 5 || dist > 30)) return false;
    if (def.key === 'flak' && dist > 62) return false;
    // bursts: rookies pause between bursts
    if (L.burst < 1) { this.burstT = (this.burstT || 0) + 1 / 60; if (this.burstT % 1.4 > 1.4 * L.burst) return false; }
    return ok;
  }
}

function turnTo(cur, want, maxStep) { return wrapAngle(cur + clamp(wrapAngle(want - cur), -maxStep, maxStep)); }

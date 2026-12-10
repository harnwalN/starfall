// STARFALL: SKYFALL DUEL — weapons (original designs), per-pilot arsenal (ammo / cooldown / charge / quick swap),
// hitscan traces and simulated projectiles (ricochet discs, homing micro-rockets, arc bolts) with splash + knockback.
// Pure logic (three.js math only): the same code runs the shooter's authoritative sim, the visual mirror of the
// opponent's shots online, the bots and the headless tests.
import * as THREE from 'three';

export const DUEL_WEAPONS = {
  arc: {
    key: 'arc', slot: 0, name: 'ARC PISTOL', short: 'ARC', type: 'proj', proj: 'bolt', speed: 150, dmg: 18, rate: 5, auto: true,
    spread: 0.003, airSpread: 1.6, pickup: Infinity, max: Infinity, life: 1.2, radius: 0.12, color: 0x7fe9ff,
    desc: 'Default sidearm. Fast semi-auto arc bolts — reliable at any range.',
  },
  smg: {
    key: 'smg', slot: 1, name: 'PULSE SMG', short: 'PULSE', type: 'hitscan', dmg: 7, head: 1.5, rate: 12, auto: true,
    spread: 0.026, airSpread: 1, pickup: 120, max: 200, range: 120, color: 0xb8ff6a,
    desc: 'High-rate pulse stream. Low damage per hit but no accuracy penalty while jetting.',
  },
  scatter: {
    key: 'scatter', slot: 2, name: 'PLASMA SCATTER', short: 'SCATTER', type: 'hitscan', pellets: 10, dmg: 8, head: 1.25, rate: 1.1, auto: true,
    spread: 0.07, airSpread: 1.25, pickup: 10, max: 16, range: 42, color: 0xff9a3c, kb: 1.1, selfKb: 11,
    desc: 'Close-range plasma burst. Huge knockback — fire it at the floor to blast yourself skyward.',
  },
  disc: {
    key: 'disc', slot: 3, name: 'RICOCHET DISC', short: 'DISC', type: 'proj', proj: 'disc', speed: 55, dmg: 45, rate: 1.4, auto: true,
    bounces: 3, pickup: 10, max: 16, life: 3.2, radius: 0.32, color: 0xd88cff, kb: 4,
    desc: 'Spinning hardlight disc that rebounds off walls up to three times. Cannot hurt you.',
  },
  swarm: {
    key: 'swarm', slot: 4, name: 'SWARM LAUNCHER', short: 'SWARM', type: 'proj', proj: 'rocket', count: 4, salvoGap: 0.085, speed: 38,
    dmg: 18, splash: 16, splashR: 3.6, kb: 3.6, selfMul: 0.4, rate: 0.9, auto: true, pickup: 8, max: 12, life: 4, radius: 0.18,
    turn: 1.7, cone: 0.25, color: 0xffd04a,
    desc: 'Four micro-rockets that curve toward whoever you aim near. Splash damage and knockback.',
  },
  rail: {
    key: 'rail', slot: 5, name: 'RAIL LANCE', short: 'LANCE', type: 'hitscan', charge: 1.0, dmgMin: 40, dmgMax: 120, head: 1.5, rate: 1 / 0.7,
    auto: false, pickup: 6, max: 10, range: 320, color: 0x5cf2ff, kb: 3,
    desc: 'Hold to charge, release to fire an instant beam. A full-charge headshot ends the round.',
  },
};
export const WEAPON_ORDER = ['arc', 'smg', 'scatter', 'disc', 'swarm', 'rail'];
export const projSpeed = (w) => (DUEL_WEAPONS[w] && DUEL_WEAPONS[w].speed) || Infinity;

export function mulberry32(a) {
  a = a >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------------------------------------------ arsenal
export class Arsenal {
  constructor() { this.reset(); }
  reset() {
    this.owned = { arc: true }; this.ammo = { arc: Infinity };
    for (const k of WEAPON_ORDER) if (k !== 'arc') { this.owned[k] = false; this.ammo[k] = 0; }
    this.cur = 'arc'; this.prev = 'arc';
    this.cd = 0; this.charge = 0; this.charging = false; this.switchT = 0;
    this.salvo = null; this.firing = false;
    this.shots = 0; this.hits = 0; this._hitShot = -1; // accuracy (per trigger pull; scatter counts a hit once per blast)
  }
  get def() { return DUEL_WEAPONS[this.cur]; }
  has(k) { return !!this.owned[k] && (k === 'arc' || this.ammo[k] > 0); }
  /** Pick up a weapon (or its ammo). Returns true when it was newly acquired. */
  give(k) {
    const W = DUEL_WEAPONS[k];
    if (!W) return false;
    const fresh = !this.owned[k] || this.ammo[k] <= 0;
    this.owned[k] = true;
    this.ammo[k] = Math.min(W.max, (this.ammo[k] || 0) + W.pickup);
    if (fresh) this.select(k);
    return fresh;
  }
  select(k) {
    if (!this.has(k) || k === this.cur) return false;
    this.prev = this.cur; this.cur = k;
    this.switchT = 0.16; this.charge = 0; this.charging = false; this.salvo = null;
    return true;
  }
  quickSwap() { return this.has(this.prev) ? this.select(this.prev) : false; }
  cycle(dir) {
    const i0 = WEAPON_ORDER.indexOf(this.cur);
    for (let s = 1; s <= WEAPON_ORDER.length; s++) {
      const k = WEAPON_ORDER[(i0 + dir * s + WEAPON_ORDER.length * 8) % WEAPON_ORDER.length];
      if (this.has(k)) return this.select(k);
    }
    return false;
  }
  _autoSwitch() {
    for (const k of ['rail', 'swarm', 'disc', 'scatter', 'smg']) if (this.has(k)) { this.select(k); return; }
    this.select('arc');
  }
  /** Advance; returns shots fired this frame: [{ w, charge, i }]. */
  tick(dt, trigger) {
    const out = [];
    this.cd = Math.max(0, this.cd - dt);
    this.switchT = Math.max(0, this.switchT - dt);
    const W = this.def;
    if (this.salvo) {
      this.salvo.t -= dt;
      while (this.salvo && this.salvo.t <= 0) {
        out.push({ w: 'swarm', charge: 1, i: this.salvo.i++ });
        this.salvo.left--; this.salvo.t += DUEL_WEAPONS.swarm.salvoGap;
        if (this.salvo.left <= 0) this.salvo = null;
      }
    }
    this.firing = false;
    if (this.switchT > 0) { this.charge = 0; this.charging = false; return out; }
    if (W.charge) {
      if (trigger && this.ammo[W.key] > 0 && this.cd <= 0) { this.charging = true; this.charge = Math.min(1, this.charge + dt / W.charge); }
      else if (!trigger && this.charging) {
        out.push({ w: W.key, charge: Math.max(0.05, this.charge), i: 0 });
        this.ammo[W.key]--; this.cd = 1 / W.rate; this.charge = 0; this.charging = false; this.shots++;
        this.firing = true;
      }
    } else if (trigger && this.cd <= 0 && (this.ammo[W.key] > 0)) {
      this.firing = true;
      if (W.key === 'swarm') {
        this.salvo = { t: 0, left: W.count, i: 0 };
        // fire the first rocket right away
        out.push({ w: 'swarm', charge: 1, i: this.salvo.i++ }); this.salvo.left--; this.salvo.t = W.salvoGap;
      } else out.push({ w: W.key, charge: 1, i: 0 });
      if (W.ammo !== Infinity && Number.isFinite(this.ammo[W.key])) this.ammo[W.key]--;
      this.cd = 1 / W.rate; this.shots++;
    } else if (trigger) this.firing = this.cd > 0;
    if (!this.has(this.cur) && !this.salvo && this.cd <= 0) this._autoSwitch();
    return out;
  }
}

// ------------------------------------------------------------------------------------------------ geometry helpers
const _hb = {};
/** Ray (o, unit d) vs capsule segment a-b with radius r. Returns entry distance or Infinity. */
export function rayCapsule(ox, oy, oz, dx, dy, dz, ax, ay, az, bx, by, bz, r, maxT) {
  // closest points between the ray and the segment
  const ux = bx - ax, uy = by - ay, uz = bz - az;
  const wx = ox - ax, wy = oy - ay, wz = oz - az;
  const a = dx * dx + dy * dy + dz * dz, b = dx * ux + dy * uy + dz * uz, c = ux * ux + uy * uy + uz * uz;
  const d = dx * wx + dy * wy + dz * wz, e = ux * wx + uy * wy + uz * wz;
  const den = a * c - b * b;
  let s = den > 1e-9 ? (b * e - c * d) / den : 0;
  let t = c > 1e-9 ? (b * s + e) / c : 0;
  if (t < 0) { t = 0; s = -d / a; } else if (t > 1) { t = 1; s = (b - d) / a; }
  if (s < 0) s = 0;
  if (s > maxT + r) return Infinity;
  const px = ox + dx * s - (ax + ux * t), py = oy + dy * s - (ay + uy * t), pz = oz + dz * s - (az + uz * t);
  const dist2 = px * px + py * py + pz * pz;
  if (dist2 > r * r) return Infinity;
  const back = Math.sqrt(Math.max(0, r * r - dist2));
  const hit = Math.max(0, s - back);
  return hit <= maxT ? hit : Infinity;
}
export function raySphere(ox, oy, oz, dx, dy, dz, cx, cy, cz, r, maxT) {
  const lx = cx - ox, ly = cy - oy, lz = cz - oz;
  const tc = lx * dx + ly * dy + lz * dz;
  const d2 = lx * lx + ly * ly + lz * lz - tc * tc;
  if (d2 > r * r) return Infinity;
  const t = tc - Math.sqrt(r * r - d2);
  if (t < 0) return (lx * lx + ly * ly + lz * lz) <= r * r ? 0 : Infinity;
  return t <= maxT ? t : Infinity;
}
/** Distance from point to the target's body capsule (for splash). */
export function pointCapsuleDist(px, py, pz, h) {
  const ux = h.bx - h.ax, uy = h.by - h.ay, uz = h.bz - h.az;
  const c = ux * ux + uy * uy + uz * uz;
  let t = c > 1e-9 ? ((px - h.ax) * ux + (py - h.ay) * uy + (pz - h.az) * uz) / c : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.max(0, Math.hypot(px - (h.ax + ux * t), py - (h.ay + uy * t), pz - (h.az + uz * t)) - h.r);
}

// ------------------------------------------------------------------------------------------------ combat
const _o = new THREE.Vector3(), _d = new THREE.Vector3(), _m = new THREE.Vector3(), _t = new THREE.Vector3(), _a = new THREE.Vector3();
const PROJ_STEP = 1 / 120;
let _projSeq = 1;

/**
 * DuelCombat: fires weapons for any pilot and simulates projectiles.
 *  targets: array of pilots / proxies (must expose id, position, velocity, alive, hitbox(out)).
 *  onHit({ shooter, target, w, dmg, head, point:[3], kb:[3], direct }) — authoritative hits (shooter-owned shots only).
 *  fx: optional visual hooks { tracer, beam, muzzle, impact, explode, bounce } (all optional).
 *  onEvent(type, data): 'fire' | 'impact' | 'explode' | 'bounce' (for audio).
 */
export class DuelCombat {
  constructor(arena, opts = {}) {
    this.arena = arena;
    this.targets = opts.targets || [];
    this.projectiles = [];
    this.onHit = opts.onHit || null;
    this.fx = opts.fx || {};
    this.onEvent = opts.onEvent || null;
    this.time = 0;
  }
  _emit(type, data) { if (this.onEvent) { try { this.onEvent(type, data); } catch (e) { console.error(e); } } }
  _fx(name, ...args) { const f = this.fx[name]; if (f) { try { f(...args); } catch (e) { console.error(e); } } }

  /** Where the crosshair ray (aimO, aimD) meets geometry or a target (excluding `self`), within range. */
  aimPoint(self, aimO, aimD, range, out = new THREE.Vector3()) {
    let best = range;
    const hit = this.arena.raycast(aimO.x, aimO.y, aimO.z, aimD.x, aimD.y, aimD.z, range);
    if (hit) best = hit.dist;
    for (const t of this.targets) {
      if (t === self || t.alive === false) continue;
      const h = t.hitbox(_hb);
      const tb = rayCapsule(aimO.x, aimO.y, aimO.z, aimD.x, aimD.y, aimD.z, h.ax, h.ay, h.az, h.bx, h.by, h.bz, h.r, best);
      const th = raySphere(aimO.x, aimO.y, aimO.z, aimD.x, aimD.y, aimD.z, h.hx, h.hy, h.hz, h.hr, best);
      best = Math.min(best, tb, th);
    }
    return out.copy(aimO).addScaledVector(aimD, best);
  }

  /** Trace a hitscan ray against geometry + targets. Returns { dist, target, head, point:[3], normal } */
  trace(self, o, d, range) {
    const hit = this.arena.raycast(o.x, o.y, o.z, d.x, d.y, d.z, range);
    let best = hit ? hit.dist : range, target = null, head = false;
    for (const t of this.targets) {
      if (t === self || t.alive === false) continue;
      const h = t.hitbox(_hb);
      const th = raySphere(o.x, o.y, o.z, d.x, d.y, d.z, h.hx, h.hy, h.hz, h.hr, best);
      const tb = rayCapsule(o.x, o.y, o.z, d.x, d.y, d.z, h.ax, h.ay, h.az, h.bx, h.by, h.bz, h.r, best);
      if (th < best && th <= tb + 0.2) { best = th; target = t; head = true; }
      else if (tb < best) { best = tb; target = t; head = false; }
    }
    return { dist: best, target, head, point: [o.x + d.x * best, o.y + d.y * best, o.z + d.z * best], normal: target ? null : hit && best === hit.dist ? hit.normal : null, wall: !target && !!hit && best === hit.dist };
  }

  /**
   * Fire one shot. opts: { aimO, aimD (crosshair ray, Vector3), charge, seed, homing (target ref for swarm), visual (mirror only),
   *   muzzle (Vector3, optional override), dir (Vector3, optional override: skip aim convergence) }.
   * Returns the network payload describing the shot (for the 'd_fire' message).
   */
  fire(shooter, w, opts = {}) {
    const W = DUEL_WEAPONS[w];
    if (!W) return null;
    const muzzle = opts.muzzle ? _m.copy(opts.muzzle) : shooter.muzzlePosition(_m);
    const seed = (opts.seed >>> 0) || ((Math.random() * 4294967295) >>> 0);
    const rnd = mulberry32(seed);
    if (opts.dir) _d.copy(opts.dir).normalize();
    else {
      const range = W.range || 200;
      this.aimPoint(shooter, opts.aimO, opts.aimD, range, _a);
      _d.copy(_a).sub(muzzle);
      const L = _d.length();
      // too close (point blank / aim point behind the muzzle): shoot straight down the crosshair ray
      if (L < 1.2 || _d.dot(opts.aimD) < 0.2) _d.copy(opts.aimD); else _d.divideScalar(L);
    }
    const airborne = shooter.grounded === false;
    const spread = (W.spread || 0) * (airborne ? (W.airSpread || 1) : 1);
    const charge = opts.charge ?? 1;
    const mul = opts.visual ? 1 : (shooter.dmgMul || 1);
    const payload = { w, o: [r3(muzzle.x), r3(muzzle.y), r3(muzzle.z)], d: [r4(_d.x), r4(_d.y), r4(_d.z)], sd: seed };
    if (W.charge) payload.ch = Math.round(charge * 100) / 100;
    this._emit('fire', { shooter, w, charge, visual: !!opts.visual, pos: muzzle.clone() });
    this._fx('muzzle', muzzle.clone(), _d.clone(), W.color, w);
    if (shooter.anim) shooter.anim.recoil = W.key === 'rail' ? 1.6 : W.key === 'scatter' ? 1.4 : 0.8;

    if (W.type === 'hitscan') {
      const pellets = W.pellets || 1;
      const ends = [];
      let anyHit = false;
      // scatter / smg: per-pellet deterministic spread
      for (let i = 0; i < pellets; i++) {
        _t.copy(_d);
        if (spread > 0) jitter(_t, spread, rnd);
        const tr = this.trace(shooter, muzzle, _t, W.range); // mirrors trace too, so the tracer ends on whoever it hit
        ends.push(tr.point);
        if (tr.target && !opts.visual) {
          anyHit = true;
          let dmg = W.charge ? W.dmgMin + (W.dmgMax - W.dmgMin) * charge : W.dmg;
          if (tr.head) dmg *= W.head || 1;
          const kbk = (W.kb || 0) * (W.charge ? charge : 1);
          this._hit(shooter, tr.target, w, dmg * mul, tr.head, tr.point, [_t.x * kbk, _t.y * kbk + kbk * 0.25, _t.z * kbk], true);
        } else if (tr.wall) {
          if (pellets === 1 || i % 3 === 0) { this._fx('impact', tr.point, tr.normal, W.color, w); this._emit('impact', { w, pos: tr.point }); }
        }
        if (W.charge) this._fx('beam', muzzle.clone(), tr.point, charge, W.color);
        else this._fx('tracer', muzzle.clone(), tr.point, W.color, w);
      }
      if (anyHit) countHit(shooter, shooter.arsenal ? shooter.arsenal.shots : 0);
      if (W.selfKb && !opts.visual && shooter.applyImpulse) shooter.applyImpulse(-_d.x * W.selfKb, -_d.y * W.selfKb * 1.1, -_d.z * W.selfKb);
      return payload;
    }
    // projectiles
    const p = {
      id: opts.id || ((_projSeq++ & 0xffffff) | 0), kind: W.proj, w, owner: shooter, ownerId: shooter.id, visual: !!opts.visual,
      p: muzzle.clone(), v: _d.clone().multiplyScalar(W.speed), age: 0, life: W.life, bounces: 0, acc: 0, dead: false,
      homing: null, mul, spin: 0, trailT: 0, hitAny: false, shotNo: shooter.arsenal ? shooter.arsenal.shots : 0,
    };
    if (W.proj === 'rocket') {
      // small deterministic fan so the salvo spreads, then curves toward the homing target
      jitter(_t.copy(_d), 0.05, rnd); p.v.copy(_t).multiplyScalar(W.speed);
      p.homing = opts.homing !== undefined ? opts.homing : this.pickHoming(shooter, opts.aimO || muzzle, opts.aimD || _d, W.cone);
    } else if (spread > 0) { jitter(_t.copy(_d), spread, rnd); p.v.copy(_t).multiplyScalar(W.speed); }
    payload.id = p.id;
    if (opts.fastForward > 0) this._advance(p, opts.fastForward);
    this.projectiles.push(p);
    return payload;
  }

  /** Target nearest the crosshair inside the cone (radians), with line of sight. */
  pickHoming(shooter, o, d, cone) {
    let best = null, bestA = cone;
    for (const t of this.targets) {
      if (t === shooter || t.alive === false) continue;
      _t.set(t.position.x - o.x, t.position.y + 1.1 - o.y, t.position.z - o.z);
      const L = _t.length(); if (L < 1) continue;
      const ang = Math.acos(Math.max(-1, Math.min(1, _t.dot(d) / L)));
      if (ang < bestA && this.arena.lineOfSight([o.x, o.y, o.z], [t.position.x, t.position.y + 1.1, t.position.z])) { bestA = ang; best = t; }
    }
    return best;
  }

  _traceWorld(o, d, range) {
    const hit = this.arena.raycast(o.x, o.y, o.z, d.x, d.y, d.z, range);
    if (!hit) return { point: [o.x + d.x * range, o.y + d.y * range, o.z + d.z * range], wall: false };
    return { point: hit.point, normal: hit.normal, wall: true };
  }

  _hit(shooter, target, w, dmg, head, point, kb, direct) {
    if (this.onHit) { try { this.onHit({ shooter, target, w, dmg, head, point, kb, direct }); } catch (e) { console.error(e); } }
  }

  update(dt) {
    this.time += dt;
    const list = this.projectiles;
    for (let i = list.length - 1; i >= 0; i--) {
      const p = list[i];
      if (!p.dead) this._advance(p, dt);
      if (p.dead) list.splice(i, 1);
    }
  }

  /** Remove a mirrored projectile (the shooter reported where it detonated). */
  detonateRemote(id, point) {
    const p = this.projectiles.find((x) => x.id === id && x.visual);
    const W = p ? DUEL_WEAPONS[p.w] : null;
    if (p) p.dead = true;
    if (point) {
      if (!W || W.proj === 'rocket') { this._fx('explode', point, (W || DUEL_WEAPONS.swarm).splashR, (W || DUEL_WEAPONS.swarm).color); this._emit('explode', { pos: point, w: 'swarm' }); }
      else { this._fx('impact', point, null, W.color, W.key); this._emit('impact', { w: W.key, pos: point }); }
    }
    return !!p;
  }

  _advance(p, dt) {
    p.acc += dt;
    while (p.acc >= PROJ_STEP && !p.dead) { p.acc -= PROJ_STEP; this._stepProj(p, PROJ_STEP); }
  }

  _stepProj(p, h) {
    const W = DUEL_WEAPONS[p.w];
    p.age += h;
    p.spin += h * 30;
    if (p.age > p.life) {
      if (p.kind === 'rocket') this._explode(p, [p.p.x, p.p.y, p.p.z]);
      p.dead = true; return;
    }
    // homing (rockets): turn the velocity toward the target's chest, limited turn rate, only if ahead
    if (p.kind === 'rocket' && p.homing && p.homing.alive !== false && p.age > 0.06) {
      const tp = p.homing.position;
      _t.set(tp.x - p.p.x, tp.y + 1.0 - p.p.y, tp.z - p.p.z);
      const L = _t.length();
      if (L > 0.5) {
        _t.divideScalar(L);
        const sp = p.v.length(); _a.copy(p.v).divideScalar(sp);
        const cosA = Math.max(-1, Math.min(1, _a.dot(_t)));
        if (cosA > 0) {
          const ang = Math.acos(cosA), maxT = W.turn * h;
          if (ang > 1e-4) { const k = Math.min(1, maxT / ang); _a.lerp(_t, k).normalize(); }
          p.v.copy(_a).multiplyScalar(sp);
        }
      }
    }
    let remain = h;
    for (let iter = 0; iter < 4 && remain > 1e-6 && !p.dead; iter++) {
      const sp = p.v.length();
      if (sp < 1e-4) break;
      _d.copy(p.v).divideScalar(sp);
      const stepLen = sp * remain;
      // targets (swept)
      let tHit = Infinity, tgt = null, head = false;
      if (!p.visual || p.kind !== 'disc' || true) {
        for (const t of this.targets) {
          if (t.alive === false) continue;
          if (t === p.owner || t.id === p.ownerId) continue; // never hits its owner directly (discs can't hurt the owner at all)
          const hb = t.hitbox(_hb);
          const th = raySphere(p.p.x, p.p.y, p.p.z, _d.x, _d.y, _d.z, hb.hx, hb.hy, hb.hz, hb.hr + W.radius, stepLen);
          const tb = rayCapsule(p.p.x, p.p.y, p.p.z, _d.x, _d.y, _d.z, hb.ax, hb.ay, hb.az, hb.bx, hb.by, hb.bz, hb.r + W.radius, stepLen);
          if (th < tHit && th <= tb) { tHit = th; tgt = t; head = true; }
          else if (tb < tHit) { tHit = tb; tgt = t; head = false; }
        }
      }
      const wh = this.arena.raycast(p.p.x, p.p.y, p.p.z, _d.x, _d.y, _d.z, stepLen + W.radius * 0.5);
      const wDist = wh ? Math.max(0, wh.dist - W.radius * 0.5) : Infinity;
      if (tgt && tHit <= wDist) {
        p.p.addScaledVector(_d, tHit);
        const pt = [p.p.x, p.p.y, p.p.z];
        if (p.kind === 'rocket') {
          if (!p.visual) { this._hit(p.owner, tgt, p.w, W.dmg * p.mul, false, pt, [_d.x * W.kb * 0.4, 0.6, _d.z * W.kb * 0.4], true); countHit(p.owner, p.shotNo); }
          this._explode(p, pt, tgt);
        } else {
          if (!p.visual) {
            const kb = W.kb || 0;
            this._hit(p.owner, tgt, p.w, W.dmg * p.mul, false, pt, [_d.x * kb, kb * 0.3, _d.z * kb], true);
            countHit(p.owner, p.shotNo);
          }
          p.hitAny = true;
          this._fx('impact', pt, null, W.color, p.w);
          this._emit('impact', { w: p.w, pos: pt, flesh: true, visual: p.visual, id: p.id });
          p.dead = true; p.endPoint = pt;
        }
        return;
      }
      if (wh && wDist <= stepLen) {
        p.p.addScaledVector(_d, wDist);
        const n = wh.normal, pt = [p.p.x, p.p.y, p.p.z];
        if (p.kind === 'disc' && p.bounces < W.bounces) {
          const vn = p.v.x * n[0] + p.v.y * n[1] + p.v.z * n[2];
          p.v.x -= 2 * vn * n[0]; p.v.y -= 2 * vn * n[1]; p.v.z -= 2 * vn * n[2];
          p.p.x += n[0] * 0.02; p.p.y += n[1] * 0.02; p.p.z += n[2] * 0.02;
          p.bounces++;
          this._fx('bounce', pt, n, W.color);
          this._emit('bounce', { pos: pt, visual: p.visual });
          remain -= wDist / sp;
          continue;
        }
        if (p.kind === 'rocket') this._explode(p, pt);
        else { this._fx('impact', pt, n, W.color, p.w); this._emit('impact', { w: p.w, pos: pt, visual: p.visual, id: p.id }); }
        p.dead = true; p.endPoint = pt;
        return;
      }
      p.p.addScaledVector(_d, stepLen);
      remain = 0;
    }
  }

  _explode(p, pt, direct = null) {
    const W = DUEL_WEAPONS[p.w];
    p.dead = true; p.endPoint = pt;
    this._fx('explode', pt, W.splashR, W.color);
    this._emit('explode', { pos: pt, w: p.w, visual: p.visual, id: p.id });
    if (p.visual) return;
    for (const t of this.targets) {
      if (t.alive === false || t === direct) continue;
      const hb = t.hitbox(_hb);
      const d = pointCapsuleDist(pt[0], pt[1], pt[2], hb);
      if (d > W.splashR) continue;
      const cy = (hb.ay + hb.by) / 2;
      if (!this.arena.lineOfSight(pt, [t.position.x, cy, t.position.z])) continue;
      const f = 1 - d / W.splashR;
      const self = t === p.owner || t.id === p.ownerId;
      _t.set(t.position.x - pt[0], cy - pt[1], t.position.z - pt[2]);
      const L = _t.length() || 1; _t.divideScalar(L);
      const kb = W.kb * f * (self ? 1.15 : 1);
      const kbv = [_t.x * kb, _t.y * kb + kb * 0.45, _t.z * kb];
      const dmg = W.splash * f * (self ? W.selfMul : 1) * p.mul;
      this._hit(p.owner, t, p.w, dmg, false, [t.position.x, cy, t.position.z], kbv, false);
    }
  }

  clear() { this.projectiles.length = 0; }
}

/** Accuracy: at most one hit per trigger pull (a scatter blast or a swarm salvo counts once). */
function countHit(owner, shotNo) {
  const A = owner && owner.arsenal;
  if (!A || A._hitShot === shotNo) return;
  A._hitShot = shotNo; A.hits++;
}

function jitter(v, s, rnd) {
  // gaussian-ish cone jitter around v (unit) with std ~ s radians
  const a = (rnd() + rnd() - 1) * s * 1.4, b = (rnd() + rnd() - 1) * s * 1.4;
  // build a basis perpendicular to v
  const ux = Math.abs(v.y) < 0.95 ? 0 : 1, uy = Math.abs(v.y) < 0.95 ? 1 : 0;
  let px = uy * v.z, py = -ux * v.z, pz = ux * v.y - uy * v.x; // u x v
  let L = Math.hypot(px, py, pz) || 1; px /= L; py /= L; pz /= L;
  const qx = v.y * pz - v.z * py, qy = v.z * px - v.x * pz, qz = v.x * py - v.y * px;
  v.x += px * a + qx * b; v.y += py * a + qy * b; v.z += pz * a + qz * b;
  L = Math.hypot(v.x, v.y, v.z) || 1; v.x /= L; v.y /= L; v.z /= L;
  return v;
}
const r3 = (x) => Math.round(x * 1000) / 1000;
const r4 = (x) => Math.round(x * 10000) / 10000;

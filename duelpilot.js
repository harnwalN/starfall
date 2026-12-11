// STARFALL: SKYFALL DUEL — the jetpack pilot: movement physics (run / sprint / slide / jump / sustained jetpack /
// air dash / wall-kick / grapple / jump pads / updraft lifts / reserve fuel / out-of-bounds recovery), health + armor
// + power-ups, the network proxy (DuelRemote) and
// the local input + third/first-person camera (DuelController).
// The simulation part (DuelPilot, DuelRemote) has no DOM dependency: headless tests and bots drive it directly.
import * as THREE from 'three';
import { DUEL_GRAVITY } from './duelarena.js';
import { LocalTiming, InterpTrack, ErrorSmoother, PoseHistory } from './netsync.js';

export const MOVE = {
  GRAV: DUEL_GRAVITY, RADIUS: 0.45, HEIGHT: 1.8, LOW_HEIGHT: 1.15,
  RUN: 10, SPRINT: 13.5, CROUCH: 5, ACCEL: 85, FRICTION: 60,
  JUMP_V: 8.4, COYOTE: 0.1,
  AIR_ACCEL: 14, AIR_MAX: 10, AIR_DRAG: 0.08,
  JET_UP: 40, JET_RESCUE: 1.6, JET_VMAX: 11, JET_HACCEL: 22, JET_HMAX: 16,
  FUEL: 100, FUEL_DRAIN: 30, FUEL_REGEN_GROUND: 85, FUEL_REGEN_AIR: 13, FUEL_GROUND_DELAY: 0.15, FUEL_AIR_DELAY: 0.8,
  FUEL_RESERVE: 25, // emergency reserve: once per airborne stretch, kicks in when the tank runs dry while falling
  LIFT_V: 13, LIFT_ACC: 48, LIFT_HOVER: 2.1, // updraft columns: rise speed, response, hover height above the top tier
  RECOVER_DMG: 25, // brawl: falling out of bounds teleports you back to safe ground for this (non-lethal) penalty
  DASH_SPEED: 26, DASH_TIME: 0.15, DASH_EXIT: 15, DASH_CHARGES: 2, DASH_RECHARGE: 2.2,
  WALLKICK_OUT: 9, WALLKICK_UP: 9.5, WALLKICK_CD: 0.3,
  GRAPPLE_RANGE: 48, GRAPPLE_PULL: 52, GRAPPLE_MAX: 30, GRAPPLE_CD: 6, GRAPPLE_MISS_CD: 1, GRAPPLE_MAX_T: 2.6, GRAPPLE_JUMP: 6,
  SLIDE_MIN: 6.5, SLIDE_BOOST: 4.5, SLIDE_START: 14.5, SLIDE_MAX: 19, SLIDE_FRICTION: 5, SLIDE_CD: 0.9, SLIDE_END: 5,
  HP: 150, REGEN_DELAY: 6, REGEN_RATE: 8, REGEN_CAP: 100, ARMOR_MAX: 100, ARMOR_ABSORB: 2 / 3,
  HASTE_MUL: 1.3, HASTE_T: 10, OVER_MUL: 2, OVER_T: 10, AEGIS: 100,
  STEP: 1 / 120,
};

// duel weapon key -> infantry gun model used by the shared soldier mesh (soldier.js)
const MESH_GUN = { arc: 'pistol', smg: 'smg', scatter: 'scatter', disc: 'charge', swarm: 'rocket', rail: 'sniper', lobber: 'rocket', helix: 'smg', flak: 'scatter', vortex: 'charge', coil: 'pistol' };
// network weapon index (d_state.w): the original six keep their indices, newer weapons are appended
export const WEAPON_INDEX = ['arc', 'smg', 'scatter', 'disc', 'swarm', 'rail', 'lobber', 'helix', 'flak', 'vortex', 'coil'];

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const damp = (cur, target, rate, dt) => cur + (target - cur) * (1 - Math.exp(-rate * dt));
const wrapAngle = (a) => { a = (a + Math.PI) % (Math.PI * 2); if (a < 0) a += Math.PI * 2; return a - Math.PI; };
const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const r2 = (x) => Math.round((+x || 0) * 100) / 100;
const r3 = (x) => Math.round((+x || 0) * 1000) / 1000;

const HIT_HEAD_Y = 1.62, HIT_HEAD_R = 0.28, HIT_BODY_R = 0.42;

/** Shared hitbox geometry: body capsule (a..b, radius) + head sphere, from feet position and a low/standing flag. */
export function hitboxOf(pos, low, out = {}) {
  const top = low ? 0.72 : 1.14; // capsule top (+radius) stops below the head sphere
  out.ax = pos.x; out.ay = pos.y + 0.42; out.az = pos.z;
  out.bx = pos.x; out.by = pos.y + top; out.bz = pos.z;
  out.r = HIT_BODY_R;
  out.hx = pos.x; out.hy = pos.y + (low ? 1.0 : HIT_HEAD_Y); out.hz = pos.z; out.hr = HIT_HEAD_R;
  return out;
}

let _pid = 0;
export class DuelPilot {
  constructor(arena, opts = {}) {
    this.arena = arena;
    this.id = opts.id || ('p' + (_pid++));
    this.name = opts.name || 'PILOT';
    this.team = opts.team || 'blue';
    this.isBot = !!opts.isBot;
    this.position = new THREE.Vector3();
    this.velocity = new THREE.Vector3();
    this.yaw = 0; this.pitch = 0;
    this.spec = { scale: 1, height: MOVE.HEIGHT };
    this.classKey = 'SCOUT';
    this.events = [];
    this.anim = { phase: 0, speed: 0, firing: false, aiming: false, dead: false, recoil: 0, moveDir: 0, jet: 0, slide: false, tumble: 0, sprint: false, swap: 0, mantle: -1, roll: 0 };
    this.weaponKey = 'pistol';
    this._col = {};
    this.stats = { dashes: 0, airTime: 0, wallKicks: 0, grapples: 0, pads: 0, slides: 0, lifts: 0, recovers: 0, falls: 0 };
    this.fallRecover = !!opts.fallRecover; // brawl: out of bounds -> teleport back (else: elimination)
    this.reset({ p: [0, 0, 0], yaw: 0 });
  }

  /** Respawn / round start: full health, empty armor, full fuel, no power-ups. */
  reset(spawn) {
    this.position.set(spawn.p[0], spawn.p[1], spawn.p[2]);
    this.velocity.set(0, 0, 0);
    this.yaw = spawn.yaw || 0; this.pitch = 0;
    this.hp = MOVE.HP; this.armor = 0; this.aegis = 0; this.overT = 0; this.hasteT = 0;
    this.alive = true; this.deathCause = null;
    this.grounded = true; this.groundKind = null; this.groundT = 1; this.airT = 0; this.lastGroundT = 0;
    this.fuel = MOVE.FUEL; this.jetting = false; this.sinceJet = 9;
    this.dashCharges = MOVE.DASH_CHARGES; this.dashRecharge = 0; this.dashT = 0; this.dashDir = [0, 0];
    this.wallKickCd = 0;
    this.grapple = null; this.grappleCd = 0;
    this.sliding = false; this.slideCd = 0; this.crouching = false; this.height = MOVE.HEIGHT;
    this.padCd = 0; this.barrierT = 0;
    this.reserve = true; this.lift = null; this.pullT = 0;
    this.sinceDamage = 99; this.damageTaken = 0;
    this.knockT = 0;
    this.sprinting = false;
    this.anim.dead = false; this.anim.tumble = 0; this.anim.jet = 0; this.anim.slide = false;
    this.events.length = 0;
  }

  get speed() { return Math.hypot(this.velocity.x, this.velocity.z); }
  get low() { return this.sliding || this.crouching; }
  get hasteMul() { return this.hasteT > 0 ? MOVE.HASTE_MUL : 1; }
  get dmgMul() { return this.overT > 0 ? MOVE.OVER_MUL : 1; }

  eyePosition(out = new THREE.Vector3()) { return out.set(this.position.x, this.position.y + (this.low ? 0.95 : 1.55), this.position.z); }
  aimDirection(out = new THREE.Vector3()) {
    const cp = Math.cos(this.pitch);
    return out.set(-Math.sin(this.yaw) * cp, Math.sin(this.pitch), -Math.cos(this.yaw) * cp);
  }
  /** Approximate right-hand muzzle in world space. */
  muzzlePosition(out = new THREE.Vector3()) {
    const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw), cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    // local offset (right 0.22, down 0.12 from eye, forward 0.7) rotated by pitch then yaw
    const lx = 0.22, ly = -0.12, lz = -0.7;
    const y1 = ly * cp - lz * sp, z1 = ly * sp + lz * cp;
    const wx = lx * cy + z1 * sy, wz = -lx * sy + z1 * cy;
    this.eyePosition(out);
    return out.set(out.x + wx, out.y + y1, out.z + wz);
  }
  hitbox(out) { return hitboxOf(this.position, this.low, out); }

  _ev(type, data) { this.events.push(data ? Object.assign({ type }, data) : { type }); }

  /** Knockback / boost impulse (m/s). */
  applyImpulse(x, y, z) {
    if (!this.alive) return;
    this.velocity.x += x; this.velocity.y += y; this.velocity.z += z;
    if (y > 1.5 && this.grounded) { this.grounded = false; this.position.y += 0.03; }
    if (Math.hypot(x, y, z) > 5) this.knockT = 0.4;
    if (this.sliding && y > 2) this.sliding = false;
  }

  /** Apply damage (already multiplied by the attacker's power-ups). Aegis, then armor (absorbs 2/3), then health. */
  damage(amount, info = {}) {
    if (!this.alive || !(amount > 0)) return { hp: this.hp, killed: false, taken: 0 };
    let a = amount, absorbed = 0;
    if (this.aegis > 0) { const k = Math.min(this.aegis, a); this.aegis -= k; a -= k; absorbed += k; }
    if (a > 0 && this.armor > 0) { const k = Math.min(this.armor, a * MOVE.ARMOR_ABSORB); this.armor -= k; a -= k; absorbed += k; }
    const before = this.hp;
    this.hp = Math.max(0, this.hp - a);
    const taken = (before - this.hp) + absorbed;
    this.damageTaken += taken;
    this.sinceDamage = 0;
    let killed = false;
    if (this.hp <= 0) { killed = true; this.die(info.cause || info.w || 'shot', info); }
    return { hp: this.hp, killed, taken, absorbed };
  }

  die(cause = 'shot', info = {}) {
    if (!this.alive) return;
    this.alive = false; this.hp = 0; this.deathCause = cause;
    this.grapple = null; this.jetting = false; this.sliding = false; this.dashT = 0;
    this.anim.dead = true; this.anim.jet = 0;
    this._ev('death', { cause, by: info.by || null, head: !!info.head });
  }

  /** Vortex pull: acceleration (m/s^2) toward a field centre for dt seconds. Lifts grounded pilots off their feet. */
  pull(ax, ay, az, dt) {
    if (!this.alive) return;
    const v = this.velocity;
    v.x += ax * dt; v.y += ay * dt; v.z += az * dt;
    if (this.grounded && Math.hypot(ax, az) > 6) { v.y = Math.max(v.y, 2.6); this.position.y += 0.03; this.grounded = false; this.sliding = false; }
    this.pullT = 0.15;
  }

  heal(n, cap = MOVE.HP) { if (!this.alive) return 0; const b = this.hp; this.hp = Math.min(cap, this.hp + n); return this.hp - b; }
  addArmor(n) { const b = this.armor; this.armor = Math.min(MOVE.ARMOR_MAX, this.armor + n); return this.armor - b; }

  /** One frame. inp: { mx, mz, yaw, pitch, jump, jumpHeld, sprint, shiftEdge, dash, dashDir, crouch, grapple, aimO, aimD }.
   *  opts.frozen: countdown (look only). Events accumulate in this.events (caller clears). */
  update(dt, inp = {}, opts = {}) {
    dt = clamp(dt || 0, 0, 0.1);
    if (inp.yaw !== undefined) this.yaw = wrapAngle(inp.yaw);
    if (inp.pitch !== undefined) this.pitch = clamp(inp.pitch, -1.5, 1.5);
    if (!this.alive) { this._deadStep(dt); this._animTick(dt); return; }
    const frozen = !!opts.frozen;
    const n = Math.max(1, Math.ceil(dt / MOVE.STEP - 1e-6));
    const h = dt / n;
    for (let i = 0; i < n && this.alive; i++) this._step(h, frozen ? FROZEN : inp, i === 0);
    this._tickTimers(dt);
    this._animTick(dt);
  }

  _tickTimers(dt) {
    this.wallKickCd = Math.max(0, this.wallKickCd - dt);
    if (!this.grapple) this.grappleCd = Math.max(0, this.grappleCd - dt);
    this.slideCd = Math.max(0, this.slideCd - dt);
    this.padCd = Math.max(0, this.padCd - dt);
    this.pullT = Math.max(0, this.pullT - dt);
    this.barrierT = Math.max(0, this.barrierT - dt);
    this.knockT = Math.max(0, this.knockT - dt);
    this.overT = Math.max(0, this.overT - dt);
    this.hasteT = Math.max(0, this.hasteT - dt);
    if (this.dashCharges < MOVE.DASH_CHARGES) {
      this.dashRecharge -= dt;
      if (this.dashRecharge <= 0) { this.dashCharges++; this.dashRecharge = this.dashCharges < MOVE.DASH_CHARGES ? MOVE.DASH_RECHARGE : 0; }
    }
    this.sinceDamage += dt;
    if (this.sinceDamage > MOVE.REGEN_DELAY && this.hp < MOVE.REGEN_CAP) this.hp = Math.min(MOVE.REGEN_CAP, this.hp + MOVE.REGEN_RATE * dt);
    if (!this.grounded) this.stats.airTime += dt;
  }

  _deadStep(dt) {
    // corpse falls / slides and settles (no input)
    const v = this.velocity, p = this.position;
    v.y -= MOVE.GRAV * dt;
    v.x *= Math.exp(-1.5 * dt); v.z *= Math.exp(-1.5 * dt);
    p.addScaledVector(v, dt);
    const st = this.arena.collide(p, v, MOVE.RADIUS, MOVE.LOW_HEIGHT, this._col, dt);
    if (st.grounded) { v.x *= 0.8; v.z *= 0.8; }
    if (p.y < this.arena.killY - 30) { p.y = this.arena.killY - 30; v.set(0, 0, 0); }
  }

  _wish(inp, out) {
    const mx = clamp(inp.mx || 0, -1, 1), mz = clamp(inp.mz || 0, -1, 1);
    const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw), rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
    let wx = rx * mx + fx * mz, wz = rz * mx + fz * mz;
    const l = Math.hypot(wx, wz);
    if (l > 1) { wx /= l; wz /= l; }
    out[0] = wx; out[1] = wz;
    return l > 0.05;
  }

  _step(h, inp, first) {
    const p = this.position, v = this.velocity, M = MOVE, A = this.arena;
    const wish = _wishV; const hasWish = this._wish(inp, wish);
    const haste = this.hasteMul;

    if (first) {
      // ---- air dash (Shift in the air, or a double-tapped direction anywhere)
      const dashReq = inp.dash || (inp.shiftEdge && !this.grounded);
      if (dashReq && this.dashCharges > 0 && this.dashT <= 0) {
        let dx, dz;
        if (inp.dash && inp.dashDir) {
          const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw), rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
          dx = rx * inp.dashDir[0] + fx * inp.dashDir[1]; dz = rz * inp.dashDir[0] + fz * inp.dashDir[1];
        } else if (hasWish) { dx = wish[0]; dz = wish[1]; }
        else { dx = -Math.sin(this.yaw); dz = -Math.cos(this.yaw); }
        const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
        this.dashDir[0] = dx; this.dashDir[1] = dz;
        v.x = dx * M.DASH_SPEED * Math.sqrt(haste); v.z = dz * M.DASH_SPEED * Math.sqrt(haste);
        v.y = this.grounded ? 0 : Math.max(v.y * 0.25, 1.5);
        this.dashT = M.DASH_TIME;
        if (this.dashCharges === M.DASH_CHARGES) this.dashRecharge = M.DASH_RECHARGE;
        this.dashCharges--;
        this.sliding = false;
        this.stats.dashes++;
        this._ev('dash');
      }
      // ---- grapple (E): attach to any surface along the crosshair ray, E again / jump to let go
      if (inp.grapple) {
        if (this.grapple) this._releaseGrapple(false);
        else if (this.grappleCd <= 0 && inp.aimO && inp.aimD) {
          const o = inp.aimO, d = inp.aimD;
          const hit = A.raycast(o[0], o[1], o[2], d[0], d[1], d[2], M.GRAPPLE_RANGE + 4);
          const ex = p.x, ey = p.y + 1.2, ez = p.z;
          if (hit && Math.hypot(hit.point[0] - ex, hit.point[1] - ey, hit.point[2] - ez) <= M.GRAPPLE_RANGE) {
            const a = hit.point;
            this.grapple = { ax: a[0], ay: a[1], az: a[2], len: Math.hypot(a[0] - ex, a[1] - ey, a[2] - ez), t: 0 };
            this.sliding = false; this.dashT = 0;
            if (this.grounded) { v.y = Math.max(v.y, 4); p.y += 0.05; this.grounded = false; }
            this.stats.grapples++;
            this._ev('grapple', { anchor: a.slice() });
          } else {
            this.grappleCd = M.GRAPPLE_MISS_CD;
            this._ev('grapple_miss');
          }
        }
      }
      // ---- jump / wall-kick
      if (inp.jump) {
        if (this.grapple) { this._releaseGrapple(true); v.y = Math.max(v.y, 0) + M.GRAPPLE_JUMP; this._ev('jump'); }
        else if (this.grounded || this.lastGroundT < M.COYOTE) {
          v.y = M.JUMP_V;
          this.grounded = false; this.lastGroundT = 1; p.y += 0.02;
          this._ev(this.sliding ? 'slidejump' : 'jump');
          this.sliding = false;
        } else if (this.wallKickCd <= 0) {
          const w = A.wallProbe(p, M.RADIUS, 0.5);
          if (w) {
            const vn = v.x * w.nx + v.z * w.nz;
            const tx = v.x - w.nx * vn, tz = v.z - w.nz * vn;     // keep most of the tangential speed
            v.x = tx * 0.85 + w.nx * M.WALLKICK_OUT; v.z = tz * 0.85 + w.nz * M.WALLKICK_OUT;
            v.y = Math.max(v.y, M.WALLKICK_UP);
            this.wallKickCd = M.WALLKICK_CD;
            this.stats.wallKicks++;
            this._ev('wallkick', { nx: w.nx, nz: w.nz });
          }
        }
      }
      // ---- slide (crouch while moving fast on the ground)
      const hs = Math.hypot(v.x, v.z);
      if (inp.crouch && this.grounded && !this.sliding && hs > M.SLIDE_MIN && this.dashT <= 0) {
        this.sliding = true;
        let sp = hs;
        if (this.slideCd <= 0) { sp = Math.min(M.SLIDE_MAX * haste, Math.max(hs + M.SLIDE_BOOST, M.SLIDE_START)); this.slideCd = M.SLIDE_CD; }
        v.x *= sp / hs; v.z *= sp / hs;
        this.stats.slides++;
        this._ev('slide');
      }
      if (this.sliding && (!inp.crouch || hs < M.SLIDE_END || this.airT > 0.25)) this.sliding = false;
      this.crouching = !!inp.crouch && this.grounded && !this.sliding;
      // stand up only with headroom
      const wantH = this.low ? M.LOW_HEIGHT : M.HEIGHT;
      if (wantH > this.height + 0.01 && A.pointInside(p.x, p.y + M.HEIGHT - 0.05, p.z, M.RADIUS * 0.8)) { this.crouching = true; }
      this.height = this.low ? M.LOW_HEIGHT : M.HEIGHT;
      this.sprinting = !!inp.sprint && (inp.mz || 0) > 0.3 && this.grounded && !this.low;
    }

    // ---- integrate
    let jet = false, lift = null;
    if (this.dashT > 0) {
      this.dashT -= h;
      if (this.dashT <= 0) {
        const hs = Math.hypot(v.x, v.z), exit = M.DASH_EXIT * Math.sqrt(haste);
        if (hs > exit) { v.x *= exit / hs; v.z *= exit / hs; }
      }
    } else if (this.grapple) {
      const g = this.grapple;
      g.t += h;
      const ex = p.x, ey = p.y + 1.2, ez = p.z;
      let tx = g.ax - ex, ty = g.ay - ey, tz = g.az - ez;
      const d = Math.hypot(tx, ty, tz) || 1e-3;
      tx /= d; ty /= d; tz /= d;
      v.x += tx * M.GRAPPLE_PULL * h; v.y += ty * M.GRAPPLE_PULL * h; v.z += tz * M.GRAPPLE_PULL * h;
      v.y -= M.GRAV * 0.35 * h;
      if (hasWish) { v.x += wish[0] * M.AIR_ACCEL * 0.6 * h; v.z += wish[1] * M.AIR_ACCEL * 0.6 * h; }
      // rope: never lengthens (swing about the anchor), shortens as we close in
      const vr = v.x * tx + v.y * ty + v.z * tz;
      if (d >= g.len && vr < 0) { v.x -= tx * vr; v.y -= ty * vr; v.z -= tz * vr; }
      g.len = Math.min(g.len, d);
      const sp = Math.hypot(v.x, v.y, v.z);
      if (sp > M.GRAPPLE_MAX) v.multiplyScalar(M.GRAPPLE_MAX / sp);
      if (d < 2.2 || g.t > M.GRAPPLE_MAX_T) this._releaseGrapple(false);
      else if (first && d > 3) {
        const blk = A.raycast(ex, ey, ez, tx, ty, tz, d - 0.8);
        if (blk) this._releaseGrapple(false);
      }
    } else if ((lift = A.liftAt(p.x, p.y, p.z))) {
      // updraft column: rise to a hover just above the top tier, full air control to step off
      if (lift !== this.lift) { this.lift = lift; this.stats.lifts++; this._ev('lift', { id: lift.id }); }
      const top = lift.y1 + M.LIFT_HOVER;
      const want = clamp((top - p.y) * 5, -4, M.LIFT_V * haste);
      v.y += clamp(want - v.y, -M.LIFT_ACC * h, M.LIFT_ACC * h);
      if (this.grounded && want > 0.5) { this.grounded = false; p.y += 0.02; this.sliding = false; }
      if (hasWish) {
        const cur = v.x * wish[0] + v.z * wish[1], max = M.AIR_MAX * haste;
        if (cur < max) { const add = Math.min(M.AIR_ACCEL * 1.4 * h, max - cur); v.x += wish[0] * add; v.z += wish[1] * add; }
      } else { const dr = Math.exp(-2.5 * h); v.x *= dr; v.z *= dr; }
      if (this.fuel < M.FUEL) this.fuel = Math.min(M.FUEL, this.fuel + M.FUEL_REGEN_GROUND * 0.6 * h);
      this.reserve = true;
    } else if (this.grounded && !this.sliding) {
      const speed = (this.crouching ? M.CROUCH : this.sprinting ? M.SPRINT : M.RUN) * haste;
      const tx = hasWish ? wish[0] * speed : 0, tz = hasWish ? wish[1] * speed : 0;
      const dx = tx - v.x, dz = tz - v.z, dl = Math.hypot(dx, dz);
      const step = (hasWish ? M.ACCEL : M.FRICTION) * h;
      if (dl <= step) { v.x = tx; v.z = tz; } else { v.x += dx / dl * step; v.z += dz / dl * step; }
      v.y -= M.GRAV * h;
    } else if (this.sliding) {
      const hs = Math.hypot(v.x, v.z);
      if (hs > 1e-3) {
        const k = Math.max(0, hs - M.SLIDE_FRICTION * h) / hs;
        v.x *= k; v.z *= k;
        if (hasWish) { // gentle steering
          const ang = Math.atan2(v.z, v.x), want = Math.atan2(wish[1], wish[0]);
          const da = clamp(wrapAngle(want - ang), -1.6 * h, 1.6 * h), s = Math.hypot(v.x, v.z);
          v.x = Math.cos(ang + da) * s; v.z = Math.sin(ang + da) * s;
        }
      }
      v.y -= M.GRAV * h;
    } else {
      if (inp.jumpHeld && this.fuel <= 0 && this.reserve && v.y < -2) { this.reserve = false; this.fuel = M.FUEL_RESERVE; this._ev('reserve'); }
      jet = !!inp.jumpHeld && this.fuel > 0;
      const nearCeil = p.y > this.arena.ceil - 4;
      if (jet) {
        let up = M.JET_UP * (v.y < 0 ? M.JET_RESCUE : 1);
        if (nearCeil) up *= clamp((this.arena.ceil - p.y) / 4, 0, 1);
        if (v.y < M.JET_VMAX) v.y = Math.min(M.JET_VMAX + M.GRAV * h, v.y + up * h);
        if (hasWish) {
          const cur = v.x * wish[0] + v.z * wish[1], max = M.JET_HMAX * haste;
          if (cur < max) { const add = Math.min(M.JET_HACCEL * h, max - cur); v.x += wish[0] * add; v.z += wish[1] * add; }
        }
        this.fuel = Math.max(0, this.fuel - M.FUEL_DRAIN * (this.hasteT > 0 ? 0.6 : 1) * h);
      } else if (hasWish) {
        const cur = v.x * wish[0] + v.z * wish[1], max = M.AIR_MAX * haste;
        if (cur < max) { const add = Math.min(M.AIR_ACCEL * h, max - cur); v.x += wish[0] * add; v.z += wish[1] * add; }
      }
      v.y -= M.GRAV * h;
      const dr = Math.exp(-M.AIR_DRAG * h); v.x *= dr; v.z *= dr;
    }
    if (!lift && this.lift) this.lift = null;
    if (jet !== this.jetting) { this.jetting = jet; this._ev(jet ? 'jet_on' : 'jet_off'); }
    if (jet) this.sinceJet = 0; else this.sinceJet += h;

    // ---- move + collide
    const wasGrounded = this.grounded, vyBefore = v.y;
    p.x += v.x * h; p.y += v.y * h; p.z += v.z * h;
    const st = A.collide(p, v, M.RADIUS, this.height, this._col, h);
    // step-down snap: walking down stairs / small ledges (<= 0.55 m) keeps you on your feet
    if (!st.grounded && wasGrounded && v.y <= 0 && !lift && this.dashT <= 0 && this.knockT <= 0) {
      const g = A.groundY(p.x, p.z, p.y + 0.01, M.RADIUS * 0.7, 0.01);
      if (g > -Infinity && p.y - g <= 0.56 && p.y - g > 0.001) { p.y = g; v.y = 0; st.grounded = true; st.groundKind = A.lastGroundKind; }
    }
    this.grounded = st.grounded && v.y <= 0.01;
    this.groundKind = st.groundKind;
    if (this.grounded) {
      this.groundT += h; this.airT = 0; this.lastGroundT = 0; this.reserve = true;
      if (!wasGrounded) this._ev('land', { speed: -vyBefore });
    } else { this.groundT = 0; this.airT += h; this.lastGroundT += h; }

    // ---- arena limits: energy barrier walls + ceiling
    const lim = A.bound - M.RADIUS;
    if (Math.abs(p.x) > lim) { p.x = Math.sign(p.x) * lim; v.x = -Math.sign(p.x) * Math.max(4, Math.abs(v.x) * 0.5); if (this.barrierT <= 0) { this.barrierT = 0.4; this._ev('barrier'); } }
    if (Math.abs(p.z) > lim) { p.z = Math.sign(p.z) * lim; v.z = -Math.sign(p.z) * Math.max(4, Math.abs(v.z) * 0.5); if (this.barrierT <= 0) { this.barrierT = 0.4; this._ev('barrier'); } }
    if (p.y + this.height > A.ceil) { p.y = A.ceil - this.height; if (v.y > 0) v.y = 0; }

    // ---- jump pads
    if (this.grounded && this.padCd <= 0) {
      const pad = A.padAt(p.x, p.y, p.z);
      if (pad) {
        v.set(pad.v[0], pad.v[1], pad.v[2]);
        p.y += 0.06; this.grounded = false; this.sliding = false; this.dashT = 0;
        this.padCd = 0.6; this.stats.pads++;
        this._ev('pad', { id: pad.id });
      }
    }

    // ---- fuel regen
    if (!jet) {
      if (this.grounded) { if (this.groundT > M.FUEL_GROUND_DELAY) this.fuel = Math.min(M.FUEL, this.fuel + M.FUEL_REGEN_GROUND * (this.hasteT > 0 ? 2 : 1) * h); }
      else if (this.sinceJet > M.FUEL_AIR_DELAY) this.fuel = Math.min(M.FUEL, this.fuel + M.FUEL_REGEN_AIR * (this.hasteT > 0 ? 2 : 1) * h);
    }

    // ---- kill zone (fell through a hazard gap into the cloud sea): brawl recovers, rounds eliminate
    if (p.y < A.killY) {
      this.stats.falls++;
      if (this.fallRecover) this.recover(); else this.die('fall');
    }
  }

  /** Out-of-bounds recovery: back to the nearest safe spot, small non-lethal penalty. */
  recover() {
    const A = this.arena, p = this.position;
    const from = [p.x, p.y, p.z];
    const s = A.recoverPoint(p.x, p.z);
    p.set(s.p[0], s.p[1] + 0.05, s.p[2]);
    this.velocity.set(0, 0, 0);
    this.grapple = null; this.dashT = 0; this.sliding = false; this.jetting = false;
    this.fuel = MOVE.FUEL; this.reserve = true;
    const pen = Math.max(0, Math.min(MOVE.RECOVER_DMG, this.hp - 1));
    if (pen > 0) { this.hp -= pen; this.sinceDamage = 0; this.damageTaken += pen; }
    this.stats.recovers++;
    this._ev('recover', { from, to: s.p.slice(), dmg: pen });
  }

  _releaseGrapple(viaJump) {
    if (!this.grapple) return;
    this.grapple = null;
    this.grappleCd = MOVE.GRAPPLE_CD;
    this._ev('grapple_release', { jump: !!viaJump });
  }

  _animTick(dt) {
    const a = this.anim, v = this.velocity;
    const hs = Math.hypot(v.x, v.z);
    a.speed = this.grounded ? hs : hs * 0.3;
    if (this.grounded && !this.sliding) a.phase = (a.phase + hs / (1.35 + 0.13 * hs) * Math.PI * dt) % (Math.PI * 200);
    if (hs > 0.2) {
      const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw), rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
      a.moveDir = Math.atan2(-(v.x * rx + v.z * rz), v.x * fx + v.z * fz);
    }
    a.jet = this.jetting ? 1 : Math.max(0, a.jet - dt * 4);
    if (this.dashT > 0) a.jet = Math.max(a.jet, 0.8);
    a.slide = this.sliding;
    a.sprint = this.sprinting;
    a.tumble = this.knockT > 0 && !this.grounded ? 1 : 0;
    a.dead = !this.alive;
    a.recoil = Math.max(0, a.recoil - dt * 8);
  }

  setWeaponVisual(wkey) { this.weaponKey = MESH_GUN[wkey] || 'pistol'; this.duelWeapon = wkey; }

  // ---- network
  /** Compact 30 Hz state. extra: { w (weapon key), ch (charge 0..1), firing, dt (damage taken this round) } */
  pack(extra = {}) {
    const p = this.position, v = this.velocity;
    let f = 0;
    if (this.grounded) f |= 1; if (this.jetting) f |= 2; if (this.sliding) f |= 4; if (this.dashT > 0) f |= 8;
    if (this.crouching) f |= 16; if (extra.firing) f |= 32; if (this.sprinting) f |= 64; if (this.anim.tumble) f |= 128;
    let pw = 0; if (this.overT > 0) pw |= 1; if (this.aegis > 0) pw |= 2; if (this.hasteT > 0) pw |= 4;
    const s = {
      t: Math.round(nowMs()),
      p: [r3(p.x), r3(p.y), r3(p.z)], v: [r2(v.x), r2(v.y), r2(v.z)],
      y: r3(this.yaw), pi: r3(this.pitch),
      hp: Math.round(this.hp * 10) / 10, ar: Math.round(this.armor), ag: Math.round(this.aegis), a: this.alive ? 1 : 0, f, pw,
      w: Math.max(0, WEAPON_INDEX.indexOf(extra.w || this.duelWeapon || 'arc')),
    };
    if (extra.ch) s.ch = r2(extra.ch);
    if (extra.dt !== undefined) s.dt = Math.round(extra.dt);
    if (this.grapple) s.g = [r2(this.grapple.ax), r2(this.grapple.ay), r2(this.grapple.az)];
    return s;
  }
}
const FROZEN = { mx: 0, mz: 0 };
const _wishV = [0, 0];

// ------------------------------------------------------------------------------------------------ remote proxy
const _RP = [0, 0, 0], _RV = [0, 0, 0], _RO = [0, 0, 0];
/** Interpolated view of the opponent from 'd_state' packets (hermite interpolation on a shared adaptive clock). */
export class DuelRemote {
  constructor(opts = {}) {
    this.id = opts.id || 'rival';
    this.name = opts.name || 'RIVAL';
    this.team = opts.team || 'red';
    this.isRemote = true;
    this._ownTiming = !opts.timing;
    this.timing = opts.timing || new LocalTiming(100);
    this.track = new InterpTrack({ maxExtrapMs: 150, snapDist: 10, bufferMs: 1000 });
    this.smoother = new ErrorSmoother({ decay: 12, snapDist: 6 });
    this.history = new PoseHistory();
    this.position = new THREE.Vector3();
    this.velocity = new THREE.Vector3();
    this.yaw = 0; this.pitch = 0;
    this.spec = { scale: 1, height: MOVE.HEIGHT };
    this.classKey = 'SCOUT';
    this.hp = MOVE.HP; this.armor = 0; this.aegis = 0; this.alive = true;
    this.grounded = true; this.jetting = false; this.sliding = false; this.crouching = false; this.sprinting = false;
    this.flags = 0; this.pw = 0; this.charge = 0; this.duelWeapon = 'arc'; this.weaponKey = 'pistol';
    this.grapple = null; this.damageTakenReported = 0;
    this.anim = { phase: 0, speed: 0, firing: false, aiming: false, dead: false, recoil: 0, moveDir: 0, jet: 0, slide: false, tumble: 0, sprint: false, swap: 0, mantle: -1, roll: 0 };
    this.hasState = false; this.lastRecvTime = 0; this.interpMode = 'empty';
    this.renderT = -Infinity;
    this._lastUpdate = null; this._teleport = false; this._recoilT = 0;
  }
  get low() { return this.sliding || this.crouching; }
  hitbox(out) { return hitboxOf(this.position, this.low, out); }
  eyePosition(out = new THREE.Vector3()) { return out.set(this.position.x, this.position.y + (this.low ? 0.95 : 1.55), this.position.z); }
  muzzlePosition(out) { return DuelPilot.prototype.muzzlePosition.call(this, out); }
  aimDirection(out) { return DuelPilot.prototype.aimDirection.call(this, out); }

  pushState(s, recvMs = nowMs()) {
    if (!s || !Array.isArray(s.p)) return;
    const t = typeof s.t === 'number' ? s.t : recvMs;
    if (this._ownTiming) this.timing.onPacket(t, recvMs);
    if (s.a && !this.alive && this.hasState) { this.track.reset(); this._teleport = true; }
    const snap = this.track.push(t, s.p, Array.isArray(s.v) ? s.v : null, { yaw: +s.y || 0, pitch: +s.pi || 0, s });
    if (!snap) return;
    this.hp = Number.isFinite(+s.hp) ? +s.hp : this.hp;
    this.armor = Number.isFinite(+s.ar) ? +s.ar : 0;
    this.aegis = Number.isFinite(+s.ag) ? +s.ag : 0;
    this.alive = !!s.a;
    const f = this.flags = s.f | 0;
    this.grounded = !!(f & 1); this.jetting = !!(f & 2); this.sliding = !!(f & 4); this.crouching = !!(f & 16);
    this.sprinting = !!(f & 64); this.anim.firing = !!(f & 32); this.anim.tumble = (f & 128) ? 1 : 0; this.dashing = !!(f & 8);
    this.pw = s.pw | 0;
    this.charge = +s.ch || 0;
    const wk = WEAPON_INDEX[s.w | 0] || 'arc';
    this.duelWeapon = wk; this.weaponKey = MESH_GUN[wk] || 'pistol';
    this.grapple = Array.isArray(s.g) ? { ax: +s.g[0], ay: +s.g[1], az: +s.g[2] } : null;
    if (Number.isFinite(+s.dt)) this.damageTakenReported = +s.dt;
    this.anim.dead = !this.alive;
    this.lastRecvTime = recvMs;
    if (!this.hasState) { this.hasState = true; this.position.set(s.p[0], s.p[1], s.p[2]); this.yaw = +s.y || 0; }
  }

  update(now = nowMs()) {
    const dt = this._lastUpdate === null ? 0 : clamp((now - this._lastUpdate) / 1000, 0, 0.25);
    this._lastUpdate = now;
    if (this.track.length) {
      const rt = this.timing.renderTime(now);
      this.renderT = rt;
      const res = this.track.sample(rt, _RP, _RV);
      this.interpMode = res.mode;
      if (res.mode === 'interp') {
        const a = res.a.extra, b = res.b.extra;
        this.yaw = a.yaw + wrapAngle(b.yaw - a.yaw) * res.u;
        this.pitch = a.pitch + (b.pitch - a.pitch) * res.u;
      } else { this.yaw = res.near.extra.yaw; this.pitch = res.near.extra.pitch; }
      this.smoother.apply(_RP, _RV, dt, _RO, this._teleport || res.mode === 'teleport');
      this._teleport = false;
      this.position.set(_RO[0], _RO[1], _RO[2]);
      this.velocity.set(_RV[0], _RV[1], _RV[2]);
      this.history.record(now, _RO[0], _RO[1], _RO[2]);
    }
    const a = this.anim, v = this.velocity, hs = Math.hypot(v.x, v.z);
    a.speed = this.grounded ? hs : hs * 0.3;
    if (this.grounded && !this.sliding) a.phase = (a.phase + hs / (1.35 + 0.13 * hs) * Math.PI * dt) % (Math.PI * 200);
    if (hs > 0.2) {
      const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw), rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
      a.moveDir = Math.atan2(-(v.x * rx + v.z * rz), v.x * fx + v.z * fz);
    }
    a.jet = this.jetting || this.dashing ? 1 : Math.max(0, a.jet - dt * 4);
    a.slide = this.sliding; a.sprint = this.sprinting;
    a.recoil = Math.max(0, a.recoil - dt * 8);
    if (a.firing && this.alive) { this._recoilT -= dt; if (this._recoilT <= 0) { a.recoil = 1; this._recoilT = 0.2; } } else this._recoilT = 0;
  }
  /** Snap to the newest state (round reset / teleport). */
  clearBuffer() { this.track.reset(); this.smoother.reset(); this._lastUpdate = null; this.history.clear(); this._teleport = true; }
  place(p, yaw) { this.clearBuffer(); this.position.set(p[0], p[1], p[2]); this.yaw = yaw || 0; this.velocity.set(0, 0, 0); }
  damage() { return { hp: this.hp, killed: false, taken: 0 }; }
  applyImpulse() {}
}

// ------------------------------------------------------------------------------------------------ input + camera
const _camPivot = new THREE.Vector3(), _camFwd = new THREE.Vector3(), _camRight = new THREE.Vector3(), _camDir = new THREE.Vector3();
const _camShoulder = new THREE.Vector3(), _camWant = new THREE.Vector3(), _eu = new THREE.Euler(), _tmp = new THREE.Vector3();
const DOUBLE_TAP_MS = 240;

export class DuelController {
  constructor(domElement) {
    this.dom = domElement || (typeof document !== 'undefined' ? document.body : null);
    this.enabled = true;
    this.yaw = 0; this.pitch = 0;
    this.sensitivity = 0.0022;
    this.firstPerson = false;
    this.keys = new Set();
    this._fire = false; this._zoom = false;
    this.E = { jump: false, shift: false, dash: false, dashDir: null, grapple: false, slot: -1, wheel: 0, quick: false, fireEdge: false, view: false };
    this._tap = {};
    this.baseFov = 78; this._fov = 78; this.kick = 0; this.shake = 0;
    this._pivot = new THREE.Vector3(); this._pivotInit = false; this._dist = 3.8; this._orbit = 0;
    this._wheelT = 0;
    this._onMouseMove = (e) => {
      if (!this.enabled || !this.locked) return;
      const s = this.sensitivity * (this._zoom ? 0.6 : 1);
      this.yaw = wrapAngle(this.yaw - (e.movementX || 0) * s);
      this.pitch = clamp(this.pitch - (e.movementY || 0) * s, -1.5, 1.5);
    };
    this._onMouseDown = (e) => {
      if (!this.enabled) return;
      if (!this.locked) { this.requestLock(); return; }
      if (e.button === 0) { this._fire = true; this.E.fireEdge = true; }
      if (e.button === 2) this._zoom = true;
    };
    this._onMouseUp = (e) => { if (e.button === 0) this._fire = false; if (e.button === 2) this._zoom = false; };
    this._onWheel = (e) => {
      if (!this.enabled || !this.locked) return;
      const t = nowMs();
      if (t - this._wheelT < 90 || Math.abs(e.deltaY || 0) < 1) return;
      this._wheelT = t; this.E.wheel = e.deltaY > 0 ? 1 : -1;
    };
    this._onContext = (e) => e.preventDefault();
    this._onKeyDown = (e) => {
      if (!this.enabled) return;
      const typing = e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA');
      if (typing) return;
      const c = e.code;
      if (c === 'Space' || c === 'Tab' || c === 'ControlLeft' || c === 'ControlRight') e.preventDefault();
      if (e.repeat) return;
      this.keys.add(c);
      if (c === 'Space') this.E.jump = true;
      if (c === 'ShiftLeft' || c === 'ShiftRight') this.E.shift = true;
      if (c === 'KeyE') this.E.grapple = true;
      if (c === 'KeyF') { this.E.fireEdge = true; }
      if (c === 'KeyQ') this.E.quick = true;
      if (c === 'KeyV') { this.firstPerson = !this.firstPerson; this.E.view = true; }
      const dig = /^(?:Digit|Numpad)([1-6])$/.exec(c);
      if (dig) this.E.slot = +dig[1] - 1;
      // double-tap a direction = dash that way
      const dirs = { KeyW: [0, 1], KeyS: [0, -1], KeyA: [-1, 0], KeyD: [1, 0] };
      if (dirs[c]) {
        const t = nowMs();
        if (t - (this._tap[c] || -1e9) < DOUBLE_TAP_MS) { this.E.dash = true; this.E.dashDir = dirs[c]; this._tap[c] = -1e9; }
        else this._tap[c] = t;
      }
    };
    this._onKeyUp = (e) => { this.keys.delete(e.code); };
    this._onBlur = () => { this.keys.clear(); this._fire = false; this._zoom = false; };
    this._onLockChange = () => { if (!this.locked) { this._fire = false; this._zoom = false; } };
    if (this.dom && this.dom.addEventListener) { this.dom.addEventListener('mousedown', this._onMouseDown); this.dom.addEventListener('contextmenu', this._onContext); }
    if (typeof window !== 'undefined') {
      window.addEventListener('mousemove', this._onMouseMove); window.addEventListener('mouseup', this._onMouseUp);
      window.addEventListener('keydown', this._onKeyDown); window.addEventListener('keyup', this._onKeyUp);
      window.addEventListener('blur', this._onBlur); window.addEventListener('wheel', this._onWheel, { passive: true });
    }
    if (typeof document !== 'undefined') document.addEventListener('pointerlockchange', this._onLockChange);
  }
  get locked() { return typeof document !== 'undefined' && !!this.dom && document.pointerLockElement === this.dom; }
  requestLock() { if (!this.dom || !this.dom.requestPointerLock) return; try { const r = this.dom.requestPointerLock(); if (r && r.catch) r.catch(() => {}); } catch (_) {} }
  exitLock() { if (typeof document !== 'undefined' && document.pointerLockElement) document.exitPointerLock(); }
  setEnabled(b) { this.enabled = !!b; if (!b) this._onBlur(); }
  setLook(yaw, pitch = 0) { this.yaw = yaw; this.pitch = pitch; this._pivotInit = false; }

  sample() {
    const on = this.enabled, k = this.keys, has = (c) => on && k.has(c), E = this.E;
    const out = {
      mx: (has('KeyD') ? 1 : 0) - (has('KeyA') ? 1 : 0),
      mz: (has('KeyW') ? 1 : 0) - (has('KeyS') ? 1 : 0),
      yaw: this.yaw, pitch: this.pitch,
      jump: on && E.jump, jumpHeld: has('Space'),
      sprint: has('ShiftLeft') || has('ShiftRight'), shiftEdge: on && E.shift,
      dash: on && E.dash, dashDir: E.dashDir,
      crouch: has('ControlLeft') || has('ControlRight') || has('KeyC'),
      grapple: on && E.grapple,
      fire: on && (this._fire || k.has('KeyF')), fireEdge: on && E.fireEdge,
      zoom: on && this._zoom,
      slot: on ? E.slot : -1, wheel: on ? E.wheel : 0, quick: on && E.quick,
    };
    E.jump = E.shift = E.dash = E.grapple = E.quick = E.fireEdge = E.view = false;
    E.dashDir = null; E.slot = -1; E.wheel = 0;
    return out;
  }

  /** Third-person (over the shoulder) or first-person camera with speed / dash FOV kick and shake. */
  updateCamera(camera, pilot, arena, dt, opts = {}) {
    dt = clamp(dt || 0, 0, 0.1);
    const dead = pilot.alive === false;
    const eye = pilot.eyePosition(_camPivot);
    if (!this._pivotInit) { this._pivot.copy(eye); this._pivotInit = true; }
    else {
      if (this._pivot.distanceTo(eye) > 8) this._pivot.copy(eye);
      const kh = 1 - Math.exp(-45 * dt), kv = 1 - Math.exp(-22 * dt);
      this._pivot.x += (eye.x - this._pivot.x) * kh; this._pivot.z += (eye.z - this._pivot.z) * kh;
      this._pivot.y += (eye.y - this._pivot.y) * kv;
    }
    let yaw = this.yaw, pitch = this.pitch, wantDist = this.firstPerson ? 0 : 3.7, side = this.firstPerson ? 0 : 1.05, up = this.firstPerson ? 0 : 0.55;
    if (dead) {
      this._orbit += dt * 0.4; yaw = pilot.yaw + 0.6 + this._orbit; pitch = -0.4; wantDist = 6; side = 0; up = 0.5;
    } else this._orbit = 0;
    if (opts.zoom && !dead) { wantDist = this.firstPerson ? 0 : 2.2; side = this.firstPerson ? 0 : 0.6; }
    _camFwd.set(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
    _camRight.set(Math.cos(yaw), 0, -Math.sin(yaw));
    // shoulder offset with wall check
    let s = side;
    if (arena && Math.abs(s) > 0.01) {
      const hit = arena.raycast(this._pivot.x, this._pivot.y, this._pivot.z, _camRight.x, 0, _camRight.z, s + 0.3);
      if (hit) s = Math.max(0, hit.dist - 0.3);
    }
    _camShoulder.copy(this._pivot).addScaledVector(_camRight, s); _camShoulder.y += up;
    let allowed = wantDist;
    _camDir.copy(_camFwd).negate();
    if (arena && wantDist > 0.05) {
      const hit = arena.raycast(_camShoulder.x, _camShoulder.y, _camShoulder.z, _camDir.x, _camDir.y, _camDir.z, wantDist + 0.3);
      if (hit) allowed = Math.max(0.3, hit.dist - 0.3);
    }
    if (allowed < this._dist) this._dist = allowed; else this._dist = damp(this._dist, allowed, 7, dt);
    _camWant.copy(_camShoulder).addScaledVector(_camDir, this._dist);
    // shake
    if (this.shake > 0) {
      const a = this.shake * 0.12;
      _camWant.x += (Math.random() - 0.5) * a; _camWant.y += (Math.random() - 0.5) * a; _camWant.z += (Math.random() - 0.5) * a;
      this.shake = Math.max(0, this.shake - dt * 3);
    }
    camera.position.copy(_camWant);
    camera.quaternion.setFromEuler(_eu.set(pitch, yaw, 0, 'YXZ'));
    // FOV: speed + kicks (dash / pads / grapple), zoom
    const sp = pilot.velocity ? pilot.velocity.length() : 0;
    this.kick = Math.max(0, this.kick - dt * 30);
    let fov = this.baseFov + Math.min(14, Math.max(0, sp - 12) * 0.8) + this.kick;
    if (opts.zoom && !dead) fov = opts.zoomFov || this.baseFov * 0.62;
    this._fov = damp(this._fov, fov, opts.zoom ? 14 : 9, dt);
    if (Math.abs(camera.fov - this._fov) > 0.01) { camera.fov = this._fov; camera.updateProjectionMatrix(); }
  }
  addKick(deg) { this.kick = Math.min(18, this.kick + deg); }

  crosshairRay(camera, outO, outD) {
    camera.getWorldDirection(outD);
    outO.copy(camera.position);
    if (this._pivotInit) { const t = _tmp.copy(this._pivot).sub(camera.position).dot(outD); if (t > 0) outO.addScaledVector(outD, t); }
    return { origin: outO, dir: outD };
  }

  dispose() {
    if (this.dom && this.dom.removeEventListener) { this.dom.removeEventListener('mousedown', this._onMouseDown); this.dom.removeEventListener('contextmenu', this._onContext); }
    if (typeof window !== 'undefined') {
      window.removeEventListener('mousemove', this._onMouseMove); window.removeEventListener('mouseup', this._onMouseUp);
      window.removeEventListener('keydown', this._onKeyDown); window.removeEventListener('keyup', this._onKeyUp);
      window.removeEventListener('blur', this._onBlur); window.removeEventListener('wheel', this._onWheel);
    }
    if (typeof document !== 'undefined') document.removeEventListener('pointerlockchange', this._onLockChange);
    this.exitLock();
  }
}

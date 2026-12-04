// heroes.js — STARFALL: GROUND ASSAULT hero units, killstreak rewards and their effects.
// Installed onto Battle.prototype (infantry.js) as a mixin, plus HeroFX (world-space visuals).
// Rules: the owner of a soldier simulates it (local player on its own peer, bots on the authority); hits are
// applied through Battle._damageSoldier, which already routes damage to the right peer. Visual events are
// broadcast as small 'fx' payloads ({k, id, team, p, q, seed}) and replayed with showFx() on the other peer.
// Original content only: the arc-blade is a wide crescent energy cleaver; no lightsabers, no mystic powers.
import * as THREE from 'three';
import { HERO, heroTitle } from './soldier.js';

const ENEMY = { blue: 'red', red: 'blue' };
const TEAM_COLOR = { blue: 0x44ccff, red: 0xff5533 };
const DEG = Math.PI / 180;
const COS_SWING = Math.cos((HERO.ARC_DEG / 2) * DEG);
const COS_GUARD = Math.cos((HERO.GUARD_ARC_DEG / 2) * DEG);
export const HERO_BOT_INTERVAL = 100;
export const RECON_TIME = 10;
export const ORBITAL = { RANGE: 150, RADIUS: 7, WARN: 3, BLASTS: 5, SPAN: 2, BLAST_R: 6, DMG: 160, KB: 15 };
export const STREAK = { RECON: 3, ORBITAL: 5 };
export const HERO_POINTS = { kill: 100, assist: 50, capture: 150, head: 25 };
const IDLE = { attack: false, guard: false, dash: false, slam: false };

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _kb = new THREE.Vector3();
const _p = new THREE.Vector3(), _q = new THREE.Vector3(), _n = new THREE.Vector3();
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const r2 = (x) => Math.round(x * 100) / 100;
const arr = (v) => [r2(v.x), r2(v.y), r2(v.z)];
const vec = (a, out = new THREE.Vector3()) => (Array.isArray(a) ? out.set(+a[0] || 0, +a[1] || 0, +a[2] || 0) : out.copy(a));
const rand = (a, b) => a + Math.random() * (b - a);
const yawTo = (dx, dz) => Math.atan2(-dx, -dz);
const wrapAngle = (a) => { a = (a + Math.PI) % (Math.PI * 2); if (a < 0) a += Math.PI * 2; return a - Math.PI; };
function mulberry(a) {
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function crouchT(s) { return s._crouchT !== undefined ? s._crouchT : (s.crouching ? 1 : 0); }
function chestOf(s, out) {
  const k = (s.spec && s.spec.scale) || 1;
  return out.set(s.position.x, s.position.y + (1.2 - 0.35 * crouchT(s)) * k, s.position.z);
}
function headOf(s, out) {
  if (s.headPosition) return s.headPosition(out);
  return out.set(s.position.x, s.position.y + 1.65, s.position.z);
}
/** cos(angle) between soldier facing and the direction to (x, z). */
function facingCos(s, x, z) {
  const dx = x - s.position.x, dz = z - s.position.z;
  const d = Math.hypot(dx, dz);
  if (d < 1e-4) return 1;
  return (dx * -Math.sin(s.yaw) + dz * -Math.cos(s.yaw)) / d;
}

// =================================================================================================================
// Battle mixin
// =================================================================================================================
export const heroMethods = {
  _heroInit() {
    this.heroPoints = 0;
    this.heroQueued = false;
    this.streak = 0;
    this.rewards = { recon: false, orbital: false };
    this.reconUntil = -1;
    this.orbitals = [];
    this._heroTimer = { blue: 0, red: 0 };
    this.fx = new HeroFX(this.world);
  },

  // ---------------------------------------------------------------------------------------------------- queries
  /** Living hero on a team (any soldier: local, remote human or bot), else null. */
  heroOnField(team) {
    const chk = (s) => s && s.alive && s.classKey === 'HERO' && s.team === team;
    if (chk(this.local)) return this.local;
    for (const r of this.remotes) if (chk(r.soldier)) return r.soldier;
    for (const b of this.bots) if (chk(b.soldier)) return b.soldier;
    return null;
  },
  heroes() {
    return this.allSoldiers().filter((s) => s.classKey === 'HERO');
  },
  get heroReady() { return this.heroPoints >= HERO.POINTS; },
  reconActive() { return this.time < this.reconUntil; },

  // ------------------------------------------------------------------------------------------- becoming a hero
  /** Local player presses H. Returns {ok, reason}. If an ally hero is alive the request is queued. */
  tryBecomeHero() {
    const s = this.local;
    if (!s || !s.alive) return { ok: false, reason: 'dead' };
    if (s.classKey === 'HERO') return { ok: false, reason: 'already' };
    if (this.heroPoints < HERO.POINTS) return { ok: false, reason: 'points' };
    if (this.winner) return { ok: false, reason: 'over' };
    const other = this.heroOnField(s.team);
    if (other) { this.heroQueued = true; return { ok: false, reason: 'occupied', by: other }; }
    this.heroQueued = false;
    this.heroPoints = 0;
    this._makeHero(s);
    return { ok: true };
  },

  _makeHero(s) {
    s._prevClass = s.classKey === 'HERO' ? (s._prevClass || 'TROOPER') : s.classKey;
    s.setClass('HERO');
    s.hp = s.spec.hp; s.grenades = 0; s.heat = 0; s.overheated = false; s.spin = 0;
    s._lastDmgT = -99;
    if (this._lastHp) this._lastHp.set(s, s.hp);
    this._stat(s, !!s._botRef);
    this._fx({ k: 'transform', id: s.id, team: s.team, p: arr(s.position) });
  },

  _unHero(s) {
    if (s.classKey !== 'HERO') return;
    s.setClass(s._prevClass && s._prevClass !== 'HERO' ? s._prevClass : 'TROOPER');
    this._stat(s, !!s._botRef);
  },

  _heroQueueCheck() {
    const s = this.local;
    if (!this.heroQueued || !s) return;
    if (!this.heroReady || s.classKey === 'HERO') { this.heroQueued = false; return; }
    if (s.alive && !this.heroOnField(s.team)) {
      const r = this.tryBecomeHero();
      if (r.ok) this._emit('heroQueueDone', {});
    }
  },

  // AI command fields a hero per team every ~100 s while none is alive.
  _updateHeroSpawns(dt) {
    if (this.winner) return;
    for (const team of ['blue', 'red']) {
      if (this.heroOnField(team)) { this._heroTimer[team] = 0; continue; }
      if (this.local && this.local.team === team && this.heroQueued) continue;
      this._heroTimer[team] += dt;
      if (this._heroTimer[team] < HERO_BOT_INTERVAL) continue;
      const cands = this.bots.filter((b) => b.soldier.team === team && b.soldier.alive && b.soldier.classKey !== 'HERO' && !b.soldier.isRemote);
      if (!cands.length) continue;
      this.spawnBotHero(team, cands[(Math.random() * cands.length) | 0]);
    }
  },

  /** Authority: turn a bot into its team's hero (also a debug hook). */
  spawnBotHero(team, bot) {
    if (!this.authority) return null;
    bot = bot || this.bots.find((b) => b.soldier.team === team && b.soldier.alive && b.soldier.classKey !== 'HERO');
    if (!bot) return null;
    this._heroTimer[team] = 0;
    this._makeHero(bot.soldier);
    const br = bot.brain;
    br.mode = 'move'; br.coverSpot = null; br.guardUntil = 0;
    return bot;
  },

  // -------------------------------------------------------------------------------------------- hero simulation
  /**
   * Per-frame ability logic for a hero simulated on this peer (after its Soldier.update).
   * ctl = { attack, guard, dash (edge), slam (edge), moveX, moveZ (local), dirX, dirZ (world dash dir override) }
   */
  _heroTick(s, dt, ctl = IDLE) {
    const H = s.hero;
    if (!H) return;
    const a = s.anim;
    if (!s.alive) {
      H.guard = false; H.swinging = false; H.dashing = false;
      a.guard = false; a.swing = -1;
      return;
    }
    H.dashCd = Math.max(0, H.dashCd - dt);
    H.slamCd = Math.max(0, H.slamCd - dt);
    if (H.stunT > 0) H.stunT = Math.max(0, H.stunT - dt);
    const stunned = H.stunT > 0;

    // guard (frontal barrier): drains while held, regenerates after release, breaks -> stun
    const wantGuard = !!ctl.guard && !stunned && !H.swinging && !s._dash && !s._slam && H.guardMeter > 0;
    if (wantGuard) {
      H.guardMeter = Math.max(0, H.guardMeter - dt / HERO.GUARD_TIME);
      H.guardRegenT = 0.5;
      if (H.guardMeter <= 0) this._guardBreak(s);
    } else {
      H.guardRegenT -= dt;
      if (H.guardRegenT <= 0) H.guardMeter = Math.min(1, H.guardMeter + dt / HERO.GUARD_REGEN_TIME);
    }
    H.guard = wantGuard && H.guardMeter > 0 && H.stunT <= 0;

    // combo swings
    if (H.swinging) {
      H.swingT += dt;
      this._heroMelee(s);
      if (H.swingT >= HERO.SWING_T) { H.swinging = false; H.comboIdle = 0; }
    } else {
      H.comboIdle += dt;
      if (H.comboIdle > HERO.COMBO_RESET) H.combo = 0;
    }
    if (ctl.attack && !H.swinging && !stunned && !H.guard && !s._dash && !s._slam) {
      H.combo = H.combo >= 3 ? 1 : H.combo + 1;
      H.swinging = true; H.swingT = 0; H.hitSet.clear();
      H.swingId = (H.swingId % 999) + 1;
      s._sinceShot = 0; s.sprinting = false;
    }

    // blink dash
    if (ctl.dash && H.dashCd <= 0 && !stunned && !s._slam && !s._dash) {
      let dx = ctl.dirX, dz = ctl.dirZ;
      if (dx === undefined || dz === undefined) {
        const mx = ctl.moveX || 0, mz = ctl.moveZ || 0;
        const fx = -Math.sin(s.yaw), fz = -Math.cos(s.yaw), rx = Math.cos(s.yaw), rz = -Math.sin(s.yaw);
        dx = fx * mz + rx * mx; dz = fz * mz + rz * mx;
        if (Math.hypot(dx, dz) < 0.1) { dx = fx; dz = fz; }
      }
      const from = _a.copy(s.position);
      const d = s.startDash(dx, dz);
      const l = Math.hypot(dx, dz) || 1;
      const to = _b.set(from.x + dx / l * d, from.y, from.z + dz / l * d);
      H.dashCd = HERO.DASH_CD; H.dashing = true; H.dashPrev.copy(s.position); H.dashHit.clear();
      H.guard = false; H.swinging = false;
      this._fx({ k: 'dash', id: s.id, team: s.team, p: arr(from), q: arr(to) });
    }
    if (H.dashing) {
      this._heroDashSweep(s);
      H.dashPrev.copy(s.position);
      if (!s._dash) H.dashing = false;
    }

    // shockwave slam
    if (ctl.slam && H.slamCd <= 0 && !stunned && !s._slam && !s._dash) {
      s.startSlam();
      H.slamCd = HERO.SLAM_CD; H.guard = false; H.swinging = false;
    }
    if (s.slamLanded) { s.slamLanded = false; this._heroSlamLand(s); }

    a.guard = H.guard;
    a.swing = H.swinging ? Math.min(0.999, H.swingT / HERO.SWING_T) : -1;
    a.combo = H.combo;
    a.swingId = H.swingId;
    if (H.swinging) a.firing = true;
  },

  _guardBreak(s) {
    const H = s.hero;
    if (!H) return;
    H.guardMeter = 0; H.guard = false; H.stunT = HERO.GUARD_STUN;
    s.anim.guard = false; s.anim.flinch = 1;
    this._fx({ k: 'guardbreak', id: s.id, team: s.team, p: arr(chestOf(s, _c)) });
  },

  /** Is `victim` guarding against something coming from (x, z)? */
  _guardBlocks(victim, x, z) {
    return !!(victim && victim.alive && victim.anim && victim.anim.guard && facingCos(victim, x, z) >= COS_GUARD);
  },

  /** A bolt / swing from `src` was absorbed by victim's barrier: spark there, drain guard (if simulated here). */
  _absorb(victim, src, cost = 0.035) {
    const k = (victim.spec && victim.spec.scale) || 1;
    _n.set(src.x - victim.position.x, 0, src.z - victim.position.z);
    if (_n.lengthSq() < 1e-6) _n.set(-Math.sin(victim.yaw), 0, -Math.cos(victim.yaw));
    _n.normalize();
    const p = _p.set(victim.position.x + _n.x * 1.05 * k, victim.position.y + 1.15 * k, victim.position.z + _n.z * 1.05 * k);
    if (this.fx) this.fx.absorb(p, _n, victim.team);
    if (victim.hero && victim.hero.guard) {
      victim.hero.guardMeter = Math.max(0, victim.hero.guardMeter - cost);
      victim.hero.guardRegenT = 0.5;
      if (victim.hero.guardMeter <= 0) this._guardBreak(victim);
    }
    this._emit('guardAbsorb', { pos: p.clone(), victimId: victim.id, local: victim === this.local });
  },

  _heroMelee(s) {
    const H = s.hero;
    const u = H.swingT / HERO.SWING_T;
    if (u < HERO.HIT_U0 || u > HERO.HIT_U1) return;
    const fx = -Math.sin(s.yaw), fz = -Math.cos(s.yaw);
    const list = this._teamLists ? this._teamLists[ENEMY[s.team]] : [];
    for (const t of list) {
      if (!t.alive || H.hitSet.has(t)) continue;
      const dx = t.position.x - s.position.x, dz = t.position.z - s.position.z, dy = t.position.y - s.position.y;
      if (dy > 2.4 || dy < -2.0) continue;
      const d = Math.hypot(dx, dz);
      const tr = (t.spec && t.spec.radius) || 0.4;
      if (d - tr > HERO.REACH) continue;
      if (d > 0.6 && (dx * fx + dz * fz) / d < COS_SWING) continue;
      chestOf(s, _a); chestOf(t, _b);
      if (this.world.lineOfSight && !this.world.lineOfSight(_a, _b)) continue;
      H.hitSet.add(t);
      if (this._guardBlocks(t, s.position.x, s.position.z)) { this._absorb(t, s.position, 0.12); continue; }
      let dmg = HERO.COMBO_DMG[clamp((H.combo || 1) - 1, 0, 2)];
      if (s._botRef && !t._botRef) dmg *= this.diff.dmgVsHuman;
      const kb = H.combo === 3 && d > 1e-3 ? _kb.set(dx / d * 5, 4, dz / d * 5) : null;
      this._damageSoldier(t, dmg, false, s, 'Arc-Blade', s.position, kb);
      chestOf(t, _b);
      if (this.fx) this.fx.melee(_b, s.team);
      this._emit('meleeHit', { pos: _b.clone(), attackerId: s.id, local: s === this.local });
    }
  },

  _heroDashSweep(s) {
    const H = s.hero;
    const A = H.dashPrev, B = s.position;
    const sx = B.x - A.x, sz = B.z - A.z;
    const L2 = sx * sx + sz * sz;
    const list = this._teamLists ? this._teamLists[ENEMY[s.team]] : [];
    for (const t of list) {
      if (!t.alive || H.dashHit.has(t)) continue;
      if (Math.abs(t.position.y - s.position.y) > 2.2) continue;
      let u = L2 > 1e-6 ? ((t.position.x - A.x) * sx + (t.position.z - A.z) * sz) / L2 : 0;
      u = clamp(u, 0, 1);
      const cx = A.x + sx * u - t.position.x, cz = A.z + sz * u - t.position.z;
      const tr = (t.spec && t.spec.radius) || 0.4;
      if (cx * cx + cz * cz > (HERO.DASH_RADIUS + tr) ** 2) continue;
      H.dashHit.add(t);
      let dmg = HERO.DASH_DMG;
      if (s._botRef && !t._botRef) dmg *= this.diff.dmgVsHuman;
      this._damageSoldier(t, dmg, false, s, 'Blink Dash', A, null);
      chestOf(t, _b);
      if (this.fx) this.fx.melee(_b, s.team);
      this._emit('meleeHit', { pos: _b.clone(), attackerId: s.id, local: s === this.local });
    }
  },

  _heroSlamLand(s) {
    const p = _q.copy(s.position);
    this._fx({ k: 'slam', id: s.id, team: s.team, p: arr(p) });
    const R = HERO.SLAM_RADIUS;
    const src = _a.set(p.x, p.y + 0.6, p.z);
    const list = this._teamLists ? this._teamLists[ENEMY[s.team]].slice() : [];
    for (const t of list) {
      if (!t.alive) continue;
      const dx = t.position.x - p.x, dz = t.position.z - p.z, dy = t.position.y - p.y;
      if (Math.abs(dy) > 3) continue;
      const d = Math.hypot(dx, dz);
      const tr = (t.spec && t.spec.radius) || 0.4;
      if (d - tr > R) continue;
      chestOf(t, _b);
      if (this.world.lineOfSight && !this.world.lineOfSight(src, _b) && !this.world.lineOfSight(src, _c.set(t.position.x, t.position.y + 0.5, t.position.z))) continue;
      const f = clamp(1 - d / R, 0, 1);
      let dmg = HERO.SLAM_DMG * (d < 1.5 ? 1 : 1 - 0.65 * clamp((d - 1.5) / (R - 1.5), 0, 1));
      if (s._botRef && !t._botRef) dmg *= this.diff.dmgVsHuman;
      const ux = d > 1e-3 ? dx / d : 1, uz = d > 1e-3 ? dz / d : 0;
      const kb = _kb.set(ux * (13 * f + 5), 7 * f + 4, uz * (13 * f + 5));
      this._damageSoldier(t, dmg, false, s, 'Shockwave Slam', p, kb);
    }
  },

  // ---------------------------------------------------------------------------------------------- hero bot AI
  /** Hero bot: rush, dash to close, slam clusters, guard against ranged fire. Returns false when idle (no foe). */
  _driveHeroBot(bot, dt) {
    const s = bot.soldier, b = bot.brain, D = this.diff, H = s.hero;
    const t = b.target;
    if (!H || !t || !t.alive || this.winner) return false;
    const recent = b.visible || this.time - b.lastSeenT < 3;
    if (!recent) return false;
    const tp = b.visible ? t.position : b.lastKnown;
    const dx = tp.x - s.position.x, dz = tp.z - s.position.z;
    const d = Math.hypot(dx, dz) || 1e-3;
    const ux = dx / d, uz = dz / d;
    const want = b.desired.set(0, 0, 0);
    const tr = (t.spec && t.spec.radius) || 0.4;
    const reach = HERO.REACH - 0.4 + tr;
    if (d > reach * 0.75) want.set(ux, 0, uz);
    else {
      // close: circle a little so it doesn't stand still
      if (this.time > b.strafeT) { b.strafeDir = Math.random() < 0.5 ? -1 : 1; b.strafeT = this.time + rand(0.6, 1.4); }
      want.set(-uz * b.strafeDir * 0.35, 0, ux * b.strafeDir * 0.35);
    }
    if (want.lengthSq() > 1e-4) {
      const l = want.length(); want.divideScalar(l);
      this._whisker(s, want);
      want.x += b.avoidDir.x * 0.5; want.z += b.avoidDir.z * 0.5;
      const l2 = Math.hypot(want.x, want.z);
      if (l2 > 1) { want.x /= l2; want.z /= l2; }
      if (d <= reach * 0.75) want.multiplyScalar(0.35);
    }
    if (this.time < b.sideT) want.copy(b.sideDir);
    b.wantMove = want.lengthSq() > 0.04;
    b.stillT = b.wantMove ? 0 : b.stillT + dt;

    const desiredYaw = yawTo(dx, dz);
    const turn = D.turn * 1.5 * dt;
    s.yaw = s.yaw + clamp(wrapAngle(desiredYaw - s.yaw), -turn, turn);
    const yawErr = Math.abs(wrapAngle(desiredYaw - s.yaw));

    // guard when taking fire at range
    if (this.time - (s._lastDmgT ?? -99) < 0.5 && d > 9 && H.guardMeter > 0.45 && !(b.guardUntil > this.time)) b.guardUntil = this.time + rand(0.8, 1.6);
    const guard = this.time < (b.guardUntil || 0) && H.guardMeter > 0.15 && d > 4;
    const ready = this.time > b.reactUntil;
    const attack = b.visible && ready && d < reach && yawErr < 0.6 && !guard;
    const dash = b.visible && ready && d > 6 && d < 12 && H.dashCd <= 0 && yawErr < 0.3 && Math.random() < dt * 4;
    let slam = false;
    if (H.slamCd <= 0 && s.grounded && ready) {
      let n = 0;
      for (const o of this._teamLists[ENEMY[s.team]]) if (o.alive && o.position.distanceToSquared(s.position) < 5.5 * 5.5) n++;
      slam = n >= 2 || (n >= 1 && s.hp < s.spec.hp * 0.4);
    }

    const fx = -Math.sin(s.yaw), fz = -Math.cos(s.yaw), rx = Math.cos(s.yaw), rz = -Math.sin(s.yaw);
    const inp = this._heroInp || (this._heroInp = {});
    inp.moveZ = want.x * fx + want.z * fz;
    inp.moveX = want.x * rx + want.z * rz;
    inp.yaw = s.yaw; inp.pitch = 0;
    inp.sprint = d > 6 && !guard; inp.crouch = false; inp.aim = false;
    inp.jump = b.jumpReq; b.jumpReq = false;
    s.update(dt, inp);
    const c = this._heroCtl || (this._heroCtl = {});
    c.attack = attack; c.guard = guard; c.dash = dash; c.slam = slam; c.dirX = ux; c.dirZ = uz;
    this._heroTick(s, dt, c);
    return true;
  },

  // ------------------------------------------------------------------------------------------- points / streaks
  _addHeroPoints(n) {
    const s = this.local;
    if (!s || s.classKey === 'HERO' || !(n > 0)) return;
    const was = this.heroReady;
    this.heroPoints = Math.min(HERO.POINTS, this.heroPoints + n);
    if (!was && this.heroReady) this._emit('heroReady', {});
  },
  _localKill(head) {
    this.streak++;
    this._addHeroPoints(HERO_POINTS.kill + (head ? HERO_POINTS.head : 0));
    if (this.streak % 5 === STREAK.RECON && !this.rewards.recon) { this.rewards.recon = true; this._emit('streakReward', { kind: 'recon', streak: this.streak }); }
    if (this.streak % 5 === 0 && !this.rewards.orbital) { this.rewards.orbital = true; this._emit('streakReward', { kind: 'orbital', streak: this.streak }); }
  },
  _localCapture() { this._addHeroPoints(HERO_POINTS.capture); },
  _assistCheck(victim, killerId) {
    if (!victim || !this.local) return;
    const t = victim._hitByLocalT;
    victim._hitByLocalT = undefined;
    if (victim === this.local || killerId === this.local.id || t === undefined) return;
    if (this.time - t < 10) { this._addHeroPoints(HERO_POINTS.assist); this._emit('assist', { victim }); }
  },
  /** Hooks from Battle._onDeath (authority + local deaths on guests). */
  _heroOnDeath(victim, killer, head) {
    if (victim === this.local) { this.streak = 0; }
    if (killer && killer === this.local && victim !== killer) this._localKill(head);
    else this._assistCheck(victim, killer ? killer.id : null);
    if (victim.classKey === 'HERO' && (victim === this.local || (victim._botRef && this.authority))) {
      this._fx({ k: 'herodown', id: victim.id, team: victim.team, p: arr(victim.position) });
    }
    if (victim.hero) { victim.hero.guard = false; victim.hero.swinging = false; }
  },

  // ---------------------------------------------------------------------------------------------- recon pulse
  useRecon() {
    const s = this.local;
    if (!s || !s.alive || !this.rewards.recon) return false;
    this.rewards.recon = false;
    this.reconUntil = this.time + RECON_TIME;
    this._fx({ k: 'recon', id: s.id, team: s.team, p: arr(s.position) });
    return true;
  },

  // ------------------------------------------------------------------------------------------- orbital strike
  /** Local player confirms a target. Authority runs the damaging strike; a guest sends a request. */
  callOrbital(pos) {
    const s = this.local;
    if (!s || !this.rewards.orbital || !pos) return false;
    if (s.position.distanceTo(pos) > ORBITAL.RANGE + 5) return false;
    this.rewards.orbital = false;
    const seed = (Math.random() * 2147483647) | 0;
    const d = { k: 'orbital', id: s.id, team: s.team, p: arr(pos), seed };
    this.startOrbital(pos, s.team, s.id, seed, this.authority);
    if (this.authority) this._emit('fx', d);
    else this._emit('orbitalRequest', d);
    return true;
  },
  /** Authority: a guest asked for a strike. */
  hostOrbital(d) {
    if (!this.authority || !d || !d.p) return;
    if (this.orbitals.some((o) => o.seed === d.seed)) return;
    this.startOrbital(vec(d.p), d.team === 'red' ? 'red' : 'blue', d.id, d.seed | 0, true);
    this._emit('fx', { k: 'orbital', id: d.id, team: d.team, p: d.p, seed: d.seed });
  },
  startOrbital(pos, team, ownerId, seed, damaging) {
    const rng = mulberry(seed | 0);
    const c = vec(pos).clone();
    const blasts = [];
    for (let i = 0; i < ORBITAL.BLASTS; i++) {
      const ang = rng() * Math.PI * 2, r = Math.sqrt(rng()) * ORBITAL.RADIUS;
      const x = c.x + Math.cos(ang) * r, z = c.z + Math.sin(ang) * r;
      let y = c.y;
      try { const g = this.world.groundY ? this.world.groundY(x, z, c.y + 6) : (this.world.heightAt ? this.world.heightAt(x, z) : c.y); if (Number.isFinite(g)) y = g; } catch (_) { /* keep */ }
      blasts.push({ x, y, z, t: ORBITAL.WARN + i * (ORBITAL.SPAN / (ORBITAL.BLASTS - 1)), done: false });
    }
    const o = { pos: c, team, ownerId, seed, damaging: !!damaging, t: 0, blasts, fxh: this.fx ? this.fx.orbitalStart(c, team) : null };
    this.orbitals.push(o);
    this._emit('fxShown', { k: 'orbital', pos: c.clone(), team, id: ownerId });
    return o;
  },
  _updateOrbitals(dt) {
    for (let i = this.orbitals.length - 1; i >= 0; i--) {
      const o = this.orbitals[i];
      o.t += dt;
      if (this.fx) this.fx.orbitalUpdate(o.fxh, o.t);
      for (const bl of o.blasts) {
        if (bl.done || o.t < bl.t) continue;
        bl.done = true;
        const bp = _p.set(bl.x, bl.y, bl.z);
        if (this.fx) this.fx.orbitalBlast(bp, o.fxh);
        this._emit('orbitalBlast', { pos: bp.clone(), team: o.team });
        if (o.damaging) this._orbitalDamage(o, bp);
      }
      if (o.t > ORBITAL.WARN + ORBITAL.SPAN + 1.2) {
        if (this.fx) this.fx.orbitalEnd(o.fxh);
        this.orbitals.splice(i, 1);
      }
    }
  },
  _orbitalDamage(o, bp) {
    const R = ORBITAL.BLAST_R;
    const owner = this._findSoldier(o.ownerId);
    const src = _a.set(bp.x, bp.y + 1.0, bp.z);
    for (const t of this.allSoldiers()) {
      if (!t.alive || t.team === o.team) continue;
      chestOf(t, _b);
      const d = _b.distanceTo(bp);
      if (d > R) continue;
      if (this.world.lineOfSight && !this.world.lineOfSight(src, _b) && !this.world.lineOfSight(src, headOf(t, _c))) continue;
      const f = clamp(1 - d / R, 0, 1);
      const dmg = ORBITAL.DMG * (d < 2 ? 1 : 1 - 0.8 * clamp((d - 2) / (R - 2), 0, 1));
      const hx = t.position.x - bp.x, hz = t.position.z - bp.z, hl = Math.hypot(hx, hz) || 1;
      const kb = _kb.set(hx / hl * (ORBITAL.KB * f + 4), 9 * f + 4, hz / hl * (ORBITAL.KB * f + 4));
      this._damageSoldier(t, dmg, false, owner, 'Orbital Strike', bp, kb);
    }
  },

  // -------------------------------------------------------------------------------------------- fx plumbing
  /** Locally originated effect: play it and forward to the other peer ('fx' event). */
  _fx(d) {
    this._playFx(d);
    this._emit('fx', d);
  },
  /** Effect received from the network (visual + local bookkeeping only). */
  showFx(d) {
    if (!d || !d.k) return;
    if (d.k === 'orbital') {
      if (!this.orbitals.some((o) => o.seed === d.seed) && d.p) this.startOrbital(vec(d.p), d.team === 'red' ? 'red' : 'blue', d.id, d.seed | 0, false);
      return;
    }
    if (d.k === 'recon' && this.local && d.id !== this.local.id) {
      if (d.team === this.local.team) { this.reconUntil = this.time + RECON_TIME; this._emit('allyRecon', { id: d.id }); }
      else this._emit('enemyRecon', { id: d.id });
    }
    this._playFx(d);
  },
  _playFx(d) {
    const p = d.p ? vec(d.p, new THREE.Vector3()) : null;
    const fx = this.fx;
    const s = d.id !== undefined ? this._findSoldier(d.id) : null;
    switch (d.k) {
      case 'transform':
        if (fx && p) fx.transform(p, d.team);
        this._emit('heroEnter', { team: d.team, id: d.id, name: s ? s.name : '', title: heroTitle(d.team), local: !!(s && s === this.local) });
        break;
      case 'dash':
        if (fx && p && d.q) fx.dash(p, vec(d.q), d.team, s);
        break;
      case 'slam':
        if (fx && p) fx.slam(p, d.team);
        break;
      case 'guardbreak':
        if (fx && p) fx.guardBreak(p, d.team);
        break;
      case 'recon':
        if (fx && p && this.local && d.team === this.local.team) fx.recon(p, d.team);
        break;
      case 'herodown':
        this._emit('heroDown', { team: d.team, id: d.id, title: heroTitle(d.team), name: s ? s.name : '' });
        break;
    }
    this._emit('fxShown', { k: d.k, pos: p, team: d.team, id: d.id });
  },
};

// =================================================================================================================
// HeroFX — world-space effects (rings, shockwaves, orbital beams, target circle). No-ops without a scene.
// =================================================================================================================
export class HeroFX {
  constructor(world) {
    this.world = world;
    this.scene = world && world.scene;
    this.rich = !!(world && world.fire && world.smoke && world.sparks);
    this.rings = [];
    this.live = [];
    if (!this.scene) return;
    this._ringGeo = new THREE.RingGeometry(0.9, 1, 64).rotateX(-Math.PI / 2);
    for (let i = 0; i < 10; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide, fog: false });
      const m = new THREE.Mesh(this._ringGeo, mat);
      m.visible = false; m.renderOrder = 6; m.frustumCulled = false;
      this.scene.add(m);
      this.rings.push({ mesh: m, t: 1, life: 1, r0: 1, r1: 2, alpha: 1 });
    }
    // orbital target circle (shown while the player aims a strike)
    const tg = this.target = new THREE.Group();
    const tMat = this._targetMat = new THREE.MeshBasicMaterial({ color: 0xffb347, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide, fog: false });
    tg.add(new THREE.Mesh(new THREE.RingGeometry(ORBITAL.RADIUS - 0.3, ORBITAL.RADIUS, 72).rotateX(-Math.PI / 2), tMat));
    tg.add(new THREE.Mesh(new THREE.RingGeometry(0.5, 0.8, 32).rotateX(-Math.PI / 2), tMat));
    for (let i = 0; i < 4; i++) {
      const bar = new THREE.Mesh(new THREE.PlaneGeometry(0.25, 2.6).rotateX(-Math.PI / 2).translate(0, 0, -(ORBITAL.RADIUS - 1.8)), tMat);
      bar.rotation.y = i * Math.PI / 2; tg.add(bar);
    }
    tg.visible = false; tg.renderOrder = 7;
    tg.traverse((o) => { o.frustumCulled = false; });
    this.scene.add(tg);
    this.t = 0;
  }

  _ring(pos, r0, r1, life, color, alpha = 0.8) {
    if (!this.rings.length) return;
    const r = this.rings.find((x) => x.t >= 1) || this.rings.reduce((m, x) => (x.t > m.t ? x : m), this.rings[0]);
    r.t = 0; r.life = life; r.r0 = r0; r.r1 = r1; r.alpha = alpha;
    r.mesh.material.color.set(color);
    r.mesh.position.set(pos.x, pos.y + 0.15, pos.z);
    r.mesh.visible = true;
  }
  _flash(pos, color, peak, life, dist) { if (this.world._flash) try { this.world._flash(pos, color, peak, life, dist); } catch (_) { /* ignore */ } }

  melee(pos, team) {
    const w = this.world;
    if (w.spawnImpact) try { w.spawnImpact(pos, _n.set(0, 1, 0), TEAM_COLOR[team]); } catch (_) { /* ignore */ }
    if (!this.rich) return;
    const c = new THREE.Color(TEAM_COLOR[team]);
    for (let i = 0; i < 10; i++) {
      _c.set(Math.random() - 0.5, Math.random() * 0.8, Math.random() - 0.5).normalize().multiplyScalar(6 + Math.random() * 8);
      w.sparks.emit(pos.x, pos.y, pos.z, _c.x, _c.y, _c.z, 0.2 + Math.random() * 0.25, c.r * 2, c.g * 2, c.b * 2, 0.03, 6);
    }
  }
  absorb(pos, n, team) {
    const w = this.world;
    if (w.spawnImpact) try { w.spawnImpact(pos, n, TEAM_COLOR[team]); } catch (_) { /* ignore */ }
    if (this.rich) { const c = new THREE.Color(TEAM_COLOR[team]); w.fire.emit(pos.x, pos.y, pos.z, 0, 0, 0, 0.12, 0.6, 1.4, c.r * 2, c.g * 2, c.b * 2, c.r, c.g, c.b, 1, 0, 0); }
  }
  transform(p, team) {
    const col = TEAM_COLOR[team];
    this._ring(p, 0.5, 5, 0.7, col, 0.9);
    this._ring(p, 0.3, 2.5, 1.1, 0xffffff, 0.5);
    this._flash(_a.set(p.x, p.y + 1.5, p.z), col, 50, 0.6, 22);
    if (!this.rich) return;
    const c = new THREE.Color(col), w = this.world;
    for (let i = 0; i < 46; i++) {
      const a = Math.random() * Math.PI * 2, r = 0.5 + Math.random() * 0.6;
      w.fire.emit(p.x + Math.cos(a) * r, p.y + Math.random() * 0.4, p.z + Math.sin(a) * r, Math.cos(a) * 0.6, 3 + Math.random() * 5, Math.sin(a) * 0.6,
        0.6 + Math.random() * 0.6, 0.25, 0.05, c.r * 2.2, c.g * 2.2, c.b * 2.2, c.r, c.g, c.b, 1, 1.2, -1);
    }
  }
  dash(p, q, team, soldier) {
    const col = TEAM_COLOR[team], w = this.world;
    if (this.rich) {
      const c = new THREE.Color(col);
      for (let i = 0; i <= 14; i++) {
        const t = i / 14;
        const x = p.x + (q.x - p.x) * t, y = p.y + (q.y - p.y) * t + 0.4 + Math.random() * 1.4, z = p.z + (q.z - p.z) * t;
        w.sparks.emit(x, y, z, (q.x - p.x) * 0.6, 0, (q.z - p.z) * 0.6, 0.18 + Math.random() * 0.15, c.r * 1.8, c.g * 1.8, c.b * 1.8, 0.05, 0);
      }
      for (let i = 0; i < 10; i++) {
        const a = Math.random() * Math.PI * 2;
        w.smoke.emit(p.x, p.y + 0.15, p.z, Math.cos(a) * 3, 0.5, Math.sin(a) * 3, 0.7 + Math.random() * 0.4, 0.5, 1.8, 0.62, 0.5, 0.38, 0.58, 0.47, 0.37, 0.45, 2.4, 0);
      }
    }
    this._flash(_a.set(q.x, q.y + 1.2, q.z), col, 18, 0.25, 12);
    const h = soldier && w.soldiers ? w.soldiers.find((x) => x.soldier === soldier) : null;
    if (h && h.mesh && h.mesh.spawnGhost) {
      const yaw = Math.atan2(-(q.x - p.x), -(q.z - p.z));
      for (let i = 0; i < 5; i++) {
        const t = i / 5;
        h.mesh.spawnGhost(_b.set(p.x + (q.x - p.x) * t, p.y + (q.y - p.y) * t, p.z + (q.z - p.z) * t), yaw, 0.25 + t * 0.25);
      }
    }
  }
  slam(p, team) {
    const col = TEAM_COLOR[team], w = this.world;
    this._ring(p, 0.6, HERO.SLAM_RADIUS, 0.45, col, 0.95);
    this._ring(p, 0.6, HERO.SLAM_RADIUS * 1.6, 0.85, 0xd8a878, 0.45);
    this._flash(_a.set(p.x, p.y + 1, p.z), col, 45, 0.35, 22);
    if (!this.rich) return;
    const c = new THREE.Color(col);
    for (let i = 0; i < 44; i++) {
      const a = (i / 44) * Math.PI * 2 + Math.random() * 0.1, sp = 9 + Math.random() * 6;
      w.smoke.emit(p.x + Math.cos(a) * 0.6, p.y + 0.25, p.z + Math.sin(a) * 0.6, Math.cos(a) * sp, 0.6 + Math.random(), Math.sin(a) * sp,
        0.9 + Math.random() * 0.7, 0.8, 3.2, 0.66, 0.5, 0.37, 0.58, 0.46, 0.36, 0.6, 2.6, -0.2);
    }
    for (let i = 0; i < 36; i++) {
      _c.set(Math.random() - 0.5, Math.random() * 0.6 + 0.1, Math.random() - 0.5).normalize().multiplyScalar(10 + Math.random() * 12);
      w.sparks.emit(p.x, p.y + 0.3, p.z, _c.x, _c.y, _c.z, 0.3 + Math.random() * 0.4, c.r * 2, c.g * 2, c.b * 2, 0.03, 12);
    }
    w.fire.emit(p.x, p.y + 0.5, p.z, 0, 1, 0, 0.3, 1.5, 6, c.r * 2, c.g * 2, c.b * 2, c.r * 0.5, c.g * 0.5, c.b * 0.5, 1, 0, 0);
    if (w._spawnDebris) try { w._spawnDebris(_a.set(p.x, p.y + 0.2, p.z), 10, 9, 0.12, 0x5d4a38, 2); } catch (_) { /* ignore */ }
  }
  guardBreak(p, team) {
    this._ring(p, 0.3, 2.2, 0.35, TEAM_COLOR[team], 0.9);
    if (!this.rich) return;
    const c = new THREE.Color(TEAM_COLOR[team]);
    for (let i = 0; i < 24; i++) {
      _c.set(Math.random() - 0.5, Math.random() - 0.3, Math.random() - 0.5).normalize().multiplyScalar(5 + Math.random() * 7);
      this.world.sparks.emit(p.x, p.y, p.z, _c.x, _c.y, _c.z, 0.3 + Math.random() * 0.3, c.r * 2, c.g * 2, c.b * 2, 0.04, 9);
    }
  }
  recon(p, team) {
    this._ring(p, 2, 150, 1.6, TEAM_COLOR[team], 0.55);
    this._ring(p, 1, 60, 1.0, 0xffffff, 0.35);
  }

  // orbital strike: ground marker + warning lance, then blasts
  orbitalStart(c, team) {
    if (!this.scene) return null;
    const g = new THREE.Group();
    g.position.copy(c);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xff7a2a, transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide, fog: false });
    const ring = new THREE.Mesh(new THREE.RingGeometry(ORBITAL.RADIUS - 0.35, ORBITAL.RADIUS, 72).rotateX(-Math.PI / 2), ringMat);
    ring.position.y = 0.2;
    const beamMat = new THREE.MeshBasicMaterial({ color: TEAM_COLOR[team], transparent: true, opacity: 0.2, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide, fog: false });
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 220, 14, 1, true), beamMat);
    beam.position.y = 110;
    const coreMat = new THREE.MeshBasicMaterial({ color: 0xfff1d8, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, fog: false });
    const core = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 220, 8, 1, true), coreMat);
    core.position.y = 110;
    g.add(ring, beam, core);
    g.traverse((o) => { o.frustumCulled = false; o.renderOrder = 6; });
    this.scene.add(g);
    return { g, ring, ringMat, beam, beamMat, core, coreMat, kick: 0 };
  }
  orbitalUpdate(h, t) {
    if (!h) return;
    h.kick = Math.max(0, h.kick - 0.05);
    if (t < ORBITAL.WARN) {
      const k = t / ORBITAL.WARN;
      h.ringMat.opacity = 0.35 + 0.35 * (0.5 + 0.5 * Math.sin(t * (8 + 10 * k)));
      h.ring.scale.setScalar(1.15 - 0.15 * k);
      h.beamMat.opacity = 0.12 + 0.3 * k;
      h.coreMat.opacity = 0.25 + 0.5 * k * (0.6 + 0.4 * Math.sin(t * 40));
      h.beam.scale.set(0.4 + 0.8 * k, 1, 0.4 + 0.8 * k);
    } else {
      const k = Math.max(0, 1 - (t - ORBITAL.WARN - ORBITAL.SPAN) / 1.2);
      h.ringMat.opacity = 0.5 * k;
      h.beamMat.opacity = (0.35 + h.kick) * k;
      h.coreMat.opacity = (0.6 + h.kick) * k;
      h.beam.scale.set(1.2 + h.kick * 4, 1, 1.2 + h.kick * 4);
    }
  }
  orbitalBlast(bp, h) {
    const w = this.world;
    if (w.spawnExplosion) try { w.spawnExplosion(bp.clone(), 2.3); } catch (_) { /* ignore */ }
    this._flash(_a.set(bp.x, bp.y + 4, bp.z), 0xffd0a0, 120, 0.4, 60);
    this._ring(bp, 1, ORBITAL.BLAST_R * 1.5, 0.5, 0xffb070, 0.8);
    if (h) { h.kick = 0.8; h.beam.position.x = bp.x - h.g.position.x; h.beam.position.z = bp.z - h.g.position.z; h.core.position.x = h.beam.position.x; h.core.position.z = h.beam.position.z; }
  }
  orbitalEnd(h) {
    if (!h || !this.scene) return;
    this.scene.remove(h.g);
    h.g.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
    h.ringMat.dispose(); h.beamMat.dispose(); h.coreMat.dispose();
  }

  /** Orbital aiming circle: pos (Vector3) or null to hide; valid=false draws it red. */
  setTarget(pos, valid = true) {
    if (!this.target) return;
    this.target.visible = !!pos;
    if (!pos) return;
    this.target.position.set(pos.x, pos.y + 0.18, pos.z);
    this._targetMat.color.set(valid ? 0xffb347 : 0xff3b2a);
  }

  update(dt) {
    this.t = (this.t || 0) + dt;
    for (const r of this.rings) {
      if (r.t >= 1) { if (r.mesh.visible) r.mesh.visible = false; continue; }
      r.t = Math.min(1, r.t + dt / r.life);
      const e = 1 - Math.pow(1 - r.t, 3);
      r.mesh.scale.setScalar(r.r0 + (r.r1 - r.r0) * e);
      r.mesh.material.opacity = r.alpha * Math.pow(1 - r.t, 1.4);
    }
    if (this.target && this.target.visible) {
      this.target.rotation.y += dt * 0.8;
      this._targetMat.opacity = 0.65 + 0.25 * Math.sin(this.t * 8);
    }
  }

  dispose() {
    if (!this.scene) return;
    for (const r of this.rings) { this.scene.remove(r.mesh); r.mesh.material.dispose(); }
    if (this._ringGeo) this._ringGeo.dispose();
    if (this.target) { this.scene.remove(this.target); this.target.traverse((o) => { if (o.geometry) o.geometry.dispose(); }); this._targetMat.dispose(); }
  }
}

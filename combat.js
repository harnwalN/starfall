// combat.js — STARFALL laser combat: pooled laser bolts, shields/hull damage,
// heat / overheat, enemy starfighter AI (space + planet) and remote (online) opponents.
// Follows SPACE_CONTRACT.md section "combat.js (Agent C)".
import * as THREE from 'three';
import { ShipModel, SHIPS } from './ships.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
const DEG = Math.PI / 180;
const MAX_BOLTS = 2000;
const BOLT_LIFE = 2.5;
const BOLT_LEN = 20;            // visual length (m)
const OVERHEAT_TIME = 3.0;      // seconds of continuous fire to overheat
const OVERHEAT_LOCK = 2.0;      // seconds locked out after overheating
const COOL_RATE = 0.45;         // heat/s when not firing
const COOL_DELAY = 0.2;         // s after last shot before cooling starts
const ARENA_RADIUS = 6000;      // AI stays within this of the battle centre
const DEFAULT_RED = ['TALON', 'BRUTE', 'WRAITH'];
export { DIFFICULTY_TABLE as DIFFICULTY };
const TEAM_COLOR = { blue: 0x44ccff, red: 0xff5533 };

const DIFFICULTY_TABLE = {
  easy: {
    reaction: 0.95, pull: 0.55, aimErr: 1.8 * DEG, gunRange: 650, gunCone: 2.5 * DEG,
    burst: 0.8, burstCool: 2.0, rateMul: 0.7, enemyDmgMul: 0.45, aggression: 0.35,
    evade: false, jink: false, boostUse: 0.25, speedMul: 0.82,
  },
  normal: {
    reaction: 0.45, pull: 0.8, aimErr: 1.4 * DEG, gunRange: 800, gunCone: 3 * DEG,
    burst: 1.1, burstCool: 1.3, rateMul: 0.85, enemyDmgMul: 0.8, aggression: 0.65,
    evade: true, jink: false, boostUse: 0.6, speedMul: 0.92,
  },
  ace: {
    reaction: 0.15, pull: 1.0, aimErr: 0.5 * DEG, gunRange: 1000, gunCone: 3.5 * DEG,
    burst: 1.6, burstCool: 0.6, rateMul: 1.0, enemyDmgMul: 1.1, aggression: 1.0,
    evade: true, jink: true, boostUse: 1.0, speedMul: 1.0,
  },
};

// Roll-sign calibration shared by all AI. The contract says roll +1 = right; this
// verifies it from observed body rates so a sign slip in the flight model can't break the AI.
const rollCal = { sum: 0, sign: 1 };
const yawCal = { sum: 0, sign: 1 }; // yaw sign isn't fixed by the contract: assume +1 = nose right, verify

// Scratch objects (avoid per-frame allocations)
const DEG_A = Math.PI / 180;
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _v4 = new THREE.Vector3();
const _v5 = new THREE.Vector3();
const _v6 = new THREE.Vector3();
const _v7 = new THREE.Vector3();
const _aRel = new THREE.Vector3(), _aVr = new THREE.Vector3(), _aOut = new THREE.Vector3(), _aBest = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _up = new THREE.Vector3();
const _right = new THREE.Vector3();
const _q1 = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _m1 = new THREE.Matrix4();
const _scale = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
const Z_POS = new THREE.Vector3(0, 0, 1);
const ZERO = new THREE.Vector3();

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const fwdOf = (fm, out) => out.set(0, 0, -1).applyQuaternion(fm.quaternion);
const upOf = (fm, out) => out.set(0, 1, 0).applyQuaternion(fm.quaternion);
const rightOf = (fm, out) => out.set(1, 0, 0).applyQuaternion(fm.quaternion);
const specOf = (fm) => (fm && fm.spec) || {};
const hitRadius = (fm) => (specOf(fm).length || 12) * 0.55;
const speedOf = (fm) => (typeof fm.speed === 'number' ? fm.speed : fm.velocity.length());

// Segment p0->p1 vs sphere at origin radius r (relative coordinates).
// Returns parameter t in [0,1] of closest approach if within r, else -1.
function segSphere(p0, p1, r) {
  const dx = p1.x - p0.x, dy = p1.y - p0.y, dz = p1.z - p0.z;
  const len2 = dx * dx + dy * dy + dz * dz;
  let t = 0;
  if (len2 > 1e-9) t = clamp(-(p0.x * dx + p0.y * dy + p0.z * dz) / len2, 0, 1);
  const cx = p0.x + dx * t, cy = p0.y + dy * t, cz = p0.z + dz * t;
  return cx * cx + cy * cy + cz * cz <= r * r ? t : -1;
}

// Glowing bolt geometry: three crossed ribbons around the Z axis (length 1, centred).
// Vertex colours encode the glow profile (bright core -> black edge); with additive
// blending black is invisible, so no texture or custom shader is needed.
function makeBoltGeometry() {
  const pos = [], col = [], idx = [];
  const zs = [-0.5, -0.42, 0.42, 0.5];         // tapered ends
  const zf = [0.0, 1.0, 1.0, 0.0];
  const xs = [-1, -0.35, 0, 0.35, 1];          // across the ribbon
  const xf = [0.0, 0.55, 1.6, 0.55, 0.0];
  for (let r = 0; r < 3; r++) {
    const a = (r * Math.PI) / 3, ca = Math.cos(a), sa = Math.sin(a);
    const base = pos.length / 3;
    for (let zi = 0; zi < zs.length; zi++) {
      for (let xi = 0; xi < xs.length; xi++) {
        const w = xs[xi] * (zi === 0 || zi === 3 ? 0.4 : 1);
        pos.push(w * ca, w * sa, zs[zi]);
        const c = xf[xi] * zf[zi] + (zf[zi] === 0 && xi === 2 ? 0.6 : 0);
        col.push(c, c, c);
      }
    }
    const n = xs.length;
    for (let zi = 0; zi < zs.length - 1; zi++) {
      for (let xi = 0; xi < n - 1; xi++) {
        const a0 = base + zi * n + xi, a1 = a0 + 1, b0 = a0 + n, b1 = b0 + 1;
        idx.push(a0, b0, a1, a1, b0, b1);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  return geo;
}

// ---------------------------------------------------------------------------
export class Combat {
  constructor(world, playerShip, opts = {}) {
    this.world = world;
    this.player = playerShip;
    this.opts = opts;
    this.map = opts.map || 'space';
    this.aiEnabled = opts.ai !== false;
    // Aim assist: player cannons can gimbal up to this many degrees toward an enemy's lead point.
    this.aimAssistDeg = opts.aimAssistDeg ?? 6;
    this.assistActive = false; // true while a lead point is inside the gimbal cone (HUD cue)
    this.difficulty = DIFFICULTY_TABLE[opts.difficulty] ? opts.difficulty : 'normal';
    this.diff = DIFFICULTY_TABLE[this.difficulty];

    this.enemies = [];   // [{fm, handle, ai, team:'red'}]
    this.allies = [];    // friendly AI wingmen [{fm, handle, ai, team:'blue', callsign}]
    this.remotes = [];   // [{fm: proxy, handle}]
    // AI keeps within arena.radius of arena.center (missions move this)
    this.arena = { center: new THREE.Vector3(0, 0, 0), radius: opts.arenaRadius || ARENA_RADIUS };
    // auto-targeting: prefer remote proxies (PvP). Missions with proxy targets (pylons, nodes) turn this off.
    this.preferRemotes = opts.preferRemotes !== false;
    this.allyDamageTakenMul = 1.0; // AI wingmen are a bit sturdier than they look (keeps them alive longer)
    this.enemyAllyBias = 1.35;     // enemies weigh distance to wingmen x this (so they prefer the player a little)
    this.time = 0;
    this._frame = 0;

    // HUD / main state
    this.target = null;
    this.lockProgress = 0;
    this.locked = false;
    this.missileWarning = false;
    this.gunAmmo = -1;       // lasers use heat, not ammo
    this.heat = 0;           // 0..1
    this.overheated = false;
    this.missiles = 0;
    this.flares = 0;
    this.kills = 0;
    this.deaths = 0;
    this.wave = 0;
    this._waveAtLastSpawn = 0;
    this.score = 0;
    this.streak = 0;
    this._lastKillTime = -99;
    this.messages = [];
    this.onEvent = null;     // (type, data) => void
    this.onRearm = null;

    this._fireAccum = 0;
    this._muzzle = 0;
    this._coolDelay = 0;
    this._overheatT = 0;
    this._playerWasAlive = !!(playerShip && playerShip.alive);

    this._initBolts();
  }

  // -------------------------------------------------------------------------
  // Render resources
  // -------------------------------------------------------------------------
  _initBolts() {
    this.bolts = [];
    for (let i = 0; i < MAX_BOLTS; i++) {
      this.bolts.push({
        active: false,
        owner: 0,          // 0 = local player (incl. turret), 1 = AI, 2 = remote (visual only)
        shooter: null,
        pos: new THREE.Vector3(), prev: new THREE.Vector3(), vel: new THREE.Vector3(),
        life: 0, dmg: 0, color: new THREE.Color(), lenMul: 1, wMul: 1,
      });
    }
    this._boltCursor = 0;
    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, blending: THREE.AdditiveBlending,
      depthWrite: false, toneMapped: false, side: THREE.DoubleSide, fog: false,
    });
    this.boltMesh = new THREE.InstancedMesh(makeBoltGeometry(), mat, MAX_BOLTS);
    this.boltMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.boltMesh.frustumCulled = false;
    this.boltMesh.renderOrder = 5;
    const c = new THREE.Color(1, 1, 1);
    for (let i = 0; i < MAX_BOLTS; i++) this.boltMesh.setColorAt(i, c);
    this.boltMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.boltMesh.count = 0;
    // keep this name too: older code (warm-up) referenced combat.tracerMesh
    this.tracerMesh = this.boltMesh;
    this.world.scene.add(this.boltMesh);
  }

  // -------------------------------------------------------------------------
  // Utility / public API
  // -------------------------------------------------------------------------
  _now() {
    return typeof performance !== 'undefined' ? performance.now() / 1000 : this.time;
  }

  _emit(type, data) {
    if (this.onEvent) try { this.onEvent(type, data); } catch (e) { console.error(e); }
  }

  message(text) {
    this.messages.push({ text, time: this._now() });
    if (this.messages.length > 8) this.messages.shift();
  }

  allEnemiesDead() {
    if (!this.aiEnabled) return false;
    for (const e of this.enemies) if (e.fm.alive) return false;
    return true;
  }

  addRemote(proxy, handle) {
    if (!proxy || this.remotes.some((r) => r.fm === proxy)) return;
    this.remotes.push({ fm: proxy, handle });
  }

  removeRemote(proxy) {
    const i = this.remotes.findIndex((r) => r.fm === proxy || r.handle === proxy);
    if (i < 0) return;
    if (this.target === this.remotes[i].fm) this.target = null;
    for (const b of this.bolts) if (b.active && b.shooter === this.remotes[i].fm) b.shooter = null;
    this.remotes.splice(i, 1);
  }

  _envFor() {
    const w = this.world;
    return {
      map: this.map,
      groundHeightFn: (x, z) => (w.groundHeight ? w.groundHeight(x, z) : -Infinity),
      collideFn: (p, r) => (w.collide ? w.collide(p, r) : false),
    };
  }

  _groundHeight(x, z) {
    return this.world.groundHeight ? this.world.groundHeight(x, z) : -Infinity;
  }

  _collide(p, r) {
    return this.world.collide ? this.world.collide(p, r) : false;
  }

  // Build the per-ship AI state. o: {role, personality, prof (absolute overrides of the difficulty table)}
  _makeAI(fm, o = {}) {
    const prof = Object.assign({}, this.diff, o.prof || {});
    return {
      role: o.role || 'fighter',          // fighter | courier | escort | wingman
      personality: o.personality || null, // hound | brawler | sniper | bait | flanker | archon | drone
      prof,
      state: 'pursue',
      stateTime: 0,
      thinkTimer: Math.random() * prof.reaction,
      prevQ: fm.quaternion.clone(),
      prevDesired: new THREE.Vector3(),
      desired: new THREE.Vector3(),
      turnFF: 0,
      pitchI: 0,
      rollRate: 0,
      lastRawRoll: 0,
      heat: 0,
      overheatT: 0,
      coolDelay: 0,
      fireAccum: 0,
      muzzle: 0,
      firing: false,
      burstTime: 0,
      gunCool: 1 + Math.random() * 2,
      aimOffset: new THREE.Vector3(),
      aimTimer: 0,
      jinkSign: Math.random() < 0.5 ? 1 : -1,
      jinkTimer: 2 + Math.random() * 2,
      breakSide: 0,
      avoidTimer: Math.random() * 0.15,
      avoidHold: 0,
      avoidDir: new THREE.Vector3(),
      hitTime: -99,
      lastAttacker: null,
      target: null,
      forceTarget: null,
      retarget: 0,
      threat: null, threatAng: Math.PI, threatDist: Infinity,
      route: o.route || null, wp: 0,          // courier
      guard: o.guard || null, slot: o.slot || 0, // escort / wingman formation
      partner: null,                          // twins
      phase: 1, reversalCool: 0, dodgeCool: 3,// archon
      controls: { pitch: 0, roll: 0, yaw: 0, throttle: 0.8, boost: false, brake: false, dodge: 0 },
      stats: { t: 0, distSum: 0, headOnT: 0, behindT: 0, n: 0 }, // behaviour telemetry (tests / tuning)
    };
  }

  /**
   * Spawn one AI ship. o: {team:'red'|'blue', spec:{overrides}, displayName, callsign, role, personality, prof,
   *   route, guard, slot, speedFrac}. Returns the entry {fm, handle, ai, team, callsign}.
   */
  spawnShip(key, pos, quat, o = {}) {
    const team = o.team === 'blue' ? 'blue' : 'red';
    const fm = new ShipModel(key, pos, quat || new THREE.Quaternion(), this._envFor());
    if (o.spec) {
      fm.spec = Object.assign({}, fm.spec, o.spec);
      fm.health = fm.spec.hullMax; fm.shields = fm.spec.shieldMax;
    }
    fm.team = team;
    fm.throttle = 0.8;
    if (o.displayName) fm.displayName = o.displayName;
    const spec = specOf(fm);
    fwdOf(fm, fm.velocity).multiplyScalar((spec.maxSpeed || 200) * (o.speedFrac ?? 0.6));
    const handle = this.world.addAircraft(fm, team);
    const ai = this._makeAI(fm, o);
    fm._ai = ai;
    const e = { fm, handle, ai, team, callsign: o.callsign || null };
    (team === 'blue' ? this.allies : this.enemies).push(e);
    return e;
  }

  // Remove an AI ship without a kill (e.g. a courier that docked). No explosion, no score.
  removeShip(fm) {
    for (const list of [this.enemies, this.allies]) {
      const i = list.findIndex((e) => e.fm === fm);
      if (i < 0) continue;
      this.world.removeAircraft(list[i].handle);
      if (this.target === fm) this.target = null;
      for (const b of this.bolts) if (b.active && b.shooter === fm) b.shooter = null;
      list.splice(i, 1);
      return true;
    }
    return false;
  }

  clearAI() {
    for (const e of [...this.enemies, ...this.allies]) this.world.removeAircraft(e.handle);
    this.enemies.length = 0; this.allies.length = 0; this.target = null;
    for (const b of this.bolts) b.active = false;
  }

  spawnWave(count, specKeys) {
    if (!this.aiEnabled) return;
    const keys = (specKeys && specKeys.length ? specKeys : DEFAULT_RED).filter((k) => SHIPS[k]);
    let pool = keys.length ? keys : DEFAULT_RED.filter((k) => SHIPS[k]);
    if (!pool.length) pool = Object.keys(SHIPS).filter((k) => SHIPS[k].team === 'red' && !SHIPS[k].npc);
    if (!pool.length) pool = Object.keys(SHIPS);
    const p = this.player;

    if (this.wave === this._waveAtLastSpawn) this.wave++;
    this._waveAtLastSpawn = this.wave;

    let spawns = null;
    try { spawns = this.world.spawnPoints ? this.world.spawnPoints('red') : null; } catch (e) { spawns = null; }
    if (spawns && !spawns.length) spawns = null;

    fwdOf(p, _fwd);
    if (this.map === 'planet') _fwd.y = 0;
    if (_fwd.lengthSq() < 1e-4) _fwd.set(0, 0, -1);
    _fwd.normalize();
    _right.crossVectors(_fwd, UP);
    if (_right.lengthSq() < 1e-4) _right.set(1, 0, 0);
    _right.normalize();
    _up.crossVectors(_right, _fwd).normalize();

    for (let i = 0; i < count; i++) {
      const key = pool[(Math.random() * pool.length) | 0];
      const pos = new THREE.Vector3();
      const quat = new THREE.Quaternion();
      if (spawns) {
        const sp = spawns[i % spawns.length];
        pos.copy(sp.position);
        quat.copy(sp.quaternion || quat);
        const ring = Math.floor(i / spawns.length);
        if (ring > 0) {
          // extra ships share spawn points: offset them sideways/up in formation
          rightOf({ quaternion: quat }, _v1);
          upOf({ quaternion: quat }, _v2);
          pos.addScaledVector(_v1, ring * 140 * (ring % 2 ? 1 : -1)).addScaledVector(_v2, ring * 60);
        }
      } else {
        const dist = 3000 + Math.random() * 2000;
        const lateral = (i - (count - 1) / 2) * 500 + (Math.random() - 0.5) * 500;
        pos.copy(p.position).addScaledVector(_fwd, dist).addScaledVector(_right, lateral)
          .addScaledVector(_up, (Math.random() - 0.5) * 500);
        _m1.lookAt(pos, p.position, UP); // -Z faces the player
        quat.setFromRotationMatrix(_m1);
      }
      if (this.map === 'planet') {
        const gh = this._groundHeight(pos.x, pos.z);
        if (Number.isFinite(gh)) pos.y = Math.max(pos.y, gh + 400);
      }
      for (let k = 0; k < 10 && this._collide(pos, 40); k++) pos.y += 120; // clear of rocks
      this.spawnShip(key, pos, quat, { team: 'red' });
    }
    if (this.wave > 1 && p.alive) {
      const ps = specOf(p);
      this.heat = 0; this.overheated = false; this._overheatT = 0;
      p.health = Math.min(ps.hullMax || 100, p.health + 40);
      if (typeof p.shields === 'number') p.shields = ps.shieldMax ?? p.shields;
      if (this.onRearm) this.onRearm();
      this.message('RESUPPLIED — SHIELDS RESTORED, HULL PATCHED');
    }
    this.message(`WAVE ${this.wave}: ${count} HOSTILE${count > 1 ? 'S' : ''} INBOUND`);
  }

  update(dt, input = {}) {
    if (!(dt > 0)) return;
    dt = Math.min(dt, 0.1);
    this.time += dt;
    this._frame++;

    const p = this.player;
    if (this._playerWasAlive && !p.alive) this.deaths++;
    this._playerWasAlive = !!p.alive;

    this._updateTargeting(dt, input);
    this._updatePlayerWeapons(dt, input);
    for (const e of this.enemies) this._updateEnemy(e, dt);
    for (const e of this.allies) this._updateEnemy(e, dt);
    this._updateBolts(dt);
    this._handleEnemyDeaths();
    this._handleAllyDeaths();
    this._updateBoltMesh();

    this.lockProgress = 0;
    this.locked = false;
    this.missileWarning = false;
    const now = this._now();
    for (let i = this.messages.length - 1; i >= 0; i--) {
      if (now - this.messages[i].time > 8) this.messages.splice(i, 1);
    }
  }

  // -------------------------------------------------------------------------
  // Targeting (AI enemies + remote proxies; remotes preferred in PvP)
  // -------------------------------------------------------------------------
  _targets() {
    const out = [];
    for (const r of this.remotes) if (r.fm.alive) out.push(r.fm);
    for (const e of this.enemies) if (e.fm.alive) out.push(e.fm);
    return out;
  }

  _updateTargeting(dt, input) {
    const p = this.player;
    if (this.target && (!this.target.alive || !this._isTarget(this.target))) this.target = null;

    if (input.cycleTarget) {
      const list = this._targets()
        .sort((a, b) => a.position.distanceToSquared(p.position) - b.position.distanceToSquared(p.position));
      if (list.length) {
        const idx = list.indexOf(this.target);
        this.target = list[(idx + 1) % list.length];
      }
    }

    if (!this.target) {
      let best = null, bestScore = Infinity;
      if (this.preferRemotes) {
        for (const r of this.remotes) {
          if (!r.fm.alive) continue;
          const d = r.fm.position.distanceTo(p.position);
          if (d < bestScore) { bestScore = d; best = r.fm; }
        }
      }
      if (!best) {
        fwdOf(p, _fwd);
        const pool = this.preferRemotes ? this.enemies : [...this.enemies, ...this.remotes.filter((r) => !r.fm.noAutoTarget)];
        for (const e of pool) {
          if (!e.fm.alive) continue;
          _v1.subVectors(e.fm.position, p.position);
          const d = _v1.length();
          const ang = Math.acos(clamp(_v1.dot(_fwd) / Math.max(d, 1), -1, 1));
          const score = d * (1 + 2 * ang);
          if (score < bestScore) { bestScore = score; best = e.fm; }
        }
      }
      this.target = best;
    }
  }

  _isTarget(fm) {
    return this.enemies.some((e) => e.fm === fm) || this.remotes.some((r) => r.fm === fm);
  }

  // -------------------------------------------------------------------------
  // Player lasers + heat
  // -------------------------------------------------------------------------
  _updatePlayerWeapons(dt, input) {
    const p = this.player;
    const spec = specOf(p);
    const rate = spec.laserRate || 8;
    const heatPerShot = 1 / (OVERHEAT_TIME * rate);

    if (this.overheated) {
      this._overheatT -= dt;
      this.heat = Math.max(0, this.heat - COOL_RATE * dt);
      if (this._overheatT <= 0) { this.overheated = false; this.message('LASERS ONLINE'); }
    }

    let fired = 0;
    if (p.alive && input.gun && !this.overheated) {
      this._fireAccum += rate * dt;
      let n = Math.floor(this._fireAccum);
      this._fireAccum -= n;
      for (let i = 0; i < n && !this.overheated; i++) {
        this._fireShipLaser(p, 0, spec.laserDamage || 6, 0.0008, (i / Math.max(n, 1)) * dt, true);
        this.heat += heatPerShot;
        fired++;
        if (this.heat >= 1) {
          this.heat = 1;
          this.overheated = true;
          this._overheatT = OVERHEAT_LOCK;
          this._fireAccum = 0;
          this.message('LASERS OVERHEATED');
          this._emit('overheat', {});
        }
      }
    } else if (!input.gun || !p.alive) {
      this._fireAccum = 1; // next trigger press fires immediately
    }

    if (fired) this._coolDelay = COOL_DELAY;
    else if (!this.overheated) {
      this._coolDelay -= dt;
      if (this._coolDelay <= 0) this.heat = Math.max(0, this.heat - COOL_RATE * dt);
    }
  }

  // Lead direction from origin to target fm for bolts of given speed that inherit shooterVel.
  _leadDir(origin, fm, speed, shooterVel, out) {
    _aRel.subVectors(fm.position, origin);
    _aVr.subVectors(fm.velocity || _aVr.set(0, 0, 0), shooterVel);
    let t = _aRel.length() / speed;
    for (let k = 0; k < 4; k++) { out.copy(_aRel).addScaledVector(_aVr, t); t = out.length() / speed; }
    return { dir: out.normalize(), dist: _aRel.length() };
  }

  // Gimbal the player's shot toward the best lead point within the assist cone (mutates fwd).
  _assistDir(origin, fwd, speed, shooterVel) {
    this.assistActive = false;
    const cone = this.aimAssistDeg * DEG_A;
    if (cone <= 0) return;
    let bestAng = cone, found = false;
    const consider = (fm) => {
      if (!fm || fm.alive === false || fm === this.player) return;
      const { dir, dist } = this._leadDir(origin, fm, speed, shooterVel, _aOut);
      if (dist > 2200) return;
      const ang = fwd.angleTo(dir);
      if (ang < bestAng) { bestAng = ang; _aBest.copy(dir); found = true; }
    };
    for (const e of this.enemies) consider(e.fm);
    for (const r of this.remotes) consider(r.fm);
    if (found) { fwd.copy(_aBest); this.assistActive = true; }
  }

  // Is any lead point inside the assist cone right now? (for the HUD, without firing)
  assistCheck() {
    const p = this.player; if (!p || !p.alive) { this.assistActive = false; return false; }
    fwdOf(p, _v7);
    const save = _v7.clone();
    this._assistDir(p.position, _v7, (specOf(p).laserSpeed || 800), p.velocity);
    _v7.copy(save);
    return this.assistActive;
  }

  // Grab a pooled bolt (ring buffer; recycles the oldest if all are live).
  _allocBolt() {
    for (let k = 0; k < MAX_BOLTS; k++) {
      const c = this.bolts[this._boltCursor];
      this._boltCursor = (this._boltCursor + 1) % MAX_BOLTS;
      if (!c.active) return c;
    }
    const b = this.bolts[this._boltCursor];
    this._boltCursor = (this._boltCursor + 1) % MAX_BOLTS;
    return b;
  }

  _spawnBolt(owner, shooter, origin, dir, inheritVel, speed, dmg, color, ageOffset) {
    const b = this._allocBolt();
    b.active = true;
    b.owner = owner;
    b.shooter = shooter;
    b.dmg = dmg;
    b.life = BOLT_LIFE;
    b.vel.copy(dir).normalize().multiplyScalar(speed);
    if (inheritVel) b.vel.add(inheritVel);
    b.pos.copy(origin);
    if (ageOffset) b.pos.addScaledVector(b.vel, ageOffset);
    b.prev.copy(b.pos);
    b.color.set(color ?? 0xffffff);
    b.lenMul = 1; b.wMul = 1;
    return b;
  }

  // Fire one shot from a ship. Each ship's spec.weaponType gives it a signature weapon:
  //  twin (alternating), needle (thin rapid), heavy (big slow plasma), linked (all cannons at once),
  //  scatter (shotgun spread, short range), lance (very fast long bolt).
  _fireShipLaser(fm, owner, dmg, spread, ageOffset, emitFire) {
    const spec = specOf(fm);
    const type = spec.weaponType || 'twin';
    const offs = spec.laserOffsets && spec.laserOffsets.length ? spec.laserOffsets : [[0, 0, -(spec.length || 12) * 0.5]];
    const holder = owner === 0 ? this : null;
    const nextIdx = () => {
      if (holder) { const i = this._muzzle % offs.length; this._muzzle = (this._muzzle + 1) % offs.length; return i; }
      const ai = fm._ai; const i = ai ? ai.muzzle % offs.length : 0; if (ai) ai.muzzle = (ai.muzzle + 1) % offs.length; return i;
    };
    const color = spec.laserColor ?? TEAM_COLOR[fm.team] ?? 0xffffff;
    const speed = spec.laserSpeed || 800;
    const VIS = { twin: [1, 1], needle: [0.8, 0.5], heavy: [0.7, 2.3], linked: [1, 1.1], scatter: [0.5, 0.8], lance: [3, 0.8] }[type] || [1, 1];

    // base aim direction (with aim assist for the local player)
    fwdOf(fm, _v6);
    const idxList = type === 'linked' ? offs.map((_, i) => i) : [nextIdx()];
    const o0 = offs[idxList[0]];
    _v5.set(o0[0] || 0, o0[1] || 0, o0[2] || 0).applyQuaternion(fm.quaternion).add(fm.position);
    if (owner === 0 && fm === this.player) this._assistDir(_v5, _v6, speed, fm.velocity);
    const baseDir = _v6.clone();

    const pellets = type === 'scatter' ? 4 : 1;
    const pSpread = type === 'scatter' ? 0.03 : spread;
    let last = null;
    for (const idx of idxList) {
      const o = offs[idx];
      const origin = new THREE.Vector3(o[0] || 0, o[1] || 0, o[2] || 0).applyQuaternion(fm.quaternion).add(fm.position);
      for (let k = 0; k < pellets; k++) {
        const dir = baseDir.clone();
        if (pSpread) {
          dir.x += (Math.random() - 0.5) * 2 * pSpread;
          dir.y += (Math.random() - 0.5) * 2 * pSpread;
          dir.z += (Math.random() - 0.5) * 2 * pSpread;
          dir.normalize();
        }
        const b = this._spawnBolt(owner, fm, origin, dir, fm.velocity, speed, dmg, color, ageOffset);
        b.lenMul = VIS[0]; b.wMul = VIS[1];
        if (type === 'scatter') b.life = 1.1; // short range
        last = b;
        if (emitFire) {
          this._emit('fire', {
            origin: b.pos.clone(), dir: dir.clone(), inheritVel: fm.velocity.clone(), color,
            speed, team: fm.team, shooter: fm, weaponType: type,
          });
        }
      }
    }
    return last;
  }

  // Fire a bolt in an arbitrary direction (turret.js). Owner = local player unless
  // ownerTag is an AI ship model. Emits 'fire' for player-owned bolts (net forwards it).
  fireBoltDir(origin, dir, inheritVel, dmg = 6, color, ownerTag) {
    const aiOwner = ownerTag && typeof ownerTag === 'object' && this.enemies.some((e) => e.fm === ownerTag);
    const shooter = aiOwner ? ownerTag : this.player;
    const spec = specOf(shooter);
    const col = color ?? spec.laserColor ?? TEAM_COLOR[shooter.team] ?? 0x44ccff;
    const speed = spec.laserSpeed || 800;
    _v6.copy(dir);
    if (_v6.lengthSq() < 1e-9) return null;
    _v6.normalize();
    const b = this._spawnBolt(aiOwner ? 1 : 0, shooter, origin, _v6, inheritVel || ZERO, speed, dmg, col, 0);
    if (!aiOwner) {
      this._emit('fire', {
        origin: b.pos.clone(), dir: _v6.clone(), inheritVel: (inheritVel || ZERO).clone(), color: col,
        speed, team: shooter.team, shooter, turret: true,
      });
    }
    return b;
  }

  // Back-compat shim for the old turret API (bullets -> bolts).
  fireBulletDir(origin, dir, inheritVel, dmg = 6, spread = 0, ageOffset = 0) {
    _v4.copy(dir);
    if (spread) {
      _v4.x += (Math.random() - 0.5) * 2 * spread;
      _v4.y += (Math.random() - 0.5) * 2 * spread;
      _v4.z += (Math.random() - 0.5) * 2 * spread;
    }
    const b = this.fireBoltDir(origin, _v4, inheritVel, dmg);
    if (b && ageOffset) b.pos.addScaledVector(b.vel, ageOffset), b.prev.copy(b.pos);
    return b;
  }

  // Visual-only opponent bolt (the remote shooter is authoritative for hits).
  showRemoteBolt(origin, dir, inheritVel, color, speed) {
    const o = Array.isArray(origin) ? _v1.fromArray(origin) : origin;
    const d = Array.isArray(dir) ? _v2.fromArray(dir) : _v2.copy(dir);
    const iv = Array.isArray(inheritVel) ? _v3.fromArray(inheritVel) : (inheritVel || ZERO);
    if (d.lengthSq() < 1e-9) return null;
    d.normalize();
    let shooter = null, best = 2500;
    for (const r of this.remotes) {
      const dd = r.fm.position.distanceTo(o);
      if (dd < best) { best = dd; shooter = r.fm; }
    }
    const sp = speed || specOf(shooter).laserSpeed || 800;
    return this._spawnBolt(2, shooter, o, d, iv, sp, 0, color ?? TEAM_COLOR.red, 0);
  }

  // -------------------------------------------------------------------------
  // Bolts: move, hit-test, world collision
  // -------------------------------------------------------------------------
  _impact(fm, res, pos) {
    const shield = !!(res && res.shield > 0);
    if (shield && this.world.shieldFlash) this.world.shieldFlash(fm, pos.clone());
    else if (this.world.spawnSparks) this.world.spawnSparks(pos.clone());
    return shield;
  }

  _sweptHit(b, fm, dt, r) {
    if (b.pos.distanceToSquared(fm.position) > 250000) return -1; // quick reject (>500 m)
    _v1.subVectors(b.prev, _v4.copy(fm.position).addScaledVector(fm.velocity, -dt));
    _v2.subVectors(b.pos, fm.position);
    return segSphere(_v1, _v2, r);
  }

  _updateBolts(dt) {
    const p = this.player;
    const parity = this._frame & 1;
    const planet = this.map === 'planet';
    for (let i = 0; i < MAX_BOLTS; i++) {
      const b = this.bolts[i];
      if (!b.active) continue;
      b.life -= dt;
      if (b.life <= 0) { b.active = false; continue; }
      b.prev.copy(b.pos);
      b.pos.addScaledVector(b.vel, dt); // straight lines, no gravity

      if (b.owner === 0 || b.owner === 3) {
        // player's (0) or wingmen's (3) bolts vs hostile AI
        let hit = false;
        for (const e of this.enemies) {
          const fm = e.fm;
          if (!fm.alive) continue;
          const t = this._sweptHit(b, fm, dt, hitRadius(fm) + 1.5);
          if (t < 0) continue;
          _v3.lerpVectors(b.prev, b.pos, t);
          const res = fm.damage(b.dmg, _v3);
          e.ai.hitTime = this.time;
          e.ai.lastAttacker = b.shooter;
          fm._lastHitBy = b.owner === 0 ? 'player' : 'ally';
          if (b.owner === 0) {
            const shield = this._impact(fm, res, _v3);
            this._emit('hit', { pos: _v3.clone(), fm, shield, dmg: b.dmg * (res.mul || 1), mul: res.mul || 1 });
          } else this._impact(fm, res, _v3);
          if (!fm.alive) { fm._killedBy = 'laser'; fm._killer = b.owner === 0 ? 'player' : 'ally'; fm._killerFm = b.shooter; }
          hit = true;
          break;
        }
        if (!hit && b.owner === 0) {
          for (const r of this.remotes) {
            const fm = r.fm;
            if (!fm.alive) continue;
            const t = this._sweptHit(b, fm, dt, hitRadius(fm) + 1.0);
            if (t < 0) continue;
            _v3.lerpVectors(b.prev, b.pos, t);
            const shield = (fm.shields || 0) > 0;
            if (!fm.customImpact) this._impact(fm, { shield: shield ? 1 : 0 }, _v3);
            const pos = _v3.clone();
            const dir = b.vel.clone().normalize();
            this._emit('remoteHit', { target: fm, dmg: b.dmg, pos, shield, dir });
            if (!fm.customImpact) this._emit('hit', { pos, fm, shield, dmg: b.dmg, remote: true });
            hit = true;
            break;
          }
        }
        if (hit) { b.active = false; continue; }
      } else if (b.owner === 1) {
        // hostile bolts vs the player and the wingmen
        let hit = false;
        if (p.alive && b.shooter !== p) {
          const t = this._sweptHit(b, p, dt, hitRadius(p));
          if (t >= 0) {
            _v3.lerpVectors(b.prev, b.pos, t);
            const res = p.damage(b.dmg, _v3);
            const shield = this._impact(p, res, _v3);
            this._emit('playerHit', { pos: _v3.clone(), shield, dmg: b.dmg * (res.mul || 1), mul: res.mul || 1, shooter: b.shooter });
            hit = true;
          }
        }
        if (!hit) {
          for (const a of this.allies) {
            const fm = a.fm;
            if (!fm.alive) continue;
            const t = this._sweptHit(b, fm, dt, hitRadius(fm) + 1.0);
            if (t < 0) continue;
            _v3.lerpVectors(b.prev, b.pos, t);
            const res = fm.damage(b.dmg * this.allyDamageTakenMul, _v3);
            a.ai.hitTime = this.time;
            a.ai.lastAttacker = b.shooter;
            this._impact(fm, res, _v3);
            hit = true;
            break;
          }
        }
        if (hit) { b.active = false; continue; }
      } else if (p.alive && b.shooter !== p) {
        const t = this._sweptHit(b, p, dt, hitRadius(p));
        if (t >= 0) {
          // remote bolt: visual only (damage arrives via net 'hit'); still show impact
          _v3.lerpVectors(b.prev, b.pos, t);
          this._impact(p, { shield: (p.shields || 0) > 0 ? 1 : 0 }, _v3);
          b.active = false;
          continue;
        }
      }

      // world collision (asteroids / capital ship / terrain), half the bolts per frame
      if ((i & 1) === parity) {
        if (this._collide(b.pos, 1)) {
          if (this.world.spawnSparks) this.world.spawnSparks(b.pos.clone());
          b.active = false;
          continue;
        }
        if (planet) {
          const gh = this._groundHeight(b.pos.x, b.pos.z);
          if (b.pos.y < gh) {
            b.pos.y = gh;
            if (this.world.spawnSparks) this.world.spawnSparks(b.pos.clone(), UP);
            b.active = false;
          }
        }
      }
    }
  }

  _updateBoltMesh() {
    const cam = this.world.camera;
    const mesh = this.boltMesh;
    let n = 0;
    for (let i = 0; i < MAX_BOLTS; i++) {
      const b = this.bolts[i];
      if (!b.active) continue;
      const sp = b.vel.length();
      if (!(sp > 1e-3)) continue;
      _v1.copy(b.vel).divideScalar(sp);
      // head at b.pos; shorten on the very first frames so bolts don't poke out behind the muzzle
      const len = Math.min(BOLT_LEN * (b.lenMul || 1), (BOLT_LIFE - b.life) * sp + 2);
      _v2.copy(b.pos).addScaledVector(_v1, -len * 0.5);
      _q1.setFromUnitVectors(Z_POS, _v1);
      let w = 0.35;
      if (cam) w = clamp(cam.position.distanceTo(_v2) * 0.0016, 0.35, 6);
      w *= (b.wMul || 1);
      _scale.set(w, w, len);
      _m1.compose(_v2, _q1, _scale);
      mesh.setMatrixAt(n, _m1);
      mesh.setColorAt(n, b.color);
      n++;
    }
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }

  // -------------------------------------------------------------------------
  // Enemy deaths / scoring
  // -------------------------------------------------------------------------
  _handleEnemyDeaths() {
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      if (e.fm.alive) continue;
      this.world.spawnExplosion(e.fm.position.clone(), 2.2);
      this.world.removeAircraft(e.handle);
      const how = e.fm._killedBy || 'crash';
      const name = specOf(e.fm).name || specOf(e.fm).key || 'HOSTILE';
      if (e.fm._killer === 'ally') {
        // a wingman got it: no player credit
        this._emit('allyKill', { pos: e.fm.position.clone(), fm: e.fm, by: e.fm._killerFm, role: e.ai.role });
        this.message(`${String(e.fm.displayName || name).toUpperCase()} DOWN — WINGMAN KILL`);
      } else {
        this.kills++;
        this.streak = (this.time - this._lastKillTime < 20) ? this.streak + 1 : 1;
        this._lastKillTime = this.time;
        const pts = (how === 'laser' ? 150 : 100) * this.streak;
        this.score += pts;
        this._emit('kill', { pos: e.fm.position.clone(), fm: e.fm, how, points: pts, streak: this.streak, role: e.ai.role });
        this.message(`${String(e.fm.displayName || name).toUpperCase()} ${e.fm.crashed && !e.fm._killedBy ? 'CRASHED' : 'DESTROYED'}`);
      }
      if (this.target === e.fm) this.target = null;
      for (const b of this.bolts) if (b.active && b.shooter === e.fm) b.shooter = null;
      this.enemies.splice(i, 1);
    }
  }

  _handleAllyDeaths() {
    for (let i = this.allies.length - 1; i >= 0; i--) {
      const a = this.allies[i];
      if (a.fm.alive) continue;
      this.world.spawnExplosion(a.fm.position.clone(), 2.0);
      this.world.removeAircraft(a.handle);
      for (const b of this.bolts) if (b.active && b.shooter === a.fm) b.shooter = null;
      this.allies.splice(i, 1);
      this._emit('allyDown', { pos: a.fm.position.clone(), fm: a.fm, callsign: a.callsign, crashed: !!a.fm.crashed });
    }
  }

  // -------------------------------------------------------------------------
  // Enemy AI
  // -------------------------------------------------------------------------
  // Look ahead along the velocity AND the intended heading for asteroids / hull; while
  // blocked, pick the least-deviation clear escape direction (stored in ai.avoidDir).
  _pathBlocked(pos, dir, sp, r, times) {
    for (const t of times) {
      _v6.copy(pos).addScaledVector(dir, sp * t);
      if (this._collide(_v6, r)) return true;
    }
    return false;
  }

  _avoidObstacles(fm, ai, dt, desired) {
    ai.avoidHold -= dt;
    ai.avoidTimer -= dt;
    if (ai.avoidTimer > 0) return ai.avoidHold > 0;
    ai.avoidTimer = 0.1;
    if (!this.world.collide) return false;
    const r = ai.avoidR || ((specOf(fm).length || 12) * 0.6 + 12);
    const pos = fm.position;
    const sp = Math.max(speedOf(fm), 60);
    const vdir = _v5.copy(fm.velocity);
    if (vdir.lengthSq() < 1) fwdOf(fm, vdir); else vdir.normalize();
    const times = [0.3, 0.7, 1.2, 1.8, 2.5];
    const blocked = this._pathBlocked(pos, vdir, sp, r, times)
      || this._pathBlocked(pos, fwdOf(fm, _fwd), sp, r, times)
      || this._pathBlocked(pos, desired, sp, r, [0.3, 0.7, 1.2, 1.8]);
    if (!blocked) return ai.avoidHold > 0;
    // already escaping and that way is still clear: commit to it (avoids dithering)
    if (ai.avoidHold > 0 && !this._pathBlocked(pos, ai.avoidDir, sp, r * 1.3, [0.4, 0.9, 1.5, 2.2])) {
      ai.avoidHold = 0.6;
      return true;
    }
    upOf(fm, _up); rightOf(fm, _right);
    let best = null, bestScore = -Infinity;
    const cand = _v7;
    for (const ang of [30 * DEG, 60 * DEG, 95 * DEG]) {
      const ca = Math.cos(ang), sa = Math.sin(ang);
      for (let k = 0; k < 6; k++) {
        const ax = k === 0 ? _up : k === 1 ? _right : k === 2 ? _right : k === 3 ? _up : null;
        if (k < 4) cand.copy(vdir).multiplyScalar(ca).addScaledVector(ax, sa * (k === 2 || k === 3 ? -1 : 1));
        else cand.copy(vdir).multiplyScalar(ca).addScaledVector(_up, sa * 0.7).addScaledVector(_right, sa * (k === 4 ? 0.7 : -0.7));
        cand.normalize();
        if (this._pathBlocked(pos, cand, sp, r * 1.3, [0.4, 0.9, 1.5, 2.2])) continue;
        // prefer small deviations, then directions that keep us toward the goal; slight bias to pull (nose up)
        const score = -ang * 2 + cand.dot(desired) * 0.5 + (k === 0 ? 0.6 : 0);
        if (score > bestScore) { bestScore = score; best = ai.avoidDir.copy(cand); }
      }
      if (best) break;
    }
    if (!best) ai.avoidDir.copy(vdir).negate().addScaledVector(_up, 0.5).normalize(); // boxed in: reverse
    ai.avoidHold = 0.6;
    return true;
  }

  // ---- target / threat selection ----
  _hostileList(e) { return e.team === 'blue' ? this.enemies.map((o) => o.fm) : [this.player, ...this.allies.map((a) => a.fm)]; }

  _pickTarget(e) {
    const fm = e.fm, ai = e.ai;
    if (ai.forceTarget && ai.forceTarget.alive !== false) return ai.forceTarget;
    // whoever shot us recently (and is still alive) gets our attention
    const la = ai.lastAttacker;
    if (la && la !== fm && la.alive !== false && la.team !== fm.team && this.time - ai.hitTime < 2.5 && la.position) return la;
    let best = null, bs = Infinity;
    const consider = (t, w) => {
      if (!t || t.alive === false || t === fm) return;
      const s = t.position.distanceTo(fm.position) * w;
      if (s < bs) { bs = s; best = t; }
    };
    if (e.team === 'blue') {
      // wingmen prefer enemies busy with someone else (free shots on their six)
      for (const o of this.enemies) consider(o.fm, (o.fm._allyPriority || 1) * (o.ai.target === this.player ? 0.45 : o.ai.target && o.ai.target !== fm ? 0.6 : 1));
    } else {
      const p = this.player;
      if (p && p.alive && p.team !== fm.team) consider(p, 1);
      for (const a of this.allies) consider(a.fm, this.enemyAllyBias);
    }
    return best;
  }

  // The hostile whose nose is pointed most directly at us (within 1.5 km).
  _scanThreat(e) {
    const fm = e.fm, ai = e.ai;
    ai.threat = null; ai.threatAng = Math.PI; ai.threatDist = Infinity;
    const check = (t) => {
      if (!t || t.alive === false || !t.quaternion) return;
      _v6.subVectors(fm.position, t.position);
      const d = _v6.length();
      if (d > 1500 || d < 1) return;
      fwdOf(t, _v7);
      const ang = Math.acos(clamp(_v7.dot(_v6) / d, -1, 1));
      if (ang < ai.threatAng) { ai.threatAng = ang; ai.threat = t; ai.threatDist = d; }
    };
    if (e.team === 'blue') { for (const o of this.enemies) if (o.ai.role !== 'courier') check(o.fm); }
    else { if (this.player && this.player.alive) check(this.player); for (const a of this.allies) check(a.fm); }
  }

  // is the threat sitting in our rear hemisphere-ish (within `cone` of our tail)?
  _threatBehind(fm, ai, cone = 70 * DEG) {
    if (!ai.threat) return false;
    _v6.subVectors(ai.threat.position, fm.position).normalize();
    fwdOf(fm, _v7);
    return Math.acos(clamp(-_v6.dot(_v7), -1, 1)) < cone;
  }

  // Lead-pursuit aim direction (bolts inherit our velocity) with the AI's aim error. Writes `out` (unit).
  _leadAim(fm, ai, tgt, distT, dirT, d, dt, out, errMul = 1) {
    const lspeed = specOf(fm).laserSpeed || 800, pos = fm.position;
    const tv = tgt.velocity || ZERO;
    let tof = distT / Math.max(lspeed + fm.velocity.dot(dirT), 200);
    out.copy(tgt.position).addScaledVector(tv, tof).addScaledVector(fm.velocity, -tof);
    tof = out.distanceTo(pos) / Math.max(lspeed, 200);
    out.copy(tgt.position).addScaledVector(tv, tof).addScaledVector(fm.velocity, -tof);
    ai.aimTimer -= dt;
    if (ai.aimTimer <= 0) {
      ai.aimTimer = 0.35 + Math.random() * 0.4;
      ai.aimOffset.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize()
        .multiplyScalar(Math.tan(d.aimErr * errMul) * (0.4 + Math.random()));
    }
    out.addScaledVector(ai.aimOffset, distT);
    out.sub(pos).normalize();
    return out;
  }

  _updateEnemy(e, dt) {
    const fm = e.fm, ai = e.ai, d = ai.prof || this.diff;
    if (!fm.alive) return;
    fm._ai = ai;
    const c = ai.controls;
    const spec = specOf(fm);
    const maxSpeed = spec.maxSpeed || 220;
    const planet = this.map === 'planet';

    // --- measure body roll rate (calibration + damping) ---
    _q1.copy(ai.prevQ).invert().multiply(fm.quaternion);
    if (_q1.w < 0) { _q1.x = -_q1.x; _q1.y = -_q1.y; _q1.z = -_q1.z; _q1.w = -_q1.w; }
    const rightRollRate = (-2 * _q1.z) / dt;
    ai.rollRate = Number.isFinite(rightRollRate) ? rightRollRate : 0;
    ai.prevQ.copy(fm.quaternion);
    if (Math.abs(ai.lastRawRoll) > 0.3 && speedOf(fm) > 40 && !(fm._dodgeT > 0)) {
      rollCal.sum = clamp(rollCal.sum + ai.lastRawRoll * ai.rollRate * dt, -5, 5);
      rollCal.sign = rollCal.sum >= 0 ? 1 : -1;
    }
    const yawRightRate = (-2 * _q1.y) / dt;
    if (Math.abs(ai.lastRawYaw || 0) > 0.3 && Number.isFinite(yawRightRate)) {
      yawCal.sum = clamp(yawCal.sum + ai.lastRawYaw * yawRightRate * dt, -5, 5);
      yawCal.sign = yawCal.sum >= 0 ? 1 : -1;
    }

    fwdOf(fm, _fwd); upOf(fm, _up); rightOf(fm, _right);
    const pos = fm.position;
    const speed = speedOf(fm);
    const gh = planet ? this._groundHeight(pos.x, pos.z) : -Infinity;
    const agl = Number.isFinite(gh) ? pos.y - gh : Infinity;

    ai.stateTime += dt;
    ai.thinkTimer -= dt;
    ai.reversalCool -= dt; ai.dodgeCool -= dt;
    const think = ai.thinkTimer <= 0;
    if (think) { ai.thinkTimer = d.reaction * (0.7 + Math.random() * 0.6); this._scanThreat(e); }

    // --- behaviour output ---
    const B = this._B || (this._B = {});
    const desired = ai.desired;
    B.pull = d.pull; B.speed = maxSpeed * d.speedMul; B.guns = false; B.boost = false; B.brake = false; B.dodge = 0;
    B.noArena = false; B.gunCone = 1;

    let formation = false;
    if (ai.role === 'courier') { this._bCourier(e, dt, B); formation = true; }
    else if (ai.role === 'escort') formation = this._bEscort(e, dt, B, think);
    else if (ai.role === 'wingman' && !this.enemies.some((o) => o.fm.alive)) { this._bFormation(e, this.player, dt, B); formation = true; }

    // --- target ---
    let tgt = null, distT = Infinity;
    const dirT = ai._dirT || (ai._dirT = new THREE.Vector3());
    if (!formation) {
      ai.retarget -= dt;
      if (ai.retarget <= 0 || !ai.target || ai.target.alive === false || (ai.forceTarget && ai.target !== ai.forceTarget && ai.forceTarget.alive !== false)) {
        const cand = this._pickTarget(e);
        // sticky: only switch from a live target when the new one is clearly better (stops target thrash)
        const cur = ai.target && ai.target.alive !== false ? ai.target : null;
        if (!cur || cand === ai.forceTarget || cand === ai.lastAttacker
          || (cand && cand.position.distanceTo(pos) < 0.6 * cur.position.distanceTo(pos))) ai.target = cand;
        ai.retarget = 3 + Math.random() * 2.5;
      }
      tgt = ai.target;
      if (tgt) { dirT.subVectors(tgt.position, pos); distT = dirT.length(); dirT.divideScalar(Math.max(distT, 1)); }
      // telemetry (used by tests and tuning): mean range, head-on time, time on the target's six
      if (tgt) {
        const st = ai.stats; st.t += dt; st.distSum += distT * dt;
        fwdOf(tgt, _v6);
        if (_fwd.dot(dirT) > 0.866 && _v6.dot(dirT) < -0.866 && distT < 2500) st.headOnT += dt;
        if (_v6.dot(dirT) > 0.5 && _fwd.dot(dirT) > 0.5 && distT < 1500) st.behindT += dt;
      }
      const pers = ai.personality;
      if (!tgt) this._bIdle(e, dt, B);
      else if (pers === 'hound' || pers === 'drone') this._bHound(e, dt, B, tgt, distT, dirT, think);
      else if (pers === 'brawler') this._bBrawler(e, dt, B, tgt, distT, dirT, think);
      else if (pers === 'sniper') this._bSniper(e, dt, B, tgt, distT, dirT, think);
      else if (pers === 'bait' || pers === 'flanker') this._bTwin(e, dt, B, tgt, distT, dirT, think);
      else if (pers === 'archon') this._bArchon(e, dt, B, tgt, distT, dirT, think);
      else this._bFighter(e, dt, B, tgt, distT, dirT, think);
    }

    // --- arena bounds: stay within arena.radius of the arena centre ---
    if (!B.noArena) {
      const centre = _v5.copy(this.arena.center);
      if (planet) centre.y = pos.y;
      const distC = pos.distanceTo(centre);
      const R = this.arena.radius;
      if (distC > R && ai.state !== 'pursue') {
        desired.copy(centre).sub(pos).normalize();
      } else if (distC > R * 1.3) {
        desired.lerp(_v6.copy(centre).sub(pos).normalize(), 0.7).normalize();
      }
    }

    // --- planet: soft floor so it doesn't chase the player into the ground ---
    if (planet && agl < 500 && desired.y < 0) { desired.y *= agl / 500 - 0.2; desired.normalize(); }

    // --- obstacle avoidance overrides the desired direction ---
    const avoiding = this._avoidObstacles(fm, ai, dt, desired);
    if (avoiding) {
      desired.copy(ai.avoidDir);
      B.pull = 1;
      B.guns = false;
      B.boost = false;
      B.brake = false;
      B.speed = Math.min(B.speed, maxSpeed * 0.75);
    }

    // --- steer: roll-and-pull ---
    this._steer(fm, ai, desired, B.pull, c, planet, dt);

    // --- throttle / boost / brake / evasive roll ---
    c.throttle = clamp(B.speed / maxSpeed, planet ? 0.55 : 0.3, 1);
    const energy = typeof fm.boostEnergy === 'number' ? fm.boostEnergy : 1;
    if (B.boost && energy > 0.35) ai.boosting = true;
    if (!B.boost || energy < 0.08) ai.boosting = false;
    c.boost = !!ai.boosting;
    c.brake = !!B.brake && !c.boost;
    c.dodge = B.dodge || 0;

    // --- planet ground avoidance (top priority) ---
    if (planet && Number.isFinite(gh)) {
      let danger = agl < 90 || (agl < 250 && fm.velocity.y < -5);
      if (!danger) {
        for (let k = 1; k <= 4; k++) {
          const t = k * 0.9;
          const px = pos.x + fm.velocity.x * t, py = pos.y + fm.velocity.y * t, pz = pos.z + fm.velocity.z * t;
          if (py < this._groundHeight(px, pz) + 70) { danger = true; break; }
        }
      }
      if (danger) {
        const bank = Math.atan2(-_right.y, _up.y);
        c.roll = clamp(-bank * 2.0 - ai.rollRate * 0.15, -1, 1);
        c.pitch = Math.abs(bank) < 75 * DEG ? 1 : 0.15;
        c.yaw = 0;
        c.throttle = 1;
        c.boost = false; c.brake = false;
        B.guns = false;
      }
      if (speed < 60) { c.throttle = 1; if (c.pitch > 0) c.pitch *= 0.4; }
    }

    // --- fly ---
    const rawRoll = clamp(c.roll * rollCal.sign, -1, 1);
    ai.lastRawRoll = rawRoll;
    const sendRoll = c.roll;
    c.roll = rawRoll;
    const sendYaw = c.yaw;
    c.yaw = clamp(c.yaw * yawCal.sign, -1, 1);
    ai.lastRawYaw = c.yaw;
    fm.update(dt, c);
    c.roll = sendRoll;
    c.yaw = sendYaw;
    c.dodge = 0;
    if (!fm.alive) return;

    // --- lasers (with heat, like the player) ---
    this._aiGuns(e, dt, B.guns && !!tgt, desired, distT, tgt, B.gunCone);
  }

  // ---------------- behaviours ----------------
  // Default fighter: pursue with lead, extend after overshoot, evade when someone sits on our six.
  _bFighter(e, dt, B, tgt, distT, dirT, think) {
    const fm = e.fm, ai = e.ai, d = ai.prof, desired = ai.desired;
    const maxSpeed = specOf(fm).maxSpeed || 220;
    const recentlyHit = this.time - ai.hitTime < 1.5;
    if (think) {
      let next = 'pursue';
      if (ai.state === 'extend' && ai.stateTime < 2.5) next = 'extend';
      else if (ai.state === 'evade' && ai.stateTime < 4) next = 'evade';
      else if (distT < 110 && dirT.dot(_fwd) > 0) next = 'extend'; // overshoot: blow through and come round
      else if (d.evade && ai.threat && ai.threatDist < 1500 && ai.threatAng < 20 * DEG && this._threatBehind(fm, ai)
        && (recentlyHit || Math.random() > d.aggression * 0.6)
        // AI-vs-AI: break mostly when actually being shot (keeps wingman/enemy furballs from turning into mutual dodging)
        && (ai.threat === this.player || recentlyHit || Math.random() < 0.3)) next = 'evade';
      if (next !== ai.state) { ai.state = next; ai.stateTime = 0; ai.breakSide = 0; }
    }
    switch (ai.state) {
      case 'evade': this._evade(e, dt, B, recentlyHit, distT, dirT); break;
      case 'extend':
        desired.copy(_fwd).addScaledVector(dirT, -0.4).normalize();
        B.pull = 0.5; B.speed = maxSpeed; B.boost = d.boostUse > 0.5;
        break;
      default: this._pursue(e, dt, B, tgt, distT, dirT); break;
    }
  }

  _pursue(e, dt, B, tgt, distT, dirT, errMul = 1) {
    const fm = e.fm, ai = e.ai, d = ai.prof, desired = ai.desired;
    const maxSpeed = specOf(fm).maxSpeed || 220;
    if (distT < 2200) {
      this._leadAim(fm, ai, tgt, distT, dirT, d, dt, desired, errMul);
      B.guns = true;
      B.speed = speedOf(tgt) + (distT - 350) * 0.12 * (0.5 + d.aggression);
      B.boost = distT > d.gunRange * (2.6 - 1.4 * d.boostUse) && desired.dot(_fwd) > 0.85;
    } else {
      const tof = Math.min(distT / Math.max(speedOf(fm), 100), 6) * 0.5;
      desired.copy(tgt.position).addScaledVector(tgt.velocity || ZERO, tof).sub(fm.position).normalize();
      B.speed = maxSpeed;
      B.boost = desired.dot(_fwd) > 0.85 && (d.boostUse >= 0.5 || distT > 3500);
    }
  }

  _evade(e, dt, B, recentlyHit, distT, dirT) {
    const fm = e.fm, ai = e.ai, d = ai.prof, desired = ai.desired;
    // hard break across the attacker's line of fire, jinking on harder settings
    const toA = ai.threat ? _v6.subVectors(ai.threat.position, fm.position).normalize() : _v6.copy(dirT);
    desired.crossVectors(toA, _up);
    if (desired.lengthSq() < 1e-4) desired.copy(_right);
    desired.normalize();
    if (!ai.breakSide) ai.breakSide = desired.dot(_right) >= 0 ? 1 : -1;
    desired.multiplyScalar(ai.breakSide);
    ai.jinkTimer -= dt;
    if (d.jink && ai.jinkTimer <= 0) { ai.jinkSign *= -1; ai.jinkTimer = 0.9 + Math.random() * 1.2; }
    desired.addScaledVector(_up, d.jink ? ai.jinkSign * 0.8 : 0.3).addScaledVector(_fwd, 0.3).normalize();
    B.pull = 1;
    B.speed = specOf(fm).maxSpeed || 220;
    B.boost = d.boostUse >= 0.5 && (recentlyHit || (ai.threatDist || distT) < 600);
  }

  _bIdle(e, dt, B) {
    const fm = e.fm, ai = e.ai;
    if (ai.role === 'wingman' && this.player && this.player.alive) { this._bFormation(e, this.player, dt, B); return; }
    ai.desired.copy(_fwd).addScaledVector(_right, 0.15).normalize();
    B.pull = 0.4;
    B.speed = (specOf(fm).maxSpeed || 220) * 0.6;
  }

  // Fly a formation slot on `lead` (wingmen on the player, escorts on their courier).
  _bFormation(e, lead, dt, B, spread = 1) {
    const fm = e.fm, ai = e.ai, desired = ai.desired;
    if (!lead || lead.alive === false) { this._bIdleCruise(e, B); return; }
    fwdOf(lead, _v6); rightOf(lead, _v7);
    const slot = ai.slot || 0;
    const side = slot % 2 ? -1 : 1, rank = 1 + (slot >> 1);
    const goal = _v5.copy(lead.position)
      .addScaledVector(_v7, side * 70 * rank * spread)
      .addScaledVector(upOf(lead, _v3), 20 * rank)
      .addScaledVector(_v6, -90 * rank * spread)
      .addScaledVector(lead.velocity || ZERO, 0.8);
    desired.subVectors(goal, fm.position);
    const dist = desired.length();
    const along = desired.dot(_fwd);
    desired.divideScalar(Math.max(dist, 1));
    if (dist < 60) desired.lerp(_v6, 0.7).normalize(); // in the slot: match the lead's heading
    const maxSpeed = specOf(fm).maxSpeed || 220;
    B.speed = clamp(speedOf(lead) + clamp(along * 0.6, -80, 140), maxSpeed * 0.3, maxSpeed);
    B.pull = 0.8;
    B.boost = dist > 900 && desired.dot(_fwd) > 0.8;
    B.guns = false;
    B.noArena = true;
  }

  _bIdleCruise(e, B) {
    e.ai.desired.copy(_fwd); B.pull = 0.3; B.speed = (specOf(e.fm).maxSpeed || 220) * 0.7;
  }

  // Courier: follow the route, jink, boost away from pursuers. Never fights.
  _bCourier(e, dt, B) {
    const fm = e.fm, ai = e.ai, desired = ai.desired, pos = fm.position;
    const maxSpeed = specOf(fm).maxSpeed || 220;
    B.noArena = true; B.guns = false;
    const route = ai.route;
    if (!route || !route.length) { this._bIdleCruise(e, B); return; }
    if (ai.wp < route.length - 1 && pos.distanceTo(route[ai.wp]) < 350) ai.wp++;
    const wp = route[ai.wp];
    const distWp = pos.distanceTo(wp);
    desired.subVectors(wp, pos).divideScalar(Math.max(distWp, 1));
    const finalLeg = ai.wp === route.length - 1 && distWp < 1200;
    const threatened = !!ai.threat && ai.threatDist < 1200 && ai.threatAng < 40 * DEG;
    const recentlyHit = this.time - ai.hitTime < 1.2;
    ai.jinkTimer -= dt;
    if (ai.jinkTimer <= 0) {
      ai.jinkSign = -ai.jinkSign;
      ai.jinkTimer = threatened || recentlyHit ? 0.6 + Math.random() * 0.7 : 1.6 + Math.random() * 1.8;
      ai.jinkAxis = Math.random() * Math.PI * 2;
    }
    // lateral jink perpendicular to the course
    _v6.crossVectors(desired, UP); if (_v6.lengthSq() < 1e-4) _v6.set(1, 0, 0); _v6.normalize();
    _v7.crossVectors(_v6, desired).normalize();
    const ax = ai.jinkAxis || 0;
    const amp = (threatened || recentlyHit ? 0.6 : 0.22) * (finalLeg ? 0.25 : 1);
    desired.addScaledVector(_v6, Math.cos(ax) * ai.jinkSign * amp).addScaledVector(_v7, Math.sin(ax) * ai.jinkSign * amp).normalize();
    B.pull = 1;
    B.speed = maxSpeed * (ai.prof.courierThrottle || 0.9);
    B.boost = threatened || recentlyHit;
    if (recentlyHit && ai.dodgeCool <= 0 && Math.random() < 0.5) { B.dodge = Math.random() < 0.5 ? -1 : 1; ai.dodgeCool = 7; ai.stats.dodges = (ai.stats.dodges || 0) + 1; }
  }

  // Escort: hold formation on the courier until something threatens it, then engage.
  _bEscort(e, dt, B, think) {
    const ai = e.ai, g = ai.guard;
    if (!g || !g.fm || !g.fm.alive) { ai.role = 'fighter'; return false; }
    const cf = g.fm;
    if (think || !ai.escortThreat) {
      let best = null, bd = 1500;
      for (const t of this._hostileList(e)) {
        if (!t || t.alive === false) continue;
        const dd = t.position.distanceTo(cf.position);
        if (dd < bd) { bd = dd; best = t; }
      }
      ai.escortThreat = best;
    }
    const engaged = ai.escortThreat || (this.time - ai.hitTime < 3 && ai.lastAttacker && ai.lastAttacker.alive !== false);
    if (engaged) {
      const t = ai.escortThreat || ai.lastAttacker;
      if (t && t.alive !== false) { ai.forceTarget = t; return false; }
    }
    ai.forceTarget = null;
    this._bFormation(e, cf, dt, B, 0.8);
    return true;
  }

  // ---------------- ace personalities ----------------
  // "Hound": relentless tail-chaser. Never breaks to evade; only extends after overshooting.
  // Won't slow down below ~80% speed, so a hard air-brake makes it overshoot (that's the lesson).
  _bHound(e, dt, B, tgt, distT, dirT, think) {
    const fm = e.fm, ai = e.ai, d = ai.prof, desired = ai.desired;
    const maxSpeed = specOf(fm).maxSpeed || 220;
    if (think) {
      let next = 'pursue';
      if (ai.state === 'extend' && ai.stateTime < (d.extendTime || 1.4)) next = 'extend';
      else if (distT < 130 && dirT.dot(_fwd) < 0.3) next = 'extend';
      if (next !== ai.state) { ai.state = next; ai.stateTime = 0; if (next === 'extend') ai.stats.overshoots = (ai.stats.overshoots || 0) + 1; }
    }
    if (ai.state === 'extend') {
      desired.copy(_fwd).addScaledVector(dirT, -0.25).normalize();
      B.pull = 0.6; B.speed = maxSpeed; B.boost = false;
      return;
    }
    // no jousting: on a head-on merge, offset to one side so the pass turns into a tail chase
    fwdOf(tgt, _v6);
    if (d.noJoust && -_v6.dot(dirT) > 0.8 && _fwd.dot(dirT) > 0.7 && distT > 220 && distT < 2000) {
      if (!ai.breakSide) ai.breakSide = Math.random() < 0.5 ? 1 : -1;
      desired.copy(dirT).addScaledVector(_right, ai.breakSide * 0.6).addScaledVector(_up, 0.15).normalize();
      B.pull = 1; B.speed = maxSpeed * 0.9; B.guns = false; B.boost = false;
      return;
    }
    ai.breakSide = 0;
    this._leadAim(fm, ai, tgt, distT, dirT, d, dt, desired);
    B.guns = distT < d.gunRange * 1.2;
    B.pull = 1;
    B.speed = Math.max(speedOf(tgt) + (distT - 240) * 0.3, maxSpeed * (d.minSpeedFrac ?? 0.8));
    B.boost = distT > (d.boostDist || 600) && desired.dot(_fwd) > 0.8;
  }

  // "Brawler": charges head-on and jousts with a scatter cannon; after the pass, brakes and hauls round.
  _bBrawler(e, dt, B, tgt, distT, dirT, think) {
    const fm = e.fm, ai = e.ai, d = ai.prof, desired = ai.desired;
    const maxSpeed = specOf(fm).maxSpeed || 220;
    if (think) {
      let next = ai.state === 'reverse' || ai.state === 'overrun' ? ai.state : 'charge';
      if (next === 'charge' && distT < 260 && dirT.dot(_fwd) < 0.2) next = 'overrun';
      else if (next === 'overrun' && ai.stateTime > (d.overrunTime || 1.8)) next = 'reverse';
      else if (next === 'reverse' && (dirT.dot(_fwd) > 0.82 || ai.stateTime > 6)) next = 'charge';
      if (next !== ai.state) { ai.state = next; ai.stateTime = 0; }
    }
    if (ai.state === 'overrun') {
      // momentum carries her through the pass: this is the window to get on her tail
      desired.copy(_fwd); B.pull = 0.3; B.speed = maxSpeed; B.guns = false;
      return;
    }
    if (ai.state === 'reverse') {
      desired.copy(dirT);
      B.pull = 1; B.brake = !!d.brakeTurn; B.speed = maxSpeed * 0.75; B.guns = false;
      return;
    }
    // charge: point straight at the lead and come in fast
    this._leadAim(fm, ai, tgt, distT, dirT, d, dt, desired);
    fwdOf(tgt, _v6);
    const theyFaceUs = _v6.dot(dirT) < -0.85;
    B.pull = 1;
    B.speed = maxSpeed;
    B.guns = distT < d.gunRange * 1.1;
    B.boost = (theyFaceUs && distT > 450 && distT < 2600) || distT > 2000;
  }

  // "Sniper": holds long range with a lance, extends away when you close, turns back to shoot.
  _bSniper(e, dt, B, tgt, distT, dirT, think) {
    const fm = e.fm, ai = e.ai, d = ai.prof, desired = ai.desired;
    const maxSpeed = specOf(fm).maxSpeed || 220;
    const minR = d.sniperMin || 850, maxR = d.sniperMax || 1750;
    const recentlyHit = this.time - ai.hitTime < 1.5;
    if (think) {
      let next = ai.state === 'extend' || ai.state === 'evade' ? ai.state : 'snipe';
      if (next === 'extend' && (distT > maxR || ai.stateTime > (d.extendMax || 6))) next = 'snipe';
      else if (next === 'evade' && ai.stateTime > 2.5) next = 'extend';
      else if (next === 'snipe' && ((distT < minR && ((ai.stats.shots || 0) - (ai.snipeShots0 || 0) >= 2 || ai.stateTime > (d.snipeHold || 5))) || distT < minR * 0.4)) next = 'extend';
      if (next !== 'evade' && recentlyHit && distT < 650 && this._threatBehind(fm, ai)) next = 'evade';
      if (next !== ai.state) { ai.state = next; ai.stateTime = 0; ai.snipeShots0 = ai.stats.shots || 0; ai.breakSide = Math.random() < 0.5 ? 1 : -1; if (next === 'extend') ai.stats.extends = (ai.stats.extends || 0) + 1; }
    }
    if (ai.state === 'evade') { this._evade(e, dt, B, recentlyHit, distT, dirT); return; }
    if (ai.state === 'extend') {
      desired.copy(dirT).negate().multiplyScalar(0.8).addScaledVector(_right, ai.breakSide * 0.45).addScaledVector(_up, 0.15).normalize();
      B.pull = 0.9; B.speed = maxSpeed * (d.extendSpeed || 0.95);
      B.boost = (distT < (d.extendBoostDist || 600) || d.extendBoost) && ai.stateTime > 0.8; // turn away first, then burn
      return;
    }
    this._leadAim(fm, ai, tgt, distT, dirT, d, dt, desired);
    B.pull = d.pull;
    B.speed = maxSpeed * (d.snipeSpeed || 0.62);
    B.guns = distT < d.gunRange;
    B.boost = distT > maxR * 1.6 && desired.dot(_fwd) > 0.85;
  }

  // Twins: the "bait" lets you chase it, weaving just out of reach; the "flanker" swings onto your six.
  // If you turn on the flanker, they swap roles.
  _bTwin(e, dt, B, tgt, distT, dirT, think) {
    const fm = e.fm, ai = e.ai, d = ai.prof, desired = ai.desired;
    const maxSpeed = specOf(fm).maxSpeed || 220;
    const partner = ai.partner && ai.partner.fm.alive ? ai.partner : null;
    if (!partner) {
      if (!ai.partnerLost) { ai.partnerLost = true; this._emit('acePartnerDown', { fm }); }
      ai.personality = 'hound';
      this._bHound(e, dt, B, tgt, distT, dirT, think);
      return;
    }
    fwdOf(tgt, _v6);
    const noseOnUs = -_v6.dot(dirT); // cos of the angle between their nose and us
    if (ai.personality === 'flanker') {
      ai.noseOnT = noseOnUs > 0.9 && distT < 1300 ? (ai.noseOnT || 0) + dt : 0;
      if (ai.noseOnT > 1.4) {
        ai.personality = 'bait'; partner.ai.personality = 'flanker';
        ai.noseOnT = 0; partner.ai.noseOnT = 0;
        ai.stats.swaps = (ai.stats.swaps || 0) + 1;
        this._emit('aceSwap', { fm, partner: partner.fm });
      }
    }
    if (ai.personality === 'bait') {
      const chased = noseOnUs > 0.82 && distT < 1500;
      if (!chased) { this._pursue(e, dt, B, tgt, distT, dirT, 1.3); B.gunCone = 0.8; return; }
      const w = Math.sin(this.time * 1.4 + (ai.slot || 0)) * 0.45;
      desired.copy(dirT).negate().multiplyScalar(0.55).addScaledVector(_fwd, 0.45).addScaledVector(_right, w).normalize();
      B.pull = 0.85;
      B.speed = clamp(speedOf(tgt) * 0.85, maxSpeed * 0.5, maxSpeed);
      B.boost = distT < 280;
      return;
    }
    // flanker
    const pf = partner.fm;
    _v7.subVectors(pf.position, tgt.position);
    const pd = _v7.length();
    const partnerChased = pd < 1600 && _v6.dot(_v7) / Math.max(pd, 1) > 0.8;
    ai.runT = (ai.runT || 0) - dt;
    if (ai.runT < -(d.attackRun || 4)) ai.runT = d.breakOff || 3;  // attack run over: break off for a few seconds
    if (ai.runT > 0) {
      desired.copy(_fwd).addScaledVector(dirT, -0.5).addScaledVector(_up, 0.3).normalize();
      B.pull = 0.8; B.speed = maxSpeed; B.guns = false; return;
    }
    if (!partnerChased || distT < 650) { this._pursue(e, dt, B, tgt, distT, dirT); return; }
    ai.runT = Math.max(ai.runT, 0) - 0; // positioning doesn't count toward the attack run
    rightOf(tgt, _v7);
    const side = (ai.slot || 1) % 2 ? 1 : -1;
    const goal = _v5.copy(tgt.position).addScaledVector(_v6, -480).addScaledVector(_v7, side * 220).addScaledVector(tgt.velocity || ZERO, 1.0);
    desired.subVectors(goal, fm.position);
    const dg = desired.length(); desired.divideScalar(Math.max(dg, 1));
    B.pull = 1; B.speed = maxSpeed; B.boost = dg > 1100 && desired.dot(_fwd) > 0.8;
    B.guns = false;
  }

  // Archon Thale: skilled pursuer. Phase 2 (<= 50% hull): evasive rolls when shot from behind and
  // air-brake reversals to make a tailing attacker overshoot.
  _bArchon(e, dt, B, tgt, distT, dirT, think) {
    const fm = e.fm, ai = e.ai, d = ai.prof, desired = ai.desired;
    const maxSpeed = specOf(fm).maxSpeed || 220;
    const hullMax = specOf(fm).hullMax || 100;
    if (ai.phase === 1 && fm.health <= hullMax * 0.5) {
      ai.phase = 2; ai.dodgeCool = 0.5; ai.reversalCool = 1.5;
      this._emit('bossPhase', { fm, phase: 2 });
    }
    const recentlyHit = this.time - ai.hitTime < 0.8;
    const onSix = ai.threat && ai.threatDist < 900 && ai.threatAng < 25 * DEG && this._threatBehind(fm, ai, 60 * DEG);
    if (ai.phase >= 2) {
      if (recentlyHit && onSix && ai.dodgeCool <= 0) {
        B.dodge = ai.jinkSign; ai.jinkSign *= -1; ai.dodgeCool = 8.2; ai.stats.dodges = (ai.stats.dodges || 0) + 1;
      }
      if (think && onSix && ai.threatDist < 650 && ai.reversalCool <= 0 && ai.state !== 'reversal') {
        ai.state = 'reversal'; ai.stateTime = 0; ai.reversalCool = d.reversalCool || 7;
        ai.stats.reversals = (ai.stats.reversals || 0) + 1;
      }
    }
    if (ai.state === 'reversal') {
      if (ai.stateTime > 1.8) { ai.state = 'pursue'; ai.stateTime = 0; }
      else {
        desired.copy(_up).multiplyScalar(0.9).addScaledVector(_fwd, 0.1).normalize();
        B.pull = 1; B.brake = true; B.speed = maxSpeed * 0.3; B.guns = false;
        return;
      }
    }
    this._bFighter(e, dt, B, tgt, distT, dirT, think);
  }

  _aiGuns(e, dt, wantGuns, desired, distT, tgt, coneMul = 1) {
    const fm = e.fm, ai = e.ai;
    const d = ai.prof || this.diff, spec = specOf(fm);
    if (!(spec.laserRate > 0) || !(spec.laserDamage > 0)) return;
    const rate = (spec.laserRate || 8) * d.rateMul;
    const heatPerShot = 1 / (OVERHEAT_TIME * (spec.laserRate || 8));
    if (ai.overheatT > 0) {
      ai.overheatT -= dt;
      ai.heat = Math.max(0, ai.heat - COOL_RATE * dt);
    }
    ai.gunCool -= dt;
    if (ai.firing) {
      ai.burstTime += dt;
      if (ai.burstTime > d.burst) { ai.firing = false; ai.gunCool = d.burstCool * (0.7 + Math.random() * 0.6); }
    }
    let fired = 0;
    const canFire = ai.overheatT <= 0 && ai.heat < 0.92; // AI backs off just before overheating
    // wingmen: hold fire when the player is in the line of fire
    let blocked = false;
    if (wantGuns && e.team === 'blue' && this.player && this.player.alive) {
      _v6.subVectors(this.player.position, fm.position);
      const pd = _v6.length();
      fwdOf(fm, _v7);
      if (pd < distT && _v7.dot(_v6) / Math.max(pd, 1) > 0.995) blocked = true;
    }
    if (wantGuns && tgt && tgt.alive !== false && canFire && !blocked) {
      fwdOf(fm, _fwd);
      const solAng = Math.acos(clamp(_fwd.dot(desired), -1, 1));
      const cone = d.gunCone * coneMul;
      if (!ai.firing && ai.gunCool <= 0 && distT < d.gunRange && solAng < cone) {
        ai.firing = true;
        ai.burstTime = 0;
      }
      if (ai.firing && solAng < cone * 2.5 && distT < d.gunRange * 1.3) {
        ai.fireAccum += rate * dt;
        const n = Math.floor(ai.fireAccum);
        ai.fireAccum -= n;
        const dmg = (spec.laserDamage || 6) * d.enemyDmgMul;
        const owner = e.team === 'blue' ? 3 : 1;
        for (let i = 0; i < n; i++) {
          this._fireShipLaser(fm, owner, dmg, 0.002, (i / Math.max(n, 1)) * dt, false);
          ai.heat += heatPerShot;
          fired++;
          ai.stats.shots = (ai.stats.shots || 0) + 1;
          if (ai.heat >= 1) { ai.heat = 1; ai.overheatT = OVERHEAT_LOCK; ai.firing = false; break; }
        }
        if (fired) this._emit('enemyFire', { fm, pos: fm.position, team: e.team });
      } else {
        ai.fireAccum = 0;
      }
    } else {
      ai.firing = ai.firing && wantGuns && canFire;
      ai.fireAccum = 0;
    }
    if (fired) ai.coolDelay = COOL_DELAY;
    else if (ai.overheatT <= 0) {
      ai.coolDelay -= dt;
      if (ai.coolDelay <= 0) ai.heat = Math.max(0, ai.heat - COOL_RATE * dt);
    }
  }

  // Roll-and-pull controller. dir = desired world direction (unit).
  _steer(fm, ai, dir, pull, out, planet, dt) {
    // feed-forward: how fast the desired direction is swinging (rad/s), low-passed, as a
    // fraction of the ship's pitch rate. Removes the steady-state lag of a pure P controller
    // when tracking a turning target.
    let ffRaw = 0;
    if (dt > 0 && ai.prevDesired.lengthSq() > 0.5) {
      ffRaw = Math.acos(clamp(ai.prevDesired.dot(dir), -1, 1)) / dt / Math.max((specOf(fm).pitchRate || 40) * DEG, 0.1);
    }
    ai.prevDesired.copy(dir);
    if (!Number.isFinite(ffRaw)) ffRaw = 0;
    ai.turnFF += (clamp(ffRaw, 0, 1) - ai.turnFF) * clamp(dt / 0.3, 0, 1);
    rightOf(fm, _right);
    upOf(fm, _up);
    _q2.copy(fm.quaternion).invert();
    const l = _v3.copy(dir).applyQuaternion(_q2); // body frame: fwd -Z, up +Y, right +X
    const off = Math.acos(clamp(-l.z, -1, 1));
    const bank = Math.atan2(-_right.y, _up.y);
    // in space keep only a gentle "upright" preference; on planet a firmer one
    const level = planet ? 1.2 : 0.5;
    const damp = ai.rollRate * 0.12;
    let roll, pitch;
    if (off < 15 * DEG && l.y < 0) {
      // target slightly below the nose: small push instead of rolling inverted
      const err = -Math.atan2(l.x, -l.y);
      const w = clamp(off / (4 * DEG), 0, 1);
      roll = clamp(err * 2.0 * w, -1, 1) * 0.7 + clamp(-bank * level, -1, 1) * (1 - w) * 0.5;
      pitch = clamp(Math.atan2(l.y, -l.z) * 4, -0.45, 0);
      ai.pitchI *= 0.9;
    } else {
      const err = Math.atan2(l.x, l.y);
      const w = clamp(off / (3 * DEG), 0, 1);
      roll = clamp(err * 2.5, -1, 1) * w + clamp(-bank * level, -1, 1) * (1 - w) * 0.5;
      const ff = off < 20 * DEG ? ai.turnFF * clamp(Math.cos(err), 0, 1) : 0;
      // integral term removes the remaining tracking lag in sustained turns
      if (off < 12 * DEG) ai.pitchI = clamp(ai.pitchI + off * Math.cos(err) * dt * 8, -0.2, 0.6);
      else ai.pitchI *= 0.9;
      pitch = clamp(off * 5 + ff + ai.pitchI, 0, 1) * Math.max(0.12, Math.cos(err));
    }
    out.roll = clamp(roll - damp, -1, 1);
    out.pitch = clamp(pitch * pull, -1, 1);
    // fine horizontal aim with the rudder when the target is nearly on the nose
    out.yaw = off < 10 * DEG ? clamp(Math.atan2(l.x, -l.z) * 12, -1, 1) * pull : 0;
    if (!Number.isFinite(out.yaw)) out.yaw = 0;
    if (!Number.isFinite(out.roll)) out.roll = 0;
    if (!Number.isFinite(out.pitch)) out.pitch = 0;
  }

  dispose() {
    this.world.scene.remove(this.boltMesh);
    this.boltMesh.geometry.dispose();
    this.boltMesh.material.dispose();
    for (const e of this.enemies) this.world.removeAircraft(e.handle);
    for (const e of this.allies) this.world.removeAircraft(e.handle);
    this.enemies.length = 0;
    this.allies.length = 0;
    this.remotes.length = 0;
    for (const b of this.bolts) b.active = false;
  }
}

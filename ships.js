// ships.js — STARFALL starfighter data + arcade 6-DOF flight model (Agent A)
// Body frame: forward = -Z, up = +Y, right = +X. Units: m, s, kg.
// All ship designs, names and factions are original to STARFALL.
import * as THREE from 'three';

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
const MAX_SUBSTEP = 1 / 120;
const G0 = 9.81;

const BOOST_DRAIN = 1 / 4;      // full -> empty in ~4 s
const BOOST_RECHARGE = 1 / 6;   // empty -> full in ~6 s
const BOOST_RECHARGE_DELAY = 0.6;
const BOOST_REARM = 0.2;        // after running dry, energy needed before boost re-engages
const BOOST_TURN = 0.72;        // pitch/yaw authority while boosting
const BRAKE_TURN = 1.35;        // air brake: tighter pitch/yaw while held
const BRAKE_SPEED = 0.35;       // air brake: target speed fraction of maxSpeed
const TURN_BLEED = 0.25;        // hard pitch/yaw turns bleed forward speed (per rad/s of turn rate)
const DODGE_TIME = 0.55, DODGE_COOLDOWN = 8, DODGE_SLIDE = 85; // evasive roll
// Directional shields: damage multiplier by where the hit lands (front .. rear)
const SHIELD_FRONT = 0.35, SHIELD_REAR = 1.5;
const STALL_SPEED = 40;         // planet: below this the nose drops
const LIFT_SPEED = 60;          // planet: full lift at/above this

const ACCORD_LASER = 0x44ccff;
const THRONE_LASER = 0xff5533;

// ----------------------------------------------------------------------------
// Ship data. Rates in deg/s, speeds m/s, accel m/s^2.
// Arcade-fast handling (tuned up for keyboard: W/S pitch, A/D yaw, Q/E roll). Loop radius ~ 190–210 m;
// slower throttle => tighter turns, boost => wider turns.
// ----------------------------------------------------------------------------
export const SHIPS = {
  LANCER: {
    key: 'LANCER', name: 'AF-7 Lancer', faction: 'accord', team: 'blue', role: 'Balanced space-superiority fighter',
    description: 'The Accord workhorse. Forward-swept gull wings carry twin wing-root cannons. No standout strength, no glaring weakness — a forgiving all-rounder. WEAPON: alternating twin pulse lasers — reliable all-rounder.',
    modelType: 'lancer', length: 12, wingSpan: 10, mass: 9000,
    maxSpeed: 237, boostSpeed: 363, accel: 66, pitchRate: 66, rollRate: 180, yawRate: 56, agility: 0.8, response: 0.07,
    hullMax: 100, shieldMax: 70, shieldRegen: 9, shieldDelay: 3,
    laserName: 'Twin LC-9 pulse cannons', weaponType: 'twin', laserDamage: 9, laserRate: 7, laserSpeed: 820, laserCount: 2,
    laserOffsets: [[-1.7, -0.3, -3.6], [1.7, -0.3, -3.6]],
    laserColor: ACCORD_LASER, hasTurret: false,
  },
  KESTREL: {
    key: 'KESTREL', name: 'RX-3 Kestrel', faction: 'accord', team: 'blue', role: 'Fast interceptor',
    description: 'A slim needle hull with tiny canards and an oversized drive. Fastest Accord ship and razor-sharp in the turn, but its thin hull and light shield fold under sustained fire. WEAPON: needle lasers — very fast, thin, rapid-fire; low damage per hit.',
    modelType: 'kestrel', length: 10, wingSpan: 6.5, mass: 6000,
    maxSpeed: 286, boostSpeed: 440, accel: 90, pitchRate: 80, rollRate: 260, yawRate: 68, agility: 0.92, response: 0.05,
    hullMax: 100, shieldMax: 40, shieldRegen: 10, shieldDelay: 2.5,
    laserName: 'Needle rapid lasers', weaponType: 'needle', laserDamage: 4, laserRate: 15, laserSpeed: 1050, laserCount: 2,
    laserOffsets: [[-1.1, -0.2, -3.8], [1.1, -0.2, -3.8]],
    laserColor: ACCORD_LASER, hasTurret: false,
  },
  WARDEN: {
    key: 'WARDEN', name: 'GV-12 Warden', faction: 'accord', team: 'blue', role: 'Heavy two-seat gunship',
    description: 'Broad, flat armoured gunship with a dorsal turret for a second crewman. Slow and wide-turning, but its shield generator soaks punishment no fighter can match. WEAPON: heavy plasma — slow, huge bolts that hit hard. Plus a dorsal turret.',
    modelType: 'warden', length: 18, wingSpan: 15, mass: 18000,
    maxSpeed: 189, boostSpeed: 297, accel: 46, pitchRate: 48, rollRate: 110, yawRate: 41, agility: 0.6, response: 0.11,
    hullMax: 100, shieldMax: 120, shieldRegen: 8, shieldDelay: 4,
    laserName: 'HL-2 heavy plasma cannons', weaponType: 'heavy', laserDamage: 20, laserRate: 2.8, laserSpeed: 620, laserCount: 2,
    laserOffsets: [[-3.2, -0.5, -6.2], [3.2, -0.5, -6.2]],
    laserColor: ACCORD_LASER, hasTurret: true,
  },
  TALON: {
    key: 'TALON', name: 'Talon', faction: 'throne', team: 'red', role: 'Aggressive interceptor',
    description: 'A single crescent wing wrapped around a central spine, cannons at its forward-swept tips. Quick to roll and point, with a fast-cycling gun that rewards pressure. WEAPON: linked repeaters — both cannons fire together in punchy pairs.',
    modelType: 'talon', length: 11, wingSpan: 12, mass: 8000,
    maxSpeed: 251, boostSpeed: 380, accel: 72, pitchRate: 69, rollRate: 205, yawRate: 59, agility: 0.83, response: 0.065,
    hullMax: 100, shieldMax: 60, shieldRegen: 9, shieldDelay: 3,
    laserName: 'Linked crescent repeaters', weaponType: 'linked', laserDamage: 8, laserRate: 4, laserSpeed: 840, laserCount: 2,
    laserOffsets: [[-5.2, 0, -2.6], [5.2, 0, -2.6]],
    laserColor: THRONE_LASER, hasTurret: false,
  },
  BRUTE: {
    key: 'BRUTE', name: 'Brute', faction: 'throne', team: 'red', role: 'Armoured assault craft',
    description: 'A slab of armour pushed by four stubby engine pods, each with a slow, hard-hitting cannon. Sluggish to turn, but every bolt that lands hurts. WEAPON: scatter cannon — shotgun spread, devastating up close, useless at range.',
    modelType: 'brute', length: 16, wingSpan: 11, mass: 16000,
    maxSpeed: 198, boostSpeed: 314, accel: 50, pitchRate: 51, rollRate: 120, yawRate: 43, agility: 0.65, response: 0.1,
    hullMax: 100, shieldMax: 100, shieldRegen: 7, shieldDelay: 4,
    laserName: 'Quad scatter cannon', weaponType: 'scatter', laserDamage: 6, laserRate: 3, laserSpeed: 700, laserCount: 4,
    laserOffsets: [[-2.6, 0.9, -6.6], [2.6, -0.9, -6.6], [2.6, 0.9, -6.6], [-2.6, -0.9, -6.6]],
    laserColor: THRONE_LASER, hasTurret: false,
  },
  WRAITH: {
    key: 'WRAITH', name: 'Wraith', faction: 'throne', team: 'red', role: 'Stealth strike fighter',
    description: 'Angular, light-drinking hull with swept blade wings. Very fast with the quickest shield recovery and long-range lasers — but fragile if caught. WEAPON: blade lance — one blazing-fast long-range bolt that hits like a truck. Lead carefully.',
    modelType: 'wraith', length: 11, wingSpan: 9, mass: 6500,
    maxSpeed: 277, boostSpeed: 429, accel: 86, pitchRate: 77, rollRate: 240, yawRate: 65, agility: 0.92, response: 0.055,
    hullMax: 100, shieldMax: 45, shieldRegen: 12, shieldDelay: 2.5,
    laserName: 'Blade lance', weaponType: 'lance', laserDamage: 30, laserRate: 2, laserSpeed: 1500, laserCount: 2,
    laserOffsets: [[-3.1, -0.1, -1.8], [3.1, -0.1, -1.8]],
    laserColor: THRONE_LASER, hasTurret: false,
  },

  // ---- campaign-only NPC craft (npc:true — never offered in the ship picker) ----
  COURIER: {
    key: 'COURIER', name: 'Throne Cell Courier', faction: 'throne', team: 'red', role: 'Power-cell courier', npc: true,
    description: 'Stripped-down hauler with a glowing power cell slung under its keel. Fast and slippery, but unarmed and thin-skinned.',
    modelType: 'courier', length: 14, wingSpan: 8, mass: 7000,
    maxSpeed: 228, boostSpeed: 330, accel: 70, pitchRate: 52, rollRate: 160, yawRate: 46, agility: 0.82, response: 0.08,
    hullMax: 70, shieldMax: 30, shieldRegen: 6, shieldDelay: 4,
    laserName: 'none', weaponType: 'twin', laserDamage: 0, laserRate: 0, laserSpeed: 800, laserCount: 0,
    laserOffsets: [[0, 0, -7]], laserColor: THRONE_LASER, hasTurret: false,
  },
  ARCHON: {
    key: 'ARCHON', name: 'Thale\'s Ascendant', faction: 'throne', team: 'red', role: 'Ace command fighter', npc: true,
    description: 'A one-off Throne command fighter: twin crescent blades around an armoured spine, a crown of sensor fins and a reinforced shield core.',
    modelType: 'archon', length: 15, wingSpan: 14, mass: 11000,
    maxSpeed: 252, boostSpeed: 385, accel: 76, pitchRate: 68, rollRate: 210, yawRate: 58, agility: 0.85, response: 0.06,
    hullMax: 240, shieldMax: 130, shieldRegen: 8, shieldDelay: 4,
    laserName: 'Crown repeaters', weaponType: 'twin', laserDamage: 9, laserRate: 6, laserSpeed: 880, laserCount: 2,
    laserOffsets: [[-3.4, -0.2, -5.2], [3.4, -0.2, -5.2]], laserColor: THRONE_LASER, hasTurret: false,
  },
  DRONE: {
    key: 'DRONE', name: 'Thorn Drone', faction: 'throne', team: 'red', role: 'Escort drone', npc: true,
    description: 'Small pilotless escort launched from the Ascendant. Fragile, persistent, inaccurate.',
    modelType: 'drone', length: 7, wingSpan: 5, mass: 2500,
    maxSpeed: 240, boostSpeed: 340, accel: 80, pitchRate: 72, rollRate: 220, yawRate: 60, agility: 0.88, response: 0.06,
    hullMax: 35, shieldMax: 0, shieldRegen: 0, shieldDelay: 9,
    laserName: 'Needle gun', weaponType: 'needle', laserDamage: 3, laserRate: 8, laserSpeed: 900, laserCount: 1,
    laserOffsets: [[0, -0.2, -3.6]], laserColor: THRONE_LASER, hasTurret: false,
  },
};

export const MAPS = {
  space: {
    key: 'space', name: 'Deep Space',
    description: 'An asteroid field drifting around a derelict capital ship under a violet nebula. No gravity — momentum is yours to manage.',
    gravity: 0,
  },
  planet: {
    key: 'planet', name: 'Alien Planet',
    description: 'Rust and ochre canyons, teal seas and two moons in a purple-orange sky. Gravity pulls — keep your speed up or stall.',
    gravity: 9.0,
  },
};

// ----------------------------------------------------------------------------
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const num = (x, d = 0) => (typeof x === 'number' && isFinite(x) ? x : d);

const _f = new THREE.Vector3();
const _u = new THREE.Vector3();
const _r = new THREE.Vector3();
const _lat = new THREE.Vector3();
const _g = new THREE.Vector3();
const _vPrev = new THREE.Vector3();
const _w = new THREE.Vector3();
const _dq = new THREE.Quaternion();
const _ctl = { pitch: 0, roll: 0, yaw: 0 };

export class ShipModel {
  constructor(key, position, quaternion, env = {}) {
    const spec = SHIPS[key] || SHIPS.LANCER;
    this.spec = spec;
    this.key = spec.key;
    this.team = spec.team;
    this.map = env.map === 'planet' ? 'planet' : 'space';
    this.gravity = num(env.gravity, MAPS[this.map].gravity);
    this.groundHeightFn = env.groundHeightFn || (() => -Infinity);
    this.collideFn = env.collideFn || (() => false);

    this.position = position ? position.clone() : new THREE.Vector3(0, this.map === 'planet' ? 1500 : 0, 0);
    this.quaternion = quaternion ? quaternion.clone() : new THREE.Quaternion();
    this.velocity = new THREE.Vector3();

    this.throttle = 0.6;
    this.boost = false;
    this.boostEnergy = 1;
    this.health = spec.hullMax;
    this.shields = spec.shieldMax;
    this.alive = true;
    this.crashed = false;
    this.stalled = false;
    this.maxGLoad = 0;
    this.lastDamageTime = -1e9;   // sim time of last hit

    this._time = 0;
    this._rates = new THREE.Vector3(); // pitch, yaw, roll (rad/s, body)
    this._g = 0;
    this._aoa = 0;
    this._beta = 0;
    this._boostLock = false;
    this._boostIdle = 0;
    this._tumble = new THREE.Vector3();

    this.respawn(this.position, this.quaternion);
  }

  get radius() { return this.spec.length * 0.4; }

  // ------------------------------------------------------------------------
  update(dt, controls) {
    if (!(dt > 0)) return;
    dt = Math.min(dt, 0.1);
    const c = controls || {};
    if (typeof c.throttle === 'number' && isFinite(c.throttle)) this.throttle = clamp(c.throttle, 0, 1);
    _ctl.pitch = clamp(num(c.pitch), -1, 1);
    _ctl.roll = clamp(num(c.roll), -1, 1);
    _ctl.yaw = clamp(num(c.yaw), -1, 1);
    const wantBoost = !!c.boost;
    this.braking = !!c.brake && this.alive;
    // evasive roll (user-triggered, e.g. double-tap Q/E): barrel roll + sideways slide, 8 s cooldown
    if (c.dodge && this.alive && this.dodgeCooldown <= 0) {
      this._dodgeT = DODGE_TIME; this._dodgeDir = Math.sign(c.dodge);
      this.dodgeCooldown = DODGE_COOLDOWN;
      this._axes();
      this.velocity.addScaledVector(_r, this._dodgeDir * DODGE_SLIDE);
    }
    this.dodgeCooldown = Math.max(0, (this.dodgeCooldown || 0) - dt);

    if (this.crashed) { this.boost = false; return; }
    const n = Math.max(1, Math.ceil(dt / MAX_SUBSTEP - 1e-9));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      this._time += h;
      if (this.alive) {
        this._boostStep(h, wantBoost);
        this._step(h, _ctl);
        this._shieldStep(h);
      } else {
        this.boost = false;
        this._deadStep(h);
      }
      if (this._checkCollision()) break;
    }
    this._sanitize();
  }

  _boostStep(h, want) {
    if (this._boostLock && this.boostEnergy >= BOOST_REARM) this._boostLock = false;
    this.boost = want && !this._boostLock && this.boostEnergy > 0;
    if (this.boost) {
      this.boostEnergy -= BOOST_DRAIN * h;
      this._boostIdle = 0;
      if (this.boostEnergy <= 0) { this.boostEnergy = 0; this.boost = false; this._boostLock = true; }
    } else {
      this._boostIdle += h;
      if (this._boostIdle > BOOST_RECHARGE_DELAY) this.boostEnergy = Math.min(1, this.boostEnergy + BOOST_RECHARGE * h);
    }
  }

  _shieldStep(h) {
    const s = this.spec;
    if (this.shields < s.shieldMax && this._time - this.lastDamageTime >= s.shieldDelay) {
      this.shields = Math.min(s.shieldMax, this.shields + s.shieldRegen * h);
    }
  }

  _axes() {
    const q = this.quaternion;
    _f.set(0, 0, -1).applyQuaternion(q);
    _u.set(0, 1, 0).applyQuaternion(q);
    _r.set(1, 0, 0).applyQuaternion(q);
  }

  _step(h, c) {
    const s = this.spec;
    const v = this.velocity;
    const planet = this.map === 'planet' && this.gravity > 0;
    this._axes();

    const V = v.length();
    // planet: aerodynamic authority fades below lift speed
    let lift = 1;
    if (planet) lift = clamp((V - STALL_SPEED * 0.75) / (LIFT_SPEED - STALL_SPEED * 0.75), 0, 1);
    this.stalled = planet && V < STALL_SPEED;
    const auth = planet ? 0.35 + 0.65 * lift : 1;
    const boostTurn = (this.boost ? BOOST_TURN : 1) * (this.braking ? BRAKE_TURN : 1);

    // ---------------- rotation (rate command with first-order response) ----------------
    const tp = c.pitch * s.pitchRate * DEG * auth * boostTurn;
    const ty = c.yaw * s.yawRate * DEG * auth * boostTurn;
    let tr = c.roll * s.rollRate * DEG * auth;
    if (this._dodgeT > 0) { this._dodgeT -= h; tr = this._dodgeDir * (2 * Math.PI / DODGE_TIME) * 1.08; }
    const k = 1 - Math.exp(-h / s.response);
    const kStop = 1 - Math.exp(-h / (s.response * 0.35)); // rotation stops crisply when you let go (accuracy)
    const R = this._rates;
    const ease = (cur, tgt) => cur + (tgt - cur) * (Math.abs(tgt) < Math.abs(cur) ? kStop : k);
    R.x = ease(R.x, tp);
    R.y = ease(R.y, ty);
    R.z = ease(R.z, tr);

    // planet stall: nose weathervanes toward the velocity vector / falls toward the ground
    let wx = R.x, wy = R.y;
    if (planet && V < LIFT_SPEED) {
      const st = clamp((LIFT_SPEED - V) / (LIFT_SPEED - STALL_SPEED * 0.5), 0, 1);
      // desired direction: velocity blended with straight down
      _g.copy(v).addScaledVector(_lat.set(0, -1, 0), Math.max(STALL_SPEED - V, 0) * 0.8 + 5);
      if (_g.lengthSq() > 1e-6) {
        _g.normalize();
        const dU = _g.dot(_u), dR = _g.dot(_r), dF = _g.dot(_f);
        const kv = 1.4 * st;
        wx += kv * Math.atan2(dU, Math.max(dF, 0.05));   // pitch toward it
        wy += kv * Math.atan2(dR, Math.max(dF, 0.05));   // yaw toward it
      }
    }

    // body angular velocity: pitch-up about +X, yaw-right about -Y, roll-right about -Z
    _w.set(wx, -wy, -R.z);
    const wl = _w.length();
    if (wl > 1e-9) {
      _dq.setFromAxisAngle(_w.multiplyScalar(1 / wl), wl * h);
      this.quaternion.multiply(_dq).normalize();
    }
    this._axes();

    // ---------------- translation: flight assist ----------------
    _vPrev.copy(v);
    let vF = v.dot(_f);
    _lat.copy(v).addScaledVector(_f, -vF);

    // lateral (slide) velocity bleeds off — lower agility = more drift
    let kLat = 1.2 + 5.5 * s.agility;
    if (this.boost) kLat *= 0.75;
    if (planet) kLat *= 0.3 + 0.7 * lift;
    _lat.multiplyScalar(Math.exp(-kLat * h));
    // bled lateral momentum is partly redirected along the nose (keeps turns from feeling draggy)
    const latLost = Math.sqrt(Math.max(0, V * V - vF * vF)) - _lat.length();
    if (vF > 0) vF += latLost * 0.1;

    // forward speed toward target
    let target = this.boost ? s.boostSpeed : this.throttle * s.maxSpeed;
    if (this.braking && !this.boost) target = Math.min(target, s.maxSpeed * BRAKE_SPEED);
    if (planet) target += Math.max(0, -_f.y) * 80;     // diving trades altitude for speed
    const acc = s.accel * (this.boost ? 1.6 : 1);
    // braking needs airflow on the planet: at stall speed you can't hold yourself up, you fall
    const dec = s.accel * 0.9 * (this.braking ? 2.6 : 1) * (planet ? 0.05 + 0.95 * lift * lift : 1);
    const dv = target - vF;
    vF += dv > 0 ? Math.min(dv, acc * h) : Math.max(dv, -dec * h);
    // turning costs energy: sustained hard turns settle at ~65–75% of top speed

    v.copy(_f).multiplyScalar(vF).add(_lat);
    // turning costs energy: bleed total speed in proportion to pitch/yaw rate (sustained hard turns settle ~65–75%)
    const turnRate = Math.hypot(this._rates.x, this._rates.y);
    this.turnBleed = turnRate * TURN_BLEED;
    if (turnRate > 0.05) v.multiplyScalar(Math.max(0, 1 - this.turnBleed * h));

    // gravity + lift (planet)
    if (planet) {
      _g.set(0, -this.gravity, 0);
      const gF = _g.dot(_f);
      // lift cancels the component of gravity perpendicular to the nose (scaled by airspeed)
      _lat.copy(_g).addScaledVector(_f, -gF);
      _g.addScaledVector(_lat, -lift);
      // engines partially fight the along-nose component (climbs bleed some speed, dives gain some)
      _g.addScaledVector(_f, -gF * 0.5 * lift);
      v.addScaledVector(_g, h);
    }

    this.position.addScaledVector(v, h);

    // diagnostics
    _vPrev.subVectors(v, _vPrev).multiplyScalar(1 / h);       // acceleration
    const aLat = _vPrev.addScaledVector(_f, -_vPrev.dot(_f)).length();
    const gNow = aLat / G0;
    this._g += (gNow - this._g) * (1 - Math.exp(-h / 0.1));
    if (this._g > this.maxGLoad) this.maxGLoad = this._g;
    const Vn = Math.max(v.length(), 1e-3);
    if (Vn > 1) {
      this._aoa = Math.atan2(-v.dot(_u), v.dot(_f)) * RAD;
      this._beta = Math.asin(clamp(v.dot(_r) / Vn, -1, 1)) * RAD;
    } else { this._aoa = 0; this._beta = 0; }
  }

  _deadStep(h) {
    const v = this.velocity;
    if (this.map === 'planet') v.y -= this.gravity * h;
    v.multiplyScalar(Math.exp(-0.15 * h));
    this.position.addScaledVector(v, h);
    if (this._tumble.lengthSq() === 0) {
      this._tumble.set(Math.random() - 0.5, Math.random() - 0.5, (Math.random() - 0.5) * 4);
    }
    _w.copy(this._tumble);
    const wl = _w.length();
    if (wl > 1e-9) {
      _dq.setFromAxisAngle(_w.multiplyScalar(1 / wl), wl * h);
      this.quaternion.multiply(_dq).normalize();
    }
    this._g = 0;
  }

  _checkCollision() {
    const p = this.position;
    let hit = false;
    if (this.map === 'planet') {
      const gh = num(this.groundHeightFn(p.x, p.z), -Infinity);
      if (p.y < gh + 2) { p.y = gh + 2; hit = true; }
    }
    if (!hit && this.collideFn(p, this.spec.length * 0.4)) hit = true;
    if (!hit) return false;
    this.crashed = true;
    this.alive = false;
    this.health = 0;
    this.shields = 0;
    this.boost = false;
    this.velocity.set(0, 0, 0);
    this._rates.set(0, 0, 0);
    return true;
  }

  _sanitize() {
    const p = this.position, v = this.velocity, q = this.quaternion;
    if (!isFinite(q.x + q.y + q.z + q.w) || q.lengthSq() < 1e-6) q.set(0, 0, 0, 1);
    if (!isFinite(v.x + v.y + v.z)) v.set(0, 0, -this.spec.maxSpeed * 0.5).applyQuaternion(q);
    if (!isFinite(p.x + p.y + p.z)) p.set(0, this.map === 'planet' ? 1500 : 0, 0);
    if (!isFinite(this._rates.x + this._rates.y + this._rates.z)) this._rates.set(0, 0, 0);
    if (!isFinite(this._g)) this._g = 0;
  }

  // ------------------------------------------------------------------------
  // fromPos (optional): world position of the impact -> directional shields
  // (hits on the nose do SHIELD_FRONT x damage, hits from behind SHIELD_REAR x).
  damage(amount, fromPos) {
    const res = { shield: 0, hull: 0, mul: 1 };
    amount = num(amount);
    if (!this.alive || amount <= 0) return res;
    if (fromPos && isFinite(fromPos.x)) {
      this._axes();
      const dx = fromPos.x - this.position.x, dy = fromPos.y - this.position.y, dz = fromPos.z - this.position.z;
      const L = Math.hypot(dx, dy, dz);
      if (L > 1e-3) {
        const f = (dx * _f.x + dy * _f.y + dz * _f.z) / L;          // +1 nose, -1 tail
        const front = this.spec.frontMul ?? SHIELD_FRONT; // per-ship override (e.g. an ace's armoured nose)
        res.mul = SHIELD_REAR + (front - SHIELD_REAR) * (f + 1) / 2;
        amount *= res.mul;
        this.lastHitMul = res.mul;
      }
    }
    this.lastDamageTime = this._time;
    const s = Math.min(this.shields, amount);
    this.shields -= s;
    res.shield = s;
    const rest = amount - s;
    if (rest > 0) {
      const hh = Math.min(this.health, rest);
      this.health -= rest;
      res.hull = hh;
      if (this.health <= 0) {
        this.health = 0;
        this.alive = false;
        this.boost = false;
        this._tumble.set(0, 0, 0);
      }
    }
    return res;
  }

  respawn(position, quaternion) {
    const s = this.spec;
    if (position) this.position.copy(position);
    if (quaternion) this.quaternion.copy(quaternion).normalize();
    this.health = s.hullMax;
    this.shields = s.shieldMax;
    this.alive = true;
    this.crashed = false;
    this.stalled = false;
    this.boost = false;
    this.boostEnergy = 1;
    this._boostLock = false;
    this._boostIdle = 0;
    this.dodgeCooldown = 0; this._dodgeT = 0; this.braking = false;
    this.throttle = Math.max(this.throttle, 0.6);
    this._rates.set(0, 0, 0);
    this._tumble.set(0, 0, 0);
    this._g = 0; this._aoa = 0; this._beta = 0;
    this.maxGLoad = 0;
    this.lastDamageTime = -1e9;
    this.velocity.set(0, 0, -1).applyQuaternion(this.quaternion).multiplyScalar(s.maxSpeed * 0.6);
  }

  // ---------------- getters (same set as the old FlightModel) ----------------
  get forward() { return new THREE.Vector3(0, 0, -1).applyQuaternion(this.quaternion); }
  get up() { return new THREE.Vector3(0, 1, 0).applyQuaternion(this.quaternion); }
  get right() { return new THREE.Vector3(1, 0, 0).applyQuaternion(this.quaternion); }
  get speed() { return this.velocity.length(); }
  get mach() { return this.velocity.length() / 343; }
  get altitude() { return this.position.y; }
  get agl() {
    const gh = num(this.groundHeightFn(this.position.x, this.position.z), -Infinity);
    return gh === -Infinity ? Infinity : this.position.y - gh;
  }
  get aoa() { return this._aoa; }
  get sideslip() { return this._beta; }
  get gLoad() { return this._g; }
  get heading() {
    _f.set(0, 0, -1).applyQuaternion(this.quaternion);
    let hdg = Math.atan2(_f.x, -_f.z) * RAD;
    if (hdg < 0) hdg += 360;
    return hdg;
  }
  get pitchAngle() {
    _f.set(0, 0, -1).applyQuaternion(this.quaternion);
    return Math.asin(clamp(_f.y, -1, 1)) * RAD;
  }
  get rollAngle() {
    _u.set(0, 1, 0).applyQuaternion(this.quaternion);
    _r.set(1, 0, 0).applyQuaternion(this.quaternion);
    return Math.atan2(-_r.y, _u.y) * RAD;
  }
  get verticalSpeed() { return this.velocity.y; }
  // legacy aliases (old HUD / AI code)
  get afterburner() { return this.boost; }
  get fuel() { return this.boostEnergy; }
  get hullMax() { return this.spec.hullMax; }
  get shieldMax() { return this.spec.shieldMax; }
}

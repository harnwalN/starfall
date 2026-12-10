// STARFALL: GROUND ASSAULT — infantry soldier: class specs, procedural low-poly mesh, movement physics,
// third-person player controller / camera, and the network proxy (RemoteSoldier).
// Original designs only (Vanguard Accord: sand/olive armor + cyan visor band; Hollow Throne: dark angular
// gunmetal armor + red optic slits).
import * as THREE from 'three';
import { WEAPONS, SIGHTS, WeaponState, defaultLoadout, sanitizeLoadout, fovForZoom, GADGETS, CLASS_GADGET, THROWABLES } from './weapons.js';
import { LocalTiming, InterpTrack, ErrorSmoother, PoseHistory } from './netsync.js';

const DEG = Math.PI / 180;
const GRAVITY = 22;
const STEP_UP = 0.5;
const STEP_DOWN = 0.38;           // snap down small ledges/slopes while grounded
const STAND_EYE = 1.6, CROUCH_EYE = 1.1;
const STAND_HEAD = 1.65, CROUCH_HEAD = 1.15;
const STAND_SHOULDER = 1.42, CROUCH_DROP = 0.27;
const PITCH_LIMIT = 85 * DEG;
// v3 movement
export const MOVE = {
  ROLL_SPEED: 9.5, ROLL_TIME: 0.46, ROLL_CD: 1.6, LADDER_SPEED: 3.2, ZIP_MAX: 17, ZIP_ACCEL: 8, ZIP_HANG: 2.0,
  ACCEL: 44, ACCEL_REVERSE: 74, DECEL: 32, REVIVE_HP: 0.4,
};

const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const damp = (cur, target, rate, dt) => cur + (target - cur) * (1 - Math.exp(-rate * dt));
const wrapAngle = (a) => { a = (a + Math.PI) % (Math.PI * 2); if (a < 0) a += Math.PI * 2; return a - Math.PI; };

// ---------------------------------------------------------------------------------------------------------------
// Classes
// muzzle: weapon muzzle offset in the shoulder-pivot frame (pivot at the shoulder line, x right, -z forward),
// rotated by pitch (about X) then yaw (about Y). Mesh and muzzlePosition() share these numbers.
// ---------------------------------------------------------------------------------------------------------------
export const CLASSES = {
  TROOPER: {
    key: 'TROOPER', name: 'Trooper', description: 'Balanced line infantry. Carbine, burst rifle or scatter blaster; solid armor, good mobility.',
    hp: 100, walkSpeed: 4.6, sprintSpeed: 7.2, crouchSpeed: 2.2, jumpSpeed: 6.8, radius: 0.4, height: 1.8,
    bulk: 1.0, muzzle: [0.13, -0.09, -0.82], gadget: 'barrier',
    weapon: WEAPONS.carbine,
    jet: { cost: 0.5, up: 8.0, fwd: 4.2, regen: 0.3 },
  },
  HEAVY: {
    key: 'HEAVY', name: 'Heavy', description: 'Slow and tough. Rotary repeater, charge rifle or rocket launcher — the anti-armor class.',
    hp: 150, walkSpeed: 3.8, sprintSpeed: 5.8, crouchSpeed: 1.8, jumpSpeed: 6.0, radius: 0.4, height: 1.8,
    bulk: 1.22, muzzle: [0.17, -0.29, -0.9], gadget: 'ion',
    weapon: WEAPONS.rotary,
    jet: { cost: 0.8, up: 7.0, fwd: 3.0, regen: 0.22 },
  },
  SCOUT: {
    key: 'SCOUT', name: 'Scout', description: 'Fast and fragile. Marksman rifle, scoped long rifle or SMG. Big headshot bonus.',
    hp: 80, walkSpeed: 5.2, sprintSpeed: 8.2, crouchSpeed: 2.6, jumpSpeed: 7.4, radius: 0.4, height: 1.8,
    bulk: 0.9, muzzle: [0.13, -0.08, -1.16], gadget: 'grapple',
    weapon: WEAPONS.dmr,
    jet: { cost: 0.34, up: 9.4, fwd: 5.6, regen: 0.4 },
  },
  // Battlefield champion (earned with battle points, or fielded by the AI command). Melee only.
  HERO: {
    key: 'HERO', name: 'Hero', teamNames: { blue: 'Sentinel', red: 'Revenant' }, hero: true, melee: true, noRegen: true,
    description: 'Armored champion with an arc-blade. Combo swings, frontal guard, blink dash and shockwave slam.',
    hp: 600, walkSpeed: 5.5, sprintSpeed: 8.8, crouchSpeed: 2.6, jumpSpeed: 7.6, radius: 0.5, height: 1.98,
    bulk: 1.3, scale: 1.1, grenades: 0, camDist: 4.0, camSide: 0.95, camUp: 0.3, muzzle: [0.3, -0.2, -0.9],
    weapon: { name: 'Arc-Blade', damage: 75, headMul: 1, rate: 1 / 0.35, spread: 0, aimSpread: 0, boltSpeed: 0,
      range: 3.6, heatPerShot: 0, coolRate: 1, auto: true, zoom: 70, spinUp: 0, melee: true },
    jet: { cost: 0.5, up: 8.2, fwd: 5.0, regen: 0.3 },
  },
};

/** Hero tuning (shared by the sim in heroes.js and the mesh animation here). */
export const HERO = {
  SWING_T: 0.35, COMBO_RESET: 0.9, ARC_DEG: 100, REACH: 3.6, COMBO_DMG: [75, 75, 120],
  HIT_U0: 0.3, HIT_U1: 0.66,
  GUARD_ARC_DEG: 120, GUARD_TIME: 4, GUARD_REGEN_TIME: 3, GUARD_STUN: 1.5,
  DASH_DIST: 10, DASH_TIME: 0.18, DASH_DMG: 60, DASH_CD: 6, DASH_RADIUS: 1.1,
  SLAM_HOP: 3, SLAM_RADIUS: 6, SLAM_DMG: 90, SLAM_CD: 12,
  POINTS: 700,
};
/** "THRONE REVENANT" style title for a hero of a team. */
export function heroTitle(team) {
  return (team === 'red' ? 'THRONE ' : 'ACCORD ') + String(CLASSES.HERO.teamNames[team === 'red' ? 'red' : 'blue']).toUpperCase();
}

// ---------------------------------------------------------------------------------------------------------------
// Shared helpers for Soldier + RemoteSoldier (geometry queries)
// ---------------------------------------------------------------------------------------------------------------
const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _m = new THREE.Vector3();

function crouchAmount(s) { return s._crouchT !== undefined ? s._crouchT : (s.crouching ? 1 : 0); }

const sharedMethods = {
  eyePosition(out = new THREE.Vector3()) {
    const c = crouchAmount(this), k = this.spec.scale || 1;
    return out.set(this.position.x, this.position.y + (STAND_EYE + (CROUCH_EYE - STAND_EYE) * c) * k, this.position.z);
  },
  headPosition(out = new THREE.Vector3()) {
    const c = crouchAmount(this), k = this.spec.scale || 1;
    return out.set(this.position.x, this.position.y + (STAND_HEAD + (CROUCH_HEAD - STAND_HEAD) * c) * k, this.position.z);
  },
  /** Current hit-capsule height (1.8 standing, 1.25 crouched). */
  currentHeight() { return this.spec.height - 0.55 * crouchAmount(this); },
  /** Current weapon definition (WEAPONS entry; the hero's arc-blade spec for heroes). */
  wdef() {
    if (this.spec.melee) return this.spec.weapon;
    return WEAPONS[this.weaponKey] || this.spec.weapon;
  },
  aimDirection(out = new THREE.Vector3()) {
    const cp = Math.cos(this.pitch);
    return out.set(-Math.sin(this.yaw) * cp, Math.sin(this.pitch), -Math.cos(this.yaw) * cp);
  },
  muzzlePosition(out = new THREE.Vector3()) {
    const wd = this.spec.melee ? null : WEAPONS[this.weaponKey];
    const m = (wd && wd.muzzle) || this.spec.muzzle;
    _e.set(this.pitch, this.yaw, 0, 'YXZ');
    const k = this.spec.scale || 1;
    _m.set(m[0] * k, m[1] * k, m[2] * k).applyEuler(_e);
    const sh = (STAND_SHOULDER - CROUCH_DROP * crouchAmount(this)) * k;
    return out.set(this.position.x + _m.x, this.position.y + sh + _m.y, this.position.z + _m.z);
  },
};

// ---------------------------------------------------------------------------------------------------------------
// Mesh construction
// ---------------------------------------------------------------------------------------------------------------
const TEAM_STYLE = {
  blue: { // Vanguard Accord — sand / olive, rounded helmets, cyan visor band
    armor: 0xb39b6c, armor2: 0x6a7346, suit: 0x3c3b2d, dark: 0x22241e, metal: 0x4c4f50, accent: 0xd2bf8e,
    gun: 0x3a3d34, gun2: 0x5f654a, glow: 0x44ccff, metalness: 0.15, roughness: 0.78,
  },
  red: { // Hollow Throne — dark gunmetal, angular, red optic slits
    armor: 0x6a7079, armor2: 0x3f444c, suit: 0x26282d, dark: 0x16171a, metal: 0x8a9099, accent: 0x9a2a1e,
    gun: 0x24262b, gun2: 0x4a4f57, glow: 0xff3a1e, metalness: 0.35, roughness: 0.48,
  },
};

const _mat4 = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _eu = new THREE.Euler();
const _sc = new THREE.Vector3();
const _p = new THREE.Vector3();
const _UP = new THREE.Vector3(0, 1, 0);

/** Collects primitive geometries (with per-part colors) and merges them into one non-indexed BufferGeometry. */
class PartBuilder {
  constructor() { this.parts = []; }
  add(geo, color, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
    _eu.set(rx, ry, rz); _q.setFromEuler(_eu);
    _mat4.compose(_p.set(x, y, z), _q, _sc.set(sx, sy, sz));
    geo.applyMatrix4(_mat4);
    this.parts.push({ geo, color });
    return this;
  }
  box(w, h, d, x, y, z, c, rx, ry, rz) { return this.add(new THREE.BoxGeometry(w, h, d), c, x, y, z, rx, ry, rz); }
  cyl(rt, rb, h, seg, x, y, z, c, rx, ry, rz, sx = 1, sy = 1, sz = 1) {
    return this.add(new THREE.CylinderGeometry(rt, rb, h, seg), c, x, y, z, rx, ry, rz, sx, sy, sz);
  }
  sph(r, ws, hs, x, y, z, c, sx = 1, sy = 1, sz = 1, rx = 0, ry = 0, rz = 0) {
    return this.add(new THREE.SphereGeometry(r, ws, hs), c, x, y, z, rx, ry, rz, sx, sy, sz);
  }
  /** Limb segment: a box (or n-gon prism) from a to b with thickness tx/tz. */
  seg(a, b, tx, tz, c, sides = 0) {
    const dir = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const len = dir.length(); dir.normalize();
    const geo = sides ? new THREE.CylinderGeometry(tx, tz, len, sides) : new THREE.BoxGeometry(tx, len, tz);
    _q.setFromUnitVectors(_UP, dir);
    _mat4.compose(_p.set((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2), _q, _sc.set(1, 1, 1));
    geo.applyMatrix4(_mat4);
    this.parts.push({ geo, color: c });
    return this;
  }
  build() {
    let n = 0;
    const geos = this.parts.map((p) => { const g = p.geo.index ? p.geo.toNonIndexed() : p.geo; n += g.attributes.position.count; return g; });
    const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), col = new Float32Array(n * 3);
    let o = 0;
    const c = new THREE.Color();
    geos.forEach((g, i) => {
      const cnt = g.attributes.position.count;
      pos.set(g.attributes.position.array, o * 3);
      nor.set(g.attributes.normal.array, o * 3);
      c.set(this.parts[i].color ?? 0xffffff);
      for (let k = 0; k < cnt; k++) { col[(o + k) * 3] = c.r; col[(o + k) * 3 + 1] = c.g; col[(o + k) * 3 + 2] = c.b; }
      o += cnt;
      g.dispose(); if (g !== this.parts[i].geo) this.parts[i].geo.dispose();
    });
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    out.setAttribute('color', new THREE.BufferAttribute(col, 3));
    out.computeBoundingSphere();
    return out;
  }
}

const _matCache = {};
function teamMaterials(team) {
  if (_matCache[team]) return _matCache[team];
  const st = TEAM_STYLE[team] || TEAM_STYLE.blue;
  _matCache[team] = {
    armor: new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: st.roughness, metalness: st.metalness }),
    glow: new THREE.MeshBasicMaterial({ color: st.glow, toneMapped: false }),
  };
  return _matCache[team];
}

// Skeleton (standing, feet at y=0, facing -Z, +X right)
const HIP_Y = 0.93, THIGH_L = 0.44, SHIN_L = 0.49;
const TORSO_Y = 0.95, HEAD_Y = 0.62, ARMS_Y = STAND_SHOULDER - TORSO_Y; // arms pivot in torso space

// Hand / elbow poses per class (shoulder-pivot frame)
const POSES = {
  TROOPER: { rHand: [0.13, -0.19, -0.2], lHand: [0.12, -0.15, -0.5], rElbow: [0.27, -0.29, -0.01], lElbow: [-0.12, -0.3, -0.26] },
  SCOUT: { rHand: [0.13, -0.18, -0.2], lHand: [0.12, -0.14, -0.58], rElbow: [0.26, -0.28, -0.01], lElbow: [-0.1, -0.29, -0.3] },
  HEAVY: { rHand: [0.19, -0.37, -0.04], lHand: [0.13, -0.17, -0.42], rElbow: [0.33, -0.3, 0.09], lElbow: [-0.13, -0.3, -0.16] },
};

function buildParts(team, classKey) {
  const st = TEAM_STYLE[team] || TEAM_STYLE.blue;
  const spec = CLASSES[classKey] || CLASSES.TROOPER;
  const w = spec.bulk;               // width factor
  const lw = classKey === 'HEAVY' ? 1.18 : classKey === 'SCOUT' ? 0.9 : 1;
  const red = team === 'red';
  const heavy = classKey === 'HEAVY', scout = classKey === 'SCOUT';

  // ---------------- legs ----------------
  const thigh = new PartBuilder();
  thigh.box(0.13 * lw, 0.42, 0.15 * lw, 0, -0.21, 0, st.suit);
  thigh.box(0.14 * lw, 0.24, 0.05, 0, -0.2, -0.075 * lw, st.armor, -0.05);            // front thigh plate
  thigh.box(0.04, 0.2, 0.12 * lw, 0.07 * lw, -0.18, 0, st.armor2);                   // side plate
  if (heavy) thigh.box(0.17 * lw, 0.14, 0.18 * lw, 0, -0.06, 0, st.armor);           // hip guard
  if (scout) thigh.box(0.06, 0.08, 0.05, 0.075, -0.25, -0.02, st.dark);              // leg pouch

  const shin = new PartBuilder();
  shin.box(0.11 * lw, 0.38, 0.13 * lw, 0, -0.2, 0, st.suit);
  if (red) shin.add(new THREE.ConeGeometry(0.06 * lw, 0.12, 4), st.armor, 0, 0.0, -0.08, -1.9, Math.PI / 4, 0); // spiked knee
  else shin.box(0.12 * lw, 0.1, 0.07, 0, -0.01, -0.07, st.armor, 0.2);              // knee pad
  shin.box(0.12 * lw, 0.26, 0.05, 0, -0.21, -0.07 * lw, st.armor, 0.04);              // shin guard
  if (red) shin.box(0.025, 0.2, 0.052, 0, -0.21, -0.073 * lw, st.accent, 0.04);    // red shin stripe
  shin.box(0.14 * lw, 0.09, 0.26, 0, -0.445, -0.045, st.dark);                        // boot
  shin.box(0.13 * lw, 0.05, 0.1, 0, -0.38, -0.12, red ? st.armor2 : st.armor2);       // boot toe cap

  // ---------------- torso (incl. pelvis, pauldrons, backpack) ----------------
  const torso = new PartBuilder();
  torso.box(0.32 * w, 0.13, 0.21, 0, 0.02, 0, st.suit);                               // pelvis
  torso.box(0.34 * w, 0.05, 0.23, 0, 0.08, 0, st.dark);                               // belt
  torso.box(0.07, 0.07, 0.05, -0.1 * w, 0.06, -0.12, st.armor2);                      // belt pouches
  torso.box(0.07, 0.07, 0.05, 0.1 * w, 0.06, -0.12, st.armor2);
  torso.box(0.1, 0.13, 0.04, 0, -0.04, -0.11, st.armor2);                             // groin plate
  torso.box(0.28 * w, 0.2, 0.18, 0, 0.19, 0, st.suit);                                // abdomen
  torso.box(0.24 * w, 0.06, 0.05, 0, 0.17, -0.09, st.armor2);                          // ab plates
  torso.box(0.22 * w, 0.05, 0.05, 0, 0.23, -0.09, st.armor2);
  if (red) {
    // angular keeled chest
    torso.box(0.38 * w, 0.3, 0.22, 0, 0.4, 0, st.armor);
    torso.box(0.2 * w, 0.26, 0.08, -0.09 * w, 0.41, -0.1, st.armor2, 0.1, 0.45, 0);
    torso.box(0.2 * w, 0.26, 0.08, 0.09 * w, 0.41, -0.1, st.armor2, 0.1, -0.45, 0);
    torso.box(0.03, 0.22, 0.03, 0, 0.4, -0.155, st.accent);                            // red keel stripe
  } else {
    torso.box(0.38 * w, 0.29, 0.23, 0, 0.4, 0, st.armor);
    torso.box(0.33 * w, 0.2, 0.05, 0, 0.42, -0.12, st.accent, 0.12);                   // chest plate
    torso.box(0.12, 0.05, 0.03, -0.09 * w, 0.47, -0.15, st.armor2, 0.12);             // insignia bars
  }
  torso.cyl(0.075, 0.09, 0.08, 8, 0, 0.58, 0, st.dark);                               // neck seal
  // pauldrons
  for (const sx of [-1, 1]) {
    const px = sx * 0.25 * w;
    if (red) {
      torso.box(0.15 * w, 0.06, 0.2, px, 0.54, 0, st.armor, 0, 0, sx * -0.35);
      torso.add(new THREE.ConeGeometry(0.03, 0.12, 4), st.armor2, px + sx * 0.03, 0.62, 0, 0, Math.PI / 4, sx * -0.4);
      torso.box(0.15 * w, 0.015, 0.205, px, 0.575 - 0.02 * (sx > 0 ? 1 : 1), 0, st.accent, 0, 0, sx * -0.35); // red trim
      if (heavy) torso.box(0.17 * w, 0.05, 0.22, px + sx * 0.03, 0.49, 0, st.armor2, 0, 0, sx * -0.55);
    } else {
      torso.sph(0.1 * w, 8, 4, px, 0.5, 0, st.armor, 1.05, 0.75, 1.1);
      if (heavy) torso.sph(0.11 * w, 8, 4, px + sx * 0.02, 0.45, 0, st.armor2, 1.1, 0.7, 1.15);
    }
  }
  // backpack
  if (heavy) {
    torso.box(0.34 * w, 0.36, 0.14, 0, 0.36, 0.17, st.armor2);
    torso.cyl(0.11, 0.11, 0.36 * w, 10, 0, 0.3, 0.27, st.metal, 0, 0, Math.PI / 2);   // power drum
    torso.cyl(0.115, 0.115, 0.05, 10, 0.1 * w, 0.3, 0.27, st.dark, 0, 0, Math.PI / 2);
    torso.cyl(0.115, 0.115, 0.05, 10, -0.1 * w, 0.3, 0.27, st.dark, 0, 0, Math.PI / 2);
    torso.seg([0.18 * w, 0.24, 0.24], [0.26 * w, 0.06, 0.05], 0.025, 0.025, st.dark, 5); // feed cable
  } else if (scout) {
    torso.box(0.24 * w, 0.28, 0.1, 0, 0.38, 0.15, st.armor2);
    torso.box(0.1, 0.08, 0.06, -0.06, 0.24, 0.2, st.dark);
    torso.cyl(0.008, 0.012, 0.62, 4, 0.08, 0.78, 0.18, st.metal, -0.12);             // antenna
    torso.cyl(0.02, 0.02, 0.04, 6, 0.08, 0.5, 0.17, st.dark);                          // antenna base
  } else {
    torso.box(0.28 * w, 0.3, 0.12, 0, 0.38, 0.16, st.armor2);
    torso.cyl(0.04, 0.04, 0.26, 8, -0.08, 0.38, 0.24, st.metal);                      // coolant canisters
    torso.cyl(0.04, 0.04, 0.26, 8, 0.08, 0.38, 0.24, st.metal);
    torso.box(0.2, 0.04, 0.06, 0, 0.53, 0.2, st.dark);
  }
  const torsoGlow = new PartBuilder();
  if (scout) torsoGlow.sph(0.018, 6, 4, 0.08 + 0.037, 1.08, 0.255, 0);              // antenna tip light
  else if (heavy) { /* heavy: glow lives on the weapon only (keeps draw calls at 10) */ }
  else torsoGlow.box(0.05, 0.02, 0.02, 0, 0.53, 0.235, 0);

  // ---------------- head ----------------
  const head = new PartBuilder();
  const glow = new PartBuilder();
  if (red) {
    // tall faceted helm, forward jaw, swept crest
    head.cyl(0.1, 0.135, 0.22, 6, 0, 0.1, 0.0, st.armor, 0, Math.PI / 6, 0, 1, 1, 1.12);
    head.box(0.17, 0.08, 0.12, 0, 0.005, -0.07, st.armor2, 0.35);                     // jaw
    head.add(new THREE.ConeGeometry(0.07, 0.1, 4), st.armor2, 0, -0.01, -0.14, -Math.PI / 2 - 0.4, Math.PI / 4, 0, 1, 1, 0.6);
    head.box(0.2, 0.05, 0.06, 0, 0.1, -0.12, st.dark);                                // optic band
    head.box(0.018, 0.09 + (heavy ? 0.04 : 0), 0.24, 0, 0.23, 0.02, st.armor2, -0.25); // crest blade
    if (heavy) { head.box(0.03, 0.05, 0.14, 0.09, 0.2, 0.02, st.armor2, -0.3, 0, -0.5); head.box(0.03, 0.05, 0.14, -0.09, 0.2, 0.02, st.armor2, -0.3, 0, 0.5); }
    for (const sx of [-1, 1]) glow.box(0.055, 0.014, 0.02, sx * 0.045, 0.104, -0.153, 0, 0, 0, sx * -0.28);
    if (scout) { head.cyl(0.028, 0.028, 0.06, 6, 0.07, 0.11, -0.15, st.metal, Math.PI / 2); glow.cyl(0.02, 0.02, 0.01, 6, 0.07, 0.11, -0.182, 0, Math.PI / 2); }
  } else {
    // rounded helm with forward peak, horizontal wrap-around visor band, ear pods
    head.sph(0.135, 10, 7, 0, 0.1, 0.0, st.armor, 1, 0.95, 1.08);
    head.box(0.24, 0.02, 0.09, 0, 0.165, -0.13, st.armor2, 0.18);                    // peak
    head.box(0.19, 0.08, 0.07, 0, 0.015, -0.1, st.armor2, -0.2);                      // chin guard
    head.box(0.25, 0.055, 0.12, 0, 0.09, -0.08, st.dark);                             // visor frame
    for (const sx of [-1, 1]) head.cyl(0.045, 0.045, 0.05, 8, sx * 0.135, 0.07, 0.0, st.armor2, 0, 0, Math.PI / 2);
    glow.box(0.2, 0.026, 0.02, 0, 0.092, -0.142, 0);
    for (const sx of [-1, 1]) glow.box(0.06, 0.026, 0.02, sx * 0.11, 0.092, -0.115, 0, 0, sx * 0.7, 0);
    if (scout) {
      head.cyl(0.026, 0.03, 0.08, 6, -0.155, 0.1, -0.06, st.metal, Math.PI / 2);       // rangefinder
      head.box(0.02, 0.1, 0.02, -0.155, 0.05, -0.0, st.dark);
      glow.cyl(0.018, 0.018, 0.01, 6, -0.155, 0.1, -0.103, 0, Math.PI / 2);
    }
    if (heavy) head.box(0.27, 0.05, 0.2, 0, 0.19, 0.01, st.armor2);                   // reinforced crown
  }

  return {
    thigh: thigh.build(), shin: shin.build(), torso: torso.build(), torsoGlow: torsoGlow.build(),
    head: head.build(), headGlow: glow.build(), hipX: 0.11 * lw,
  };
}

// Hand / elbow poses per weapon pose (shoulder-pivot frame)
const POSE_HANDS = {
  rifle: POSES.TROOPER, long: POSES.SCOUT, heavy: POSES.HEAVY,
  pistol: { rHand: [0.07, -0.15, -0.44], lHand: [0.03, -0.17, -0.41], rElbow: [0.25, -0.24, -0.2], lElbow: [-0.13, -0.26, -0.24] },
};
function buildArmParts(team, classKey, pose) {
  const st = TEAM_STYLE[team] || TEAM_STYLE.blue;
  const spec = CLASSES[classKey] || CLASSES.TROOPER;
  const w = spec.bulk;
  const arms = new PartBuilder();
  const P = POSE_HANDS[pose] || POSE_HANDS.rifle;
  const rSh = [0.21 * w, 0, 0], lSh = [-0.21 * w, 0, 0];
  const at = 0.085 * Math.max(1, w * 0.95);
  arms.seg(rSh, P.rElbow, at, at, st.suit).seg(lSh, P.lElbow, at, at, st.suit);
  arms.seg(P.rElbow, P.rHand, at * 1.12, at * 1.12, st.armor2).seg(P.lElbow, P.lHand, at * 1.12, at * 1.12, st.armor2); // bracers
  arms.box(0.07, 0.08, 0.08, P.rHand[0], P.rHand[1], P.rHand[2], st.dark);
  arms.box(0.07, 0.07, 0.08, P.lHand[0], P.lHand[1], P.lHand[2], st.dark);
  return arms.build();
}

/** Original weapon models, built in the shoulder-pivot frame around the weapon's muzzle line. */
function buildGunParts(team, key) {
  const st = TEAM_STYLE[team] || TEAM_STYLE.blue;
  const def = WEAPONS[key] || WEAPONS.carbine;
  const g = new PartBuilder(), wg = new PartBuilder();
  const gx = def.muzzle[0], gy = def.muzzle[1];
  let barrels = null;
  switch (key) {
    case 'rotary': {
      g.box(0.15, 0.17, 0.42, gx, gy, -0.18, st.gun);
      g.box(0.12, 0.05, 0.36, gx, gy + 0.11, -0.2, st.gun2);
      g.box(0.05, 0.1, 0.06, gx + 0.01, gy - 0.12, -0.04, st.dark, 0.3);
      g.seg([gx - 0.02, gy + 0.09, -0.34], [gx - 0.03, gy + 0.14, -0.44], 0.03, 0.03, st.dark);
      g.box(0.05, 0.03, 0.18, gx - 0.03, gy + 0.15, -0.42, st.dark);
      g.cyl(0.1, 0.1, 0.05, 10, gx, gy, -0.42, st.gun2, Math.PI / 2);
      g.box(0.16, 0.1, 0.14, gx + 0.03, gy - 0.05, 0.1, st.metal);
      for (let i = 0; i < 4; i++) g.box(0.17, 0.012, 0.14, gx + 0.03, gy + 0.01 - i * 0.03, 0.1, st.dark);
      wg.box(0.02, 0.02, 0.26, gx - 0.078, gy + 0.03, -0.18, 0);
      barrels = new PartBuilder();
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        barrels.cyl(0.018, 0.018, 0.48, 5, Math.cos(a) * 0.055, Math.sin(a) * 0.055, -0.24, st.metal, Math.PI / 2);
      }
      barrels.cyl(0.075, 0.075, 0.03, 8, 0, 0, -0.42, st.dark, Math.PI / 2);
      barrels.cyl(0.075, 0.075, 0.03, 8, 0, 0, -0.1, st.dark, Math.PI / 2);
      barrels.cyl(0.02, 0.02, 0.5, 5, 0, 0, -0.24, st.dark, Math.PI / 2);
      break;
    }
    case 'dmr': {
      g.box(0.06, 0.09, 0.5, gx, gy, -0.25, st.gun);
      g.box(0.05, 0.12, 0.2, gx, gy - 0.03, 0.08, st.gun2);
      g.box(0.04, 0.1, 0.05, gx, gy - 0.09, -0.16, st.dark, 0.25);
      g.cyl(0.016, 0.02, 0.62, 6, gx, gy + 0.01, -0.82, st.metal, Math.PI / 2);
      g.cyl(0.03, 0.03, 0.08, 6, gx, gy + 0.01, -1.1, st.dark, Math.PI / 2);
      g.cyl(0.028, 0.028, 0.34, 8, gx, gy + 0.09, -0.25, st.dark, Math.PI / 2);
      g.cyl(0.04, 0.034, 0.06, 8, gx, gy + 0.09, -0.44, st.dark, Math.PI / 2);
      g.box(0.03, 0.04, 0.05, gx, gy + 0.05, -0.22, st.dark);
      g.box(0.02, 0.015, 0.3, gx - 0.025, gy - 0.05, -0.62, st.dark);
      g.box(0.02, 0.015, 0.3, gx + 0.025, gy - 0.05, -0.62, st.dark);
      wg.box(0.012, 0.02, 0.22, gx - 0.032, gy, -0.3, 0);
      wg.cyl(0.024, 0.024, 0.005, 8, gx, gy + 0.09, -0.473, 0, Math.PI / 2);
      break;
    }
    case 'sniper': {
      // long fluted barrel, skeleton stock, big objective scope, bolt handle, bipod
      g.box(0.065, 0.1, 0.46, gx, gy, -0.22, st.gun);
      g.box(0.04, 0.03, 0.24, gx, gy + 0.03, 0.12, st.gun2);            // stock top bar
      g.box(0.04, 0.03, 0.2, gx, gy - 0.08, 0.13, st.gun2, 0.15);        // stock lower bar
      g.box(0.045, 0.14, 0.04, gx, gy - 0.02, 0.24, st.dark);            // butt plate
      g.box(0.04, 0.11, 0.05, gx, gy - 0.1, -0.12, st.dark, 0.3);        // grip
      g.cyl(0.018, 0.022, 0.86, 6, gx, gy + 0.01, -0.86, st.metal, Math.PI / 2);
      for (let i = 0; i < 3; i++) g.cyl(0.03, 0.03, 0.02, 6, gx, gy + 0.01, -0.62 - i * 0.12, st.dark, Math.PI / 2);
      g.box(0.05, 0.035, 0.09, gx, gy + 0.01, -1.27, st.dark);          // flat muzzle brake
      g.cyl(0.032, 0.032, 0.42, 10, gx, gy + 0.105, -0.24, st.dark, Math.PI / 2);
      g.cyl(0.052, 0.036, 0.1, 10, gx, gy + 0.105, -0.5, st.dark, Math.PI / 2);
      g.cyl(0.04, 0.032, 0.06, 10, gx, gy + 0.105, -0.01, st.dark, Math.PI / 2);
      g.box(0.08, 0.02, 0.02, gx + 0.05, gy + 0.03, -0.06, st.metal);    // bolt handle
      g.sph(0.018, 6, 4, gx + 0.09, gy + 0.03, -0.06, st.dark);
      g.seg([gx - 0.02, gy - 0.05, -0.7], [gx - 0.07, gy - 0.22, -0.64], 0.016, 0.016, st.dark);
      g.seg([gx + 0.02, gy - 0.05, -0.7], [gx + 0.07, gy - 0.22, -0.64], 0.016, 0.016, st.dark);
      wg.cyl(0.044, 0.044, 0.006, 10, gx, gy + 0.105, -0.553, 0, Math.PI / 2);
      wg.box(0.01, 0.018, 0.2, gx - 0.035, gy, -0.26, 0);
      break;
    }
    case 'burst': {
      // chunky bullpup-style receiver, top carry rail, side vents, square 2x optic
      g.box(0.075, 0.13, 0.5, gx, gy - 0.01, -0.24, st.gun);
      g.box(0.06, 0.11, 0.14, gx, gy - 0.02, 0.07, st.gun2);
      g.box(0.045, 0.11, 0.05, gx, gy - 0.12, -0.3, st.dark, 0.25);
      g.box(0.05, 0.09, 0.07, gx, gy - 0.11, -0.12, st.gun2, -0.1);    // cell block behind grip
      g.cyl(0.026, 0.026, 0.3, 8, gx, gy + 0.01, -0.68, st.metal, Math.PI / 2);
      g.box(0.055, 0.06, 0.08, gx, gy + 0.01, -0.84, st.dark);
      for (let i = 0; i < 3; i++) g.box(0.08, 0.015, 0.05, gx, gy + 0.02 - i * 0.03, -0.42, st.dark);
      g.box(0.05, 0.05, 0.12, gx, gy + 0.085, -0.22, st.dark);          // optic box
      g.box(0.035, 0.02, 0.32, gx, gy + 0.06, -0.3, st.gun2);            // rail
      wg.box(0.04, 0.035, 0.005, gx, gy + 0.085, -0.282, 0);
      wg.box(0.012, 0.02, 0.18, gx + 0.04, gy, -0.24, 0);
      break;
    }
    case 'scatter': {
      // wide flat body with twin stacked emitters and a pump fore-grip
      g.box(0.1, 0.12, 0.42, gx, gy - 0.01, -0.22, st.gun);
      g.box(0.07, 0.12, 0.2, gx, gy - 0.03, 0.08, st.gun2);
      g.box(0.045, 0.11, 0.05, gx, gy - 0.12, -0.14, st.dark, 0.25);
      g.cyl(0.03, 0.03, 0.36, 8, gx - 0.025, gy + 0.02, -0.58, st.metal, Math.PI / 2);
      g.cyl(0.03, 0.03, 0.36, 8, gx + 0.025, gy + 0.02, -0.58, st.metal, Math.PI / 2);
      g.box(0.09, 0.06, 0.16, gx, gy - 0.05, -0.5, st.gun2);            // pump
      g.box(0.12, 0.08, 0.05, gx, gy + 0.01, -0.77, st.dark);            // muzzle block
      wg.box(0.1, 0.012, 0.005, gx, gy + 0.05, -0.795, 0);
      wg.box(0.012, 0.03, 0.2, gx - 0.052, gy, -0.2, 0);
      break;
    }
    case 'smg': {
      // compact body, vertical foregrip, open holo frame
      g.box(0.06, 0.1, 0.32, gx, gy, -0.2, st.gun);
      g.box(0.03, 0.03, 0.16, gx, gy - 0.02, 0.03, st.gun2);            // folding stock bar
      g.box(0.04, 0.1, 0.04, gx, gy - 0.1, -0.14, st.dark, 0.25);
      g.box(0.035, 0.15, 0.045, gx, gy - 0.12, -0.26, st.gun2, -0.15);  // long cell magazine
      g.box(0.035, 0.09, 0.035, gx, gy - 0.1, -0.38, st.dark);           // fore-grip
      g.cyl(0.024, 0.024, 0.14, 8, gx, gy + 0.01, -0.44, st.metal, Math.PI / 2);
      g.cyl(0.032, 0.028, 0.05, 6, gx, gy + 0.01, -0.53, st.dark, Math.PI / 2);
      g.box(0.05, 0.005, 0.05, gx, gy + 0.1, -0.2, st.dark);             // holo frame top
      g.box(0.005, 0.045, 0.05, gx - 0.025, gy + 0.075, -0.2, st.dark);
      g.box(0.005, 0.045, 0.05, gx + 0.025, gy + 0.075, -0.2, st.dark);
      wg.box(0.04, 0.04, 0.003, gx, gy + 0.075, -0.2, 0);
      break;
    }
    case 'charge': {
      // long rifle with stacked coil rings and a forked emitter tip
      g.box(0.07, 0.11, 0.48, gx, gy - 0.01, -0.25, st.gun);
      g.box(0.055, 0.1, 0.2, gx, gy - 0.03, 0.08, st.gun2);
      g.box(0.045, 0.11, 0.05, gx, gy - 0.11, -0.15, st.dark, 0.25);
      g.cyl(0.022, 0.022, 0.44, 8, gx, gy + 0.01, -0.68, st.metal, Math.PI / 2);
      for (let i = 0; i < 4; i++) g.cyl(0.05, 0.05, 0.03, 10, gx, gy + 0.01, -0.5 - i * 0.08, st.gun2, Math.PI / 2);
      g.box(0.015, 0.07, 0.09, gx - 0.025, gy + 0.01, -0.92, st.dark);
      g.box(0.015, 0.07, 0.09, gx + 0.025, gy + 0.01, -0.92, st.dark);
      g.box(0.04, 0.045, 0.12, gx, gy + 0.08, -0.24, st.dark);
      for (let i = 0; i < 4; i++) wg.cyl(0.053, 0.053, 0.008, 10, gx, gy + 0.01, -0.5 - i * 0.08, 0, Math.PI / 2);
      wg.box(0.012, 0.03, 0.06, gx, gy + 0.01, -0.93, 0);
      break;
    }
    case 'rocket': {
      // shoulder tube with blast cone, twin grips, side sight
      g.cyl(0.085, 0.085, 1.0, 10, gx, gy, -0.48, st.gun, Math.PI / 2);
      g.cyl(0.11, 0.085, 0.16, 10, gx, gy, 0.08, st.gun2, Math.PI / 2);  // rear blast cone
      g.cyl(0.095, 0.095, 0.06, 10, gx, gy, -0.96, st.dark, Math.PI / 2);
      g.box(0.04, 0.14, 0.05, gx, gy - 0.14, -0.22, st.dark, 0.2);
      g.box(0.04, 0.12, 0.05, gx, gy - 0.13, -0.5, st.dark);
      g.box(0.05, 0.07, 0.1, gx - 0.11, gy + 0.03, -0.42, st.dark);       // side sight
      for (let i = 0; i < 2; i++) g.cyl(0.092, 0.092, 0.03, 10, gx, gy, -0.3 - i * 0.32, st.gun2, Math.PI / 2);
      wg.box(0.04, 0.04, 0.004, gx - 0.11, gy + 0.03, -0.472, 0);
      wg.box(0.015, 0.015, 0.5, gx + 0.087, gy, -0.48, 0);
      break;
    }
    case 'pistol': {
      g.box(0.045, 0.065, 0.27, gx, gy, -0.53, st.gun);                 // slide
      g.box(0.04, 0.12, 0.055, gx, gy - 0.08, -0.45, st.dark, 0.28);    // grip
      g.box(0.035, 0.03, 0.12, gx, gy - 0.045, -0.55, st.gun2);         // frame
      g.cyl(0.018, 0.018, 0.04, 6, gx, gy + 0.005, -0.67, st.metal, Math.PI / 2);
      wg.box(0.008, 0.015, 0.16, gx - 0.024, gy + 0.005, -0.54, 0);
      break;
    }
    case 'autopistol': {
      g.box(0.04, 0.06, 0.24, gx, gy, -0.52, st.gun);
      g.box(0.038, 0.17, 0.05, gx, gy - 0.11, -0.45, st.dark, 0.25);    // extended cell
      g.cyl(0.02, 0.02, 0.07, 6, gx, gy + 0.005, -0.66, st.metal, Math.PI / 2);
      g.box(0.05, 0.02, 0.06, gx, gy + 0.04, -0.58, st.gun2);             // vent fin
      wg.box(0.042, 0.008, 0.12, gx, gy + 0.032, -0.5, 0);
      break;
    }
    default: { // carbine
      g.box(0.065, 0.11, 0.42, gx, gy, -0.25, st.gun);
      g.box(0.055, 0.1, 0.18, gx, gy - 0.02, 0.06, st.gun2);
      g.box(0.045, 0.11, 0.05, gx, gy - 0.1, -0.17, st.dark, 0.25);
      g.box(0.04, 0.12, 0.05, gx, gy - 0.1, -0.33, st.gun2, -0.1);
      g.cyl(0.028, 0.028, 0.3, 8, gx, gy + 0.01, -0.62, st.metal, Math.PI / 2);
      for (let i = 0; i < 4; i++) g.cyl(0.04, 0.04, 0.014, 8, gx, gy + 0.01, -0.52 - i * 0.05, st.dark, Math.PI / 2);
      g.cyl(0.035, 0.03, 0.05, 6, gx, gy + 0.01, -0.79, st.dark, Math.PI / 2);
      g.box(0.03, 0.04, 0.12, gx, gy + 0.08, -0.25, st.dark);
      wg.box(0.012, 0.025, 0.16, gx - 0.035, gy + 0.01, -0.27, 0);
      wg.box(0.02, 0.02, 0.003, gx, gy + 0.085, -0.31, 0);
    }
  }
  return { gun: g.build(), glow: wg.build(), barrels: barrels ? barrels.build() : null, barrelPos: [gx, gy, -0.42] };
}

const _geoCache = {};
function getParts(team, classKey) {
  const k = team + ':' + classKey;
  return _geoCache[k] || (_geoCache[k] = buildParts(team, classKey));
}
function getArms(team, classKey, pose) {
  const k = 'arms:' + team + ':' + classKey + ':' + pose;
  return _geoCache[k] || (_geoCache[k] = buildArmParts(team, classKey, pose));
}
function getGun(team, key) {
  const k = 'gun:' + team + ':' + key;
  return _geoCache[k] || (_geoCache[k] = buildGunParts(team, key));
}
/** Exported for vehicles.js / props.js: merged vertex-colored primitive builder. */
export { PartBuilder, TEAM_STYLE };

function mk(geo, mat, parent, shadow = true) {
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = shadow; mesh.receiveShadow = false;
  parent.add(mesh);
  return mesh;
}

/**
 * Builds an original low-poly armored soldier (feet at origin, facing -Z).
 * Returns { group, animate(soldier, dt), setVisible(b), setWeapon(key) }. ~10 draw calls per soldier (shared geometry/materials).
 * animate() also places the group at soldier.position / yaw (with a little visual smoothing for step-ups) and swaps the
 * weapon model when soldier.weaponKey changes.
 */
export function buildSoldierMesh(team, classKey) {
  if (!CLASSES[classKey]) classKey = 'TROOPER';
  if (team !== 'red') team = 'blue';
  if (classKey === 'HERO') return buildHeroMesh(team);
  const parts = getParts(team, classKey);
  const mats = teamMaterials(team);

  const group = new THREE.Group();
  group.name = 'soldier-' + team + '-' + classKey;
  const body = new THREE.Group(); group.add(body);            // death fall + crouch drop + bob
  const legs = new THREE.Group(); legs.position.y = HIP_Y; body.add(legs); // lower-body twist
  const mkLeg = (sx) => {
    const t = new THREE.Group(); t.position.set(sx * parts.hipX, 0, 0); legs.add(t);
    mk(parts.thigh, mats.armor, t);
    const s = new THREE.Group(); s.position.y = -THIGH_L; t.add(s);
    mk(parts.shin, mats.armor, s);
    return { t, s };
  };
  const L = mkLeg(-1), R = mkLeg(1);
  const torso = new THREE.Group(); torso.position.y = TORSO_Y; body.add(torso);
  mk(parts.torso, mats.armor, torso);
  if (parts.torsoGlow.attributes.position.count) mk(parts.torsoGlow, mats.glow, torso, false);
  const head = new THREE.Group(); head.position.y = HEAD_Y; torso.add(head);
  mk(parts.head, mats.armor, head);
  mk(parts.headGlow, mats.glow, head, false);
  const arms = new THREE.Group(); arms.position.y = ARMS_Y; torso.add(arms);
  const defKey = (CLASSES[classKey].weapon && CLASSES[classKey].weapon.key) || 'carbine';
  const armMesh = mk(getArms(team, classKey, WEAPONS[defKey].pose), mats.armor, arms);
  const gunPivot = new THREE.Group(); arms.add(gunPivot);
  const gunMesh = mk(getGun(team, defKey).gun, mats.armor, gunPivot);
  const gunGlow = mk(getGun(team, defKey).glow, mats.glow, gunPivot, false);
  const barrels = new THREE.Group(); gunPivot.add(barrels);
  const barrelMesh = mk(getGun(team, 'rotary').barrels, mats.armor, barrels);
  let curWeapon = null;
  function setWeapon(key) {
    if (!WEAPONS[key]) key = defKey;
    if (key === curWeapon) return;
    curWeapon = key;
    const def = WEAPONS[key];
    armMesh.geometry = getArms(team, classKey, def.pose);
    const gp = getGun(team, key);
    gunMesh.geometry = gp.gun; gunGlow.geometry = gp.glow;
    barrels.visible = !!gp.barrels;
    if (gp.barrels) { barrelMesh.geometry = gp.barrels; barrels.position.set(gp.barrelPos[0], gp.barrelPos[1], gp.barrelPos[2] + 0.02); }
  }
  setWeapon(defKey);

  const jets = makeJets(torso, classKey === 'HEAVY' ? 0.3 : 0.24, classKey === 'HEAVY' ? 0.3 : 0.36);

  const st = {
    crouch: 0, aim: 0, sprint: 0, air: 0, speed: 0, recoil: 0, flinch: 0, death: 0, deathDir: 1, deathRoll: 0,
    visY: null, legYaw: 0, spinAngle: 0, initialized: false, wasDead: false, jet: 0, tumble: 0, time: 0,
    swap: 0, reload: 0, slide: 0, roll: 0, rollT: 1, mantle: 0, fling: 0, ladder: 0, zip: 0, rollDir: 0,
  };

  function animate(s, dt) {
    dt = Math.min(Math.max(dt || 0, 0), 0.1);
    const a = s.anim || {};
    if (s.weaponKey && s.weaponKey !== curWeapon) setWeapon(s.weaponKey);
    // ---- placement ----
    if (st.visY === null || Math.abs(s.position.y - st.visY) > 0.7 || !st.initialized) st.visY = s.position.y;
    else st.visY = damp(st.visY, s.position.y, 18, dt);
    group.position.set(s.position.x, st.visY, s.position.z);
    group.rotation.y = s.yaw;
    st.initialized = true;

    const dead = a.dead || s.alive === false;
    if (dead && !st.wasDead) {
      st.death = 0;
      st.deathDir = a.deathDir || (Math.random() < 0.65 ? 1 : -1);
      st.deathRoll = (Math.random() - 0.5) * 0.6;
      st.fling = a.fling ? 1 : 0;
    }
    st.wasDead = dead;

    const k = 1 - Math.exp(-12 * dt);
    st.crouch += ((s.crouching ? 1 : 0) - st.crouch) * k;
    st.aim += ((a.aiming ? 1 : 0) - st.aim) * (1 - Math.exp(-16 * dt));
    st.sprint += ((s.sprinting || a.sprint ? 1 : 0) - st.sprint) * (1 - Math.exp(-8 * dt));
    st.air += ((s.grounded === false ? 1 : 0) - st.air) * (1 - Math.exp(-14 * dt));
    st.swap = damp(st.swap, a.swap > 0 ? 1 : 0, 22, dt);
    st.reload = damp(st.reload, a.reload ? 1 : 0, 10, dt);
    st.slide = damp(st.slide, a.slide ? 1 : 0, 14, dt);
    st.mantle = damp(st.mantle, a.mantle >= 0 ? 1 : 0, 16, dt);
    st.ladder = damp(st.ladder, a.ladder ? 1 : 0, 14, dt);
    st.zip = damp(st.zip, a.zip ? 1 : 0, 14, dt);
    if (a.roll > 0.9 && st.rollT >= 1) { st.rollT = 0; st.rollDir = a.rollDir || 0; }
    if (st.rollT < 1) st.rollT = Math.min(1, st.rollT + dt / 0.55);
    const speed = a.speed || 0;
    st.speed = damp(st.speed, speed, 10, dt);
    st.recoil = Math.max(st.recoil - dt * 9, a.recoil || 0, 0);
    st.flinch = Math.max(st.flinch - dt * 6, a.flinch || 0, 0);
    if (a.recoil) a._seen = true;

    // ---- locomotion ----
    const ph = a.phase || 0;
    const move = clamp(st.speed / 3, 0, 1) * (1 - st.slide);
    const run = clamp((st.speed - 4.5) / 3, 0, 1);
    let md = a.moveDir || 0, rev = 1;
    if (Math.abs(md) > Math.PI / 2 + 0.2) { md = md - Math.sign(md) * Math.PI; rev = -1; }
    const legYawT = move > 0.1 ? clamp(md, -1.0, 1.0) : 0;
    st.legYaw = damp(st.legYaw, legYawT, 10, dt);
    legs.rotation.y = st.legYaw;

    const amp = (0.5 + 0.35 * run) * move;
    const sL = Math.sin(ph) * rev, sR = Math.sin(ph + Math.PI) * rev;
    const kneeAmp = (0.7 + 0.6 * run) * move;
    let lT = sL * amp, rT = sR * amp;
    let lS = -(0.08 + Math.max(0, Math.cos(ph) * rev) * kneeAmp) * move;
    let rS = -(0.08 + Math.max(0, Math.cos(ph + Math.PI) * rev) * kneeAmp) * move;
    // crouch (staggered)
    const c = st.crouch * (1 - st.slide);
    lT = lT * (1 - c * 0.5) + 1.1 * c; lS = lS * (1 - c * 0.5) - 1.45 * c;
    rT = rT * (1 - c * 0.5) + 0.5 * c; rS = rS * (1 - c * 0.5) - 1.48 * c;
    // airborne tuck
    const ai = st.air * (1 - c) * (1 - st.mantle);
    lT = lT * (1 - ai) + 0.55 * ai; lS = lS * (1 - ai) - 0.95 * ai;
    rT = rT * (1 - ai) - 0.15 * ai; rS = rS * (1 - ai) - 0.55 * ai;
    // slide: lead leg forward, trailing leg tucked, body leaned back
    const sl = st.slide;
    lT = lT * (1 - sl) + 1.35 * sl; lS = lS * (1 - sl) - 0.15 * sl;
    rT = rT * (1 - sl) + 0.3 * sl; rS = rS * (1 - sl) - 1.6 * sl;
    // mantle: knees up
    const mt = st.mantle;
    lT = lT * (1 - mt) + 1.3 * mt; lS = lS * (1 - mt) - 1.5 * mt;
    rT = rT * (1 - mt) + 0.4 * mt; rS = rS * (1 - mt) - 0.9 * mt;
    // ladder: alternating climb; zipline: legs dangle
    const ld = st.ladder, zp = st.zip;
    if (ld > 0.01) {
      lT = lT * (1 - ld) + (0.95 + 0.45 * Math.sin(ph)) * ld; lS = lS * (1 - ld) - (1.15 + 0.45 * Math.max(0, Math.cos(ph))) * ld;
      rT = rT * (1 - ld) + (0.95 + 0.45 * Math.sin(ph + Math.PI)) * ld; rS = rS * (1 - ld) - (1.15 + 0.45 * Math.max(0, -Math.cos(ph))) * ld;
    }
    if (zp > 0.01) { lT = lT * (1 - zp) + 0.4 * zp; rT = rT * (1 - zp) + 0.1 * zp; lS = lS * (1 - zp) - 0.35 * zp; rS = rS * (1 - zp) - 0.6 * zp; }

    const bob = -Math.abs(Math.cos(ph)) * 0.035 * move * (1 + run) * (1 - ai);
    let bodyY = bob - CROUCH_DROP * c - 0.5 * sl;
    const lean = -(0.08 * move + 0.28 * st.sprint * move) * (1 - st.aim * 0.7) - 0.22 * c + 0.55 * sl - 0.35 * mt; // forward lean (negative x)

    // ---- upper body ----
    const pitch = s.pitch || 0;
    torso.rotation.set(lean - st.flinch * 0.15, -st.legYaw * 0.25 + Math.sin(ph) * 0.06 * move * (1 - st.aim), Math.sin(ph) * 0.03 * move);
    head.rotation.set(clamp(pitch * 0.55, -0.6, 0.6) - lean * 0.6, 0, 0);
    // weapon / arms: aim pose follows pitch exactly; sprint = low-ready swing; swap = arms dropped; reload = tilt
    const lowReady = Math.max(st.sprint * (1 - st.aim), st.mantle * 0.8);
    arms.rotation.x = pitch - lean - lowReady * 0.75 + st.recoil * 0.09 + Math.sin(ph * 2) * 0.03 * move * (1 - st.aim)
      - st.swap * 0.9 - st.reload * 0.35;
    arms.rotation.y = lowReady * 0.5 + Math.sin(ph) * 0.1 * lowReady + st.reload * 0.25;
    arms.rotation.z = lowReady * -0.25 - st.reload * 0.3;
    if (st.ladder > 0.01) { const ld = st.ladder; arms.rotation.x = arms.rotation.x * (1 - ld) + (1.75 + 0.22 * Math.sin(ph)) * ld; arms.rotation.y *= 1 - ld; arms.rotation.z *= 1 - ld; }
    arms.position.set(-0.03 * st.aim, ARMS_Y + 0.02 * st.aim, 0.07 * st.recoil);
    gunPivot.rotation.z = st.reload * Math.sin(st.time * 9) * 0.12;

    if (barrels.visible) {
      const spin = a.spin !== undefined ? a.spin : (a.firing ? 1 : 0);
      st.spinAngle += spin * 38 * dt;
      barrels.rotation.z = st.spinAngle;
    }

    // ---- death fall ----
    if (dead) {
      st.death = Math.min(1, st.death + dt / (st.fling ? 1.0 : 0.6));
      const t = st.death;
      const e = t < 1 ? 1 - Math.pow(1 - t, 3) : 1;
      const bounce = t > 0.75 ? Math.sin((t - 0.75) / 0.25 * Math.PI) * 0.04 : 0;
      const spinX = st.fling ? st.deathDir * Math.PI * 2 * e : 0;
      body.rotation.set(st.deathDir * (Math.PI / 2 - 0.08) * e - bounce * st.deathDir + spinX, 0, st.deathRoll * e * (st.fling ? 3 : 1));
      bodyY = bodyY * (1 - e) + 0.14 * e;
      lT = lT * (1 - e) + 0.25 * e; rT = rT * (1 - e) - 0.1 * e; lS = lS * (1 - e) - 0.4 * e; rS = rS * (1 - e) - 0.15 * e;
      if (st.fling) { lT += 0.8 * (1 - e); rT -= 0.9 * (1 - e); }
      arms.rotation.x = arms.rotation.x * (1 - e) + (st.deathDir > 0 ? -1.25 : 1.0) * e;
      arms.rotation.z = 0.4 * e;
      head.rotation.x = head.rotation.x * (1 - e) + 0.4 * st.deathDir * e;
      torso.rotation.x *= (1 - e);
      legs.rotation.y *= (1 - e);
    } else {
      st.death = 0;
      // landing roll: one forward somersault
      if (st.rollT < 1) {
        const r = st.rollT, e = r < 0.5 ? 2 * r * r : 1 - Math.pow(-2 * r + 2, 2) / 2;
        const rd = st.rollDir || 0;
        body.rotation.set(-Math.PI * 2 * e * Math.cos(rd), 0, Math.PI * 2 * e * Math.sin(rd));
        bodyY += -0.55 * Math.sin(Math.PI * r);
        body.position.z = 0;
        lT = lT * 0.3 + 1.4; rT = rT * 0.3 + 1.2; lS = -1.9; rS = -1.9;
      } else body.rotation.set(0, 0, 0);
    }
    // knockback tumble (airborne after an impulse): lean back, flail
    st.time += dt;
    st.tumble = damp(st.tumble, dead ? 0 : (a.tumble || 0), 10, dt);
    if (st.tumble > 0.01) {
      const tb = st.tumble;
      body.rotation.x += -0.9 * tb + Math.sin(st.time * 9) * 0.18 * tb;
      body.rotation.z += Math.sin(st.time * 6.3) * 0.15 * tb;
      arms.rotation.x += 1.1 * tb; arms.rotation.z += Math.sin(st.time * 11) * 0.3 * tb;
      lT += 0.6 * tb; rT -= 0.3 * tb; lS -= 0.5 * tb;
      bodyY += 0.25 * tb;
    }
    body.position.y = bodyY;
    L.t.rotation.x = lT; L.s.rotation.x = lS;
    R.t.rotation.x = rT; R.s.rotation.x = rS;
    L.t.rotation.z = -0.03 - 0.06 * c; R.t.rotation.z = 0.03 + 0.06 * c;
    st.jet = Math.max(dead ? 0 : (a.jet || 0), st.jet - dt * 3);
    jets.update(st.jet, st.time);
  }

  function setVisible(b) { group.visible = !!b; }
  return { group, animate, setVisible, setWeapon, classKey, team, dispose() {}, spawnGhost() {} };
}

// ---------------------------------------------------------------------------------------------------------------
// Jump-jet nozzles + flames (shared by every class). Flames only render while the jets fire.
// ---------------------------------------------------------------------------------------------------------------
let _flameGeo = null, _flameCoreGeo = null, _flameMat = null, _flameCoreMat = null;
function makeJets(torso, y, z) {
  if (!_flameGeo) {
    _flameGeo = new THREE.ConeGeometry(0.075, 0.6, 8, 1, true).rotateX(Math.PI).translate(0, -0.3, 0);
    _flameCoreGeo = new THREE.ConeGeometry(0.04, 0.34, 6, 1, true).rotateX(Math.PI).translate(0, -0.17, 0);
    _flameMat = new THREE.MeshBasicMaterial({ color: 0xff8a3a, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide, fog: false });
    _flameCoreMat = new THREE.MeshBasicMaterial({ color: 0xfff0c8, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide, fog: false });
  }
  const g = new THREE.Group();
  g.position.set(0, y, z);
  g.rotation.x = 0.25; // nozzles angled slightly back
  g.visible = false;
  const flames = [];
  for (const sx of [-1, 1]) {
    const f = new THREE.Group(); f.position.x = sx * 0.1;
    const o = new THREE.Mesh(_flameGeo, _flameMat), i = new THREE.Mesh(_flameCoreGeo, _flameCoreMat);
    o.castShadow = i.castShadow = false;
    f.add(o, i); g.add(f); flames.push(f);
  }
  torso.add(g);
  return {
    group: g,
    update(k, t) {
      g.visible = k > 0.03;
      if (!g.visible) return;
      for (let i = 0; i < flames.length; i++) {
        const fl = 0.8 + 0.2 * Math.sin(t * 57 + i * 2.1) + 0.1 * Math.sin(t * 91 + i);
        flames[i].scale.set(0.7 + 0.5 * k, (0.3 + 1.1 * k) * fl, 0.7 + 0.5 * k);
      }
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// HERO mesh: bulky champion armor, cape + shoulder fins, and a one-handed crescent ARC-BLADE (a wide curved energy
// cleaver held in a clamp emitter). Original designs: Accord "Sentinel" (sand/olive plate, crest ridge, cyan visor
// band), Throne "Revenant" (black-steel angular plate, swept horns, three red optic slits).
// ---------------------------------------------------------------------------------------------------------------
const HERO_STYLE = {
  blue: { armor: 0xc8b27f, armor2: 0x5c6a3a, suit: 0x2d3226, dark: 0x1a1c16, metal: 0x8d9288, trim: 0xe7d6a4,
    cape: 0x47705f, capeTrim: 0xc9a85a, glow: 0x44ccff, blade: 0x44ccff, metalness: 0.25, roughness: 0.6 },
  red: { armor: 0x4a4e56, armor2: 0x26282d, suit: 0x1a1b1f, dark: 0x0e0e11, metal: 0x9ba1ab, trim: 0x8c1c12,
    cape: 0x5a1712, capeTrim: 0x6e5f50, glow: 0xff3a1e, blade: 0xff5533, metalness: 0.45, roughness: 0.42 },
};
// Swing key poses for the right-arm/blade assembly (rotation order YXZ: [x raise, y sweep (+ = left), z roll]).
const HPOSE = {
  idle: [-0.78, -0.38, 0.12], run: [-1.02, -0.62, 0.22], guard: [0.3, 0.8, -0.35], air: [-0.3, -0.7, 0.3],
  swing: [
    { wind: [0.08, -1.55, 0.35], end: [-0.12, 1.4, -0.05], twist: 0.45 },   // 1: wide right-to-left sweep
    { wind: [0.2, 1.35, -0.25], end: [-0.32, -1.55, 0.35], twist: -0.45 },  // 2: backhand left-to-right
    { wind: [2.35, -0.15, 0.0], end: [-1.2, -0.12, 0.0], twist: 0.05 },     // 3: overhead cleave
  ],
};
const _heroCache = {};
let _hexTex = null;
function hexTexture() {
  if (_hexTex !== null) return _hexTex;
  if (typeof document === 'undefined') return (_hexTex = undefined);
  const cv = document.createElement('canvas'); cv.width = cv.height = 128;
  const c = cv.getContext('2d');
  c.fillStyle = 'rgba(255,255,255,0.10)'; c.fillRect(0, 0, 128, 128);
  c.strokeStyle = 'rgba(255,255,255,0.9)'; c.lineWidth = 2.2;
  const r = 16, h = r * Math.sqrt(3) / 2;
  for (let row = -1; row < 6; row++) for (let col = -1; col < 6; col++) {
    const cx = col * r * 1.5, cy = row * h * 2 + (col & 1 ? h : 0);
    c.beginPath();
    for (let k = 0; k <= 6; k++) { const a = k * Math.PI / 3; c[k ? 'lineTo' : 'moveTo'](cx + Math.cos(a) * r, cy + Math.sin(a) * r); }
    c.stroke();
  }
  const g = c.createLinearGradient(0, 0, 0, 128); g.addColorStop(0, 'rgba(255,255,255,0.5)'); g.addColorStop(0.5, 'rgba(255,255,255,0)'); g.addColorStop(1, 'rgba(255,255,255,0.5)');
  c.fillStyle = g; c.fillRect(0, 0, 128, 128);
  _hexTex = new THREE.CanvasTexture(cv);
  _hexTex.wrapS = _hexTex.wrapT = THREE.RepeatWrapping; _hexTex.repeat.set(3, 2);
  return _hexTex;
}

/** Crescent cleaver blade: shape in (u forward, v up), extruded thin; u -> -Z, v -> +Y, depth -> X. */
function crescentGeometry() {
  const s = new THREE.Shape();
  s.moveTo(0, 0.07);
  s.quadraticCurveTo(0.5, 0.46, 1.14, 0.42);          // spine sweeps up to the tip
  s.quadraticCurveTo(0.86, 0.16, 0.5, 0.02);          // inner cutting edge (concave)
  s.quadraticCurveTo(0.2, -0.08, 0.04, -0.17);
  s.quadraticCurveTo(-0.03, -0.05, 0, 0.07);
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.022, bevelEnabled: true, bevelThickness: 0.008, bevelSize: 0.012, bevelSegments: 1, curveSegments: 10 });
  g.translate(0, 0, -0.011);
  g.applyMatrix4(new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 1, 0), new THREE.Vector3(1, 0, 0)));
  return g;
}

function buildHeroParts(team) {
  const st = HERO_STYLE[team];
  const red = team === 'red';
  // legs
  const thigh = new PartBuilder();
  thigh.box(0.16, 0.42, 0.18, 0, -0.21, 0, st.suit);
  thigh.box(0.19, 0.28, 0.06, 0, -0.19, -0.095, st.armor, -0.06);
  thigh.box(0.05, 0.3, 0.16, 0.09, -0.17, 0, st.armor2);
  thigh.box(0.2, 0.12, 0.2, 0, -0.04, 0, st.armor);
  const shin = new PartBuilder();
  shin.box(0.14, 0.38, 0.16, 0, -0.2, 0, st.suit);
  shin.box(0.17, 0.3, 0.07, 0, -0.22, -0.085, st.armor, 0.04);
  if (red) shin.add(new THREE.ConeGeometry(0.07, 0.16, 4), st.armor2, 0, 0.01, -0.1, -1.9, Math.PI / 4, 0);
  else shin.sph(0.08, 8, 5, 0, -0.01, -0.07, st.armor2, 1.1, 0.8, 0.9);
  shin.box(0.03, 0.22, 0.075, 0, -0.22, -0.09, st.trim, 0.04);
  shin.box(0.18, 0.11, 0.31, 0, -0.44, -0.05, st.dark);
  shin.box(0.17, 0.06, 0.12, 0, -0.38, -0.14, st.armor2);
  // torso
  const torso = new PartBuilder();
  torso.box(0.42, 0.14, 0.25, 0, 0.02, 0, st.suit);
  torso.box(0.45, 0.06, 0.27, 0, 0.09, 0, st.dark);
  for (const sx of [-1, 1]) torso.box(0.17, 0.24, 0.05, sx * 0.12, -0.08, -0.14, st.armor2, -0.15, 0, sx * 0.08); // tassets
  torso.box(0.15, 0.2, 0.05, 0, -0.06, -0.145, st.armor, -0.1);
  torso.box(0.36, 0.22, 0.23, 0, 0.21, 0, st.suit);
  if (red) {
    torso.box(0.52, 0.34, 0.29, 0, 0.42, 0, st.armor);
    torso.box(0.27, 0.3, 0.09, -0.12, 0.43, -0.13, st.armor2, 0.12, 0.5, 0);
    torso.box(0.27, 0.3, 0.09, 0.12, 0.43, -0.13, st.armor2, 0.12, -0.5, 0);
    torso.box(0.035, 0.28, 0.035, 0, 0.42, -0.2, st.trim);
  } else {
    torso.box(0.52, 0.33, 0.29, 0, 0.42, 0, st.armor);
    torso.box(0.44, 0.24, 0.06, 0, 0.44, -0.15, st.trim, 0.12);
    torso.box(0.3, 0.06, 0.05, 0, 0.27, -0.13, st.armor2);
  }
  torso.cyl(0.13, 0.17, 0.12, 10, 0, 0.6, 0, st.armor2);                          // gorget
  for (const sx of [-1, 1]) {
    const px = sx * 0.36;
    if (red) {
      torso.box(0.24, 0.08, 0.3, px, 0.56, 0, st.armor, 0, 0, sx * -0.4);
      torso.box(0.22, 0.06, 0.28, px + sx * 0.03, 0.49, 0, st.armor2, 0, 0, sx * -0.6);
      torso.box(0.025, 0.16, 0.46, px + sx * 0.04, 0.68, 0.1, st.armor2, -0.55, 0, sx * -0.2); // swept fin
      torso.box(0.02, 0.1, 0.4, px + sx * 0.08, 0.64, 0.12, st.trim, -0.55, 0, sx * -0.35);
    } else {
      torso.sph(0.17, 10, 6, px, 0.53, 0, st.armor, 1.15, 0.8, 1.2);
      torso.sph(0.16, 10, 5, px + sx * 0.03, 0.46, 0, st.armor2, 1.15, 0.6, 1.2);
      torso.box(0.03, 0.26, 0.26, px + sx * 0.08, 0.7, 0.02, st.trim, 0, 0, sx * -0.22);       // upright fin
      torso.box(0.02, 0.18, 0.18, px + sx * 0.12, 0.66, 0.02, st.armor2, 0, 0, sx * -0.3);
    }
  }
  torso.box(0.32, 0.36, 0.14, 0, 0.38, 0.19, st.armor2);                         // power spine / jet pack
  torso.cyl(0.05, 0.05, 0.3, 8, -0.1, 0.36, 0.27, st.metal);
  torso.cyl(0.05, 0.05, 0.3, 8, 0.1, 0.36, 0.27, st.metal);
  const torsoGlow = new PartBuilder();
  torsoGlow.cyl(0.05, 0.05, 0.02, 10, 0, 0.44, red ? -0.205 : -0.19, 0, Math.PI / 2 - (red ? 0 : 0.12)); // chest core
  torsoGlow.box(0.03, 0.24, 0.012, 0, 0.4, 0.265, 0);
  // head
  const head = new PartBuilder(), hglow = new PartBuilder();
  if (red) {
    head.cyl(0.115, 0.15, 0.27, 6, 0, 0.11, 0, st.armor, 0, Math.PI / 6, 0, 1, 1, 1.15);
    head.box(0.19, 0.09, 0.13, 0, 0.0, -0.075, st.armor2, 0.35);
    head.box(0.22, 0.06, 0.06, 0, 0.11, -0.13, st.dark);
    for (const sx of [-1, 1]) head.add(new THREE.ConeGeometry(0.035, 0.34, 5), st.armor2, sx * 0.11, 0.26, 0.09, -1.05, 0, sx * -0.35);
    for (const x of [-0.055, 0, 0.055]) hglow.box(0.016, 0.045, 0.02, x, 0.115, -0.163, 0);
  } else {
    head.sph(0.15, 12, 8, 0, 0.11, 0, st.armor, 1, 0.98, 1.1);
    head.box(0.26, 0.03, 0.1, 0, 0.18, -0.14, st.armor2, 0.2);
    head.box(0.2, 0.09, 0.08, 0, 0.0, -0.11, st.armor2, -0.2);
    head.box(0.27, 0.06, 0.12, 0, 0.1, -0.09, st.dark);
    head.box(0.03, 0.13, 0.34, 0, 0.25, 0.01, st.trim, -0.1);                      // crest ridge
    for (const sx of [-1, 1]) head.box(0.04, 0.12, 0.12, sx * 0.145, 0.04, -0.04, st.armor2);
    hglow.box(0.23, 0.026, 0.02, 0, 0.1, -0.155, 0);
  }
  // cape (two segments for a cheap sway)
  const cape1 = new PartBuilder(), cape2 = new PartBuilder();
  cape1.box(0.5, 0.5, 0.025, 0, -0.25, 0, st.cape);
  cape2.box(0.54, 0.42, 0.025, 0, -0.21, 0, st.cape);
  cape2.box(0.54, 0.05, 0.03, 0, -0.41, 0, st.capeTrim);
  if (red) { cape2.box(0.17, 0.12, 0.025, -0.185, -0.46, 0, st.cape); cape2.box(0.17, 0.12, 0.025, 0.185, -0.46, 0, st.cape); } // tattered tails
  // right arm + blade assembly ("ready" pose: arm reaching forward, blade straight ahead)
  const rArm = new PartBuilder();
  rArm.seg([0, 0, 0], [0.03, -0.2, -0.2], 0.13, 0.13, st.suit);
  rArm.seg([0.03, -0.2, -0.2], [0.0, -0.19, -0.48], 0.14, 0.14, st.armor2);
  rArm.box(0.16, 0.1, 0.2, 0.0, -0.17, -0.36, st.armor);                        // gauntlet
  rArm.box(0.09, 0.1, 0.1, 0, -0.19, -0.53, st.dark);                            // fist
  rArm.box(0.045, 0.05, 0.2, 0, -0.19, -0.56, st.dark);                          // grip
  rArm.box(0.06, 0.24, 0.05, 0, -0.18, -0.67, st.metal);                          // emitter clamp spine
  rArm.box(0.06, 0.04, 0.12, 0, -0.06, -0.72, st.metal);                          // upper clamp prong
  rArm.box(0.06, 0.04, 0.12, 0, -0.3, -0.72, st.metal);                           // lower clamp prong
  rArm.box(0.05, 0.05, 0.06, 0, -0.18, -0.46, st.trim);                           // pommel ring
  const lArm = new PartBuilder();
  lArm.seg([0, 0, 0], [-0.03, -0.27, -0.03], 0.13, 0.13, st.suit);
  lArm.seg([-0.03, -0.27, -0.03], [0.0, -0.5, -0.14], 0.14, 0.14, st.armor2);
  lArm.box(0.07, 0.26, 0.17, -0.06, -0.4, -0.09, st.armor, 0.35);                 // forearm guard plate
  lArm.box(0.09, 0.1, 0.1, 0.0, -0.55, -0.17, st.dark);
  const bladeCore = crescentGeometry();
  const bladeHalo = crescentGeometry();
  bladeHalo.scale(1.6, 1.12, 1.06);
  return {
    thigh: thigh.build(), shin: shin.build(), torso: torso.build(), torsoGlow: torsoGlow.build(), head: head.build(), headGlow: hglow.build(),
    cape1: cape1.build(), cape2: cape2.build(), rArm: rArm.build(), lArm: lArm.build(), bladeCore, bladeHalo,
  };
}

function heroMaterials(team) {
  const k = 'hero:' + team;
  if (_heroCache[k]) return _heroCache[k];
  const st = HERO_STYLE[team];
  const core = new THREE.Color(st.blade).lerp(new THREE.Color(0xffffff), 0.55);
  const m = {
    armor: new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: st.roughness, metalness: st.metalness }),
    glow: new THREE.MeshBasicMaterial({ color: st.glow, toneMapped: false }),
    bladeCore: new THREE.MeshBasicMaterial({ color: core, toneMapped: false, side: THREE.DoubleSide }),
    bladeHalo: new THREE.MeshBasicMaterial({ color: st.blade, transparent: true, opacity: 0.42, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide }),
    trail: new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide, fog: false }),
  };
  _heroCache[k] = m;
  return m;
}

const TRAIL_N = 16, TRAIL_LIFE = 0.2;
const _hv1 = new THREE.Vector3(), _hv2 = new THREE.Vector3(), _hInv = new THREE.Matrix4();

function buildHeroMesh(team) {
  const k = 'parts:' + team;
  const parts = _heroCache[k] || (_heroCache[k] = buildHeroParts(team));
  const mats = heroMaterials(team);
  const style = HERO_STYLE[team];
  const SCALE = CLASSES.HERO.scale;

  const group = new THREE.Group();
  group.name = 'hero-' + team;
  const scaler = new THREE.Group(); scaler.scale.setScalar(SCALE); group.add(scaler);
  const body = new THREE.Group(); scaler.add(body);
  const legs = new THREE.Group(); legs.position.y = HIP_Y; body.add(legs);
  const mkLeg = (sx) => {
    const t = new THREE.Group(); t.position.set(sx * 0.14, 0, 0); legs.add(t);
    mk(parts.thigh, mats.armor, t);
    const s = new THREE.Group(); s.position.y = -THIGH_L; t.add(s);
    mk(parts.shin, mats.armor, s);
    return { t, s };
  };
  const L = mkLeg(-1), R = mkLeg(1);
  const torso = new THREE.Group(); torso.position.y = TORSO_Y; body.add(torso);
  mk(parts.torso, mats.armor, torso);
  mk(parts.torsoGlow, mats.glow, torso, false);
  const head = new THREE.Group(); head.position.y = HEAD_Y + 0.02; torso.add(head);
  mk(parts.head, mats.armor, head);
  mk(parts.headGlow, mats.glow, head, false);
  const cape1 = new THREE.Group(); cape1.position.set(0, 0.56, 0.27); torso.add(cape1);
  mk(parts.cape1, mats.armor, cape1);
  const cape2 = new THREE.Group(); cape2.position.y = -0.49; cape1.add(cape2);
  mk(parts.cape2, mats.armor, cape2);
  const rArm = new THREE.Group(); rArm.rotation.order = 'YXZ'; rArm.position.set(0.34, ARMS_Y, -0.02); torso.add(rArm);
  mk(parts.rArm, mats.armor, rArm);
  const blade = new THREE.Group(); blade.position.set(0, -0.18, -0.7); rArm.add(blade);
  const bc = mk(parts.bladeCore, mats.bladeCore, blade, false);
  const bh = mk(parts.bladeHalo, mats.bladeHalo, blade, false); bh.position.set(0, -0.01, 0.04);
  bh.renderOrder = 6;
  const markBase = new THREE.Object3D(); markBase.position.set(0, 0.0, -0.2); blade.add(markBase);
  const markTip = new THREE.Object3D(); markTip.position.set(0, 0.36, -1.08); blade.add(markTip);
  const lArm = new THREE.Group(); lArm.rotation.order = 'YXZ'; lArm.position.set(-0.34, ARMS_Y, -0.02); torso.add(lArm);
  mk(parts.lArm, mats.armor, lArm);
  const jets = makeJets(torso, 0.3, 0.34);
  void bc;

  // guard barrier (frontal 120° arc), shimmer shell — children of the (unscaled) group
  const bTex = hexTexture();
  const barrierMat = new THREE.MeshBasicMaterial({ color: style.blade, map: bTex || null, transparent: true, opacity: 0.0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide, fog: false });
  const arc = (CLASSES.HERO && HERO.GUARD_ARC_DEG || 120) * DEG;
  const barrier = new THREE.Mesh(new THREE.CylinderGeometry(1.05, 1.05, 2.15, 20, 1, true, Math.PI - arc / 2, arc), barrierMat);
  barrier.position.y = 1.08; barrier.visible = false; barrier.renderOrder = 6;
  group.add(barrier);
  const shellMat = new THREE.MeshBasicMaterial({ color: style.blade, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide, fog: false, map: bTex || null });
  const shell = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 0.85, 2.6, 22, 1, true), shellMat);
  shell.position.y = 1.2; shell.visible = false; shell.renderOrder = 6;
  group.add(shell);

  // swipe trail (world-space samples converted to group-local each frame)
  const tPos = new Float32Array(TRAIL_N * 2 * 3), tCol = new Float32Array(TRAIL_N * 2 * 3);
  const tGeo = new THREE.BufferGeometry();
  tGeo.setAttribute('position', new THREE.BufferAttribute(tPos, 3).setUsage(THREE.DynamicDrawUsage));
  tGeo.setAttribute('color', new THREE.BufferAttribute(tCol, 3).setUsage(THREE.DynamicDrawUsage));
  const idx = [];
  for (let i = 0; i < TRAIL_N - 1; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  tGeo.setIndex(idx);
  const trail = new THREE.Mesh(tGeo, mats.trail);
  trail.frustumCulled = false; trail.visible = false; trail.renderOrder = 7;
  group.add(trail);
  const samples = [];
  const tColor = new THREE.Color(style.blade);

  const ghosts = [];
  const st = {
    crouch: 0, sprint: 0, air: 0, speed: 0, flinch: 0, death: 0, deathDir: 1, deathRoll: 0, visY: null, legYaw: 0,
    initialized: false, wasDead: false, jet: 0, tumble: 0, time: 0, guard: 0, shimmer: 1.1, cape: 0,
    pose: HPOSE.idle.slice(), twist: 0,
  };
  const pose = [0, 0, 0];
  const lerp3 = (out, a, b, t) => { out[0] = a[0] + (b[0] - a[0]) * t; out[1] = a[1] + (b[1] - a[1]) * t; out[2] = a[2] + (b[2] - a[2]) * t; return out; };
  const ease = (t) => t * t * (3 - 2 * t);

  function animate(s, dt) {
    dt = Math.min(Math.max(dt || 0, 0), 0.1);
    st.time += dt;
    const a = s.anim || {};
    if (st.visY === null || Math.abs(s.position.y - st.visY) > 0.7 || !st.initialized) st.visY = s.position.y;
    else st.visY = damp(st.visY, s.position.y, 18, dt);
    group.position.set(s.position.x, st.visY, s.position.z);
    group.rotation.y = s.yaw;
    st.initialized = true;
    const dead = a.dead || s.alive === false;
    if (dead && !st.wasDead) { st.death = 0; st.deathDir = a.deathDir || 1; st.deathRoll = (Math.random() - 0.5) * 0.5; }
    st.wasDead = dead;

    const k = 1 - Math.exp(-12 * dt);
    st.crouch += ((s.crouching ? 1 : 0) - st.crouch) * k;
    st.sprint += ((s.sprinting || a.sprint ? 1 : 0) - st.sprint) * (1 - Math.exp(-8 * dt));
    st.air += ((s.grounded === false ? 1 : 0) - st.air) * (1 - Math.exp(-14 * dt));
    st.speed = damp(st.speed, a.speed || 0, 10, dt);
    st.flinch = Math.max(st.flinch - dt * 6, a.flinch || 0, 0);
    st.guard = damp(st.guard, a.guard && !dead ? 1 : 0, 16, dt);
    st.tumble = damp(st.tumble, dead ? 0 : (a.tumble || 0), 10, dt);

    // locomotion (heavier gait)
    const ph = a.phase || 0;
    const move = clamp(st.speed / 3, 0, 1), run = clamp((st.speed - 5) / 3.5, 0, 1);
    let md = a.moveDir || 0, rev = 1;
    if (Math.abs(md) > Math.PI / 2 + 0.2) { md = md - Math.sign(md) * Math.PI; rev = -1; }
    st.legYaw = damp(st.legYaw, move > 0.1 ? clamp(md, -1, 1) : 0, 10, dt);
    legs.rotation.y = st.legYaw;
    const amp = (0.45 + 0.35 * run) * move;
    let lT = Math.sin(ph) * rev * amp, rT = Math.sin(ph + Math.PI) * rev * amp;
    const kneeAmp = (0.65 + 0.6 * run) * move;
    let lS = -(0.1 + Math.max(0, Math.cos(ph) * rev) * kneeAmp) * move;
    let rS = -(0.1 + Math.max(0, Math.cos(ph + Math.PI) * rev) * kneeAmp) * move;
    const c = st.crouch;
    lT = lT * (1 - c * 0.5) + 1.1 * c; lS = lS * (1 - c * 0.5) - 1.45 * c;
    rT = rT * (1 - c * 0.5) + 0.5 * c; rS = rS * (1 - c * 0.5) - 1.48 * c;
    const ai = st.air * (1 - c);
    lT = lT * (1 - ai) + 0.6 * ai; lS = lS * (1 - ai) - 1.0 * ai;
    rT = rT * (1 - ai) - 0.2 * ai; rS = rS * (1 - ai) - 0.6 * ai;
    // guard: braced stance
    lT += 0.35 * st.guard; rT -= 0.25 * st.guard; lS -= 0.3 * st.guard; rS -= 0.25 * st.guard;
    let bodyY = -Math.abs(Math.cos(ph)) * 0.04 * move * (1 + run) * (1 - ai) - CROUCH_DROP * c - 0.06 * st.guard;
    const lean = -(0.1 * move + 0.3 * st.sprint * move) - 0.22 * c - 0.12 * st.guard;

    // right arm / blade pose
    const sw = a.swing !== undefined ? a.swing : -1;
    let base = st.sprint > 0.5 && move > 0.5 ? HPOSE.run : HPOSE.idle;
    if (ai > 0.5) base = HPOSE.air;
    let twist = 0, slash = 0;
    if (sw >= 0 && sw < 1 && !dead) {
      const K = HPOSE.swing[clamp((a.combo || 1) - 1, 0, 2)];
      if (sw < 0.28) lerp3(pose, st.pose, K.wind, ease(sw / 0.28));
      else if (sw < 0.62) { const t = ease((sw - 0.28) / 0.34); lerp3(pose, K.wind, K.end, t); slash = 1; twist = K.twist * (t * 2 - 1); }
      else lerp3(pose, K.end, base, ease((sw - 0.62) / 0.38));
      if ((a.combo || 1) === 3 && sw > 0.28 && sw < 0.8) bodyY -= 0.1 * Math.sin((sw - 0.28) / 0.52 * Math.PI);
    } else {
      const tgt = st.guard > 0.5 ? HPOSE.guard : base;
      for (let i = 0; i < 3; i++) st.pose[i] = damp(st.pose[i], tgt[i], 12, dt);
      pose[0] = st.pose[0]; pose[1] = st.pose[1]; pose[2] = st.pose[2];
    }
    if (sw >= 0 && sw < 1) { st.pose[0] = pose[0]; st.pose[1] = pose[1]; st.pose[2] = pose[2]; }
    st.twist = damp(st.twist, twist, 20, dt);
    rArm.rotation.set(pose[0], pose[1], pose[2]);
    // left arm: counter-swing / guard brace
    lArm.rotation.set(-0.15 - Math.sin(ph) * 0.35 * move * (1 - st.guard) + 1.25 * st.guard, -0.5 * st.guard, -0.12 - 0.25 * st.guard);

    const pitch = s.pitch || 0;
    torso.rotation.set(lean - st.flinch * 0.12, -st.legYaw * 0.25 + st.twist, Math.sin(ph) * 0.03 * move);
    head.rotation.set(clamp(pitch * 0.5, -0.6, 0.6) - lean * 0.6, -st.twist * 0.6, 0);
    // cape sway: lifts backward with speed, ripples
    const sp = clamp(st.speed / 8, 0, 1);
    st.cape = damp(st.cape, 0.12 + 0.75 * sp + 0.5 * ai + (a.dash ? 0.8 : 0), 5, dt);
    cape1.rotation.x = st.cape * 0.55 - lean + Math.sin(st.time * 5.5) * 0.04 * (0.3 + sp);
    cape2.rotation.x = st.cape * 0.4 + Math.sin(st.time * 7.1 + 1.3) * 0.12 * (0.2 + sp);
    cape1.rotation.z = Math.sin(st.time * 3.1) * 0.05 * sp;

    // death fall
    if (dead) {
      st.death = Math.min(1, st.death + dt / 0.7);
      const e = 1 - Math.pow(1 - st.death, 3);
      body.rotation.set(st.deathDir * (Math.PI / 2 - 0.1) * e, 0, st.deathRoll * e);
      bodyY = bodyY * (1 - e) + 0.16 * e;
      rArm.rotation.x = rArm.rotation.x * (1 - e) - 0.4 * e;
    } else { st.death = 0; body.rotation.set(0, 0, 0); }
    if (st.tumble > 0.01) {
      const tb = st.tumble;
      body.rotation.x += -0.8 * tb + Math.sin(st.time * 9) * 0.15 * tb;
      lT += 0.5 * tb; lS -= 0.5 * tb;
      bodyY += 0.2 * tb;
    }
    body.position.y = bodyY;
    L.t.rotation.x = lT; L.s.rotation.x = lS; R.t.rotation.x = rT; R.s.rotation.x = rS;
    L.t.rotation.z = -0.05 - 0.08 * st.guard; R.t.rotation.z = 0.05 + 0.08 * st.guard;

    // blade glow: hums brighter while swinging; fades when dead
    const bladeOn = dead ? Math.max(0, 1 - st.death * 1.5) : 1;
    blade.visible = bladeOn > 0.02;
    blade.scale.setScalar(0.25 + 0.75 * bladeOn);
    mats.bladeHalo.opacity = 0.36 + 0.06 * Math.sin(st.time * 23);

    // guard barrier
    barrier.visible = st.guard > 0.03;
    if (barrier.visible) {
      barrier.scale.set(0.6 + 0.4 * st.guard, 0.85 + 0.15 * st.guard, 0.6 + 0.4 * st.guard);
      barrierMat.opacity = 0.32 * st.guard * (0.85 + 0.15 * Math.sin(st.time * 17));
      if (barrierMat.map) barrierMat.map.offset.y = st.time * 0.15;
    }
    // transform shimmer (first second after the mesh appears)
    if (st.shimmer > 0) {
      st.shimmer = Math.max(0, st.shimmer - dt);
      const t = st.shimmer / 1.1;
      shell.visible = t > 0.01;
      shellMat.opacity = 0.55 * t;
      shell.scale.set(1 + (1 - t) * 0.6, 0.3 + 0.9 * (1 - t * t), 1 + (1 - t) * 0.6);
      shell.rotation.y += dt * 6;
      scaler.scale.setScalar(SCALE * (0.9 + 0.1 * (1 - t)));
    } else if (shell.visible) { shell.visible = false; scaler.scale.setScalar(SCALE); }

    st.jet = Math.max(dead ? 0 : (a.jet || 0), st.jet - dt * 3);
    jets.update(st.jet, st.time);

    // swipe trail samples
    group.updateMatrixWorld(true);
    for (let i = samples.length - 1; i >= 0; i--) { samples[i].age += dt; if (samples[i].age > TRAIL_LIFE) samples.splice(i, 1); }
    if (slash && group.visible) {
      const smp = samples.length >= TRAIL_N ? samples.pop() : { b: new THREE.Vector3(), t: new THREE.Vector3(), age: 0 };
      markBase.getWorldPosition(smp.b); markTip.getWorldPosition(smp.t); smp.age = 0;
      samples.unshift(smp);
    }
    if (samples.length >= 2) {
      _hInv.copy(group.matrixWorld).invert();
      for (let i = 0; i < TRAIL_N; i++) {
        const smp = samples[Math.min(i, samples.length - 1)];
        _hv1.copy(smp.b).applyMatrix4(_hInv); _hv2.copy(smp.t).applyMatrix4(_hInv);
        tPos.set([_hv1.x, _hv1.y, _hv1.z, _hv2.x, _hv2.y, _hv2.z], i * 6);
        const f = i < samples.length ? (1 - smp.age / TRAIL_LIFE) * (1 - i / samples.length) : 0;
        const fb = f * 0.35, ft = f * 1.4;
        tCol.set([tColor.r * fb, tColor.g * fb, tColor.b * fb, tColor.r * ft + 0.3 * f, tColor.g * ft + 0.3 * f, tColor.b * ft + 0.3 * f], i * 6);
      }
      tGeo.attributes.position.needsUpdate = true; tGeo.attributes.color.needsUpdate = true;
      trail.visible = true;
    } else trail.visible = false;

    // afterimages
    for (let i = ghosts.length - 1; i >= 0; i--) {
      const g = ghosts[i];
      g.t += dt;
      const f = 1 - g.t / g.life;
      if (f <= 0) { if (g.obj.parent) g.obj.parent.remove(g.obj); g.mat.dispose(); ghosts.splice(i, 1); continue; }
      g.mat.opacity = 0.42 * f;
    }
  }

  /** Translucent afterimage of the current pose at pos/yaw (dash trail). */
  function spawnGhost(pos, yaw, life = 0.4) {
    const parent = group.parent;
    if (!parent || ghosts.length > 10) return;
    const mat = new THREE.MeshBasicMaterial({ color: style.blade, transparent: true, opacity: 0.42, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, fog: false });
    const obj = new THREE.Group();
    const b = scaler.clone(true);
    b.traverse((o) => { if (o.isMesh) { o.material = mat; o.castShadow = false; } });
    obj.add(b);
    obj.position.copy(pos ?? group.position); obj.rotation.y = yaw ?? group.rotation.y;
    parent.add(obj);
    ghosts.push({ obj, mat, t: 0, life });
  }

  function dispose() {
    for (const g of ghosts) { if (g.obj.parent) g.obj.parent.remove(g.obj); g.mat.dispose(); }
    ghosts.length = 0;
    tGeo.dispose(); barrier.geometry.dispose(); barrierMat.dispose(); shell.geometry.dispose(); shellMat.dispose();
  }
  function setVisible(b) { group.visible = !!b; }
  return { group, animate, setVisible, classKey: 'HERO', team, spawnGhost, dispose };
}

// ---------------------------------------------------------------------------------------------------------------
// Soldier (local simulation: player or bot)
// ---------------------------------------------------------------------------------------------------------------
const _fwd = new THREE.Vector3(), _right = new THREE.Vector3(), _wish = new THREE.Vector3();
const _prev = new THREE.Vector3(), _tmp = new THREE.Vector3(), _o = new THREE.Vector3(), _d = new THREE.Vector3();
const RING = [];
for (let i = 0; i < 8; i++) RING.push([Math.cos(i / 8 * Math.PI * 2), Math.sin(i / 8 * Math.PI * 2)]);
let _idSeq = 1;

/** Per-hero ability state (simulated by the owner of the soldier; see heroes.js). */
export function newHeroState() {
  return {
    combo: 0, swinging: false, swingT: 0, comboIdle: 99, swingId: 0, hitSet: new Set(),
    guard: false, guardMeter: 1, guardRegenT: 0, stunT: 0,
    dashCd: 0, dashing: false, dashPrev: new THREE.Vector3(), dashHit: new Set(),
    slamCd: 0,
  };
}

export class Soldier {
  constructor(classKey, team, position, world, opts = {}) {
    this.id = opts.id ?? ('s' + (_idSeq++));
    this.name = opts.name || (opts.isBot ? 'BOT' : 'PLAYER');
    this.isBot = !!opts.isBot;
    this.isRemote = false;
    this.team = team === 'red' ? 'red' : 'blue';
    this.world = world || null;
    this.loadoutPrefs = {};
    if (opts.loadout && CLASSES[classKey] && !CLASSES[classKey].hero) this.loadoutPrefs[classKey] = sanitizeLoadout(classKey, opts.loadout);
    this.setClass(classKey);
    this.position = new THREE.Vector3();
    if (position) this.position.copy(position);
    this.velocity = new THREE.Vector3();
    this.yaw = opts.yaw || 0;
    this.pitch = 0;
    this.hp = this.spec.hp;
    this.alive = true;
    this.grounded = true;
    this.crouching = false;
    this.sprinting = false;
    this.aiming = false;
    this.heat = 0;
    this.overheated = false;
    this.grenades = 2;
    this.spin = 0;                    // heavy spin-up 0..1
    this.anim = { phase: 0, speed: 0, firing: false, aiming: false, dead: false, recoil: 0, moveDir: 0, spin: 0, flinch: 0, sprint: false, deathDir: 0,
      jet: 0, jetSeq: 0, tumble: 0, guard: false, dash: false, slam: 0, swing: -1, combo: 0, swingId: 0 };
    this.lastDamageFrom = null;
    this.jetFuel = 1;
    this.knocked = false;
    this.knockT = 0;
    this._jetCd = 0; this._jetRegenT = 0; this._airBoost = 0;
    this._dash = null; this._slam = null; this.slamLanded = false;
    this._crouchT = 0;
    this._coyote = 0;
    this._jumpBuf = 0;
    this._fireCd = 0;
    this._sinceShot = 99;
    this._triggerPrev = false;
    this.bloom = 0;
    this.recoilOut = { p: 0, y: 0 };  // camera recoil impulses since last read (player controller consumes them)
    this.swapT = 0;
    this._slide = null; this._mantle = null; this._mantleProbeT = 0; this._apexY = this.position.y; this.lastCharge = 1;
    this.vehicle = null; this.seat = -1;
    this.anim.swap = 0; this.anim.reload = false; this.anim.slide = false; this.anim.mantle = -1; this.anim.roll = 0; this.anim.fling = false;
    this.anim.ladder = false; this.anim.zip = false; this.anim.rollDir = 0; this.anim.grapple = false;
    this.gadgetCd = 0; this.rollCd = 0; this._roll = null; this._ladder = null; this._zip = null; this._grapple = null;
    this.landKick = 0; this._landSlow = 0; this._slideBuf = 0; this.supp = 0; this._stash = null;
  }
  /** Gadget key for the current class (null for heroes). */
  get gadgetKey() { return this.spec.hero ? null : (this.spec.gadget || CLASS_GADGET[this.classKey] || null); }
  get gadget() { return GADGETS[this.gadgetKey] || null; }
  /** Throwable type for the current loadout ('thermal' | 'mine'). */
  get throwable() { return (this.loadout && this.loadout.throwable) || 'thermal'; }

  setClass(classKey) {
    this.classKey = CLASSES[classKey] ? classKey : 'TROOPER';
    this.spec = CLASSES[this.classKey];
    this.hero = this.spec.hero ? newHeroState() : null;
    if (this.anim) Object.assign(this.anim, { guard: false, dash: false, slam: 0, swing: -1, combo: 0 });
    if (!this.loadoutPrefs) this.loadoutPrefs = {};
    if (this.spec.hero) { this.slots = []; this.slot = 0; this.loadout = null; return; }
    const lo = sanitizeLoadout(this.classKey, this.loadoutPrefs[this.classKey]);
    this._applyLoadout(lo);
  }
  _applyLoadout(lo) {
    this.loadout = lo;
    this.slots = [new WeaponState(lo.primary), new WeaponState(lo.sidearm)];
    this.slot = 0; this.swapT = 0; this.spin = 0; this._stash = null;
    this.grenades = (THROWABLES[lo.throwable] || THROWABLES.thermal).count;
  }
  /** Choose a loadout for the current class (takes effect immediately with full ammo). */
  setLoadout(primary, sidearm, throwable) {
    if (this.spec.hero) return;
    const lo = sanitizeLoadout(this.classKey, { primary, sidearm, throwable: throwable || (this.loadout && this.loadout.throwable) });
    this.loadoutPrefs[this.classKey] = lo;
    this._applyLoadout(lo);
  }
  /** Picked-up weapon replaces the primary until the next respawn. */
  takeWeapon(key) {
    if (this.spec.hero || !WEAPONS[key]) return false;
    if (WEAPONS[key].power && this.slots[0] && !this.slots[0].def.power) this._stash = this.slots[0]; // primary comes back when the power weapon runs dry
    this.slots[0] = new WeaponState(key);
    this.switchSlot(0, true);
    return true;
  }
  get weaponKey() { const w = this.slots && this.slots[this.slot]; return w ? w.key : null; }
  get weapon() { return (this.slots && this.slots[this.slot]) || null; }
  get heat() { const w = this.slots && this.slots[this.slot]; return w ? w.heat : 0; }
  set heat(v) { const w = this.slots && this.slots[this.slot]; if (w) w.heat = v; }
  get overheated() { const w = this.slots && this.slots[this.slot]; return w ? w.overheated : false; }
  set overheated(v) { const w = this.slots && this.slots[this.slot]; if (w) w.overheated = !!v; }
  switchSlot(i, force = false) {
    if (!this.slots || !this.slots[i] || this.spec.hero) return false;
    if (i === this.slot && !force) return false;
    const cur = this.slots[this.slot];
    if (cur) { cur.cancelReload(); cur.charge = 0; cur.charging = false; cur.burstLeft = 0; }
    this.slot = i; this.spin = 0;
    this.swapT = this.slots[i].def.sidearm ? 0.28 : 0.38;
    this.anim.swap = 1;
    return true;
  }
  toggleSlot() { return this.switchSlot(this.slot === 0 ? 1 : 0); }
  reload() { const w = this.weapon; return !!(w && this.alive && this.swapT <= 0 && w.startReload()); }
  /** Supply crate: full cells / reserve, vented weapons, grenades. */
  resupply() { for (const w of this.slots || []) if (!w.def.power) w.refill(); this.grenades = this.spec.grenades ?? (THROWABLES[this.throwable] || THROWABLES.thermal).count; }

  // ------------------------------------------------------------------ v3 movement: roll, ladders, ziplines, grapple
  /** Dodge roll along a world-space horizontal direction (falls back to forward). Short cooldown, crouched hitbox, no firing. */
  startRoll(dx, dz) {
    if (!this.alive || this.hero || this.rollCd > 0 || this._roll || this._mantle || this._ladder || this._zip || this._grapple || this.vehicle || this.knocked) return false;
    if (!this.grounded && this._coyote <= 0) return false;
    let l = Math.hypot(dx, dz);
    if (l < 1e-3) { dx = -Math.sin(this.yaw); dz = -Math.cos(this.yaw); l = 1; }
    dx /= l; dz /= l;
    const hs = Math.hypot(this.velocity.x, this.velocity.z);
    this._roll = { t: 0, dur: MOVE.ROLL_TIME, dx, dz, v0: Math.max(MOVE.ROLL_SPEED * (this.classKey === 'HEAVY' ? 0.85 : this.classKey === 'SCOUT' ? 1.08 : 1), hs * 1.05) };
    this.rollCd = MOVE.ROLL_CD; this.crouching = true; this.sprinting = false;
    this._slide = null; this.anim.slide = false;
    const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw), rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
    this.anim.rollDir = Math.atan2(-(dx * rx + dz * rz), dx * fx + dz * fz);
    this.anim.roll = 1; this.anim.rollSeq = (this.anim.rollSeq || 0) + 1; this.anim.dodgeSeq = (this.anim.dodgeSeq || 0) + 1;
    return true;
  }
  /** Ladder within reach (in front of its wall face, inside its width, below its top). */
  ladderNear(maxOut = 1.1) {
    const Ls = this.world && this.world.ladders;
    if (!Ls) return null;
    const p = this.position;
    for (const L of Ls) {
      const rx = p.x - L.x, rz = p.z - L.z;
      const out = rx * L.nx + rz * L.nz;
      if (out < -0.05 || out > maxOut) continue;
      const lat = rx * -L.nz + rz * L.nx;
      if (Math.abs(lat) > (L.w || 0.9) * 0.5 + 0.3) continue;
      if (p.y < L.y0 - 0.4 || p.y > L.y1 - 0.3) continue;
      return L;
    }
    return null;
  }
  /** Ladder whose top is right behind us (climb down from a roof with X). */
  ladderTopNear() {
    const Ls = this.world && this.world.ladders;
    if (!Ls) return null;
    const p = this.position;
    for (const L of Ls) {
      if (Math.abs(p.y - L.y1) > 0.45) continue;
      const rx = p.x - L.x, rz = p.z - L.z, out = rx * L.nx + rz * L.nz;
      if (out > 0.2 || out < -1.4) continue;
      if (Math.abs(rx * -L.nz + rz * L.nx) > (L.w || 0.9) * 0.5 + 0.4) continue;
      return L;
    }
    return null;
  }
  grabLadder(L) {
    if (!L || !this.alive || this.hero || this.vehicle || this._ladder || this._zip || this._mantle) return false;
    this._ladder = { L, t: 0 }; this._roll = null; this._grapple = null; this._slide = null; this.anim.slide = false;
    this.velocity.set(0, 0, 0); this.grounded = false; this.crouching = false; this.anim.ladder = true;
    return true;
  }
  _updateLadder(dt, inp) {
    const Ld = this._ladder, L = Ld.L, p = this.position, v = this.velocity;
    Ld.t += dt;
    const up = this.alive ? clamp(inp.moveZ || 0, -1, 1) : 0;
    const release = (vx, vy, vz) => { this._ladder = null; this.anim.ladder = false; v.set(vx, vy, vz); this.grounded = false; this._coyote = 0; this._apexY = p.y; };
    if (!this.alive) { release(0, 0, 0); return; }
    if ((inp.jump && Ld.t > 0.15) || inp.crouch && !this._ladderCrouch) { release(L.nx * 3.6, inp.jump ? 4.2 : 0, L.nz * 3.6); return; }
    this._ladderCrouch = !!inp.crouch;
    const tx = -L.nz, tz = L.nx;
    const lat = clamp((p.x - L.x) * tx + (p.z - L.z) * tz, -0.22, 0.22);
    const k = Math.min(1, dt * 14);
    p.x += (L.x + L.nx * 0.45 + tx * lat - p.x) * k; p.z += (L.z + L.nz * 0.45 + tz * lat - p.z) * k;
    const sp = MOVE.LADDER_SPEED * (this.classKey === 'HEAVY' ? 0.85 : this.classKey === 'SCOUT' ? 1.15 : 1);
    v.set(0, up * sp, 0);
    p.y += v.y * dt;
    if (up > 0 && p.y >= L.y1 - 0.05) {
      // top out onto the roof / platform behind the ladder
      p.y = Math.min(p.y, L.y1);
      const to = new THREE.Vector3(L.x - L.nx * 0.75, L.y1, L.z - L.nz * 0.75);
      this._ladder = null; this.anim.ladder = false;
      this._mantle = { t: 0, dur: 0.32, from: p.clone(), to, peak: L.y1 + 0.25, vault: false, speed: 1.5, dx: -L.nx, dz: -L.nz };
      this.anim.mantle = 0; this.anim.mantleSeq = (this.anim.mantleSeq || 0) + 1;
      return;
    }
    p.y = Math.min(p.y, L.y1);
    const g = this._support(p.x, p.z, p.y, 0);
    if (p.y <= g + 0.01 && up <= 0) { p.y = g; this._ladder = null; this.anim.ladder = false; this.grounded = true; v.set(0, 0, 0); return; }
    this.grounded = false; this._apexY = p.y; this._lastGroundY = p.y;
    this.anim.phase = (this.anim.phase + Math.abs(v.y) * 2.4 * dt) % (Math.PI * 200);
  }
  /** Grab the nearest zipline cable within reach of the hands; rides toward its lower end. */
  tryZip() {
    const Zs = this.world && this.world.ziplines;
    if (!Zs || !this.alive || this.hero || this.vehicle || this._zip || this._ladder || this._mantle) return false;
    const p = this.position, hx = p.x, hy = p.y + MOVE.ZIP_HANG, hz = p.z;
    let best = null, bd = 1.8;
    for (const Z of Zs) {
      const ax = Z.a[0], ay = Z.a[1], az = Z.a[2], dx = Z.b[0] - ax, dy = Z.b[1] - ay, dz = Z.b[2] - az;
      const L2 = dx * dx + dy * dy + dz * dz;
      const t = clamp(((hx - ax) * dx + (hy - ay) * dy + (hz - az) * dz) / L2, 0, 1);
      const dist = Math.hypot(ax + dx * t - hx, ay + dy * t - hy, az + dz * t - hz);
      const dir = ay >= Z.b[1] ? 1 : -1;
      if ((dir > 0 && t > 0.9) || (dir < 0 && t < 0.1)) continue;
      if (dist < bd) { bd = dist; best = { Z, t, dir, len: Math.sqrt(L2) }; }
    }
    if (!best) return false;
    const c = best.Z, ux = (c.b[0] - c.a[0]) / best.len * best.dir, uz = (c.b[2] - c.a[2]) / best.len * best.dir;
    const along = this.velocity.x * ux + this.velocity.z * uz;
    this._zip = { Z: best.Z, s: best.t * best.len, len: best.len, dir: best.dir, speed: Math.max(5, along), t: 0 };
    this._roll = null; this._grapple = null; this._slide = null; this._ladder = null;
    this.anim.slide = false; this.anim.zip = true; this.anim.ladder = false; this.crouching = false;
    this.grounded = false;
    return true;
  }
  _updateZip(dt, inp) {
    const Zp = this._zip, Z = Zp.Z, p = this.position, v = this.velocity;
    Zp.t += dt;
    const release = (k, vy) => { this._zip = null; this.anim.zip = false; v.x *= k; v.z *= k; v.y = vy; this.grounded = false; this._coyote = 0; this._apexY = p.y; this._airBoost = Math.hypot(v.x, v.z); };
    if (!this.alive) { release(0, 0); return; }
    if (inp.jump && Zp.t > 0.2) { release(0.9, 3.5); return; }
    Zp.speed = Math.min(MOVE.ZIP_MAX, Zp.speed + MOVE.ZIP_ACCEL * dt);
    Zp.s += Zp.dir * Zp.speed * dt;
    const u = clamp(Zp.s / Zp.len, 0, 1);
    const ux = (Z.b[0] - Z.a[0]) / Zp.len, uy = (Z.b[1] - Z.a[1]) / Zp.len, uz = (Z.b[2] - Z.a[2]) / Zp.len;
    v.set(ux * Zp.dir * Zp.speed, uy * Zp.dir * Zp.speed, uz * Zp.dir * Zp.speed);
    p.set(Z.a[0] + (Z.b[0] - Z.a[0]) * u, Z.a[1] + (Z.b[1] - Z.a[1]) * u - MOVE.ZIP_HANG, Z.a[2] + (Z.b[2] - Z.a[2]) * u);
    this.grounded = false; this._apexY = p.y; this._lastGroundY = p.y;
    const w = this.world;
    const g = w && w.groundY ? this._support(p.x, p.z, p.y, 0) : -1e9;
    if (p.y < g) { p.y = g; if (Zp.t > 0.35) { release(0.55, 0); this.grounded = true; return; } }
    if ((Zp.dir > 0 && u >= 0.985) || (Zp.dir < 0 && u <= 0.015)) release(0.55, 1.2);
  }
  /** Scout tether: reel toward a world point (normal = surface normal there). */
  startGrapple(point, normal) {
    if (!this.alive || this.hero || this.vehicle || this._ladder || this._zip || this._mantle || this.knocked || !point) return false;
    const n = normal || _UP;
    const top = n.y > 0.6;
    const tgt = top ? new THREE.Vector3(point.x, point.y + 1.1, point.z)   // aim above the floor point so we arc over parapets
      : new THREE.Vector3(point.x + n.x * 0.55, point.y - 1.25, point.z + n.z * 0.55);
    const hd = Math.hypot(point.x - this.position.x, point.z - this.position.z) || 1;
    this._grapple = { t: 0, tgt, anchor: point.clone ? point.clone() : new THREE.Vector3(point.x, point.y, point.z), top, dx: (point.x - this.position.x) / hd, dz: (point.z - this.position.z) / hd, stuck: 0 };
    this._roll = null; this._slide = null; this.anim.slide = false; this.anim.grapple = true;
    this.grounded = false; this._coyote = 0;
    return true;
  }
  _updateGrapple(dt, inp) {
    const G = this._grapple, p = this.position, v = this.velocity, w = this.world;
    G.t += dt;
    const end = (tryLedge) => {
      this._grapple = null; this.anim.grapple = false;
      v.multiplyScalar(0.35); v.y = Math.max(v.y, 1.5);
      this.grounded = false; this._apexY = p.y; this._lastGroundY = p.y;
      if (tryLedge) { this._mantleProbeT = 0; if (this._tryMantle(G.dx, G.dz, true)) return; }
    };
    if (!this.alive || (inp.jump && G.t > 0.2)) { end(false); return; }
    const dx = G.tgt.x - p.x, dy = G.tgt.y - p.y, dz = G.tgt.z - p.z, dist = Math.hypot(dx, dy, dz);
    if (dist < 0.8 || G.t > 1.8) { end(true); return; }
    const sp = Math.min(GADGETS.grapple.speed, 7 + G.t * 45);
    v.set(dx / dist * sp, dy / dist * sp, dz / dist * sp);
    _prev.copy(p);
    p.x += v.x * dt; p.y += v.y * dt; p.z += v.z * dt;
    if (w && w.resolveCollision) w.resolveCollision(p, this.spec.radius, this.spec.height);
    const sup = this._support(p.x, p.z, p.y, this.spec.radius);
    if (p.y < sup) p.y = sup;
    if (w && w.bounds) { const b = w.bounds; p.x = clamp(p.x, b.minX + 0.4, b.maxX - 0.4); p.z = clamp(p.z, b.minZ + 0.4, b.maxZ - 0.4); }
    const got = _prev.distanceTo(p), want = sp * dt;
    G.stuck = got < want * 0.3 ? G.stuck + dt : 0;
    if (G.stuck > 0.12) { end(true); return; }
    this.grounded = false; this._apexY = p.y; this._lastGroundY = p.y;
  }
  /** Bring a downed soldier back where they fell (ally revive). Keeps ammo / cooldowns. */
  revive(hpFrac = MOVE.REVIVE_HP) {
    if (this.alive) return false;
    const pos = this.position.clone(), yaw = this.yaw;
    const slots = this.slots, slot = this.slot, gren = this.grenades, gcd = this.gadgetCd, stash = this._stash, lo = this.loadout;
    this.respawn(pos, yaw);
    if (slots && slots.length) { this.slots = slots; this.slot = slot; this.loadout = lo; for (const w of slots) w.cancelReload(); }
    this.grenades = gren; this.gadgetCd = gcd; this._stash = stash;
    this.hp = Math.max(1, this.spec.hp * hpFrac);
    return true;
  }

  /** External velocity impulse (explosions, slams). Knocked soldiers are airborne with very limited air control. */
  applyImpulse(x, y, z) {
    if (!this.alive) return;
    const k = this.hero ? 0.45 : 1;
    if (this.grounded) y = Math.max(y, 3.5);
    this.velocity.x += x * k; this.velocity.y += y * k; this.velocity.z += z * k;
    if (this.velocity.y > 0.3) { this.grounded = false; this._coyote = 0; }
    this.knocked = true;
    this.knockT = 0.35;
    this._airBoost = Math.hypot(this.velocity.x, this.velocity.z);
    this._dash = null; this.anim.dash = false;
  }

  /** Blink dash along a horizontal direction; stops short of colliders. Returns the planned distance. */
  startDash(dirX, dirZ, dist = HERO.DASH_DIST, dur = HERO.DASH_TIME) {
    const l = Math.hypot(dirX, dirZ);
    if (l < 1e-4) { dirX = -Math.sin(this.yaw); dirZ = -Math.cos(this.yaw); } else { dirX /= l; dirZ /= l; }
    const r = this.spec.radius;
    let d = dist;
    const w = this.world;
    if (w && w.raycast) {
      _d.set(dirX, 0, dirZ);
      for (const hgt of [0.7, 1.5]) {
        _o.set(this.position.x, this.position.y + hgt, this.position.z);
        const hit = w.raycast(_o, _d, dist + r + 0.2);
        if (hit && !hit.hitTerrain) d = Math.min(d, hit.dist - r - 0.15);
      }
    }
    d = Math.max(0, d);
    this._dash = { t: 0, dur, vx: dirX * d / dur, vz: dirZ * d / dur, dist: d, dx: dirX, dz: dirZ };
    this.anim.dash = true;
    this.knocked = false;
    return d;
  }

  /** Shockwave slam: hop up ~3 m, then drive down. Sets slamLanded=true on touchdown (consumed by the battle). */
  startSlam() {
    const v = this.velocity;
    if (this.grounded) {
      v.y = Math.sqrt(2 * GRAVITY * HERO.SLAM_HOP);
      this.grounded = false; this._coyote = 0;
      this._slam = { state: 1, t: 0 };
    } else {
      this._slam = { state: 2, t: 0 };
      v.y = Math.min(v.y, -26);
    }
    this.anim.slam = this._slam.state;
  }

  _tryJet(dirX, dirZ) {
    const J = this.spec.jet;
    if (!J || this._jetCd > 0 || this.knocked || this._slam || this._dash || this._ionT > 0 || this.jetFuel < J.cost - 1e-6) return false;
    this.jetFuel = Math.max(0, this.jetFuel - J.cost);
    this._jetCd = 0.3; this._jetRegenT = 0.7;
    const v = this.velocity;
    v.y = Math.max(v.y, 0) * 0.25 + J.up;
    v.x += dirX * J.fwd; v.z += dirZ * J.fwd;
    const cap = this.spec.sprintSpeed + J.fwd, hs = Math.hypot(v.x, v.z);
    if (hs > cap) { v.x *= cap / hs; v.z *= cap / hs; }
    this._airBoost = Math.min(cap, Math.hypot(v.x, v.z));
    this.grounded = false; this._coyote = 0; this._jumpBuf = 0;
    this.anim.jet = 1; this.anim.jetSeq++;
    this._apexY = this.position.y;
    return true;
  }

  /** Ground height under the capsule: max of terrain/collider tops over a ring of radius r around (x,z). */
  _support(x, z, feetY, r) {
    const w = this.world;
    if (!w) return 0;
    if (!w.groundY) return w.heightAt ? w.heightAt(x, z) : 0;
    let g = w.groundY(x, z, feetY);
    if (r > 0) {
      for (let i = 0; i < 8; i++) {
        const h = w.groundY(x + RING[i][0] * r, z + RING[i][1] * r, feetY);
        if (h > g) g = h;
      }
    }
    return g;
  }

  /** Vault / mantle probe. fromAir: ledge grab while airborne. Returns true if a climb started. */
  _tryMantle(dx, dz, fromAir) {
    const w = this.world;
    if (!w || !w.raycast || !w.groundY || this.hero || this._slam || this._dash || this.knocked) return false;
    const p = this.position, r = this.spec.radius;
    _d.set(dx, 0, dz);
    let face = Infinity;
    for (const h of [0.35, 0.95]) {
      _o.set(p.x, p.y + h, p.z);
      const hit = w.raycast(_o, _d, r + 0.75);
      if (hit && !hit.hitTerrain && hit.dist < face) face = hit.dist;
    }
    if (!Number.isFinite(face)) return false;
    const maxUp = fromAir ? 1.75 : 2.2;
    const qx = p.x + dx * (face + 0.32), qz = p.z + dz * (face + 0.32);
    const top = w.groundY(qx, qz, p.y + maxUp - 0.55);
    const rise = top - p.y;
    if (!(rise >= 0.45 && rise <= maxUp)) return false;
    if (fromAir && top - (this._lastGroundY ?? p.y) > 2.25) return false; // ledge grabs limited to ~2.2 m above where you jumped
    // standing room on the ledge and a clear path above it
    _o.set(qx, top + 0.05, qz);
    if (w.raycast(_o, _tmp.set(0, 1, 0), 1.3)) return false;
    _o.set(p.x, top + 0.55, p.z);
    if (w.raycast(_o, _d, face + 0.7)) return false;
    const hs = Math.hypot(this.velocity.x, this.velocity.z);
    const to = new THREE.Vector3(qx + dx * 0.15, top, qz + dz * 0.15);
    let vault = false, peak = top + 0.15;
    if (rise <= 1.25 && !fromAir) {
      // thin obstacle? land on the far side
      const fx = p.x + dx * (face + 1.75), fz = p.z + dz * (face + 1.75);
      const gf = w.groundY(fx, fz, top + 0.1);
      _o.set(p.x + dx * (face + 0.3), top + 0.45, p.z + dz * (face + 0.3));
      if (top - gf > 0.4 && !w.raycast(_o, _d, 1.6)) { vault = true; to.set(fx, gf, fz); peak = top + 0.4; }
    }
    if (w.resolveCollision) {
      _tmp.copy(to); w.resolveCollision(_tmp, r, 1.25);
      if (_tmp.distanceTo(to) > 0.45) return false;
      to.x = _tmp.x; to.z = _tmp.z;
    }
    const dur = vault ? 0.42 : 0.22 + rise * 0.17;
    this._mantle = { t: 0, dur, from: p.clone(), to, peak, vault, speed: Math.max(hs, vault ? this.spec.walkSpeed : 1.5), dx, dz };
    this._slide = null; this.anim.slide = false;
    this.velocity.set(0, 0, 0);
    this.grounded = false; this._coyote = 0; this._jumpBuf = 0;
    this.anim.mantle = 0; this.anim.mantleSeq = (this.anim.mantleSeq || 0) + 1;
    return true;
  }

  _updateMantle(dt) {
    const M = this._mantle, p = this.position;
    M.t += dt;
    const u = Math.min(1, M.t / M.dur);
    if (M.vault) {
      p.x = M.from.x + (M.to.x - M.from.x) * u; p.z = M.from.z + (M.to.z - M.from.z) * u;
      p.y = M.from.y + (M.to.y - M.from.y) * u + 4 * (M.peak - Math.max(M.from.y, M.to.y)) * u * (1 - u) + (Math.max(M.from.y, M.to.y) - (M.from.y + (M.to.y - M.from.y) * u)) * Math.sin(Math.PI * u);
    } else {
      const hu = u < 0.55 ? 0.25 * u / 0.55 : 0.25 + 0.75 * (u - 0.55) / 0.45;
      p.x = M.from.x + (M.to.x - M.from.x) * hu; p.z = M.from.z + (M.to.z - M.from.z) * hu;
      const yu = u < 0.55 ? Math.sin(u / 0.55 * Math.PI / 2) : 1;
      p.y = M.from.y + (M.peak - M.from.y) * yu - (u > 0.55 ? (M.peak - M.to.y) * (u - 0.55) / 0.45 : 0);
    }
    this.anim.mantle = u;
    if (u >= 1) {
      p.copy(M.to);
      const sp = M.vault ? M.speed : Math.min(M.speed, 2.5);
      this.velocity.set(M.dx * sp, 0, M.dz * sp);
      this.grounded = true; this._apexY = p.y;
      this._mantle = null; this.anim.mantle = -1;
    }
  }

  /**
   * input = { moveX, moveZ (local, moveZ +1 = forward), yaw, pitch (absolute), jump (edge), jumpHeld, sprint, crouch, aim,
   *           slide (edge) }
   */
  update(dt, input) {
    if (!(dt > 0)) return;
    dt = Math.min(dt, 0.1);
    const inp = input || {};
    const spec = this.spec;
    const w = this.world;
    const alive = this.alive;

    if (alive) {
      if (typeof inp.yaw === 'number') this.yaw = wrapAngle(inp.yaw);
      if (typeof inp.pitch === 'number') this.pitch = clamp(inp.pitch, -PITCH_LIMIT, PITCH_LIMIT);
    }
    // weapon timers (all slots vent; only the active one reloads)
    this.swapT = Math.max(0, this.swapT - dt);
    if (this.slots) for (let i = 0; i < this.slots.length; i++) this.slots[i].tick(dt, i !== this.slot);
    // spent power weapon: the stashed primary comes back
    const P0 = this.slots && this.slots[0];
    if (P0 && P0.def.power && P0.mag + P0.reserve <= 0 && !P0.reloading) {
      this.slots[0] = this._stash || new WeaponState((this.loadout && this.loadout.primary) || 'carbine');
      this._stash = null;
      if (this.slot === 0) this.switchSlot(0, true);
    }
    const W = this.weapon;
    this.bloom = Math.max(0, this.bloom - (W ? W.def.bloomDecay : 0.1) * dt);
    this.gadgetCd = Math.max(0, this.gadgetCd - dt);
    this.rollCd = Math.max(0, this.rollCd - dt);
    this._landSlow = Math.max(0, this._landSlow - dt);
    this._ionT = Math.max(0, (this._ionT || 0) - dt);
    this._slideBuf = Math.max(0, this._slideBuf - dt);

    if (this._mantle) {
      if (!alive) { this._mantle = null; this.anim.mantle = -1; }
      else { this._updateMantle(dt); this._animTick(dt); return; }
    }
    if (this._ladder) { this.aiming = false; this.sprinting = false; this._updateLadder(dt, inp); this._animTick(dt); return; }
    if (this._zip) { this.aiming = alive && !!inp.aim; this.sprinting = false; this.crouching = false; this._crouchT = damp(this._crouchT, 0, 12, dt); this._updateZip(dt, inp); this._animTick(dt); return; }
    if (this._grapple) { this.aiming = false; this.sprinting = false; this._updateGrapple(dt, inp); this._animTick(dt); if (!this._grapple && !this._mantle) this._sinceShot += dt; return; }

    const H = this.hero;
    const stunned = !!(H && H.stunT > 0);
    let mx = alive && !stunned ? clamp(inp.moveX || 0, -1, 1) : 0;
    let mz = alive && !stunned ? clamp(inp.moveZ || 0, -1, 1) : 0;
    const ml = Math.hypot(mx, mz);
    if (ml > 1) { mx /= ml; mz /= ml; }
    this.aiming = alive && !!inp.aim && !H && !this._slide;

    // stance
    const wantCrouch = alive && !!inp.crouch;
    this.crouching = wantCrouch || !!this._slide || !!this._roll;
    this.sprinting = alive && !!inp.sprint && mz > 0.3 && !this.aiming && !wantCrouch && !this._slide && !this._roll && this._sinceShot > 0.35 && !(H && (H.guard || H.swinging))
      && !(W && W.reloading && false);
    if (this.sprinting) this.crouching = false;
    this._crouchT = damp(this._crouchT, this.crouching ? 1 : 0, 12, dt);

    // target speed
    let speed = spec.walkSpeed;
    if (this.crouching) speed = spec.crouchSpeed;
    else if (this.sprinting) speed = spec.sprintSpeed;
    else if (this.aiming) speed = spec.walkSpeed * (W && W.def.zoomSight && W.def.zoomSight.scoped ? 0.5 : 0.62);
    if (mz < -0.1 && !this.sprinting) speed *= 0.85;
    if (H && H.guard) speed *= 0.5;
    if (this._landSlow > 0) speed *= 0.62;
    if (this._ionT > 0) speed *= 0.7;

    _fwd.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    _right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    _wish.set(0, 0, 0).addScaledVector(_fwd, mz).addScaledVector(_right, mx).multiplyScalar(speed);

    const v = this.velocity;
    const hasInput = ml > 0.05;
    const hs0 = Math.hypot(v.x, v.z);
    // ladder: push into it (or X) to grab; X at the top of one climbs down
    if (alive && !H && inp.interact && this.grounded) {
      const LT = this.ladderTopNear();
      if (LT && this.grabLadder(LT)) { this.position.set(LT.x + LT.nx * 0.45, LT.y1 - 0.35, LT.z + LT.nz * 0.45); this._animTick(dt); return; }
    }
    if (alive && !H && !this._roll && (inp.interact || (mz > 0.3 && hasInput))) {
      const L = this.ladderNear();
      if (L) {
        const wl = Math.hypot(_wish.x, _wish.z) || 1;
        if (inp.interact || (_wish.x * -L.nx + _wish.z * -L.nz) / wl > 0.55) { this.grabLadder(L); this._animTick(dt); return; }
      }
    }
    // dodge roll (inp.roll edge; inp.rollX / rollZ local direction, default = move input)
    if (alive && inp.roll && !H) {
      let rx = inp.rollX, rz = inp.rollZ;
      if (rx === undefined || rx === null) { rx = mx; rz = mz; }
      const wx = _fwd.x * rz + _right.x * rx, wz = _fwd.z * rz + _right.z * rx;
      this.startRoll(wx, wz);
    }
    // sprint-slide: crouch while sprinting (also buffered from the air: lands straight into a slide)
    if (!this.grounded && inp.slide) this._slideBuf = 0.3;
    if (alive && (inp.slide || this._slideBuf > 0) && !this._slide && !this._roll && this.grounded && !H && hs0 > spec.sprintSpeed * (inp.slide ? 0.72 : 0.6)) {
      this._slideBuf = 0;
      const sp = Math.max(hs0, spec.sprintSpeed * 1.22);
      this._slide = { t: 0, dx: v.x / hs0, dz: v.z / hs0, speed: sp };
      this.crouching = true; this.sprinting = false; this.anim.slide = true;
      this.anim.slideSeq = (this.anim.slideSeq || 0) + 1;
    }

    this.knockT = Math.max(0, this.knockT - dt);
    if (this.knocked && this.grounded && this.knockT <= 0) this.knocked = false;
    if (this._dash) {
      const D = this._dash;
      v.x = D.vx; v.z = D.vz; v.y = Math.max(0, v.y);
      D.t += dt;
      if (D.t >= D.dur) { v.x *= 0.12; v.z *= 0.12; this._dash = null; this.anim.dash = false; }
    } else if (this._roll) {
      const R = this._roll;
      R.t += dt;
      const u = Math.min(1, R.t / R.dur);
      const sp = R.v0 * (1 - 0.45 * u * u);
      v.x = R.dx * sp; v.z = R.dz * sp;
      if (u >= 1 || !alive) {
        this._roll = null;
        // momentum carry: come out of the roll at run speed (sprint if held)
        const keep = Math.min(sp, inp.sprint && mz > 0.3 ? spec.sprintSpeed : spec.walkSpeed * 1.1);
        v.x = R.dx * keep; v.z = R.dz * keep;
      }
    } else if (this._slide) {
      const S = this._slide;
      S.t += dt;
      // gentle steering toward the wish direction
      if (hasInput) {
        const wl = Math.hypot(_wish.x, _wish.z) || 1;
        const cr = S.dx * (_wish.z / wl) - S.dz * (_wish.x / wl);
        const ang = clamp(cr, -1, 1) * 1.3 * dt;
        const c = Math.cos(ang), sn = Math.sin(ang);
        const nx = S.dx * c - S.dz * sn, nz = S.dx * sn + S.dz * c; S.dx = nx; S.dz = nz;
      }
      // friction + downhill boost
      let slope = 0;
      if (w && w.groundY) {
        const ga = w.groundY(this.position.x + S.dx * 0.7, this.position.z + S.dz * 0.7, this.position.y + 0.3);
        const gb = w.groundY(this.position.x - S.dx * 0.7, this.position.z - S.dz * 0.7, this.position.y + 0.3);
        slope = clamp((gb - ga) / 1.4, -0.6, 0.6); // + = downhill
      }
      S.speed += (-4.2 + slope * GRAVITY * 0.85) * dt;
      S.speed = Math.min(S.speed, spec.sprintSpeed * 1.8);
      v.x = S.dx * S.speed; v.z = S.dz * S.speed;
      const maxT = slope > 0.05 ? 1.8 : 1.0;
      if (S.t >= maxT || S.speed < spec.crouchSpeed + 0.6 || !alive) {
        this._slide = null; this.anim.slide = false;
        // slide -> sprint transition keeps the speed instead of bleeding down from crouch pace
        if (inp.sprint && mz > 0.3 && alive) { const k = Math.max(S.speed, spec.sprintSpeed) / Math.max(0.01, S.speed); v.x *= Math.min(k, 1.6); v.z *= Math.min(k, 1.6); }
      }
    } else {
      let accel;
      if (this.grounded) {
        // smoother ramp-up, quicker reversal, gentle stop
        const into = v.x * _wish.x + v.z * _wish.z;
        accel = hasInput ? (into < 0 ? MOVE.ACCEL_REVERSE : MOVE.ACCEL) : MOVE.DECEL;
      }
      else if (this.knocked) accel = hasInput ? 2 : 0.5;
      else accel = hasInput ? 11 : 1.5;
      if (this._slam) accel = 2;
      if (!this.grounded && this._airBoost > 0 && hasInput) {
        const wl = Math.hypot(_wish.x, _wish.z);
        if (wl > 1e-3 && wl < this._airBoost) _wish.multiplyScalar(this._airBoost / wl);
      }
      const dvx = _wish.x - v.x, dvz = _wish.z - v.z;
      const dl = Math.hypot(dvx, dvz);
      const maxDv = accel * dt;
      if (dl <= maxDv) { v.x = _wish.x; v.z = _wish.z; } else { v.x += dvx / dl * maxDv; v.z += dvz / dl * maxDv; }
    }

    // jump (coyote + buffer); jump at a ledge = vault/mantle; jump while airborne = ledge grab or jet burst
    this._coyote = this.grounded ? 0.1 : this._coyote - dt;
    this._jumpBuf = alive && inp.jump && !stunned ? 0.12 : this._jumpBuf - dt;
    this._jetCd = Math.max(0, this._jetCd - dt);
    this._mantleProbeT -= dt;
    let mdx = _fwd.x, mdz = _fwd.z;
    if (hasInput) { const wl = Math.hypot(_wish.x, _wish.z) || 1; mdx = _wish.x / wl; mdz = _wish.z / wl; }
    const jumpHeld = alive && !stunned && (inp.jumpHeld || inp.jump);
    if (jumpHeld && !H && !this._slam && this._mantleProbeT <= 0 && (inp.jump || mz > 0.2)) {
      this._mantleProbeT = 0.08;
      const fromAir = !this.grounded && this._coyote <= 0;
      if ((this.grounded || fromAir && v.y < 5) && this._tryMantle(mdx, mdz, fromAir)) { this._animTick(dt); return; }
    } else if (alive && !H && !this.grounded && this._coyote <= 0 && mz > 0.5 && v.y < 1.5 && !this.knocked && !this._slam && this._mantleProbeT <= 0) {
      // ledge grab polish: falling or topping a jump while pushing forward into a ledge grabs it without holding Space
      this._mantleProbeT = 0.1;
      if (this._tryMantle(mdx, mdz, true)) { this._animTick(dt); return; }
    }
    if (this._jumpBuf > 0 && this._coyote > 0 && !this._slam && !this.knocked) {
      const hs = Math.hypot(v.x, v.z);
      v.y = spec.jumpSpeed * (this.crouching && !this._slide && !this._roll ? 0.85 : 1);
      if (hs > spec.walkSpeed) this._airBoost = hs * 1.04;   // sprint/slide/roll-jump momentum carry
      this.grounded = false; this._coyote = 0; this._jumpBuf = 0;
      this.crouching = false;
      if (this._slide) { this._slide = null; this.anim.slide = false; }
      if (this._roll) this._roll = null;
    } else if (alive && !stunned && (inp.jump || inp.jet) && !this.grounded && this._coyote <= 0) {
      if (hasInput) { const wl = Math.hypot(_wish.x, _wish.z) || 1; this._tryJet(_wish.x / wl, _wish.z / wl); }
      else this._tryJet(_fwd.x, _fwd.z);
    }
    if (this.grounded) {
      this._airBoost = 0;
      this._jetRegenT -= dt;
      if (this._jetRegenT <= 0 && spec.jet) this.jetFuel = Math.min(1, this.jetFuel + spec.jet.regen * dt);
    }

    // ---- integrate horizontal ----
    const p = this.position;
    const r = spec.radius;
    _prev.copy(p);
    p.x += v.x * dt; p.z += v.z * dt;

    const hs = Math.hypot(v.x, v.z);
    if (w && this.grounded && hs > 0.3) {
      const dx = v.x / hs, dz = v.z / hs;
      const la = r + 0.08 + Math.min(0.25, hs * dt * 0.6);   // look a little further ahead at speed (smoother stairs)
      let g = this._support(p.x + dx * la, p.z + dz * la, p.y, 0);
      for (const ang of [0.6, -0.6]) {
        const ca = Math.cos(ang), sa = Math.sin(ang);
        const ex = dx * ca - dz * sa, ez = dx * sa + dz * ca;
        g = Math.max(g, this._support(p.x + ex * la * 0.9, p.z + ez * la * 0.9, p.y, 0));
      }
      if (g > p.y + 0.01 && g <= p.y + STEP_UP) p.y = g;
    }

    const height = this.crouching ? spec.height - 0.55 : spec.height;
    const ux = p.x, uz = p.z;
    if (w && w.resolveCollision) w.resolveCollision(p, r, height);
    if (w && w.bounds) {
      const b = w.bounds;
      p.x = clamp(p.x, b.minX + r, b.maxX - r);
      p.z = clamp(p.z, b.minZ + r, b.maxZ - r);
    }
    if (dt > 0) {
      const pushX = p.x - ux, pushZ = p.z - uz, pl = Math.hypot(pushX, pushZ);
      const ax = (p.x - _prev.x) / dt, az = (p.z - _prev.z) / dt;
      const want = Math.hypot(v.x, v.z), got = Math.hypot(ax, az);
      if (pl > 1e-5 && want > 0.05) {
        // wall slide: keep most of the speed along the wall instead of sticking (glancing hits barely slow you down)
        const nx = pushX / pl, nz = pushZ / pl, vn = v.x * nx + v.z * nz;
        if (vn < 0) {
          let tx = v.x - nx * vn, tz = v.z - nz * vn;
          const tl = Math.hypot(tx, tz), keep = tl / want;
          if (tl > 1e-3) {
            const f = keep > 0.3 ? Math.min(1, keep * 1.3) : keep;
            tx *= want * f / tl; tz *= want * f / tl;
          }
          // inside corners: don't keep pushing into the second wall
          if (got < Math.hypot(tx, tz) * 0.25) { tx = ax; tz = az; }
          v.x = tx; v.z = tz;
          if (this._slide && keep < 0.5) { this._slide = null; this.anim.slide = false; }
          if (this._roll && keep < 0.35) this._roll = null;
        }
      } else if ((Math.abs(ax - v.x) > 0.01 || Math.abs(az - v.z) > 0.01) && got < want) {
        v.x = ax; v.z = az; if (this._slide && got < want * 0.5) { this._slide = null; this.anim.slide = false; }
      }
    }

    // ---- vertical ----
    if (this._slam) {
      const S = this._slam;
      S.t += dt;
      if (S.state === 1 && v.y <= 0) { S.state = 2; v.y = -28; }
      if (S.state === 2) { v.y = Math.min(v.y, -28); v.x *= Math.exp(-6 * dt); v.z *= Math.exp(-6 * dt); }
      if (S.t > 2.5 || !alive) { this._slam = null; this.slamLanded = alive; }
      this.anim.slam = this._slam ? this._slam.state : 0;
    }
    const wasGrounded = this.grounded;
    if (!this.grounded && !this._dash) {
      v.y -= GRAVITY * dt;
      if (v.y > 0 && w && w.raycast) {
        _o.set(p.x, p.y + height - 0.1, p.z);
        const hit = w.raycast(_o, _d.set(0, 1, 0), v.y * dt + 0.12);
        if (hit && !hit.hitTerrain) v.y = 0;
      }
      p.y += v.y * dt;
    }
    const support = this._support(p.x, p.z, p.y, this.grounded ? r * 0.98 : r + 0.05);
    if (this.grounded) {
      if (support >= p.y - STEP_DOWN && support <= p.y + STEP_UP) { p.y = support; v.y = 0; }
      else if (support > p.y + STEP_UP) { /* shouldn't happen (groundY limits to feet+0.55) */ }
      else { this.grounded = false; v.y = Math.min(v.y, 0); }
    } else if (v.y <= 0 && support >= p.y - 0.001) {
      p.y = support; v.y = 0; this.grounded = true;
      if (this._slam) { this._slam = null; this.slamLanded = true; this.anim.slam = 0; }
    }
    if (!w) { if (p.y <= 0) { p.y = 0; v.y = 0; this.grounded = true; } }
    // fall tracking: landing roll on big drops, fall damage only above 8 m
    if (this.grounded) this._lastGroundY = p.y;
    if (!this.grounded) this._apexY = Math.max(this._apexY, p.y);
    else {
      if (!wasGrounded && alive) {
        const drop = this._apexY - p.y;
        const moving = Math.hypot(v.x, v.z) > 2.2;
        if (drop > 0.8) this.landKick = Math.max(this.landKick, clamp((drop - 0.8) / 5, 0, 1));
        if (drop > 4.5 && !H) {
          this.anim.roll = 1; this.anim.rollDir = 0; this.anim.rollSeq = (this.anim.rollSeq || 0) + 1;
          if (!moving) { v.x *= 0.3; v.z *= 0.3; }
        } else if (drop > 3.2 && !H && !moving) this._landSlow = 0.3;  // heavy flat-footed landing
        this.lastLanding = drop;
        if (drop > 8 && !H) {
          const dmg = (drop - 8) * 9 * (moving ? 0.6 : 1);
          this.lastFallDamage = dmg;
          this.damage(dmg, null);
        }
      }
      this._apexY = p.y;
    }

    this._sinceShot += dt;
    this._fireCd = Math.max(0, this._fireCd - dt);
    if (!this._spinTicked) this.spin = Math.max(0, this.spin - dt / Math.max(0.2, (W && W.def.spinUp) || 0.2) * 1.5);
    this._spinTicked = false;
    this._animTick(dt);
  }

  _animTick(dt) {
    const a = this.anim, v = this.velocity;
    const hsp = Math.hypot(v.x, v.z);
    a.speed = this._slide ? 0 : hsp;
    const stride = 1.35 + 0.13 * hsp;
    if (this.grounded && !this._slide) a.phase = (a.phase + hsp / stride * Math.PI * dt) % (Math.PI * 200);
    _fwd.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    _right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    if (hsp > 0.2) {
      const lf = v.x * _fwd.x + v.z * _fwd.z, lr = v.x * _right.x + v.z * _right.z;
      a.moveDir = Math.atan2(-lr, lf);
    }
    const W = this.weapon;
    a.aiming = this.aiming;
    a.sprint = this.sprinting;
    a.firing = this._sinceShot < 0.2;
    a.recoil = Math.max(0, a.recoil - dt * 8);
    a.flinch = Math.max(0, a.flinch - dt * 5);
    a.spin = this.spin;
    a.dead = !this.alive;
    a.jet = Math.max(0, a.jet - dt * 2.5);
    a.tumble = this.knocked && !this.grounded && this.alive ? 1 : 0;
    a.swap = this.swapT;
    a.reload = !!(W && W.reloading);
    a.charge = W && W.charging ? W.charge : 0;
    a.roll = Math.max(0, (a.roll || 0) - dt * 4);
    a.slide = !!this._slide;
    a.ladder = !!this._ladder; a.zip = !!this._zip; a.grapple = !!this._grapple;
    this.landKick = Math.max(0, this.landKick - dt * 2.6);
  }

  /** Current bolt spread (radians) for this frame's stance (+ bloom). */
  currentSpread() {
    const w = this.wdef();
    let s = this.aiming ? w.aimSpread : w.spread;
    const sp = Math.hypot(this.velocity.x, this.velocity.z);
    s *= 1 + clamp(sp / this.spec.sprintSpeed, 0, 1) * (this.aiming ? 0.5 : 0.8);
    if (!this.grounded) s *= 1.8;
    if (this.crouching && !this._slide) s *= 0.7;
    if (this._slide) s *= 1.4;
    return s + (this.bloom || 0) * (this.aiming ? 0.45 : 1);
  }

  /**
   * Weapon trigger logic for the active slot: fire modes (auto / semi / burst / pump / bolt / charge / spin-up),
   * heat or charge-cell magazines with reload, swap delay. Call once per frame. Returns the number of shots to fire
   * this frame (pellet weapons: each shot = def.pellets bolts). For charge weapons this.lastCharge holds 0..1.
   */
  weaponTick(dt, triggerHeld, reloadReq = false) {
    const W = this.weapon;
    const pressed = triggerHeld && !this._triggerPrev;
    const released = !triggerHeld && this._triggerPrev;
    this._triggerPrev = !!triggerHeld;
    this.lastCharge = 1;
    if (!W || !this.alive) { if (W) { W.charging = false; W.charge = 0; } return 0; }
    if (this._roll || this._ladder || this._grapple || this._mantle) { W.charging = false; W.charge = 0; return 0; } // hands busy
    const d = W.def;
    if (reloadReq && this.swapT <= 0) W.startReload();
    if (this.swapT > 0 || W.reloading) { W.charging = false; W.charge = 0; W.burstLeft = 0; return 0; }
    if (W.usesMag && W.mag <= 0 && W.burstLeft <= 0) {
      if (pressed || triggerHeld) { if (!W.startReload() && pressed) this.dryFire = (this.dryFire || 0) + 1; }
      return 0;
    }
    if (d.type === 'spin') {
      this._spinTicked = true;
      if (triggerHeld && !W.overheated) this.spin = Math.min(1, this.spin + dt / d.spinUp);
      else this.spin = Math.max(0, this.spin - dt / d.spinUp * 1.5);
      if (this.spin < 1) return 0;
    }
    if (W.overheated) { W.charging = false; W.charge = 0; return 0; }
    if (this.sprinting && W.burstLeft <= 0) {
      if (triggerHeld) this._sinceShot = 0.0; // pressing fire breaks sprint next frame
      return 0;
    }
    let shots = 0;
    switch (d.type) {
      case 'auto': case 'spin': {
        while (triggerHeld && W.cd <= 0 && shots < 3 && W.hasAmmo()) { shots++; W.cd += 1 / d.rate; this.registerShot(W); }
        if (!triggerHeld && W.cd < 0) W.cd = 0;
        break;
      }
      case 'burst': {
        if (pressed && W.cd <= 0 && W.burstLeft <= 0) { W.burstLeft = d.burst || 3; W.burstT = 0; }
        if (W.burstLeft > 0) {
          W.burstT -= dt;
          while (W.burstT <= 0 && W.burstLeft > 0) {
            if (!W.hasAmmo()) { W.burstLeft = 0; break; }
            shots++; W.burstLeft--; W.burstT += d.burstGap; this.registerShot(W);
          }
          if (W.burstLeft <= 0) W.cd = 1 / d.rate;
        }
        break;
      }
      case 'charge': {
        if (triggerHeld && W.cd <= 0) { W.charging = true; W.charge = Math.min(1, W.charge + dt / d.chargeTime); }
        else if (released && W.charging) {
          const c = Math.max(0.15, W.charge);
          this.lastCharge = c; W.charging = false; W.charge = 0; W.cd = 1 / d.rate;
          shots = 1; this.registerShot(W, c);
        } else if (!triggerHeld) { W.charging = false; W.charge = 0; }
        break;
      }
      default: { // semi / pump / bolt
        if (pressed && W.cd <= 0) { shots = 1; W.cd = 1 / d.rate; if (d.type !== 'semi') W.cycleT = 1 / d.rate; this.registerShot(W); }
      }
    }
    if (W.cd < -0.1) W.cd = -0.1;
    return shots;
  }

  /** Bookkeeping for one shot: ammo/heat, bloom, camera recoil impulse, anim. */
  registerShot(W = this.weapon, charge = 1) {
    if (!W) return;
    const d = W.def;
    W.consume(charge);
    this.bloom = Math.min(d.bloomMax || 0, (this.bloom || 0) + (d.bloom || 0));
    this._sinceShot = 0;
    this.sprinting = false;
    const rc = d.recoil || { up: 0.005, side: 0.002, kick: 1 };
    const k = (this.crouching ? 0.75 : 1) * (this.aiming ? 0.8 : 1) * (d.type === 'charge' ? 0.4 + 0.6 * charge : 1);
    this.recoilOut.p += rc.up * (0.85 + Math.random() * 0.3) * k;
    this.recoilOut.y += rc.side * (Math.sin(W.shots * 1.9) * 0.7 + (Math.random() - 0.5) * 0.9) * k;
    this.anim.recoil = rc.kick ?? 1;
    this.anim.firing = true;
  }

  damage(amount, fromPos) {
    if (!this.alive) return { hp: this.hp, killed: false };
    this.hp = Math.max(0, this.hp - amount);
    this.anim.flinch = Math.min(1, 0.4 + amount / 60);
    if (fromPos) {
      this.lastDamageFrom = (this.lastDamageFrom || new THREE.Vector3()).copy(fromPos);
    }
    if (this.hp <= 0) {
      this.alive = false;
      this.anim.dead = true;
      this.sprinting = false;
      this.aiming = false;
      // fall away from the attacker: attacker in front -> fall backward (+1)
      if (fromPos) {
        const dx = fromPos.x - this.position.x, dz = fromPos.z - this.position.z;
        const fwdDot = dx * -Math.sin(this.yaw) + dz * -Math.cos(this.yaw);
        this.anim.deathDir = fwdDot >= 0 ? 1 : -1;
      } else this.anim.deathDir = 0;
      return { hp: 0, killed: true };
    }
    return { hp: this.hp, killed: false };
  }

  respawn(position, yaw = 0) {
    if (position) this.position.copy(position);
    this.velocity.set(0, 0, 0);
    this.yaw = yaw; this.pitch = 0;
    this.hp = this.spec.hp;
    this.alive = true;
    this.grounded = true;
    this.crouching = false; this.sprinting = false; this.aiming = false;
    if (!this.spec.hero) this._applyLoadout(sanitizeLoadout(this.classKey, this.loadoutPrefs && this.loadoutPrefs[this.classKey]));
    this.spin = 0; this.bloom = 0; this.recoilOut.p = this.recoilOut.y = 0;
    this._slide = null; this._mantle = null; this._apexY = this.position.y;
    this.grenades = this.spec.grenades ?? (THROWABLES[this.throwable] || THROWABLES.thermal).count;
    this._roll = null; this._ladder = null; this._zip = null; this._grapple = null; this.rollCd = 0; this.gadgetCd = Math.min(this.gadgetCd || 0, 4);
    this.landKick = 0; this._landSlow = 0; this._slideBuf = 0; this.supp = 0; this._ionT = 0; this._burnT = 0;
    this.jetFuel = 1; this.knocked = false; this.knockT = 0; this._jetCd = 0; this._jetRegenT = 0; this._airBoost = 0;
    this._dash = null; this._slam = null; this.slamLanded = false;
    if (this.spec.hero) this.hero = newHeroState();
    this._crouchT = 0; this._fireCd = 0; this._sinceShot = 99; this._jumpBuf = 0; this._coyote = 0;
    this.lastDamageFrom = null;
    Object.assign(this.anim, { speed: 0, firing: false, aiming: false, dead: false, recoil: 0, flinch: 0, spin: 0, sprint: false, deathDir: 0,
      jet: 0, tumble: 0, guard: false, dash: false, slam: 0, swing: -1, combo: 0, swap: 0, reload: false, slide: false, mantle: -1, roll: 0, fling: false,
      ladder: false, zip: false, grapple: false, rollDir: 0 });
    if (this.world && this.world.groundY) {
      const g = this.world.groundY(this.position.x, this.position.z, this.position.y + 1);
      if (Number.isFinite(g)) this.position.y = g;
    }
    this._apexY = this.position.y;
  }
}
Object.assign(Soldier.prototype, sharedMethods);

// ---------------------------------------------------------------------------------------------------------------
// PlayerController: input + third-person camera
// ---------------------------------------------------------------------------------------------------------------
const _camPivot = new THREE.Vector3(), _camFwd = new THREE.Vector3(), _camRight = new THREE.Vector3();
const _camShoulder = new THREE.Vector3(), _camWant = new THREE.Vector3(), _camDir = new THREE.Vector3();

export class PlayerController {
  constructor(domElement) {
    this.dom = domElement || (typeof document !== 'undefined' ? document.body : null);
    this.enabled = true;
    this.yaw = 0;
    this.pitch = 0;
    this.sensitivity = 0.0022;          // rad per pixel
    this.invertY = false;
    this.aimSensitivityScale = true;    // scale look speed by zoom when aiming
    this.baseFov = null;                // captured from the camera on first updateCamera
    this.crouchToggled = false;
    this.shoulder = 1;                  // +1 right shoulder, -1 left (V / Alt swaps)
    this.breath = 1;                    // hold-breath stamina (Shift while scoped)
    this.breathHeld = false;
    this._breathLock = false;
    this.adsT = 0;                      // 0..1 ADS transition (HUD scope overlay)
    this.scoped = false;                // current sight is a scope (4x/8x)
    this._recoilAcc = 0; this._recoilRate = 0.06;
    this._swayT = Math.random() * 10;

    this.keys = new Set();
    this._fire = false; this._aim = false;
    this._edges = { jump: false, grenade: false, crouch: false, fire: false, dash: false, slam: false, hero: false, recon: false, orbital: false,
      slot: -1, slotToggle: false, reload: false, interact: false, slide: false, gadget: false, roll: false, rollKey: null };
    this._lastTap = { code: null, t: -1e9 };
    this.doubleTapRoll = true;
    this._aimingNow = false;
    this._zoomRatio = 1;
    this._wheelT = 0;

    // camera smoothing state
    this._pivot = new THREE.Vector3();
    this._pivotInit = false;
    this._dist = 3.2;
    this._side = 0.6;
    this._orbit = 0;
    this._fovCur = null;

    this._onMouseMove = (e) => {
      if (!this.enabled || !this.locked) return;
      const s = this.sensitivity * (this.aimSensitivityScale && this._aimingNow ? this._zoomRatio : 1);
      this.yaw = wrapAngle(this.yaw - (e.movementX || 0) * s);
      const dp = -(e.movementY || 0) * s * (this.invertY ? -1 : 1);
      if (dp < 0 && this._recoilAcc > 0) this._recoilAcc = Math.max(0, this._recoilAcc + dp); // pulling down eats recoil
      this.pitch = clamp(this.pitch + dp, -PITCH_LIMIT, PITCH_LIMIT);
    };
    this._onMouseDown = (e) => {
      if (!this.enabled) return;
      if (!this.locked) { this.requestLock(); return; }
      if (e.button === 0) { this._fire = true; this._edges.fire = true; }
      if (e.button === 2) this._aim = true;
    };
    this._onMouseUp = (e) => {
      if (e.button === 0) this._fire = false;
      if (e.button === 2) this._aim = false;
    };
    this._onWheel = (e) => {
      if (!this.enabled || !this.locked) return;
      const t = nowMs();
      if (t - this._wheelT < 140 || Math.abs(e.deltaY || 0) < 1) return;
      this._wheelT = t;
      this._edges.slotToggle = true;
    };
    this._onContext = (e) => { e.preventDefault(); };
    this._onKeyDown = (e) => {
      if (!this.enabled) return;
      const c = e.code;
      if (c === 'Space' || c === 'Tab' || c === 'ControlLeft' || c === 'ControlRight' || c === 'AltLeft' || c === 'AltRight') e.preventDefault();
      if (e.repeat) return;
      this.keys.add(c);
      if (c === 'Space') this._edges.jump = true;
      if (c === 'KeyF') this._edges.fire = true; // F = alternate fire button
      if (c === 'KeyG') this._edges.grenade = true;
      if (c === 'KeyQ') this._edges.dash = true;
      if (c === 'KeyE') this._edges.slam = true;
      if (c === 'KeyH') this._edges.hero = true;
      if (c === 'KeyR') this._edges.reload = true;
      if (c === 'KeyX') this._edges.interact = true;
      if (c === 'Digit1' || c === 'Numpad1') this._edges.slot = 0;
      if (c === 'Digit2' || c === 'Numpad2') this._edges.slot = 1;
      if (c === 'KeyV') this.shoulder = -this.shoulder;
      if (c === 'AltLeft' || c === 'AltRight') { this._edges.roll = true; this._edges.rollKey = null; }
      if (c === 'Digit3' || c === 'Numpad3') this._edges.gadget = true;
      if (c === 'KeyW' || c === 'KeyA' || c === 'KeyS' || c === 'KeyD') {
        const t = nowMs();
        if (this.doubleTapRoll && this._lastTap.code === c && t - this._lastTap.t < 260) { this._edges.roll = true; this._edges.rollKey = c; this._lastTap.t = -1e9; }
        else { this._lastTap.code = c; this._lastTap.t = t; }
      }
      if (c === 'Digit4' || c === 'Numpad4') this._edges.recon = true;
      if (c === 'Digit5' || c === 'Numpad5') this._edges.orbital = true;
      // Z or Ctrl = crouch toggle; while sprinting (Shift + W) it is a slide instead (groundmode toggles crouch if no slide started)
      if (c === 'KeyZ' || c === 'ControlLeft' || c === 'ControlRight') {
        const sprintHeld = (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight')) && this.keys.has('KeyW');
        if (sprintHeld && !this.crouchToggled) this._edges.slide = true;
        else this.crouchToggled = !this.crouchToggled;
      }
      if ((c === 'ShiftLeft' || c === 'ShiftRight')) this.crouchToggled = false;
    };
    this._onKeyUp = (e) => { this.keys.delete(e.code); };
    this._onBlur = () => { this.keys.clear(); this._fire = false; this._aim = false; };
    this._onLockChange = () => { if (!this.locked) { this._fire = false; this._aim = false; } };

    if (this.dom && this.dom.addEventListener) {
      this.dom.addEventListener('mousedown', this._onMouseDown);
      this.dom.addEventListener('contextmenu', this._onContext);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('mousemove', this._onMouseMove);
      window.addEventListener('mouseup', this._onMouseUp);
      window.addEventListener('keydown', this._onKeyDown);
      window.addEventListener('keyup', this._onKeyUp);
      window.addEventListener('blur', this._onBlur);
      window.addEventListener('wheel', this._onWheel, { passive: true });
    }
    if (typeof document !== 'undefined') document.addEventListener('pointerlockchange', this._onLockChange);
  }

  get locked() { return typeof document !== 'undefined' && !!this.dom && document.pointerLockElement === this.dom; }
  requestLock() {
    if (!this.dom || !this.dom.requestPointerLock) return;
    try { const r = this.dom.requestPointerLock(); if (r && r.catch) r.catch(() => {}); } catch (_) { /* ignore */ }
  }
  exitLock() { if (typeof document !== 'undefined' && document.pointerLockElement) document.exitPointerLock(); }

  setEnabled(b) { this.enabled = !!b; if (!b) this._onBlur(); }
  /** Snap the look angles (e.g. on respawn). */
  setLook(yaw, pitch = 0) { this.yaw = yaw; this.pitch = pitch; this._pivotInit = false; this._recoilAcc = 0; }

  /** Camera recoil from a shot (pitch up, yaw jitter). Auto-recovers unless the player pulls down themselves. */
  addRecoil(p, y, recoverRate) {
    if (!(p || y)) return;
    this.pitch = clamp(this.pitch + p, -PITCH_LIMIT, PITCH_LIMIT);
    this.yaw = wrapAngle(this.yaw + y);
    this._recoilAcc = Math.min(0.25, this._recoilAcc + p);
    if (recoverRate) this._recoilRate = recoverRate;
  }

  sample() {
    const k = this.keys, on = this.enabled;
    const has = (c) => on && k.has(c);
    const moveX = (has('KeyD') ? 1 : 0) - (has('KeyA') ? 1 : 0);
    const moveZ = (has('KeyW') ? 1 : 0) - (has('KeyS') ? 1 : 0);
    const sprint = has('ShiftLeft') || has('ShiftRight');
    const E = this._edges;
    const out = {
      moveX, moveZ, yaw: this.yaw, pitch: this.pitch,
      jump: on && E.jump, jumpHeld: has('Space'),
      sprint,
      crouch: on && this.crouchToggled,
      slide: on && E.slide,
      aim: on && (this._aim || this.keys.has('KeyC')),
      fire: on && (this._fire || this.keys.has('KeyF')),
      fireEdge: on && E.fire,
      grenade: on && E.grenade,
      dash: on && E.dash,
      slam: on && E.slam,
      hero: on && E.hero,
      recon: on && E.recon,
      orbital: on && E.orbital,
      orbitalHeld: has('Digit5') || has('Numpad5'),
      scoreboard: has('Tab'),
      slot: on ? E.slot : -1,
      slotToggle: on && E.slotToggle,
      reload: on && E.reload,
      interact: on && E.interact,
      interactHeld: has('KeyX'),
      gadget: on && E.gadget,
      roll: on && E.roll,
      rollX: E.rollKey === 'KeyA' ? -1 : E.rollKey === 'KeyD' ? 1 : E.rollKey ? 0 : null,
      rollZ: E.rollKey === 'KeyW' ? 1 : E.rollKey === 'KeyS' ? -1 : E.rollKey ? 0 : null,
    };
    E.gadget = E.roll = false; E.rollKey = null;
    E.jump = E.grenade = E.fire = false;
    E.dash = E.slam = E.hero = E.recon = E.orbital = false;
    E.slot = -1; E.slotToggle = E.reload = E.interact = E.slide = false;
    this._aimingNow = out.aim;
    return out;
  }

  /** Over-the-shoulder third-person camera with per-sight ADS (scopes go to the eye), sway, hold-breath and recoil recovery. */
  updateCamera(camera, soldier, world, dt, aiming) {
    dt = Math.min(Math.max(dt || 0, 0), 0.1);
    if (this.baseFov === null) this.baseFov = camera.fov;
    if (this._fovCur === null) this._fovCur = camera.fov;
    const spec = soldier.spec;
    const dead = soldier.alive === false;
    aiming = !!aiming && !dead;
    this._aimingNow = aiming;
    const wd = soldier.wdef ? soldier.wdef() : spec.weapon;
    const sight = (wd && wd.zoomSight) || SIGHTS.iron;
    const scoped = !!sight.scoped && !spec.melee;
    this.scoped = scoped;
    this.adsT = damp(this.adsT, aiming ? 1 : 0, scoped ? 17 : 15, dt);

    // recoil recovery (only what the player hasn't already pulled down)
    if (this._recoilAcc > 0) {
      const r = Math.min(this._recoilAcc, (this._recoilRate || 0.06) * dt * (1 + this._recoilAcc * 20));
      this._recoilAcc -= r; this.pitch = clamp(this.pitch - r, -PITCH_LIMIT, PITCH_LIMIT);
    }

    // pivot: soldier eye height, smoothed vertically (step-ups, crouch), tight horizontally
    const eyeY = soldier.eyePosition(_camPivot).y;
    if (!this._pivotInit) { this._pivot.copy(_camPivot); this._pivotInit = true; this._dist = aiming ? 1.6 : 3.2; }
    else {
      const kh = 1 - Math.exp(-40 * dt), kv = 1 - Math.exp(-(scoped && aiming ? 30 : 14) * dt);
      if (this._pivot.distanceTo(_camPivot) > 6) this._pivot.copy(_camPivot);
      this._pivot.x += (_camPivot.x - this._pivot.x) * kh;
      this._pivot.z += (_camPivot.z - this._pivot.z) * kh;
      this._pivot.y += (eyeY - this._pivot.y) * kv;
    }

    const baseDist = spec.camDist || 3.2;
    const sideBase = (spec.camSide || 0.6) * this.shoulder;
    let yaw = this.yaw, pitch = this.pitch;
    let wantDist = aiming ? (scoped ? 0.02 : 1.55) : baseDist, wantSide = aiming ? (scoped ? 0 : 0.5 * this.shoulder) : sideBase;
    if (dead) {
      this._orbit += dt * 0.35;
      yaw = soldier.yaw + Math.PI * 0.25 + this._orbit;
      pitch = -0.45;
      wantDist = 5; wantSide = 0;
      this._pivot.y = damp(this._pivot.y, soldier.position.y + 0.6, 3, dt);
    } else this._orbit = 0;

    // scope sway + hold breath (Shift while scoped)
    this._swayT += dt;
    const wantBreath = scoped && aiming && this.adsT > 0.7 && (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight'));
    if (this.breath <= 0) this._breathLock = true;
    if (this._breathLock && this.breath > 0.35) this._breathLock = false;
    this.breathHeld = wantBreath && !this._breathLock;
    this.breath = clamp(this.breath + (this.breathHeld ? -dt / 4 : dt / 3), 0, 1);
    if (scoped && !dead && this.adsT > 0.05) {
      const amp = (sight.sway || 0.0015) * this.adsT * (this.breathHeld ? 0.1 : this._breathLock ? 1.8 : 1)
        * (soldier.crouching ? 0.6 : 1) * (1 + Math.min(1, Math.hypot(soldier.velocity.x, soldier.velocity.z) / 3));
      const t = this._swayT;
      yaw += Math.sin(t * 0.9) * amp * 1.2 + Math.sin(t * 2.3) * amp * 0.3;
      pitch += Math.sin(t * 1.4 + 1.1) * amp * 0.8;
    }

    // suppression: incoming near-misses shake the aim a little
    if (!dead && soldier.supp > 0.02) {
      const sa = 0.006 * soldier.supp * (aiming ? 0.7 : 1), t = this._swayT;
      yaw += Math.sin(t * 7.3) * sa + Math.sin(t * 13.1) * sa * 0.4; pitch += Math.sin(t * 9.7 + 0.6) * sa * 0.8;
    }
    _camFwd.set(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
    _camRight.set(Math.cos(yaw), 0, -Math.sin(yaw));

    // side offset with wall check (either shoulder)
    this._side = damp(this._side, wantSide, aiming && scoped ? 22 : 10, dt);
    let side = this._side;
    if (world && world.raycast && Math.abs(side) > 0.01) {
      _camDir.copy(_camRight).multiplyScalar(Math.sign(side));
      const hit = world.raycast(this._pivot, _camDir, Math.abs(side) + 0.25);
      if (hit) side = Math.sign(side) * Math.max(0, Math.min(Math.abs(side), hit.dist - 0.25));
    }
    _camShoulder.copy(this._pivot).addScaledVector(_camRight, side);
    if (!dead) _camShoulder.y += (0.08 + (spec.camUp || 0)) * (1 - (scoped ? this.adsT : 0));
    if (!dead && soldier.landKick > 0) _camShoulder.y -= 0.24 * soldier.landKick * soldier.landKick * (aiming ? 0.4 : 1);   // landing dip

    // boom length: shrink instantly on obstruction, recover smoothly
    let allowed = wantDist;
    _camDir.copy(_camFwd).negate();
    if (world && world.raycast && wantDist > 0.05) {
      const hit = world.raycast(_camShoulder, _camDir, wantDist + 0.3);
      if (hit) allowed = Math.max(0.25, hit.dist - 0.3);
    }
    if (allowed < this._dist) this._dist = scoped && aiming ? damp(this._dist, allowed, 22, dt) : allowed;
    else this._dist = damp(this._dist, allowed, aiming ? 14 : 6, dt);
    _camWant.copy(_camShoulder).addScaledVector(_camDir, this._dist);
    if (world && world.heightAt) {
      const h = world.heightAt(_camWant.x, _camWant.z) + 0.25;
      if (_camWant.y < h) _camWant.y = h;
    }
    camera.position.copy(_camWant);
    camera.quaternion.setFromEuler(_eu.set(pitch, yaw, 0, 'YXZ'));

    const zoom = spec.melee ? 1 : (sight.zoom || 1.3);
    const targetFov = aiming ? fovForZoom(this.baseFov, zoom) : this.baseFov;
    this._fovCur = damp(this._fovCur, targetFov, scoped ? 18 : 15, dt);
    this._zoomRatio = Math.tan(this._fovCur * DEG / 2) / Math.tan(this.baseFov * DEG / 2);
    if (Math.abs(camera.fov - this._fovCur) > 0.01) { camera.fov = this._fovCur; camera.updateProjectionMatrix(); }
  }

  /** Chase / turret camera for vehicles. pivot = world point to orbit, opts {dist, up, side, zoom, minPitch, maxPitch}. */
  updateVehicleCamera(camera, pivot, world, dt, opts = {}) {
    dt = Math.min(Math.max(dt || 0, 0), 0.1);
    if (this.baseFov === null) this.baseFov = camera.fov;
    if (this._fovCur === null) this._fovCur = camera.fov;
    this.scoped = false; this.adsT = damp(this.adsT, 0, 14, dt);
    this.pitch = clamp(this.pitch, opts.minPitch ?? -0.7, opts.maxPitch ?? 0.6);
    if (!this._pivotInit) { this._pivot.copy(pivot); this._pivotInit = true; this._dist = opts.dist || 6; }
    else {
      const k = 1 - Math.exp(-25 * dt);
      if (this._pivot.distanceTo(pivot) > 8) this._pivot.copy(pivot);
      this._pivot.lerp(pivot, k);
    }
    const yaw = this.yaw, pitch = this.pitch;
    _camFwd.set(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
    _camRight.set(Math.cos(yaw), 0, -Math.sin(yaw));
    _camShoulder.copy(this._pivot).addScaledVector(_camRight, opts.side || 0);
    _camShoulder.y += opts.up || 1.5;
    const zoomed = (opts.zoom || 1) > 1.01;
    const wantDist = zoomed ? (opts.zoomDist ?? (opts.dist || 6) * 0.5) : (opts.dist || 6);
    let allowed = wantDist;
    _camDir.copy(_camFwd).negate();
    if (world && world.raycast) {
      const hit = world.raycast(_camShoulder, _camDir, wantDist + 0.3);
      if (hit) allowed = Math.max(0.4, hit.dist - 0.3);
    }
    if (allowed < this._dist) this._dist = allowed; else this._dist = damp(this._dist, allowed, 5, dt);
    _camWant.copy(_camShoulder).addScaledVector(_camDir, this._dist);
    if (world && world.heightAt) { const h = world.heightAt(_camWant.x, _camWant.z) + 0.35; if (_camWant.y < h) _camWant.y = h; }
    camera.position.copy(_camWant);
    camera.quaternion.setFromEuler(_eu.set(pitch, yaw, 0, 'YXZ'));
    const targetFov = fovForZoom(this.baseFov, opts.zoom || 1);
    this._fovCur = damp(this._fovCur, targetFov, 12, dt);
    this._zoomRatio = Math.tan(this._fovCur * DEG / 2) / Math.tan(this.baseFov * DEG / 2);
    this._aimingNow = zoomed;
    if (Math.abs(camera.fov - this._fovCur) > 0.01) { camera.fov = this._fovCur; camera.updateProjectionMatrix(); }
  }

  /** Ray through the crosshair. Origin is advanced to the pivot's depth so geometry behind the player is ignored. */
  crosshairRay(camera, outOrigin, outDir) {
    camera.getWorldDirection(outDir);
    outOrigin.copy(camera.position);
    if (this._pivotInit) {
      const t = _tmp.copy(this._pivot).sub(camera.position).dot(outDir);
      if (t > 0) outOrigin.addScaledVector(outDir, t);
    }
    return { origin: outOrigin, dir: outDir };
  }

  dispose() {
    if (this.dom && this.dom.removeEventListener) {
      this.dom.removeEventListener('mousedown', this._onMouseDown);
      this.dom.removeEventListener('contextmenu', this._onContext);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('mousemove', this._onMouseMove);
      window.removeEventListener('mouseup', this._onMouseUp);
      window.removeEventListener('keydown', this._onKeyDown);
      window.removeEventListener('keyup', this._onKeyUp);
      window.removeEventListener('blur', this._onBlur);
      window.removeEventListener('wheel', this._onWheel);
    }
    if (typeof document !== 'undefined') document.removeEventListener('pointerlockchange', this._onLockChange);
    this.exitLock();
  }
}

// ---------------------------------------------------------------------------------------------------------------
// RemoteSoldier: network proxy (interpolated ~100 ms behind, like net.js RemoteShip)
// ---------------------------------------------------------------------------------------------------------------
const R_DELAY_MS = 100, R_BUFFER_MS = 1000, R_MAX_EXTRAP_MS = 150, R_SNAP_DIST = 6;
const _RP = [0, 0, 0], _RV = [0, 0, 0], _RO = [0, 0, 0];
const r3 = (x) => Math.round(x * 1000) / 1000;

export class RemoteSoldier {
  /** opts: { id, name, delayMs } */
  constructor(classKey, team, opts = {}) {
    this.id = opts.id ?? ('r' + (_idSeq++));
    this.name = opts.name || 'RIVAL';
    this.isRemote = true;
    this.isBot = !!opts.isBot;
    this.team = team === 'red' ? 'red' : 'blue';
    this.classKey = CLASSES[classKey] ? classKey : 'TROOPER';
    this.spec = CLASSES[this.classKey];
    // interpolation: shared StreamTiming (net.timing('state') / ('snap')) when attached, else a fixed-delay local one
    this._ownTiming = !opts.timing;
    this.timing = opts.timing || new LocalTiming(opts.delayMs ?? R_DELAY_MS);
    this.track = new InterpTrack({ maxExtrapMs: R_MAX_EXTRAP_MS, snapDist: R_SNAP_DIST, bufferMs: R_BUFFER_MS });
    this.smoother = new ErrorSmoother({ decay: 12, snapDist: 4 });
    this.history = new PoseHistory();
    this.renderT = -Infinity; // sender-clock time currently displayed (lag-compensated hit claims)
    this.interpMode = 'empty';
    this._teleport = false;
    this.position = new THREE.Vector3();
    this.velocity = new THREE.Vector3();
    this.yaw = 0; this.pitch = 0;
    this.hp = this.spec.hp; this.alive = true;
    this.grounded = true; this.crouching = false; this.sprinting = false; this.aiming = false;
    this.heat = 0; this.overheated = false; this.grenades = 2;
    this.anim = { phase: 0, speed: 0, firing: false, aiming: false, dead: false, recoil: 0, moveDir: 0, spin: 0, flinch: 0, sprint: false, deathDir: 0,
      jet: 0, jetSeq: 0, tumble: 0, guard: false, dash: false, slam: 0, swing: -1, combo: 0, swingId: 0,
      swap: 0, reload: false, slide: false, mantle: -1, roll: 0, fling: false, ladder: false, zip: false, grapple: false, rollDir: 0 };
    this.hero = null;
    this.grappleAnchor = null;
    this.weaponKey = (this.spec.weapon && this.spec.weapon.key) || null;
    this.vehicle = null; this.seat = -1;
    this.jetFuel = 1;
    this._siInit = false;
    this.hasState = false;
    this.lastRecvTime = 0;
    this._crouchT = 0;
    this._lastUpdate = null;
    this._recoilT = 0;
  }

  /** Attach a shared StreamTiming (Net feeds it; the proxy stops feeding its own). */
  setTiming(timing) { if (timing && timing !== this.timing) { this.timing = timing; this._ownTiming = false; } }
  get delayMs() { return this.timing.delay; }
  set delayMs(v) { if (this._ownTiming) this.timing.delay = v; }
  get _buf() { return this.track.buf; }

  static pack(s) {
    const a = s.anim || {};
    return {
      t: Math.round(nowMs()),
      p: [r3(s.position.x), r3(s.position.y), r3(s.position.z)],
      y: r3(s.yaw), pi: r3(s.pitch),
      v: [r3(s.velocity.x), r3(s.velocity.y), r3(s.velocity.z)],
      hp: Math.round(s.hp * 10) / 10, a: s.alive ? 1 : 0, c: s.crouching ? 1 : 0, cl: s.classKey,
      f: a.firing ? 1 : 0, s: Math.round((a.speed || 0) * 100) / 100,
      am: a.aiming ? 1 : 0, g: s.grounded ? 1 : 0, sp: s.sprinting ? 1 : 0, sn: Math.round((a.spin || 0) * 100) / 100,
      j: Math.round((a.jet || 0) * 100) / 100, tb: a.tumble > 0.5 ? 1 : 0,
      gd: a.guard ? 1 : 0, ds: a.dash ? 1 : 0, sl: a.slam || 0, si: a.swingId || 0, cb: a.combo || 0,
      w: s.weaponKey || undefined, sd: a.slide ? 1 : 0, mt: a.mantle >= 0 ? 1 : 0, rl: a.reload ? 1 : 0, sw: a.swap > 0 ? 1 : 0,
      ro: a.roll > 0.5 ? 1 : 0, fl: a.fling ? 1 : 0, ch: a.charge ? Math.round(a.charge * 100) / 100 : undefined,
      rd: a.roll > 0.5 && a.rollDir ? Math.round(a.rollDir * 100) / 100 : undefined,
      ld: a.ladder ? 1 : undefined, zp: a.zip ? 1 : undefined, gp: a.grapple ? 1 : undefined,
      gt: a.grapple && s._grapple ? [r3(s._grapple.anchor.x), r3(s._grapple.anchor.y), r3(s._grapple.anchor.z)] : undefined,
    };
  }

  pushState(s, recvMs = nowMs()) {
    if (!s || !s.p) return;
    const t = typeof s.t === 'number' ? s.t : recvMs;
    if (this._ownTiming) this.timing.onPacket(t, recvMs);
    if (s.a !== undefined && s.a && !this.alive && this.hasState) { this.track.reset(); this._teleport = true; } // respawn: don't sweep
    const snap = this.track.push(t, s.p, s.v || null, { yaw: s.y || 0, pitch: s.pi || 0, s });
    if (!snap) return; // stale / duplicate

    // discrete fields apply immediately
    if (s.cl && s.cl !== this.classKey && CLASSES[s.cl]) { this.classKey = s.cl; this.spec = CLASSES[s.cl]; this.weaponKey = (this.spec.weapon && this.spec.weapon.key) || null; }
    if (s.w && WEAPONS[s.w]) this.weaponKey = s.w;
    const an = this.anim;
    an.slide = !!s.sd; an.mantle = s.mt ? 0.5 : -1; an.reload = !!s.rl; an.swap = s.sw ? 1 : 0; an.charge = s.ch || 0;
    if (s.ro) { an.roll = 1; an.rollDir = s.rd || 0; }
    if (s.fl) an.fling = true;
    an.ladder = !!s.ld; an.zip = !!s.zp; an.grapple = !!s.gp;
    this.grappleAnchor = s.gt ? s.gt : null;
    if (s.hp !== undefined) this.hp = s.hp;
    if (s.a !== undefined) {
      const alive = !!s.a;
      this.alive = alive;
    }
    this.crouching = !!s.c;
    this.anim.firing = !!s.f;
    this.anim.aiming = this.aiming = !!s.am;
    this.grounded = s.g === undefined ? true : !!s.g;
    this.sprinting = this.anim.sprint = !!s.sp;
    this.anim.dead = !this.alive;
    this.applyHeroFlags(s);
    this.lastRecvTime = recvMs;
    if (!this.hasState) { this.hasState = true; this.position.set(s.p[0], s.p[1], s.p[2]); this.yaw = s.y || 0; this.pitch = s.pi || 0; }
  }

  update(now = nowMs()) {
    const dt = this._lastUpdate === null ? 0 : clamp((now - this._lastUpdate) / 1000, 0, 0.25);
    this._lastUpdate = now;
    if (this.track.length) {
      const rt = this.timing.renderTime(now);
      this.renderT = rt;
      const res = this.track.sample(rt, _RP, _RV);
      this.interpMode = res.mode;
      if (!this.alive && res.mode !== 'interp') { _RV[0] = _RV[1] = _RV[2] = 0; const n = res.near; _RP[0] = n.p[0]; _RP[1] = n.p[1]; _RP[2] = n.p[2]; }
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
      const last = this.track.newest.extra.s;
      this.anim.speed = last.s !== undefined ? last.s : Math.hypot(this.velocity.x, this.velocity.z);
      this.anim.spin = last.sn !== undefined ? last.sn : (this.anim.firing ? 1 : 0);
    }
    // local anim bookkeeping
    const a = this.anim;
    const hsp = a.speed;
    if (this.grounded) a.phase = (a.phase + hsp / (1.35 + 0.13 * hsp) * Math.PI * dt) % (Math.PI * 200);
    const vx = this.velocity.x, vz = this.velocity.z;
    if (Math.hypot(vx, vz) > 0.2) {
      const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw), rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
      a.moveDir = Math.atan2(-(vx * rx + vz * rz), vx * fx + vz * fz);
    }
    this._crouchT = damp(this._crouchT, this.crouching ? 1 : 0, 12, dt);
    // hero swing plays out locally from its start (the sender only reports swing starts)
    if (a.swing >= 0) { a.swing += dt / HERO.SWING_T; if (a.swing >= 1) a.swing = -1; }
    a.jet = Math.max(0, a.jet - dt * 2.5);
    a.roll = Math.max(0, (a.roll || 0) - dt * 4);
    // synthesize recoil pulses at the weapon rate while the firing flag is set
    a.recoil = Math.max(0, a.recoil - dt * 8);
    if (a.firing && this.alive && !this.spec.melee) {
      this._recoilT -= dt;
      if (this._recoilT <= 0) { const wd = this.wdef(); a.recoil = (wd.recoil && wd.recoil.kick) || 1; this._recoilT = 1 / (wd.rate || 5); }
    } else this._recoilT = 0;
  }

  /** Force pose to the newest snapshot. */
  snap() {
    const a = this.track.newest;
    if (!a) return;
    this.position.set(a.p[0], a.p[1], a.p[2]); this.velocity.set(a.v[0], a.v[1], a.v[2]); this.yaw = a.extra.yaw; this.pitch = a.extra.pitch;
    this.track.reset(true); this.smoother.reset(); this.history.clear();
  }
  clearBuffer() { this.track.reset(); this.smoother.reset(); this._lastUpdate = null; this.history.clear(); this._teleport = true; }

  /** Hero / jet / knockback animation flags from a packed state (also used for bot snapshots). */
  applyHeroFlags(s) {
    const a = this.anim;
    if (s.j !== undefined && s.j > a.jet) a.jet = s.j;
    a.tumble = s.tb ? 1 : 0;
    a.guard = !!s.gd; a.dash = !!s.ds; a.slam = s.sl | 0;
    if (s.si !== undefined) {
      if (this._siInit && s.si !== a.swingId && this.alive) { a.swing = 0; a.combo = s.cb || 1; }
      a.swingId = s.si; this._siInit = true;
      if (a.swing < 0) a.combo = s.cb || 0;
    }
  }

  damage() { return { hp: this.hp, killed: false }; }
  applyImpulse() {}
  respawn() {}
  currentSpread() { const w = this.wdef(); return this.aiming ? w.aimSpread : w.spread; }
}
Object.assign(RemoteSoldier.prototype, sharedMethods);

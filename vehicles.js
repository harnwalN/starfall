// STARFALL: GROUND ASSAULT — vehicles: "Skimmer" hover bike, "Bastion" two-seat hover tank and "Warden Post"
// stationary twin-repeater emplacements. Original designs (delta-wing stingray bike with a rear ring thruster;
// slab-hulled hover tank on four corner pods; tripod-mounted shielded repeater).
//
// Simulation ownership (online): a vehicle whose driver seat holds a human is simulated by that human's peer
// (owner-authoritative, 'g_veh' ~20 Hz). Empty / bot-driven vehicles are simulated by the host and shipped in g_snap.
// Each seat's aim is controlled by its occupant's peer. Seat claims go through the host ('g_seat' -> 'g_seatok').
// Damage is applied by the simulating peer; other peers forward hits ('vehHit' event -> 'g_vhit').
import * as THREE from 'three';
import { PartBuilder } from './soldier.js';
import { LocalTiming, ErrorSmoother, hermite3 } from './netsync.js';

const DEG = Math.PI / 180;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const wrap = (a) => { a = (a + Math.PI) % (Math.PI * 2); if (a < 0) a += Math.PI * 2; return a - Math.PI; };
const damp = (c, t, r, dt) => c + (t - c) * (1 - Math.exp(-r * dt));
const yawTo = (dx, dz) => Math.atan2(-dx, -dz);
const r2 = (x) => Math.round(x * 100) / 100;
const r3 = (x) => Math.round(x * 1000) / 1000;
const TEAM_COLOR = { blue: 0x44ccff, red: 0xff5533 };
const NET_DELAY = 110;

export const VWEAPONS = {
  v_bike: { key: 'v_bike', name: 'Skimmer Twin Blaster', damage: 15, headMul: 1.4, rate: 9, spread: 0.012, boltSpeed: 340, range: 170,
    falloff: [40, 120, 0.6], heatPerShot: 0.04, coolRate: 0.45, sound: 'bike', vehMul: 1 },
  v_cannon: { key: 'v_cannon', name: 'Bastion Siege Cannon', damage: 120, headMul: 1, rate: 1 / 2.4, spread: 0.002, boltSpeed: 125, range: 300,
    falloff: [999, 1000, 1], splash: { r: 6.5, dmg: 140 }, vehMul: 2.2, boltSize: 2.8, sound: 'cannon', reload: 2.4 },
  v_top: { key: 'v_top', name: 'Bastion Top Repeater', damage: 13, headMul: 1.3, rate: 11, spread: 0.02, boltSpeed: 310, range: 170,
    falloff: [40, 130, 0.6], heatPerShot: 0.03, coolRate: 0.38, sound: 'turret', vehMul: 1 },
  v_post: { key: 'v_post', name: 'Warden Post Repeater', damage: 15, headMul: 1.4, rate: 12, spread: 0.016, boltSpeed: 320, range: 200,
    falloff: [50, 150, 0.65], heatPerShot: 0.028, coolRate: 0.36, sound: 'turret', vehMul: 1 },
};

export const VEHICLES = {
  SKIMMER: {
    key: 'SKIMMER', name: 'Skimmer', hp: 280, hover: 1.0, half: [0.78, 0.45, 1.75], hitY: 0, radius: 0.95, circles: [-0.75, 0.75],
    maxSpeed: 31, boostSpeed: 47, accel: 20, brake: 32, reverse: 9, turn: 2.7, grip: 2.4, boostTime: 2.4, boostRegen: 0.3,
    teamLock: true, respawn: 20, armor: { bolt: 1, explosive: 1.2, melee: 1 }, ram: true,
    seats: [{ role: 'driver', weapon: 'v_bike', hidden: false, feet: [0, -0.32, 0.38], label: 'DRIVE SKIMMER' }],
    cam: { dist: 6.5, up: 1.6 },
  },
  BASTION: {
    key: 'BASTION', name: 'Bastion', hp: 1500, hover: 0.8, half: [2.05, 1.15, 3.1], hitY: 0.45, radius: 2.0, circles: [-1.25, 1.25],
    maxSpeed: 11, boostSpeed: 11, accel: 6.5, brake: 12, reverse: 6, turn: 0.85, grip: 9, turretRate: 1.35, topRate: 4,
    teamLock: true, respawn: 20, armor: { bolt: 0.22, explosive: 1, melee: 1.5 }, ram: true,
    seats: [
      { role: 'driver', weapon: 'v_cannon', hidden: true, feet: [0, -0.2, 0.2], label: 'DRIVE BASTION' },
      { role: 'gunner', weapon: 'v_top', hidden: true, feet: [0, 0.2, 0.6], label: 'MAN BASTION REPEATER' },
    ],
    cam: { dist: 11, up: 3.3, zoom: 3 },
  },
  WARDEN: {
    key: 'WARDEN', name: 'Warden Post', hp: 650, stationary: true, half: [0.95, 0.85, 0.32], hitY: 0.85, hitZ: -0.15, radius: 1.1,
    yawLimit: 75 * DEG, teamLock: false, respawn: 30, armor: { bolt: 0.6, explosive: 1, melee: 1 },
    seats: [{ role: 'gunner', weapon: 'v_post', hidden: false, feet: [0, 0, 1.05], label: 'MAN WARDEN POST' }],
    cam: { dist: 2.6, up: 1.35, side: 0.45, zoom: 2.2 },
  },
};

// ---------------------------------------------------------------------------------------------------------------
// meshes
// ---------------------------------------------------------------------------------------------------------------
const VSTYLE = {
  blue: { hull: 0xb39b6c, hull2: 0x6a7346, dark: 0x2a2c26, metal: 0x5c6060, accent: 0xd2bf8e, glow: 0x44ccff },
  red: { hull: 0x5f656e, hull2: 0x383c44, dark: 0x16171a, metal: 0x8a9099, accent: 0x9a2a1e, glow: 0xff3a1e },
  none: { hull: 0x7d7a70, hull2: 0x55534c, dark: 0x222222, metal: 0x6b6d70, accent: 0xb88a3a, glow: 0xffb347 },
};
const _vmat = {};
function vMats(team) {
  if (_vmat[team]) return _vmat[team];
  const st = VSTYLE[team] || VSTYLE.none;
  return (_vmat[team] = {
    body: new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.6, metalness: 0.35 }),
    glow: new THREE.MeshBasicMaterial({ color: st.glow, toneMapped: false }),
  });
}
function mk(geo, mat, parent, shadow = true) { const m = new THREE.Mesh(geo, mat); m.castShadow = shadow; parent.add(m); return m; }
const _vgeo = {};

function skimmerGeo(team) {
  const k = 'sk:' + team; if (_vgeo[k]) return _vgeo[k];
  const st = VSTYLE[team] || VSTYLE.none;
  const b = new PartBuilder(), g = new PartBuilder();
  b.box(1.1, 0.26, 2.6, 0, 0, 0.1, st.hull);                                  // flat chassis
  b.add(new THREE.ConeGeometry(0.62, 1.1, 4), st.hull, 0, 0, -1.65, -Math.PI / 2, Math.PI / 4, 0, 1, 1, 0.38); // delta nose
  for (const sx of [-1, 1]) {
    b.box(0.95, 0.07, 1.9, sx * 0.85, -0.08, 0.25, st.hull2, 0, 0, sx * -0.22);  // wing outriggers angled down
    b.box(0.08, 0.26, 1.2, sx * 1.27, -0.23, 0.45, st.dark, 0, 0, sx * -0.1);    // wingtip fins
    b.cyl(0.05, 0.05, 0.75, 6, sx * 0.42, -0.12, -1.35, st.metal, Math.PI / 2);  // twin blaster barrels
    g.box(0.04, 0.03, 1.6, sx * 0.55, -0.15, 0.1, 0);                            // underglow strips
  }
  b.box(0.42, 0.2, 0.85, 0, 0.22, 0.45, st.dark);                              // saddle
  b.box(0.55, 0.22, 0.5, 0, 0.2, -0.45, st.hull2, -0.35);                       // fairing
  b.box(0.75, 0.05, 0.05, 0, 0.42, -0.25, st.metal);                           // handle bar
  for (const sx of [-1, 1]) b.box(0.06, 0.08, 0.14, sx * 0.36, 0.42, -0.25, st.dark);
  b.add(new THREE.TorusGeometry(0.42, 0.1, 6, 16), st.metal, 0, 0.05, 1.45);   // rear ring thruster
  b.box(0.12, 0.3, 0.3, 0, 0.0, 1.2, st.dark);
  g.add(new THREE.CircleGeometry(0.34, 14), 0, 0, 0.05, 1.48);
  g.box(0.3, 0.03, 0.03, 0, 0.18, -0.74, 0);
  return (_vgeo[k] = { body: b.build(), glow: g.build() });
}
function bastionGeo(team) {
  const k = 'ba:' + team; if (_vgeo[k]) return _vgeo[k];
  const st = VSTYLE[team] || VSTYLE.none;
  const hull = new PartBuilder(), hg = new PartBuilder();
  hull.box(3.6, 0.9, 5.4, 0, 0, 0.1, st.hull);
  hull.box(3.3, 0.5, 1.3, 0, 0.18, -2.95, st.hull, 0.55);                       // sloped glacis
  hull.box(3.8, 0.12, 5.8, 0, 0.5, 0, st.hull2);                               // deck lip
  for (const sx of [-1, 1]) {
    hull.box(0.25, 0.7, 5.0, sx * 1.92, -0.15, 0.1, st.hull2);                  // side skirts
    for (const sz of [-1, 1]) {
      hull.cyl(0.62, 0.7, 0.55, 10, sx * 1.55, -0.55, sz * 2.05, st.dark);       // corner hover pods
      hg.add(new THREE.CircleGeometry(0.55, 12), 0, sx * 1.55, -0.84, sz * 2.05, Math.PI / 2);
    }
    hg.box(0.05, 0.06, 3.4, sx * 2.06, 0.1, 0.1, 0);
  }
  hull.box(1.4, 0.4, 0.8, 0, 0.6, 2.45, st.dark);                              // engine block
  for (let i = 0; i < 3; i++) hull.box(1.5, 0.05, 0.1, 0, 0.82, 2.2 + i * 0.22, st.metal);
  const tur = new PartBuilder(), tg = new PartBuilder();
  tur.box(2.3, 0.7, 2.6, 0, 0.35, 0.2, st.hull);
  tur.box(2.0, 0.45, 0.9, 0, 0.25, -1.2, st.hull2, 0.45);
  tur.box(0.9, 0.25, 0.9, -0.55, 0.8, 0.6, st.hull2);                           // commander hatch
  tur.box(0.6, 0.3, 0.6, 0.6, 0.85, 0.45, st.dark);                             // top mount base
  tg.box(1.6, 0.05, 0.05, 0, 0.55, -1.62, 0);
  const bar = new PartBuilder();
  bar.cyl(0.14, 0.16, 3.2, 10, 0, 0, -1.6, st.metal, Math.PI / 2);
  bar.box(0.42, 0.3, 0.5, 0, 0, -3.25, st.dark);                                // flat muzzle brake
  bar.box(0.5, 0.45, 0.6, 0, 0, 0, st.hull2);                                   // mantlet
  const top = new PartBuilder();
  top.box(0.32, 0.22, 0.55, 0, 0, -0.05, st.dark);
  for (const sx of [-1, 1]) top.cyl(0.035, 0.035, 0.9, 6, sx * 0.08, 0.02, -0.65, st.metal, Math.PI / 2);
  top.box(0.5, 0.35, 0.05, 0, 0.12, -0.32, st.hull2);                           // gun shield
  return (_vgeo[k] = { hull: hull.build(), hullGlow: hg.build(), tur: tur.build(), turGlow: tg.build(), bar: bar.build(), top: top.build() });
}
function wardenGeo() {
  if (_vgeo.wa) return _vgeo.wa;
  const st = VSTYLE.none;
  const base = new PartBuilder();
  for (let i = 0; i < 3; i++) {
    const a = i / 3 * Math.PI * 2;
    base.seg([0, 0.75, 0], [Math.sin(a) * 0.85, 0, Math.cos(a) * 0.85], 0.08, 0.08, st.dark);
  }
  base.cyl(0.14, 0.18, 0.9, 8, 0, 0.6, 0, st.metal);
  const yoke = new PartBuilder(), yg = new PartBuilder();
  yoke.box(1.7, 1.05, 0.1, 0, 0.15, -0.35, st.hull, -0.08);                     // shield plate
  yoke.box(0.5, 0.12, 0.12, 0, 0.42, -0.32, st.dark);                           // view slit frame
  for (const sx of [-1, 1]) yoke.box(0.08, 0.55, 0.5, sx * 0.3, 0.05, -0.05, st.hull2);
  yg.box(0.42, 0.04, 0.02, 0, 0.42, -0.41, 0);
  const gun = new PartBuilder(), gg = new PartBuilder();
  gun.box(0.4, 0.26, 0.7, 0, 0, 0.05, st.dark);
  for (const sx of [-1, 1]) {
    gun.cyl(0.045, 0.05, 1.15, 8, sx * 0.17, 0.02, -0.85, st.metal, Math.PI / 2);
    gun.cyl(0.07, 0.07, 0.12, 8, sx * 0.17, 0.02, -1.4, st.dark, Math.PI / 2);
    gun.box(0.05, 0.2, 0.05, sx * 0.3, -0.12, 0.45, st.dark);                      // handles
  }
  gg.box(0.3, 0.03, 0.4, 0, 0.14, 0.05, 0);
  return (_vgeo.wa = { base: base.build(), yoke: yoke.build(), yokeGlow: yg.build(), gun: gun.build(), gunGlow: gg.build() });
}

function buildMesh(v) {
  const team = v.team || 'none';
  const m = vMats(team);
  const root = new THREE.Group();
  const P = { root };
  if (v.type === 'SKIMMER') {
    const g = skimmerGeo(team);
    P.body = new THREE.Group(); root.add(P.body);
    mk(g.body, m.body, P.body); mk(g.glow, m.glow, P.body, false);
  } else if (v.type === 'BASTION') {
    const g = bastionGeo(team);
    P.body = new THREE.Group(); root.add(P.body);
    mk(g.hull, m.body, P.body); mk(g.hullGlow, m.glow, P.body, false);
    P.tur = new THREE.Group(); P.tur.position.set(0, 0.5, 0.3); P.body.add(P.tur);
    mk(g.tur, m.body, P.tur); mk(g.turGlow, m.glow, P.tur, false);
    P.bar = new THREE.Group(); P.bar.position.set(0, 0.42, -1.25); P.tur.add(P.bar);
    mk(g.bar, m.body, P.bar);
    P.top = new THREE.Group(); P.top.position.set(0.6, 1.1, 0.45); P.tur.add(P.top);
    mk(g.top, m.body, P.top);
  } else {
    const g = wardenGeo();
    mk(g.base, m.body, root);
    P.yoke = new THREE.Group(); P.yoke.position.y = 1.1; root.add(P.yoke);
    mk(g.yoke, m.body, P.yoke); mk(g.yokeGlow, m.glow, P.yoke, false);
    P.gun = new THREE.Group(); P.gun.position.set(0, 0.1, 0.05); P.yoke.add(P.gun);
    mk(g.gun, m.body, P.gun); mk(g.gunGlow, m.glow, P.gun, false);
  }
  return P;
}

// ---------------------------------------------------------------------------------------------------------------
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3(), _e = new THREE.Vector3();
const _tmpP = new THREE.Vector3();

export class VehicleManager {
  constructor(world, battle) {
    this.world = world; this.battle = battle;
    this.vehicles = [];
    this.byId = new Map();
    this.time = 0;
    this._assignT = 1;
    this._shotLog = [];
    this._sendT = 0;
    const L = world.layout || {};
    const add = (type, team, pad, extra = {}) => {
      const def = VEHICLES[type];
      const v = {
        id: 'V' + this.vehicles.length, type, def, team: team || null, pad, ...extra,
        pos: new THREE.Vector3(), vel: new THREE.Vector3(), yaw: pad.yaw || 0, vy: 0, pitchV: 0, rollV: 0, bank: 0,
        hp: def.hp, alive: true, respawnT: 0, lastAtt: null, boost: 1, boosting: false,
        seats: def.seats.map(() => ({ occ: null })),
        aim: def.seats.map(() => ({ yaw: pad.yaw || 0, pitch: 0 })),
        wst: def.seats.map(() => ({ heat: 0, overheated: false, cd: 0, alt: 0 })),
        ctl: def.seats.map(() => ({ throttle: 0, steer: 0, aimYaw: pad.yaw || 0, aimPitch: 0, fire: false, alt: false, boost: false, aimPoint: null })),
        remoteFire: def.seats.map(() => false), rfAcc: def.seats.map(() => 0),
        buf: [], ram: new Map(), mesh: null, pendingSeat: -1, burnT: 0, nav: null, rejectT: 0,
      };
      this._place(v);
      this.vehicles.push(v); this.byId.set(v.id, v);
      return v;
    };
    for (const p of L.pads || []) add(p.type, p.team, p);
    for (const p of L.pointPads || []) { const v = add(p.type, null, p, { pointId: p.pointId }); v.alive = false; v.respawnT = 2; }
    for (const e of L.emplacements || []) add('WARDEN', null, e, { pointId: e.pointId });
    if (world.scene) for (const v of this.vehicles) this._makeMesh(v);
  }

  weaponDef(key) { return VWEAPONS[key] || null; }

  _makeMesh(v) {
    if (!this.world.scene) return;
    if (v.mesh) { this.world.scene.remove(v.mesh.root); }
    v.mesh = buildMesh(v);
    v.meshTeam = v.team;
    this.world.scene.add(v.mesh.root);
    v.mesh.root.visible = v.alive;
  }

  _place(v) {
    const p = v.pad, w = this.world;
    const g = w.groundY ? w.groundY(p.x, p.z, (p.y ?? w.heightAt(p.x, p.z)) + 0.6) : 0;
    v.pos.set(p.x, g + (v.def.stationary ? 0 : v.def.hover), p.z);
    v.yaw = p.yaw || 0; v.vel.set(0, 0, 0); v.vy = 0;
    for (const a of v.aim) { a.yaw = v.yaw; a.pitch = 0; }
    for (const c of v.ctl) { c.aimYaw = v.yaw; c.aimPitch = 0; }
    v.buf.length = 0;
  }

  // ------------------------------------------------------------------------------------------------- queries
  canUse(v, s) { return v.alive && s && s.alive && (!v.def.teamLock || !v.team || v.team === s.team) && s.classKey !== 'HERO'; }
  seatOf(s) { return s && s.vehicle ? { v: s.vehicle, k: s.seat } : null; }
  localSeat() { const L = this.battle.local; return L && L.vehicle ? { v: L.vehicle, k: L.seat } : null; }
  /** Does this peer simulate the vehicle body? */
  simHere(v) {
    const d = v.seats[0].occ;
    if (d && !d._botRef) return d === this.battle.local;
    return this.battle.authority;
  }
  /** Does this peer control seat k (aim + firing)? */
  seatHere(v, k) {
    const o = v.seats[k].occ;
    if (!o) return false;
    if (o === this.battle.local) return true;
    return !!o._botRef && this.battle.authority;
  }
  /** Nearest usable seat for an interaction prompt: {v, k, label, dist} or null. */
  interactTarget(s, maxD = 3.6) {
    if (!s || !s.alive || s.vehicle) return null;
    let best = null, bd = maxD;
    for (const v of this.vehicles) {
      if (!this.canUse(v, s)) continue;
      const d = Math.hypot(v.pos.x - s.position.x, v.pos.z - s.position.z) - (v.type === 'BASTION' ? 2.2 : v.type === 'SKIMMER' ? 0.8 : 0.6);
      if (d > bd || Math.abs(v.pos.y - s.position.y) > 3.5) continue;
      const k = v.seats.findIndex((x) => !x.occ);
      if (k < 0) continue;
      bd = d; best = { v, k, label: v.def.seats[k].label, dist: d };
    }
    return best;
  }

  /** Death-screen "SPAWN IN VEHICLE" options: parked, empty, driveable vehicles of the team at their pads. */
  spawnOptions(team) {
    const out = [];
    const seen = {};
    for (const v of this.vehicles) {
      if (!v.alive || v.def.stationary || v.seats[0].occ || v.team !== team) continue;
      if (Math.hypot(v.pos.x - v.pad.x, v.pos.z - v.pad.z) > 8) continue;
      const where = v.pointId ? 'POINT ' + v.pointId : 'BASE';
      const key = v.type + where;
      if (seen[key]) continue; seen[key] = 1;
      out.push({ label: `${v.def.name.toUpperCase()} · ${where}`, vehId: v.id, type: v.type, position: v.pos.clone(), yaw: v.yaw });
    }
    return out;
  }
  /** Is there a parked vehicle the soldier could take right now (minimap / compass icons)? */
  available(v, team) { return v.alive && !v.def.stationary && !v.seats[0].occ && (!v.team || v.team === team); }

  // ------------------------------------------------------------------------------------------------- seats
  /** Local request to enter. Authority enters directly; a guest asks the host. */
  tryEnter(s, v, k) {
    if (!this.canUse(v, s) || v.seats[k].occ) return false;
    if (this.battle.authority) return this.enter(s, v, k);
    if (performance.now() - v.rejectT < 600) return false;
    v.pendingSeat = k;
    this.battle._emit('seatReq', { id: v.id, k, act: 'in' });
    return true;
  }
  enter(s, v, k) {
    if (!v.alive || v.seats[k].occ || s.vehicle) return false;
    v.seats[k].occ = s;
    s.vehicle = v; s.seat = k;
    s.sprinting = false; s.aiming = false; s.velocity.set(0, 0, 0);
    if (s._slide) s._slide = null;
    if (s._mantle) s._mantle = null;
    s._vehHidden = !!v.def.seats[k].hidden;
    this._setVis(s, !s._vehHidden);
    if (!v.team && v.def.teamLock) v.team = s.team;
    const c = v.ctl[k]; c.aimYaw = v.aim[k].yaw; c.aimPitch = v.aim[k].pitch;
    v.pendingSeat = -1;
    if (s._botRef) s._botRef.brain.vehGoal = null;
    this.battle._emit('vehEnter', { id: v.id, k, soldier: s, local: s === this.battle.local, type: v.type });
    this._placeOcc(v, k);
    return true;
  }
  /** Leave the seat (dead = no safe-spot search needed). Guests notify the host for their own exit. */
  exit(s, dead = false) {
    const v = s && s.vehicle;
    if (!v) return false;
    const k = s.seat;
    if (v.seats[k] && v.seats[k].occ === s) v.seats[k].occ = null;
    s.vehicle = null; s.seat = -1;
    if (s._vehHidden) { s._vehHidden = false; this._setVis(s, true); }
    s.crouching = false;
    if (!dead && !s.isRemote) {
      const rx = Math.cos(v.yaw), rz = -Math.sin(v.yaw);
      const off = v.def.half[0] + 0.9;
      const w = this.world;
      let placed = false;
      for (const [sx, fz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const fx = -Math.sin(v.yaw), fzz = -Math.cos(v.yaw);
        const px = v.pos.x + rx * sx * off + fx * fz * (v.def.half[2] + 0.9), pz = v.pos.z + rz * sx * off + fzz * fz * (v.def.half[2] + 0.9);
        _tmpP.set(px, v.pos.y + 1, pz);
        const gy = w.groundY ? w.groundY(px, pz, v.pos.y + 1.5) : v.pos.y;
        _tmpP.y = gy;
        const bx = _tmpP.x, bz = _tmpP.z;
        if (w.resolveCollision) w.resolveCollision(_tmpP, 0.4, 1.8);
        if (Math.hypot(_tmpP.x - bx, _tmpP.z - bz) < 0.5) { placed = true; break; }
      }
      if (!placed) _tmpP.set(v.pos.x, v.pos.y + v.def.half[1] + 0.6, v.pos.z);
      s.position.copy(_tmpP);
      if (s.velocity) s.velocity.set(v.vel.x * 0.4, 0, v.vel.z * 0.4);
      s.grounded = false;
      if (s._apexY !== undefined) s._apexY = s.position.y;
    }
    v.ctl[k].fire = false;
    if (s === this.battle.local && !this.battle.authority && !dead) this.battle._emit('seatReq', { id: v.id, k, act: 'out' });
    this.battle._emit('vehExit', { id: v.id, k, soldier: s, local: s === this.battle.local });
    return true;
  }
  _setVis(s, b) {
    const w = this.world;
    const h = w.handleOf ? w.handleOf(s) : null;
    if (h && w.setSoldierVisible) w.setSoldierVisible(h, b);
  }

  /** Host: a guest asked for a seat (or left one). Returns {ok}. */
  onSeatRequest(p, proxy) {
    const v = this.byId.get(p && p.id);
    if (!v || !proxy) return { ok: false };
    const k = p.k | 0;
    if (p.act === 'out') { if (v.seats[k] && v.seats[k].occ === proxy) this.exit(proxy, true); return { ok: true }; }
    if (proxy.vehicle) this.exit(proxy, true);
    const ok = !!(v.seats[k] && !v.seats[k].occ && this.canUse(v, proxy) && this.enter(proxy, v, k));
    return { ok };
  }
  /** Guest: host answered a seat request. */
  onSeatGrant(p) {
    const v = this.byId.get(p && p.id);
    const L = this.battle.local;
    if (!v || !L) return false;
    if (!p.ok) { v.pendingSeat = -1; v.rejectT = performance.now(); return false; }
    if (L.vehicle !== v && L.alive) {
      if (v.seats[p.k].occ && v.seats[p.k].occ !== L) this.exit(v.seats[p.k].occ, true);
      return this.enter(L, v, p.k);
    }
    return true;
  }

  // ------------------------------------------------------------------------------------------------- damage
  /** A hit decided on this peer (auth bolt / blast / ram). Routed to the simulating peer if needed. */
  damage(v, dmg, attacker, weapon, type = 'bolt') {
    if (!v || !v.alive || !(dmg > 0)) return;
    if (attacker && v.team && attacker.team === v.team) return;
    // friendly fire on occupied neutral posts
    const occ0 = v.seats.find((x) => x.occ);
    if (attacker && !v.team && occ0 && occ0.occ.team === attacker.team) return;
    const mul = (v.def.armor && v.def.armor[type]) ?? 1;
    const d = dmg * mul;
    if (attacker === this.battle.local) this.battle._emit('hit', { pos: v.pos.clone(), victim: null, veh: true, head: false, dmg: d, killed: v.hp - d <= 0 });
    if (this.simHere(v)) this.applyDamage(v, d, attacker ? attacker.id : null, weapon);
    else this.battle._emit('vehHit', { id: v.id, dmg: Math.round(d * 10) / 10, att: attacker ? attacker.id : null, w: weapon || '' });
  }
  /** Network: hit forwarded by the other peer (already armor-scaled). */
  applyNetHit(p) {
    const v = this.byId.get(p && p.id);
    if (!v || !v.alive || !this.simHere(v)) return;
    this.applyDamage(v, +p.dmg || 0, p.att ?? null, p.w || '');
  }
  applyDamage(v, d, attId, weapon) {
    if (!v.alive) return;
    if (weapon === 'Ion Lance') { v.ionT = 3.5; this.battle._emit('vehIon', { id: v.id, pos: v.pos.clone() }); } // shorted out: no drive / no fire
    v.hp = Math.max(0, v.hp - d);
    if (attId != null) v.lastAtt = attId;
    v.lastWeapon = weapon || v.lastWeapon;
    v.hurtT = this.time;
    if (v.hp <= 0) this._destroy(v, true);
  }
  blast(pos, radius, dmg, attacker, weapon, skip, team) {
    for (const v of this.vehicles) {
      if (!v.alive || v === skip) continue;
      const dx = v.pos.x - pos.x, dy = v.pos.y - pos.y, dz = v.pos.z - pos.z;
      const d = Math.max(0, Math.hypot(dx, dy, dz) - v.def.radius);
      if (d > radius) continue;
      if (team && v.team === team) continue;
      this.damage(v, dmg * (1 - 0.7 * d / radius), attacker, weapon, 'explosive');
    }
  }
  /** sim = this peer decided the destruction (blast damage, broadcast via state). */
  _destroy(v, sim) {
    if (!v.alive) return;
    v.alive = false; v.hp = 0; v.respawnT = v.def.respawn;
    const pos = v.pos.clone();
    const killer = v.lastAtt != null ? this.battle._findSoldier(v.lastAtt) : null;
    const w = this.world;
    if (w.spawnExplosion) try { w.spawnExplosion(pos.clone(), v.type === 'BASTION' ? 2.6 : v.type === 'SKIMMER' ? 1.6 : 1.4); } catch (e) { /* ignore */ }
    if (w._spawnDebris) try { w._spawnDebris(pos.clone(), v.type === 'BASTION' ? 26 : 12, 14, 0.25, 0x4a4542, 4); } catch (e) { /* ignore */ }
    if (v.mesh) v.mesh.root.visible = false;
    this.battle._emit('vehDestroyed', { id: v.id, pos, killerId: v.lastAtt, type: v.type });
    // occupants this peer controls die with it
    const B = this.battle;
    for (let k = 0; k < v.seats.length; k++) {
      const o = v.seats[k].occ;
      if (!o) continue;
      const mine = o === B.local || (o._botRef && B.authority);
      this.exit(o, true);
      if (mine && o.alive) B._damageSoldier(o, 9999, false, killer, (v.def.name + ' Wreck'), pos, _a.set(0, 9, 0), true);
    }
    if (sim) B._blast(pos, v.type === 'BASTION' ? 8 : 6, v.type === 'BASTION' ? 130 : 90, killer, killer ? killer.team : null, v.def.name + ' Wreck', { kb: 14, skipVeh: v });
  }
  _respawn(v) {
    if (v.pointId && v.def.teamLock) {
      const p = this.battle._pointById.get(v.pointId);
      if (!p || !p.owner) return false;
      v.team = p.owner;
    }
    this._place(v);
    v.alive = true; v.hp = v.def.hp; v.boost = 1; v.lastAtt = null; v.burnT = 0;
    for (const s of v.wst) { s.heat = 0; s.overheated = false; s.cd = 0; }
    if (v.meshTeam !== v.team) this._makeMesh(v);
    if (v.mesh) v.mesh.root.visible = true;
    if (this.world.spawnImpact) try { this.world.spawnImpact(_a.copy(v.pos).setY(v.pos.y - 0.3), _b.set(0, 1, 0), v.team ? TEAM_COLOR[v.team] : 0xffb347); } catch (e) { /* ignore */ }
    this.battle._emit('vehSpawn', { id: v.id, type: v.type, team: v.team });
    return true;
  }

  // ------------------------------------------------------------------------------------------------- hit tests
  /** Segment p0 + (dx,dy,dz)*s vs vehicle hit boxes. Returns {veh, s} (nearest) or null. */
  segHit(p0x, p0y, p0z, dx, dy, dz, shooter) {
    let best = null, bs = 2;
    const len = Math.hypot(dx, dy, dz);
    for (const v of this.vehicles) {
      if (!v.alive || (shooter && shooter.vehicle === v)) continue;
      const D = v.def, h = D.half;
      const yaw = D.stationary ? v.aim[0].yaw : v.yaw;
      const cy = v.pos.y + (D.hitY || 0);
      const mx = p0x + dx * 0.5 - v.pos.x, mz = p0z + dz * 0.5 - v.pos.z;
      const br = len * 0.5 + h[2] + h[0] + 1;
      if (mx * mx + mz * mz > br * br) continue;
      const c = Math.cos(yaw), s = Math.sin(yaw);
      // world -> local (rotate by -yaw about Y)
      let ox = p0x - v.pos.x, oy = p0y - cy, oz = p0z - v.pos.z;
      const lx = ox * c - oz * s, lz = ox * s + oz * c;
      const ldx = dx * c - dz * s, ldz = dx * s + dz * c;
      const lz2 = lz - (D.hitZ || 0);
      let t0 = 0, t1 = 1;
      const slab = (o, d, hh) => {
        if (Math.abs(d) < 1e-9) return Math.abs(o) <= hh;
        let a = (-hh - o) / d, b = (hh - o) / d;
        if (a > b) { const t = a; a = b; b = t; }
        if (a > t0) t0 = a; if (b < t1) t1 = b;
        return t0 <= t1;
      };
      if (!slab(lx, ldx, h[0]) || !slab(oy, dy, h[1]) || !slab(lz2, ldz, h[2])) continue;
      if (t0 < bs) { bs = t0; best = v; }
    }
    if (!best) return null;
    const r = this._hitRes || (this._hitRes = { veh: null, s: 0 });
    r.veh = best; r.s = bs;
    return r;
  }

  // ------------------------------------------------------------------------------------------------- geometry helpers
  _fwd(yaw, out) { return out.set(-Math.sin(yaw), 0, -Math.cos(yaw)); }
  _dir(yaw, pitch, out) { const cp = Math.cos(pitch); return out.set(-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp); }
  _local(v, x, y, z, out, yaw = v.yaw) { const c = Math.cos(yaw), s = Math.sin(yaw); return out.set(v.pos.x + x * c + z * s, v.pos.y + y, v.pos.z - x * s + z * c); }
  /** Muzzle world position for seat k (alt = alternate barrel). */
  muzzle(v, k, alt, out) {
    if (v.type === 'SKIMMER') return this._local(v, alt ? 0.42 : -0.42, -0.12, -1.75, out);
    if (v.type === 'BASTION') {
      const tp = this._local(v, 0, 0.92, 0.3, _e);
      if (k === 0) { this._dir(v.aim[0].yaw, v.aim[0].pitch, _d); return out.copy(tp).addScaledVector(_d, 4.4); }
      const c = Math.cos(v.aim[0].yaw), s = Math.sin(v.aim[0].yaw);
      out.set(tp.x + 0.6 * c + 0.45 * s, tp.y + 0.62, tp.z - 0.6 * s + 0.45 * c);
      this._dir(v.aim[1].yaw, v.aim[1].pitch, _d);
      return out.addScaledVector(_d, 1.1);
    }
    const a = v.aim[0];
    const c = Math.cos(a.yaw), s = Math.sin(a.yaw);
    const sx = alt ? 0.17 : -0.17;
    out.set(v.pos.x + sx * c, v.pos.y + 1.22, v.pos.z - sx * s);
    this._dir(a.yaw, a.pitch, _d);
    return out.addScaledVector(_d, 1.45);
  }
  /** Where seat k's weapon currently points (for HUD / bots). */
  seatAimDir(v, k, out) { return this._dir(v.aim[k].yaw, v.aim[k].pitch, out); }

  _placeOcc(v, k) {
    const o = v.seats[k].occ;
    if (!o) return;
    const f = v.def.seats[k].feet;
    const yaw = v.def.stationary ? v.aim[0].yaw : v.yaw;
    this._local(v, f[0], f[1], f[2], o.position, yaw);
    if (v.def.stationary) o.position.y = v.pos.y;
    o.velocity.copy(v.vel);
    o.yaw = v.type === 'SKIMMER' ? v.yaw : v.aim[k].yaw;
    o.pitch = v.aim[k].pitch;
    o.crouching = v.type === 'SKIMMER';
    o.grounded = true;
    if (o._crouchT !== undefined) o._crouchT = o.crouching ? 1 : 0;
    o.sprinting = false;
    if (o.anim) { o.anim.speed = 0; o.anim.aiming = v.type !== 'SKIMMER'; o.anim.firing = !!v.ctl[k].fire; o.anim.sprint = false; }
  }

  // ------------------------------------------------------------------------------------------------- frame update
  /** localCtl = { throttle, steer, aimYaw, aimPitch, fire, alt, boost, rayO, rayD } for the local occupant's seat. */
  update(dt, localCtl) {
    if (!(dt > 0)) return;
    this.time += dt;
    const B = this.battle;
    const now = performance.now();
    for (const v of this.vehicles) {
      if (!v.alive) {
        if (B.authority && !v.seats.some((x) => x.occ)) {
          v.respawnT -= dt;
          if (v.respawnT <= 0 && !B.winner && !this._respawn(v)) v.respawnT = 3;
        }
        continue;
      }
      // point skimmers follow the point owner while parked
      if (v.pointId && v.def.teamLock && B.authority && !v.seats.some((x) => x.occ)) {
        const p = B._pointById.get(v.pointId);
        if (p && p.owner && p.owner !== v.team && v.pos.distanceTo(v.pad ? _a.set(v.pad.x, v.pos.y, v.pad.z) : v.pos) < 4) v.team = p.owner;
      }
      if (v.meshTeam !== v.team && v.def.teamLock) this._makeMesh(v);
      // local seat input
      for (let k = 0; k < v.seats.length; k++) {
        const o = v.seats[k].occ;
        if (o && o === B.local && localCtl) {
          const c = v.ctl[k];
          c.throttle = localCtl.throttle || 0; c.steer = localCtl.steer || 0; c.aimYaw = localCtl.aimYaw; c.aimPitch = localCtl.aimPitch;
          c.fire = !!localCtl.fire; c.alt = !!localCtl.alt; c.boost = !!localCtl.boost;
          c.aimPoint = this._rayPoint(v, localCtl.rayO, localCtl.rayD, c.aimPoint || (c.aimPoint = new THREE.Vector3()));
        } else if (o && !this.seatHere(v, k)) {
          v.ctl[k].fire = false;
        } else if (!o) { v.ctl[k].fire = false; v.ctl[k].throttle = 0; v.ctl[k].steer = 0; v.ctl[k].boost = false; }
        if (o && !o.alive) this.exit(o, true);
      }
      if (v.ionT > 0) {
        v.ionT -= dt;
        const wf = this.world.fire;
        if (wf && Math.random() < dt * 30) wf.emit(v.pos.x + (Math.random() - 0.5) * 2, v.pos.y + 0.8 + Math.random(), v.pos.z + (Math.random() - 0.5) * 2, 0, 1.5, 0, 0.25, 0.25, 0.05, 0.4, 0.8, 1.4, 0.2, 0.5, 1, 0.9, 1, 0);
      }
      const sim = this.simHere(v);
      if (!v.def.stationary) {
        if (sim) this._physics(v, dt, v.ctl[0]);
        else this._interp(v, now);
      }
      // aims + weapons for seats controlled here
      for (let k = 0; k < v.seats.length; k++) {
        const W = VWEAPONS[v.def.seats[k].weapon], ws = v.wst[k];
        ws.cd -= dt;
        if (ws.overheated) { ws.heat = Math.max(0, ws.heat - (W.coolRate || 0.4) * 0.85 * dt); if (ws.heat <= 0.25) ws.overheated = false; }
        else if (ws.cd < -0.25) ws.heat = Math.max(0, ws.heat - (W.coolRate || 0.4) * dt);
        if (this.seatHere(v, k)) {
          this._aimSeat(v, k, dt);
          if (v.ctl[k].fire) this._tryFire(v, k, W, ws);
        } else if (v.seats[k].occ && v.seats[k].occ._botRef && !B.authority && v.remoteFire[k] && W.rate > 1) {
          // guest: synthesize host-bot repeater fire from the snapshot flag
          v.rfAcc[k] -= dt;
          if (v.rfAcc[k] <= 0) { v.rfAcc[k] += 1 / (W.rate * 0.7); this._shoot(v, k, W, false, null); }
        }
        if (v.seats[k].occ) this._placeOcc(v, k);
      }
      // burning: low HP vehicles smoke and slowly burn out (occupants can bail with X)
      const frac = v.hp / v.def.hp;
      if (frac < 0.3 && v.type !== 'WARDEN') {
        if (sim) { v.hp -= dt * v.def.hp * 0.012; if (v.hp <= 0) { v.hp = 0; this._destroy(v, true); continue; } }
        v.burnT -= dt;
        const wf = this.world.fire;
        if (v.burnT <= 0 && wf) {
          v.burnT = 0.05;
          wf.emit(v.pos.x + (Math.random() - 0.5), v.pos.y + 0.6, v.pos.z + (Math.random() - 0.5), 0, 2.5, 0, 0.5, 0.6, 1.2, 2, 1.1, 0.4, 0.8, 0.25, 0.05, 1, 1, -1);
          this.world.smoke.emit(v.pos.x, v.pos.y + 1, v.pos.z, (Math.random() - 0.5), 2.5, (Math.random() - 0.5), 2, 0.6, 2.6, 0.2, 0.19, 0.18, 0.35, 0.33, 0.3, 0.6, 0.8, -0.6);
        }
      }
      if (v.boosting && this.world.fire && v.type === 'SKIMMER') {
        const t = this._local(v, 0, 0.05, 1.6, _a);
        this.world.fire.emit(t.x, t.y, t.z, v.vel.x * 0.4 + Math.sin(v.yaw) * 6, 0, v.vel.z * 0.4 + Math.cos(v.yaw) * 6, 0.14, 0.5, 0.15, 0.5, 1.4, 2.2, 0.2, 0.4, 1, 0.9, 2, 0);
      }
    }
    // soldier contacts (push-out + run-over damage) and vehicle-vehicle separation
    this._contacts(dt);
    if (B.authority) {
      this._assignT -= dt;
      if (this._assignT <= 0) { this._assignT = 2; this._assignBots(); }
    }
    this._updateMeshes(dt);
  }

  _rayPoint(v, o, d, out) {
    if (!o || !d) return null;
    const w = this.world;
    let dist = 260;
    const hit = w.raycast ? w.raycast(o, d, dist) : null;
    if (hit) dist = hit.dist;
    const vh = this.segHit(o.x, o.y, o.z, d.x * dist, d.y * dist, d.z * dist, { vehicle: v });
    if (vh) dist *= vh.s;
    return out.copy(o).addScaledVector(d, Math.max(4, dist));
  }

  _aimSeat(v, k, dt) {
    const D = v.def, a = v.aim[k], c = v.ctl[k];
    let tyaw = c.aimYaw, tpitch = c.aimPitch;
    // turret looks at the crosshair point when known (parallax-correct)
    if (c.aimPoint && v.type !== 'SKIMMER') {
      const m = this._pivot(v, k, _b);
      const dx = c.aimPoint.x - m.x, dy = c.aimPoint.y - m.y, dz = c.aimPoint.z - m.z;
      if (dx * dx + dz * dz > 4) { tyaw = yawTo(dx, dz); tpitch = Math.atan2(dy, Math.hypot(dx, dz)); }
    }
    if (v.type === 'SKIMMER') { a.yaw = v.yaw; a.pitch = clamp(tpitch, -0.3, 0.25); return; }
    let rate = 4, pmin = -0.3, pmax = 0.6;
    if (v.type === 'BASTION') { rate = k === 0 ? D.turretRate : D.topRate; pmin = k === 0 ? -0.12 : -0.25; pmax = k === 0 ? 0.32 : 0.75; }
    if (D.stationary) {
      const rel = clamp(wrap(tyaw - v.pad.yaw), -D.yawLimit, D.yawLimit);
      tyaw = v.pad.yaw + rel; rate = 3.2;
    }
    a.yaw += clamp(wrap(tyaw - a.yaw), -rate * dt, rate * dt);
    a.pitch += clamp(clamp(tpitch, pmin, pmax) - a.pitch, -rate * 0.7 * dt, rate * 0.7 * dt);
  }
  _pivot(v, k, out) {
    if (v.type === 'BASTION') {
      this._local(v, 0, 0.92, 0.3, out);
      if (k === 1) { const c = Math.cos(v.aim[0].yaw), s = Math.sin(v.aim[0].yaw); out.x += 0.6 * c + 0.45 * s; out.y += 0.62; out.z += -0.6 * s + 0.45 * c; }
      return out;
    }
    if (v.type === 'WARDEN') return out.set(v.pos.x, v.pos.y + 1.22, v.pos.z);
    return out.copy(v.pos);
  }

  _tryFire(v, k, W, ws) {
    if (ws.overheated || ws.cd > 0 || v.ionT > 0) return;
    let n = 0;
    while (ws.cd <= 0 && n < 2 && !ws.overheated) {
      n++;
      ws.cd += 1 / W.rate;
      if (W.heatPerShot) { ws.heat = Math.min(1, ws.heat + W.heatPerShot); if (ws.heat >= 0.999) ws.overheated = true; }
      ws.alt ^= 1;
      this._shoot(v, k, W, true, v.ctl[k].aimPoint);
    }
    if (ws.cd < 0) ws.cd = 0;
  }

  /** Spawn the bolt(s) for one shot. auth = this peer owns the shot (damage + network event). */
  _shoot(v, k, W, auth, aimPoint) {
    const B = this.battle, occ = v.seats[k].occ;
    const ws = v.wst[k];
    const o = this.muzzle(v, k, ws.alt, _c);
    if (v.type === 'BASTION' && k === 0) this._dir(v.aim[0].yaw, v.aim[0].pitch, _d);
    else if (aimPoint) {
      _d.copy(aimPoint).sub(o);
      const l = _d.length();
      this.seatAimDir(v, k, _a);
      if (l < 2 || _d.dot(_a) / l < (v.type === 'SKIMMER' ? 0.88 : 0.95)) _d.copy(_a); else _d.divideScalar(l);
      if (v.type === 'SKIMMER') { // keep the twin blasters inside a forward cone
        this._fwd(v.yaw, _a); const dp = _d.x * _a.x + _d.z * _a.z;
        if (dp < 0.9) { _d.x = _a.x; _d.z = _a.z; _d.normalize(); }
      }
    } else this.seatAimDir(v, k, _d);
    B._applySpread(_d, W.spread || 0);
    const team = occ ? occ.team : v.team;
    const color = TEAM_COLOR[team] || 0xffb347;
    B._spawnBolt(occ, o, _d, W.boltSpeed, auth ? W.damage : 0, W.headMul || 1, color, auth ? 'auth' : 'visual', W.range, W.name, W, W.boltSize || 1.15);
    B._flash(o, _d, color);
    if (auth && occ === B.local) {
      B._emit('fire', { origin: o.clone(), dir: _d.clone(), color, speed: W.boltSpeed, shooterId: occ.id, w: W.key, n: 1, sz: W.boltSize || 1.15 });
    }
    if (auth && occ && occ._botRef && B.authority && W.splash) this._shotLog.push([v.id, k, r2(o.x), r2(o.y), r2(o.z), r3(_d.x), r3(_d.y), r3(_d.z)]);
    B._emit('vehShot', { pos: o.clone(), sound: W.sound, local: occ === B.local, team, id: v.id });
    if (v.type === 'BASTION' && k === 0 && v.mesh && v.mesh.bar) v.recoilT = 1;
  }
  takeShotLog() { if (!this._shotLog.length) return null; const l = this._shotLog.slice(); this._shotLog.length = 0; return l; }
  showShotLog(list) {
    for (const e of list) {
      const v = this.byId.get(e[0]); if (!v) continue;
      const W = VWEAPONS[v.def.seats[e[1]].weapon];
      const color = TEAM_COLOR[v.team] || 0xffb347;
      _c.set(e[2], e[3], e[4]); _d.set(e[5], e[6], e[7]);
      this.battle._spawnBolt(null, _c, _d, W.boltSpeed, 0, 1, color, 'visual', W.range, '', W, W.boltSize || 1);
      this.battle._emit('vehShot', { pos: _c.clone(), sound: W.sound, local: false, team: v.team, id: v.id });
      v.recoilT = 1;
    }
  }

  // ------------------------------------------------------------------------------------------------- physics
  _ground(v, x, z) {
    const w = this.world;
    const feet = v.pos.y - v.def.hover;
    return w.groundY ? w.groundY(x, z, feet + 0.65) : (w.heightAt ? w.heightAt(x, z) : 0);
  }
  _physics(v, dt, c) {
    const D = v.def, w = this.world;
    const fx = -Math.sin(v.yaw), fz = -Math.cos(v.yaw), rx = Math.cos(v.yaw), rz = -Math.sin(v.yaw);
    const hasDriver = !!v.seats[0].occ;
    const thr = hasDriver && !(v.ionT > 0) ? clamp(c.throttle, -1, 1) : 0;
    let sp = v.vel.x * fx + v.vel.z * fz;
    let lat = v.vel.x * rx + v.vel.z * rz;
    // boost (skimmer)
    v.boosting = false;
    if (D.boostTime && hasDriver && c.boost && thr > 0.2 && v.boost > 0.02) { v.boosting = true; v.boost = Math.max(0, v.boost - dt / D.boostTime); }
    else if (D.boostTime) v.boost = Math.min(1, v.boost + dt * D.boostRegen);
    const vmax = v.boosting ? D.boostSpeed : D.maxSpeed;
    const target = thr > 0 ? thr * vmax : thr * D.reverse;
    const acc = (Math.sign(target - sp) === Math.sign(sp) || Math.abs(sp) < 0.5) ? (v.boosting ? D.accel * 1.6 : D.accel) : D.brake;
    sp += clamp(target - sp, -acc * dt, acc * dt);
    if (!hasDriver || Math.abs(thr) < 0.05) sp *= Math.exp(-(hasDriver ? 0.6 : 2.0) * dt);
    // steering
    let yawRate = 0;
    if (hasDriver) {
      if (v.type === 'SKIMMER') {
        // bike steers toward the camera heading; A/D add a lateral drift
        const err = wrap(c.aimYaw - v.yaw);
        yawRate = clamp(err * 3.2, -D.turn, D.turn) * (0.35 + 0.65 * Math.min(1, Math.abs(sp) / 8));
        lat += c.steer * 14 * dt;
      } else {
        yawRate = -c.steer * D.turn * (sp < -0.5 ? -1 : 1);
      }
    }
    v.yaw = wrap(v.yaw + yawRate * dt);
    v.bank = damp(v.bank, v.type === 'SKIMMER' ? clamp(-yawRate * 0.22 - c.steer * 0.25 * (hasDriver ? 1 : 0), -0.55, 0.55) : 0, 6, dt);
    lat *= Math.exp(-D.grip * dt);
    // ground sampling (hover over terrain + collider tops)
    const nfx = -Math.sin(v.yaw), nfz = -Math.cos(v.yaw), nrx = Math.cos(v.yaw), nrz = -Math.sin(v.yaw);
    const hl = D.half[2] * 0.8, hw = D.half[0] * 0.8;
    const hc = this._ground(v, v.pos.x, v.pos.z);
    const hf = this._ground(v, v.pos.x + nfx * hl, v.pos.z + nfz * hl), hb = this._ground(v, v.pos.x - nfx * hl, v.pos.z - nfz * hl);
    const hr = this._ground(v, v.pos.x + nrx * hw, v.pos.z + nrz * hw), hL = this._ground(v, v.pos.x - nrx * hw, v.pos.z - nrz * hw);
    const gmax = Math.max(hc, (hf + hb) / 2, (hr + hL) / 2, hc);
    // slope assist: downhill speeds up a little
    sp += clamp((hb - hf) / (2 * hl), -0.5, 0.5) * 9.8 * 0.35 * dt * (v.type === 'SKIMMER' ? 1 : 0.4);
    v.vel.set(nfx * sp + nrx * lat, 0, nfz * sp + nrz * lat);
    const want = gmax + D.hover;
    if (v.pos.y > want + 0.15) v.vy -= 22 * dt;
    else v.vy += ((want - v.pos.y) * 60 - v.vy * 11) * dt;
    v.pos.y += v.vy * dt;
    if (v.pos.y < gmax + D.hover * 0.55) { v.pos.y = gmax + D.hover * 0.55; if (v.vy < 0) v.vy = 0; }
    v.pitchV = damp(v.pitchV, Math.atan2(hf - hb, 2 * hl), 8, dt);
    v.rollV = damp(v.rollV, Math.atan2(hL - hr, 2 * hw), 8, dt);
    // move + collide (circles along the hull)
    const before = Math.hypot(v.vel.x, v.vel.z);
    v.pos.x += v.vel.x * dt; v.pos.z += v.vel.z * dt;
    let pushX = 0, pushZ = 0;
    if (w.resolveCollision) {
      for (const off of D.circles) {
        _a.set(v.pos.x + nfx * off, v.pos.y - D.hover + 0.6, v.pos.z + nfz * off);
        const bx = _a.x, bz = _a.z;
        w.resolveCollision(_a, D.radius, D.half[1] * 2 + 0.6);
        const ddx = _a.x - bx, ddz = _a.z - bz;
        if (ddx || ddz) { v.pos.x += ddx; v.pos.z += ddz; pushX += ddx; pushZ += ddz; }
      }
    }
    const pl = Math.hypot(pushX, pushZ);
    if (pl > 1e-4) {
      const nx = pushX / pl, nz = pushZ / pl;
      const into = -(v.vel.x * nx + v.vel.z * nz);
      if (into > 0) {
        v.vel.x += nx * into * 1.15; v.vel.z += nz * into * 1.15;
        if (into > 12 && this.simHere(v)) {
          const dmg = (into - 12) * (v.type === 'SKIMMER' ? 5 : 2);
          this.applyDamage(v, dmg, v.lastAtt, v.lastWeapon);
          this.battle._emit('vehCrash', { id: v.id, pos: v.pos.clone(), speed: into });
        }
      }
    }
    const b = w.bounds;
    if (b) { v.pos.x = clamp(v.pos.x, b.minX + D.radius, b.maxX - D.radius); v.pos.z = clamp(v.pos.z, b.minZ + D.radius, b.maxZ - D.radius); }
    v.speed = Math.hypot(v.vel.x, v.vel.z);
    void before;
  }

  /** Remote-simulated vehicle: hermite interpolation in the sender's clock (adaptive delay from the stream's jitter),
   *  extrapolation capped at 200 ms, small corrections smoothed out. */
  _interp(v, now) {
    const buf = v.buf;
    if (!buf.length) return;
    const timing = this._timingFor(v);
    const rt = timing.renderTime(now);
    let a = buf[0], b = buf[buf.length - 1], u = 0, mode = 'interp';
    if (rt <= a.t) { b = a; mode = 'hold'; }
    else if (rt >= b.t) { a = b; mode = 'extrap'; }
    else {
      let i = buf.length - 2;
      while (i > 0 && buf[i].t > rt) i--;
      a = buf[i]; b = buf[i + 1]; u = (rt - a.t) / Math.max(1, b.t - a.t);
    }
    const P = this._iP || (this._iP = [0, 0, 0]), V = this._iV || (this._iV = [0, 0, 0]), O = this._iO || (this._iO = [0, 0, 0]);
    if (mode === 'interp') {
      const dt = (b.t - a.t) / 1000;
      hermite3(P, [a.x, a.y, a.z], [a.vx, 0, a.vz], [b.x, b.y, b.z], [b.vx, 0, b.vz], u, dt);
      P[1] = a.y + (b.y - a.y) * u;
      V[0] = a.vx + (b.vx - a.vx) * u; V[1] = 0; V[2] = a.vz + (b.vz - a.vz) * u;
    } else {
      const ex = mode === 'extrap' ? Math.min(0.2, (rt - b.t) / 1000) : 0;
      P[0] = b.x + b.vx * ex; P[1] = b.y; P[2] = b.z + b.vz * ex;
      V[0] = b.vx; V[1] = 0; V[2] = b.vz;
    }
    const sm = v.sm || (v.sm = new ErrorSmoother({ decay: 9, snapDist: 12 }));
    const fdt = v.lastInterp ? Math.min(0.25, Math.max(0, (now - v.lastInterp) / 1000)) : 0;
    v.lastInterp = now;
    sm.apply(P, V, fdt, O, !!v.teleport);
    v.teleport = false;
    v.pos.set(O[0], O[1], O[2]);
    v.yaw = a.yaw + wrap(b.yaw - a.yaw) * u;
    v.vel.set(V[0], 0, V[2]);
    v.speed = Math.hypot(V[0], V[2]);
    v.boosting = !!b.bo;
    v.bank = damp(v.bank, b.bank || 0, 8, 0.016);
    const D = v.def;
    if (D.half) {
      const hl = D.half[2] * 0.8;
      const fx = -Math.sin(v.yaw), fz = -Math.cos(v.yaw);
      const hf = this._ground(v, v.pos.x + fx * hl, v.pos.z + fz * hl), hb = this._ground(v, v.pos.x - fx * hl, v.pos.z - fz * hl);
      v.pitchV = damp(v.pitchV, Math.atan2(hf - hb, 2 * hl), 8, 0.016);
    }
  }
  _timingFor(v) {
    const shared = this.netTiming && this.netTiming[v.bufSrc || 'snap'];
    if (shared) return shared;
    return v.ltiming || (v.ltiming = new LocalTiming(NET_DELAY));
  }
  /** s = [x,y,z,yaw,vx,vz,boost,bank]; senderT = sender clock ms; src = 'veh' (occupant stream) | 'snap' (host snapshot). */
  _pushState(v, s, now, senderT, src = 'snap') {
    const buf = v.buf;
    if (v.bufSrc !== src) { buf.length = 0; v.bufSrc = src; }
    const t = Number.isFinite(senderT) ? senderT : now;
    const shared = this.netTiming && this.netTiming[src];
    if (!shared) this._timingFor(v).onPacket(t, now);
    if (buf.length && t <= buf[buf.length - 1].t) return;
    const first = !buf.length;
    buf.push({ t, x: s[0], y: s[1], z: s[2], yaw: s[3], vx: s[4] || 0, vz: s[5] || 0, bo: s[6] || 0, bank: s[7] || 0 });
    while (buf.length > 2 && buf[1].t < t - 1000) buf.shift();
    if (first || Math.hypot(v.pos.x - s[0], v.pos.z - s[2]) > 12) { v.pos.set(s[0], s[1], s[2]); v.yaw = s[3]; v.teleport = true; if (!first) { buf.length = 0; buf.push({ t, x: s[0], y: s[1], z: s[2], yaw: s[3], vx: s[4] || 0, vz: s[5] || 0, bo: s[6] || 0, bank: s[7] || 0 }); } }
  }

  _contacts(dt) {
    const B = this.battle;
    for (const v of this.vehicles) {
      if (!v.alive || v.def.stationary) continue;
      const sim = this.simHere(v);
      const D = v.def;
      const c = Math.cos(v.yaw), s = Math.sin(v.yaw);
      const speed = v.speed || 0;
      for (const t of B._all) {
        if (!t.alive || t.vehicle) continue;
        const dy = t.position.y - (v.pos.y - D.hover);
        if (dy < -1.2 || dy > D.half[1] * 2 + 0.6) continue;
        const ox = t.position.x - v.pos.x, oz = t.position.z - v.pos.z;
        if (ox * ox + oz * oz > (D.half[2] + 1.5) ** 2) continue;
        const lx = ox * c - oz * s, lz = ox * s + oz * c;
        const r = (t.spec && t.spec.radius) || 0.4;
        const px = D.half[0] + r - Math.abs(lx), pz = D.half[2] + r - Math.abs(lz);
        if (px <= 0 || pz <= 0) continue;
        // run-over damage (decided by the vehicle's simulating peer, attributed to the driver)
        if (sim && speed > 6 && D.ram && t.team !== (v.seats[0].occ ? v.seats[0].occ.team : v.team)) {
          const last = v.ram.get(t) || -9;
          if (this.time - last > 0.6) {
            v.ram.set(t, this.time);
            const dmg = (speed - 4) * (v.type === 'BASTION' ? 14 : 7.5);
            const kb = _a.set(v.vel.x * 0.6 + (ox / (Math.hypot(ox, oz) || 1)) * 4, 5, v.vel.z * 0.6 + (oz / (Math.hypot(ox, oz) || 1)) * 4);
            B._damageSoldier(t, dmg, false, v.seats[0].occ || null, D.name + ' Ram', v.pos, kb);
            B._emit('vehRam', { id: v.id, pos: t.position.clone() });
            if (v.type === 'SKIMMER') this.applyDamage(v, 6, v.lastAtt, v.lastWeapon);
          }
        }
        // push the soldier out of the hull (only soldiers this peer simulates)
        if (t === B.local || (t._botRef && B.authority)) {
          let nlx = 0, nlz = 0;
          if (px < pz) nlx = Math.sign(lx || 1) * px; else nlz = Math.sign(lz || 1) * pz;
          t.position.x += nlx * c + nlz * s; t.position.z += -nlx * s + nlz * c;
        }
      }
      // vehicle-vehicle
      for (const o of this.vehicles) {
        if (o === v || !o.alive) continue;
        const dx = v.pos.x - o.pos.x, dz = v.pos.z - o.pos.z;
        const min = D.radius + o.def.radius + (o.def.stationary ? 0.2 : 0.5);
        const d2 = dx * dx + dz * dz;
        if (d2 >= min * min || d2 < 1e-6) continue;
        if (!sim) continue;
        const d = Math.sqrt(d2), push = (min - d);
        v.pos.x += dx / d * push; v.pos.z += dz / d * push;
        const into = -(v.vel.x * dx + v.vel.z * dz) / d;
        if (into > 0) { v.vel.x += dx / d * into; v.vel.z += dz / d * into; }
      }
    }
  }

  // ------------------------------------------------------------------------------------------------- bots
  /** Is a human (local or remote player) within r metres of the vehicle? */
  _humanNear(v, r) {
    const B = this.battle;
    const hs = [B.local, ...B.remotes.map((x) => x.soldier)];
    for (const h of hs) if (h && h.alive && !h.vehicle && Math.hypot(h.position.x - v.pos.x, h.position.z - v.pos.z) < r) return true;
    return false;
  }
  _assignBots() {
    const B = this.battle;
    // bots drive at most ~half of each team's tanks, leaving the rest for players
    const tanks = { blue: [0, 0], red: [0, 0] };
    for (const v of this.vehicles) {
      if (!v.alive || v.type !== 'BASTION' || !v.team) continue;
      tanks[v.team][0]++;
      if ((v.seats[0].occ && v.seats[0].occ._botRef) || B.bots.some((b) => b.brain.vehGoal && b.brain.vehGoal.v === v && b.brain.vehGoal.k === 0)) tanks[v.team][1]++;
    }
    for (const v of this.vehicles) {
      if (!v.alive || v.type === 'SKIMMER') continue;
      for (let k = 0; k < v.seats.length; k++) {
        if (v.seats[k].occ) continue;
        if (k === 0 && v.type === 'BASTION') {
          if (this._humanNear(v, 40)) continue;
          const t = tanks[v.team || 'blue'];
          if (t[1] >= Math.ceil(t[0] / 2)) continue;
        }
        if (v.type === 'BASTION' && k === 1 && !v.seats[0].occ) continue;
        if (B.bots.some((b) => b.brain.vehGoal && b.brain.vehGoal.v === v && b.brain.vehGoal.k === k)) continue;
        if (v.type === 'WARDEN' && Math.random() < 0.5) continue;
        const maxD = v.type === 'BASTION' ? (k === 0 ? 55 : 40) : 26;
        let best = null, bd = maxD;
        for (const bot of B.bots) {
          const s = bot.soldier, br = bot.brain;
          if (!s.alive || s.vehicle || br.vehGoal || s.classKey === 'HERO' || br.mode === 'cover') continue;
          if (br.vehCd && br.vehCd > B.time) continue;
          if (v.def.teamLock && v.team && v.team !== s.team) continue;
          if (v.type === 'WARDEN') {
            // only defenders of a nearby owned point take posts
            const p = v.pointId ? B._pointById.get(v.pointId) : null;
            if (p && p.owner && p.owner !== s.team) continue;
          }
          const d = s.position.distanceTo(v.pos);
          if (d < bd) { bd = d; best = bot; }
        }
        if (best) { best.brain.vehGoal = { v, k, until: B.time + 14 }; if (k === 0 && v.type === 'BASTION' && v.team) tanks[v.team][1]++; }
      }
    }
  }
  /** Bot walking to its assigned seat. Returns true while it is handling the bot this frame. */
  seekTick(bot, dt) {
    const B = this.battle, s = bot.soldier, b = bot.brain, g = b.vehGoal;
    if (!g || !g.v.alive || g.v.seats[g.k].occ || B.time > g.until || !this.canUse(g.v, s) || (g.k === 0 && g.v.type === 'BASTION' && this._humanNear(g.v, 25)) || (b.target && b.visible && b.target.position.distanceTo(s.position) < 15)) {
      if (g) { b.vehGoal = null; b.vehCd = B.time + 20; }
      return false;
    }
    const dx = g.v.pos.x - s.position.x, dz = g.v.pos.z - s.position.z;
    const d = Math.hypot(dx, dz);
    if (d < (g.v.type === 'BASTION' ? 3.6 : 2.4)) { this.enter(s, g.v, g.k); return true; }
    const want = b.desired.set(dx / d, 0, dz / d);
    B._whisker(s, want);
    const yaw = yawTo(want.x, want.z);
    const turn = 8 * dt;
    s.yaw += clamp(wrap(yaw - s.yaw), -turn, turn);
    const fx = -Math.sin(s.yaw), fz = -Math.cos(s.yaw), rx = Math.cos(s.yaw), rz = -Math.sin(s.yaw);
    const inp = this._seekInp || (this._seekInp = {});
    inp.moveZ = want.x * fx + want.z * fz; inp.moveX = want.x * rx + want.z * rz;
    inp.yaw = s.yaw; inp.pitch = 0; inp.sprint = d > 6; inp.crouch = false; inp.aim = false; inp.jump = b.jumpReq; b.jumpReq = false;
    b.wantMove = true;
    s.update(dt, inp);
    s.weaponTick(dt, false);
    return true;
  }
  /** Bot occupant (authority): aim, fire and (for drivers) navigate. */
  driveBot(bot, dt) {
    const B = this.battle, s = bot.soldier, b = bot.brain, v = s.vehicle, k = s.seat;
    if (!v) return;
    const c = v.ctl[k];
    s.anim.dead = !s.alive;
    // bail out of a burning vehicle sometimes
    if (v.hp / v.def.hp < 0.2 && Math.random() < dt * 0.6) { this.exit(s); b.vehCd = B.time + 30; return; }
    const t = b.target;
    c.fire = false;
    if (t && t.alive && b.visible && B.time > b.reactUntil) {
      if (!c.aimPoint) c.aimPoint = new THREE.Vector3();
      const tv = t.vehicle && t._vehHidden ? t.vehicle : null;
      if (tv) c.aimPoint.set(tv.pos.x, tv.pos.y + 0.6, tv.pos.z); else c.aimPoint.set(t.position.x, t.position.y + 1.1, t.position.z);
      const W = VWEAPONS[v.def.seats[k].weapon];
      const m = this._pivot(v, k, _b);
      const dist = m.distanceTo(c.aimPoint);
      // lead + difficulty error
      if (t.velocity) c.aimPoint.addScaledVector(t.velocity, dist / W.boltSpeed * B.diff.lead);
      b.vAimOffT = (b.vAimOffT || 0) - dt;
      if (b.vAimOffT <= 0 || !b.vAimOff) { b.vAimOffT = 0.25; (b.vAimOff || (b.vAimOff = new THREE.Vector3())).set(Math.random() - 0.5, (Math.random() - 0.5) * 0.5, Math.random() - 0.5).multiplyScalar(dist * B.diff.aimErr * 1.6 * (B.siege && s.team === B.siege.defender ? 1.15 : 1)); }
      c.aimPoint.add(b.vAimOff);
      const dx = c.aimPoint.x - m.x, dy = c.aimPoint.y - m.y, dz = c.aimPoint.z - m.z;
      c.aimYaw = yawTo(dx, dz); c.aimPitch = Math.atan2(dy, Math.hypot(dx, dz));
      const err = Math.abs(wrap(c.aimYaw - v.aim[k].yaw)) + Math.abs(c.aimPitch - v.aim[k].pitch) * 0.5;
      if (B.time > (b.vBurstT || 0)) { b.vBurstOn = !b.vBurstOn; b.vBurstT = B.time + (b.vBurstOn ? 0.6 + Math.random() * 0.9 : 0.3 + Math.random() * 0.5); }
      const ws = v.wst[k];
      c.fire = dist < W.range * 0.9 && err < (W.splash ? 0.05 : 0.12) && (W.splash || (b.vBurstOn && ws.heat < 0.85));
      b.vehIdleT = 0;
    } else {
      c.aimPoint = null;
      b.vehIdleT = (b.vehIdleT || 0) + dt;
      if (v.type === 'WARDEN') { c.aimYaw = v.pad.yaw + Math.sin(B.time * 0.4 + b.index) * 0.6; c.aimPitch = 0; }
      else if (k === 1) { c.aimYaw = v.yaw + Math.sin(B.time * 0.5 + b.index) * 1.2; c.aimPitch = 0.05; }
      if (v.type === 'WARDEN' && b.vehIdleT > 45) { this.exit(s); b.vehCd = B.time + 40; return; }
    }
    if (k === 0 && v.type === 'BASTION') this._botNav(v, bot, dt, c);
  }
  _botNav(v, bot, dt, c) {
    const B = this.battle, b = bot.brain;
    const N = v.nav || (v.nav = { last: v.pos.clone(), t: 0, stuck: 0, revT: 0, revDir: 1 });
    const sq = b.squad;
    let obj = sq && sq.objective ? B._pointById.get(sq.objective) : null;
    if (!obj || (obj.owner === v.team && B.points.some((p) => p.owner !== v.team && (!B.siege || p.active)))) {
      let bd = 1e9;
      for (const p of B.points) { if (p.owner === v.team || (B.siege && !p.active)) continue; const d = p.position.distanceTo(v.pos); if (d < bd) { bd = d; obj = p; } }
    }
    c.throttle = 0; c.steer = 0;
    if (!obj) return;
    const dObj = Math.hypot(obj.position.x - v.pos.x, obj.position.z - v.pos.z);
    if (!b.target || !b.visible) { c.aimYaw = yawTo(obj.position.x - v.pos.x, obj.position.z - v.pos.z); c.aimPitch = 0; }
    // stuck recovery
    N.t += dt;
    if (N.t > 1.2) {
      const moved = Math.hypot(v.pos.x - N.last.x, v.pos.z - N.last.z);
      if (N.wanted && moved < 1.0 && N.revT <= 0) { N.stuck++; N.revT = 1.3 + Math.random() * 0.6; N.revDir = Math.random() < 0.5 ? -1 : 1; }
      else if (moved > 2) N.stuck = 0;
      N.last.copy(v.pos); N.t = 0;
    }
    if (N.revT > 0) { N.revT -= dt; c.throttle = -0.8; c.steer = N.revDir; N.wanted = false; return; }
    if (dObj < 15) { N.wanted = false; return; } // hold the point and shoot
    const dir = B._flowDir(obj.id, v.pos, _a) || _a.set(obj.position.x - v.pos.x, 0, obj.position.z - v.pos.z).normalize();
    // wide-body probe: veer away from blocked cells beside the path
    const fx = dir.x, fz = dir.z, rx = -fz, rz = fx;
    const L = !B._freeAt(v.pos.x + fx * 4 - rx * 2.2, v.pos.z + fz * 4 - rz * 2.2), R = !B._freeAt(v.pos.x + fx * 4 + rx * 2.2, v.pos.z + fz * 4 + rz * 2.2);
    if (L && !R) { dir.x += rx * 0.6; dir.z += rz * 0.6; } else if (R && !L) { dir.x -= rx * 0.6; dir.z -= rz * 0.6; }
    const want = yawTo(dir.x, dir.z);
    const err = wrap(want - v.yaw);
    c.steer = clamp(-err * 2.2, -1, 1);
    c.throttle = Math.cos(err) > 0.6 ? 1 : Math.cos(err) > 0 ? 0.35 : 0.1;
    N.wanted = true;
  }

  // ------------------------------------------------------------------------------------------------- network
  /** g_veh payload for the local occupant (body state when this peer simulates the vehicle). */
  packLocal() {
    const ls = this.localSeat();
    if (!ls) return null;
    const { v, k } = ls;
    const p = { id: v.id, k, ty: r3(v.aim[k].yaw), tp: r3(v.aim[k].pitch), f: v.ctl[k].fire ? 1 : 0, t: Math.round(performance.now()) };
    if (k === 0 && this.simHere(v) && !v.def.stationary) {
      p.s = [r2(v.pos.x), r2(v.pos.y), r2(v.pos.z), r3(v.yaw), r2(v.vel.x), r2(v.vel.z), v.boosting ? 1 : 0, r2(v.bank)];
      p.hp = Math.round(v.hp); p.al = v.alive ? 1 : 0; p.ka = v.lastAtt;
    }
    return p;
  }
  /** The other human's occupant state. */
  applyRemote(p) {
    const v = this.byId.get(p && p.id);
    if (!v) return;
    const k = p.k | 0;
    const o = v.seats[k] && v.seats[k].occ;
    if (o && o === this.battle.local) return;
    if (p.ty !== undefined) { v.aim[k].yaw = p.ty; v.aim[k].pitch = p.tp || 0; }
    if (p.s && !this.simHere(v)) this._pushState(v, p.s, performance.now(), p.t, 'veh');
    if (p.hp !== undefined && !this.simHere(v)) {
      v.hp = p.hp;
      if (p.ka != null) v.lastAtt = p.ka;
      if (!p.al && v.alive) this._destroy(v, false);
    }
  }
  /** Host snapshot rows. */
  makeSnap() {
    return this.vehicles.map((v) => [v.id, r2(v.pos.x), r2(v.pos.y), r2(v.pos.z), r3(v.yaw), Math.round(v.hp), v.alive ? 1 : 0,
      v.seats.map((x) => (x.occ ? x.occ.id : 0)), v.aim.map((a) => [r3(a.yaw), r3(a.pitch)]),
      (v.boosting ? 1 : 0) | (v.ctl[0] && v.ctl[0].fire ? 2 : 0) | (v.ctl[1] && v.ctl[1].fire ? 4 : 0), v.team === 'blue' ? 1 : v.team === 'red' ? 2 : 0,
      r2(v.vel.x), r2(v.vel.z), v.lastAtt ?? 0, r2(v.bank)]);
  }
  applySnap(rows, senderT) {
    const B = this.battle, now = performance.now();
    for (const e of rows) {
      const [id, x, y, z, yaw, hp, alive, seats, aims, fl, team, vx, vz, ka, bank] = e;
      const v = this.byId.get(id);
      if (!v) continue;
      const tm = team === 1 ? 'blue' : team === 2 ? 'red' : null;
      if (tm !== v.team) v.team = tm;
      const sim = this.simHere(v);
      // seats (host is authoritative; keep our own claim for a grace period)
      for (let k = 0; k < v.seats.length; k++) {
        const want = seats[k] ? B._findSoldier(seats[k]) : null;
        const cur = v.seats[k].occ;
        if (want === cur) { v.seats[k].mm = 0; continue; }
        if (cur === B.local || want === B.local) {
          v.seats[k].mm = (v.seats[k].mm || 0) + 1;
          if (v.seats[k].mm < 15) continue;
          v.seats[k].mm = 0;
        }
        if (cur) this.exit(cur, true);
        if (want && want !== B.local && !want.vehicle && v.alive) { v.seats[k].occ = null; this.enter(want, v, k); }
      }
      for (let k = 0; k < v.seats.length; k++) {
        if (this.seatHere(v, k)) continue;
        const a = aims[k]; if (a) { v.aim[k].yaw = a[0]; v.aim[k].pitch = a[1]; }
        v.remoteFire[k] = !!(fl & (2 << k));
      }
      if (sim) continue;
      if (alive && !v.alive) { v.alive = true; v.hp = hp; this._place(v); v.pos.set(x, y, z); v.yaw = yaw; if (v.meshTeam !== v.team) this._makeMesh(v); if (v.mesh) v.mesh.root.visible = true; }
      if (!v.def.stationary) this._pushState(v, [x, y, z, yaw, vx, vz, fl & 1, bank], now, senderT, 'snap');
      else v.pos.set(x, y, z);
      v.hp = hp;
      if (ka) v.lastAtt = ka;
      if (!alive && v.alive) this._destroy(v, false);
    }
  }

  // ------------------------------------------------------------------------------------------------- visuals
  _updateMeshes(dt) {
    for (const v of this.vehicles) {
      const M = v.mesh;
      if (!M) continue;
      M.root.visible = v.alive;
      if (!v.alive) continue;
      M.root.position.copy(v.pos);
      v.recoilT = Math.max(0, (v.recoilT || 0) - dt * 3);
      if (v.type === 'WARDEN') {
        M.root.rotation.y = v.pad.yaw;
        M.yoke.rotation.y = wrap(v.aim[0].yaw - v.pad.yaw);
        M.gun.rotation.x = v.aim[0].pitch;
        continue;
      }
      const bob = Math.sin(this.time * 2.2 + v.pos.x) * 0.04;
      M.root.position.y += bob;
      M.root.rotation.set(0, v.yaw, 0);
      M.body.rotation.set(v.pitchV, 0, v.rollV + v.bank);
      if (v.type === 'BASTION') {
        M.tur.rotation.y = wrap(v.aim[0].yaw - v.yaw);
        M.bar.rotation.x = v.aim[0].pitch;
        M.bar.position.z = -1.25 + v.recoilT * 0.35;
        M.top.rotation.y = wrap(v.aim[1].yaw - v.aim[0].yaw);
        M.top.rotation.x = v.aim[1].pitch;
      }
    }
  }

  dispose() {
    if (this.world.scene) for (const v of this.vehicles) if (v.mesh) this.world.scene.remove(v.mesh.root);
  }
}

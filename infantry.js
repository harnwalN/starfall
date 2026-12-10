// infantry.js — STARFALL: GROUND ASSAULT battle logic.
// Bolts (pooled InstancedMesh), grenades, bot AI (squads, objectives, cover, flanking), control points,
// reinforcement tickets, kill feed and networking hooks. Follows GROUND_CONTRACT.md "infantry.js (Agent C)".
// Original content only (Vanguard Accord vs Hollow Throne).
import * as THREE from 'three';
import { Soldier, CLASSES, RemoteSoldier } from './soldier.js';
import { heroMethods } from './heroes.js';
import { WEAPONS, falloffMul, chargeDamage, botLoadout } from './weapons.js';
import { VehicleManager } from './vehicles.js';
import { Props } from './props.js';
import { Gadgets, gadgetMethods } from './gadgets.js';
import { BattleEvents } from './groundevents.js';
import { tacticMethods } from './bottactics.js';

const BURN_BY_NAME = new Map(Object.values(WEAPONS).filter((w) => w.burn).map((w) => [w.name, w]));

// ---------------------------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------------------------
const TEAM_COLOR = { blue: 0x44ccff, red: 0xff5533 };
const TEAM_NAME = { blue: 'Vanguard Accord', red: 'Hollow Throne' };
const ENEMY = { blue: 'red', red: 'blue' };
const CLASS_KEYS = ['TROOPER', 'HEAVY', 'SCOUT', 'HERO'];
const CLASS_PATTERN = ['TROOPER', 'TROOPER', 'HEAVY', 'SCOUT'];

const MAX_BOLTS = 900;
const BOLT_LEN = 2.6;
const MAX_NADES = 24;
const NADE_G = 16, NADE_FUSE = 2.5, NADE_RADIUS = 7, NADE_DMG = 125, NADE_SPEED = 18, NADE_NAME = 'Thermal Grenade';
const CAP_RADIUS = 12, CAP_STAGE_T = 9, CAP_MULT_MAX = 3, CAP_DECAY = 0.05;
export const CAPTURE = { RADIUS: CAP_RADIUS, STAGE_T: CAP_STAGE_T, MULT_MAX: CAP_MULT_MAX };
export const SIEGE = { STAGES: [['A'], ['B'], ['C'], ['D', 'E']], ATTACKER: 'blue', DEFENDER: 'red', TICKETS: 170, REFUND: 10, TIME: 300, BONUS: 85,
  STAGE_T: 7, DEF_AIM: 1.15, RESPAWN: { attacker: 4, defender: 5.5 } };
const SCORE = { kill: 100, head: 50, capture: 150, assist: 50, defend: 75 };
const HEAL_AURA = 6;
const BLEED_INTERVAL = 3;
const RESPAWN_TIME = 5;
const REGEN_DELAY = 6, REGEN_RATE = 8;
const NAV_CELL = 2;
const ENGAGE_CAP = 3;
const INTERP_MS = 140;
const PREF_RANGE = { TROOPER: 28, HEAVY: 20, SCOUT: 55 };
const WEAPON_RANGE = { carbine: 28, burst: 38, scatter: 9, rotary: 20, charge: 40, rocket: 34, dmr: 60, sniper: 95, smg: 13, pistol: 18, autopistol: 12,
  plasma: 11, pulse: 26, rail: 45, arclance: 35 };

const DIFF = {
  easy: {
    reaction: 0.8, aimErr: 0.022, moveErr: 0.13, turn: 4.0, dmgVsHuman: 0.5, detect: 70, fov: 0.55,
    burst: [0.3, 0.7], pause: [0.6, 1.1], nade: 0.12, coverHp: 0.3, lead: 0.3, strafe: 0.5, semiDelay: [0.5, 1.0],
  },
  normal: {
    reaction: 0.45, aimErr: 0.014, moveErr: 0.08, turn: 6.0, dmgVsHuman: 0.75, detect: 90, fov: 0.4,
    burst: [0.5, 1.0], pause: [0.35, 0.7], nade: 0.22, coverHp: 0.38, lead: 0.7, strafe: 0.75, semiDelay: [0.3, 0.7],
  },
  ace: {
    reaction: 0.22, aimErr: 0.008, moveErr: 0.045, turn: 9.0, dmgVsHuman: 1.0, detect: 110, fov: 0.25,
    burst: [0.6, 1.3], pause: [0.2, 0.45], nade: 0.32, coverHp: 0.45, lead: 1.0, strafe: 1.0, semiDelay: [0.15, 0.4],
  },
};

// Original callsigns. Accord: military ranks. Throne: cult-like ranks.
const NAMES = {
  blue: ['Sgt. Vell', 'Pvt. Orrin', 'Cpl. Dace', 'Lt. Maren', 'Pvt. Kesh', 'Spc. Tolland', 'Cpl. Ivri', 'Pvt. Brannoch',
    'Sgt. Halloway', 'Pvt. Seyla', 'Spc. Quorne', 'Lt. Adair', 'Pvt. Rusk', 'Cpl. Tamsin', 'Sgt. Odell', 'Pvt. Wynn'],
  red: ['Reaver Mox', 'Thrall Ghent', 'Herald Syx', 'Castellan Ruun', 'Thrall Avo', 'Reaver Teln', 'Thrall Kord',
    'Herald Vey', 'Reaver Isk', 'Thrall Pell', 'Castellan Drae', 'Reaver Oth', 'Thrall Zev', 'Herald Quill',
    'Reaver Basq', 'Thrall Nyre'],
};

// ---------------------------------------------------------------------------------------------------------------
// Scratch + helpers
// ---------------------------------------------------------------------------------------------------------------
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _v4 = new THREE.Vector3();
const _v5 = new THREE.Vector3(), _v6 = new THREE.Vector3(), _v7 = new THREE.Vector3();
const _q1 = new THREE.Quaternion(), _m1 = new THREE.Matrix4(), _scale = new THREE.Vector3();
const _eye = new THREE.Vector3(), _tgt = new THREE.Vector3(), _mz = new THREE.Vector3(), _dir = new THREE.Vector3();
const Z_POS = new THREE.Vector3(0, 0, 1);
const _fwBase = new THREE.Vector3(), _fwDir0 = new THREE.Vector3(), _bl1 = new THREE.Vector3(), _bl2 = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
const _input = { moveX: 0, moveZ: 0, yaw: 0, pitch: 0, jump: false, sprint: false, crouch: false, aim: false };

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const rand = (a, b) => a + Math.random() * (b - a);
const wrapAngle = (a) => { a = (a + Math.PI) % (Math.PI * 2); if (a < 0) a += Math.PI * 2; return a - Math.PI; };
const yawTo = (dx, dz) => Math.atan2(-dx, -dz);
const r2 = (x) => Math.round(x * 100) / 100;
const r3 = (x) => Math.round(x * 1000) / 1000;

function crouchT(s) { return s._crouchT !== undefined ? s._crouchT : (s.crouching ? 1 : 0); }
function eyeOf(s, out) {
  if (s.eyePosition) return s.eyePosition(out);
  return out.set(s.position.x, s.position.y + 1.6 - 0.5 * crouchT(s), s.position.z);
}
function headOf(s, out) {
  if (s.headPosition) return s.headPosition(out);
  return out.set(s.position.x, s.position.y + 1.65 - 0.5 * crouchT(s), s.position.z);
}
function chestOf(s, out) {
  return out.set(s.position.x, s.position.y + 1.2 - 0.35 * crouchT(s), s.position.z);
}
function heightOf(s) {
  if (s.currentHeight) return s.currentHeight();
  return 1.8 - 0.55 * crouchT(s);
}

// Closest approach of segment P (p0 + d1*s) and Q (q0 + d2*t). Returns dist^2, sets _segS.
let _segS = 0;
function segSeg(p0x, p0y, p0z, d1x, d1y, d1z, q0x, q0y, q0z, d2x, d2y, d2z) {
  const rx = p0x - q0x, ry = p0y - q0y, rz = p0z - q0z;
  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;
  let s = 0, t = 0;
  if (a <= 1e-9 && e <= 1e-9) { s = 0; t = 0; }
  else if (a <= 1e-9) { s = 0; t = clamp(f / e, 0, 1); }
  else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= 1e-9) { t = 0; s = clamp(-c / a, 0, 1); }
    else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      s = denom > 1e-9 ? clamp((b * f - c * e) / denom, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = clamp(-c / a, 0, 1); }
      else if (t > 1) { t = 1; s = clamp((b - c) / a, 0, 1); }
    }
  }
  _segS = s;
  const cx = p0x + d1x * s - (q0x + d2x * t);
  const cy = p0y + d1y * s - (q0y + d2y * t);
  const cz = p0z + d1z * s - (q0z + d2z * t);
  return cx * cx + cy * cy + cz * cz;
}
// Segment vs sphere: returns s in [0,1] of closest approach if within r, else -1.
function segSphere(p0x, p0y, p0z, dx, dy, dz, cx, cy, cz, r) {
  const len2 = dx * dx + dy * dy + dz * dz;
  const ox = p0x - cx, oy = p0y - cy, oz = p0z - cz;
  const s = len2 > 1e-9 ? clamp(-(ox * dx + oy * dy + oz * dz) / len2, 0, 1) : 0;
  const x = ox + dx * s, y = oy + dy * s, z = oz + dz * s;
  return x * x + y * y + z * z <= r * r ? s : -1;
}

// Glowing bolt geometry (crossed ribbons, vertex-colour glow profile, additive) — same approach as combat.js.
function makeBoltGeometry() {
  const pos = [], col = [], idx = [];
  const zs = [-0.5, -0.4, 0.4, 0.5], zf = [0.0, 1.0, 1.0, 0.0];
  const xs = [-1, -0.35, 0, 0.35, 1], xf = [0.0, 0.55, 1.6, 0.55, 0.0];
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

function packAnim(s) {
  const a = s.anim || {};
  return (Math.round(clamp(a.speed || 0, 0, 20) * 10) << 8) | (a.firing ? 1 : 0) | (s.crouching ? 2 : 0) | (a.aiming ? 4 : 0)
    | (a.guard ? 8 : 0) | (a.dash ? 16 : 0) | (a.slam ? 32 : 0) | ((a.jet || 0) > 0.3 ? 64 : 0) | ((a.tumble || 0) > 0.5 ? 128 : 0);
}
const _IDLE_CTL = { attack: false, guard: false, dash: false, slam: false };

// ---------------------------------------------------------------------------------------------------------------
// Battle
// ---------------------------------------------------------------------------------------------------------------
export class Battle {
  constructor(world, opts = {}) {
    this.world = world;
    this.opts = opts;
    this.difficulty = DIFF[opts.difficulty] ? opts.difficulty : 'normal';
    this.diff = DIFF[this.difficulty];
    this.authority = opts.authority !== false;
    this.teamSize = opts.teamSize ?? 12;
    this.ticketsStart = opts.tickets ?? 150;
    this.mode = opts.mode === 'siege' ? 'siege' : 'conquest';
    this.siege = this.mode === 'siege' ? { stage: 0, timer: SIEGE.TIME, overtime: false, attacker: SIEGE.ATTACKER, defender: SIEGE.DEFENDER } : null;

    this.bots = [];       // [{soldier, handle, brain}]
    this.remotes = [];    // [{soldier (proxy), handle}]
    this.tickets = { blue: this.ticketsStart, red: this.ticketsStart };
    if (this.siege) { this.tickets[SIEGE.ATTACKER] = SIEGE.TICKETS; this.tickets[SIEGE.DEFENDER] = Infinity; }
    this.kills = 0; this.deaths = 0; this.score = 0;
    this.messages = [];
    this.killFeed = [];
    this.winner = null;
    this.onEvent = null;
    this.time = 0;
    this.stats = new Map(); // id -> {id,name,team,classKey,kills,deaths,score,isBot}

    this.local = null;
    for (const h of opts.humans || []) {
      if (!h || !h.soldier) continue;
      if (h.local && !this.local) this.local = h.soldier;
      else this.remotes.push({ soldier: h.soldier, handle: h.handle || null });
    }
    for (const r of this.remotes) this._stat(r.soldier, false);
    if (this.local) this._stat(this.local, false);
    this._localWasAlive = !!(this.local && this.local.alive);
    this._localAttacker = null;
    this._nadeCd = 0;
    this._lastHp = new Map();

    this.points = (world.controlPoints || []).map((cp, i, arr) => ({
      id: cp.id, name: cp.name || ('Point ' + cp.id), position: cp.position.clone(),
      owner: this.siege ? SIEGE.DEFENDER : i === 0 ? 'blue' : i === arr.length - 1 ? 'red' : null,
      progress: this.siege ? (SIEGE.DEFENDER === 'blue' ? 1 : -1) : i === 0 ? 1 : i === arr.length - 1 ? -1 : 0,
      _sent: null, blueCount: 0, redCount: 0, contested: false, locked: false, active: true,
      contrib: new Map(), attackAlertT: -99, gaining: null,
    }));
    if (this.siege) this._siegeActivate();
    this._pointById = new Map(this.points.map((p) => [p.id, p]));
    this._bleedAcc = 0;

    this._base = {};
    for (const t of ['blue', 'red']) {
      const zones = this._zones(t);
      const c = new THREE.Vector3();
      for (const z of zones) c.add(z.position);
      if (zones.length) c.divideScalar(zones.length);
      this._base[t] = c;
    }

    this._engaged = new Map();
    this._thinkCursor = 0;
    this._squads = { blue: [], red: [] };
    this._commanderT = { blue: 0, red: 0.9 };
    this._nadeLog = [];      // bot grenade launches for snapshots
    this._feedSeq = 1;
    this._seenFeed = new Set();
    this._snapCount = 0;
    this._botById = new Map();
    this._soldierInfo = new Map(); // soldier -> 'local'|'bot'|'remote'

    this._initBolts();
    this._initNades();
    this._heroInit();
    this._buildNav();
    for (const p of this.points) this._sendPoint(p);
    this.props = new Props(world, this);
    this.vehicles = new VehicleManager(world, this);
    this.capStats = new Map(); // id -> captures
    this._navInit();
    this.gadgets = new Gadgets(this);
    this.events = new BattleEvents(this);
    this._dropT = 0;
  }

  // =============================================================================================================
  // Public API
  // =============================================================================================================
  spawnBots() {
    if (!this.authority) return;
    for (const team of ['blue', 'red']) {
      const humans = this._humanCount(team);
      const need = Math.max(0, this.teamSize - humans);
      let have = this.bots.filter((b) => b.soldier.team === team).length;
      let i = have;
      while (have < need) {
        this._addBot(team, i, CLASS_PATTERN[i % CLASS_PATTERN.length]);
        have++; i++;
      }
    }
    this._rebuildSquads();
  }

  addRemote(proxy, handle) {
    if (!proxy) return;
    const ex = this.remotes.find((r) => r.soldier === proxy || r.soldier.id === proxy.id);
    if (ex) { ex.soldier = proxy; ex.handle = handle || ex.handle; }
    else this.remotes.push({ soldier: proxy, handle: handle || null });
    this._stat(proxy, false);
    if (this.authority && this.bots.length) this._trimBots(proxy.team);
  }

  /** Extra: remove a departed remote human; authority refills the slot with a bot. */
  removeRemote(id) {
    const i = this.remotes.findIndex((r) => r.soldier.id === id);
    if (i < 0) return;
    const team = this.remotes[i].soldier.team;
    this.remotes.splice(i, 1);
    if (this.authority && this.bots.length) {
      const n = this.bots.filter((b) => b.soldier.team === team).length;
      if (n < this.teamSize - this._humanCount(team)) { this._addBot(team, n, CLASS_PATTERN[n % 4]); this._rebuildSquads(); }
    }
  }

  respawnLocal(spawnPos, yaw = 0) {
    const s = this.local;
    if (!s) return;
    s.respawn(spawnPos, yaw);
    this._localWasAlive = true;
    this._localAttacker = null;
    this._lastHp.set(s, s.hp);
    s._lastDmgT = -99;
  }

  respawnOptions(team) {
    const out = [];
    const zones = this._zones(team);
    if (zones.length) {
      const z = zones[(Math.random() * zones.length) | 0];
      out.push({ label: 'BASE', position: z.position.clone(), yaw: z.yaw || 0 });
    }
    const fw = this.siege && team === this.siege.attacker ? this._siegeForward() : null;
    if (fw) out.push({ label: 'FORWARD', position: fw.clone(), yaw: yawTo(this._base[ENEMY[team]].x - fw.x, this._base[ENEMY[team]].z - fw.z) });
    for (const p of this.points) {
      if (p.owner !== team) continue;
      if (this.siege && p.active) continue; // no spawning on the objective under attack
      const pos = this._freeSpotNear(p.position, 3, 9) || p.position.clone();
      out.push({ label: 'POINT ' + p.id, position: pos, yaw: yawTo(this._base[ENEMY[team]].x - pos.x, this._base[ENEMY[team]].z - pos.z), pointId: p.id });
    }
    return out;
  }

  /** Extra: apply damage to the LOCAL soldier coming from the network ('remoteHit' received). */
  applyLocalHit(dmg, head, attackerId, fromPos, kb, weapon) {
    const s = this.local;
    if (!s || !s.alive) return;
    const att = this._findSoldier(attackerId);
    const fp = fromPos ? _v7.set(fromPos.x ?? fromPos[0], fromPos.y ?? fromPos[1], fromPos.z ?? fromPos[2]) : (att ? att.position : null);
    this._localAttacker = att || this._localAttacker;
    this._localWeapon = weapon || (att ? (att.spec && att.spec.weapon.name) : null);
    this._localHead = !!head;
    const r = s.damage(dmg, fp);
    if (kb && !r.killed && s.applyImpulse) s.applyImpulse(+(kb.x ?? kb[0]) || 0, +(kb.y ?? kb[1]) || 0, +(kb.z ?? kb[2]) || 0);
    if (!r.killed) this._hitEffects(s, this._localWeapon, att);
    s._lastDmgT = this.time;
    this._emit('playerHit', { dmg, fromPos: fp ? fp.clone() : null, head: !!head });
  }

  applyBotHit(botId, dmg, head, attackerId, kb, weapon) {
    if (!this.authority) return;
    const bot = this._botById.get(botId);
    if (!bot || !bot.soldier.alive) return;
    const att = this._findSoldier(attackerId);
    const kv = kb ? _v6.set(+(kb.x ?? kb[0]) || 0, +(kb.y ?? kb[1]) || 0, +(kb.z ?? kb[2]) || 0) : null;
    this._damageSoldier(bot.soldier, dmg, !!head, att, weapon || (att && att.spec ? att.spec.weapon.name : 'Blaster'), att ? att.position : null, kv);
  }

  showRemoteFire(origin, dir, color, speed, opts = {}) {
    const def = opts.w ? (WEAPONS[opts.w] || this.vehicles.weaponDef(opts.w)) : null;
    const n = Math.max(1, Math.min(12, opts.n | 0 || 1));
    for (let i = 0; i < n; i++) {
      _v1.copy(origin); _v2.copy(dir).normalize();
      if (n > 1 && i > 0) this._applySpread(_v2, (def && def.pelletSpread) || 0.07);
      this._spawnBolt(null, _v1, _v2, speed || 300, 0, 1, color ?? 0xffffff, 'visual', (def && def.range) || 260, '', def, opts.sz || (def && def.boltSize) || 1);
    }
  }

  showRemoteGrenade(origin, vel, throwerId) {
    let thrower = throwerId !== undefined ? this._findSoldier(throwerId) : null;
    if (!thrower) {
      let best = 1e9;
      for (const r of this.remotes) {
        const d = r.soldier.position.distanceToSquared(origin);
        if (d < best) { best = d; thrower = r.soldier; }
      }
    }
    this._spawnNade(origin, vel, thrower, thrower ? thrower.team : 'red', this.authority);
  }

  remoteDied(victimId, killerId) {
    const r = this.remotes.find((x) => x.soldier.id === victimId);
    const victim = r ? r.soldier : null;
    if (victim && !this.authority) { this._markDowned(victim); return; } // guest: feed/tickets arrive via snapshot
    if (!this.authority) return;
    if (!victim) return;
    if (victim._deathCounted) return;
    victim._deathCounted = true;
    victim.alive = false;
    const killer = killerId !== undefined && killerId !== null ? this._findSoldier(killerId) : (victim._lastAttacker || null);
    this._onDeath(victim, killer, victim._lastWeapon || (killer && killer.spec ? killer.spec.weapon.name : ''), !!victim._lastHead);
  }

  /** Extra: rows for the Tab scoreboard. */
  scoreboard() {
    const rows = [];
    for (const st of this.stats.values()) rows.push({ ...st, caps: this.capStats.get(st.id) || 0, isLocal: !!(this.local && st.id === this.local.id) });
    rows.sort((a, b) => b.score - a.score || b.kills - a.kills);
    return rows;
  }

  /** Extra: every soldier this battle knows about. */
  allSoldiers() {
    const out = [];
    if (this.local) out.push(this.local);
    for (const r of this.remotes) out.push(r.soldier);
    for (const b of this.bots) out.push(b.soldier);
    return out;
  }

  // =============================================================================================================
  // Update
  // =============================================================================================================
  update(dt, localInput = {}) {
    if (!(dt > 0)) return;
    dt = Math.min(dt, 0.1);
    this.time += dt;
    this._rebuildLists();

    // remote proxies interpolation (idempotent; groundmode may also call it)
    const nowMs = typeof performance !== 'undefined' ? performance.now() : this.time * 1000;
    for (const r of this.remotes) {
      const s = r.soldier;
      if (s.update && s.isRemote) s.update(nowMs);
      if (s.alive) s._deathCounted = false;
    }

    this._trackDamage(dt);
    this._localWeapons(dt, localInput);

    if (this.authority) {
      this._updateBotsAuthority(dt);
    } else {
      this._updateBotsRemote(dt);
    }

    this.vehicles.update(dt, localInput.veh || null);
    this._updateBolts(dt);
    this._updateNades(dt);
    this.props.update(dt);
    this.gadgets.update(dt);
    this.events.update(dt);
    if (this.authority) { this._dropT -= dt; if (this._dropT <= 0) { this._dropT = 1.5; this._dropRace(); } }
    this._updateOrbitals(dt);
    if (this.authority) this._updateHeroSpawns(dt);
    this._heroQueueCheck();
    this.fx.update(dt);

    // local death detection (damage may have been applied by main directly)
    const L = this.local;
    if (L) {
      if (this._localWasAlive && (!L.alive || L.hp <= 0)) {
        L.alive = false;
        this._localWasAlive = false;
        this._onDeath(L, this._localAttacker, this._localWeapon || '', !!this._localHead);
      } else if (!this._localWasAlive && L.alive && L.hp > 0) this._localWasAlive = true;
    }

    if (this.authority) {
      this._updateCapture(dt);
      this._updateTickets(dt);
    }
    this._updateBoltMesh();
    this._updateNadeMeshes();

    // prune
    if (this.messages.length > 12) this.messages.splice(0, this.messages.length - 12);
    if (this.killFeed.length > 12) this.killFeed.splice(0, this.killFeed.length - 12);
  }

  // =============================================================================================================
  // Internals: bookkeeping
  // =============================================================================================================
  _emit(type, data) {
    if (this.onEvent) try { this.onEvent(type, data); } catch (e) { console.error(e); }
  }
  _msg(text) { this.messages.push({ text, time: this.time }); }

  _zones(team) {
    try { return this.world.spawnZones(team) || []; } catch (e) { return []; }
  }

  _stat(s, isBot) {
    let st = this.stats.get(s.id);
    if (!st) {
      st = { id: s.id, name: s.name, team: s.team, classKey: s.classKey, kills: 0, deaths: 0, score: 0, isBot };
      this.stats.set(s.id, st);
    }
    st.name = s.name; st.team = s.team; st.classKey = s.classKey;
    return st;
  }

  _humanCount(team) {
    let n = 0;
    if (this.local && this.local.team === team) n++;
    for (const r of this.remotes) if (r.soldier.team === team) n++;
    return n;
  }

  _findSoldier(id) {
    if (id === undefined || id === null) return null;
    if (this.local && this.local.id === id) return this.local;
    for (const r of this.remotes) if (r.soldier.id === id) return r.soldier;
    const b = this._botById.get(id);
    return b ? b.soldier : null;
  }

  _kind(s) {
    if (s === this.local) return 'local';
    if (s._botRef) return 'bot';
    return 'remote';
  }

  _rebuildLists() {
    const all = this._all || (this._all = []);
    all.length = 0;
    const tl = this._teamLists || (this._teamLists = { blue: [], red: [] });
    tl.blue.length = 0; tl.red.length = 0;
    const add = (s) => { all.push(s); (tl[s.team] || tl.blue).push(s); };
    if (this.local) add(this.local);
    for (const r of this.remotes) add(r.soldier);
    for (const b of this.bots) add(b.soldier);
  }

  _trackDamage(dt) {
    // regen + detect damage applied outside the battle (by main / net)
    const ctl = this.authority ? this._all : (this.local ? [this.local] : []);
    for (const s of ctl) {
      if (s.isRemote) continue;
      if (s.supp > 0) s.supp = Math.max(0, s.supp - (this.time - (s._suppT ?? -9) < 0.6 ? 0.1 : 0.45) * dt);
      if (s._burnT > 0 && s.alive) {
        s._burnT -= dt; s._burnAcc = (s._burnAcc || 0) + s._burnDps * dt;
        if (s._burnAcc >= 4 || s._burnT <= 0) { const d = s._burnAcc; s._burnAcc = 0; this._damageSoldier(s, d, false, s._burnBy || null, 'Plasma Burn', null, null, false, true); }
      }
      const last = this._lastHp.get(s);
      if (last !== undefined && s.hp < last - 1e-6) s._lastDmgT = this.time;
      if (s.alive && !s.spec.noRegen && s.hp < s.spec.hp && this.time - (s._lastDmgT ?? -99) > REGEN_DELAY) {
        s.hp = Math.min(s.spec.hp, s.hp + REGEN_RATE * dt);
      }
      // friendly point heal aura
      if (s.alive && s.hp < s.spec.hp && this.time - (s._lastDmgT ?? -99) > 2) {
        for (const p of this.points) {
          if (p.owner !== s.team) continue;
          const dx = s.position.x - p.position.x, dz = s.position.z - p.position.z;
          if (dx * dx + dz * dz < CAP_RADIUS * CAP_RADIUS) { s.hp = Math.min(s.spec.hp, s.hp + HEAL_AURA * dt); s._healT = this.time; break; }
        }
      }
      this._lastHp.set(s, s.hp);
    }
  }

  // =============================================================================================================
  // Bots: creation
  // =============================================================================================================
  _addBot(team, index, classKey) {
    const id = (team === 'blue' ? 'B' : 'R') + index;
    const name = NAMES[team][index % NAMES[team].length];
    const spot = this._spawnSpotFor(team, null);
    const s = new Soldier(classKey, team, spot.position, this.world, { id, name, isBot: true, yaw: spot.yaw, loadout: botLoadout(classKey) });
    s.respawn(spot.position, spot.yaw);
    const handle = this.world.addSoldier(s, team);
    const bot = { soldier: s, handle, brain: this._newBrain(index) };
    s._botRef = bot;
    this.bots.push(bot);
    this._botById.set(id, bot);
    this._stat(s, true);
    return bot;
  }

  _trimBots(team) {
    const need = Math.max(0, this.teamSize - this._humanCount(team));
    let list = this.bots.filter((b) => b.soldier.team === team);
    while (list.length > need) {
      const victim = list.find((b) => !b.soldier.alive) || list[list.length - 1];
      this._removeBot(victim);
      list = this.bots.filter((b) => b.soldier.team === team);
    }
    this._rebuildSquads();
  }

  _removeBot(bot) {
    this._setTarget(bot, null);
    const i = this.bots.indexOf(bot);
    if (i >= 0) this.bots.splice(i, 1);
    this._botById.delete(bot.soldier.id);
    this.stats.delete(bot.soldier.id);
    try { this.world.removeSoldier(bot.handle); } catch (e) { /* ignore */ }
  }

  _newBrain(index) {
    return {
      index, squad: null, mode: 'move', nextThink: this.time + Math.random() * 0.4,
      target: null, visible: false, lastSeenT: -99, lastKnown: new THREE.Vector3(), reactUntil: 0, trackT: 0,
      alertBy: null, alertT: -99, nextScan: 0,
      hold: null, holdUntil: 0, holdPointId: null, lookYaw: null,
      coverSpot: null, coverUntil: 0, coverCd: 0, peekT: 0,
      strafeDir: 1, strafeT: 0, crouchUntil: 0, jumpReq: false,
      burstOn: false, burstT: 0, semiT: 0, trig: false,
      aimOff: new THREE.Vector3(), aimOffT: 0,
      nadeCd: this.time + rand(6, 14),
      lastPos: new THREE.Vector3(), stuckAcc: 0, sideT: 0, sideDir: new THREE.Vector3(), wantMove: false,
      avoidT: 0, avoidDir: new THREE.Vector3(), evadeT: 0, evadeDir: new THREE.Vector3(),
      respawnT: 0, desired: new THREE.Vector3(), sprint: false,
      stillT: 0, maxStuck: 0,
      route: null, holdNode: null, navCtl: null, routeFails: 0, healPt: null, reviving: null, bound: null, boundUntil: 0, boundWait: 0,
      dropGoal: null, mineCd: this.time + rand(8, 20), atPerchT: 0,
    };
  }

  _rebuildSquads() {
    for (const team of ['blue', 'red']) {
      const list = this.bots.filter((b) => b.soldier.team === team);
      const n = Math.max(1, Math.round(list.length / 3));
      const old = this._squads[team];
      const squads = [];
      for (let i = 0; i < n; i++) {
        squads.push(old[i] || { id: team + i, team, objective: null, role: 'attack', flank: false, since: 0, flankSide: Math.random() < 0.5 ? -1 : 1 });
      }
      this._squads[team] = squads;
      list.forEach((b, i) => { b.brain.squad = squads[i % n]; });
    }
    this._commanderT.blue = 0; this._commanderT.red = 0;
  }

  // =============================================================================================================
  // Bots: commander (squad objectives)
  // =============================================================================================================
  _commander(team) {
    const squads = this._squads[team];
    if (!squads.length || !this.points.length) return;
    const base = this._base[team];
    const enemy = ENEMY[team];
    const pts = this.siege ? this.points.filter((p) => p.active) : this.points;
    if (!pts.length) return;
    const dBase = (p) => p.position.distanceTo(base);
    const ov = (p) => (this.events && this.events.isOverload(p.id) ? 60 : 0);
    const notOwned = pts.filter((p) => p.owner !== team).sort((a, b) => dBase(a) - dBase(b) + (a.owner === enemy ? 25 : 0) - (b.owner === enemy ? 25 : 0) - ov(a) + ov(b));
    const owned = pts.filter((p) => p.owner === team);
    const threatened = owned.filter((p) => (team === 'blue' ? p.redCount : p.blueCount) > 0 || Math.abs(p.progress) < 0.99)
      .sort((a, b) => dBase(b) - dBase(a));
    const frontline = owned.slice().sort((a, b) => dBase(b) - dBase(a))[0] || null;

    squads.forEach((sq, i) => {
      let want = null, role = 'attack', flank = false;
      if (i === 0 && (threatened.length || (frontline && notOwned.length < pts.length - 1))) {
        want = threatened[0] || frontline; role = 'defend';
      } else if (notOwned.length) {
        const k = (i === squads.length - 1 && notOwned.length > 1 && squads.length > 2) ? 1 : 0;
        want = notOwned[Math.min(k, notOwned.length - 1)];
        flank = (i % 2 === 1);
      } else {
        // we own everything: spread defenders over the points nearest the enemy
        const byEnemy = owned.slice().sort((a, b) => a.position.distanceTo(this._base[enemy]) - b.position.distanceTo(this._base[enemy]));
        want = byEnemy[i % Math.min(2, byEnemy.length)]; role = 'defend';
      }
      if (!want) return;
      // stickiness: keep an attack objective until it is ours, unless a point is threatened
      const cur = sq.objective ? this._pointById.get(sq.objective) : null;
      const curValid = cur && ((sq.role === 'attack' && cur.owner !== team) || (sq.role === 'defend' && cur.owner === team));
      if (curValid && this.time - sq.since < 25 && !(role === 'defend' && sq.role !== 'defend')) return;
      if (sq.objective !== want.id || sq.role !== role) {
        sq.objective = want.id; sq.role = role; sq.flank = flank; sq.since = this.time;
        sq.flankSide = Math.random() < 0.5 ? -1 : 1;
      }
    });
  }

  // =============================================================================================================
  // Bots: authority update
  // =============================================================================================================
  _updateBotsAuthority(dt) {
    for (const t of ['blue', 'red']) {
      this._commanderT[t] -= dt;
      if (this._commanderT[t] <= 0) { this._commanderT[t] = 2.0; this._commander(t); }
    }
    // staggered round-robin thinking
    const n = this.bots.length;
    if (n) {
      const cap = Math.max(4, Math.ceil(n / 8));
      let done = 0;
      for (let k = 0; k < n && done < cap; k++) {
        const idx = (this._thinkCursor + k) % n;
        const bot = this.bots[idx];
        if (bot.brain.nextThink <= this.time) {
          bot.brain.nextThink = this.time + rand(0.2, 0.4);
          if (bot.soldier.alive) this._think(bot);
          done++;
          this._thinkCursor = (idx + 1) % n;
        }
      }
    }
    for (const bot of this.bots) {
      const s = bot.soldier;
      if (!s.alive) {
        bot.brain.respawnT -= dt;
        s.update(dt, null);
        if (bot.brain.respawnT <= 0 && !this.winner) this._respawnBot(bot);
        continue;
      }
      this._driveBot(bot, dt);
    }
  }

  _respawnBot(bot) {
    const s = bot.soldier;
    const spot = this._spawnSpotFor(s.team, bot.brain.squad);
    this._unHero(s);
    if (Math.random() < 0.3 && s.classKey !== 'HERO') s.loadoutPrefs[s.classKey] = botLoadout(s.classKey);
    s.respawn(spot.position, spot.yaw);
    s._lastDmgT = -99;
    this._lastHp.set(s, s.hp);
    const b = bot.brain;
    this._setTarget(bot, null);
    b.mode = 'move'; b.hold = null; b.coverSpot = null; b.stuckAcc = 0; b.lastPos.copy(s.position);
    b.burstOn = false; b.alertBy = null; b.nadeCd = this.time + rand(6, 12); b.stillT = 0;
    b.route = null; b.holdNode = null; b.reviving = null; b.dropGoal = null; b.bound = null; b.healPt = null; b.routeFails = 0;
  }

  _spawnSpotFor(team, squad) {
    // SIEGE attackers mostly use the forward spawn
    if (this.siege && team === this.siege.attacker && Math.random() < 0.7) {
      const fw = this._siegeForward();
      if (fw) {
        const pos = this._freeSpotNear(fw, 0, 6) || fw.clone();
        const e = this._base[ENEMY[team]];
        return { position: pos, yaw: yawTo(e.x - pos.x, e.z - pos.z) };
      }
    }
    // own point nearest the squad objective (if safe), else base
    let best = null;
    if (squad && squad.objective) {
      const obj = this._pointById.get(squad.objective);
      let bd = 1e9;
      for (const p of this.points) {
        if (p.owner !== team) continue;
        if (this.siege && p.active) continue;
        const enemyNear = team === 'blue' ? p.redCount : p.blueCount;
        if (enemyNear > 0) continue;
        const d = obj ? p.position.distanceTo(obj.position) : 0;
        if (d < bd) { bd = d; best = p; }
      }
      const baseD = obj ? this._base[team].distanceTo(obj.position) : 1e9;
      if (best && bd > baseD) best = null;
    }
    if (best) {
      const pos = this._freeSpotNear(best.position, 3, 9);
      if (pos) {
        const e = this._base[ENEMY[team]];
        return { position: pos, yaw: yawTo(e.x - pos.x, e.z - pos.z) };
      }
    }
    const zones = this._zones(team);
    if (!zones.length) return { position: new THREE.Vector3(), yaw: 0 };
    const z = zones[(Math.random() * zones.length) | 0];
    const pos = this._freeSpotNear(z.position, 0, 3) || z.position.clone();
    return { position: pos, yaw: z.yaw || 0 };
  }

  _setTarget(bot, t) {
    const b = bot.brain;
    if (b.target === t) return;
    if (b.target) {
      const c = (this._engaged.get(b.target) || 1) - 1;
      if (c <= 0) this._engaged.delete(b.target); else this._engaged.set(b.target, c);
    }
    b.target = t;
    if (t && this.authority && this.time > 3 && bot.soldier && bot.soldier.alive && !(this._engaged.get(t) > 0)) {
      const c = this._describeContact(bot.soldier, t);
      this._callout(bot.soldier.team, c.text, c.key);
    }
    if (t) {
      this._engaged.set(t, (this._engaged.get(t) || 0) + 1);
      b.reactUntil = this.time + this.diff.reaction * rand(0.7, 1.3);
      b.trackT = 0;
      b.visible = true;
      b.lastSeenT = this.time;
      b.lastKnown.copy(t.position);
    }
  }

  // ---- think (staggered, expensive stuff: LOS, target selection, cover search) -------------------------------
  _think(bot) {
    const s = bot.soldier, b = bot.brain, D = this.diff;
    eyeOf(s, _eye);

    // stuck tracking
    const moved = Math.hypot(s.position.x - b.lastPos.x, s.position.z - b.lastPos.z);
    const dtThink = 0.3;
    if (b.wantMove && moved < 0.25) b.stuckAcc += dtThink; else b.stuckAcc = Math.max(0, b.stuckAcc - dtThink * 2);
    b.maxStuck = Math.max(b.maxStuck, b.stuckAcc);
    b.lastPos.copy(s.position);
    const onGraph = !!(b.route && b.route.stage === 'graph') || s._ladder || s._zip || this._elevated(s);
    if (b.stuckAcc > 0.9 && b.sideT <= this.time && !onGraph) {
      b.jumpReq = true;
      const a = Math.random() * Math.PI * 2;
      b.sideDir.set(Math.cos(a), 0, Math.sin(a));
      // prefer a free direction
      for (let k = 0; k < 6; k++) {
        const ang = Math.random() * Math.PI * 2;
        if (this._freeAt(s.position.x + Math.cos(ang) * 2.5, s.position.z + Math.sin(ang) * 2.5)) { b.sideDir.set(Math.cos(ang), 0, Math.sin(ang)); break; }
      }
      b.sideT = this.time + 0.8;
    }
    if (b.stuckAcc > 3 && !onGraph) { b.hold = null; b.coverSpot = null; b.bound = null; if (b.mode === 'cover' || b.mode === 'chase') b.mode = 'move'; b.stuckAcc = 1; }

    // grenade evasion
    for (const g of this.nades) {
      if (!g.active || g.team === s.team && g.thrower !== s) continue;
      const d = g.pos.distanceTo(s.position);
      if (d < NADE_RADIUS + 1 && g.fuse < 2.2) {
        b.evadeDir.set(s.position.x - g.pos.x, 0, s.position.z - g.pos.z);
        if (b.evadeDir.lengthSq() < 1e-4) b.evadeDir.set(1, 0, 0);
        b.evadeDir.normalize();
        b.evadeT = this.time + 1.2;
        break;
      }
    }

    // ---- perception ----
    if (this.winner) { this._setTarget(bot, null); return; }
    const storm = this.events ? this.events.storm : 0;
    const detect = D.detect * (1 - 0.55 * storm);
    if (b.target) {
      const t = b.target;
      const d = t.position.distanceTo(s.position);
      if (!t.alive || d > detect * 1.3) this._setTarget(bot, null);
      else {
        chestOf(t, _tgt);
        let los = this.world.lineOfSight(_eye, _tgt);
        if (!los && d < 60) los = this.world.lineOfSight(_eye, headOf(t, _tgt));
        if (los) { b.visible = true; b.lastSeenT = this.time; b.lastKnown.copy(t.position); }
        else {
          b.visible = false;
          if (this.time - b.lastSeenT > 4) this._setTarget(bot, null);
        }
      }
    }
    if ((!b.target || !b.visible || this.time > b.nextScan) && !(b.mode === 'cover' && b.target)) {
      b.nextScan = this.time + rand(0.8, 1.3);
      const cand = this._candidates(bot);
      let checks = 0;
      for (const c of cand) {
        if (c.s === b.target) continue;
        if (checks >= 2) break;
        checks++;
        chestOf(c.s, _tgt);
        if (!this.world.lineOfSight(_eye, _tgt)) continue;
        const curD = b.target && b.visible ? b.target.position.distanceTo(s.position) : 1e9;
        if (c.score < curD * 0.7 || !b.visible) { this._setTarget(bot, c.s); }
        break;
      }
    }

    // ---- cover when hurt ----
    const hpFrac = s.hp / s.spec.hp;
    const threat = b.target || (this.time - b.alertT < 3 ? b.alertBy : null);
    if (b.mode !== 'cover' && hpFrac < D.coverHp && threat && this.time > b.coverCd && !s.spec.hero) {
      const spot = this._findCover(s, threat.position);
      b.coverCd = this.time + rand(10, 16);
      if (spot) { b.coverSpot = spot; b.mode = 'cover'; b.coverUntil = this.time + rand(4, 6.5); b.peekT = 0; }
    }
    if (b.mode === 'cover' && (this.time > b.coverUntil || hpFrac > 0.85)) { b.mode = 'move'; b.coverSpot = null; }

    // ---- grenades ----
    if (b.target && s.grenades > 0 && this.time > b.nadeCd && b.mode !== 'cover' && s.throwable !== 'mine') {
      const t = b.target;
      const d = t.position.distanceTo(s.position);
      if (d > 9 && d < 32) {
        let cluster = 0;
        for (const o of this._teamLists[t.team]) if (o.alive && o.position.distanceToSquared(t.position) < 36) cluster++;
        const hiding = !b.visible && this.time - b.lastSeenT < 3;
        if ((cluster >= 2 || hiding) && Math.random() < D.nade * (cluster >= 3 ? 2 : 1)) {
          if (this._botThrow(bot, hiding ? b.lastKnown : t.position, hiding)) b.nadeCd = this.time + rand(14, 24);
          else b.nadeCd = this.time + 3;
        }
      }
    }

    // ---- mode selection ----
    if (b.mode !== 'cover') {
      if (b.target && b.visible) b.mode = 'fight';
      else if (b.target && !b.visible && this.time - b.lastSeenT < 3.5 && b.squad && b.squad.role === 'attack'
        && b.lastKnown.distanceTo(s.position) < 35) b.mode = 'chase';
      else b.mode = 'move';
    }

    // ---- v3 tactics: suppression, revives, heal, gadgets, bounding, routes ----
    this._tacticsThink(bot);
    // ---- objective / hold spot ----
    if (b.mode === 'move') this._planObjective(bot);

    // ---- separation from allies (steering hint) ----
    b.avoidDir.set(0, 0, 0);
    for (const o of this._teamLists[s.team]) {
      if (o === s || !o.alive) continue;
      const dx = s.position.x - o.position.x, dz = s.position.z - o.position.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < 2.2 && d2 > 1e-4) { const d = Math.sqrt(d2); b.avoidDir.x += dx / d * (1.5 - d); b.avoidDir.z += dz / d * (1.5 - d); }
    }

    // ---- strafe / crouch rhythm in fights ----
    if (b.mode === 'fight') {
      if (this.time > b.strafeT) {
        b.strafeDir = Math.random() < 0.5 ? -1 : 1;
        if (Math.random() > D.strafe) b.strafeDir = 0;
        b.strafeT = this.time + rand(0.7, 2.0);
        const crouchChance = s.classKey === 'SCOUT' ? 0.45 : s.classKey === 'HEAVY' ? 0.3 : 0.22;
        if (Math.random() < crouchChance) b.crouchUntil = this.time + rand(1.0, 2.6);
        if (this.difficulty === 'ace' && Math.random() < 0.08) b.jumpReq = true;
      }
    }
  }

  _candidates(bot) {
    const s = bot.soldier, b = bot.brain, D = this.diff;
    const out = this._candBuf || (this._candBuf = []);
    out.length = 0;
    const fx = -Math.sin(s.yaw), fz = -Math.cos(s.yaw);
    for (const t of this._teamLists[ENEMY[s.team]]) {
      if (!t.alive) continue;
      const dx = t.position.x - s.position.x, dz = t.position.z - s.position.z;
      const d = Math.hypot(dx, dz);
      if (d > D.detect * (1 - 0.55 * (this.events ? this.events.storm : 0))) continue;
      const alerted = b.alertBy === t && this.time - b.alertT < 3;
      const heard = t.anim && t.anim.firing && d < 45;
      const inFov = d < 14 || (dx * fx + dz * fz) / (d || 1) > D.fov;
      if (!inFov && !alerted && !heard) continue;
      const eng = this._engaged.get(t) || 0;
      const hero = t.classKey === 'HERO';
      if (eng >= ENGAGE_CAP && d > 12 && !alerted && !hero) continue;
      let score = d + eng * (hero ? 3 : 8);
      if (hero) score *= 0.55;   // focus heroes
      const human = !t._botRef;
      if (human && !alerted) score += 12 + eng * 6;
      if (alerted) score *= 0.5;
      out.push({ s: t, score });
    }
    out.sort((a, b2) => a.score - b2.score);
    return out;
  }

  _planObjective(bot) {
    const s = bot.soldier, b = bot.brain, sq = b.squad;
    if (b.healPt) {
      if (!b.hold || b.holdPointId !== 'heal' + b.healPt.id) { b.holdPointId = 'heal' + b.healPt.id; b.hold = this._freeSpotNear(b.healPt.position, 1, 6) || b.healPt.position.clone(); b.holdUntil = this.time + 30; b.route = null; b.holdNode = null; }
      return;
    }
    const obj = sq && sq.objective ? this._pointById.get(sq.objective) : null;
    if (!obj) { b.hold = null; return; }
    if (b.holdPointId !== obj.id || !b.hold || this.time > b.holdUntil) {
      const oldNode = b.holdNode;
      b.holdPointId = obj.id;
      b.holdNode = null;
      if (b.route && b.route.purpose !== 'exit') b.route = null;
      if (oldNode != null && this._perchClaim.get(oldNode) === bot) this._perchClaim.delete(oldNode);
      const e = this._base[ENEMY[s.team]];
      // perches: windows / doorways / roofs overlooking the objective; flank squads sometimes go through buildings
      const perch = this._pickPerch(bot, obj, sq);
      const via = !perch && sq && sq.flank && sq.role === 'attack' ? this._pickVia(bot, obj) : null;
      if (perch) {
        b.hold = new THREE.Vector3(perch.x, perch.y, perch.z); b.holdNode = perch.id;
        b.route = this._newRoute(perch.id, 'perch');
        this._perchClaim.set(perch.id, bot);
        b.holdUntil = this.time + rand(22, 40);
        b.lookYaw = perch.perch.yaw;
        if (!b.route) { b.holdNode = null; b.hold = null; }
      } else if (via) {
        b.route = this._newRoute(via.id, 'via');
        b.hold = this._holdSpot(obj, s.team, sq) || obj.position.clone();
        b.holdUntil = this.time + rand(25, 40);
        b.lookYaw = yawTo(e.x - obj.position.x, e.z - obj.position.z) + rand(-0.9, 0.9);
      }
      if (!b.hold) {
        b.hold = this._holdSpot(obj, s.team, sq) || obj.position.clone();
        b.holdUntil = this.time + rand(7, 15);
        // look outward from the point toward the enemy side
        b.lookYaw = yawTo(e.x - obj.position.x, e.z - obj.position.z) + rand(-0.9, 0.9);
      }
    }
  }

  _holdSpot(point, team, sq) {
    let best = null, bestScore = -1e9;
    const e = this._base[ENEMY[team]];
    const ax = e.x - point.position.x, az = e.z - point.position.z;
    const al = Math.hypot(ax, az) || 1;
    const lx = -az / al, lz = ax / al;
    for (let k = 0; k < 10; k++) {
      const a = Math.random() * Math.PI * 2, r = rand(2.5, 9.5);
      let x = point.position.x + Math.cos(a) * r, z = point.position.z + Math.sin(a) * r;
      if (sq && sq.flank) { x += lx * sq.flankSide * 3; z += lz * sq.flankSide * 3; }
      if (!this._freeAt(x, z)) continue;
      const f = this._field(point.id);
      const ci = this._cellIndex(x, z);
      if (f && ci >= 0 && !Number.isFinite(f[ci])) continue;
      let score = Math.random() * 2 + (this._nearCover(x, z) ? 3 : 0);
      if (Math.hypot(x - point.position.x, z - point.position.z) > CAP_RADIUS - 1.5) score -= 10;
      if (score > bestScore) { bestScore = score; best = _v1.set(x, 0, z).clone(); }
    }
    if (best) best.y = this._groundAt(best.x, best.z);
    return best;
  }

  _findCover(s, threatPos) {
    const cols = this._collidersNear(s.position.x, s.position.z, 20);
    if (!cols.length) return null;
    cols.sort((a, b) => a.d - b.d);
    const tEye = _v5.set(threatPos.x, threatPos.y + 1.5, threatPos.z);
    let best = null, bd = 1e9, checks = 0;
    for (const c of cols) {
      if (checks >= 6) break;
      const col = c.c;
      const cx = (col.min.x + col.max.x) * 0.5, cz = (col.min.z + col.max.z) * 0.5;
      const hx = (col.max.x - col.min.x) * 0.5, hz = (col.max.z - col.min.z) * 0.5;
      const g = this._groundAt(cx, cz);
      if (col.max.y - g < 1.0 || col.min.y - g > 0.6) continue;
      let tx = cx - threatPos.x, tz = cz - threatPos.z;
      const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
      const k = Math.min(Math.abs(tx) > 1e-3 ? hx / Math.abs(tx) : 1e9, Math.abs(tz) > 1e-3 ? hz / Math.abs(tz) : 1e9) + 0.9;
      const x = cx + tx * k, z = cz + tz * k;
      if (!this._freeAt(x, z)) continue;
      const gy = this._groundAt(x, z);
      checks++;
      if (this.world.lineOfSight(tEye, _v6.set(x, gy + 1.0, z))) continue;
      const d = Math.hypot(x - s.position.x, z - s.position.z);
      if (d < bd) { bd = d; best = new THREE.Vector3(x, gy, z); }
    }
    return best;
  }

  _botThrow(bot, targetPos, high) {
    const s = bot.soldier;
    const o = eyeOf(s, _v1).clone();
    o.y += 0.2;
    const dx = targetPos.x - o.x, dz = targetPos.z - o.z, dy = targetPos.y + 0.3 - o.y;
    const d = Math.hypot(dx, dz);
    const v = NADE_SPEED, g = NADE_G;
    const disc = v ** 4 - g * (g * d * d + 2 * dy * v * v);
    if (disc < 0 || d < 1) return false;
    const sq = Math.sqrt(disc);
    const th = Math.atan((v * v + (high ? sq : -sq)) / (g * d));
    const err = (this.difficulty === 'ace' ? 0.04 : this.difficulty === 'normal' ? 0.08 : 0.13);
    const yaw = Math.atan2(dx, dz) + rand(-err, err);
    const vh = v * Math.cos(th) * rand(1 - err, 1 + err);
    const vel = new THREE.Vector3(Math.sin(yaw) * vh, v * Math.sin(th), Math.cos(yaw) * vh);
    s.grenades--;
    this._spawnNade(o, vel, s, s.team, true);
    this._nadeLog.push([r2(o.x), r2(o.y), r2(o.z), r2(vel.x), r2(vel.y), r2(vel.z), s.team === 'blue' ? 0 : 1]);
    if (this._nadeLog.length > 8) this._nadeLog.shift();
    return true;
  }

  // ---- drive (every frame: movement, aim, fire) --------------------------------------------------------------
  _driveBot(bot, dt) {
    const s = bot.soldier, b = bot.brain, D = this.diff;
    if (s.vehicle) { this.vehicles.driveBot(bot, dt); return; }
    if (b.vehGoal && !b.reviving && !b.dropGoal && !(b.route && b.route.stage === 'graph') && !this._elevated(s) && this.vehicles.seekTick(bot, dt)) return;
    if (s.spec.hero && this._driveHeroBot(bot, dt)) return;
    const inp = _input;
    inp.jump = false; inp.sprint = false; inp.crouch = false; inp.aim = false; inp.interact = false;
    let desiredYaw = s.yaw, desiredPitch = 0;
    const want = b.desired.set(0, 0, 0);
    let sprint = false, crouch = false, aim = false, trigger = false;
    const t = b.target;
    const tout = this._tout || (this._tout = {});
    tout.sprint = false; tout.crouch = false; tout.yaw = null; tout.graph = false; tout.arrived = false;
    let graphMove = false;
    b.navCtl = null;
    const atPerch = b.holdNode != null && b.hold && Math.hypot(b.hold.x - s.position.x, b.hold.z - s.position.z) < 1.3 && Math.abs(b.hold.y - s.position.y) < 1.2;

    if (this.winner) {
      // celebrate / idle
    } else if (b.mode !== 'fight' && b.mode !== 'cover' && this._tacticsDrive(bot, want, dt, tout)) {
      // revive / supply-drop race / multi-level route / cover bound
      sprint = tout.sprint; crouch = tout.crouch; graphMove = tout.graph;
      if (tout.yaw !== null) desiredYaw = tout.yaw;
      if (b.navCtl && b.navCtl.faceYaw != null) desiredYaw = b.navCtl.faceYaw;
      if (b.alertBy && this.time - b.alertT < 1.5 && !t && want.lengthSq() < 1e-3) desiredYaw = yawTo(b.alertBy.position.x - s.position.x, b.alertBy.position.z - s.position.z);
    } else if (b.mode === 'cover' && b.coverSpot) {
      const dx = b.coverSpot.x - s.position.x, dz = b.coverSpot.z - s.position.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.8) {
        want.set(dx / d, 0, dz / d); sprint = d > 3;
        desiredYaw = yawTo(dx, dz);
      } else {
        // in cover: crouch, face the threat, peek and shoot now and then
        const th = t || b.alertBy;
        if (th) desiredYaw = yawTo(th.position.x - s.position.x, th.position.z - s.position.z);
        b.peekT += dt;
        const cyc = b.peekT % 3.2;
        crouch = cyc < 2.0;
        if (!crouch && t && b.visible) { aim = true; trigger = this._aimAndShouldFire(bot, dt, t); desiredYaw = b._aimYaw; desiredPitch = b._aimPitch; }
      }
    } else if (b.mode === 'fight' && t) {
      const dx = t.position.x - s.position.x, dz = t.position.z - s.position.z;
      const d = Math.hypot(dx, dz) || 1;
      const ux = dx / d, uz = dz / d;
      trigger = this._aimAndShouldFire(bot, dt, t);
      desiredYaw = b._aimYaw; desiredPitch = b._aimPitch;
      const pref = WEAPON_RANGE[s.weaponKey] || PREF_RANGE[s.classKey] || 28;
      // rocket / sniper users pull the sidearm up close
      const pw = s.slots && s.slots[0] && s.slots[0].def;
      if (pw && (pw.splash || pw.key === 'sniper') && s.slot === 0 && d < 9) s.switchSlot(1);
      else if (pw && s.slot === 1 && d > 16 && (s.slots[0].mag > 0 || s.slots[0].reserve > 0 || !s.slots[0].usesMag)) s.switchSlot(0);
      const role = b.squad ? b.squad.role : 'attack';
      let fwd = 0;
      if (d > pref + 12 && role === 'attack') fwd = 1;
      else if (d < pref * 0.45) fwd = -0.7;
      // defenders don't leave the point
      const obj = b.squad && b.squad.objective ? this._pointById.get(b.squad.objective) : null;
      let px = 0, pz = 0;
      if (obj && role === 'defend') {
        const ox = obj.position.x - s.position.x, oz = obj.position.z - s.position.z;
        const od = Math.hypot(ox, oz);
        if (od > CAP_RADIUS - 2) { px = ox / od; pz = oz / od; fwd = Math.min(fwd, 0.2); }
      }
      want.set(ux * fwd - uz * b.strafeDir * 0.9 + px, 0, uz * fwd + ux * b.strafeDir * 0.9 + pz);
      crouch = this.time < b.crouchUntil;
      if (crouch) want.multiplyScalar(0.3);
      // holding a window / roof perch (or anywhere upstairs): stay put and peek instead of strafing off the edge
      if (atPerch || this._elevated(s)) { want.set(0, 0, 0); crouch = ((this.time + b.index * 0.7) % 2.6) < 0.9; }
      const wdk = s.wdef();
      const scopedW = wdk.zoomSight && wdk.zoomSight.scoped;
      aim = scopedW ? true : (d > 25 && Math.random() < 0.9);
      if (scopedW && !crouch) want.multiplyScalar(wdk.key === 'sniper' ? 0.25 : 0.6);
      if (wdk.key === 'sniper' && d > 40) crouch = crouch || (b.index % 2 === 0);
    } else if (b.mode === 'chase') {
      const dx = b.lastKnown.x - s.position.x, dz = b.lastKnown.z - s.position.z;
      const d = Math.hypot(dx, dz);
      if (d > 2) { want.set(dx / d, 0, dz / d); desiredYaw = yawTo(dx, dz); }
      else b.mode = 'move';
      aim = true;
    } else {
      // objective movement
      const sq = b.squad;
      const obj = sq && sq.objective ? this._pointById.get(sq.objective) : null;
      if (b.hold) {
        const dx = b.hold.x - s.position.x, dz = b.hold.z - s.position.z;
        const d = Math.hypot(dx, dz);
        if (d > 1.0) {
          let usedFlow = false;
          if (obj && d > 10) {
            const f = this._flowDir(obj.id, s.position, _v3);
            if (f) { want.copy(_v3); usedFlow = true; }
          }
          if (!usedFlow) want.set(dx / d, 0, dz / d);
          desiredYaw = yawTo(want.x, want.z);
          sprint = d > 18 && !(b.alertBy && this.time - b.alertT < 2);
        } else {
          // holding: look around, crouch sometimes (perches: watch the window's arc, duck more)
          if (b.lookYaw !== null) desiredYaw = b.lookYaw + Math.sin(this.time * 0.4 + b.index) * (b.holdNode != null ? 0.35 : 0.5);
          crouch = b.holdNode != null ? ((this.time + b.index) % 3.4) < 1.6 : ((b.index + Math.floor(this.time / 4)) % 3) === 0;
          if (b.alertBy && this.time - b.alertT < 3) desiredYaw = yawTo(b.alertBy.position.x - s.position.x, b.alertBy.position.z - s.position.z);
        }
      }
      if (b.alertBy && this.time - b.alertT < 1.5 && !t) {
        desiredYaw = yawTo(b.alertBy.position.x - s.position.x, b.alertBy.position.z - s.position.z);
      }
    }

    // overrides: grenade evasion, unstick sidestep, whisker avoidance on the grid
    if (this.time < b.evadeT) { want.copy(b.evadeDir); sprint = true; crouch = false; graphMove = false; }
    if (this.time < b.sideT && !graphMove && !b.reviving) { want.copy(b.sideDir); }
    if (want.lengthSq() > 1e-4) {
      want.normalize();
      if (!graphMove && !this._elevated(s)) this._whisker(s, want);
      want.x += b.avoidDir.x * 0.8; want.z += b.avoidDir.z * 0.8;
      const l = Math.hypot(want.x, want.z);
      if (l > 1) { want.x /= l; want.z /= l; }
    }
    b.wantMove = (want.lengthSq() > 0.04 && !crouch) || !!(b.navCtl && b.navCtl.moveZ);
    if (b.wantMove) b.stillT = 0; else b.stillT += dt;

    // turn toward desired yaw at the difficulty turn rate
    const turn = D.turn * dt * (b.mode === 'fight' ? 1 : 1.4);
    s.yaw = s.yaw + clamp(wrapAngle(desiredYaw - s.yaw), -turn, turn);
    const pitch = s.pitch + clamp(desiredPitch - s.pitch, -turn, turn);

    // world dir -> local move
    const fx = -Math.sin(s.yaw), fz = -Math.cos(s.yaw), rx = Math.cos(s.yaw), rz = -Math.sin(s.yaw);
    inp.moveZ = want.x * fx + want.z * fz;
    inp.moveX = want.x * rx + want.z * rz;
    inp.yaw = s.yaw; inp.pitch = pitch;
    inp.sprint = sprint && !trigger; inp.crouch = crouch; inp.aim = aim;
    inp.jump = b.jumpReq && !graphMove; b.jumpReq = false;
    if (b.navCtl) { if (b.navCtl.moveZ) { inp.moveZ = b.navCtl.moveZ; inp.moveX = 0; } if (b.navCtl.interact) inp.interact = true; }
    s.update(dt, inp);
    if (s.spec.melee) { this._heroTick(s, dt, _IDLE_CTL); return; }

    // weapon
    const w = s.wdef(), W = s.weapon;
    const autoLike = w.type === 'auto' || w.type === 'spin';
    let trig = trigger;
    if (w.type === 'charge') {
      // hold to charge, release when (nearly) full
      trig = trigger && !(W && W.charging && W.charge >= 0.85 + (b.index % 3) * 0.05);
    } else if (!autoLike) {
      // semi / burst / bolt: pulse the trigger with a human-ish delay
      if (trigger && this.time > b.semiT) { trig = !b.trig; if (trig) b.semiT = this.time + 1 / w.rate + rand(D.semiDelay[0], D.semiDelay[1]); }
      else trig = false;
    }
    b.trig = trig;
    if (W && W.usesMag && W.mag <= 0 && W.reserve <= 0 && s.slots[1 - s.slot]) s.switchSlot(1 - s.slot);
    else if (W && W.usesMag && W.mag <= Math.ceil(w.mag * 0.2) && !trigger && W.reserve > 0) s.reload();
    const shots = s.weaponTick(dt, trig);
    for (let i = 0; i < shots; i++) this._botShoot(bot);
    if (s.weapon && s.weapon.reserve === 0 && s.weapon.usesMag && s.slots.every((x) => !x.usesMag || x.reserve + x.mag === 0)) s.resupply(); // bots never run fully dry
  }

  // Aim at the target with difficulty-based error; returns true when the bot wants to pull the trigger.
  _aimAndShouldFire(bot, dt, t) {
    const s = bot.soldier, b = bot.brain, D = this.diff;
    s.muzzlePosition ? s.muzzlePosition(_mz) : eyeOf(s, _mz);
    const tv0 = t.vehicle && t._vehHidden ? t.vehicle : null;
    if (tv0) _tgt.set(tv0.pos.x, tv0.pos.y + 0.6, tv0.pos.z);
    else chestOf(t, _tgt);
    if (!tv0 && this.difficulty === 'ace' && b.index % 3 === 0) headOf(t, _tgt).y -= 0.1;
    const d = _mz.distanceTo(_tgt);
    const wd = s.wdef();
    const sp = wd.boltSpeed || 300;
    const tof = d / sp;
    const tv = t.velocity || _v4.set(0, 0, 0);
    _tgt.addScaledVector(tv, tof * D.lead);
    b.trackT += dt;
    // aim error grows with distance & target speed, shrinks while tracking
    const tSpeed = Math.hypot(tv.x, tv.z);
    const selfMove = Math.hypot(s.velocity.x, s.velocity.z) > 1.5 ? 0.35 : 0;
    const settle = 1 + 1.2 * Math.max(0, 1 - b.trackT / 1.5);
    const siegeDef = this.siege && s.team === this.siege.defender ? SIEGE.DEF_AIM : 1;
    const pressure = (1 + 1.6 * (s.supp || 0)) * (1 + 0.4 * (this.events ? this.events.storm : 0));
    const errM = (d * D.aimErr * (1 + d / 70) + tSpeed * D.moveErr * (d / 25 + 0.4) + selfMove) * settle * (s.crouching ? 0.8 : 1) * siegeDef * pressure;
    b.aimOffT -= dt;
    if (b.aimOffT <= 0) {
      b.aimOffT = rand(0.12, 0.3);
      b.aimOff.set(rand(-1, 1), rand(-0.6, 0.6), rand(-1, 1)).multiplyScalar(errM);
    }
    _tgt.add(b.aimOff);
    const dx = _tgt.x - _mz.x, dy = _tgt.y - _mz.y, dz = _tgt.z - _mz.z;
    b._aimYaw = yawTo(dx, dz);
    b._aimPitch = Math.atan2(dy, Math.hypot(dx, dz));
    b._aimPoint = b._aimPoint || new THREE.Vector3();
    b._aimPoint.copy(_tgt);
    if (this.time < b.reactUntil || !b.visible || s._roll) return false;
    if (d > (wd.range || 150) * 0.95) return false;
    if (wd.splash && d < 6) return false;
    if (Math.abs(wrapAngle(b._aimYaw - s.yaw)) > 0.15) return false;
    // burst rhythm
    if (this.time > b.burstT) {
      b.burstOn = !b.burstOn;
      b.burstT = this.time + (b.burstOn ? rand(D.burst[0], D.burst[1]) : rand(D.pause[0], D.pause[1]));
    }
    if (s.heat > (this.difficulty === 'easy' ? 0.95 : 0.82)) b.burstOn = false;
    return b.burstOn || !(wd.type === 'auto' || wd.type === 'spin');
  }

  _botShoot(bot) {
    const s = bot.soldier, b = bot.brain;
    s.muzzlePosition ? s.muzzlePosition(_mz) : eyeOf(s, _mz);
    const w = s.wdef();
    if (b._aimPoint) _dir.copy(b._aimPoint).sub(_mz).normalize();
    else s.aimDirection(_dir);
    this._fireWeapon(s, w, _mz, _dir, 'auth', s.lastCharge, false);
  }

  _applySpread(dir, spread) {
    if (!(spread > 0)) return;
    // random cone offset (approx gaussian-ish)
    const a = Math.random() * Math.PI * 2, r = spread * Math.sqrt(Math.random());
    _v6.set(dir.z, 0, -dir.x);
    if (_v6.lengthSq() < 1e-6) _v6.set(1, 0, 0);
    _v6.normalize();
    _v7.crossVectors(dir, _v6).normalize();
    dir.addScaledVector(_v6, Math.cos(a) * r).addScaledVector(_v7, Math.sin(a) * r).normalize();
  }

  _flash(pos, dir, color) {
    const cam = this.world.camera;
    if (cam && cam.position.distanceToSquared(pos) > 200 * 200) return;
    if (this.world.muzzleFlash) try { this.world.muzzleFlash(pos, dir, color); } catch (e) { /* ignore */ }
  }

  // Grid whiskers: deflect desired direction around blocked cells ahead.
  _whisker(s, want) {
    const x = s.position.x, z = s.position.z;
    const blockedAhead = (dx, dz) => !this._freeAt(x + dx * 1.2, z + dz * 1.2) || !this._freeAt(x + dx * 2.4, z + dz * 2.4);
    if (!this._cellBlocked(x, z) && blockedAhead(want.x, want.z)) {
      for (const ang of [0.6, -0.6, 1.1, -1.1, 1.6, -1.6]) {
        const c = Math.cos(ang), sn = Math.sin(ang);
        const nx = want.x * c - want.z * sn, nz = want.x * sn + want.z * c;
        if (!blockedAhead(nx, nz)) { want.set(nx, 0, nz); return; }
      }
    }
  }

  // =============================================================================================================
  // Bots: non-authority (render from snapshots)
  // =============================================================================================================
  _updateBotsRemote(dt) {
    const nowMs = typeof performance !== 'undefined' ? performance.now() : this.time * 1000;
    for (const bot of this.bots) {
      const s = bot.soldier;
      s.update(nowMs);
      // visual fire from snapshot flag
      if (s.alive && s.anim.firing && !s.spec.melee && !s.vehicle) {
        bot.brain.respawnT -= dt; // reuse as visual fire accumulator
        if (bot.brain.respawnT <= 0) {
          const w = s.wdef();
          const burst = w.type === 'burst' ? (w.burst || 3) : 1;
          bot.brain.respawnT += burst / (w.rate * 0.7);
          if (bot.brain.respawnT < 0) bot.brain.respawnT = 0;
          s.muzzlePosition(_mz); s.aimDirection(_dir);
          this._fireWeapon(s, w, _mz, _dir, 'visual', 0.9, false);
        }
      } else bot.brain.respawnT = 0;
    }
  }

  // =============================================================================================================
  // Local player weapons
  // =============================================================================================================
  _localWeapons(dt, li) {
    const s = this.local;
    if (!s) return;
    this._nadeCd -= dt;
    if (!s.alive || this.winner || s.vehicle) { s.weaponTick && s.weaponTick(dt, false); if (s.hero) this._heroTick(s, dt, _IDLE_CTL); return; }
    if (s.spec.melee) {
      this._heroTick(s, dt, { attack: !!li.fire, guard: !!li.guard, dash: !!li.dash, slam: !!li.slam, moveX: li.moveX || 0, moveZ: li.moveZ || 0 });
      return;
    }
    if (li.slot === 0 || li.slot === 1) { if (s.switchSlot(li.slot)) this._emit('swap', { slot: li.slot }); }
    else if (li.slotToggle) { if (s.toggleSlot()) this._emit('swap', { slot: s.slot }); }
    const W = s.weapon;
    const wasReloading = W && W.reloading;
    const shots = s.weaponTick(dt, !!li.fire, !!li.reload);
    if (W && W.reloading && !wasReloading) this._emit('reload', { key: W.key });
    if (s.dryFire) { s.dryFire = 0; this._emit('dryFire', {}); }
    const w = s.wdef();
    for (let i = 0; i < shots; i++) {
      s.muzzlePosition(_mz);
      // aim point: where the camera ray hits (world or soldier) within range
      let aimPoint = null;
      if (li.aimRayOrigin && li.aimRayDir) {
        const o = li.aimRayOrigin, d = _v3.copy(li.aimRayDir).normalize();
        const range = w.range || 160;
        let dist = range + 4;
        const hit = this.world.raycast(o, d, dist);
        if (hit) dist = hit.dist;
        for (const t of this._all) {
          if (t === s || !t.alive) continue;
          const h = this._raySoldier(o, d, dist, t);
          if (h >= 0 && h < dist) dist = h;
        }
        const vh = this.vehicles.segHit(o.x, o.y, o.z, d.x * dist, d.y * dist, d.z * dist, null);
        if (vh) dist *= vh.s;
        aimPoint = _v4.copy(o).addScaledVector(d, dist);
        _dir.copy(aimPoint).sub(_mz);
        const l = _dir.length();
        if (l < 1.5 || _dir.dot(d) < 0) _dir.copy(d); else _dir.divideScalar(l);
      } else s.aimDirection(_dir);
      this._fireWeapon(s, w, _mz, _dir, 'auth', s.lastCharge, true);
    }
    if (li.gadget) this.useGadget(s, li.aimRayOrigin, li.aimRayDir);
    if (li.grenade && s.grenades > 0 && this._nadeCd <= 0 && s.throwable === 'mine') {
      this._nadeCd = 0.9;
      this.throwMineFrom(s, _v3.copy(li.aimRayDir || s.aimDirection(_v3)));
    } else if (li.grenade && s.grenades > 0 && this._nadeCd <= 0) {
      this._nadeCd = 0.9;
      s.grenades--;
      const d = _v3.copy(li.aimRayDir || s.aimDirection(_v3)).normalize();
      const origin = eyeOf(s, _v1).clone().addScaledVector(d, 0.5);
      origin.y += 0.1;
      const vel = d.clone().multiplyScalar(17);
      vel.y += 4;
      vel.addScaledVector(s.velocity, 0.5);
      this._spawnNade(origin, vel, s, s.team, this.authority);
      this._emit('grenade', { origin: origin.clone(), vel: vel.clone() });
    }
  }

  /**
   * One trigger pull of weapon `w` from `origin` along `dir` (spread applied here, pellets expanded). kind 'auth' bolts
   * deal damage on this peer; 'visual' only draw. local=true emits 'fire' (network) + 'shot' (sound) events.
   */
  _fireWeapon(s, w, origin, dir, kind, charge = 1, local = false) {
    const color = TEAM_COLOR[s.team];
    const pellets = w.pellets || 1;
    const spread = s.currentSpread ? s.currentSpread() : w.spread;
    let dmg = w.type === 'charge' ? chargeDamage(w, charge) : w.damage;
    const size = w.type === 'charge' ? 0.9 + 1.3 * charge : (w.boltSize || 1);
    _fwBase.copy(dir);
    for (let p = 0; p < pellets; p++) {
      _v2.copy(_fwBase);
      if (pellets > 1) this._applySpread(_v2, (s.aiming ? w.aimPelletSpread : w.pelletSpread) || 0.06);
      this._applySpread(_v2, spread);
      this._spawnBolt(s, origin, _v2, w.boltSpeed || 300, kind === 'auth' ? dmg : 0, w.headMul || 1.5, color, kind, w.range || 160, w.name, w, size);
      if (p === 0) _fwDir0.copy(_v2);
    }
    this._flash(origin, _fwDir0, color);
    if (local) {
      this._emit('fire', { origin: origin.clone(), dir: _fwDir0.clone(), color, speed: w.boltSpeed || 300, shooterId: s.id, w: w.key, n: pellets, ch: charge, sz: size });
      this._emit('shot', { pos: origin.clone(), classKey: s.classKey, team: s.team, shooterId: s.id, local: true, sound: w.sound, charge });
    } else this._emit('shot', { pos: origin.clone(), classKey: s.classKey, team: s.team, shooterId: s.id, local: false, sound: w.sound, charge });
  }

  // ray (o, unit d) vs soldier hit volume: returns distance or -1
  _raySoldier(o, d, maxDist, t) {
    const ex = o.x + d.x * maxDist, ey = o.y + d.y * maxDist, ez = o.z + d.z * maxDist;
    const r = this._hitTest(o.x, o.y, o.z, ex - o.x, ey - o.y, ez - o.z, t);
    return r ? r.s * maxDist : -1;
  }

  // Segment vs soldier (body capsule + head sphere). Returns {s, head} or null. Uses scratch object.
  _hitTest(p0x, p0y, p0z, dx, dy, dz, t) {
    const px = t.position.x, py = t.position.y, pz = t.position.z;
    // broad phase: distance from soldier to segment midpoint
    const segLen = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const mx = p0x + dx * 0.5 - px, my = p0y + dy * 0.5 - (py + 1), mz = p0z + dz * 0.5 - pz;
    const br = segLen * 0.5 + 2.2;
    if (mx * mx + my * my + mz * mz > br * br) return null;
    const r = (t.spec && t.spec.radius) || 0.4;
    const h = heightOf(t);
    headOf(t, _v5);
    const headR = 0.24;
    const headS = segSphere(p0x, p0y, p0z, dx, dy, dz, _v5.x, _v5.y, _v5.z, headR);
    const bodyTop = Math.max(py + r + 0.05, py + h - 0.3 - r);
    const d2 = segSeg(p0x, p0y, p0z, dx, dy, dz, px, py + r * 0.5, pz, 0, bodyTop - (py + r * 0.5), 0);
    const bodyS = d2 <= r * r ? _segS : -1;
    const res = this._hitRes || (this._hitRes = { s: 0, head: false });
    if (headS >= 0 && (bodyS < 0 || headS <= bodyS + 0.3 / Math.max(segLen, 0.01))) { res.s = headS; res.head = true; return res; }
    if (bodyS >= 0) { res.s = bodyS; res.head = false; return res; }
    return null;
  }

  // =============================================================================================================
  // Bolts
  // =============================================================================================================
  _initBolts() {
    this.bolts = [];
    for (let i = 0; i < MAX_BOLTS; i++) {
      this.bolts.push({
        active: false, kind: 'visual', shooter: null, team: null,
        origin: new THREE.Vector3(), dir: new THREE.Vector3(), speed: 0, travel: 0, maxDist: 0,
        wallDist: Infinity, wallPoint: new THREE.Vector3(), wallNormal: new THREE.Vector3(),
        dmg: 0, headMul: 1, color: new THREE.Color(), colorHex: 0, weapon: '', def: null, size: 1, smokeT: 0,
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
    if (this.world.scene) this.world.scene.add(this.boltMesh);
  }

  _spawnBolt(shooter, origin, dir, speed, dmg, headMul, color, kind, range, weapon, def = null, size = 1) {
    let b = null;
    for (let k = 0; k < MAX_BOLTS; k++) {
      const c = this.bolts[this._boltCursor];
      this._boltCursor = (this._boltCursor + 1) % MAX_BOLTS;
      if (!c.active) { b = c; break; }
    }
    if (!b) { b = this.bolts[this._boltCursor]; this._boltCursor = (this._boltCursor + 1) % MAX_BOLTS; }
    b.active = true; b.kind = kind; b.shooter = shooter; b.team = shooter ? shooter.team : null;
    b.origin.copy(origin); b.dir.copy(dir); b.speed = speed; b.travel = 0; b.maxDist = range;
    b.dmg = dmg; b.headMul = headMul; b.color.setHex(color); b.colorHex = color; b.weapon = weapon;
    b.def = def; b.size = size || 1; b.smokeT = 0;
    if (b.supList) b.supList.length = 0; else b.supList = [];
    if (b.size > 1.6) b.color.multiplyScalar(1.4);
    const hit = this.world.raycast(origin, dir, range);
    if (hit) { b.wallDist = hit.dist; b.wallPoint.copy(hit.point); if (hit.normal) b.wallNormal.copy(hit.normal); else b.wallNormal.copy(dir).negate(); }
    else b.wallDist = Infinity;
    return b;
  }

  _updateBolts(dt) {
    const fx = this.world.smoke;
    for (let i = 0; i < MAX_BOLTS; i++) {
      const b = this.bolts[i];
      if (!b.active) continue;
      const t0 = b.travel;
      let t1 = Math.min(t0 + b.speed * dt, b.maxDist, b.wallDist);
      const p0x = b.origin.x + b.dir.x * t0, p0y = b.origin.y + b.dir.y * t0, p0z = b.origin.z + b.dir.z * t0;
      const L = t1 - t0;
      const dx = b.dir.x * L, dy = b.dir.y * L, dz = b.dir.z * L;
      const splash = b.def && b.def.splash;
      // rocket / shell smoke trail
      if (b.size >= 2 && fx) {
        b.smokeT -= dt;
        if (b.smokeT <= 0) { b.smokeT = 0.025; fx.emit(p0x, p0y, p0z, (Math.random() - 0.5) * 0.6, 0.4, (Math.random() - 0.5) * 0.6, 0.9 + Math.random() * 0.5, 0.25, 1.4, 0.55, 0.5, 0.46, 0.6, 0.55, 0.5, 0.55, 1.5, -0.2); }
      }
      // soldiers
      let best = null, bestS = 2, bestHead = false;
      for (const t of this._all) {
        if (!t.alive || t === b.shooter || t._vehHidden) continue;
        if (b.team && t.team === b.team) continue;
        const r = this._hitTest(p0x, p0y, p0z, dx, dy, dz, t);
        if (r && r.s < bestS) { bestS = r.s; best = t; bestHead = r.head; }
      }
      // suppression: near misses on enemies (once per bolt per soldier)
      if (b.team && L > 0) this._boltSuppress(b, p0x, p0y, p0z, dx, dy, dz, L, best);
      // hard-light barriers stop bolts (both ways)
      const gb = this.gadgets.barriers.length ? this.gadgets.segHit(p0x, p0y, p0z, dx, dy, dz) : null;
      if (gb && gb.s < bestS) {
        const hp = _v1.set(p0x + dx * gb.s, p0y + dy * gb.s, p0z + dz * gb.s);
        b.travel = t0 + L * gb.s; b.active = false;
        this._impact(hp, _v2.set(gb.bar.nx * -Math.sign(b.dir.x * gb.bar.nx + b.dir.z * gb.bar.nz || 1), 0, gb.bar.nz * -Math.sign(b.dir.x * gb.bar.nx + b.dir.z * gb.bar.nz || 1)), b.colorHex, true);
        this.gadgets.damageBarrier(gb.bar, (b.def && (b.def.damage * (b.def.pellets ? 0.5 : 1) + (b.def.splash ? b.def.splash.dmg : 0))) || 15);
        if (splash) this._boltSplash(b, hp, null);
        continue;
      }
      // vehicles + destructible props
      const vh = this.vehicles.segHit(p0x, p0y, p0z, dx, dy, dz, b.shooter);
      const ph = this.props.segHit(p0x, p0y, p0z, dx, dy, dz);
      if (vh && vh.s < bestS && (!ph || vh.s <= ph.s)) {
        const hp = _v1.set(p0x + dx * vh.s, p0y + dy * vh.s, p0z + dz * vh.s);
        b.travel = t0 + L * vh.s; b.active = false;
        this._impact(hp, _v2.copy(b.dir).negate(), b.colorHex, false);
        if (splash) this._boltSplash(b, hp, vh.veh);
        else if (b.kind === 'auth' && (!b.team || vh.veh.team !== b.team || !vh.veh.team)) {
          const dmg = b.dmg * falloffMul(b.def, b.travel) * ((b.def && b.def.vehMul) || 1);
          this.vehicles.damage(vh.veh, dmg, b.shooter, b.weapon, 'bolt');
        }
        continue;
      }
      if (ph && ph.s < bestS) {
        const hp = _v1.set(p0x + dx * ph.s, p0y + dy * ph.s, p0z + dz * ph.s);
        b.travel = t0 + L * ph.s; b.active = false;
        this._impact(hp, _v2.copy(b.dir).negate(), b.colorHex, false);
        if (splash) this._boltSplash(b, hp, null);
        else if (b.kind === 'auth') this.props.damage(ph.prop, b.dmg * falloffMul(b.def, b.travel), b.shooter, false);
        continue;
      }
      if (best) {
        const hp = _v1.set(p0x + dx * bestS, p0y + dy * bestS, p0z + dz * bestS);
        b.travel = t0 + L * bestS;
        b.active = false;
        if (best.anim && best.anim.guard && this._guardBlocks(best, b.origin.x, b.origin.z)) { this._absorb(best, b.origin); continue; }
        this._impact(hp, _v2.copy(b.dir).negate(), b.colorHex, true);
        if (b.kind === 'auth') this._boltHit(b, best, bestHead, hp);
        if (splash) this._boltSplash(b, hp, null, best);
        continue;
      }
      b.travel = t1;
      if (t1 >= b.wallDist - 1e-4) {
        b.active = false;
        this._impact(b.wallPoint, b.wallNormal, b.colorHex, false);
        if (splash) this._boltSplash(b, b.wallPoint, null);
      } else if (t1 >= b.maxDist - 1e-4) { b.active = false; if (splash) this._boltSplash(b, _v1.set(p0x + dx, p0y + dy, p0z + dz), null); }
    }
  }

  /** Near-miss suppression from a bolt segment (affects enemy bots + the local player). */
  _boltSuppress(b, p0x, p0y, p0z, dx, dy, dz, L, hitSoldier) {
    const list = this._teamLists[ENEMY[b.team]];
    if (!list) return;
    const base = 0.11 * clamp(((b.def && b.def.damage) || 15) / 15, 0.6, 2.5) * (b.def && b.def.pellets ? 0.35 : 1);
    for (const t of list) {
      if (!t.alive || t === hitSoldier || t.isRemote || t._vehHidden || b.supList.includes(t)) continue;
      const hx = t.position.x, hy = t.position.y + 1.5, hz = t.position.z;
      const mx = p0x + dx * 0.5 - hx, my = p0y + dy * 0.5 - hy, mz = p0z + dz * 0.5 - hz, br = L * 0.5 + 3;
      if (mx * mx + my * my + mz * mz > br * br) continue;
      const s = segSphere(p0x, p0y, p0z, dx, dy, dz, hx, hy, hz, 2.8);
      if (s < 0) continue;
      const cx = p0x + dx * s - hx, cy = p0y + dy * s - hy, cz = p0z + dz * s - hz;
      const d = Math.sqrt(cx * cx + cy * cy + cz * cz);
      b.supList.push(t);
      this._suppress(t, base * (1 - d / 2.8) + 0.02, b.shooter);
      if (t._botRef && b.shooter) { const br2 = t._botRef.brain; if (!br2.target || !br2.visible) { br2.alertBy = b.shooter; br2.alertT = this.time; } }
    }
  }

  /** Explosive projectile detonation (rockets, tank shells). Damage only for 'auth' bolts. */
  _boltSplash(b, pos, directVeh, directSoldier) {
    const sp = b.def.splash;
    const p = _bl1.copy(pos);
    if (this.world.spawnExplosion) try { this.world.spawnExplosion(p.clone(), sp.r / 4.2); } catch (e) { /* ignore */ }
    this._emit('explosion', { pos: p.clone(), team: b.team, big: sp.r >= 6 });
    if (b.kind !== 'auth') return;
    if (directVeh && b.dmg > 0) this.vehicles.damage(directVeh, b.dmg * (b.def.vehMul || 1), b.shooter, b.weapon, 'explosive');
    this._blast(p, sp.r, sp.dmg, b.shooter, b.team, b.weapon, { vehMul: b.def.vehMul || 1, skipVeh: directVeh, kb: 12 });
  }

  /**
   * Area damage (grenades, rockets, shells, fuel barrels, wrecks): soldiers with line of sight (knockback, half damage
   * to the thrower), vehicles (vehMul) and props. attacker may be null. Called only on the peer that owns the blast.
   */
  _blast(pos, radius, dmg, attacker, team, weapon, opts = {}) {
    const src = _bl2.copy(pos); src.y += 0.35;
    if (this.world.addDecal && this.world.groundY && Math.abs(this.world.groundY(pos.x, pos.z, pos.y + 0.5) - pos.y) < 0.8) try { this.world.addDecal(_v6.set(pos.x, this.world.groundY(pos.x, pos.z, pos.y + 0.5), pos.z), UP, Math.min(3.5, radius * 0.45)); } catch (e) { /* ignore */ }
    const kbS = opts.kb ?? 10;
    for (const s of this._all) {
      if (!s.alive || s._vehHidden) continue;
      if (team && s.team === team && s !== attacker) continue;
      chestOf(s, _v4);
      const d = _v4.distanceTo(pos);
      if (d > radius) continue;
      if (!this.world.lineOfSight(src, _v4) && !this.world.lineOfSight(src, headOf(s, _v4))) continue;
      let dm = dmg * (d < 1.5 ? 1 : 1 - (d - 1.5) / (radius - 1.5));
      if (s === attacker) dm *= opts.selfMul ?? 0.5;
      const f = clamp(1 - d / radius, 0, 1);
      const hx = s.position.x - pos.x, hz = s.position.z - pos.z, hl = Math.hypot(hx, hz) || 1;
      const kb = _v5.set(hx / hl * kbS * f, 3 + 5 * f * kbS / 10, hz / hl * kbS * f);
      this._damageSoldier(s, dm, false, attacker, weapon, pos, kb);
    }
    this.vehicles.blast(pos, radius, dmg * (opts.vehMul || 1), attacker, weapon, opts.skipVeh, team);
    this.props.blast(pos, radius, dmg, attacker);
  }

  _impact(pos, normal, color, soldier) {
    const cam = this.world.camera;
    if (cam && cam.position.distanceToSquared(pos) > 250 * 250) return;
    if (this.world.spawnImpact) try { this.world.spawnImpact(pos, normal, color); } catch (e) { /* ignore */ }
    if (!soldier && normal && this.world.addDecal) try { this.world.addDecal(pos, normal, 0.3); } catch (e) { /* ignore */ }
  }

  /** Plasma burn / ion jam side effects of a hit (only on the peer that owns the victim). */
  _hitEffects(victim, weaponName, attacker) {
    if (!victim || !victim.alive || victim.isRemote) return;
    const bw = BURN_BY_NAME.get(weaponName);
    if (bw) { victim._burnT = bw.burn.dur; victim._burnDps = bw.burn.dps; victim._burnBy = attacker || null; }
    if (weaponName === WEAPONS.ion.name) { victim._ionT = 2.5; victim.supp = Math.min(1, (victim.supp || 0) + 0.4); }
  }
  _boltHit(b, victim, head, pos) {
    const shooter = b.shooter;
    let dmg = b.dmg * (head ? b.headMul : 1) * falloffMul(b.def, b.travel);
    const kind = this._kind(victim);
    if (shooter && shooter._botRef && kind !== 'bot') dmg *= this.diff.dmgVsHuman;
    this._damageSoldier(victim, dmg, head, shooter, b.weapon, shooter ? shooter.position : b.origin);
  }

  // Central damage routing. attacker may be null.
  _damageSoldier(victim, dmg, head, attacker, weapon, fromPos, kb, force = false, noFx = false) {
    if (!victim.alive || dmg <= 0) return;
    if (victim._vehHidden && !force) return;
    const kind = this._kind(victim);
    if (!noFx && (kind === 'local' || (kind === 'bot' && this.authority))) this._hitEffects(victim, weapon, attacker);
    const byLocal = attacker && attacker === this.local;
    let killed = false;
    const fp = fromPos ? fromPos.clone() : null;
    if (byLocal) victim._hitByLocalT = this.time;
    const kba = kb ? [r2(kb.x), r2(kb.y), r2(kb.z)] : null;
    if (kind === 'local') {
      this._localAttacker = attacker; this._localWeapon = weapon; this._localHead = head;
      const r = victim.damage(dmg, fp);
      if (kb && !r.killed && victim.applyImpulse) victim.applyImpulse(kb.x, kb.y, kb.z);
      if (kb && r.killed) this._fling(victim, kb);
      victim._lastDmgT = this.time;
      this._emit('playerHit', { dmg, fromPos: fp, head, attacker });
      killed = r.killed;
      // death handled by the local-death check in update()
    } else if (kind === 'bot') {
      if (this.authority) {
        const r = victim.damage(dmg, fp);
        if (kb && !r.killed && victim.applyImpulse) victim.applyImpulse(kb.x, kb.y, kb.z);
        if (kb && r.killed) this._fling(victim, kb);
        victim._lastDmgT = this.time;
        const br = victim._botRef.brain;
        if (attacker) { br.alertBy = attacker; br.alertT = this.time; }
        killed = r.killed;
        if (killed) this._onDeath(victim, attacker, weapon, head);
      } else if (byLocal) {
        this._emit('botHit', { botId: victim.id, dmg, head, attackerId: attacker.id, kb: kba, weapon, pos: [r2(victim.position.x), r2(victim.position.y), r2(victim.position.z)], rt: victim.renderT });
        killed = victim.hp - dmg <= 0; // prediction for the hit marker only
      }
    } else {
      // remote human: its owner applies damage
      victim._lastAttacker = attacker; victim._lastWeapon = weapon; victim._lastHead = head;
      this._emit('remoteHit', { victimId: victim.id, dmg, head, attackerId: attacker ? attacker.id : null, fromPos: fp, kb: kba, weapon, pos: [r2(victim.position.x), r2(victim.position.y), r2(victim.position.z)], rt: victim.renderT });
      killed = victim.hp - dmg <= 0;
    }
    if (byLocal) this._emit('hit', { pos: victim.position.clone().setY(victim.position.y + (head ? 1.65 : 1.1)), victim, head, dmg, killed });
  }

  /** Big explosion deaths: throw the body. */
  _fling(victim, kb) {
    const m = Math.hypot(kb.x, kb.y, kb.z);
    if (m < 4 || !victim.velocity) return;
    if (victim.vehicle) this.vehicles.exit(victim, true);
    victim.velocity.set(kb.x * 1.25, Math.max(kb.y, 4) * 1.2 + 3, kb.z * 1.25);
    victim.grounded = false;
    if (victim.anim) victim.anim.fling = true;
  }

  _onDeath(victim, killer, weapon, head) {
    const vs = this._stat(victim, !!victim._botRef);
    vs.deaths++;
    let ks = null;
    const defend = killer && killer !== victim && killer.team !== victim.team && this._isDefendKill(killer, victim);
    if (killer && killer !== victim) {
      ks = this._stat(killer, !!killer._botRef);
      ks.kills++;
      ks.score += SCORE.kill + (head ? SCORE.head : 0) + (defend ? SCORE.defend : 0);
    }
    if (victim === this.local) this.deaths++;
    if (killer && killer === this.local && victim !== killer) {
      this.kills++;
      this.score += SCORE.kill + (head ? SCORE.head : 0) + (defend ? SCORE.defend : 0);
      this._emit('score', { pts: SCORE.kill + (head ? SCORE.head : 0), label: head ? 'HEADSHOT' : 'KILL' });
      if (defend) this._emit('score', { pts: SCORE.defend, label: 'DEFEND' });
    }
    if (victim.vehicle) { victim._noRevive = true; this.vehicles.exit(victim, true); }
    this._markDowned(victim);
    victim._burnT = 0;
    this.props.dropWeapon(victim);
    this._heroOnDeath(victim, killer, head);
    if (victim._botRef) {
      const br = victim._botRef.brain;
      br.respawnT = this.respawnDelay(victim.team);
      this._setTarget(victim._botRef, null);
      if (br.holdNode != null && this._perchClaim && this._perchClaim.get(br.holdNode) === victim._botRef) this._perchClaim.delete(br.holdNode);
      br.route = null; br.holdNode = null; br.reviving = null; br.dropGoal = null; br.bound = null; br.healPt = null;
    }
    // drop bots targeting the victim
    for (const bot of this.bots) if (bot.brain.target === victim) this._setTarget(bot, null);

    const isGuestSelf = !this.authority && victim === this.local;
    if (this.authority) {
      if (Number.isFinite(this.tickets[victim.team])) this.tickets[victim.team] = Math.max(0, this.tickets[victim.team] - 1);
      this._checkWin();
    }
    if (!isGuestSelf || true) {
      const entry = {
        killer: killer && killer !== victim ? killer.name : (killer === victim ? victim.name : ''),
        victim: victim.name, killerTeam: killer ? killer.team : null, victimTeam: victim.team,
        weapon: weapon || '', time: this.time, head: !!head,
        killerId: killer ? killer.id : null, victimId: victim.id, seq: this.authority ? this._feedSeq++ : 0,
      };
      // guest: its own death entry arrives from the host snapshot; don't duplicate
      if (this.authority) this.killFeed.push(entry);
    }
    this._emit('kill', { killer, victim, weapon: weapon || '', head: !!head });
  }

  _checkWin() {
    if (this.winner) return;
    if (this.tickets.blue <= 0 || this.tickets.red <= 0) this._declareWin(this.tickets.blue <= 0 ? 'red' : 'blue');
  }
  _declareWin(team) {
    if (this.winner) return;
    this.winner = team;
    this._msg(TEAM_NAME[this.winner] + ' wins the battle');
    this._emit('win', { team: this.winner });
  }
  /** Kill made on/near a point the killer's team owns (either party within the zone + margin). */
  _isDefendKill(killer, victim) {
    for (const p of this.points) {
      if (p.owner !== killer.team) continue;
      const r2 = (CAP_RADIUS + 4) ** 2;
      if (killer.position.distanceToSquared(p.position) < r2 || victim.position.distanceToSquared(p.position) < r2) return true;
    }
    return false;
  }

  _updateBoltMesh() {
    const cam = this.world.camera;
    const mesh = this.boltMesh;
    let n = 0;
    for (let i = 0; i < MAX_BOLTS; i++) {
      const b = this.bolts[i];
      if (!b.active) continue;
      const len = Math.min(b.speed > 1000 ? 24 : BOLT_LEN * (b.size > 1.5 ? 0.7 : 1), b.travel + 0.3); // fast rifles draw a long tracer
      _v1.copy(b.origin).addScaledVector(b.dir, b.travel - len * 0.5);
      _q1.setFromUnitVectors(Z_POS, b.dir);
      let w = 0.09;
      if (cam) w = clamp(cam.position.distanceTo(_v1) * 0.0022, 0.07, 0.6);
      w *= b.size;
      _scale.set(w, w, len);
      _m1.compose(_v1, _q1, _scale);
      mesh.setMatrixAt(n, _m1);
      mesh.setColorAt(n, b.color);
      n++;
    }
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }

  // =============================================================================================================
  // Grenades
  // =============================================================================================================
  _initNades() {
    this.nades = [];
    const geo = new THREE.SphereGeometry(0.11, 10, 8);
    const glowGeo = new THREE.SphereGeometry(0.22, 8, 6);
    this._nadeGeo = [geo, glowGeo];
    this._nadeMats = [];
    for (let i = 0; i < MAX_NADES; i++) {
      const g = new THREE.Group();
      const body = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x2a2c30, metalness: 0.6, roughness: 0.4 }));
      const glowMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
      const glow = new THREE.Mesh(glowGeo, glowMat);
      g.add(body, glow);
      g.visible = false;
      this._nadeMats.push(body.material, glowMat);
      if (this.world.scene) this.world.scene.add(g);
      this.nades.push({ active: false, pos: new THREE.Vector3(), vel: new THREE.Vector3(), fuse: 0, thrower: null, team: 'blue', damaging: false, rest: false, mesh: g, glow: glowMat });
    }
  }

  _spawnNade(origin, vel, thrower, team, damaging) {
    let g = this.nades.find((n) => !n.active);
    if (!g) g = this.nades[0];
    g.active = true; g.pos.copy(origin); g.vel.copy(vel); g.fuse = NADE_FUSE;
    g.thrower = thrower || null; g.team = team; g.damaging = !!damaging; g.rest = false;
    g.glow.color.setHex(TEAM_COLOR[team] || 0xffffff);
    g.mesh.visible = true;
    return g;
  }

  _updateNades(dt) {
    for (const g of this.nades) {
      if (!g.active) continue;
      g.fuse -= dt;
      if (!g.rest) {
        g.vel.y -= NADE_G * dt;
        const sp = g.vel.length();
        const step = sp * dt;
        if (step > 1e-5) {
          _dir.copy(g.vel).divideScalar(sp);
          const hit = this.world.raycast(g.pos, _dir, step + 0.12);
          if (hit) {
            const n = hit.normal ? _v2.copy(hit.normal) : _v2.set(0, 1, 0);
            g.pos.copy(hit.point).addScaledVector(n, 0.12);
            const vn = g.vel.dot(n);
            g.vel.addScaledVector(n, -vn); // tangential
            g.vel.multiplyScalar(0.7);
            g.vel.addScaledVector(n, -vn * 0.4);
            if (g.vel.length() < 1.5 && n.y > 0.6) { g.rest = true; g.vel.set(0, 0, 0); }
          } else g.pos.addScaledVector(g.vel, dt);
        }
        const gy = this.world.heightAt ? this.world.heightAt(g.pos.x, g.pos.z) : -1e9;
        if (g.pos.y < gy + 0.1) { g.pos.y = gy + 0.1; if (g.vel.y < 0) g.vel.y = -g.vel.y * 0.35; g.vel.x *= 0.7; g.vel.z *= 0.7; if (g.vel.length() < 1.2) { g.rest = true; g.vel.set(0, 0, 0); } }
        const bd = this.world.bounds;
        if (bd) { g.pos.x = clamp(g.pos.x, bd.minX, bd.maxX); g.pos.z = clamp(g.pos.z, bd.minZ, bd.maxZ); }
      }
      if (g.fuse <= 0) this._explode(g);
    }
  }

  _explode(g) {
    g.active = false;
    g.mesh.visible = false;
    if (this.world.spawnExplosion) try { this.world.spawnExplosion(g.pos.clone(), 1.6); } catch (e) { /* ignore */ }
    this._emit('explosion', { pos: g.pos.clone(), team: g.team });
    if (!g.damaging) return;
    this._blast(g.pos, NADE_RADIUS, NADE_DMG, g.thrower, g.team, NADE_NAME, { kb: 10, vehMul: 1.6 });
  }

  _updateNadeMeshes() {
    for (const g of this.nades) {
      if (!g.active) continue;
      g.mesh.position.copy(g.pos);
      const blink = g.fuse < 0.8 ? 14 : 5;
      g.glow.opacity = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(this.time * blink * Math.PI));
    }
  }

  // =============================================================================================================
  // Capture + tickets (authority)
  // =============================================================================================================
  /**
   * Two-stage capture: the owner's progress must be drained to 0 (neutralized) before the attackers can fill it to
   * ±1 (captured). Speed scales with headcount (x1 .. x3), any enemy presence freezes it (contested). Empty points
   * drift back toward their owner. SIEGE: only the active stage's points move; captured ones lock.
   */
  _updateCapture(dt) {
    const siege = this.siege;
    for (const p of this.points) {
      let blue = 0, red = 0;
      for (const s of this._all) {
        if (!s.alive) continue;
        const dx = s.position.x - p.position.x, dz = s.position.z - p.position.z;
        if (dx * dx + dz * dz > CAP_RADIUS * CAP_RADIUS || Math.abs(s.position.y - p.position.y) > 8) continue;
        if (s.team === 'blue') blue++; else red++;
        if (p.contrib) p.contrib.set(s, this.time);
      }
      p.blueCount = blue; p.redCount = red;
      p.contested = blue > 0 && red > 0;
      if (this.winner) continue;
      if (siege && (p.locked || !p.active)) { p.gaining = null; this._sendPoint(p); continue; }
      const prevOwner = p.owner;
      p.gaining = null;
      // who is moving the point: the only team present, or (SIEGE) attackers pushing through a smaller defence
      let team = null, n = 0;
      if (!p.contested) { team = blue > 0 ? 'blue' : red > 0 ? 'red' : null; n = Math.max(blue, red); }
      else if (siege) {
        const a = siege.attacker === 'blue' ? blue : red, d = siege.attacker === 'blue' ? red : blue;
        if (a > d) { team = siege.attacker; n = a - d; }
      }
      if (!team && p.contested) { /* frozen */ }
      else if (team) {
        const mult = Math.min(CAP_MULT_MAX, 1 + 0.5 * (n - 1)) * (this.events && this.events.isOverload(p.id) ? 2 : 1);
        const sign = team === 'blue' ? 1 : -1;
        const before = p.progress;
        const stageT = siege && team === siege.attacker ? SIEGE.STAGE_T : CAP_STAGE_T;
        p.progress = clamp(p.progress + sign * mult / stageT * dt, -1, 1);
        if (p.progress !== before) p.gaining = team;
        if (p.owner && p.owner !== team && p.gaining && this.time - p.attackAlertT > 20) {
          p.attackAlertT = this.time;
          this._emit('pointAlert', { id: p.id, kind: 'attack', team: p.owner });
        }
        if (p.owner && ((p.owner === 'blue' && p.progress <= 0) || (p.owner === 'red' && p.progress >= 0))) {
          const lost = p.owner;
          p.owner = null; p.progress = 0;
          this._msg(`Point ${p.id} neutralized`);
          this._emit('pointNeutralized', { id: p.id, from: lost });
          this._emit('pointAlert', { id: p.id, kind: 'lost', team: lost });
        }
        if (!p.owner && Math.abs(p.progress) >= 1) p.owner = p.progress > 0 ? 'blue' : 'red';
      } else {
        const goal = p.owner === 'blue' ? 1 : p.owner === 'red' ? -1 : 0;
        p.progress += clamp(goal - p.progress, -CAP_DECAY * dt, CAP_DECAY * dt);
      }
      if (p.owner && p.owner !== prevOwner) this._captured(p);
      this._sendPoint(p);
    }
    if (siege) this._updateSiege(dt);
  }

  _captured(p) {
    this._msg(`${TEAM_NAME[p.owner]} captured ${p.id}`);
    // +150 for everyone on the point, +50 assist for recent contributors who left
    for (const [s, t] of p.contrib || []) {
      if (s.team !== p.owner || this.time - t > 25) continue;
      const on = s.alive && s.position.distanceTo(p.position) <= CAP_RADIUS + 1;
      const pts = (on ? SCORE.capture : SCORE.assist) * (this.events && this.events.isOverload(p.id) ? 2 : 1);
      this._stat(s, !!s._botRef).score += pts;
      if (on) this.capStats.set(s.id, (this.capStats.get(s.id) || 0) + 1);
      if (s === this.local) { this.score += pts; if (on) this._localCapture(); this._emit('score', { pts, label: on ? 'CAPTURE' : 'CAPTURE ASSIST' }); }
    }
    p.contrib && p.contrib.clear();
    if (this.siege && p.owner === this.siege.attacker) {
      p.locked = true;
      this.tickets[this.siege.attacker] += SIEGE.REFUND;
      this.siege.fwd = null;
      this._emit('siegeRefund', { tickets: SIEGE.REFUND });
    }
    this._emit('pointCaptured', { id: p.id, team: p.owner });
    this._emit('pointAlert', { id: p.id, kind: 'captured', team: p.owner });
    this._commanderT.blue = Math.min(this._commanderT.blue, 0.3);
    this._commanderT.red = Math.min(this._commanderT.red, 0.3);
  }

  _sendPoint(p) {
    const key = (p.owner || '-') + Math.round(p.progress * 100) + (p.contested ? 'c' : '') + (p.locked ? 'l' : '') + (p.active ? 'a' : '');
    if (p._sent === key) return;
    p._sent = key;
    if (this.world.setPointState) try { this.world.setPointState(p.id, p.owner, p.progress, { contested: p.contested, locked: p.locked, active: p.active }); } catch (e) { /* ignore */ }
  }

  // ---- SIEGE: sequential objectives, attacker tickets + clock, captured points lock and the front advances ----
  _siegeActivate() {
    const S = this.siege;
    const ids = SIEGE.STAGES[Math.min(S.stage, SIEGE.STAGES.length - 1)];
    for (const p of this.points) { p.active = S.stage < SIEGE.STAGES.length && ids.includes(p.id) && !p.locked; this._sendPoint && p._sent !== undefined && this._sendPoint(p); }
  }
  /** Seconds before a soldier of `team` may redeploy (SIEGE: attackers faster, defenders slower). */
  respawnDelay(team) {
    if (!this.siege) return RESPAWN_TIME;
    return team === this.siege.attacker ? SIEGE.RESPAWN.attacker : SIEGE.RESPAWN.defender;
  }

  /** SIEGE: attacker forward spawn between the front line (last locked point / base) and the active objective. */
  _siegeForward() {
    const S = this.siege;
    if (!S || S.stage >= SIEGE.STAGES.length) return null;
    if (S.fwd && S.fwdStage === S.stage) return S.fwd;
    const act = this.points.filter((p) => p.active);
    if (!act.length) return null;
    const tgt = new THREE.Vector3();
    for (const p of act) tgt.add(p.position); tgt.divideScalar(act.length);
    const locked = this.points.filter((p) => p.locked);
    let from = this._base[S.attacker];
    let bd = 1e9;
    for (const p of locked) { const d = p.position.distanceTo(tgt); if (d < bd) { bd = d; from = p.position; } }
    // walk the nav flow field from the front line toward the objective and stop ~55% of the way (always reachable)
    const f = this._field(act[0].id);
    let spot = null;
    if (f) {
      const { nx, nz, blocked } = this.nav;
      let k = this._cellIndex(from.x, from.z);
      if (k >= 0 && !Number.isFinite(f[k])) {
        let bd = 1e9, bk = -1; const i0 = k % nx, j0 = (k / nx) | 0;
        for (let dj = -8; dj <= 8; dj++) for (let di = -8; di <= 8; di++) { const i = i0 + di, j = j0 + dj; if (i < 0 || j < 0 || i >= nx || j >= nz) continue; const n = j * nx + i; if (Number.isFinite(f[n]) && di * di + dj * dj < bd) { bd = di * di + dj * dj; bk = n; } }
        k = bk;
      }
      if (k >= 0) {
        const stop = f[k] * 0.45;
        for (let guard = 0; guard < 2000 && f[k] > stop; guard++) {
          const i = k % nx, j = (k / nx) | 0; let best = k;
          for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const ii = i + di, jj = j + dj; if (ii < 0 || jj < 0 || ii >= nx || jj >= nz) continue; const n = jj * nx + ii; if (!blocked[n] && f[n] < f[best]) best = n; }
          if (best === k) break; k = best;
        }
        const c = this._cellCenter(k, new THREE.Vector3());
        spot = new THREE.Vector3(c.x, this._groundAt(c.x, c.z), c.z);
      }
    }
    if (!spot) { const mid = from.clone().lerp(tgt, 0.55); for (let r = 4; r <= 40 && !spot; r += 6) spot = this._freeSpotNear(mid, r - 4, r); }
    S.fwd = spot; S.fwdStage = S.stage;
    return spot;
  }

  /** Ids of the current siege objectives (empty when not in siege). */
  siegeObjectives() { return this.siege ? this.points.filter((p) => p.active).map((p) => p.id) : []; }
  _updateSiege(dt) {
    const S = this.siege;
    if (this.winner) return;
    const ids = SIEGE.STAGES[S.stage];
    if (ids && ids.every((id) => this._pointById.get(id).owner === S.attacker)) {
      S.stage++;
      if (S.stage >= SIEGE.STAGES.length) { this._declareWin(S.attacker); return; }
      S.timer += SIEGE.BONUS; S.overtime = false;
      this._siegeActivate();
      this._emit('siegeStage', { stage: S.stage, ids: SIEGE.STAGES[S.stage].slice(), bonus: SIEGE.BONUS });
      this._commanderT.blue = this._commanderT.red = 0;
    }
    S.timer = Math.max(0, S.timer - dt);
    if (S.timer <= 0) {
      // overtime while attackers are on an active objective
      const pushing = this.points.some((p) => p.active && (S.attacker === 'blue' ? p.blueCount : p.redCount) > 0);
      if (pushing) { if (!S.overtime) { S.overtime = true; this._emit('siegeOvertime', {}); } }
      else this._declareWin(S.defender);
    }
  }

  _updateTickets(dt) {
    if (this.winner) return;
    if (this.siege) return; // no bleed in siege (attacker tickets only drop on deaths)
    this._bleedAcc += dt;
    if (this._bleedAcc < BLEED_INTERVAL) return;
    this._bleedAcc -= BLEED_INTERVAL;
    let b = 0, r = 0;
    for (const p of this.points) { const w = this.events && this.events.isOverload(p.id) ? 2 : 1; if (p.owner === 'blue') b += w; else if (p.owner === 'red') r += w; }
    if (b < r) this.tickets.blue = Math.max(0, this.tickets.blue - (r - b));
    else if (r < b) this.tickets.red = Math.max(0, this.tickets.red - (b - r));
    this._checkWin();
  }

  // =============================================================================================================
  // Networking: snapshots
  // =============================================================================================================
  makeSnapshot() {
    this._snapCount++;
    const bots = this.bots.map((bot) => {
      const s = bot.soldier;
      const a = s.anim || {};
      return [s.id, r2(s.position.x), r2(s.position.y), r2(s.position.z), r3(s.yaw), r3(s.pitch), Math.round(s.hp),
        s.alive ? 1 : 0, CLASS_KEYS.indexOf(s.classKey), packAnim(s), s.team === 'blue' ? 0 : 1,
        (a.swingId || 0) * 4 + (a.combo || 0), s.weaponKey || 0, (a.slide ? 1 : 0) | (a.mantle >= 0 ? 2 : 0) | (a.reload ? 4 : 0) | (a.fling ? 8 : 0) | (a.roll > 0.5 ? 16 : 0)
          | (a.ladder ? 32 : 0) | (a.zip ? 64 : 0) | (a.grapple ? 128 : 0)];
    });
    const snap = {
      t: Math.round(typeof performance !== 'undefined' ? performance.now() : this.time * 1000), // sender clock (net clock sync)
      bots,
      points: this.points.map((p) => [p.id, p.owner, r3(p.progress), (p.contested ? 1 : 0) | (p.locked ? 2 : 0) | (p.active ? 4 : 0), p.blueCount, p.redCount, p.gaining || 0]),
      tickets: [Number.isFinite(this.tickets.blue) ? this.tickets.blue : -1, Number.isFinite(this.tickets.red) ? this.tickets.red : -1],
      veh: this.vehicles.makeSnap(),
      pd: this.props.destroyedIds(),
      feed: this.killFeed.filter((e) => this.time - e.time < 12).slice(-8)
        .map((e) => [e.seq, e.killer, e.victim, e.killerTeam, e.victimTeam, e.weapon, e.head ? 1 : 0, e.killerId, e.victimId]),
      winner: this.winner,
    };
    if (this._nadeLog.length) { snap.gn = this._nadeLog.slice(); this._nadeLog.length = 0; }
    snap.evs = this.events.pack();
    if (this._callLog.length) { snap.co = this._callLog.slice(); this._callLog.length = 0; }
    const vfx = this.vehicles.takeShotLog(); if (vfx) snap.vf = vfx;
    if (this.siege) snap.sg = [this.siege.stage, Math.round(this.siege.timer * 10) / 10, this.siege.overtime ? 1 : 0];
    if (this._snapCount % 10 === 1) snap.cp = [...this.capStats.entries()];
    if (this._snapCount % 10 === 1) {
      snap.st = [];
      for (const st of this.stats.values()) snap.st.push([st.id, st.kills, st.deaths, st.score, st.name, st.team, st.classKey, st.isBot ? 1 : 0]);
    }
    return snap;
  }

  applySnapshot(snap) {
    if (this.authority || !snap) return;
    const nowMs = typeof performance !== 'undefined' ? performance.now() : this.time * 1000;
    const seen = new Set();
    for (const e of snap.bots || []) {
      const [id, x, y, z, yaw, pitch, hp, alive, cls, anim, team, hx, wk, fl] = e;
      seen.add(id);
      const teamS = team === 1 || team === 'red' ? 'red' : 'blue';
      const classKey = typeof cls === 'string' ? cls : (CLASS_KEYS[cls] || 'TROOPER');
      let bot = this._botById.get(id);
      if (!bot) {
        const idx = parseInt(String(id).slice(1), 10) || 0;
        const proxy = new RemoteSoldier(classKey, teamS, { id, name: NAMES[teamS][idx % NAMES[teamS].length], isBot: true, delayMs: INTERP_MS, timing: this.botTiming || undefined });
        proxy.position.set(x, y, z);
        const handle = this.world.addSoldier(proxy, teamS);
        bot = { soldier: proxy, handle, brain: { respawnT: 0, index: idx } };
        proxy._botRef = bot;
        this.bots.push(bot);
        this._botById.set(id, bot);
        this._stat(proxy, true);
      }
      const st = {
        t: snap.t, p: [x, y, z], y: yaw, pi: pitch, hp, a: alive, c: (anim & 2) ? 1 : 0, cl: classKey,
        f: anim & 1, s: (anim >> 8) / 10, am: (anim & 4) ? 1 : 0,
        gd: (anim & 8) ? 1 : 0, ds: (anim & 16) ? 1 : 0, sl: (anim & 32) ? 2 : 0, j: (anim & 64) ? 1 : 0, tb: (anim & 128) ? 1 : 0,
      };
      if (hx !== undefined) { st.si = hx >> 2; st.cb = hx & 3; }
      if (wk) st.w = wk;
      if (fl !== undefined) { st.sd = fl & 1; st.mt = (fl >> 1) & 1; st.rl = (fl >> 2) & 1; st.fl = (fl >> 3) & 1; st.ro = (fl >> 4) & 1; st.ld = (fl >> 5) & 1; st.zp = (fl >> 6) & 1; st.gp = (fl >> 7) & 1; }
      const wasAlive = bot.soldier.alive;
      bot.soldier.pushState(st, nowMs);
      if (wasAlive && !bot.soldier.alive) { this.props.dropWeapon(bot.soldier); bot.soldier.anim.fling = !!(st.fl); this._markDowned(bot.soldier); }
      if (!wasAlive && bot.soldier.alive) bot.soldier.anim.fling = false;
      const st0 = this.stats.get(id);
      if (st0 && st0.classKey !== bot.soldier.classKey) st0.classKey = bot.soldier.classKey;
    }
    for (const bot of this.bots.slice()) if (!seen.has(bot.soldier.id)) this._removeBot(bot);

    for (const [id, owner, progress, flags, bc, rc, gaining] of snap.points || []) {
      const p = this._pointById.get(id);
      if (!p) continue;
      const prev = p.owner;
      p.owner = owner || null; p.progress = progress;
      if (flags !== undefined) { p.contested = !!(flags & 1); p.locked = !!(flags & 2); p.active = !!(flags & 4); }
      if (bc !== undefined) { p.blueCount = bc; p.redCount = rc; }
      p.gaining = gaining || null;
      const L = this.local;
      if (L && L.alive && p.position.distanceTo(L.position) < CAP_RADIUS && L.team === p.gaining) p._localOnT = this.time;
      if (prev && !p.owner) { this._emit('pointNeutralized', { id, from: prev }); this._emit('pointAlert', { id, kind: 'lost', team: prev }); }
      if (p.owner && p.gaining && p.gaining !== p.owner && this.time - p.attackAlertT > 20) { p.attackAlertT = this.time; this._emit('pointAlert', { id, kind: 'attack', team: p.owner }); }
      if (p.owner && p.owner !== prev) {
        this._msg(`${TEAM_NAME[p.owner]} captured ${p.id}`); this._emit('pointCaptured', { id, team: p.owner });
        this._emit('pointAlert', { id, kind: 'captured', team: p.owner });
        if (L && L.team === p.owner) {
          const on = L.alive && L.position.distanceTo(p.position) < CAP_RADIUS + 1;
          if (on) { this._localCapture(); this.score += SCORE.capture; this._emit('score', { pts: SCORE.capture, label: 'CAPTURE' }); }
          else if (this.time - (p._localOnT ?? -99) < 25) { this.score += SCORE.assist; this._emit('score', { pts: SCORE.assist, label: 'CAPTURE ASSIST' }); }
        }
      }
      this._sendPoint(p);
    }
    if (snap.tickets) { this.tickets.blue = snap.tickets[0] < 0 ? Infinity : snap.tickets[0]; this.tickets.red = snap.tickets[1] < 0 ? Infinity : snap.tickets[1]; }
    if (snap.sg && this.siege) {
      const st0 = this.siege.stage;
      this.siege.stage = snap.sg[0]; this.siege.timer = snap.sg[1]; this.siege.overtime = !!snap.sg[2];
      if (this.siege.stage !== st0 && this.siege.stage < SIEGE.STAGES.length) this._emit('siegeStage', { stage: this.siege.stage, ids: SIEGE.STAGES[this.siege.stage].slice(), bonus: SIEGE.BONUS });
    }
    if (snap.evs !== undefined) this.events.applyPack(snap.evs);
    for (const [tm, text] of snap.co || []) this._emit('callout', { team: tm ? 'red' : 'blue', text });
    if (snap.veh) this.vehicles.applySnap(snap.veh, snap.t);
    if (snap.vf) this.vehicles.showShotLog(snap.vf);
    if (snap.pd) this.props.applyDestroyed(snap.pd);
    if (snap.cp) for (const [id, n] of snap.cp) this.capStats.set(id, n);
    for (const f of snap.feed || []) {
      const [seq, killer, victim, killerTeam, victimTeam, weapon, head, killerId, victimId] = f;
      if (this._seenFeed.has(seq)) continue;
      this._seenFeed.add(seq);
      this.killFeed.push({ killer, victim, killerTeam, victimTeam, weapon, time: this.time, head: !!head, killerId, victimId, seq, revive: weapon === 'REVIVE' });
      if (weapon === 'REVIVE') {
        if (this.local && killerId === this.local.id) { this.score += 75; this._emit('score', { pts: 75, label: 'REVIVE' }); }
        continue;
      }
      if (this.local && killerId === this.local.id && victimId !== killerId) {
        this.kills++;
        const vs = this._findSoldier(victimId);
        const defend = vs && this._isDefendKill(this.local, vs);
        this.score += SCORE.kill + (head ? SCORE.head : 0) + (defend ? SCORE.defend : 0);
        this._emit('score', { pts: SCORE.kill + (head ? SCORE.head : 0), label: head ? 'HEADSHOT' : 'KILL' });
        if (defend) this._emit('score', { pts: SCORE.defend, label: 'DEFEND' });
        this._localKill(!!head);
        this._emit('kill', { killer: this.local, victim: this._findSoldier(victimId) || { id: victimId, name: victim, team: victimTeam }, weapon, head: !!head });
      } else if (this.local && victimId !== this.local.id) {
        this._assistCheck(this._findSoldier(victimId), killerId);
      }
    }
    for (const g of snap.gn || []) {
      this._spawnNade(new THREE.Vector3(g[0], g[1], g[2]), new THREE.Vector3(g[3], g[4], g[5]), null, g[6] ? 'red' : 'blue', false);
    }
    if (snap.st) {
      for (const [id, k, d, sc, name, team, classKey, isBot] of snap.st) {
        const st = this.stats.get(id) || { id, name, team, classKey, kills: 0, deaths: 0, score: 0, isBot: !!isBot };
        st.kills = k; st.deaths = d; st.score = sc; st.name = name; st.team = team; st.classKey = classKey;
        this.stats.set(id, st);
      }
    }
    if (snap.winner && !this.winner) {
      this.winner = snap.winner;
      this._msg(TEAM_NAME[this.winner] + ' wins the battle');
      this._emit('win', { team: this.winner });
    }
  }

  // =============================================================================================================
  // Navigation grid + flow fields
  // =============================================================================================================
  _buildNav() {
    const w = this.world;
    const bd = w.bounds || { minX: -350, maxX: 350, minZ: -350, maxZ: 350 };
    const cs = NAV_CELL;
    const nx = Math.ceil((bd.maxX - bd.minX) / cs), nz = Math.ceil((bd.maxZ - bd.minZ) / cs);
    const N = nx * nz;
    const blocked = new Uint8Array(N);
    const h = new Float32Array(N);
    this.nav = { cs, nx, nz, minX: bd.minX, minZ: bd.minZ, blocked, fields: new Map() };
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const x = bd.minX + (i + 0.5) * cs, z = bd.minZ + (j + 0.5) * cs;
        h[j * nx + i] = w.heightAt ? w.heightAt(x, z) : 0;
        if (x < bd.minX + 2.5 || x > bd.maxX - 2.5 || z < bd.minZ + 2.5 || z > bd.maxZ - 2.5) blocked[j * nx + i] = 1;
      }
    }
    // steep terrain
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const k = j * nx + i, hk = h[k];
        if ((i > 0 && Math.abs(h[k - 1] - hk) > 1.0) || (i < nx - 1 && Math.abs(h[k + 1] - hk) > 1.0)
          || (j > 0 && Math.abs(h[k - nx] - hk) > 1.0) || (j < nz - 1 && Math.abs(h[k + nx] - hk) > 1.0)) blocked[k] = 1;
      }
    }
    // colliders
    const R = 0.5;
    const cols = w.colliders || [];
    const bucket = 16;
    this._colGrid = { size: bucket, map: new Map() };
    for (let ci = 0; ci < cols.length; ci++) {
      const c = cols[ci];
      const cx = (c.min.x + c.max.x) * 0.5, cz = (c.min.z + c.max.z) * 0.5;
      const g = w.heightAt ? w.heightAt(cx, cz) : 0;
      // collider bucket (for cover search)
      for (let bx = Math.floor(c.min.x / bucket); bx <= Math.floor(c.max.x / bucket); bx++) {
        for (let bz = Math.floor(c.min.z / bucket); bz <= Math.floor(c.max.z / bucket); bz++) {
          const key = bx * 100003 + bz;
          let arr = this._colGrid.map.get(key);
          if (!arr) this._colGrid.map.set(key, arr = []);
          arr.push(c);
        }
      }
      if (c.max.y - g < 0.55 || c.min.y - g > 1.9) continue;
      const i0 = Math.max(0, Math.floor((c.min.x - R - bd.minX) / cs - 0.5) + 1);
      const i1 = Math.min(nx - 1, Math.floor((c.max.x + R - bd.minX) / cs - 0.5));
      const j0 = Math.max(0, Math.floor((c.min.z - R - bd.minZ) / cs - 0.5) + 1);
      const j1 = Math.min(nz - 1, Math.floor((c.max.z + R - bd.minZ) / cs - 0.5));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) blocked[j * nx + i] = 1;
    }
    this._heap = { idx: new Int32Array(N * 8 + 16), key: new Float32Array(N * 8 + 16), n: 0 };
    for (const p of this.points) this.nav.fields.set(p.id, this._dijkstra(p.position));
    this._heap = null;
  }

  _dijkstra(goal) {
    const { nx, nz, blocked, cs, minX, minZ } = this.nav;
    const N = nx * nz;
    const dist = new Float32Array(N).fill(Infinity);
    const H = this._heap; H.n = 0;
    const push = (i, k) => {
      let n = H.n++;
      while (n > 0) { const p = (n - 1) >> 1; if (H.key[p] <= k) break; H.idx[n] = H.idx[p]; H.key[n] = H.key[p]; n = p; }
      H.idx[n] = i; H.key[n] = k;
    };
    const pop = () => {
      const top = H.idx[0];
      const n = --H.n;
      if (n > 0) {
        const li = H.idx[n], lk = H.key[n];
        let i = 0;
        for (;;) {
          let c = 2 * i + 1;
          if (c >= n) break;
          if (c + 1 < n && H.key[c + 1] < H.key[c]) c++;
          if (H.key[c] >= lk) break;
          H.idx[i] = H.idx[c]; H.key[i] = H.key[c]; i = c;
        }
        H.idx[i] = li; H.key[i] = lk;
      }
      return top;
    };
    // seeds: free cells within 5 m (else nearest within 14 m)
    const gi = Math.floor((goal.x - minX) / cs), gj = Math.floor((goal.z - minZ) / cs);
    let seeded = 0;
    for (const rad of [5, 9, 14]) {
      const rc = Math.ceil(rad / cs);
      for (let j = gj - rc; j <= gj + rc; j++) for (let i = gi - rc; i <= gi + rc; i++) {
        if (i < 0 || j < 0 || i >= nx || j >= nz) continue;
        const k = j * nx + i;
        if (blocked[k]) continue;
        const x = minX + (i + 0.5) * cs - goal.x, z = minZ + (j + 0.5) * cs - goal.z;
        if (x * x + z * z > rad * rad) continue;
        dist[k] = 0; push(k, 0); seeded++;
      }
      if (seeded) break;
    }
    const D = Math.SQRT2;
    while (H.n > 0) {
      const k0 = H.key[0];
      const k = pop();
      if (k0 > dist[k]) continue;
      const i = k % nx, j = (k / nx) | 0;
      for (let dj = -1; dj <= 1; dj++) {
        const jj = j + dj; if (jj < 0 || jj >= nz) continue;
        for (let di = -1; di <= 1; di++) {
          if (!di && !dj) continue;
          const ii = i + di; if (ii < 0 || ii >= nx) continue;
          const n = jj * nx + ii;
          if (blocked[n]) continue;
          if (di && dj && (blocked[j * nx + ii] || blocked[jj * nx + i])) continue;
          const nd = dist[k] + (di && dj ? D : 1);
          if (nd < dist[n]) { dist[n] = nd; push(n, nd); }
        }
      }
    }
    return dist;
  }

  _field(id) { return this.nav.fields.get(id) || null; }
  _cellIndex(x, z) {
    const { nx, nz, cs, minX, minZ } = this.nav;
    const i = Math.floor((x - minX) / cs), j = Math.floor((z - minZ) / cs);
    if (i < 0 || j < 0 || i >= nx || j >= nz) return -1;
    return j * nx + i;
  }
  _cellBlocked(x, z) { const k = this._cellIndex(x, z); return k < 0 || this.nav.blocked[k] === 1; }
  _freeAt(x, z) { return !this._cellBlocked(x, z); }
  _cellCenter(k, out) {
    const { nx, cs, minX, minZ } = this.nav;
    return out.set(minX + ((k % nx) + 0.5) * cs, 0, minZ + (((k / nx) | 0) + 0.5) * cs);
  }
  _nearCover(x, z) {
    for (const [dx, dz] of [[2, 0], [-2, 0], [0, 2], [0, -2]]) if (this._cellBlocked(x + dx, z + dz)) return true;
    return false;
  }
  _groundAt(x, z) {
    const w = this.world;
    const h = w.heightAt ? w.heightAt(x, z) : 0;
    if (w.groundY) { const g = w.groundY(x, z, h + 0.05); if (Number.isFinite(g)) return g; }
    return h;
  }
  _freeSpotNear(c, rMin, rMax) {
    for (let k = 0; k < 16; k++) {
      const a = Math.random() * Math.PI * 2, r = rand(rMin, rMax);
      const x = c.x + Math.cos(a) * r, z = c.z + Math.sin(a) * r;
      if (!this._freeAt(x, z)) continue;
      return new THREE.Vector3(x, this._groundAt(x, z), z);
    }
    return null;
  }
  _collidersNear(x, z, r) {
    const out = [];
    const g = this._colGrid, sz = g.size;
    const seen = new Set();
    for (let bx = Math.floor((x - r) / sz); bx <= Math.floor((x + r) / sz); bx++) {
      for (let bz = Math.floor((z - r) / sz); bz <= Math.floor((z + r) / sz); bz++) {
        const arr = g.map.get(bx * 100003 + bz);
        if (!arr) continue;
        for (const c of arr) {
          if (seen.has(c)) continue;
          seen.add(c);
          const cx = clamp(x, c.min.x, c.max.x), cz = clamp(z, c.min.z, c.max.z);
          const d = Math.hypot(cx - x, cz - z);
          if (d <= r) out.push({ c, d });
        }
      }
    }
    return out;
  }

  // Flow-field direction toward point `id` from pos (with short look-ahead). Returns out or null at goal.
  _flowDir(id, pos, out) {
    const f = this._field(id);
    if (!f) return null;
    const { nx, nz, blocked } = this.nav;
    let k = this._cellIndex(pos.x, pos.z);
    if (k < 0) return null;
    if (blocked[k] || !Number.isFinite(f[k])) {
      // step to the nearest reachable cell
      let best = -1, bd = Infinity;
      const i0 = k % nx, j0 = (k / nx) | 0;
      for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
        const i = i0 + di, j = j0 + dj;
        if (i < 0 || j < 0 || i >= nx || j >= nz) continue;
        const n = j * nx + i;
        if (blocked[n] || !Number.isFinite(f[n])) continue;
        const dd = di * di + dj * dj;
        if (dd < bd) { bd = dd; best = n; }
      }
      if (best < 0) return null;
      this._cellCenter(best, out).sub(_v7.set(pos.x, 0, pos.z)); out.y = 0;
      const l = out.length();
      return l > 1e-3 ? out.divideScalar(l) : null;
    }
    if (f[k] === 0) return null;
    let cur = k;
    for (let step = 0; step < 4; step++) {
      const i = cur % nx, j = (cur / nx) | 0;
      let best = cur, bv = f[cur];
      for (let dj = -1; dj <= 1; dj++) {
        const jj = j + dj; if (jj < 0 || jj >= nz) continue;
        for (let di = -1; di <= 1; di++) {
          if (!di && !dj) continue;
          const ii = i + di; if (ii < 0 || ii >= nx) continue;
          const n = jj * nx + ii;
          if (blocked[n] || f[n] >= bv) continue;
          if (di && dj && (blocked[j * nx + ii] || blocked[jj * nx + i])) continue;
          best = n; bv = f[n];
        }
      }
      if (best === cur) break;
      if (step > 0 && !this._lineFree(pos, best)) break;
      cur = best;
      if (bv === 0) break;
    }
    if (cur === k) return null;
    this._cellCenter(cur, out);
    out.x -= pos.x; out.z -= pos.z; out.y = 0;
    const l = out.length();
    return l > 1e-3 ? out.divideScalar(l) : null;
  }

  _lineFree(pos, k) {
    this._cellCenter(k, _v6);
    const dx = _v6.x - pos.x, dz = _v6.z - pos.z;
    const L = Math.hypot(dx, dz);
    const n = Math.ceil(L / 0.7);
    for (let i = 1; i < n; i++) {
      const t = i / n;
      if (this._cellBlocked(pos.x + dx * t, pos.z + dz * t)) return false;
    }
    return true;
  }

  // =============================================================================================================
  dispose() {
    for (const b of this.bots) { try { this.world.removeSoldier(b.handle); } catch (e) { /* ignore */ } }
    this.bots.length = 0;
    this._botById.clear();
    if (this.world.scene) {
      this.world.scene.remove(this.boltMesh);
      for (const g of this.nades) this.world.scene.remove(g.mesh);
    }
    this.boltMesh.geometry.dispose();
    this.boltMesh.material.dispose();
    if (this.fx) { for (const o of this.orbitals) this.fx.orbitalEnd(o.fxh); this.fx.dispose(); }
    for (const g of this._nadeGeo) g.dispose();
    try { this.vehicles.dispose(); this.props.dispose(); this.gadgets.dispose(); this.events.dispose(); } catch (e) { /* ignore */ }
    for (const m of this._nadeMats) m.dispose();
    this.onEvent = null;
  }
}

// Hero units, killstreaks, orbital strikes (heroes.js). Descriptors keep the getters intact.
Object.defineProperties(Battle.prototype, Object.getOwnPropertyDescriptors(heroMethods));
// v3: gadgets + revives (gadgets.js) and bot tactics / multi-level navigation (bottactics.js)
Object.defineProperties(Battle.prototype, Object.getOwnPropertyDescriptors(gadgetMethods));
Object.defineProperties(Battle.prototype, Object.getOwnPropertyDescriptors(tacticMethods));

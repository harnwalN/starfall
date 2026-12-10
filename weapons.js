// STARFALL: GROUND ASSAULT — weapon + sight catalogue, class loadouts and per-slot weapon state.
// Pure data/logic (no rendering, no DOM) so it can be used by soldier.js, infantry.js, the HUD, the menus and
// headless tests. All names/designs are original (no franchise weapons).
//
// Weapon fields
//   type     'auto' | 'semi' | 'burst' | 'pump' | 'bolt' | 'charge' | 'spin'
//   ammo     'heat' (overheat lockout, vents over time) | 'mag' (charge cells: mag + reserve, R to reload)
//   rate     shots/s (auto/spin) or cycles/s (semi/pump/bolt/burst between bursts)
//   falloff  [fullDmgUntil m, minDmgAt m, minMul]
//   recoil   { up (rad camera kick / shot), side (rad random), kick (visual 0..1.5), recover (rad/s) }
//   bloom    spread added per shot (rad), capped at bloomMax, decays bloomDecay rad/s
//   muzzle   muzzle offset in the soldier's shoulder-pivot frame (x right, -z forward) — mesh + sim share it
//   pose     hand pose / gun mounting: 'rifle' | 'long' | 'heavy' | 'pistol'
//   splash   { r, dmg } explosive projectile (rockets) ; vehMul damage multiplier against vehicles

export const SIGHTS = {
  iron: { key: 'iron', name: 'IRON SIGHT', zoom: 1.3, overlay: 'iron', scoped: false },
  holo: { key: 'holo', name: 'HOLO DOT', zoom: 1.45, overlay: 'holo', scoped: false },
  x2: { key: 'x2', name: '2x OPTIC', zoom: 2, overlay: 'x2', scoped: false },
  x4: { key: 'x4', name: '4x SCOPE', zoom: 4, overlay: 'scope', scoped: true, sway: 0.0005 },
  x8: { key: 'x8', name: '8x LONG SCOPE', zoom: 8, overlay: 'scope', scoped: true, sway: 0.001 },
};

const RIFLE_M = [0.13, -0.08, -0.84];
export const WEAPONS = {
  // ---------------- TROOPER ----------------
  carbine: {
    key: 'carbine', name: 'KR-7 Carbine', short: 'CARBINE', icon: 'rifle', sound: 'carbine', type: 'auto', ammo: 'heat',
    damage: 18, headMul: 1.6, rate: 8, spread: 0.026, aimSpread: 0.007, boltSpeed: 300, range: 160, falloff: [35, 95, 0.62],
    heatPerShot: 0.045, coolRate: 0.38, bloom: 0.0035, bloomMax: 0.026, bloomDecay: 0.09,
    recoil: { up: 0.0055, side: 0.0028, kick: 0.8, recover: 0.05 }, sight: 'holo', pose: 'rifle', muzzle: [0.13, -0.08, -0.82],
    desc: 'Automatic heat-cycled carbine. Reliable at any range.',
  },
  burst: {
    key: 'burst', name: 'Tessar BR-3 Burst Rifle', short: 'BURST', icon: 'burst', sound: 'burst', type: 'burst', ammo: 'mag',
    damage: 23, headMul: 1.7, rate: 2.6, burst: 3, burstGap: 0.068, spread: 0.022, aimSpread: 0.0035, boltSpeed: 340, range: 200,
    falloff: [50, 130, 0.66], mag: 30, reserve: 180, reload: 2.1, bloom: 0.004, bloomMax: 0.02, bloomDecay: 0.08,
    recoil: { up: 0.0075, side: 0.002, kick: 0.9, recover: 0.06 }, sight: 'x2', pose: 'rifle', muzzle: [0.13, -0.075, -0.88],
    desc: 'Three-round bursts with a 2x optic. Rewards precise tapping.',
  },
  scatter: {
    key: 'scatter', name: 'Hailstorm Scatter Blaster', short: 'SCATTER', icon: 'shotgun', sound: 'scatter', type: 'pump', ammo: 'mag',
    damage: 13, headMul: 1.25, pellets: 8, pelletSpread: 0.075, aimPelletSpread: 0.055, rate: 1.3, spread: 0.01, aimSpread: 0.006,
    boltSpeed: 260, range: 48, falloff: [8, 28, 0.22], mag: 6, reserve: 36, reload: 2.4, bloom: 0, bloomMax: 0, bloomDecay: 1,
    recoil: { up: 0.04, side: 0.01, kick: 1.5, recover: 0.12 }, sight: 'iron', pose: 'rifle', muzzle: [0.13, -0.08, -0.78],
    desc: 'Close-quarters pellet spread. Devastating inside 10 m.',
  },
  // ---------------- HEAVY ----------------
  rotary: {
    key: 'rotary', name: 'Thresher Rotary Repeater', short: 'ROTARY', icon: 'rotary', sound: 'rotary', type: 'spin', ammo: 'heat',
    damage: 11, headMul: 1.3, rate: 14, spinUp: 0.6, spread: 0.045, aimSpread: 0.024, boltSpeed: 260, range: 125, falloff: [30, 90, 0.6],
    heatPerShot: 0.021, coolRate: 0.32, bloom: 0.0012, bloomMax: 0.018, bloomDecay: 0.08,
    recoil: { up: 0.0024, side: 0.0032, kick: 0.5, recover: 0.04 }, sight: 'iron', pose: 'heavy', muzzle: [0.17, -0.29, -0.9],
    desc: 'Spins up, then shreds. Watch the heat.',
  },
  charge: {
    key: 'charge', name: 'Lumen Charge Rifle', short: 'CHARGE', icon: 'charge', sound: 'charge', type: 'charge', ammo: 'heat',
    damage: 125, minDamage: 30, headMul: 1.5, chargeTime: 1.0, rate: 1.8, spread: 0.02, aimSpread: 0.0015, boltSpeed: 380, range: 260,
    falloff: [120, 260, 0.8], heatPerShot: 0.42, minHeat: 0.14, coolRate: 0.36, bloom: 0, bloomMax: 0, bloomDecay: 1, vehMul: 1.6,
    recoil: { up: 0.03, side: 0.004, kick: 1.3, recover: 0.1 }, sight: 'x2', pose: 'rifle', muzzle: [0.13, -0.075, -0.96],
    desc: 'Hold the trigger to charge, release to fire. Full charge punches through armor.',
  },
  rocket: {
    key: 'rocket', name: 'Brand RL-2 Rocket Launcher', short: 'ROCKETS', icon: 'rocket', sound: 'rocket', type: 'semi', ammo: 'mag',
    damage: 70, headMul: 1, rate: 1.2, spread: 0.02, aimSpread: 0.004, boltSpeed: 72, range: 320, falloff: [400, 500, 1], boltSize: 2.2,
    mag: 1, reserve: 5, reload: 2.5, splash: { r: 6, dmg: 115 }, vehMul: 3.5, bloom: 0, bloomMax: 0, bloomDecay: 1,
    recoil: { up: 0.05, side: 0.006, kick: 1.5, recover: 0.12 }, sight: 'x2', pose: 'rifle', muzzle: [0.13, 0.0, -1.0],
    desc: 'Slow guided-free rocket with a big blast. Wrecks vehicles.',
  },
  // ---------------- SCOUT ----------------
  dmr: {
    key: 'dmr', name: 'Longsight Marksman Rifle', short: 'MARKSMAN', icon: 'dmr', sound: 'dmr', type: 'semi', ammo: 'heat',
    damage: 48, headMul: 2.0, rate: 2.4, spread: 0.04, aimSpread: 0.0008, boltSpeed: 1500, range: 340, falloff: [90, 220, 0.75],
    heatPerShot: 0.15, coolRate: 0.45, bloom: 0.006, bloomMax: 0.02, bloomDecay: 0.06,
    recoil: { up: 0.016, side: 0.004, kick: 1.0, recover: 0.08 }, sight: 'x4', pose: 'long', muzzle: [0.13, -0.08, -1.16],
    desc: 'Semi-auto marksman rifle with a 4x scope and a big headshot bonus.',
  },
  sniper: {
    key: 'sniper', name: 'Vigil Mk.II Long Rifle', short: 'LONG RIFLE', icon: 'sniper', sound: 'sniper', type: 'bolt', ammo: 'mag',
    damage: 95, headMul: 2.6, rate: 1 / 0.9, spread: 0.09, aimSpread: 0.0003, boltSpeed: 2200, range: 450, falloff: [500, 600, 1], tracer: true,
    mag: 5, reserve: 30, reload: 2.8, bloom: 0, bloomMax: 0, bloomDecay: 1, glint: true,
    recoil: { up: 0.035, side: 0.006, kick: 1.4, recover: 0.09 }, sight: 'x8', pose: 'long', muzzle: [0.13, -0.08, -1.3],
    desc: 'Near-instant bolt, 8x scope, 0.9 s cycle. Headshots drop any non-hero — but the lens glints and hip fire is wild.',
  },
  smg: {
    key: 'smg', name: 'Wasp SMG', short: 'SMG', icon: 'smg', sound: 'smg', type: 'auto', ammo: 'mag',
    damage: 12, headMul: 1.4, rate: 13, spread: 0.034, aimSpread: 0.013, boltSpeed: 290, range: 110, falloff: [15, 48, 0.45],
    mag: 40, reserve: 240, reload: 1.7, bloom: 0.003, bloomMax: 0.03, bloomDecay: 0.12,
    recoil: { up: 0.0035, side: 0.0035, kick: 0.55, recover: 0.05 }, sight: 'holo', pose: 'rifle', muzzle: [0.13, -0.08, -0.62],
    desc: 'Very fast, short range. Keep moving.',
  },
  // ---------------- v3 primaries (fill gaps without power creep) ----------------
  plasma: {
    key: 'plasma', name: 'Ember PX-4 Plasma Projector', short: 'PLASMA', icon: 'plasma', sound: 'plasma', type: 'auto', ammo: 'heat',
    damage: 11, headMul: 1.25, rate: 12, spread: 0.05, aimSpread: 0.03, boltSpeed: 160, range: 26, falloff: [10, 26, 0.5], boltSize: 1.5,
    burn: { dps: 22, dur: 1.5 }, heatPerShot: 0.055, coolRate: 0.42, bloom: 0.002, bloomMax: 0.02, bloomDecay: 0.1, plasma: true,
    recoil: { up: 0.002, side: 0.003, kick: 0.45, recover: 0.05 }, sight: 'iron', pose: 'rifle', muzzle: [0.13, -0.08, -0.8],
    desc: 'Short-range plasma stream. Globs set targets burning (22 dps for 1.5 s). Useless past 26 m.',
  },
  pulse: {
    key: 'pulse', name: 'Drover PL-9 Pulse LMG', short: 'PULSE LMG', icon: 'lmg', sound: 'pulse', type: 'auto', ammo: 'mag',
    damage: 14, headMul: 1.4, rate: 9, spread: 0.04, aimSpread: 0.012, boltSpeed: 280, range: 150, falloff: [35, 100, 0.6],
    mag: 60, reserve: 240, reload: 3.2, bloom: 0.002, bloomMax: 0.022, bloomDecay: 0.08,
    recoil: { up: 0.0035, side: 0.003, kick: 0.6, recover: 0.05 }, sight: 'holo', pose: 'heavy', muzzle: [0.17, -0.29, -0.92],
    desc: 'No spin-up: steady pulses from a 60-cell drum. Long reload.',
  },
  rail: {
    key: 'rail', name: 'Kestrel MR-2 Mag-Rail Carbine', short: 'MAG-RAIL', icon: 'rail', sound: 'rail', type: 'semi', ammo: 'mag',
    damage: 38, headMul: 1.75, rate: 2.8, spread: 0.03, aimSpread: 0.0012, boltSpeed: 1100, range: 220, falloff: [60, 150, 0.75], tracer: true,
    mag: 10, reserve: 60, reload: 2.0, bloom: 0.005, bloomMax: 0.018, bloomDecay: 0.07,
    recoil: { up: 0.014, side: 0.003, kick: 1.0, recover: 0.08 }, sight: 'x2', pose: 'long', muzzle: [0.13, -0.08, -1.0],
    desc: 'Magnetically launched slugs: near-instant at mid range, 2x optic, 10-cell magazine.',
  },
  // ---------------- gadget / event weapons (not in loadouts) ----------------
  ion: {
    key: 'ion', name: 'Ion Lance', short: 'ION LANCE', icon: 'ion', sound: 'ion', type: 'semi', ammo: 'mag', gadget: true,
    damage: 30, headMul: 1, rate: 1, spread: 0.004, aimSpread: 0.002, boltSpeed: 95, range: 170, falloff: [400, 500, 1], boltSize: 2.4,
    splash: { r: 4, dmg: 30 }, vehMul: 2.2, ion: 3.5, mag: 1, reserve: 0, reload: 1, bloom: 0, bloomMax: 0, bloomDecay: 1,
    recoil: { up: 0.03, side: 0.004, kick: 1.3, recover: 0.1 }, sight: 'iron', pose: 'heavy', muzzle: [0.17, -0.29, -0.92],
    desc: 'Heavy gadget: an ion bolt that shorts out vehicles (3.5 s, no drive / no fire) and jams jets.',
  },
  arclance: {
    key: 'arclance', name: 'Tempest Arc Lance', short: 'ARC LANCE', icon: 'arc', sound: 'arclance', type: 'semi', ammo: 'mag', power: true,
    damage: 85, headMul: 1.2, rate: 1.4, spread: 0.02, aimSpread: 0.002, boltSpeed: 420, range: 220, falloff: [400, 500, 1], boltSize: 2.0,
    splash: { r: 3, dmg: 60 }, vehMul: 2.5, mag: 6, reserve: 0, reload: 1, bloom: 0, bloomMax: 0, bloomDecay: 1,
    recoil: { up: 0.04, side: 0.006, kick: 1.4, recover: 0.1 }, sight: 'x2', pose: 'rifle', muzzle: [0.13, -0.08, -0.96],
    desc: 'Supply-drop power weapon: six arcing charges that blast anything near the impact.',
  },
  // ---------------- sidearms ----------------
  pistol: {
    key: 'pistol', name: 'Warden HP-9 Heavy Pistol', short: 'HEAVY PISTOL', icon: 'pistol', sound: 'pistol', type: 'semi', ammo: 'mag', sidearm: true,
    damage: 34, headMul: 1.8, rate: 3.6, spread: 0.022, aimSpread: 0.006, boltSpeed: 320, range: 110, falloff: [25, 65, 0.6],
    mag: 8, reserve: 64, reload: 1.4, bloom: 0.006, bloomMax: 0.02, bloomDecay: 0.08,
    recoil: { up: 0.02, side: 0.004, kick: 1.1, recover: 0.1 }, sight: 'iron', pose: 'pistol', muzzle: [0.06, -0.08, -0.66],
    desc: 'Hard-hitting semi-auto sidearm.',
  },
  autopistol: {
    key: 'autopistol', name: 'Skitter AP-5 Auto Pistol', short: 'AUTO PISTOL', icon: 'pistol', sound: 'autopistol', type: 'auto', ammo: 'mag', sidearm: true,
    damage: 10, headMul: 1.4, rate: 12, spread: 0.04, aimSpread: 0.018, boltSpeed: 290, range: 80, falloff: [12, 40, 0.5],
    mag: 18, reserve: 144, reload: 1.3, bloom: 0.003, bloomMax: 0.03, bloomDecay: 0.12,
    recoil: { up: 0.004, side: 0.004, kick: 0.6, recover: 0.06 }, sight: 'iron', pose: 'pistol', muzzle: [0.06, -0.08, -0.64],
    desc: 'Full-auto sidearm. Empties fast.',
  },
};
for (const k in WEAPONS) WEAPONS[k].zoomSight = SIGHTS[WEAPONS[k].sight];

export const LOADOUTS = {
  TROOPER: { primaries: ['carbine', 'burst', 'scatter', 'plasma'], sidearms: ['pistol', 'autopistol'], botWeights: [0.4, 0.25, 0.17, 0.18] },
  HEAVY: { primaries: ['rotary', 'pulse', 'charge', 'rocket'], sidearms: ['autopistol', 'pistol'], botWeights: [0.35, 0.25, 0.17, 0.23] },
  SCOUT: { primaries: ['dmr', 'rail', 'sniper', 'smg'], sidearms: ['pistol', 'autopistol'], botWeights: [0.3, 0.25, 0.27, 0.18] },
};

/** Throwables (G): pick one type per loadout. */
export const THROWABLES = {
  thermal: { key: 'thermal', name: 'THERMAL GRENADE', short: 'GRENADE', count: 2, desc: 'Bouncing 2.5 s fuse, 7 m blast.' },
  mine: { key: 'mine', name: 'ARC TRIPMINE', short: 'TRIPMINE', count: 2, r: 4.5, dmg: 110, trig: 2.6, arm: 1.2, life: 90,
    desc: 'Sticks where it lands, arms in 1.2 s, fires when an enemy crosses its 2.6 m laser. Max 2 active.' },
};
/** Class gadgets (key 3), each on a cooldown. */
export const GADGETS = {
  barrier: { key: 'barrier', name: 'BULWARK BARRIER', short: 'BARRIER', cd: 26, dur: 12, hp: 420, w: 3.2, h: 2.1,
    desc: 'Deploys a hard-light wall in front of you that stops bolts both ways (12 s or 420 damage).' },
  ion: { key: 'ion', name: 'ION LANCE', short: 'ION', cd: 18, weapon: 'ion',
    desc: 'Fires one slow ion bolt: shorts out vehicles for 3.5 s and jams enemy jump-jets.' },
  grapple: { key: 'grapple', name: 'TETHER GRAPPLE', short: 'GRAPPLE', cd: 8, range: 32, speed: 19,
    desc: 'Shoots a tether up to 32 m and reels you to it — onto roofs, ledges and balconies.' },
};
export const CLASS_GADGET = { TROOPER: 'barrier', HEAVY: 'ion', SCOUT: 'grapple' };

export function defaultLoadout(classKey) {
  const L = LOADOUTS[classKey] || LOADOUTS.TROOPER;
  return { primary: L.primaries[0], sidearm: L.sidearms[0], throwable: 'thermal' };
}
/** Validated loadout for a class (falls back to defaults for unknown keys). */
export function sanitizeLoadout(classKey, lo) {
  const L = LOADOUTS[classKey] || LOADOUTS.TROOPER;
  const d = defaultLoadout(classKey);
  return {
    primary: lo && L.primaries.includes(lo.primary) ? lo.primary : d.primary,
    sidearm: lo && L.sidearms.includes(lo.sidearm) ? lo.sidearm : d.sidearm,
    throwable: lo && THROWABLES[lo.throwable] ? lo.throwable : d.throwable,
  };
}
export function botLoadout(classKey, rnd = Math.random) {
  const L = LOADOUTS[classKey] || LOADOUTS.TROOPER;
  let r = rnd(), i = 0;
  for (; i < L.primaries.length - 1; i++) { r -= L.botWeights[i]; if (r < 0) break; }
  return { primary: L.primaries[i], sidearm: L.sidearms[rnd() < 0.7 ? 0 : 1], throwable: rnd() < 0.3 ? 'mine' : 'thermal' };
}

/**
 * Body-shot time-to-kill estimate (s) with perfect aim: shots from falloff-scaled damage (pellet weapons: expected pellets on a
 * 0.45 m torso), fire cadence (auto / burst / charge / spin-up), magazine reloads, burn DOT and bolt flight time.
 * Infinity beyond the weapon's range. Used by the balance table in the headless tests.
 */
export function ttkEstimate(def, hp, dist, opts = {}) {
  if (!def || dist > (def.range || 160)) return Infinity;
  const head = !!opts.head;
  let dmg = def.damage * falloffMul(def, dist) * (head ? (def.headMul || 1) : 1);
  if (def.splash) dmg += def.splash.dmg;
  if (def.pellets) {
    const sp = Math.max(1e-3, def.aimPelletSpread || def.pelletSpread || 0.06);
    const frac = Math.min(1, (0.45 / (Math.max(dist, 0.5) * sp)) ** 2);
    dmg = def.damage * falloffMul(def, dist) * def.pellets * frac;
  }
  if (!(dmg > 0)) return Infinity;
  const burnDps = def.burn ? def.burn.dps : 0;
  const shotT = (i) => { // time of shot i (0-based) since the first trigger pull
    if (def.type === 'burst') { const B = def.burst || 3, gap = def.burstGap || 0.07; const cyc = (B - 1) * gap + 1 / def.rate; return Math.floor(i / B) * cyc + (i % B) * gap; }
    if (def.type === 'charge') return (i + 1) * (def.chargeTime || 1) + i / def.rate;
    let t = i / def.rate;
    if (def.type === 'spin' && !opts.spun) t += def.spinUp || 0;
    return t;
  };
  let n = 0, t = 0;
  for (; n < 400; n++) {
    t = shotT(n);
    if (def.mag && n >= def.mag) t += Math.floor(n / def.mag) * (def.reload || 2);
    const dealt = (n + 1) * dmg + burnDps * Math.max(0, t - shotT(0));
    if (dealt >= hp - 1e-6) break;
  }
  if (n >= 400) return Infinity;
  return t + dist / (def.boltSpeed || 300);
}

/** Damage multiplier at a given bolt travel distance. */
export function falloffMul(def, dist) {
  const f = def && def.falloff;
  if (!f || dist <= f[0]) return 1;
  if (dist >= f[1]) return f[2];
  return 1 + (f[2] - 1) * (dist - f[0]) / (f[1] - f[0]);
}

/** Vertical FOV (deg) for a magnification relative to a base FOV (deg). */
export function fovForZoom(baseFov, zoom) {
  if (!(zoom > 1)) return baseFov;
  const t = Math.tan((baseFov * Math.PI / 180) / 2) / zoom;
  return 2 * Math.atan(t) * 180 / Math.PI;
}

/** Damage per shot for a charge weapon at charge 0..1. */
export function chargeDamage(def, c) {
  return (def.minDamage ?? def.damage * 0.25) + (def.damage - (def.minDamage ?? def.damage * 0.25)) * Math.max(0, Math.min(1, c));
}

/** Per-slot runtime state (ammo / heat / cycle / reload). */
export class WeaponState {
  constructor(key) { this.setKey(key); }
  setKey(key) {
    this.key = WEAPONS[key] ? key : 'carbine';
    this.def = WEAPONS[this.key];
    this.mag = this.def.mag || 0;
    this.reserve = this.def.reserve || 0;
    this.heat = 0; this.overheated = false;
    this.cd = 0; this.burstLeft = 0; this.burstT = 0; this.charge = 0; this.charging = false;
    this.reloadT = 0; this.shots = 0; this.cycleT = 0; this.spin = 0;
    return this;
  }
  get usesMag() { return (this.def.mag || 0) > 0; }
  get reloading() { return this.reloadT > 0; }
  /** 0..1 reload progress (0 when not reloading). */
  get reloadFrac() { return this.reloadT > 0 ? 1 - this.reloadT / (this.def.reload || 1) : 0; }
  canReload() { return this.usesMag && this.reloadT <= 0 && this.mag < this.def.mag && this.reserve > 0; }
  startReload() { if (!this.canReload()) return false; this.reloadT = this.def.reload || 1.5; this.burstLeft = 0; this.charge = 0; this.charging = false; return true; }
  cancelReload() { this.reloadT = 0; }
  /** Advance timers. holstered = not the active slot (heat still vents, no reload progress). */
  tick(dt, holstered) {
    const d = this.def;
    this.cd = Math.max(0, this.cd - dt);
    this.cycleT = Math.max(0, this.cycleT - dt);
    if (d.ammo === 'heat') {
      if (this.overheated) {
        this.heat = Math.max(0, this.heat - d.coolRate * 0.85 * dt);
        if (this.heat <= 0.25) this.overheated = false;
      } else if (this.cd <= 0 || holstered) this.heat = Math.max(0, this.heat - d.coolRate * dt * (holstered ? 1.3 : 1));
    }
    if (this.reloadT > 0 && !holstered) {
      this.reloadT -= dt;
      if (this.reloadT <= 0) {
        this.reloadT = 0;
        const need = d.mag - this.mag, take = Math.min(need, this.reserve);
        this.mag += take; this.reserve -= take;
      }
    }
  }
  /** Resupply: full cells, full reserve, vented. */
  refill() { this.mag = this.def.mag || 0; this.reserve = this.def.reserve || 0; this.heat = 0; this.overheated = false; this.reloadT = 0; }
  /** True if the weapon could fire a shot right now ignoring the cycle timer. */
  hasAmmo() { return this.usesMag ? this.mag > 0 : !this.overheated; }
  /** Bookkeeping for one shot (charge = 0..1 for charge weapons). */
  consume(charge = 1) {
    const d = this.def;
    if (this.usesMag) this.mag = Math.max(0, this.mag - 1);
    if (d.ammo === 'heat') {
      const h = d.type === 'charge' ? (d.minHeat || 0) + (d.heatPerShot - (d.minHeat || 0)) * charge : d.heatPerShot;
      this.heat = Math.min(1, this.heat + h);
      if (this.heat >= 1 - 1e-6) this.overheated = true;
    }
    this.shots++;
  }
}

/** Short weapon name for feeds / HUD (also accepts vehicle weapon names). */
export function weaponShort(nameOrKey) {
  if (WEAPONS[nameOrKey]) return WEAPONS[nameOrKey].short;
  for (const k in WEAPONS) if (WEAPONS[k].name === nameOrKey) return WEAPONS[k].short;
  return nameOrKey;
}
/** Kill-feed icon category for a weapon name. */
export function weaponIcon(name) {
  if (!name) return 'blast';
  for (const k in WEAPONS) if (WEAPONS[k].name === name) return WEAPONS[k].icon;
  const n = String(name).toLowerCase();
  if (n.includes('grenade')) return 'grenade';
  if (n.includes('mine')) return 'mine';
  if (n.includes('artillery') || n.includes('barrage')) return 'orbital';
  if (n.includes('burn')) return 'plasma';
  if (n.includes('blade') || n.includes('dash') || n.includes('slam')) return 'blade';
  if (n.includes('orbital')) return 'orbital';
  if (n.includes('cannon')) return 'cannon';
  if (n.includes('ram') || n.includes('skimmer') || n.includes('bastion') || n.includes('warden') || n.includes('repeater') && n.includes('post')) return 'vehicle';
  if (n.includes('barrel') || n.includes('wreck') || n.includes('explosion')) return 'blast';
  if (n.includes('fall')) return 'fall';
  return 'rifle';
}

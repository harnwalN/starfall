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
  TROOPER: { primaries: ['carbine', 'burst', 'scatter'], sidearms: ['pistol', 'autopistol'], botWeights: [0.5, 0.3, 0.2] },
  HEAVY: { primaries: ['rotary', 'charge', 'rocket'], sidearms: ['autopistol', 'pistol'], botWeights: [0.55, 0.2, 0.25] },
  SCOUT: { primaries: ['dmr', 'sniper', 'smg'], sidearms: ['pistol', 'autopistol'], botWeights: [0.45, 0.35, 0.2] },
};

export function defaultLoadout(classKey) {
  const L = LOADOUTS[classKey] || LOADOUTS.TROOPER;
  return { primary: L.primaries[0], sidearm: L.sidearms[0] };
}
/** Validated loadout for a class (falls back to defaults for unknown keys). */
export function sanitizeLoadout(classKey, lo) {
  const L = LOADOUTS[classKey] || LOADOUTS.TROOPER;
  const d = defaultLoadout(classKey);
  return {
    primary: lo && L.primaries.includes(lo.primary) ? lo.primary : d.primary,
    sidearm: lo && L.sidearms.includes(lo.sidearm) ? lo.sidearm : d.sidearm,
  };
}
export function botLoadout(classKey, rnd = Math.random) {
  const L = LOADOUTS[classKey] || LOADOUTS.TROOPER;
  let r = rnd(), i = 0;
  for (; i < L.primaries.length - 1; i++) { r -= L.botWeights[i]; if (r < 0) break; }
  return { primary: L.primaries[i], sidearm: L.sidearms[rnd() < 0.7 ? 0 : 1] };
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
  if (n.includes('blade') || n.includes('dash') || n.includes('slam')) return 'blade';
  if (n.includes('orbital')) return 'orbital';
  if (n.includes('cannon')) return 'cannon';
  if (n.includes('ram') || n.includes('skimmer') || n.includes('bastion') || n.includes('warden') || n.includes('repeater') && n.includes('post')) return 'vehicle';
  if (n.includes('barrel') || n.includes('wreck') || n.includes('explosion')) return 'blast';
  if (n.includes('fall')) return 'fall';
  return 'rifle';
}

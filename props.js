// STARFALL: GROUND ASSAULT — battlefield props: destructible light cover crates, explosive fuel barrels, supply crates
// (hold X: refill cells / grenades / heat + small heal) and dropped weapons (X: take for one life).
// Layout (positions + colliders) comes from GroundLayout.props (deterministic). Destruction is host-authoritative:
// a guest forwards damage ('propHit' -> 'g_prop'), the host destroys and broadcasts ('propDestroyed' -> 'g_propx',
// plus the destroyed list in g_snap), so colliders stay consistent on both peers.
import * as THREE from 'three';
import { WEAPONS } from './weapons.js';

const HP = { crate: 90, barrel: 30, supply: Infinity, panel: 120 };
const BARREL = { r: 6.5, dmg: 130, chain: 0.18 };
const SUPPLY_CD = 14;
const PICK_LIFE = 25, PICK_MAX = 16;
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3(), _e = new THREE.Euler();
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);

export class Props {
  constructor(world, battle) {
    this.world = world; this.battle = battle;
    this.items = ((world.layout && world.layout.props) || []).map((p) => Object.assign(p, { hp: HP[p.kind] ?? 50, alive: true }));
    this.byKind = { crate: [], barrel: [], supply: [], panel: [] };
    for (const p of this.items) { p.idx = this.byKind[p.kind].length; this.byKind[p.kind].push(p); }
    this.pending = [];     // chained barrel explosions
    this.pickups = [];
    this._pickSeq = 1;
    this.time = 0;
    this.supplyCd = 0;
    if (world.scene) this._buildMeshes();
  }

  _buildMeshes() {
    const W = this.world, sc = W.scene;
    const tex = W.tex || {};
    const mk = (geo, mat, n, shadow = true) => {
      const m = new THREE.InstancedMesh(geo, mat, Math.max(1, n));
      m.castShadow = shadow; m.receiveShadow = shadow; m.count = n; sc.add(m); return m;
    };
    this.mCrate = mk(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0x8a7a52, map: tex.crate || null, roughness: 0.8, metalness: 0.15 }), this.byKind.crate.length);
    this.mBarrel = mk(new THREE.CylinderGeometry(0.5, 0.5, 1, 12), new THREE.MeshStandardMaterial({ color: 0xb8361e, roughness: 0.55, metalness: 0.4 }), this.byKind.barrel.length);
    this.mBand = mk(new THREE.CylinderGeometry(0.52, 0.52, 0.12, 12, 1, true), new THREE.MeshBasicMaterial({ color: 0xffb347, toneMapped: false }), this.byKind.barrel.length, false);
    this.mSupply = mk(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0x4c5a4a, map: tex.crate || null, roughness: 0.7, metalness: 0.3 }), this.byKind.supply.length);
    this.mSupplyGlow = mk(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0x8dffb0, toneMapped: false, transparent: true, opacity: 0.9 }), this.byKind.supply.length, false);
    // building panels: boarded windows, breakable doors, plywood partitions
    this.mPanel = mk(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0x8a6440, map: tex.crate || null, roughness: 0.9, metalness: 0.05 }), this.byKind.panel.length);
    for (const p of this.items) this._setMatrix(p);
    for (const m of [this.mCrate, this.mBarrel, this.mBand, this.mSupply, this.mSupplyGlow, this.mPanel]) m.instanceMatrix.needsUpdate = true;
    // pickups: weapon silhouette + ground ring
    this.mPick = mk(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0x3a3d34, roughness: 0.5, metalness: 0.6 }), PICK_MAX, false);
    this.mPickRing = mk(new THREE.RingGeometry(0.55, 0.68, 24).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffd257, transparent: true, opacity: 0.8, toneMapped: false, side: THREE.DoubleSide, depthWrite: false }), PICK_MAX, false);
    this.mPick.count = 0; this.mPickRing.count = 0;
    this.mPick.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.mPickRing.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mPick.frustumCulled = false; this.mPickRing.frustumCulled = false;
  }
  _setMatrix(p) {
    if (!this.mCrate) return;
    const y = p.y;
    if (p.kind === 'panel') {
      if (!p.alive) { this.mPanel.setMatrixAt(p.idx, ZERO); return; }
      _q.identity();
      this.mPanel.setMatrixAt(p.idx, _m.compose(_p.set(p.x, y + p.sy / 2, p.z), _q, _s.set(p.sx, p.sy, p.sz)));
    } else if (p.kind === 'crate') {
      if (!p.alive) { this.mCrate.setMatrixAt(p.idx, ZERO); return; }
      _e.set(0, (p.id * 1.7) % 0.3, 0); _q.setFromEuler(_e);
      this.mCrate.setMatrixAt(p.idx, _m.compose(_p.set(p.x, y + p.sy / 2, p.z), _q, _s.set(p.sx, p.sy, p.sz)));
    } else if (p.kind === 'barrel') {
      if (!p.alive) { this.mBarrel.setMatrixAt(p.idx, ZERO); this.mBand.setMatrixAt(p.idx, ZERO); return; }
      _q.identity();
      this.mBarrel.setMatrixAt(p.idx, _m.compose(_p.set(p.x, y + p.sy / 2, p.z), _q, _s.set(p.sx, p.sy, p.sz)));
      this.mBand.setMatrixAt(p.idx, _m.compose(_p.set(p.x, y + p.sy * 0.72, p.z), _q, _s.set(p.sx, 1, p.sz)));
    } else {
      _q.identity();
      this.mSupply.setMatrixAt(p.idx, _m.compose(_p.set(p.x, y + p.sy / 2, p.z), _q, _s.set(p.sx, p.sy, p.sz)));
      this.mSupplyGlow.setMatrixAt(p.idx, _m.compose(_p.set(p.x, y + p.sy + 0.02, p.z), _q, _s.set(p.sx * 0.7, 0.04, p.sz * 0.5)));
    }
  }

  // ----------------------------------------------------------------------------------------------- hit tests
  /** Segment vs alive crate/barrel AABBs (slightly inflated). Returns {prop, s} or null. */
  segHit(p0x, p0y, p0z, dx, dy, dz) {
    let best = null, bs = 2;
    const len = Math.hypot(dx, dy, dz);
    for (const p of this.items) {
      if (!p.alive || p.kind === 'supply') continue;
      const c = p.collider;
      const mx = p0x + dx * 0.5 - p.x, mz = p0z + dz * 0.5 - p.z, br = len * 0.5 + 2;
      if (mx * mx + mz * mz > br * br) continue;
      let t0 = 0, t1 = 1, ok = true;
      const slab = (o, d, lo, hi) => {
        if (Math.abs(d) < 1e-9) { if (o < lo || o > hi) ok = false; return; }
        let a = (lo - o) / d, b = (hi - o) / d;
        if (a > b) { const t = a; a = b; b = t; }
        if (a > t0) t0 = a; if (b < t1) t1 = b;
        if (t0 > t1) ok = false;
      };
      const e = 0.03;
      slab(p0x, dx, c.min.x - e, c.max.x + e); if (!ok) continue;
      slab(p0y, dy, c.min.y - e, c.max.y + e); if (!ok) continue;
      slab(p0z, dz, c.min.z - e, c.max.z + e); if (!ok) continue;
      if (t0 < bs) { bs = t0; best = p; }
    }
    if (!best) return null;
    const r = this._res || (this._res = { prop: null, s: 0 });
    r.prop = best; r.s = bs;
    return r;
  }

  // ----------------------------------------------------------------------------------------------- damage
  damage(p, dmg, attacker, explosive) {
    if (!p || !p.alive || p.kind === 'supply' || !(dmg > 0)) return;
    const d = dmg * (p.kind === 'crate' || p.kind === 'panel' ? (explosive ? 2.2 : 0.6) : 1);
    if (this.battle.authority) this.applyDamage(p, d, attacker ? attacker.id : null);
    else this.battle._emit('propHit', { id: p.id, dmg: Math.round(d * 10) / 10, att: attacker ? attacker.id : null });
  }
  applyNetDamage(m) { const p = this.items[m && m.id]; if (p && this.battle.authority) this.applyDamage(p, +m.dmg || 0, m.att ?? null); }
  applyDamage(p, d, attId) {
    if (!p.alive) return;
    p.hp -= d;
    if (attId != null) p.lastAtt = attId;
    if (p.hp <= 0) this.destroy(p, attId, true);
  }
  blast(pos, r, dmg, attacker) {
    for (const p of this.items) {
      if (!p.alive || p.kind === 'supply') continue;
      const d = Math.hypot(p.x - pos.x, p.y + p.sy / 2 - pos.y, p.z - pos.z);
      if (d > r + 0.5 || d < 0.05) continue;
      this.damage(p, dmg * Math.max(0.2, 1 - d / (r + 0.5)), attacker, true);
    }
  }
  /** auth = this peer (host/solo) decided it: chain blast damage + network broadcast. */
  destroy(p, attId, auth) {
    if (!p.alive) return;
    p.alive = false; p.hp = 0;
    if (this.world.disableCollider) this.world.disableCollider(p.collider);
    this._setMatrix(p);
    if (this.mCrate) for (const m of [this.mCrate, this.mBarrel, this.mBand, this.mPanel]) m.instanceMatrix.needsUpdate = true;
    const W = this.world;
    const pos = new THREE.Vector3(p.x, p.y + p.sy * 0.5, p.z);
    if (p.kind === 'barrel') {
      if (W.spawnExplosion) try { W.spawnExplosion(pos.clone(), 1.7); } catch (e) { /* ignore */ }
      this.battle._emit('explosion', { pos: pos.clone(), big: true, barrel: true });
      if (auth) this.pending.push({ t: BARREL.chain, pos, attId });
    } else if (W._spawnDebris) {
      try { W._spawnDebris(pos, 14, 7, 0.22, p.kind === 'panel' ? 0x8a6440 : 0x8a7a52, 3); } catch (e) { /* ignore */ }
      this.battle._emit('propBreak', { pos: pos.clone() });
    }
    if (auth) this.battle._emit('propDestroyed', { id: p.id, att: attId ?? null, kind: p.kind });
  }
  destroyedIds() { const out = []; for (const p of this.items) if (!p.alive) out.push(p.id); return out; }
  applyDestroyed(ids) { for (const id of ids || []) { const p = this.items[id]; if (p && p.alive) this.destroy(p, null, false); } }
  applyNetDestroy(m) { const p = this.items[m && m.id]; if (p && p.alive) this.destroy(p, m.att ?? null, false); }

  // ----------------------------------------------------------------------------------------------- supply
  /** Supply crate within reach of pos, or null. */
  nearSupply(pos, r = 2.6) {
    for (const p of this.byKind.supply) if (Math.hypot(p.x - pos.x, p.z - pos.z) < r && Math.abs(p.y - pos.y) < 2.5) return p;
    return null;
  }
  /** Local soldier uses a supply crate. Returns false while on cooldown. */
  resupply(s) {
    if (this.time < this.supplyCd || !s || !s.alive) return false;
    this.supplyCd = this.time + SUPPLY_CD;
    if (s.resupply) s.resupply();
    if (!s.spec.noRegen) s.hp = Math.min(s.spec.hp, s.hp + 35);
    return true;
  }
  supplyReady() { return this.time >= this.supplyCd; }
  supplyCooldown() { return Math.max(0, this.supplyCd - this.time); }

  // ----------------------------------------------------------------------------------------------- pickups
  dropWeapon(s) {
    if (!s || s.classKey === 'HERO' || !s.position) return;
    const key = s.slots ? s.slots[0] && s.slots[0].key : s.weaponKey;
    if (!key || !WEAPONS[key] || WEAPONS[key].power || WEAPONS[key].gadget || Math.random() > 0.85) return;
    if (this.pickups.length >= PICK_MAX) this.pickups.shift();
    this.pickups.push({ id: this._pickSeq++, key, victimId: s.id, pos: new THREE.Vector3(s.position.x, s.position.y, s.position.z), t: PICK_LIFE, spin: Math.random() * 6 });
  }
  nearestPickup(pos, maxD = 2.2) {
    let best = null, bd = maxD;
    for (const k of this.pickups) {
      const d = Math.hypot(k.pos.x - pos.x, k.pos.z - pos.z);
      if (d < bd && Math.abs(k.pos.y - pos.y) < 2) { bd = d; best = k; }
    }
    return best;
  }
  take(pk, s) {
    const i = this.pickups.indexOf(pk);
    if (i < 0) return false;
    this.pickups.splice(i, 1);
    if (s && s.takeWeapon) s.takeWeapon(pk.key);
    this.battle._emit('pickTaken', { vid: pk.victimId, p: [Math.round(pk.pos.x * 10) / 10, Math.round(pk.pos.z * 10) / 10], key: pk.key });
    return true;
  }
  removeNet(m) {
    let best = -1, bd = 4;
    this.pickups.forEach((k, i) => {
      if (k.victimId !== m.vid) return;
      const d = Math.hypot(k.pos.x - m.p[0], k.pos.z - m.p[1]);
      if (d < bd) { bd = d; best = i; }
    });
    if (best >= 0) this.pickups.splice(best, 1);
  }

  // ----------------------------------------------------------------------------------------------- frame
  update(dt) {
    this.time += dt;
    const B = this.battle;
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const e = this.pending[i];
      e.t -= dt;
      if (e.t > 0) continue;
      this.pending.splice(i, 1);
      const att = e.attId != null ? B._findSoldier(e.attId) : null;
      B._blast(e.pos, BARREL.r, BARREL.dmg, att, null, 'Fuel Barrel', { kb: 14, vehMul: 1.5, selfMul: 1 });
    }
    for (let i = this.pickups.length - 1; i >= 0; i--) { this.pickups[i].t -= dt; if (this.pickups[i].t <= 0) this.pickups.splice(i, 1); }
    if (this.mPick) {
      let n = 0;
      for (const k of this.pickups) {
        k.spin += dt * 1.6;
        const def = WEAPONS[k.key];
        const len = def.pose === 'pistol' ? 0.35 : def.key === 'rocket' ? 1.1 : def.pose === 'long' ? 1.25 : def.power ? 1.2 : 0.85;
        const g = this.world.groundY ? this.world.groundY(k.pos.x, k.pos.z, k.pos.y + 0.6) : k.pos.y;
        _e.set(0.15, k.spin, 0); _q.setFromEuler(_e);
        const fade = Math.min(1, k.t / 3);
        this.mPick.setMatrixAt(n, _m.compose(_p.set(k.pos.x, g + 0.45 + Math.sin(k.spin * 2) * 0.06, k.pos.z), _q, _s.set(0.12 * fade, (def.key === 'rocket' ? 0.18 : 0.14) * fade, len * fade)));
        _q.identity();
        const rk = k.power ? 2.2 + 0.3 * Math.sin(k.spin * 3) : 1;
        this.mPickRing.setMatrixAt(n, _m.compose(_p.set(k.pos.x, g + 0.05, k.pos.z), _q, _s.set(fade * rk, 1, fade * rk)));
        n++;
      }
      this.mPick.count = n; this.mPickRing.count = n;
      this.mPick.instanceMatrix.needsUpdate = true; this.mPickRing.instanceMatrix.needsUpdate = true;
      this.mSupplyGlow.material.opacity = 0.55 + 0.35 * Math.sin(this.time * 3);
    }
  }

  dispose() {
    if (!this.world.scene) return;
    for (const m of [this.mCrate, this.mBarrel, this.mBand, this.mSupply, this.mSupplyGlow, this.mPick, this.mPickRing, this.mPanel]) if (m) this.world.scene.remove(m);
  }
}

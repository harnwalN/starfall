// gadgets.js — STARFALL: GROUND ASSAULT v3 gadgets + teamwork: Bulwark barriers (Trooper), Arc tripmines (throwable
// option), the ion-lance / grapple entry points, and ally revives. Original designs only.
// Networking: barriers / mines are spawned on every peer from events ('barrier' -> g_gadget, 'mine' -> g_mine);
// mine triggers + blast damage are host-authoritative ('mineBoom' -> g_mineboom); revives are host-authoritative
// ('reviveReq' -> g_revive guest->host, 'reviveRemote' -> g_revived host->guest).
import * as THREE from 'three';
import { GADGETS, THROWABLES, WEAPONS } from './weapons.js';

const TEAM_COLOR = { blue: 0x44ccff, red: 0xff5533 };
export const REVIVE = { WINDOW: 5, HOLD: 1.2, RANGE: 2.3, SCORE: 75, HP: 0.4 };
const MINE = THROWABLES.mine;
const MAX_BARRIERS = 12, MAX_MINES = 40;
const _v = new THREE.Vector3(), _d = new THREE.Vector3(), _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _e = new THREE.Euler();
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
const r2 = (x) => Math.round(x * 100) / 100;

export class Gadgets {
  constructor(battle) {
    this.b = battle; this.world = battle.world;
    this.barriers = []; this.mines = [];
    this._seq = 1; this.time = 0;
    if (this.world.scene) this._buildMeshes();
  }

  _buildMeshes() {
    const sc = this.world.scene;
    this.barrierMeshes = [];
    const G = GADGETS.barrier;
    const geo = new THREE.PlaneGeometry(G.w, G.h, 1, 1).translate(0, G.h / 2, 0);
    const edge = new THREE.BoxGeometry(G.w, 0.08, 0.08).translate(0, 0.04, 0);
    for (let i = 0; i < MAX_BARRIERS; i++) {
      const g = new THREE.Group();
      const mat = new THREE.MeshBasicMaterial({ color: 0x44ccff, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
      const em = new THREE.MeshBasicMaterial({ color: 0x44ccff, toneMapped: false });
      g.add(new THREE.Mesh(geo, mat), new THREE.Mesh(edge, em));
      const top = new THREE.Mesh(edge, em); top.position.y = G.h - 0.08; g.add(top);
      g.visible = false; g.renderOrder = 6; sc.add(g);
      this.barrierMeshes.push({ g, mat, em });
    }
    this.mineBody = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.16, 0.2, 0.09, 10), new THREE.MeshStandardMaterial({ color: 0x2a2d31, metalness: 0.6, roughness: 0.4 }), MAX_MINES);
    this.mineGlow = new THREE.InstancedMesh(new THREE.SphereGeometry(0.05, 6, 4), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }), MAX_MINES);
    for (const m of [this.mineBody, this.mineGlow]) { m.count = 0; m.frustumCulled = false; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); sc.add(m); }
    this.mineGlow.setColorAt(0, new THREE.Color(1, 1, 1));
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_MINES * 6), 3).setUsage(THREE.DynamicDrawUsage));
    lg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(MAX_MINES * 6), 3).setUsage(THREE.DynamicDrawUsage));
    this.lasers = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
    this.lasers.frustumCulled = false; sc.add(this.lasers);
  }

  // ------------------------------------------------------------------------------------------------ barriers
  /** Trooper gadget: hard-light wall 1.7 m in front of the soldier, facing where they look. Returns the barrier. */
  deployBarrier(s) {
    const fx = -Math.sin(s.yaw), fz = -Math.cos(s.yaw);
    const p = new THREE.Vector3(s.position.x + fx * 1.7, s.position.y, s.position.z + fz * 1.7);
    const w = this.world;
    if (w.raycast) { // don't put it inside a wall: pull back to the obstacle
      _v.set(s.position.x, s.position.y + 1.0, s.position.z); _d.set(fx, 0, fz);
      const hit = w.raycast(_v, _d, 1.9);
      if (hit && !hit.hitTerrain) { p.x = s.position.x + fx * Math.max(0.6, hit.dist - 0.25); p.z = s.position.z + fz * Math.max(0.6, hit.dist - 0.25); }
    }
    if (w.groundY) { const g = w.groundY(p.x, p.z, s.position.y + 0.6); if (Number.isFinite(g)) p.y = g; }
    const id = s.id + ':b' + (this._seq++);
    const bar = this.spawnBarrier({ id, p: [r2(p.x), r2(p.y), r2(p.z)], y: Math.round(s.yaw * 1000) / 1000, team: s.team, owner: s.id });
    this.b._emit('barrier', { id, p: bar.pos.toArray().map(r2), y: bar.yaw, team: s.team, owner: s.id, local: s === this.b.local });
    return bar;
  }
  spawnBarrier(d) {
    if (this.barriers.some((x) => x.id === d.id)) return this.barriers.find((x) => x.id === d.id);
    const G = GADGETS.barrier;
    // one barrier per owner
    for (const x of this.barriers) if (x.owner === d.owner) x.t = 0;
    const bar = { id: d.id, owner: d.owner, team: d.team, pos: new THREE.Vector3(d.p[0], d.p[1], d.p[2]), yaw: d.y || 0, w: G.w, h: G.h, hp: G.hp, t: G.dur, flash: 0 };
    bar.nx = -Math.sin(bar.yaw); bar.nz = -Math.cos(bar.yaw);
    this.barriers.push(bar);
    if (this.barriers.length > MAX_BARRIERS) this.barriers.shift();
    return bar;
  }
  /** Segment (p0 + d*s, s in [0,1]) vs barrier panels. Returns {bar, s} or null. */
  segHit(p0x, p0y, p0z, dx, dy, dz) {
    let best = null, bs = 2;
    for (const bar of this.barriers) {
      if (bar.t <= 0) continue;
      const den = dx * bar.nx + dz * bar.nz;
      if (Math.abs(den) < 1e-7) continue;
      const s = ((bar.pos.x - p0x) * bar.nx + (bar.pos.z - p0z) * bar.nz) / den;
      if (s < 0 || s > 1 || s >= bs) continue;
      const hx = p0x + dx * s - bar.pos.x, hy = p0y + dy * s - bar.pos.y, hz = p0z + dz * s - bar.pos.z;
      const lat = hx * -bar.nz + hz * bar.nx;
      if (Math.abs(lat) > bar.w / 2 || hy < 0 || hy > bar.h) continue;
      bs = s; best = bar;
    }
    if (!best) return null;
    const r = this._res || (this._res = { bar: null, s: 0 });
    r.bar = best; r.s = bs;
    return r;
  }
  damageBarrier(bar, dmg) { bar.hp -= dmg; bar.flash = 1; if (bar.hp <= 0) bar.t = 0; }

  // ------------------------------------------------------------------------------------------------ mines
  /** Throw an Arc tripmine (short lob). damaging = this peer decides triggers/blasts (host / solo). */
  throwMine(s, origin, vel, id = null, damaging = this.b.authority) {
    id = id || (s.id + ':m' + (this._seq++));
    if (this.mines.some((m) => m.id === id)) return null;
    // max 2 live mines per owner: the oldest fizzles
    const mine = this.mines.filter((m) => m.owner === s.id);
    if (mine.length >= 2) this._remove(mine[0]);
    const m = { id, owner: s.id, ownerRef: s, team: s.team, pos: origin.clone(), vel: vel.clone(), stuck: false, armT: MINE.arm, life: MINE.life, damaging, nx: 0, ny: 1, nz: 0 };
    this.mines.push(m);
    if (this.mines.length > MAX_MINES) this._remove(this.mines[0]);
    return m;
  }
  _remove(m) { const i = this.mines.indexOf(m); if (i >= 0) this.mines.splice(i, 1); }
  explodeMine(m, auth) {
    this._remove(m);
    const W = this.world;
    if (W.spawnExplosion) try { W.spawnExplosion(m.pos.clone(), 1.25); } catch (_) { /* ignore */ }
    this.b._emit('explosion', { pos: m.pos.clone(), team: m.team });
    if (!auth) return;
    const owner = this.b._findSoldier(m.owner) || m.ownerRef || null;
    this.b._blast(m.pos, MINE.r, MINE.dmg, owner, m.team, 'Arc Tripmine', { kb: 9, vehMul: 1.4 });
    this.b._emit('mineBoom', { id: m.id });
  }
  applyBoom(id) { const m = this.mines.find((x) => x.id === id); if (m) this.explodeMine(m, false); }

  // ------------------------------------------------------------------------------------------------ frame
  update(dt) {
    this.time += dt;
    const B = this.b, W = this.world;
    for (let i = this.barriers.length - 1; i >= 0; i--) {
      const bar = this.barriers[i];
      bar.t -= dt; bar.flash = Math.max(0, bar.flash - dt * 4);
      if (bar.t <= 0 && bar.t < -0.4) this.barriers.splice(i, 1);
    }
    for (let i = this.mines.length - 1; i >= 0; i--) {
      const m = this.mines[i];
      m.life -= dt;
      if (m.life <= 0) { this.mines.splice(i, 1); continue; }
      if (!m.stuck) {
        m.vel.y -= 16 * dt;
        const sp = m.vel.length(), step = sp * dt;
        if (step > 1e-5) {
          _d.copy(m.vel).divideScalar(sp);
          const hit = W.raycast ? W.raycast(m.pos, _d, step + 0.08) : null;
          if (hit) {
            m.pos.copy(hit.point).addScaledVector(hit.normal || _d.set(0, 1, 0), 0.05);
            m.stuck = true; m.vel.set(0, 0, 0);
            if (hit.normal) { m.nx = hit.normal.x; m.ny = hit.normal.y; m.nz = hit.normal.z; }
          } else m.pos.addScaledVector(m.vel, dt);
        }
        const g = W.heightAt ? W.heightAt(m.pos.x, m.pos.z) : -1e9;
        if (m.pos.y < g + 0.05) { m.pos.y = g + 0.05; m.stuck = true; m.vel.set(0, 0, 0); m.nx = 0; m.ny = 1; m.nz = 0; }
        continue;
      }
      if (m.armT > 0) { m.armT -= dt; continue; }
      if (!m.damaging) continue;
      // trigger: an enemy crossing the laser (within trig radius, line of sight)
      for (const s of B._all) {
        if (!s.alive || s.team === m.team || s._vehHidden) continue;
        const dx = s.position.x - m.pos.x, dz = s.position.z - m.pos.z, dy = s.position.y + 0.6 - m.pos.y;
        if (dx * dx + dz * dz > MINE.trig * MINE.trig || Math.abs(dy) > 1.8) continue;
        _v.set(m.pos.x + m.nx * 0.15, m.pos.y + m.ny * 0.15, m.pos.z + m.nz * 0.15);
        _d.set(s.position.x, s.position.y + 0.9, s.position.z);
        if (W.lineOfSight && !W.lineOfSight(_v, _d)) continue;
        this.explodeMine(m, true);
        break;
      }
    }
    this._updateMeshes();
  }
  _updateMeshes() {
    if (!this.barrierMeshes) return;
    const myTeam = this.b.local ? this.b.local.team : 'blue';
    this.barrierMeshes.forEach((bm, i) => {
      const bar = this.barriers[i];
      if (!bar || bar.t <= -0.4) { bm.g.visible = false; return; }
      bm.g.visible = true;
      bm.g.position.copy(bar.pos); bm.g.rotation.y = bar.yaw;
      const col = TEAM_COLOR[bar.team] || 0xffffff;
      bm.mat.color.setHex(col); bm.em.color.setHex(col);
      const fade = bar.t <= 0 ? Math.max(0, 1 + bar.t / 0.4) : Math.min(1, bar.t / 1.0);
      const hpK = 0.6 + 0.4 * Math.max(0, bar.hp) / GADGETS.barrier.hp;
      bm.mat.opacity = (0.16 + 0.22 * hpK + 0.35 * bar.flash) * fade * (0.9 + 0.1 * Math.sin(this.time * 9 + i));
      bm.g.scale.set(1, fade < 1 && bar.t > 0 ? 1 : Math.max(0.05, fade), 1);
    });
    let n = 0;
    const pos = this.lasers.geometry.attributes.position.array, colA = this.lasers.geometry.attributes.color.array;
    const c = new THREE.Color();
    for (const m of this.mines) {
      if (n >= MAX_MINES) break;
      _q.setFromUnitVectors(_s.set(0, 1, 0), _v.set(m.nx, m.ny, m.nz));
      this.mineBody.setMatrixAt(n, _m.compose(m.pos, _q, _s.set(1, 1, 1)));
      const blink = m.armT > 0 ? (Math.sin(this.time * 20) > 0 ? 1 : 0.2) : 0.6 + 0.4 * Math.sin(this.time * 4);
      _v.set(m.pos.x + m.nx * 0.06, m.pos.y + m.ny * 0.06, m.pos.z + m.nz * 0.06);
      this.mineGlow.setMatrixAt(n, _m.compose(_v, _q, _s.set(blink, blink, blink)));
      c.setHex(TEAM_COLOR[m.team] || 0xffffff);
      this.mineGlow.setColorAt(n, c);
      // laser: short beam along the surface normal (enemies can spot it)
      const L = m.armT > 0 ? 0 : (m.team === myTeam ? 0.6 : 1.2);
      pos.set([_v.x, _v.y, _v.z, _v.x + m.nx * L, _v.y + m.ny * L, _v.z + m.nz * L], n * 6);
      colA.set([c.r, c.g, c.b, c.r * 0.3, c.g * 0.3, c.b * 0.3], n * 6);
      n++;
    }
    this.mineBody.count = n; this.mineGlow.count = n;
    this.mineBody.instanceMatrix.needsUpdate = true; this.mineGlow.instanceMatrix.needsUpdate = true;
    if (this.mineGlow.instanceColor) this.mineGlow.instanceColor.needsUpdate = true;
    this.lasers.geometry.setDrawRange(0, n * 2);
    this.lasers.geometry.attributes.position.needsUpdate = true; this.lasers.geometry.attributes.color.needsUpdate = true;
  }
  dispose() {
    if (!this.world.scene) return;
    for (const bm of this.barrierMeshes || []) this.world.scene.remove(bm.g);
    for (const m of [this.mineBody, this.mineGlow, this.lasers]) if (m) this.world.scene.remove(m);
  }
}

// ------------------------------------------------------------------------------------------------ Battle mixin
export const gadgetMethods = {
  /** Use the soldier's class gadget. rayO/rayD = crosshair ray (players) or aim point (bots: aimPoint). */
  useGadget(s, rayO, rayD, aimPoint = null) {
    if (!s || !s.alive || s.vehicle || s.spec.hero || s.gadgetCd > 0) return false;
    const key = s.gadgetKey, G = GADGETS[key];
    if (!G) return false;
    let ok = false;
    if (key === 'barrier') { ok = !!this.gadgets.deployBarrier(s); }
    else if (key === 'ion') {
      if (s._roll || s._ladder || s._grapple) return false;
      const mz = s.muzzlePosition(new THREE.Vector3());
      const dir = new THREE.Vector3();
      let tgt = aimPoint;
      if (!tgt && rayO && rayD) {
        const d = _d.copy(rayD).normalize();
        const hit = this.world.raycast(rayO, d, 170);
        tgt = new THREE.Vector3().copy(rayO).addScaledVector(d, hit ? hit.dist : 170);
      }
      if (tgt) dir.copy(tgt).sub(mz).normalize(); else s.aimDirection(dir);
      this._fireWeapon(s, WEAPONS.ion, mz, dir, 'auth', 1, s === this.local);
      ok = true;
    } else if (key === 'grapple') {
      let hit = null;
      if (aimPoint) hit = { point: aimPoint.clone(), normal: new THREE.Vector3(0, 1, 0), dist: aimPoint.distanceTo(s.position) };
      else if (rayO && rayD) hit = this.world.raycast(rayO, _d.copy(rayD).normalize(), G.range + 6);
      if (hit && hit.point.distanceTo(s.position) <= G.range && hit.point.y > s.position.y - 1) ok = s.startGrapple(hit.point, hit.normal);
      else if (s === this.local) this._emit('gadgetFail', { reason: 'NO GRAPPLE POINT IN RANGE' });
    }
    if (ok) { s.gadgetCd = G.cd; this._emit('gadget', { k: key, id: s.id, local: s === this.local, pos: s.position.clone() }); }
    return ok;
  },
  /** Throwable (G): thermal grenade or Arc tripmine depending on the loadout. Returns true if thrown. */
  throwMineFrom(s, dirV) {
    if (!s || !s.alive || s.grenades <= 0) return false;
    s.grenades--;
    const d = dirV.clone().normalize();
    const origin = s.eyePosition(new THREE.Vector3()).addScaledVector(d, 0.5);
    const vel = d.clone().multiplyScalar(9); vel.y += 2.5;
    vel.addScaledVector(s.velocity, 0.4);
    const m = this.gadgets.throwMine(s, origin, vel);
    if (m) this._emit('mine', { id: m.id, o: origin.toArray().map(r2), v: vel.toArray().map(r2), team: s.team, owner: s.id, local: s === this.local });
    return !!m;
  },
  showRemoteMine(d) {
    const s = this._findSoldier(d.owner) || { id: d.owner, team: d.team, position: new THREE.Vector3() };
    this.gadgets.throwMine(s, new THREE.Vector3(...d.o), new THREE.Vector3(...d.v), d.id, this.authority);
  },
  showRemoteBarrier(d) { this.gadgets.spawnBarrier(d); },

  // ---------------------------------------------------------------------------------------------- revive
  _markDowned(v) {
    v._downT = this.time;
    v._revivable = !v.spec.hero && !(v.anim && v.anim.fling) && !v._noRevive;
    v._noRevive = false;
  },
  canRevive(v) { return !!v && !v.alive && !!v._revivable && this.time - (v._downT ?? -99) < REVIVE.WINDOW; },
  reviveLeft(v) { return this.canRevive(v) ? REVIVE.WINDOW - (this.time - v._downT) : 0; },
  /** Nearest revivable ally of s within reach (for the X prompt). */
  reviveTargetFor(s, range = REVIVE.RANGE) {
    if (!s || !s.alive || s.spec.hero || s.vehicle) return null;
    let best = null, bd = range;
    for (const o of (this._teamLists && this._teamLists[s.team]) || []) {
      if (o === s || !this.canRevive(o)) continue;
      const d = Math.hypot(o.position.x - s.position.x, o.position.z - s.position.z);
      if (d < bd && Math.abs(o.position.y - s.position.y) < 1.6) { bd = d; best = o; }
    }
    return best;
  },
  downedAllies(team) { return ((this._teamLists && this._teamLists[team]) || []).filter((o) => this.canRevive(o)); },
  /** Reviver finished the hold on victim. Host decides; guests ask the host. */
  requestRevive(reviver, victim) {
    if (!this.canRevive(victim)) return false;
    if (this.authority) return this.performRevive(reviver, victim);
    this._emit('reviveReq', { victimId: victim.id, byId: reviver.id });
    victim._revivable = false; // don't double-request
    return true;
  },
  performRevive(reviver, victim) {
    if (!this.authority || !this.canRevive(victim)) return false;
    victim._revivable = false;
    const kind = this._kind(victim);
    if (kind === 'bot') {
      victim.revive(REVIVE.HP);
      victim._lastDmgT = this.time; this._lastHp.set(victim, victim.hp);
      const br = victim._botRef.brain;
      br.respawnT = 0; br.mode = 'move'; br.route = null; br.hold = null; br.reviving = null;
    } else if (kind === 'local') {
      victim.revive(REVIVE.HP);
      victim._lastDmgT = this.time; this._lastHp.set(victim, victim.hp);
      this._localWasAlive = true;
      this._emit('revived', { local: true, by: reviver ? reviver.name : '' });
    } else {
      this._emit('reviveRemote', { victimId: victim.id, byId: reviver ? reviver.id : null });
    }
    if (Number.isFinite(this.tickets[victim.team])) this.tickets[victim.team] += 1;
    if (reviver) {
      this._stat(reviver, !!reviver._botRef).score += REVIVE.SCORE;
      if (reviver === this.local) { this.score += REVIVE.SCORE; this._emit('score', { pts: REVIVE.SCORE, label: 'REVIVE' }); if (this._addHeroPoints) this._addHeroPoints(REVIVE.SCORE); }
    }
    this.killFeed.push({ killer: reviver ? reviver.name : '', victim: victim.name, killerTeam: reviver ? reviver.team : victim.team, victimTeam: victim.team,
      weapon: 'REVIVE', time: this.time, head: false, killerId: reviver ? reviver.id : null, victimId: victim.id, seq: this._feedSeq++, revive: true });
    this._emit('reviveDone', { victim, reviver });
    return true;
  },
  /** Guest: the host says our own soldier was revived. */
  applyRevived(byName) {
    const s = this.local;
    if (!s || s.alive) return;
    s.revive(REVIVE.HP);
    s._lastDmgT = this.time; this._lastHp.set(s, s.hp);
    this._localWasAlive = true;
    this._emit('revived', { local: true, by: byName || '' });
  },
};

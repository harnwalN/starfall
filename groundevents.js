// groundevents.js — STARFALL: GROUND ASSAULT v3 dynamic battlefield events (host-authoritative, announced):
//   drop       supply pod lands with a power weapon (Tempest Arc Lance) both teams race for
//   artillery  telegraphed barrage zone over the busiest point (5 s warning, 8 s of shells)
//   sandstorm  60 s of thick dust: short sight lines, muffled audio, bots see less and aim worse
//   overload   one point counts double for 60 s (capture speed, ticket bleed, capture score)
// State travels in the host snapshot ('evs', sent when it changes) so guests and reconnects stay in sync; the
// artillery shells use a seeded RNG so every peer draws the same impacts (damage only on the host).
import * as THREE from 'three';

export const EVENTS = {
  FIRST: 80, GAP: [150, 200],
  drop: { warn: 8, life: 90 },
  artillery: { warn: 5, dur: 8, r: 16, every: 0.33, blastR: 5.5, dmg: 95 },
  sandstorm: { warn: 3, dur: 60 },
  overload: { warn: 3, dur: 60 },
};
const DROP_SPOTS = [[-116, 4], [116, -4], [-72, -2], [72, 2]];
function mulberry32(a) { a >>>= 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

export class BattleEvents {
  constructor(battle) {
    this.b = battle; this.world = battle.world;
    this.cur = null;              // { kind, phase: 'warn'|'active', t (time left in phase), seed, x, z, pt, id }
    this.next = EVENTS.FIRST;
    this.order = [];
    this.seq = 1;
    this.storm = 0;               // 0..1 visual/audio storm amount (eased)
    this._shellAcc = 0; this._rng = null;
    this.ring = null;
    this.forceNext = null;
  }
  get active() { return this.cur && this.cur.phase === 'active' ? this.cur : null; }
  isOverload(pid) { const c = this.active; return !!(c && c.kind === 'overload' && c.pt === pid); }
  stormActive() { const c = this.cur; return !!(c && c.kind === 'sandstorm'); }
  /** Inside (or about to be inside) an artillery zone? */
  dangerAt(pos, margin = 3) {
    const c = this.cur;
    if (!c || c.kind !== 'artillery') return false;
    return Math.hypot(pos.x - c.x, pos.z - c.z) < EVENTS.artillery.r + margin;
  }

  /** Readable location name for banners / callouts. */
  placeName(x, z) {
    const b = this.b;
    if (b.placeName) return b.placeName(x, z, 0);
    return '';
  }

  _pickKind() {
    if (!this.order.length) {
      const kinds = ['drop', 'artillery', 'sandstorm', 'overload'];
      const r = mulberry32((this.b.time * 1000) | 0 ^ 0x5bd1e995);
      for (let i = kinds.length - 1; i > 0; i--) { const j = (r() * (i + 1)) | 0; [kinds[i], kinds[j]] = [kinds[j], kinds[i]]; }
      this.order = kinds;
    }
    return this.order.shift();
  }

  /** Host: start an event now (kind optional). */
  start(kind = null) {
    const b = this.b;
    kind = kind || this._pickKind();
    const c = { kind, phase: 'warn', t: EVENTS[kind].warn, seed: (Math.random() * 1e9) | 0, id: this.seq++, x: 0, z: 0, pt: null };
    if (kind === 'drop') {
      const s = DROP_SPOTS[(Math.random() * DROP_SPOTS.length) | 0];
      c.x = s[0] + (Math.random() - 0.5) * 4; c.z = s[1] + (Math.random() - 0.5) * 3;
    } else if (kind === 'artillery') {
      // busiest unlocked point (contested first)
      let best = null, bv = -1;
      for (const p of b.points) {
        if (b.siege && p.locked) continue;
        const v = (p.blueCount || 0) + (p.redCount || 0) + (p.contested ? 6 : 0) + Math.random();
        if (v > bv) { bv = v; best = p; }
      }
      const p = best || b.points[(Math.random() * b.points.length) | 0];
      c.x = p.position.x + (Math.random() - 0.5) * 6; c.z = p.position.z + (Math.random() - 0.5) * 6; c.pt = p.id;
    } else if (kind === 'overload') {
      const cand = b.points.filter((p) => !(b.siege && (p.locked || !p.active)));
      const p = (cand.length ? cand : b.points)[(Math.random() * (cand.length || b.points.length)) | 0];
      c.pt = p.id; c.x = p.position.x; c.z = p.position.z;
    }
    this._begin(c);
    return c;
  }
  _begin(c) {
    this.cur = c;
    this._rng = mulberry32(c.seed);
    this._shellAcc = 0;
    this.b._emit('battleEvent', { kind: c.kind, phase: c.phase, x: c.x, z: c.z, pt: c.pt, where: this.placeName(c.x, c.z) });
    if (c.kind === 'artillery') this._ring(true);
  }
  _phase(phase) {
    const c = this.cur;
    c.phase = phase;
    if (phase === 'active') {
      c.t = EVENTS[c.kind].dur || EVENTS[c.kind].life || 1;
      if (c.kind === 'drop') this._landDrop(c);
      this.b._emit('battleEvent', { kind: c.kind, phase, x: c.x, z: c.z, pt: c.pt, where: this.placeName(c.x, c.z) });
    }
  }
  _end() {
    const c = this.cur;
    if (!c) return;
    this.b._emit('battleEvent', { kind: c.kind, phase: 'end', x: c.x, z: c.z, pt: c.pt });
    if (c.kind === 'artillery') this._ring(false);
    if (c.kind === 'drop') { const pk = this.b.props.pickups.find((k) => k.victimId === 'drop' + c.id); if (pk) this.b.props.pickups.splice(this.b.props.pickups.indexOf(pk), 1); }
    this.cur = null;
  }
  _landDrop(c) {
    const W = this.world, B = this.b;
    const y = W.groundY ? W.groundY(c.x, c.z, (W.heightAt ? W.heightAt(c.x, c.z) : 0) + 2) : 0;
    const pos = new THREE.Vector3(c.x, y, c.z);
    if (W.spawnExplosion) try { W.spawnExplosion(pos.clone().setY(y + 0.4), 1.1); } catch (_) { /* ignore */ }
    B._emit('explosion', { pos: pos.clone(), big: false });
    const P = B.props;
    if (P.pickups.length >= 16) P.pickups.shift();
    P.pickups.push({ id: P._pickSeq++, key: 'arclance', victimId: 'drop' + c.id, pos, t: EVENTS.drop.life, spin: 0, power: true });
    c.pickupId = 'drop' + c.id;
  }
  /** Is the current drop's weapon still lying there? */
  dropPickup() { const c = this.cur; if (!c || c.kind !== 'drop' || c.phase !== 'active') return null; return this.b.props.pickups.find((k) => k.victimId === 'drop' + c.id) || null; }

  update(dt) {
    const B = this.b, c = this.cur;
    // storm easing (visuals + audio + bot perception read this)
    const want = c && c.kind === 'sandstorm' ? (c.phase === 'active' ? 1 : 0.25) : 0;
    this.storm += (want - this.storm) * Math.min(1, dt * 0.6);
    if (this.world.setStorm) try { this.world.setStorm(this.storm); } catch (_) { /* ignore */ }
    if (B.authority && !B.winner) {
      if (!c) {
        this.next -= dt;
        if (this.next <= 0) { this.start(this.forceNext); this.forceNext = null; this.next = EVENTS.GAP[0] + Math.random() * (EVENTS.GAP[1] - EVENTS.GAP[0]); }
      }
    }
    if (!this.cur) return;
    const C = this.cur;
    C.t -= dt;
    if (C.kind === 'artillery' && C.phase === 'active') this._shells(dt);
    if (C.kind === 'drop' && C.phase === 'active' && !this.dropPickup() && C.t < EVENTS.drop.life - 0.5) { if (B.authority) this._end(); }
    if (this.ring) this._ringAnim(dt);
    if (C.t <= 0 && B.authority) {
      if (C.phase === 'warn') this._phase('active'); else this._end();
    }
  }
  _shells(dt) {
    const A = EVENTS.artillery, c = this.cur, B = this.b, W = this.world;
    this._shellAcc += dt;
    while (this._shellAcc >= A.every) {
      this._shellAcc -= A.every;
      const a = this._rng() * Math.PI * 2, r = Math.sqrt(this._rng()) * A.r;
      const x = c.x + Math.cos(a) * r, z = c.z + Math.sin(a) * r;
      const top = (W.heightAt ? W.heightAt(x, z) : 0) + 60;
      const y = W.groundY ? W.groundY(x, z, top) : 0;
      const pos = new THREE.Vector3(x, y + 0.2, z);
      if (W.spawnExplosion) try { W.spawnExplosion(pos.clone(), 1.5); } catch (_) { /* ignore */ }
      B._emit('explosion', { pos: pos.clone(), big: true });
      if (B.authority) B._blast(pos, A.blastR, A.dmg, null, null, 'Artillery Barrage', { kb: 12, vehMul: 1.3 });
    }
  }
  _ring(on) {
    const W = this.world;
    if (!W.scene) return;
    if (!on) { if (this.ring) { W.scene.remove(this.ring); this.ring.geometry.dispose(); this.ring.material.dispose(); this.ring = null; } return; }
    if (this.ring) this._ring(false);
    const c = this.cur, R = EVENTS.artillery.r;
    const geo = new THREE.RingGeometry(R - 0.6, R, 64).rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({ color: 0xff3a22, transparent: true, opacity: 0.6, side: THREE.DoubleSide, depthWrite: false, toneMapped: false, blending: THREE.AdditiveBlending });
    const m = new THREE.Mesh(geo, mat);
    const y = W.heightAt ? W.heightAt(c.x, c.z) : 0;
    m.position.set(c.x, y + 0.4, c.z); m.renderOrder = 5; m.frustumCulled = false;
    W.scene.add(m); this.ring = m; this._ringT = 0;
  }
  _ringAnim(dt) {
    this._ringT += dt;
    const k = this.cur && this.cur.phase === 'warn' ? 0.5 + 0.5 * Math.sin(this._ringT * 10) : 0.85;
    this.ring.material.opacity = 0.25 + 0.5 * k;
  }

  // -------------------------------------------------------------------------------------------- network
  pack() { const c = this.cur; return c ? [c.kind, c.phase, Math.round(c.t * 10) / 10, c.seed, Math.round(c.x * 10) / 10, Math.round(c.z * 10) / 10, c.pt || 0, c.id] : 0; }
  applyPack(p) {
    if (this.b.authority) return;
    if (!p) { if (this.cur) this._end(); return; }
    const [kind, phase, t, seed, x, z, pt, id] = p;
    if (!this.cur || this.cur.id !== id) {
      if (this.cur) this._end();
      this._begin({ kind, phase, t, seed, x, z, pt: pt || null, id });
      if (phase === 'active') { this.cur.phase = 'warn'; this._phase('active'); }
    } else if (this.cur.phase !== phase) this._phase(phase);
    this.cur.t = t;
  }
  /** HUD line: { text, color, t, sub } or null. */
  hud() {
    const c = this.cur;
    if (!c) return null;
    const m = Math.max(0, Math.ceil(c.t));
    const tt = `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
    const where = this.placeName(c.x, c.z);
    switch (c.kind) {
      case 'drop': return c.phase === 'warn' ? { text: `SUPPLY DROP INBOUND · ${where}`, color: '#ffd257', t: tt } : { text: `POWER WEAPON · ${where}`, color: '#ffd257', t: tt };
      case 'artillery': return { text: c.phase === 'warn' ? `ARTILLERY INCOMING · ${where} — CLEAR OUT` : `ARTILLERY BARRAGE · ${where}`, color: '#ff5a3d', t: tt };
      case 'sandstorm': return { text: c.phase === 'warn' ? 'SANDSTORM APPROACHING' : 'SANDSTORM', color: '#e0b070', t: tt };
      case 'overload': return { text: `POINT ${c.pt} OVERLOAD · DOUBLE VALUE`, color: '#9ff0ff', t: tt };
    }
    return null;
  }
  dispose() { this._ring(false); if (this.world.setStorm) try { this.world.setStorm(0); } catch (_) { /* ignore */ } }
}

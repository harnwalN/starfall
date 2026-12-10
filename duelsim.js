// STARFALL: SKYFALL DUEL — offline match runner: two locally simulated pilots (player + bot, or bot + bot in tests),
// their arsenals, the shared combat sim and the round rules. Pure logic — duel.js adds rendering, HUD and audio.
import * as THREE from 'three';
import { DuelPilot } from './duelpilot.js';
import { Arsenal, DuelCombat } from './duelweapons.js';
import { DuelRules } from './duelrules.js';

const _ao = new THREE.Vector3(), _ad = new THREE.Vector3();

export function newMatchStats() { return { shots: 0, hits: 0, dmg: 0, kills: 0, deaths: 0, dashes: 0, air: 0, rounds: 0, heads: 0 }; }

export class DuelSim {
  /** opts: { roundsToWin, names:[a,b], teams:[a,b], onEvent(type, data), fx (combat visual hooks) } */
  constructor(arena, opts = {}) {
    this.arena = arena;
    this.onEvent = opts.onEvent || null;
    const names = opts.names || ['PILOT', 'RIVAL'], teams = opts.teams || ['blue', 'red'];
    this.pilots = [0, 1].map((i) => {
      const p = new DuelPilot(arena, { id: 'p' + i, name: names[i], team: teams[i], isBot: !!(opts.bots && opts.bots[i]) });
      p.arsenal = new Arsenal(); p.index = i;
      return p;
    });
    this.stats = [newMatchStats(), newMatchStats()];
    this.combat = new DuelCombat(arena, {
      targets: this.pilots, fx: opts.fx,
      onHit: (h) => this._onHit(h),
      onEvent: (t, d) => this._emit('combat', Object.assign({ kind: t }, d)),
    });
    this.rules = new DuelRules(arena, { roundsToWin: opts.roundsToWin, onEvent: (t, d) => this._onRules(t, d) });
  }
  _emit(type, data) { if (this.onEvent) { try { this.onEvent(type, data); } catch (e) { console.error(e); } } }

  start() { this.rules.startMatch(); }

  _onRules(type, d) {
    if (type === 'round') {
      // fresh round: spawns swap, everyone back to full health with just the sidearm
      for (const p of this.pilots) {
        const s = this.rules.spawnOf(p.index), st = this.stats[p.index];
        // per-round counters fold into the match totals
        st._shotBase = (st._shotBase || 0) + p.arsenal.shots; st._hitBase = (st._hitBase || 0) + p.arsenal.hits;
        st._dashBase = (st._dashBase || 0) + p.stats.dashes; st._airBase = (st._airBase || 0) + p.stats.airTime;
        p.stats.dashes = 0; p.stats.airTime = 0;
        p.reset(s); p.arsenal.reset(); p.setWeaponVisual('arc');
      }
      this.combat.clear();
    }
    this._emit('rules', Object.assign({}, d, { rule: type })); // d.kind (item kind) must survive
  }

  _onHit(h) {
    const T = h.target, S = h.shooter;
    if (!T || T.alive === false) return;
    if (this.rules.phase !== 'live') return;
    const res = T.damage(h.dmg, { by: S ? S.index : -1, w: h.w, head: h.head, cause: h.w });
    if (h.kb) T.applyImpulse(h.kb[0], h.kb[1], h.kb[2]);
    const self = S === T;
    if (S && !self) {
      this.rules.addDamage(S.index, res.taken);
      this.stats[S.index].dmg += res.taken;
      if (h.head) this.stats[S.index].heads++;
    }
    this._emit('hit', { shooter: S, target: T, w: h.w, dmg: res.taken, head: h.head, point: h.point, killed: res.killed, self, direct: h.direct });
    if (res.killed) {
      this.stats[T.index].deaths++;
      if (S && !self) this.stats[S.index].kills++;
      this.rules.reportDeath(T.index, self ? 'self' : 'shot');
    }
  }

  /** inputs[i] = { inp (pilot input), trigger, aimO, aimD (Vector3 or arrays; default = pilot eye/aim) } */
  step(dt, inputs) {
    const R = this.rules, live = R.phase === 'live';
    for (let i = 0; i < 2; i++) {
      const p = this.pilots[i], I = inputs[i] || {};
      p.update(dt, I.inp || {}, { frozen: R.phase === 'countdown' || R.phase === 'over' });
      for (const e of p.events) {
        if (e.type === 'death' && e.cause === 'fall' && live) { this.stats[i].deaths++; R.reportDeath(i, 'fall'); }
        this._emit('pilot', Object.assign({ pilot: p }, e));
      }
      p.events.length = 0;
      // weapons
      const quick = I.inp && I.inp.quick, slot = I.inp ? I.inp.slot : -1, wheel = I.inp ? I.inp.wheel : 0;
      if (slot >= 0) p.arsenal.select(['arc', 'smg', 'scatter', 'disc', 'swarm', 'rail'][slot]);
      if (wheel) p.arsenal.cycle(wheel);
      if (quick) p.arsenal.quickSwap();
      const canFire = live && p.alive;
      const shots = p.arsenal.tick(dt, canFire && !!I.trigger);
      p.setWeaponVisual(p.arsenal.cur);
      p.anim.firing = canFire && p.arsenal.firing;
      if (shots.length && canFire) {
        const ao = I.aimO ? toV(I.aimO, _ao) : p.eyePosition(_ao);
        const ad = I.aimD ? toV(I.aimD, _ad).normalize() : p.aimDirection(_ad);
        for (const s of shots) this.combat.fire(p, s.w, { aimO: ao, aimD: ad, charge: s.charge });
      }
    }
    this.combat.update(dt);
    R.update(dt, this.pilots);
    for (let i = 0; i < 2; i++) {
      const p = this.pilots[i], st = this.stats[i];
      st.shots = (st._shotBase || 0) + p.arsenal.shots; st.hits = (st._hitBase || 0) + p.arsenal.hits;
      st.dashes = (st._dashBase || 0) + p.stats.dashes; st.air = (st._airBase || 0) + p.stats.airTime;
    }
  }
}
function toV(a, out) { return Array.isArray(a) ? out.set(a[0], a[1], a[2]) : out.copy(a); }

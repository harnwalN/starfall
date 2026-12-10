// STARFALL: SKYFALL DUEL — round / pickup / power-up state machine (host-authoritative; solo runs it locally).
// Pure logic, no DOM. Player index 0 = host (or the solo player), 1 = guest (or the bot).
export const RULES = {
  COUNTDOWN: 3, ROUND_TIME: 90, ROUND_END: 3.6,
  RESPAWN: { weapon: 22, health: 20, armor: 25 },
  HEALTH: 50, ARMOR: 50,
  POWER_FIRST: 15, POWER_EVERY: 40, POWER_KINDS: ['over', 'aegis', 'haste'],
  PICK_R: 1.3, PICK_H: 2.2,
};
export const POWER_NAMES = { over: 'OVERCHARGE', aegis: 'AEGIS', haste: 'HASTE' };

export class DuelRules {
  constructor(arena, opts = {}) {
    this.arena = arena;
    this.roundsToWin = [3, 5, 7].includes(+opts.roundsToWin) ? +opts.roundsToWin : 3;
    this.onEvent = opts.onEvent || null;
    this.score = [0, 0];
    this.round = 0;
    this.phase = 'idle';      // countdown | live | end | over
    this.t = 0;               // time left in the current phase (s)
    this.winner = -1;         // match winner index
    this.roundWinner = -1; this.roundReason = '';
    this.dmg = [0, 0];        // damage dealt this round (for the time-out decision)
    this.items = arena.items.map((it) => ({ id: it.id, kind: it.kind, item: it.item, p: it.p, up: true, at: 0 }));
    this.power = { p: arena.power.p, up: false, kind: RULES.POWER_KINDS[0], next: RULES.POWER_FIRST, idx: 0 };
    this.clock = 0;           // live-time clock in the current round
  }
  _ev(type, data) { if (this.onEvent) { try { this.onEvent(type, data || {}); } catch (e) { console.error(e); } } }

  /** Side of player i this round (0 = spawn A). Sides swap every round. */
  sideOf(i) { return (i + this.round + 1) % 2; }
  spawnOf(i) { return this.arena.spawn(this.sideOf(i)); }

  startMatch() { this.score = [0, 0]; this.round = 0; this.winner = -1; this.nextRound(); }

  nextRound() {
    this.round++;
    this.phase = 'countdown'; this.t = RULES.COUNTDOWN; this.clock = 0;
    this.dmg = [0, 0]; this.roundWinner = -1; this.roundReason = '';
    for (const it of this.items) { it.up = true; it.at = 0; }
    this.power.up = false; this.power.next = RULES.POWER_FIRST;
    this.power.kind = RULES.POWER_KINDS[(this.round - 1) % RULES.POWER_KINDS.length];
    this.power.idx = (this.round - 1) % RULES.POWER_KINDS.length;
    this._ev('round', { round: this.round });
  }

  /** dt seconds; pilots[i] (local/bot pilots for proximity pickups; null entries are skipped — e.g. the guest asks via request). */
  update(dt, pilots = []) {
    if (this.phase === 'countdown') {
      const before = Math.ceil(this.t);
      this.t -= dt;
      if (Math.ceil(this.t) !== before && this.t > 0) this._ev('tick', { n: Math.ceil(this.t) });
      if (this.t <= 0) { this.phase = 'live'; this.t = RULES.ROUND_TIME; this._ev('go'); }
      return;
    }
    if (this.phase === 'end') {
      this.t -= dt;
      if (this.t <= 0) {
        if (this.winner >= 0) { this.phase = 'over'; this._ev('over', { winner: this.winner }); }
        else this.nextRound();
      }
      return;
    }
    if (this.phase !== 'live') return;
    this.t -= dt; this.clock += dt;
    // respawning items
    for (const it of this.items) if (!it.up && this.clock >= it.at) { it.up = true; this._ev('item_up', { id: it.id }); }
    // power-up
    if (!this.power.up && this.clock >= this.power.next) {
      this.power.up = true;
      this._ev('power_up', { kind: this.power.kind });
    }
    // proximity pickups for simulated pilots
    for (let i = 0; i < pilots.length; i++) {
      const pl = pilots[i];
      if (!pl || pl.alive === false) continue;
      for (const it of this.items) if (it.up && this._near(pl.position, it.p)) this.take(i, it.id, pl);
      if (this.power.up && this._near(pl.position, this.power.p)) this.takePower(i, pl);
    }
    if (this.t <= 0) this._timeout(pilots);
  }

  _near(pos, p) {
    const dx = pos.x - p[0], dz = pos.z - p[2], dy = pos.y - p[1];
    return dx * dx + dz * dz <= RULES.PICK_R * RULES.PICK_R && dy > -0.6 && dy < RULES.PICK_H;
  }
  canTake(i, id, pilot) {
    const it = this.items[id];
    if (!it || !it.up || this.phase !== 'live') return false;
    if (pilot && pilot.arsenal && it.kind === 'weapon') {
      const W = pilot.arsenal;
      const max = { smg: 200, scatter: 16, disc: 16, swarm: 12, rail: 10 }[it.item] || 0;
      if (W.owned[it.item] && W.ammo[it.item] >= max) return false; // full: leave it for later
    }
    if (pilot && it.kind === 'health' && pilot.hp >= 150) return false;
    if (pilot && it.kind === 'armor' && pilot.armor >= 100) return false;
    return true;
  }
  /** Player i takes item id. pilot (optional): apply the effect directly. Returns the item or null. */
  take(i, id, pilot) {
    if (!this.canTake(i, id, pilot)) return null;
    const it = this.items[id];
    it.up = false; it.at = this.clock + RULES.RESPAWN[it.kind];
    if (pilot) applyItem(pilot, it);
    this._ev('take', { who: i, id, kind: it.kind, item: it.item });
    return it;
  }
  takePower(i, pilot) {
    if (!this.power.up || this.phase !== 'live') return null;
    this.power.up = false;
    const kind = this.power.kind;
    this.power.idx = (this.power.idx + 1) % RULES.POWER_KINDS.length;
    this.power.kind = RULES.POWER_KINDS[this.power.idx];
    this.power.next = this.clock + RULES.POWER_EVERY;
    if (pilot) applyPower(pilot, kind);
    this._ev('power_take', { who: i, kind });
    return kind;
  }

  addDamage(attacker, dmg) { if (this.phase === 'live' && attacker >= 0 && attacker < 2) this.dmg[attacker] += Math.max(0, dmg); }

  /** Player i died (by the other, or a fall). Ends the round. */
  reportDeath(i, cause = 'shot') {
    if (this.phase !== 'live') return false;
    this._endRound(1 - i, cause === 'fall' ? 'fall' : 'kill');
    return true;
  }

  _timeout(pilots) {
    let w = -1;
    if (this.dmg[0] !== this.dmg[1]) w = this.dmg[0] > this.dmg[1] ? 0 : 1;
    else if (pilots[0] && pilots[1]) {
      const a = pilots[0].hp + (pilots[0].armor || 0), b = pilots[1].hp + (pilots[1].armor || 0);
      if (Math.abs(a - b) > 0.5) w = a > b ? 0 : 1;
    }
    this._endRound(w, 'time');
  }

  _endRound(w, reason) {
    this.roundWinner = w; this.roundReason = reason;
    if (w >= 0) this.score[w]++;
    this.phase = 'end'; this.t = RULES.ROUND_END;
    if (w >= 0 && this.score[w] >= this.roundsToWin) this.winner = w;
    this._ev('round_end', { winner: w, reason, score: this.score.slice(), matchWinner: this.winner });
  }

  /** Compact state for the 'd_rs' message (host -> guest). Indices are host-relative. */
  pack() {
    let up = 0;
    for (const it of this.items) if (it.up) up |= 1 << it.id;
    return {
      r: this.round, ph: this.phase, t: Math.round(this.t * 1000), s: this.score.slice(), w: this.winner,
      rw: this.roundWinner, rr: this.roundReason, it: up, pu: this.power.up ? 1 : 0, pk: this.power.kind, rtw: this.roundsToWin,
      ck: Math.round(this.clock * 1000), pn: Math.round(this.power.next * 1000),
    };
  }
  /** Guest: adopt the host's state. Returns a list of changes for UI/audio. */
  apply(s) {
    const ch = [];
    if (!s) return ch;
    if (s.r !== this.round) { ch.push('round'); this.round = s.r | 0; }
    if (s.ph !== this.phase) { ch.push('phase:' + s.ph); this.phase = String(s.ph); }
    this.t = (+s.t || 0) / 1000;
    this.clock = (+s.ck || 0) / 1000;
    if (Array.isArray(s.s)) this.score = [s.s[0] | 0, s.s[1] | 0];
    this.winner = s.w | 0; if (s.w === undefined) this.winner = -1;
    this.roundWinner = s.rw === undefined ? -1 : s.rw | 0; this.roundReason = String(s.rr || '');
    if ([3, 5, 7].includes(+s.rtw)) this.roundsToWin = +s.rtw;
    const mask = s.it >>> 0;
    for (const it of this.items) { const up = !!(mask & (1 << it.id)); if (up !== it.up) { it.up = up; ch.push((up ? 'up:' : 'gone:') + it.id); } }
    const pu = !!s.pu;
    if (pu !== this.power.up) { this.power.up = pu; ch.push(pu ? 'power_up' : 'power_gone'); }
    if (RULES.POWER_KINDS.includes(s.pk)) this.power.kind = s.pk;
    if (Number.isFinite(+s.pn)) this.power.next = +s.pn / 1000;
    return ch;
  }
}

export function applyItem(pilot, it) {
  if (it.kind === 'weapon' && pilot.arsenal) pilot.arsenal.give(it.item);
  else if (it.kind === 'health') pilot.heal(RULES.HEALTH);
  else if (it.kind === 'armor') pilot.addArmor(RULES.ARMOR);
}
export function applyPower(pilot, kind) {
  if (kind === 'over') pilot.overT = 10;
  else if (kind === 'haste') pilot.hasteT = 10;
  else if (kind === 'aegis') pilot.aegis = 100;
}

// gauntlet.js — ACE GAUNTLET: five one-on-one duels against named Hollow Throne aces.
// Each ace has a distinct AI personality implemented in combat.js (hound / brawler / sniper / bait+flanker / archon).
// All names, ships and lines are original to STARFALL.
import * as THREE from 'three';
import { MissionUI, MissionAudio, gradeFor, fmtTime } from './campaign.js';
import { DIFFICULTY } from './combat.js';

const DEG = Math.PI / 180;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const GAUNTLET_CENTER = new THREE.Vector3(0, 1200, 8400); // open space at the asteroid field's edge
const BEST_KEY = 'starfall-gauntlet-best';
const THRONE_RED = 0xff5533;

// prof values are tuned at NORMAL difficulty; other difficulties scale aim / damage / reaction.
export const ACES = [
  {
    id: 'vesk', name: 'VESK THE HOUND', ship: 'TALON', shipName: 'Talon "Bloodline"', epithet: 'Never lets go of a tail',
    taunt: 'Run, little Accord. I like it when they run.', par: 60, spawnBehind: 1100,
    lesson: 'Vesk will sit on your six and never break off. When he does: <b>double-tap Q/E</b> for an evasive roll, or hold <b>Z</b> to air-brake and let him overshoot — then he\'s in front of you.',
    lines: { hurt: 'Lucky shot! I\'ve still got your scent.', win: 'Caught you. They always get caught.', lose: 'No— I had you— I HAD you…' },
    ships: [{ personality: 'hound', spec: { hullMax: 110, shieldMax: 60 },
      prof: { aimErr: 1.7 * DEG, gunRange: 720, gunCone: 3 * DEG, burst: 1.0, burstCool: 1.4, rateMul: 0.8, enemyDmgMul: 0.5, reaction: 0.42, pull: 0.9, minSpeedFrac: 0.82, boostDist: 650, evade: false } }],
  },
  {
    id: 'iyre', name: 'MOTHER IYRE', ship: 'BRUTE', shipName: 'Brute "The Anvil"', epithet: 'The Anvil of the Throne',
    taunt: 'Come here, child. Let Mother hold you.', par: 75,
    lesson: 'Her scatter cannon shreds anything in front of her and nose armour soaks a joust. <b>Don\'t trade head-on</b> — slip the pass, let her haul round, and hit her from behind where her shields are weakest.',
    lines: { hurt: 'Hah! You tickle. Again!', win: 'There, there. Sleep now.', lose: 'Well… flown… child…' },
    ships: [{ personality: 'brawler', spec: { hullMax: 230, shieldMax: 130, shieldRegen: 8, frontMul: 0.1 },
      prof: { aimErr: 1.7 * DEG, gunRange: 680, gunCone: 6 * DEG, burst: 1.6, burstCool: 0.9, rateMul: 0.9, enemyDmgMul: 0.5, reaction: 0.5, pull: 1, evade: false, overrunTime: 1.0, brakeTurn: true } }],
  },
  {
    id: 'sable', name: 'SABLE', ship: 'WRAITH', shipName: 'Wraith "Quietus"', epithet: 'The Long Silence',
    taunt: 'You won\'t see the flash.', par: 80,
    lesson: 'Sable snipes with a lance from 1.5 km and runs when you close. <b>Jink</b> while she lines up, then <b>BOOST</b> to close the gap while she turns back to shoot.',
    lines: { hurt: 'Close. Too close.', win: 'Silence.', lose: '…how did you get so close…' },
    ships: [{ personality: 'sniper', spec: { hullMax: 100, shieldMax: 60, maxSpeed: 295, boostSpeed: 440 },
      prof: { aimErr: 0.5 * DEG, gunRange: 2300, gunCone: 2.5 * DEG, burst: 1.1, burstCool: 0.8, rateMul: 1, enemyDmgMul: 0.65, reaction: 0.35, pull: 0.9,
        sniperMin: 700, sniperMax: 1300, snipeSpeed: 0.6, snipeHold: 5, extendSpeed: 1.0, extendBoost: true, extendMax: 9, evade: true, jink: true } }],
  },
  {
    id: 'twins', name: 'THE TWINS · ORO & CALDER', ship: 'KESTREL', shipName: 'Captured Kestrels ×2', epithet: 'One bait, one blade',
    taunt: 'Oro: "Chase me!" — Calder: "…please do."', par: 95,
    lesson: 'One of them lets you chase it while the other swings onto your six. <b>Check your radar</b> — when the flanker turns in, turn on it. Kill one and the other goes berserk.',
    lines: { hurt: 'Calder, help!', win: 'Oro: "Told you it\'d work."', lose: 'Calder: "Oro? ORO!"' },
    ships: [
      { personality: 'bait', name: 'ORO', spec: { hullMax: 85, shieldMax: 40, shieldRegen: 4, shieldDelay: 4, laserColor: THRONE_RED, faction: 'throne', name: 'Oro' },
        prof: { aimErr: 2.0 * DEG, gunRange: 750, gunCone: 3 * DEG, burst: 0.9, burstCool: 1.5, rateMul: 0.6, enemyDmgMul: 0.7, reaction: 0.45, pull: 0.9, attackRun: 4, breakOff: 3 } },
      { personality: 'flanker', name: 'CALDER', spec: { hullMax: 85, shieldMax: 40, shieldRegen: 4, shieldDelay: 4, laserColor: THRONE_RED, faction: 'throne', name: 'Calder' },
        prof: { aimErr: 1.8 * DEG, gunRange: 800, gunCone: 3 * DEG, burst: 1.0, burstCool: 1.4, rateMul: 0.6, enemyDmgMul: 0.7, reaction: 0.4, pull: 0.95, attackRun: 4, breakOff: 3 } },
    ],
  },
  {
    id: 'thale', name: 'ARCHON THALE', ship: 'ARCHON', shipName: 'The Ascendant', epithet: 'Hand of the Hollow Throne',
    taunt: 'Four aces fell for you. Let us see what you cost.', par: 130,
    lesson: 'A complete pilot in a one-off fighter. At half hull he launches two drones and starts <b>evasive-rolling</b> and <b>air-brake reversing</b> when you sit on his tail — don\'t follow him too close, and don\'t overshoot.',
    lines: { hurt: 'Enough. Rise, my Thorns.', win: 'As expected.', lose: 'The Throne… will remember… your name…' },
    ships: [{ personality: 'archon', spec: {},
      prof: { aimErr: 0.95 * DEG, gunRange: 900, gunCone: 3 * DEG, burst: 1.6, burstCool: 0.7, rateMul: 1.0, enemyDmgMul: 0.95, reaction: 0.28, pull: 1,
        evade: true, jink: true, aggression: 0.8, boostUse: 0.8, speedMul: 0.95, reversalCool: 7 } }],
  },
];

// Scale a NORMAL-tuned prof to the selected difficulty.
export function scaledProf(prof, diffKey) {
  const N = DIFFICULTY.normal, D = DIFFICULTY[diffKey] || N;
  const p = Object.assign({}, N, prof);
  p.aimErr = (prof.aimErr ?? N.aimErr) * (D.aimErr / N.aimErr);
  p.enemyDmgMul = (prof.enemyDmgMul ?? N.enemyDmgMul) * (D.enemyDmgMul / N.enemyDmgMul);
  p.reaction = (prof.reaction ?? N.reaction) * (D.reaction / N.reaction);
  p.rateMul = (prof.rateMul ?? N.rateMul) * (D.rateMul / N.rateMul);
  return p;
}
export const HULL_SCALE = { easy: 0.8, normal: 1, ace: 1.2 };

export class AceGauntlet {
  constructor({ world, combat, player, audio, hooks = {}, difficulty = 'normal', startDuel = 0, skipIntro = false }) {
    this.world = world; this.combat = combat; this.player = player; this.hooks = hooks;
    this.audio = audio; this.sfx = new MissionAudio(audio);
    this.handlesDeath = true; this.noWaves = true; this.kind = 'gauntlet';
    this.difficulty = DIFFICULTY[difficulty] ? difficulty : 'normal';
    this.C = GAUNTLET_CENTER.clone();
    this.duel = startDuel; this.state = 'intro'; this.t = 0; this.duelT = 0;
    this.results = []; this.retries = 0; this.hits = 0; this.dmg = 0;
    this.aces = []; this.drones = [];
    this.ui = new MissionUI();
    combat.preferRemotes = false;
    combat.arena.center.copy(this.C); combat.arena.radius = 3200;
    this._prevOnEvent = combat.onEvent;
    combat.onEvent = (type, d) => this._onEvent(type, d);
    try { this.best = JSON.parse(localStorage.getItem(BEST_KEY) || 'null') || {}; } catch (_) { this.best = {}; }
    this._placePlayer();
    if (skipIntro) this._startDuel();
    else this._intro();
  }

  get blocking() { return this.ui.cardOpen; }
  get def() { return ACES[this.duel]; }

  // sim-time scheduler (pauses with the game, unlike setTimeout)
  _after(sec, fn) { (this._timers || (this._timers = [])).push({ at: this.t + sec, fn }); }
  _runTimers() {
    if (!this._timers || !this._timers.length) return;
    const due = this._timers.filter((x) => x.at <= this.t);
    this._timers = this._timers.filter((x) => x.at > this.t);
    for (const x of due) try { x.fn(); } catch (e) { console.warn(e); }
  }

  say(who, text, enemy = true, dur = 5) { this.ui.radio(who, text, enemy, dur); this.sfx.radioBlip(enemy); }

  _placePlayer() {
    const pos = this.C.clone().add(new THREE.Vector3(0, 0, 1500));
    const q = new THREE.Quaternion(); // facing -Z, toward the arena centre
    if (this.hooks.respawn) this.hooks.respawn(pos, q);
    else { this.player.respawn(pos, q); }
  }

  _intro() {
    const a = this.def, i = this.duel;
    const best = this.best[a.id];
    this.state = 'intro';
    this.ui.showCard({
      kicker: `ACE GAUNTLET · DUEL ${i + 1} OF ${ACES.length}`, title: a.name, red: true, sub: `${a.shipName.toUpperCase()} · ${a.epithet.toUpperCase()}`,
      body: `<div class="q">"${a.taunt.replace(/^"|"$/g, '')}"</div><p>${a.lesson}</p>
        <p style="color:#8a8478">PAR ${fmtTime(a.par)}${best ? ` · YOUR BEST ${fmtTime(best)}` : ''}</p>`,
      buttons: [{ label: 'ENGAGE', onClick: () => this._startDuel() }, { label: 'QUIT', alt: true, onClick: () => this.hooks.menu && this.hooks.menu() }],
    });
  }

  _startDuel() {
    const c = this.combat, a = this.def;
    c.clearAI();
    this._placePlayer();
    this.aces = []; this.drones = [];
    this.duelT = 0; this.hits = 0; this.dmg = 0; this.state = 'fight'; this.hurtSaid = false; this.deathNotified = false;
    const hs = HULL_SCALE[this.difficulty] || 1;
    a.ships.forEach((s, k) => {
      const n = a.ships.length;
      let pos = this.C.clone().add(new THREE.Vector3((k - (n - 1) / 2) * 600, (k % 2 ? 120 : -60), -1500));
      let q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI); // facing +Z, at the player
      if (a.spawnBehind) { // starts on your six: shake him
        pos = this.player.position.clone().add(new THREE.Vector3(60, 40, a.spawnBehind));
        q = new THREE.Quaternion();
      }
      const base = Object.assign({}, s.spec);
      const ref = { hullMax: base.hullMax, shieldMax: base.shieldMax };
      const e = c.spawnShip(a.ship, pos, q, {
        team: 'red', role: 'fighter', personality: s.personality, prof: scaledProf(s.prof, this.difficulty), slot: k,
        displayName: s.name || a.name, speedFrac: 0.7,
        spec: Object.assign(base, { name: s.name || a.name }),
      });
      // difficulty scales the ace's hull (after spec overrides have been applied)
      const sp = e.fm.spec;
      sp.hullMax = Math.round((ref.hullMax || sp.hullMax) * hs); e.fm.health = sp.hullMax;
      e.ai.forceTarget = this.player;
      this.aces.push(e);
    });
    if (this.aces.length === 2) { this.aces[0].ai.partner = this.aces[1]; this.aces[1].ai.partner = this.aces[0]; }
    this.ui.banner(`DUEL ${this.duel + 1}`, a.name, 2.5);
    this.say(a.name, a.taunt.replace(/^"|"$/g, ''), true, 5);
  }

  _onEvent(type, d) {
    const prev = this._prevOnEvent;
    if (type === 'playerHit' && d && this.state === 'fight') { this.hits++; this.dmg += d.dmg || 0; }
    if (type === 'bossPhase' && this.state === 'fight') this._bossPhase(d.fm);
    if (type === 'aceSwap' && this.state === 'fight' && this.t - (this._swapT || -9) > 6) {
      this._swapT = this.t;
      const who = d.fm.displayName || 'TWIN';
      this.say(who, ['Switch!', 'Your turn — I\'ll be the bait.', 'Swap! Get on its tail!'][Math.floor(Math.random() * 3)], true, 3);
    }
    if (type === 'acePartnerDown' && this.state === 'fight') {
      const who = d.fm.displayName || 'TWIN';
      this.say(who, who === 'ORO' ? 'CALDER! You\'ll pay for that!' : 'ORO! No more games!', true, 4);
    }
    if (prev) prev(type, d);
  }

  _bossPhase(fm) {
    const a = this.def;
    this.say(a.name, a.lines.hurt, true, 5);
    this.ui.banner('PHASE TWO', 'THALE LAUNCHES HIS THORNS', 3);
    this.sfx.alarm();
    const hs = HULL_SCALE[this.difficulty] || 1;
    for (let k = 0; k < 2; k++) {
      const pos = fm.position.clone().add(new THREE.Vector3(0, 0, 40).applyQuaternion(fm.quaternion)).add(new THREE.Vector3((k ? 1 : -1) * 30, 10, 0));
      const e = this.combat.spawnShip('DRONE', pos, fm.quaternion, { team: 'red', role: 'fighter', personality: 'drone', slot: k, displayName: `THORN ${k + 1}`,
        prof: scaledProf({ aimErr: 2.6 * DEG, gunRange: 650, gunCone: 3.5 * DEG, burst: 0.8, burstCool: 1.6, rateMul: 0.8, enemyDmgMul: 0.5, reaction: 0.5, pull: 0.85, minSpeedFrac: 0.7, boostDist: 900 }, this.difficulty),
        speedFrac: 0.9 });
      e.fm.spec.hullMax = Math.round(35 * hs); e.fm.health = e.fm.spec.hullMax;
      e.ai.forceTarget = this.player;
      this.drones.push(e);
    }
  }

  update(dt) {
    if (this.blocking) { this._hud(); return; }
    this.t += dt;
    this._runTimers();
    if (this.state === 'fight') {
      this.duelT += dt;
      const alive = this.aces.filter((e) => e.fm.alive);
      // "hurt" taunt at 50% for single aces (Thale has his own phase line)
      for (const e of alive) {
        if (!this.hurtSaid && this.def.id !== 'thale' && e.fm.health < e.fm.spec.hullMax * 0.5) { this.hurtSaid = true; this.say(e.fm.displayName, this.def.lines.hurt, true, 4); }
      }
      if (!alive.length) this._duelWon();
    } else if (this.state === 'won') {
      this.wonT += dt;
      if (this.wonT > 4.5 && !this._advanced) { this._advanced = true; this._next(); }
    }
    this._hud();
  }

  _duelWon() {
    this.state = 'won'; this.wonT = 0; this._advanced = false;
    for (const e of this.drones) if (e.fm.alive) { e.fm._killer = 'ally'; e.fm.damage(9999); }
    const a = this.def;
    const r = { id: a.id, name: a.name, time: this.duelT, hits: this.hits, dmg: this.dmg, par: a.par };
    r.score = 50 * clamp((2 * a.par - r.time) / a.par, 0, 1) + 50 * clamp(1 - r.dmg / 260, 0, 1);
    this.results[this.duel] = r;
    const prevBest = this.best[a.id];
    r.newBest = !this._debugUsed && (!prevBest || r.time < prevBest);
    if (r.newBest) { this.best[a.id] = Math.round(r.time * 10) / 10; try { localStorage.setItem(BEST_KEY, JSON.stringify(this.best)); } catch (_) {} }
    this.say(a.name, a.lines.lose, true, 4);
    this.ui.banner(`${a.name} DOWN`, `${fmtTime(r.time)}${r.newBest ? ' · NEW BEST' : ''} · HITS TAKEN ${r.hits}`, 4);
    this.sfx.chime(true);
    // brief repair
    this._after(1.5, () => {
      if (this.state !== 'won') return;
      const p = this.player, s = p.spec;
      if (p.alive) { p.health = s.hullMax; p.shields = s.shieldMax; p.boostEnergy = 1; }
      this.combat.heat = 0; this.combat.overheated = false;
      this.say('BASTION', this.duel + 1 < ACES.length ? 'Field repair complete — hull and shields restored. Next contact inbound.' : 'That was the last of them. Come home, pilot.', false, 4);
    });
  }

  _next() {
    this.duel++;
    if (this.duel >= ACES.length) { this._resultsCard(); return; }
    this._placePlayer();
    this._intro();
  }

  onPlayerDeath() {
    if (this.state === 'done') return;
    const a = this.def;
    this.combat.clearAI();
    this.ui.showCard({
      kicker: `ACE GAUNTLET · DUEL ${this.duel + 1}`, title: 'SHOT DOWN', red: true, sub: `${a.name} WINS THIS ROUND`,
      body: `<div class="q">"${a.lines.win}"</div><p>${a.lesson}</p>`,
      buttons: [{ label: 'RETRY DUEL', onClick: () => { this.retries++; this._startDuel(); } }, { label: 'QUIT', alt: true, onClick: () => this.hooks.menu && this.hooks.menu() }],
    });
  }

  _resultsCard() {
    this.state = 'done';
    const rs = this.results.filter(Boolean);
    const avg = rs.reduce((s, r) => s + r.score, 0) / Math.max(1, ACES.length);
    const total = Math.max(0, avg - this.retries * 3);
    const grade = gradeFor(total);
    this.grade = grade; this.gradeScore = total;
    const totalT = rs.reduce((s, r) => s + r.time, 0);
    const rows = rs.map((r) => `<tr><td>${r.name}</td><td>${fmtTime(r.time)}${r.newBest ? ' ★' : ''}</td><td>${r.hits}</td><td style="text-align:right">${gradeFor(r.score)}</td></tr>`).join('');
    this.ui.showCard({
      kicker: 'ACE GAUNTLET · COMPLETE', title: 'GAUNTLET CLEARED', sub: 'FIVE ACES, ONE PILOT',
      body: `<div style="display:flex;gap:24px;align-items:center"><div class="grade">${grade}</div><div>
        <div>TOTAL TIME <b>${fmtTime(totalT)}</b></div><div>RETRIES <b>${this.retries}</b></div></div></div>
        <table><tr><th>ACE</th><th>TIME</th><th>HITS TAKEN</th><th style="text-align:right">GRADE</th></tr>${rows}</table>
        <p style="color:#8a8478">★ new personal best (saved on this device)</p>`,
      buttons: [{ label: 'FLY AGAIN', onClick: () => this.hooks.restart && this.hooks.restart() }, { label: 'MENU', alt: true, onClick: () => this.hooks.menu && this.hooks.menu() }],
    });
  }

  _hud() {
    const ui = this.ui, a = this.def;
    if (!a) { ui.markers([], this.world.camera); return; }
    const pips = `<div class="pips">${ACES.map((_, i) => `<div class="pip ${i < this.duel || (i === this.duel && this.state === 'won') ? 'ok' : i === this.duel ? 'live' : ''}"></div>`).join('')}</div>`;
    ui.setObjective(`ACE GAUNTLET · DUEL ${this.duel + 1}/${ACES.length}`, a.name, a.lesson.replace(/<[^>]+>/g, ''));
    const hpTxt = this.aces.map((e) => `${e.fm.displayName} <b>${Math.round(100 * Math.max(0, e.fm.health) / e.fm.spec.hullMax)}%</b>`).join(' · ');
    ui.setProgress(`${pips}${hpTxt}${this.drones.some((e) => e.fm.alive) ? ' · THORNS ' + this.drones.filter((e) => e.fm.alive).length : ''}<br>HITS TAKEN <b>${this.hits}</b> · PAR ${fmtTime(a.par)}`);
    ui.setTimer(this.state === 'fight' || this.state === 'won' ? this.duelT : null, 'DUEL TIME');
    const marks = [];
    if (this.state === 'fight' && this.player.alive) {
      for (const e of this.aces) if (e.fm.alive) marks.push({ pos: e.fm.position, label: e.fm.displayName, color: '#ff5a3d', kind: 'diamond', bar: e.fm.health / e.fm.spec.hullMax });
      for (const e of this.drones) if (e.fm.alive) marks.push({ pos: e.fm.position, label: 'THORN', color: '#ff9a6a', kind: 'box', alpha: 0.8 });
    }
    ui.markers(marks, this.world.camera);
  }

  debugSkip() {
    this._debugUsed = true; // debug-skipped runs never write best times
    if (this.ui.cardOpen && this.state === 'intro') { this.ui.hideCard(); this._startDuel(); return 'engage'; }
    if (this.state === 'fight') {
      for (const e of [...this.aces, ...this.drones]) if (e.fm.alive) { e.fm._killer = 'player'; e.fm._killedBy = 'laser'; e.fm.damage(99999); }
      return 'win';
    }
    if (this.state === 'won') { this.wonT = 99; return 'next'; }
    return null;
  }

  dispose() {
    this.combat.onEvent = this._prevOnEvent;
    this.sfx.dispose();
    this.ui.dispose();
  }
}

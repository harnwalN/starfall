// STARFALL: SKYFALL DUEL — mode controller: jetpack arena, solo vs a bot or online with 2–4 pilots.
// Runs its own RAF loop (main.js's starfighter loop is idle while a duel is active).
// Online model: each peer simulates its own pilot (owner-authoritative movement, 'd_state' at the room's state rate),
// shots are shooter-authoritative ('d_hit' sent to the victim, validated loosely against its own pose history),
// projectiles are simulated by the shooter and mirrored visually by everyone else ('d_fire' spawn + 'd_boom'
// detonation), and the host owns rounds / kills / pickups / power-ups ('d_rs' state, 'd_take' -> 'd_pk', 'd_roster').
// Modes: 'duel' (1v1 rounds, the original), 'brawl' (free-for-all, 3 s respawns, first to the kill limit / most kills
// at 5:00) and 'team' (2v2 rounds: a round ends when one team is wiped out; no friendly fire).
// Messages travel through the host's relay (net.js star topology); every message carries the sender's player id.
import * as THREE from 'three';
import { DuelArena, ARENAS } from './duelarena.js';
import { DuelWorld } from './duelworld.js';
import { DuelPilot, DuelRemote, DuelController, MOVE } from './duelpilot.js';
import { Arsenal, DuelCombat, DUEL_WEAPONS, WEAPON_ORDER } from './duelweapons.js';
import { DuelRules, RULES, POWER_NAMES, applyItem, applyPower } from './duelrules.js';
import { DuelSim, newMatchStats } from './duelsim.js';
import { DuelBot, BOT_LEVELS, DuelNav } from './duelbot.js';
import { DuelHUD } from './duelhud.js';
import { DuelAudio } from './duelaudio.js';
import { validateHit, PoseHistory } from './netsync.js';

const ME_HEX = '#44ccff', RIVAL_HEX = '#ff5533', AMBER = '#ffb347';
const TEAM_HEX = { blue: '#44ccff', red: '#ff5533' };
const TEAM_LABEL = { blue: 'ACCORD', red: 'THRONE' };
const v3 = (a) => new THREE.Vector3(+a[0] || 0, +a[1] || 0, +a[2] || 0);
const num = (x, d = 0) => (Number.isFinite(+x) ? +x : d);
const arr3 = (a) => Array.isArray(a) && a.length >= 3 && a.slice(0, 3).every((x) => Number.isFinite(+x)) ? [+a[0], +a[1], +a[2]] : null;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const idNum = (id) => { const n = parseInt(String(id).slice(1), 10); return Number.isFinite(n) ? n : 99; };
const REASON = { kill: 'ELIMINATION', fall: 'FELL THROUGH A HAZARD GAP', time: 'TIME — MOST DAMAGE DEALT', self: 'SELF-ELIMINATION' };
const SPLASH_W = new Set(['swarm', 'lobber', 'flak', 'vortex']);
const FALL_CREDIT_MS = 5000; // brawl / team: a fall within 5 s of being hit credits the last attacker

/**
 * Spawn spots for rooms of 3–4 (validated against the arena at start-up); [x, y, z] on side A (z > 0) — point-mirrored
 * for side B. team: k-th member of a side (teammates start on different tiers; the other team gets the mirror image).
 * brawl: initial spots for player idx 0..3 — (x, z), (-x, -z), (-x, z), (x, -z): equivalent under the arenas' X/Z
 * mirror symmetry. extra: further respawn candidates across all tiers (brawl respawns pick the safest one).
 */
const SPAWN_SPOTS = {
  sunspire: {
    team: [[0, 0, 54], [34, 8, 46]],
    brawl: [[34, 8, 46], [-34, 8, 46]],
    extra: [[3, 16, 50], [26.5, 16, -3], [0, 8, 46], [44, 0, 36], [12, 0, 46], [38, 8, -20], [5, 26, -5.5], [53.5, 26, 53.5], [-20, 0, 30]],
  },
  halo: {
    team: [[0, 0, 30], [12.5, 8, 26]],
    brawl: [[45.5, 8, 20], [-45.5, 8, 20]],
    extra: [[12.5, 8, 37], [17, 16, 48.5], [50, 8, -6], [30, 8, 26], [8.25, 26, 30], [-4, 0, 13], [38, 0, 8], [47, 16, -4], [-24, 0, 44]],
  },
};

export async function startDuel(opts) {
  const m = new DuelMatch(opts);
  m.init();
  return m;
}

class DuelMatch {
  constructor({ container, settings = {}, net = null, isHost = false, online = false, audio = null, onExit = null, ui = null }) {
    this.container = container || document.body;
    this.settings = settings;
    this.net = online ? net : null;
    this.online = !!online && !!net;
    this.isHost = !this.online || !!isHost;
    this.audio = audio;
    this.sfx = new DuelAudio(audio);
    this.onExit = onExit;
    this.uiHooks = ui || {};
    this.mode = this.online && ['brawl', 'team'].includes(settings.dmode) ? settings.dmode : 'duel';
    this.multi = this.mode !== 'duel';
    this.meIdx = this.online && !this.isHost ? 1 : 0;
    this.names = [String(settings.name || 'PILOT').slice(0, 14), String(settings.rivalName || (this.online ? 'RIVAL' : BOT_LEVELS[settings.difficulty || 'normal'].name + ' BOT')).slice(0, 14)];
    this.disposed = false; this.paused = false; this.over = false;
    this._listeners = [];
    this._sentState = -1e9; this._rsSent = -1e9;
    this._frames = 0;
    this.myHist = new PoseHistory();
    this.netAccepts = 0; this.netRejects = 0;
    this.stats = newMatchStats(); this.rivalStats = null;
    this.peerStats = new Map(); // id -> d_stats summary
    this._lockLostAt = -1e9; this._hadLock = false;
    this._aimO = new THREE.Vector3(); this._aimD = new THREE.Vector3();
    this._lastRs = null; this._rsRecvAt = 0;
    this.players = new Map();   // online: id -> {id, name, team, side, idx, pilot, handle, isMe, spec}
    this.respawnAt = 0;
    this.lastAttacker = null;   // {id, t, w}
    this.specTarget = null;
  }

  // ------------------------------------------------------------------ setup
  init() {
    const s = this.settings;
    const arena = this.arena = new DuelArena(ARENAS[s.arena] ? s.arena : 'sunspire');
    const world = this.world = new DuelWorld(this.container, arena);
    this.spots = this._buildSpots();
    if (!this.online) {
      const myTeam = 'blue', rivalTeam = 'red';
      this.myTeam = myTeam;
      // solo: both pilots simulated locally by DuelSim (player = 0, bot = 1)
      this.sim = new DuelSim(arena, { roundsToWin: s.roundsToWin, names: this.names, teams: [myTeam, rivalTeam], fx: world.fxHooks, bots: [0, 1] });
      this.me = this.sim.pilots[0]; this.rival = this.sim.pilots[1];
      this.combat = this.sim.combat; this.rules = this.sim.rules;
      this.bot = new DuelBot(this.rival, arena, s.difficulty || 'normal', { nav: DuelNav.for(arena) });
      this.sim.onEvent = (t, d) => { try { this.onSimEvent(t, d); } catch (e) { console.error('duel event', t, e); } };
      this.meHandle = world.addPilot(this.me, myTeam); this.meHandle.mesh.setOutline(false);
      this.rivalHandle = world.addPilot(this.rival, rivalTeam);
    } else this._initOnline();
    const ctl = this.controller = new DuelController(world.renderer.domElement);
    this.hud = new DuelHUD();
    this._buildUI();
    this._on(window, 'keydown', (e) => this._onKey(e));
    this._on(document, 'pointerlockchange', () => this._onLockChange());
    if (this.net) {
      this._on(this.net, 'message', (e) => { try { this.onNet(e.detail.type, e.detail.payload, e.detail.from || (this.isHost ? this.rivalId : 'p0')); } catch (err) { console.error('duel net', err); } });
      this._on(this.net, 'disconnected', (e) => { if (!this.isHost) this.onDisconnected(e.detail && e.detail.reason); });
      this._on(this.net, 'reconnecting', () => { if (!this.isHost) this.linkDown = true; });
      this._on(this.net, 'reconnected', () => { if (!this.isHost) this.onReconnected(); });
      this._on(this.net, 'peerleft', (e) => this._removePlayer(e.detail.id, e.detail.kicked ? 'REMOVED' : 'DISCONNECTED'));
      this._on(this.net, 'peerdrop', (e) => { const P = this.players.get(e.detail.id); if (P) this.hud.feed(`${P.name.toUpperCase()} LOST CONNECTION…`, '#8a8478'); });
      this._on(this.net, 'peerreconnected', (e) => this._onPeerBack(e.detail.id));
      this._on(this.net, 'roster', (e) => { if (!this.isHost) this._onNetRoster(e.detail.players); });
    }
    // silence any starfighter engine hum left over from an earlier match
    try { const A = this.audio, t = A.ctx.currentTime; for (const g of [A.engGain, A.engOscGain, A.boostGain, A.warnGain]) g && g.gain.setTargetAtTime(0, t, 0.05); } catch (_) {}
    try { world.renderer.compile(world.scene, world.camera); } catch (_) {}
    // start
    if (this.isHost) { if (this.sim) this.sim.start(); else this.rules.startMatch(); }
    else this._resetRoundLocal();
    const intro = this.mode === 'brawl' ? `BRAWL · ${this.players.size} PILOTS — FIRST TO ${this.rules.fragLimit} KILLS`
      : this.mode === 'team' ? `2v2 TEAM ROUNDS — ${TEAM_LABEL[this.myTeam]} · FIRST TO ${this.rules.roundsToWin}`
      : `DUEL vs ${this.names[1].toUpperCase()} — FIRST TO ${this.rules.roundsToWin} ROUNDS`;
    this.hud.feed(`${intro} · ${arena.info.name}`);
    if (this.myP && this.myP.spec) this.hud.announce('SPECTATING', this.mode === 'brawl' ? 'YOU DEPLOY IN A MOMENT' : 'YOU JOIN AT THE NEXT ROUND', AMBER);
    this.last = performance.now();
    this._frame = (t) => this.frame(t);
    this.raf = requestAnimationFrame(this._frame);
    window.__duel = this;
  }

  /** Online: roster -> pilots (me + proxies), combat targets, rules. */
  _initOnline() {
    const s = this.settings, net = this.net;
    this.myId = s.myId || net.myId || (this.isHost ? 'p0' : 'p1');
    let roster = Array.isArray(s.roster) && s.roster.length ? s.roster.slice() : null;
    if (!roster) { // legacy 2-player start
      const other = this.isHost ? ((net.primary && net.primary.id) || 'p1') : 'p0';
      roster = [{ id: this.isHost ? this.myId : other, name: this.isHost ? this.names[0] : this.names[1] }, { id: this.isHost ? other : this.myId, name: this.isHost ? this.names[1] : this.names[0] }];
    }
    roster.sort((a, b) => idNum(a.id) - idNum(b.id));
    this.combat = new DuelCombat(this.arena, {
      targets: [], fx: this.world.fxHooks,
      onHit: (h) => this.onLocalHit(h),
      onEvent: (t, d) => { try { this.onCombatEvent(t, d); } catch (e) { console.error(e); } },
    });
    this.combat.friendly = (a, b) => this._friends(a, b);
    this.rules = new DuelRules(this.arena, {
      roundsToWin: s.roundsToWin, mode: this.mode, frags: s.frags,
      onEvent: (t, d) => { try { this.onRulesEvent(t, d); } catch (e) { console.error('rules', t, e); } },
      beforeRound: (n) => { if (this.isHost) this._hostBeforeRound(n); },
    });
    this._applyRoster(roster.map((r, i) => ({ ...r, idx: r.idx ?? i, spec: !!r.spec || (!!s.late && r.id === this.myId && this.mode !== 'brawl') })), true);
    if (s.late && this.myP && this.mode === 'brawl') { this.myP.spec = true; this.respawnAt = performance.now() + 1500; }
    if (this.isHost && this.mode === 'team') this.rules.members = this._teamMembers();
  }

  /** Build / update players from a roster [{id, name, team, idx, spec}]. */
  _applyRoster(list, initial = false) {
    const seen = new Set();
    for (const r of list) {
      if (!r || typeof r.id !== 'string') continue;
      seen.add(r.id);
      let P = this.players.get(r.id);
      const isMe = r.id === this.myId;
      if (!P) {
        P = { id: r.id, name: String(r.name || r.id).slice(0, 14), idx: r.idx | 0, isMe, spec: !!r.spec };
        this.players.set(r.id, P);
        P.team = this._teamFor(r, list);
        P.side = this.mode === 'duel' ? (P.idx ? 1 : 0) : this.mode === 'team' ? (P.team === 'red' ? 1 : 0) : P.idx;
        if (isMe) {
          P.pilot = new DuelPilot(this.arena, { id: r.id, name: P.name, team: this._logicTeam(P), fallRecover: this.mode === 'brawl' });
          P.pilot.arsenal = new Arsenal(); P.pilot.index = P.side;
          this.me = P.pilot; this.myP = P; this.myTeam = P.team; this.meIdx = this.mode === 'brawl' ? P.idx : P.side;
        } else {
          P.pilot = new DuelRemote({ id: r.id, name: P.name, team: this._logicTeam(P), timing: this.net.timing('state', r.id) });
          P.pilot.index = P.side;
          if (!initial) this.hud.feed(`${P.name.toUpperCase()} JOINED${P.spec ? ' — NEXT ROUND' : ''}`, '#8dffb0');
        }
        P.handle = this.world.addPilot(P.pilot, this._colorTeam(P)); if (P.isMe) P.handle.mesh.setOutline(false);
        this.combat.targets.push(P.pilot);
      } else {
        const wasSpec = P.spec;
        P.spec = !!r.spec;
        if (r.team && r.team !== P.team && this.mode === 'team') {
          P.team = r.team; P.side = P.team === 'red' ? 1 : 0; P.pilot.team = this._logicTeam(P); P.pilot.index = P.side;
          this.world.removePilot(P.handle); P.handle = this.world.addPilot(P.pilot, this._colorTeam(P)); if (P.isMe) P.handle.mesh.setOutline(false);
          if (P.isMe) { this.myTeam = P.team; this.meIdx = P.side; for (const Q of this.players.values()) if (!Q.isMe) { this.world.removePilot(Q.handle); Q.handle = this.world.addPilot(Q.pilot, this._colorTeam(Q)); } }
        }
        if (P.isMe && wasSpec && !P.spec && this.mode === 'brawl') this.respawnAt = Math.min(this.respawnAt || Infinity, performance.now() + 800);
      }
    }
    if (!initial) for (const id of [...this.players.keys()]) if (!seen.has(id)) this._removePlayer(id, 'LEFT');
    this._refreshNames();
  }
  _teamFor(r, list) {
    if (this.mode === 'team') {
      if (r.team === 'blue' || r.team === 'red') return r.team;
      const n = { blue: 0, red: 0 };
      for (const P of this.players.values()) if (P.team) n[P.team]++;
      return n.blue <= n.red ? 'blue' : 'red';
    }
    if (this.mode === 'duel') return (r.idx | 0) === 0 ? 'blue' : 'red';
    return r.id === this.myId ? 'blue' : 'red';
  }
  /** Team used for friendly-fire checks: real team in team mode, the player id otherwise (nobody is a friend). */
  _logicTeam(P) { return this.mode === 'team' ? P.team : this.mode === 'duel' ? P.team : P.id; }
  /** Mesh colour: team mode = real team; brawl = me blue / everyone else red; duel = side. */
  _colorTeam(P) { return this.mode === 'brawl' ? (P.isMe ? 'blue' : 'red') : P.team; }
  _friends(a, b) { return this.mode === 'team' && a && b && a !== b && a.team && a.team === b.team; }
  _refreshNames() {
    const others = [...this.players.values()].filter((P) => !P.isMe);
    const foe = others.find((P) => !this._friends(this.me, P.pilot)) || others[0];
    if (foe) { this.rival = foe.pilot; this.rivalId = foe.id; this.rivalHandle = foe.handle; }
    if (!this.rival) this.rival = { alive: false, position: new THREE.Vector3(), team: 'red', update() {}, clearBuffer() {} };
    if (this.mode === 'duel' && foe) this.names = [this.myP.name, foe.name];
    if (this.mode === 'team') this.names = [TEAM_LABEL[this.myTeam], TEAM_LABEL[this.myTeam === 'blue' ? 'red' : 'blue']];
    this.meHandle = this.myP ? this.myP.handle : this.meHandle;
  }
  _byIdx(i) { for (const P of this.players.values()) if (P.idx === i) return P; return null; }
  _bySide(side) { return [...this.players.values()].filter((P) => P.side === side && !P.spec); }
  _teamMembers() { return [...this.players.values()].filter((P) => this.mode === 'team').map((P) => ({ id: P.id, side: P.side, spec: !!P.spec })); }
  _rosterPayload() { return [...this.players.values()].sort((a, b) => a.idx - b.idx).map((P) => ({ id: P.id, name: P.name, team: P.team, idx: P.idx, spec: P.spec ? 1 : 0 })); }
  _sendRoster(to) { if (this.isHost && this.net) this.net.send('d_roster', { r: this._rosterPayload() }, to); }

  /** Host: a player in the lobby asked to join the running match. Returns the roster to start them with (or null). */
  addLatePlayer(id, name) {
    if (!this.isHost || this.over || this.players.has(id)) return this.players.has(id) && !this.over ? this._rosterPayload() : null;
    const idx = Math.max(-1, ...[...this.players.values()].map((P) => P.idx)) + 1;
    const r = { id, name: String(name || id).slice(0, 14), idx, spec: this.mode !== 'brawl' };
    if (this.mode === 'team') {
      const n = { blue: 0, red: 0 };
      for (const P of this.players.values()) n[P.team]++;
      r.team = n.blue <= n.red ? 'blue' : 'red';
    }
    this._applyRoster([...this._rosterPayload(), r]);
    if (this.mode === 'team') this.rules.members = this._teamMembers();
    this._sendRoster();
    this._sendRs(true);
    return this._rosterPayload();
  }
  /** Host, before each round: late joiners leave spectator mode; team mode members refresh. */
  _hostBeforeRound() {
    let changed = false;
    if (this.mode !== 'duel') for (const P of this.players.values()) if (P.spec) { P.spec = false; changed = true; }
    if (this.mode === 'team') this.rules.members = this._teamMembers();
    if (changed) this._sendRoster();
  }

  /** A player left the match (lobby, disconnect, kick). */
  _removePlayer(id, why = 'LEFT') {
    const P = this.players.get(id);
    if (!P || P.isMe || this.disposed) return;
    if (this.mode === 'duel' && !P.spec) { this.players.delete(id); this._dropMesh(P); this._rivalLeft(P.name); return; }
    this.players.delete(id);
    this._dropMesh(P);
    this.hud.feed(`${P.name.toUpperCase()} ${why}`, '#8a8478');
    this._refreshNames();
    if (!this.isHost || this.over) return;
    const R = this.rules;
    if (this.mode === 'team') {
      R.members = this._teamMembers();
      R.reportElim(id, 'shot');
      if (!this._bySide(0).length || !this._bySide(1).length) {
        const w = this._bySide(0).length ? 0 : this._bySide(1).length ? 1 : -1;
        this._forceOver(w, 'THE OTHER TEAM LEFT');
      }
    } else if (this.mode === 'brawl') {
      if ([...this.players.values()].filter((Q) => !Q.spec).length < 2) this._forceOver(this.myP.idx, 'EVERYONE ELSE LEFT');
    }
    this._sendRoster();
    this._sendRs(true);
  }
  _dropMesh(P) {
    try { this.world.removePilot(P.handle); } catch (_) {}
    const i = this.combat.targets.indexOf(P.pilot);
    if (i >= 0) this.combat.targets.splice(i, 1);
  }
  _forceOver(winner, why) {
    const R = this.rules;
    if (R.phase === 'over') return;
    R.winner = winner; R.roundWinner = winner; R.roundReason = 'left';
    R.phase = 'over';
    this._endNote = why;
    this.onRulesEvent('over', { winner });
  }
  _onPeerBack(id) {
    const P = this.players.get(id);
    if (!P) return;
    if (P.pilot.clearBuffer) P.pilot.clearBuffer();
    this.hud.feed(`${P.name.toUpperCase()} RECONNECTED`, '#8dffb0');
    if (this.isHost) { this._sendRoster(id); this._sendRs(true); }
  }
  /** Guest: net roster changed — players gone from the room leave the match. */
  _onNetRoster(list) {
    const ids = new Set((list || []).map((r) => r.id));
    for (const id of [...this.players.keys()]) if (!ids.has(id) && id !== this.myId) this._removePlayer(id, 'DISCONNECTED');
  }

  /** Spawn candidates (validated against the arena) per side: [{p, yaw}] (team list), plus brawl spots. */
  _buildSpots() {
    const A = this.arena;
    const S = SPAWN_SPOTS[A.variant] || { team: [], brawl: [], extra: [] };
    const valid = (list) => {
      const out = [[], []];
      for (const [x, y, z] of list) {
        for (const side of [0, 1]) {
          const px = side ? -x : x, pz = side ? -z : z;
          const g = A.groundY(px, pz, y + 1.5);
          if (!Number.isFinite(g) || Math.abs(g - y) > 0.6 || A.pointInside(px, y + 1, pz, 0.5) || (A.liftAt && A.liftAt(px, g + 0.05, pz))) continue;
          out[side].push({ p: [px, g, pz], yaw: Math.atan2(px, pz) });
        }
      }
      for (const side of [0, 1]) { const sp = A.spawn(side); if (!out[side].length) out[side].push(sp); }
      return out;
    };
    this.brawlInit = valid(S.brawl);
    const all = valid([...S.team, ...S.brawl, ...S.extra]);
    this.allSpots = [...all[0], ...all[1]];
    return valid(S.team);
  }
  /** Team rounds: k-th member of a side gets the k-th spot of that side's spawn deck (sides swap each round). */
  _teamSpawn(P) {
    const deck = this.rules.sideOf(P.side);
    const mates = this._bySide(P.side).sort((a, b) => a.idx - b.idx);
    const k = Math.max(0, mates.indexOf(P));
    const list = this.spots[deck];
    return list[k % list.length] || this.arena.spawn(deck);
  }
  /** Brawl: spawn spot farthest from every living opponent (initial: spread by player index). */
  _brawlSpawn(P, initial) {
    const all = this.allSpots;
    if (initial) { const i = P.idx; const side = i % 2, list = this.brawlInit[side]; return list[Math.floor(i / 2) % list.length]; }
    let best = all[0], bd = -1;
    for (const c of all) {
      let md = 1e9;
      for (const Q of this.players.values()) {
        if (Q === P || Q.pilot.alive === false || Q.spec) continue;
        const q = Q.pilot.position;
        md = Math.min(md, Math.hypot(q.x - c.p[0], q.y - c.p[1], q.z - c.p[2]));
      }
      md += Math.random() * 4;
      if (md > bd) { bd = md; best = c; }
    }
    return best;
  }
  _spawnFor(P, initial = false) {
    const R = this.rules;
    if (this.mode === 'team') return this._teamSpawn(P);
    if (this.mode === 'brawl') return this._brawlSpawn(P, initial);
    return R.round > 0 ? R.spawnOf(P.side) : this.arena.spawn(P.side);
  }

  _on(t, type, fn) { t.addEventListener(type, fn); this._listeners.push([t, type, fn]); }

  // ------------------------------------------------------------------ UI overlays
  _buildUI() {
    const root = this.ui = document.createElement('div');
    const st = this.uiStyle = document.createElement('style');
    st.textContent = `
      .du-ui .overlay { z-index: 30; background: rgba(0,0,0,.66); }
      .du-ui .panel { text-align: center; width: min(620px, 92vw); }
      .du-ui .t { font-size: 34px; letter-spacing: .3em; font-weight: 800; }
      .du-ui .note { font-size: 12px; color: var(--cyan); margin-top: 8px; letter-spacing: .1em; }
      .du-ui .keys { columns: 1; text-align: left; display: inline-block; font-size: 12px; }
      .du-st { margin: 14px auto 6px; border-collapse: collapse; font-size: 13px; min-width: min(420px, 84vw); }
      .du-st th, .du-st td { padding: 4px 10px; } .du-st th { color: var(--dim); font-size: 10px; letter-spacing: .15em; font-weight: 400; }
      .du-st td.l { text-align: left; color: var(--dim); font-size: 11px; letter-spacing: .12em; }
      .du-st td.me { color: ${ME_HEX}; } .du-st td.them { color: ${RIVAL_HEX}; }
      .du-st tr.mine td { background: rgba(68,204,255,.08); }
    `;
    document.head.appendChild(st);
    root.className = 'du-ui';
    const modeName = this.mode === 'brawl' ? 'BRAWL' : this.mode === 'team' ? 'TEAM ROUNDS' : 'DUEL';
    this.pauseEl = document.createElement('div');
    this.pauseEl.className = 'overlay hidden';
    this.pauseEl.innerHTML = `<div class="panel">
      <div style="font-size:28px;letter-spacing:.45em;color:var(--amber)">${this.online ? 'MENU' : 'PAUSED'}</div>
      ${this.online ? `<div class="note">ONLINE ${modeName} — THE MATCH CONTINUES WHILE THIS MENU IS OPEN</div>` : ''}
      <button class="go" data-a="resume">RESUME</button><br>
      <button class="go alt" data-a="leave">${this.online ? 'LEAVE MATCH · BACK TO LOBBY' : 'QUIT TO MENU'}</button>
      <div class="keys" style="margin-top:14px">
        <div><kbd>WASD</kbd> move · <kbd>Shift</kbd> sprint (ground) / air-dash · double-tap a direction: dash (2 charges)</div>
        <div><kbd>Space</kbd> jump · hold: jetpack · near a wall in the air: wall-kick · <kbd>Ctrl</kbd>/<kbd>C</kbd> slide</div>
        <div><kbd>E</kbd> grapple (again / <kbd>Space</kbd> to let go) · LMB fire (Rail Lance: hold to charge) · RMB zoom</div>
        <div><kbd>1</kbd>–<kbd>6</kbd> weapon groups (press again: next in the group) · wheel · <kbd>Q</kbd> last weapon · <kbd>V</kbd> first / third person · <kbd>M</kbd> mute · <kbd>F3</kbd> net graph</div>
        <div>Updraft columns lift you between tiers · railings can be hopped on purpose · only the striped hazard gaps drop into the clouds${this.mode === 'brawl' ? ' (brawl: you are pulled back, −25 HP)' : ''}</div>
        ${this.multi ? '<div><kbd>Tab</kbd> (hold) scoreboard · spectating: <kbd>Space</kbd> next pilot</div>' : ''}
      </div>
      <div style="margin-top:10px;font-size:12px;color:var(--dim)"><kbd>Esc</kbd> / <kbd>P</kbd> resume</div></div>`;
    root.appendChild(this.pauseEl);
    this.endEl = document.createElement('div');
    this.endEl.className = 'overlay hidden';
    this.endEl.innerHTML = `<div class="panel"><div class="t"></div><div class="s" style="margin-top:8px;color:var(--dim);letter-spacing:.1em"></div>
      <table class="du-st"></table>
      <button class="go" data-a="again"></button><div class="status du-rs" style="font-size:12px"></div>
      <button class="go alt" data-a="menu">MENU</button></div>`;
    root.appendChild(this.endEl);
    root.addEventListener('click', (e) => {
      const b = e.target.closest && e.target.closest('[data-a]');
      if (!b || b.disabled) return;
      this.sfx.ui();
      const a = b.dataset.a;
      if (a === 'resume') this.setPaused(false);
      else if (a === 'leave') { if (this.online && this.net && !this.over) { try { this.net.send('d_left', {}); } catch (_) {} } this.exit(this.online ? 'lobby' : 'menu', this.online ? { note: 'You left the match.' } : undefined); }
      else if (a === 'menu') { if (this.online && this.net) { try { this.net.send('d_left', {}); } catch (_) {} } this.exit('menu'); }
      else if (a === 'again') this.exit(this.online ? 'lobby' : 'again');
    });
    document.body.appendChild(root);
  }

  setPaused(v) {
    if (this.over) v = false;
    this.paused = !!v;
    this.pauseEl.classList.toggle('hidden', !this.paused);
    if (this.paused) { this.controller.setEnabled(false); this.controller.exitLock(); this.sfx.stopLoops(); }
    else { this.controller.setEnabled(true); this.controller.requestLock(); }
    if (this.audio && this.audio.ctx && !this.online) this.paused ? this.audio.ctx.suspend() : this.audio.ctx.resume();
  }
  _onKey(e) {
    const typing = e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA');
    if (typing || e.repeat) return;
    if (e.code === 'KeyM' && this.audio) { this.audio.muted = !this.audio.muted; if (this.audio.muted) this.sfx.stopLoops(); }
    if (e.code === 'Tab') e.preventDefault();
    if (e.code === 'Space' && this.online && this.myP && (this.myP.spec || !this.me.alive)) this._cycleSpec();
    if ((e.code === 'Escape' || e.code === 'KeyP') && !this.over) {
      if (e.code === 'Escape' && performance.now() - this._lockLostAt < 400) return;
      this.setPaused(!this.paused);
    }
  }
  _onLockChange() {
    if (document.pointerLockElement) return;
    this._lockLostAt = performance.now();
    if (!this.paused && !this.over && !this.disposed && this._hadLock) this.setPaused(true);
    this._hadLock = false;
  }
  _cycleSpec() {
    const live = [...this.players.values()].filter((P) => !P.isMe && !P.spec && P.pilot.alive !== false);
    if (!live.length) { this.specTarget = null; return; }
    const i = live.findIndex((P) => P.id === this.specTarget);
    this.specTarget = live[(i + 1) % live.length].id;
  }

  // ------------------------------------------------------------------ main loop
  frame(now) {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this._frame);
    const dt = Math.min(0.05, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    const { world, controller, me } = this;
    if (document.pointerLockElement === controller.dom) this._hadLock = true;
    this._frames++;
    if (this._frames === 6 && this.net) this.net.announceHold(0);
    if (this.paused && !this.online) { world.render(); return; }
    const chatOpen = !!(this.uiHooks.chat && this.uiHooks.chat.isOpen);
    const canControl = !this.paused && !this.over && !chatOpen;
    if (controller.enabled !== canControl) controller.setEnabled(canControl);

    // input (crosshair ray from last frame's camera)
    const inp = controller.sample();
    controller.crosshairRay(world.camera, this._aimO, this._aimD);
    inp.aimO = [this._aimO.x, this._aimO.y, this._aimO.z]; inp.aimD = [this._aimD.x, this._aimD.y, this._aimD.z];
    const R = this.rules;
    if (this.sim) {
      const b = this.bot.think(dt, { target: me, rules: R, frozen: R.phase === 'countdown' });
      this.sim.step(dt, [{ inp, trigger: inp.fire, aimO: this._aimO, aimD: this._aimD }, { inp: b.inp, trigger: b.trigger }]);
    } else this._stepOnline(dt, inp);

    // camera (spectators / the dead in a brawl follow a living pilot) + effects
    const spec = this.online && this.myP && (this.myP.spec || (this.multi && !me.alive && now - (this._diedAt || 0) > 1800));
    let view = me;
    if (spec) {
      let T = this.specTarget && this.players.get(this.specTarget);
      if (!T || T.spec || T.pilot.alive === false) { this._cycleSpec(); T = this.specTarget && this.players.get(this.specTarget); }
      if (T) view = T.pilot;
    }
    this._viewing = view;
    controller.updateCamera(world.camera, view, this.arena, dt, { zoom: inp.zoom && me.alive && view === me, zoomFov: me.arsenal.cur === 'rail' ? 34 : 56 });
    world.setPilotVisible(this.meHandle, !(this.myP && this.myP.spec) && (view !== me || !controller.firstPerson || !me.alive));
    if (this.online) for (const P of this.players.values()) if (!P.isMe) world.setPilotVisible(P.handle, !P.spec && P.pilot.hasState !== false);
    world.drawProjectiles(this.combat.projectiles);
    world.drawFields(this.combat.fields);
    world.update(dt, view.position);
    this._syncItemsVisual();
    world.render();
    const near = this._nearestEnemy();
    this.sfx.jet(me.alive && me.jetting ? 1 : 0, near && near.alive !== false && near.jetting ? this.sfx.vol(near.position.distanceTo(world.camera.position)) : 0);
    this.sfx.charge(me.arsenal.charging ? me.arsenal.charge : 0);
    this.sfx.beam(me.alive && me.arsenal.cur === 'helix' && me.arsenal.firing && !this.paused, me._helix ? me._helix.ramp : 0);

    // HUD
    const cam = world.camera.position;
    const losTo = (p) => this.arena.lineOfSight([cam.x, cam.y, cam.z], [p.position.x, p.position.y + 1.3, p.position.z]);
    const homing = me.arsenal.cur === 'swarm' ? this.combat.pickHoming(me, this._aimO, this._aimD, DUEL_WEAPONS.swarm.cone) : null;
    const chainLock = me.arsenal.cur === 'coil' && me.alive ? this.combat.pickChain(me, this._aimO, this._aimD, DUEL_WEAPONS.coil.cone, DUEL_WEAPONS.coil.range) : null;
    const S = {
      pilot: me, arsenal: me.arsenal, aimO: this._aimO, aimD: this._aimD, rival: this.rival, rivalVisible: this.rival.alive !== false && losTo(this.rival), camera: world.camera, rules: R, names: this.names, meIdx: this.meIdx,
      dt, online: this.online, ping: this.net ? this.net.ping : null,
      path: this.net ? (this.net.state === 'reconnecting' ? 'RECONNECTING' : this.net.path ? this.net.path.type : null) : null,
      homing, chainLock, dmgRace: this._dmgRace(),
    };
    if (this.multi) {
      S.mode = this.mode;
      S.rivals = [];
      for (const P of this.players.values()) {
        if (P.isMe || P.spec || P.pilot.alive === false) continue;
        const ally = this._friends(me, P.pilot);
        S.rivals.push({ pilot: P.pilot, name: P.name, ally, visible: ally || losTo(P.pilot), color: ally ? ME_HEX : this.mode === 'team' ? TEAM_HEX[P.team] : RIVAL_HEX });
      }
      S.rival = null;
      S.brawl = this.mode === 'brawl' ? this._brawlBoard() : null;
      S.scoreboard = controller.keys.has('Tab') || (this.mode === 'brawl' && !me.alive && !this.over) ? this._scoreRows() : null;
      S.respawnIn = this.mode === 'brawl' && !me.alive && this.respawnAt ? Math.max(0, (this.respawnAt - now) / 1000) : null;
      S.spectating = spec && view !== me ? this.players.get(this.specTarget)?.name : null;
      S.specNote = this.myP.spec ? (this.mode === 'brawl' ? 'DEPLOYING SOON' : 'YOU JOIN AT THE NEXT ROUND') : this.mode === 'team' && !me.alive ? 'OUT THIS ROUND' : '';
      S.aliveN = this.mode === 'team' ? R.aliveN : null;
      S.myTeam = this.myTeam;
    }
    this.hud.update(S);
  }

  _nearestEnemy() {
    if (!this.online) return this.rival;
    let best = null, bd = Infinity;
    for (const P of this.players.values()) {
      if (P.isMe || P.spec || P.pilot.alive === false || this._friends(this.me, P.pilot)) continue;
      const d = P.pilot.position.distanceToSquared(this.me.position);
      if (d < bd) { bd = d; best = P.pilot; }
    }
    if (best) this.rival = best;
    return best;
  }

  _dmgRace() {
    const d = this.rules.dmg;
    return this.meIdx === 0 ? [d[0], d[1]] : [d[1], d[0]];
  }

  _brawlBoard() {
    const R = this.rules, rows = [];
    for (const P of this.players.values()) rows.push({ name: P.name, k: R.kills[P.idx] || 0, me: P.isMe });
    rows.sort((a, b) => b.k - a.k);
    return { rows, limit: R.fragLimit, mine: R.kills[this.myP.idx] || 0 };
  }
  _scoreRows() {
    const R = this.rules, rows = [];
    for (const P of this.players.values()) {
      const st = P.isMe ? this._myStatsSummary() : this.peerStats.get(P.id) || {};
      rows.push({
        name: P.name, me: P.isMe, team: this.mode === 'team' ? P.team : null, spec: P.spec,
        k: this.mode === 'brawl' ? R.kills[P.idx] || 0 : (P.isMe ? this.stats.kills : P.kills || 0),
        d: this.mode === 'brawl' ? R.deaths[P.idx] || 0 : (P.isMe ? this.stats.deaths : P.deaths || 0),
        dmg: Math.round(st.dmg || 0), ping: this.net ? this.net.pingOf(P.id) : null,
      });
    }
    rows.sort((a, b) => (a.team === b.team ? 0 : a.team === 'blue' ? -1 : 1) || b.k - a.k || a.d - b.d);
    return rows;
  }

  _syncItemsVisual() {
    const R = this.rules;
    for (const it of R.items) this.world.setItem(it.id, it.up);
    if (this.world.power.up !== R.power.up || this.world.power.kind !== R.power.kind) this.world.setPower(R.power.up, R.power.kind);
  }

  // ------------------------------------------------------------------ solo events (DuelSim)
  onSimEvent(type, d) {
    if (type === 'rules') return this.onRulesEvent(d.rule, d);
    if (type === 'pilot') return this.onPilotEvent(d.pilot, d);
    if (type === 'combat') return this.onCombatEvent(d.kind, d);
    if (type === 'hit') {
      const meShot = d.shooter === this.me, meHit = d.target === this.me;
      if (meShot && !d.self) {
        this.hud.hitmarker(d.killed ? 'kill' : d.head ? 'head' : 'hit');
        this.hud.damageNumber(d.point, d.dmg, d.head);
        this.sfx.hitConfirm(d.head, d.killed);
      }
      if (meHit) {
        this.hud.hurt(d.self ? null : d.shooter.position, d.dmg, this.me.aegis > 0);
        this.sfx.hurt(d.dmg, this.me.aegis > 0);
        if (d.dmg > 20) this.controller.shake = Math.min(1, this.controller.shake + d.dmg / 80);
      }
      if (d.killed) this._onElimination(d.target === this.me ? this.meIdx : 1 - this.meIdx, d.w, d.head, d.self);
    }
  }

  _onElimination(victimIdx, w, head, self) {
    const victim = victimIdx === this.meIdx ? this.me : this.rival;
    this.world.deathBurst(victim.position, victim === this.me ? this.myTeam : this.rival.team);
    const W = DUEL_WEAPONS[w];
    if (victimIdx !== this.meIdx) this.hud.feed(`${this.names[0]} ▸ ${W ? W.short : w}${head ? ' ✦' : ''} ▸ ${this.names[1]}`, ME_HEX);
    else this.hud.feed(`${self ? this.names[0] + ' ▸ SELF' : this.names[1] + ' ▸ ' + (W ? W.short : w) + (head ? ' ✦' : '')} ▸ ${this.names[0]}`, RIVAL_HEX);
  }

  /** Online kill feed line: killer ▸ weapon ▸ victim (names), coloured from my point of view. */
  _feedKill(victimId, killerId, w, head, cause) {
    const V = victimId === this.myId ? this.myP : this.players.get(victimId);
    const K = killerId ? (killerId === this.myId ? this.myP : this.players.get(killerId)) : null;
    const vn = V ? V.name : '?';
    const W = DUEL_WEAPONS[w];
    let text;
    if (cause === 'fall' && !K) text = `${vn} FELL INTO THE CLOUD SEA`;
    else if (!K || K === V) text = `${vn} ▸ SELF`;
    else text = `${K.name} ▸ ${cause === 'fall' ? 'KNOCKED OFF' : (W ? W.short : w || 'ARC')}${head ? ' ✦' : ''} ▸ ${vn}`;
    const mineGood = K && K.isMe, mineBad = V && V.isMe;
    const col = mineGood ? ME_HEX : mineBad ? RIVAL_HEX : this.mode === 'team' && K ? TEAM_HEX[K.team] : AMBER;
    this.hud.feed(text, col);
  }

  onPilotEvent(p, e) {
    const mine = p === this.me;
    const camD = p.position.distanceTo(this.world.camera.position);
    switch (e.type) {
      case 'dash': if (mine) { this.controller.addKick(9); this.sfx.dash(); } else if (camD < 40) this.sfx.dash(); break;
      case 'pad': this.world.padPulse(e.id); this.world.padLaunch(p.position); if (mine) { this.controller.addKick(10); this.sfx.pad(); } break;
      case 'jump': case 'slidejump': if (mine) this.sfx.jump(); break;
      case 'jet_on': if (mine && p.fuel > 5) this.sfx.jetStart(); break;
      case 'wallkick': if (mine) { this.sfx.wallKick(); this.controller.addKick(5); } break;
      case 'slide': if (mine) { this.sfx.slide(); this.controller.addKick(4); } break;
      case 'land': if (e.speed > 8) this.world.landDust(p.position, Math.min(1.6, e.speed / 14)); if (mine) this.sfx.land(e.speed); break;
      case 'grapple': if (mine) { this.sfx.grapple(); this.sfx.grappleZip(); this.controller.addKick(6); } break;
      case 'grapple_miss': if (mine) { this.sfx.grappleMiss(); this.hud.feed('GRAPPLE: NO SURFACE IN RANGE', '#8a8478'); } break;
      case 'barrier': this.world.barrierHit(p.position); if (mine) this.sfx.barrier(); break;
      case 'lift': if (mine) { this.sfx.lift(); this.controller.addKick(4); } break;
      case 'reserve': if (mine) { this.sfx.reserve(); this.hud.feed('RESERVE FUEL — LAND TO REFILL', AMBER); } break;
      case 'recover':
        this.world.deathBurst({ x: e.to[0], y: e.to[1], z: e.to[2] }, mine ? this.myTeam : 'red');
        if (mine) { this.sfx.recover(); this.hud.announce('RECOVERED', `PULLED BACK FROM THE CLOUD SEA · −${Math.round(e.dmg)} HP`, AMBER); this.controller.setLook(this.controller.yaw, 0); }
        break;
      case 'death':
        if (e.cause === 'fall') {
          if (mine) { this.hud.announce('FELL', 'THE CLOUD SEA TAKES YOU', '#ff4a3d'); this.sfx.roundLose(); }
          if (!this.online || !this.multi) this.hud.feed(`${mine ? this.names[0] : this.names[1]} FELL INTO THE CLOUD SEA`, mine ? RIVAL_HEX : ME_HEX);
        }
        break;
    }
  }

  onCombatEvent(type, d) {
    const cam = this.world.camera.position;
    const dist = d.pos ? (Array.isArray(d.pos) ? Math.hypot(d.pos[0] - cam.x, d.pos[1] - cam.y, d.pos[2] - cam.z) : d.pos.distanceTo(cam)) : 20;
    if (type === 'fire') {
      const mine = d.shooter === this.me;
      this.sfx.shot(d.w, mine ? 1 : this.sfx.vol(dist) * 0.9, !mine);
      if (mine && d.w === 'rail') this.controller.shake = Math.min(1, this.controller.shake + 0.35);
      if (mine && d.w === 'scatter') this.controller.shake = Math.min(1, this.controller.shake + 0.25);
    } else if (type === 'impact') this.sfx.impact(d.w, this.sfx.vol(dist) * 0.6);
    else if (type === 'bounce') { if (d.w === 'lobber') this.sfx.grenadeBounce(this.sfx.vol(dist)); else this.sfx.bounce(this.sfx.vol(dist)); }
    else if (type === 'explode') {
      if (d.w === 'flak') this.sfx.flakBurst(this.sfx.vol(dist)); else if (d.w === 'vortex') this.sfx.implode(this.sfx.vol(dist)); else this.sfx.explosion(this.sfx.vol(dist));
      if (dist < 10) this.controller.shake = Math.min(1, this.controller.shake + (10 - dist) / (d.w === 'flak' ? 22 : 14));
    } else if (type === 'field') this.sfx.fieldOpen(this.sfx.vol(dist));
    else if (type === 'zap') this.sfx.zap(this.sfx.vol(dist), d.n);
    // online: report where our own projectiles ended (or opened their field) so the mirrors detonate in the same spot
    if (this.online && this.net && (type === 'explode' || type === 'impact' || type === 'field') && d.id && !d.visual) this.net.send('d_boom', { id: d.id, p: d.pos.map((x) => Math.round(x * 100) / 100) });
  }

  _whoName(idx) { const P = this.online ? this._byIdx(idx) : null; return P ? P.name : idx === this.meIdx ? this.names[0] : this.names[1]; }
  _isMine(who) { return this.online && this.myP ? who === this.myP.idx : who === this.meIdx; }

  onRulesEvent(type, d) {
    const R = this.rules;
    switch (type) {
      case 'round':
        if (!this.sim && this.isHost) this._resetRoundLocal();
        if (this.mode === 'brawl') this.hud.announce('BRAWL', `FIRST TO ${R.fragLimit} KILLS · ${this.players.size} PILOTS`, AMBER);
        else this.hud.announce(`ROUND ${R.round}`, R.score[0] === R.roundsToWin - 1 && R.score[1] === R.roundsToWin - 1 ? (this.mode === 'team' ? 'MATCH POINT — BOTH TEAMS' : 'MATCH POINT — BOTH OF YOU') : `${this.names[0]} ${R.score[this.meIdx]} – ${R.score[1 - this.meIdx]} ${this.names[1]}`, AMBER);
        if (this.bot) this.bot.reset();
        if (this.isHost && this.net) this._sendRs(true);
        break;
      case 'tick': this.sfx.tick(d.n); this.hud.announce(String(d.n), '', '#fff3dc', true); break;
      case 'go': this.sfx.tick(0); this.hud.announce('FIGHT', '', AMBER, true); if (this.isHost && this.net) this._sendRs(true); break;
      case 'take': {
        const mine = this._isMine(d.who);
        if (mine) { this.sfx.pickup(d.kind); const W = DUEL_WEAPONS[d.item]; this.hud.feed(d.kind === 'weapon' ? `+ ${W.name}` : d.kind === 'health' ? `+${RULES.HEALTH} HEALTH` : `+${RULES.ARMOR} ARMOR`, '#8dffb0'); }
        if (this.isHost && this.net) this._sendRs(true);
        break;
      }
      case 'item_up': if (this.isHost && this.net) this._sendRs(true); break;
      case 'power_up': this.sfx.powerSpawn(); this.hud.announce(POWER_NAMES[d.kind], 'POWER-UP ONLINE — ' + this._powerWhere(), '#' + (0x1000000 + ({ over: 0xff6a3a, aegis: 0x4fe3ff, haste: 0xb6ff3a }[d.kind])).toString(16).slice(1)); if (this.isHost && this.net) this._sendRs(true); break;
      case 'power_take': {
        const mine = this._isMine(d.who);
        this.sfx.power(d.kind, mine);
        this.hud.announce(`${mine ? 'YOU HAVE' : String(this.online ? this._whoName(d.who) : this.names[1]).toUpperCase() + ' HAS'} ${POWER_NAMES[d.kind]}`, d.kind === 'over' ? 'DOUBLE DAMAGE · 10 s' : d.kind === 'haste' ? 'SPEED + FUEL · 10 s' : 'ABSORBS 100 DAMAGE', mine ? ME_HEX : RIVAL_HEX);
        if (this.isHost && this.net) this._sendRs(true);
        break;
      }
      case 'score': if (this.isHost && this.net) this._sendRs(true); break;
      case 'round_end': {
        const w = d.winner;
        if (this.mode === 'brawl') {
          const mine = w === this.myP.idx;
          this.hud.announce(w < 0 ? 'DRAW' : mine ? 'YOU WIN THE BRAWL' : `${this._whoName(w).toUpperCase()} WINS`, d.reason === 'time' ? 'TIME — MOST KILLS' : `FIRST TO ${R.fragLimit} KILLS`, mine ? ME_HEX : w < 0 ? '#e9e2d4' : RIVAL_HEX);
          if (w >= 0) (mine ? this.sfx.roundWin() : this.sfx.roundLose());
          this.stats.rounds = R.kills[this.myP.idx] || 0;
        } else {
          const mine = w === this.meIdx;
          if (w < 0) this.hud.announce('DRAW', REASON[d.reason] || '', '#e9e2d4');
          else this.hud.announce(mine ? 'ROUND WON' : 'ROUND LOST', `${this.mode === 'team' && d.reason === 'kill' ? 'TEAM WIPED' : REASON[d.reason] || ''} · ${R.score[this.meIdx]} – ${R.score[1 - this.meIdx]}`, mine ? ME_HEX : RIVAL_HEX);
          if (w >= 0) (mine ? this.sfx.roundWin() : this.sfx.roundLose());
          this.stats.rounds = R.score[this.meIdx];
        }
        if (this.isHost && this.net) this._sendRs(true);
        break;
      }
      case 'over': this._showEnd(d.winner); if (this.isHost && this.net) this._sendRs(true); break;
    }
  }
  _powerWhere() { return this.arena.variant === 'halo' ? 'MID SKY BRIDGE' : 'ON THE SPIRE CROWN'; }

  // ------------------------------------------------------------------ online
  _resetRoundLocal() {
    const R = this.rules;
    const myP = this.myP;
    const sp = this._spawnFor(myP, R.round <= 1);
    const st = this.stats;
    st._shotBase = (st._shotBase || 0) + this.me.arsenal.shots; st._hitBase = (st._hitBase || 0) + this.me.arsenal.hits;
    st._dashBase = (st._dashBase || 0) + this.me.stats.dashes; st._airBase = (st._airBase || 0) + this.me.stats.airTime;
    this.me.stats.dashes = 0; this.me.stats.airTime = 0;
    this.me.reset(sp); this.me.arsenal.reset(); this.me.setWeaponVisual('arc');
    this.controller.setLook(sp.yaw, 0);
    this.combat.clear();
    this.myHist.clear();
    this.lastAttacker = null;
    for (const P of this.players.values()) {
      if (P.isMe || P.spec) continue;
      const rsp = this._spawnFor(P, R.round <= 1);
      if (P.pilot.place) P.pilot.place(rsp.p, rsp.yaw);
      if (this.mode !== 'brawl') { P.pilot.alive = true; P.pilot.anim.dead = false; }
    }
    if (myP.spec) { this.me.alive = false; this.me.position.set(0, -500, 0); }
    this._myDied = !!myP.spec;
    this.respawnAt = this.mode === 'brawl' && myP.spec ? performance.now() + 1500 : 0;
    if (this.net) this.net.send('d_state', this._pack());
  }

  _pack() { return this.me.pack({ w: this.me.arsenal.cur, ch: this.me.arsenal.charging ? this.me.arsenal.charge : 0, firing: this.me.arsenal.firing, dt: this.me.damageTaken }); }

  _stepOnline(dt, inp) {
    const R = this.rules, me = this.me, now = performance.now(), myP = this.myP;
    // damage race for the time-out decision comes from what each victim reports taking
    if (this.mode === 'duel') {
      if (this.isHost) { R.dmg[0] = this.rival.damageTakenReported || 0; R.dmg[1] = me.damageTaken; }
    } else if (this.mode === 'team') {
      const dmg = [0, 0];
      for (const P of this.players.values()) dmg[1 - P.side] += P.isMe ? me.damageTaken : (P.pilot.damageTakenReported || 0);
      R.dmg[0] = dmg[0]; R.dmg[1] = dmg[1];
    }
    if (!this.isHost && this._lastRs) {
      // guest: advance the host's clocks locally between 'd_rs' packets
      const el = (now - this._rsRecvAt) / 1000;
      if (R.phase === 'live' || R.phase === 'countdown' || R.phase === 'end') R.t = Math.max(0, this._lastRs.t / 1000 - el);
      if (R.phase === 'live') R.clock = this._lastRs.ck / 1000 + el;
      if (this.mode === 'duel') { R.dmg[1 - this.meIdx] = this.rival.damageTakenReported || 0; R.dmg[this.meIdx] = me.damageTaken; }
      if (R.phase === 'countdown') { const n = Math.ceil(R.t); if (n !== this._lastTick && n > 0) { this._lastTick = n; this.onRulesEvent('tick', { n }); } }
    }
    const frozen = R.phase === 'countdown' || R.phase === 'over';
    if (!myP.spec) {
      me.update(dt, inp, { frozen });
      for (const e of me.events) {
        if (e.type === 'death') this._onMyDeath(e.cause === 'fall' ? 'fall' : e.cause, e);
        this.onPilotEvent(me, e);
      }
    }
    me.events.length = 0;
    // brawl respawn (owner decides when / where; everyone sees it through the state stream)
    if (this.mode === 'brawl' && !me.alive && this.respawnAt && now >= this.respawnAt && R.phase !== 'over' && !this.over) {
      const sp = this._spawnFor(myP, false);
      myP.spec = false;
      me.reset(sp); me.arsenal.reset(); me.setWeaponVisual('arc');
      this.controller.setLook(sp.yaw, 0);
      this.myHist.clear(); this._myDied = false; this.respawnAt = 0; this.lastAttacker = null;
      if (this.net) this.net.send('d_state', this._pack());
    }
    // weapons
    const A = me.arsenal;
    if (inp.slot >= 0) { if (A.selectSlot(inp.slot)) this.sfx.swap(); }
    if (inp.wheel) { if (A.cycle(inp.wheel)) this.sfx.swap(); }
    if (inp.quick) { if (A.quickSwap()) this.sfx.swap(); }
    const live = R.phase === 'live' && me.alive && !myP.spec;
    const shots = A.tick(dt, live && !!inp.fire);
    me.setWeaponVisual(A.cur);
    me.anim.firing = live && A.firing;
    if (live && inp.fireEdge && !A.has(A.cur)) this.sfx.dry();
    for (const s of shots) {
      const homing = s.w === 'swarm' ? this.combat.pickHoming(me, this._aimO, this._aimD, DUEL_WEAPONS.swarm.cone) : undefined;
      const pl = this.combat.fire(me, s.w, { aimO: this._aimO, aimD: this._aimD, charge: s.charge, homing });
      this._myLastW = s.w;
      if (pl && this.net) { pl.t = Math.round(now); if (homing) pl.hm = homing.id; this.net.send('d_fire', pl); }
    }
    // remote proxies + projectiles
    for (const P of this.players.values()) if (!P.isMe) P.pilot.update(now);
    this.combat.update(dt);
    // host rules (own pickups by proximity; guests ask)
    if (this.isHost) {
      const pl = [];
      if (!myP.spec) pl[myP.idx] = me;
      R.update(dt, pl);
    } else this._guestPickups();
    // send state
    if (me.alive) this.myHist.record(now, me.position.x, me.position.y, me.position.z); else this.myHist.clear();
    if (this.net && this.net.connected) {
      if (now - this._sentState >= this.net.stateInterval() - 1) { this._sentState = now; this.net.send('d_state', this._pack()); }
      if (this.isHost && now - this._rsSent > 1000) this._sendRs(false);
    }
  }

  _guestPickups() {
    const R = this.rules, me = this.me, now = performance.now();
    if (R.phase !== 'live' || !me.alive) return;
    this._asked = this._asked || {};
    for (const it of R.items) {
      if (!it.up || !R._near(me.position, it.p) || !R.canTake(1, it.id, me)) continue;
      if (now - (this._asked[it.id] || 0) < 400) continue;
      this._asked[it.id] = now;
      this.net.send('d_take', { id: it.id }, 'p0');
    }
    if (R.power.up && R._near(me.position, R.power.p) && now - (this._asked.pw || 0) > 400) { this._asked.pw = now; this.net.send('d_take', { pw: 1 }, 'p0'); }
  }

  _sendRs(force) {
    if (!this.net || !this.isHost) return;
    this._rsSent = performance.now();
    this.net.send('d_rs', this.rules.pack());
  }

  _onMyDeath(cause, e) {
    if (this._myDied) return;
    this._myDied = true;
    this._diedAt = performance.now();
    this.world.deathBurst(this.me.position, this.myTeam);
    // who gets the kill: the shooter; a fall shortly after being hit credits the last attacker (brawl / team)
    let by = e && e.by;
    const la = this.lastAttacker;
    if (!by && la && performance.now() - la.t < FALL_CREDIT_MS && (this.multi || cause !== 'fall') && cause !== 'self') by = la.id;
    if (cause === 'self') by = null;
    const w = (e && e.w) || (la && la.w) || null;
    if (this.net) this.net.send('d_died', { cause: cause || 'shot', w, head: !!(e && e.head), by: by || null });
    this.stats.deaths++;
    if (this.multi) this._feedKill(this.myId, by, w || 'arc', !!(e && e.head), cause);
    else if (cause !== 'fall') this._onElimination(this.meIdx, this._lastHitW || 'arc', this._lastHitHead, cause === 'self');
    if (this.mode === 'brawl') { this.respawnAt = performance.now() + RULES.BRAWL_RESPAWN * 1000; this.hud.announce('ELIMINATED', `RESPAWN IN ${RULES.BRAWL_RESPAWN} s`, RIVAL_HEX); }
    if (this.mode === 'team') this.hud.announce('ELIMINATED', 'SPECTATING YOUR TEAM — SPACE: NEXT PILOT', RIVAL_HEX);
    if (this.isHost) this._hostDeath(this.myId, by, cause);
  }

  /** Host: book a death (rules). */
  _hostDeath(victimId, killerId, cause) {
    const R = this.rules;
    const V = victimId === this.myId ? this.myP : this.players.get(victimId);
    if (!V) return;
    if (this.mode === 'duel') { R.reportDeath(V.side, cause === 'fall' ? 'fall' : 'shot'); return; }
    if (this.mode === 'team') { R.reportElim(victimId, cause === 'fall' ? 'fall' : 'shot'); this._sendRs(true); return; }
    const K = killerId ? (killerId === this.myId ? this.myP : this.players.get(killerId)) : null;
    R.reportKill(V.idx, K && K !== V ? K.idx : -1);
  }

  /** Our shot hit something (online): a remote pilot -> claim the hit (sent to the victim); ourselves (rocket splash) -> apply. */
  onLocalHit(h) {
    if (this.rules.phase !== 'live') return;
    if (h.target === this.me) {
      const res = this.me.damage(h.dmg, { w: h.w, cause: 'self' });
      if (h.kb) this.me.applyImpulse(h.kb[0], h.kb[1], h.kb[2]);
      this.hud.hurt(null, res.taken, this.me.aegis > 0); this.sfx.hurt(res.taken, this.me.aegis > 0);
      this._lastHitW = h.w; this._lastHitHead = false;
      return;
    }
    const T = h.target;
    if (!T || T.alive === false || !T.isRemote) return;
    if (this._friends(this.me, T)) return; // no friendly fire
    const est = Math.min(h.dmg, T.hp + (T.armor || 0) + (T.aegis || 0));
    this.hud.hitmarker(h.head ? 'head' : 'hit');
    this.hud.damageNumber(h.point, h.dmg, h.head);
    this.sfx.hitConfirm(h.head, false);
    this.stats.dmg += est; if (h.head) this.stats.heads++;
    if (this.net) this.net.send('d_hit', { dmg: Math.round(h.dmg * 10) / 10, w: h.w, head: h.head ? 1 : 0, p: h.point.map((x) => Math.round(x * 100) / 100), kb: (h.kb || [0, 0, 0]).map((x) => Math.round(x * 100) / 100), rt: Math.round(T.renderT) }, T.id);
  }

  onNet(type, p, from) {
    if (this.disposed) return;
    const R = this.rules;
    const P = this.players.get(from);
    switch (type) {
      case 'd_state':
        if (P && !P.isMe) P.pilot.pushState(p, performance.now());
        break;
      case 'd_fire': {
        if (!P || P.isMe || !p || !DUEL_WEAPONS[p.w]) break;
        const o = arr3(p.o), d = arr3(p.d);
        if (!o || !d) break;
        const oneWay = (this.isHost || from === 'p0') ? (this.net.links.get(this.isHost ? from : 'p0')?.clock.oneWay || 40) : ((this.net.ping || 80) + (this.net.pingOf(from) || 80)) / 4;
        const ff = Math.min(0.25, oneWay / 1000);
        let homing = null;
        if (p.hm) homing = p.hm === this.myId || p.hm === 1 ? this.me : (this.players.get(p.hm) || {}).pilot || null;
        this.combat.fire(P.pilot, p.w, { muzzle: v3(o), dir: v3(d), seed: p.sd >>> 0, charge: num(p.ch, p.w === 'helix' ? 0 : 1), visual: true, id: p.id | 0, homing, fastForward: ff,
          chainIds: Array.isArray(p.ct) ? p.ct.slice(0, 4).map(String) : undefined });
        break;
      }
      case 'd_boom': { const pt = arr3(p && p.p); this.combat.detonateRemote(p && p.id | 0, pt); break; }
      case 'd_hit': if (P) this._onRemoteHit(p, P); break;
      case 'd_died': {
        if (!P || P.isMe) break;
        P.pilot.alive = false;
        this.world.deathBurst(P.pilot.position, this._colorTeam(P));
        const cause = p && p.cause, by = p && typeof p.by === 'string' ? p.by : null, w = (p && p.w) || null;
        P.deaths = (P.deaths || 0) + 1;
        if (this.mode === 'duel') {
          if (cause === 'fall') this.hud.feed(`${this.names[1]} FELL INTO THE CLOUD SEA`, ME_HEX);
          else { this.hud.hitmarker('kill'); this.sfx.hitConfirm(false, true); this._onElimination(1 - this.meIdx, w || this._myLastW || 'arc', !!(p && p.head), cause === 'self'); }
          if (cause !== 'fall' && cause !== 'self') this.stats.kills++;
        } else {
          this._feedKill(from, by, w || 'arc', !!(p && p.head), cause);
          if (by === this.myId) { this.stats.kills++; this.hud.hitmarker('kill'); this.sfx.hitConfirm(false, true); this.hud.announce('ELIMINATED ' + P.name.toUpperCase(), '', ME_HEX); }
          else if (by) { const K = this.players.get(by); if (K) K.kills = (K.kills || 0) + 1; }
        }
        if (this.isHost) this._hostDeath(from, by, cause);
        break;
      }
      case 'd_rs': if (!this.isHost && from === 'p0') this._applyRs(p); break;
      case 'd_roster': if (!this.isHost && from === 'p0' && p && Array.isArray(p.r)) this._applyRoster(p.r.slice(0, 8).map((r) => ({ id: String(r.id), name: String(r.name || r.id).slice(0, 14), team: r.team === 'red' ? 'red' : r.team === 'blue' ? 'blue' : null, idx: r.idx | 0, spec: !!r.spec }))); break;
      case 'd_take': if (this.isHost && P) this._hostGrant(p, P); break;
      case 'd_pk': if (!this.isHost && from === 'p0') this._guestGranted(p); break;
      case 'd_stats': {
        const st = p && typeof p === 'object' ? p : null;
        if (P) this.peerStats.set(from, st);
        if (this.mode === 'duel') this.rivalStats = st;
        if (this.over) this._renderStats();
        break;
      }
      case 'd_sync': if (this.isHost) { this._sendRoster(from); this._sendRs(true); } break;
      case 'd_left': this._removePlayer(from, 'LEFT THE MATCH'); break;
    }
  }

  /** Victim side: lag-compensated plausibility check, then apply damage + knockback. */
  _onRemoteHit(p, P) {
    const me = this.me;
    if (!p || !me.alive || this.rules.phase !== 'live' || this.myP.spec) return;
    if (P && this._friends(me, P.pilot)) return;
    const dmg = Math.min(400, Math.max(0, num(p.dmg)));
    const pos = arr3(p.p);
    const now = performance.now();
    // shooter claims the hit point; we were within ~2.5 m of it at the (rewound) time they saw us
    const chk = validateHit(this.myHist, pos || [me.position.x, me.position.y + 1, me.position.z], Number.isFinite(+p.rt) ? +p.rt : undefined, now, 3.2 + (SPLASH_W.has(p.w) ? 4 : 0));
    if (!chk.ok) { this.netRejects++; return; }
    this.netAccepts++;
    this._lastHitW = DUEL_WEAPONS[p.w] ? p.w : 'arc'; this._lastHitHead = !!p.head;
    if (P) this.lastAttacker = { id: P.id, t: now, w: this._lastHitW };
    const res = me.damage(dmg, { w: this._lastHitW, head: !!p.head, cause: 'shot' });
    const kb = arr3(p.kb);
    if (kb) me.applyImpulse(clampK(kb[0]), clampK(kb[1]), clampK(kb[2]));
    this.hud.hurt(P ? P.pilot.position : this.rival.position, res.taken, me.aegis > 0);
    this.sfx.hurt(res.taken, me.aegis > 0);
    if (res.taken > 20) this.controller.shake = Math.min(1, this.controller.shake + res.taken / 80);
    for (const e of me.events) if (e.type === 'death') this._onMyDeath('shot', { w: this._lastHitW, head: !!p.head, by: P ? P.id : null });
    me.events = me.events.filter((e) => e.type !== 'death');
  }

  _hostGrant(p, P) {
    const R = this.rules;
    if (!p || R.phase !== 'live' || P.pilot.alive === false || P.spec) return;
    const rp = P.pilot.position;
    if (p.pw) {
      if (!R.power.up || Math.hypot(rp.x - R.power.p[0], rp.y - R.power.p[1], rp.z - R.power.p[2]) > 4) return;
      const kind = R.takePower(P.idx, null);
      if (kind) this.net.send('d_pk', { pw: kind }, P.id);
      return;
    }
    const it = R.items[p.id | 0];
    if (!it || !it.up || Math.hypot(rp.x - it.p[0], rp.y - it.p[1], rp.z - it.p[2]) > 4) return;
    if (R.take(P.idx, it.id, null)) this.net.send('d_pk', { id: it.id }, P.id);
  }
  _guestGranted(p) {
    const R = this.rules, me = this.me;
    if (!p || !me.alive) return;
    const who = this.myP.idx;
    if (p.pw && RULES.POWER_KINDS.includes(p.pw)) { applyPower(me, p.pw); this.onRulesEvent('power_take', { who, kind: p.pw }); return; }
    const it = R.items[p.id | 0];
    if (!it) return;
    applyItem(me, it);
    it.up = false;
    this.onRulesEvent('take', { who, id: it.id, kind: it.kind, item: it.item });
  }

  _applyRs(s) {
    const R = this.rules;
    const prevPhase = R.phase, prevRound = R.round, prevPower = R.power.up;
    R.apply(s);
    this._lastRs = { t: num(s.t), ck: num(s.ck) }; this._rsRecvAt = performance.now();
    if (R.round !== prevRound) { this._resetRoundLocal(); this.onRulesEvent('round', {}); this._lastTick = null; }
    if (R.phase !== prevPhase) {
      if (R.phase === 'live' && prevPhase === 'countdown') this.onRulesEvent('go', {});
      if (R.phase === 'end') this.onRulesEvent('round_end', { winner: R.roundWinner, reason: R.roundReason, score: R.score.slice() });
      if (R.phase === 'over') this.onRulesEvent('over', { winner: R.winner });
    }
    if (R.power.up && !prevPower) this.onRulesEvent('power_up', { kind: R.power.kind });
  }

  _rivalLeft(name) {
    const nm = String(name || this.names[1]).toUpperCase();
    if (this.over) { const rs = this.endEl.querySelector('.du-rs'); if (rs) rs.textContent = `${nm} LEFT`; return; }
    this.over = true;
    this._showEndScreen('RIVAL LEFT', AMBER, `${nm} LEFT THE DUEL`);
  }

  onDisconnected(reason) {
    if (this.disposed || this._gone) return;
    this._gone = true;
    this.net = null;
    for (const P of this.players.values()) if (!P.isMe) P.pilot.alive = false;
    if (this.over) { const rs = this.endEl.querySelector('.du-rs'); if (rs) rs.textContent = 'CONNECTION LOST'; const b = this.endEl.querySelector('[data-a="again"]'); b.disabled = true; return; }
    this.over = true;
    const hostGone = /host left/i.test(reason || '');
    this._showEndScreen(hostGone ? 'HOST LEFT' : 'CONNECTION LOST', '#ff4a3d', hostGone ? 'The host left — the match is over for everyone.' : (reason || 'The connection to the host was lost.') + ' Reconnecting did not succeed within 20 s.');
    const b = this.endEl.querySelector('[data-a="again"]'); b.disabled = true;
  }

  onReconnected() {
    if (this.disposed || !this.net) return;
    this.linkDown = false;
    for (const P of this.players.values()) if (!P.isMe && P.pilot.clearBuffer) P.pilot.clearBuffer();
    this.net.send('d_state', this._pack());
    if (this.isHost) this._sendRs(true);
    else this.net.send('d_sync', { alive: this.me.alive ? 1 : 0, round: this.rules.round }, 'p0');
    if (this.over) this._sendStats();
  }

  // ------------------------------------------------------------------ end of match
  _myStatsSummary() {
    const st = this.sim ? this.sim.stats[0] : this.stats;
    const me = this.me;
    const shots = this.sim ? st.shots : (st._shotBase || 0) + me.arsenal.shots;
    const hits = this.sim ? st.hits : (st._hitBase || 0) + me.arsenal.hits;
    const dashes = this.sim ? st.dashes : (st._dashBase || 0) + me.stats.dashes;
    const air = this.sim ? st.air : (st._airBase || 0) + me.stats.airTime;
    const R = this.rules;
    const kills = this.mode === 'brawl' && this.myP ? R.kills[this.myP.idx] || 0 : st.kills;
    return { acc: shots ? Math.round(hits / shots * 100) : 0, dmg: Math.round(st.dmg), kills, deaths: st.deaths, dashes, air: Math.round(air), heads: st.heads, rounds: this.mode === 'brawl' ? kills : R.score[this.meIdx] };
  }
  _rivalStatsSummary() {
    if (this.sim) {
      const st = this.sim.stats[1];
      return { acc: st.shots ? Math.round(st.hits / st.shots * 100) : 0, dmg: Math.round(st.dmg), kills: st.kills, deaths: st.deaths, dashes: st.dashes, air: Math.round(st.air), heads: st.heads, rounds: this.rules.score[1] };
    }
    return this.rivalStats;
  }
  _sendStats() { if (this.net) this.net.send('d_stats', this._myStatsSummary()); }

  _showEnd(winner) {
    if (this.over && this._endShown) return;
    this.over = true;
    const R = this.rules;
    this._sendStats();
    if (this.mode === 'brawl') {
      const won = winner === this.myP.idx;
      if (this.audio) won ? this.audio.victory() : this.audio.defeat();
      const W = winner >= 0 ? this._byIdx(winner) : null;
      this._showEndScreen(won ? 'VICTORY' : winner < 0 ? 'DRAW' : 'DEFEAT', won ? 'var(--amber)' : winner < 0 ? '#e9e2d4' : 'var(--red)',
        `${this._endNote ? this._endNote + ' · ' : ''}${W ? W.name.toUpperCase() + ' WINS THE BRAWL' : 'NO WINNER'} · ${this.arena.info.name}`);
      return;
    }
    const won = winner === this.meIdx;
    if (this.audio) won ? this.audio.victory() : this.audio.defeat();
    this._showEndScreen(won ? 'VICTORY' : 'DEFEAT', won ? 'var(--amber)' : 'var(--red)', `${this._endNote ? this._endNote + ' · ' : ''}${this.names[0].toUpperCase()} ${R.score[this.meIdx]} – ${R.score[1 - this.meIdx]} ${this.names[1].toUpperCase()} · ${this.arena.info.name}`);
  }
  _showEndScreen(title, color, sub) {
    this._endShown = true;
    this.sfx.stopLoops();
    const t = this.endEl.querySelector('.t'); t.textContent = title; t.style.color = color;
    this.endEl.querySelector('.s').textContent = sub;
    const again = this.endEl.querySelector('[data-a="again"]');
    again.textContent = this.online ? 'REMATCH · BACK TO LOBBY' : 'REMATCH';
    this.endEl.querySelector('.du-rs').textContent = this.online ? (this.multi ? 'EVERYONE READIES UP IN THE LOBBY FOR A REMATCH' : 'BOTH PILOTS READY UP IN THE LOBBY FOR A REMATCH') : '';
    this._renderStats();
    this.pauseEl.classList.add('hidden');
    this.endEl.classList.remove('hidden');
    this.controller.setEnabled(false); this.controller.exitLock();
    if (this.uiHooks.chat && this.uiHooks.chat.close) this.uiHooks.chat.close();
  }
  _renderStats() {
    const tb = this.endEl.querySelector('.du-st');
    if (this.multi) {
      const rows = this._scoreRows();
      tb.innerHTML = `<tr><th style="text-align:left">PILOT</th>${this.mode === 'team' ? '<th>TEAM</th>' : ''}<th>KILLS</th><th>DEATHS</th><th>DAMAGE</th><th>ACC</th></tr>` +
        rows.map((r) => {
          const st = r.me ? this._myStatsSummary() : this.peerStats.get([...this.players.values()].find((P) => P.name === r.name)?.id) || {};
          return `<tr class="${r.me ? 'mine' : ''}"><td style="text-align:left;color:${r.me ? ME_HEX : r.team ? TEAM_HEX[r.team] : '#e9e2d4'}">${esc(String(r.name).toUpperCase())}</td>${this.mode === 'team' ? `<td style="color:${TEAM_HEX[r.team] || '#ccc'}">${TEAM_LABEL[r.team] || ''}</td>` : ''}<td>${r.k}</td><td>${r.d}</td><td>${Math.round(num(st.dmg))}</td><td>${st.acc != null ? Math.round(num(st.acc)) + '%' : '—'}</td></tr>`;
        }).join('');
      return;
    }
    const a = this._myStatsSummary(), b = this._rivalStatsSummary();
    const rows = [['ROUNDS', 'rounds'], ['DAMAGE DEALT', 'dmg'], ['ACCURACY', 'acc', '%'], ['HEADSHOTS', 'heads'], ['ELIMINATIONS', 'kills'], ['DASHES', 'dashes'], ['AIRTIME', 'air', ' s']];
    tb.innerHTML = `<tr><th></th><th>${esc(this.names[0].toUpperCase())}</th><th>${esc(this.names[1].toUpperCase())}</th></tr>` +
      rows.map(([l, k, u = '']) => `<tr><td class="l">${l}</td><td class="me">${a[k] ?? '—'}${a[k] != null ? u : ''}</td><td class="them">${b && b[k] != null ? esc(String(num(b[k]))) + u : '—'}</td></tr>`).join('');
  }

  netExtra() {
    if (this.multi) {
      const parts = [...this.players.values()].filter((P) => !P.isMe).map((P) => `${P.id} ${P.pilot.interpMode || '-'}`);
      return `${this.mode.toUpperCase()} ${this.players.size}p · ${parts.join(' · ')}\nHITS   ok ${this.netAccepts} / rejected ${this.netRejects} · proj ${this.combat.projectiles.length}`;
    }
    return `DUEL  rival ${this.rival.interpMode || '-'} · err ${this.rival.smoother ? this.rival.smoother.magnitude.toFixed(2) : '0'} m · hits ok ${this.netAccepts} / rejected ${this.netRejects} · proj ${this.combat.projectiles.length}`;
  }

  exit(why = 'menu', extra) {
    if (this.disposed) return;
    this.dispose();
    if (this.onExit) setTimeout(() => this.onExit(why, extra), 0);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    for (const [t, type, fn] of this._listeners) { try { t.removeEventListener(type, fn); } catch (_) {} }
    this._listeners.length = 0;
    try { this.sfx.stopLoops(); } catch (_) {}
    try { this.controller.dispose(); } catch (_) {}
    try { this.hud.dispose(); } catch (_) {}
    try { this.ui.remove(); this.uiStyle.remove(); } catch (_) {}
    try { this.world.dispose(); } catch (e) { console.warn('duel world dispose', e); }
    if (document.pointerLockElement) document.exitPointerLock();
    if (this.audio && this.audio.ctx && this.audio.ctx.state === 'suspended') this.audio.ctx.resume();
    if (window.__duel === this) window.__duel = null;
  }
}

function clampK(x) { return Math.max(-30, Math.min(30, x)); }

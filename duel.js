// STARFALL: SKYFALL DUEL — mode controller: 1v1 jetpack arena duel, solo vs a bot or online vs a friend.
// Runs its own RAF loop (main.js's starfighter loop is idle while a duel is active).
// Online model: each peer simulates its own pilot (owner-authoritative movement, 30 Hz 'd_state'), shots are
// shooter-authoritative ('d_hit' validated loosely by the victim against its own pose history), projectiles are
// simulated by the shooter and mirrored visually by the other side ('d_fire' spawn + 'd_boom' detonation), and the
// host owns rounds / pickups / power-ups ('d_rs' state, 'd_take' -> 'd_pk').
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

const STATE_MS = 1000 / 30;
const ME_HEX = '#44ccff', RIVAL_HEX = '#ff5533', AMBER = '#ffb347';
const v3 = (a) => new THREE.Vector3(+a[0] || 0, +a[1] || 0, +a[2] || 0);
const num = (x, d = 0) => (Number.isFinite(+x) ? +x : d);
const arr3 = (a) => Array.isArray(a) && a.length >= 3 && a.slice(0, 3).every((x) => Number.isFinite(+x)) ? [+a[0], +a[1], +a[2]] : null;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const REASON = { kill: 'ELIMINATION', fall: 'FELL INTO THE CLOUD SEA', time: 'TIME — MOST DAMAGE DEALT', self: 'SELF-ELIMINATION' };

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
    this.meIdx = this.online && !this.isHost ? 1 : 0;
    this.names = [String(settings.name || 'PILOT').slice(0, 14), String(settings.rivalName || (this.online ? 'RIVAL' : BOT_LEVELS[settings.difficulty || 'normal'].name + ' BOT')).slice(0, 14)];
    this.disposed = false; this.paused = false; this.over = false;
    this._listeners = [];
    this._sentState = -1e9; this._rsSent = -1e9;
    this._frames = 0;
    this.myHist = new PoseHistory();
    this.netAccepts = 0; this.netRejects = 0;
    this.stats = newMatchStats(); this.rivalStats = null;
    this._sentDmg = 0;
    this._lockLostAt = -1e9; this._hadLock = false;
    this._aimO = new THREE.Vector3(); this._aimD = new THREE.Vector3();
    this._lastRs = null; this._rsRecvAt = 0;
  }

  // ------------------------------------------------------------------ setup
  init() {
    const s = this.settings;
    const arena = this.arena = new DuelArena(ARENAS[s.arena] ? s.arena : 'sunspire');
    const world = this.world = new DuelWorld(this.container, arena);
    const myTeam = this.meIdx === 0 ? 'blue' : 'red', rivalTeam = this.meIdx === 0 ? 'red' : 'blue';
    this.myTeam = myTeam;
    if (!this.online) {
      // solo: both pilots simulated locally by DuelSim (player = 0, bot = 1)
      this.sim = new DuelSim(arena, { roundsToWin: s.roundsToWin, names: this.names, teams: [myTeam, rivalTeam], fx: world.fxHooks, bots: [0, 1] });
      this.me = this.sim.pilots[0]; this.rival = this.sim.pilots[1];
      this.combat = this.sim.combat; this.rules = this.sim.rules;
      this.bot = new DuelBot(this.rival, arena, s.difficulty || 'normal', { nav: DuelNav.for(arena) });
      this.sim.onEvent = (t, d) => { try { this.onSimEvent(t, d); } catch (e) { console.error('duel event', t, e); } };
    } else {
      this.me = new DuelPilot(arena, { id: this.isHost ? 'host' : 'guest', name: this.names[0], team: myTeam });
      this.me.arsenal = new Arsenal(); this.me.index = this.meIdx;
      this.rival = new DuelRemote({ id: this.isHost ? 'guest' : 'host', name: this.names[1], team: rivalTeam, timing: this.net.timing('state') });
      this.rival.index = 1 - this.meIdx;
      this.combat = new DuelCombat(arena, {
        targets: [this.me, this.rival], fx: world.fxHooks,
        onHit: (h) => this.onLocalHit(h),
        onEvent: (t, d) => { try { this.onCombatEvent(t, d); } catch (e) { console.error(e); } },
      });
      this.rules = new DuelRules(arena, { roundsToWin: s.roundsToWin, onEvent: (t, d) => { try { this.onRulesEvent(t, d); } catch (e) { console.error('rules', t, e); } } });
    }
    this.meHandle = world.addPilot(this.me, myTeam);
    this.rivalHandle = world.addPilot(this.rival, rivalTeam);
    const ctl = this.controller = new DuelController(world.renderer.domElement);
    this.hud = new DuelHUD();
    this._buildUI();
    this._on(window, 'keydown', (e) => this._onKey(e));
    this._on(document, 'pointerlockchange', () => this._onLockChange());
    if (this.net) {
      this._on(this.net, 'message', (e) => { try { this.onNet(e.detail.type, e.detail.payload); } catch (err) { console.error('duel net', err); } });
      this._on(this.net, 'disconnected', (e) => this.onDisconnected(e.detail && e.detail.reason));
      this._on(this.net, 'reconnecting', () => { this.linkDown = true; });
      this._on(this.net, 'reconnected', () => this.onReconnected());
    }
    // silence any starfighter engine hum left over from an earlier match
    try { const A = this.audio, t = A.ctx.currentTime; for (const g of [A.engGain, A.engOscGain, A.boostGain, A.warnGain]) g && g.gain.setTargetAtTime(0, t, 0.05); } catch (_) {}
    try { world.renderer.compile(world.scene, world.camera); } catch (_) {}
    // start
    if (this.isHost) { if (this.sim) this.sim.start(); else this.rules.startMatch(); }
    else this._resetRoundLocal();
    const intro = this.online ? `DUEL vs ${this.names[1].toUpperCase()}` : `DUEL vs ${this.names[1].toUpperCase()}`;
    this.hud.feed(`${intro} — FIRST TO ${this.rules.roundsToWin} ROUNDS · ${arena.info.name}`);
    this.last = performance.now();
    this._frame = (t) => this.frame(t);
    this.raf = requestAnimationFrame(this._frame);
    window.__duel = this;
  }

  _on(t, type, fn) { t.addEventListener(type, fn); this._listeners.push([t, type, fn]); }

  // ------------------------------------------------------------------ UI overlays
  _buildUI() {
    const root = this.ui = document.createElement('div');
    const st = this.uiStyle = document.createElement('style');
    st.textContent = `
      .du-ui .overlay { z-index: 30; background: rgba(0,0,0,.66); }
      .du-ui .panel { text-align: center; width: min(560px, 92vw); }
      .du-ui .t { font-size: 34px; letter-spacing: .3em; font-weight: 800; }
      .du-ui .note { font-size: 12px; color: var(--cyan); margin-top: 8px; letter-spacing: .1em; }
      .du-ui .keys { columns: 1; text-align: left; display: inline-block; font-size: 12px; }
      .du-st { margin: 14px auto 6px; border-collapse: collapse; font-size: 13px; min-width: min(420px, 84vw); }
      .du-st th, .du-st td { padding: 4px 10px; } .du-st th { color: var(--dim); font-size: 10px; letter-spacing: .15em; font-weight: 400; }
      .du-st td.l { text-align: left; color: var(--dim); font-size: 11px; letter-spacing: .12em; }
      .du-st td.me { color: ${ME_HEX}; } .du-st td.them { color: ${RIVAL_HEX}; }
    `;
    document.head.appendChild(st);
    root.className = 'du-ui';
    this.pauseEl = document.createElement('div');
    this.pauseEl.className = 'overlay hidden';
    this.pauseEl.innerHTML = `<div class="panel">
      <div style="font-size:28px;letter-spacing:.45em;color:var(--amber)">${this.online ? 'MENU' : 'PAUSED'}</div>
      ${this.online ? '<div class="note">ONLINE DUEL — THE ROUND CONTINUES WHILE THIS MENU IS OPEN</div>' : ''}
      <button class="go" data-a="resume">RESUME</button><br>
      <button class="go alt" data-a="leave">${this.online ? 'LEAVE MATCH · BACK TO LOBBY' : 'QUIT TO MENU'}</button>
      <div class="keys" style="margin-top:14px">
        <div><kbd>WASD</kbd> move · <kbd>Shift</kbd> sprint (ground) / air-dash · double-tap a direction: dash (2 charges)</div>
        <div><kbd>Space</kbd> jump · hold: jetpack · near a wall in the air: wall-kick · <kbd>Ctrl</kbd>/<kbd>C</kbd> slide</div>
        <div><kbd>E</kbd> grapple (again / <kbd>Space</kbd> to let go) · LMB fire (Rail Lance: hold to charge) · RMB zoom</div>
        <div><kbd>1</kbd>–<kbd>6</kbd> / wheel weapons · <kbd>Q</kbd> last weapon · <kbd>V</kbd> first / third person · <kbd>M</kbd> mute · <kbd>F3</kbd> net graph</div>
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
      else if (a === 'leave') { if (this.online && this.net && !this.over) { try { this.net.send('d_left', {}); } catch (_) {} } this.exit(this.online ? 'lobby' : 'menu', this.online ? { note: 'You left the duel.' } : undefined); }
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

    // camera + effects
    controller.updateCamera(world.camera, me, this.arena, dt, { zoom: inp.zoom && me.alive, zoomFov: me.arsenal.cur === 'rail' ? 34 : 56 });
    world.setPilotVisible(this.meHandle, !controller.firstPerson || !me.alive);
    world.drawProjectiles(this.combat.projectiles);
    world.update(dt, me.position);
    this._syncItemsVisual();
    world.render();
    this.sfx.jet(me.alive && me.jetting ? 1 : 0, this.rival.alive !== false && this.rival.jetting ? this.sfx.vol(this.rival.position.distanceTo(world.camera.position)) : 0);
    this.sfx.charge(me.arsenal.charging ? me.arsenal.charge : 0);

    // HUD
    const vis = this.rival.alive !== false && this.arena.lineOfSight([world.camera.position.x, world.camera.position.y, world.camera.position.z], [this.rival.position.x, this.rival.position.y + 1.3, this.rival.position.z]);
    const homing = me.arsenal.cur === 'swarm' ? this.combat.pickHoming(me, this._aimO, this._aimD, DUEL_WEAPONS.swarm.cone) : null;
    this.hud.update({
      pilot: me, arsenal: me.arsenal, rival: this.rival, rivalVisible: vis, camera: world.camera, rules: R, names: this.names, meIdx: this.meIdx,
      dt, online: this.online, ping: this.net ? this.net.ping : null,
      path: this.net ? (this.net.state === 'reconnecting' ? 'RECONNECTING' : this.net.path ? this.net.path.type : null) : null,
      homing, dmgRace: this._dmgRace(),
    });
  }

  _dmgRace() {
    const d = this.rules.dmg;
    return this.meIdx === 0 ? [d[0], d[1]] : [d[1], d[0]];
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
      case 'death':
        if (e.cause === 'fall') {
          if (mine) { this.hud.announce('FELL', 'THE CLOUD SEA TAKES YOU', '#ff4a3d'); this.sfx.roundLose(); }
          this.hud.feed(`${mine ? this.names[0] : this.names[1]} FELL INTO THE CLOUD SEA`, mine ? RIVAL_HEX : ME_HEX);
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
    else if (type === 'bounce') this.sfx.bounce(this.sfx.vol(dist));
    else if (type === 'explode') { this.sfx.explosion(this.sfx.vol(dist)); if (dist < 10) this.controller.shake = Math.min(1, this.controller.shake + (10 - dist) / 14); }
    // online: report where our own projectiles ended so the mirror detonates in the same spot
    if (this.online && this.net && (type === 'explode' || type === 'impact') && d.id && !d.visual) this.net.send('d_boom', { id: d.id, p: d.pos.map((x) => Math.round(x * 100) / 100) });
  }

  onRulesEvent(type, d) {
    const R = this.rules;
    switch (type) {
      case 'round':
        if (!this.sim && this.isHost) this._resetRoundLocal();
        this.hud.announce(`ROUND ${R.round}`, R.score[0] === R.roundsToWin - 1 && R.score[1] === R.roundsToWin - 1 ? 'MATCH POINT — BOTH OF YOU' : `${this.names[0]} ${R.score[this.meIdx]} – ${R.score[1 - this.meIdx]} ${this.names[1]}`, AMBER);
        if (this.bot) this.bot.reset();
        if (this.isHost && this.net) this._sendRs(true);
        break;
      case 'tick': this.sfx.tick(d.n); this.hud.announce(String(d.n), '', '#fff3dc', true); break;
      case 'go': this.sfx.tick(0); this.hud.announce('FIGHT', '', AMBER, true); if (this.isHost && this.net) this._sendRs(true); break;
      case 'take': {
        const mine = d.who === this.meIdx;
        if (mine) { this.sfx.pickup(d.kind); const W = DUEL_WEAPONS[d.item]; this.hud.feed(d.kind === 'weapon' ? `+ ${W.name}` : d.kind === 'health' ? `+${RULES.HEALTH} HEALTH` : `+${RULES.ARMOR} ARMOR`, '#8dffb0'); }
        if (this.isHost && this.net) this._sendRs(true);
        break;
      }
      case 'item_up': if (this.isHost && this.net) this._sendRs(true); break;
      case 'power_up': this.sfx.powerSpawn(); this.hud.announce(POWER_NAMES[d.kind], 'POWER-UP ONLINE — ' + this._powerWhere(), '#' + (0x1000000 + ({ over: 0xff6a3a, aegis: 0x4fe3ff, haste: 0xb6ff3a }[d.kind])).toString(16).slice(1)); if (this.isHost && this.net) this._sendRs(true); break;
      case 'power_take': {
        const mine = d.who === this.meIdx;
        this.sfx.power(d.kind, mine);
        this.hud.announce(`${mine ? 'YOU HAVE' : this.names[1].toUpperCase() + ' HAS'} ${POWER_NAMES[d.kind]}`, d.kind === 'over' ? 'DOUBLE DAMAGE · 10 s' : d.kind === 'haste' ? 'SPEED + FUEL · 10 s' : 'ABSORBS 100 DAMAGE', mine ? ME_HEX : RIVAL_HEX);
        if (this.isHost && this.net) this._sendRs(true);
        break;
      }
      case 'round_end': {
        const w = d.winner, mine = w === this.meIdx;
        if (w < 0) this.hud.announce('DRAW', REASON[d.reason] || '', '#e9e2d4');
        else this.hud.announce(mine ? 'ROUND WON' : 'ROUND LOST', `${REASON[d.reason] || ''} · ${R.score[this.meIdx]} – ${R.score[1 - this.meIdx]}`, mine ? ME_HEX : RIVAL_HEX);
        if (w >= 0) (mine ? this.sfx.roundWin() : this.sfx.roundLose());
        this.stats.rounds = R.score[this.meIdx];
        if (this.isHost && this.net) this._sendRs(true);
        break;
      }
      case 'over': this._showEnd(d.winner); if (this.isHost && this.net) this._sendRs(true); break;
    }
  }
  _powerWhere() { return this.arena.variant === 'halo' ? 'ON THE BEACON' : 'ON THE SPIRE CROWN'; }

  // ------------------------------------------------------------------ online
  _resetRoundLocal() {
    const R = this.rules;
    const sp = R.round > 0 ? R.spawnOf(this.meIdx) : this.arena.spawn(this.meIdx);
    const st = this.stats;
    st._shotBase = (st._shotBase || 0) + this.me.arsenal.shots; st._hitBase = (st._hitBase || 0) + this.me.arsenal.hits;
    st._dashBase = (st._dashBase || 0) + this.me.stats.dashes; st._airBase = (st._airBase || 0) + this.me.stats.airTime;
    this.me.stats.dashes = 0; this.me.stats.airTime = 0;
    this.me.reset(sp); this.me.arsenal.reset(); this.me.setWeaponVisual('arc');
    this.controller.setLook(sp.yaw, 0);
    this.combat.clear();
    this.myHist.clear();
    const rsp = R.round > 0 ? R.spawnOf(1 - this.meIdx) : this.arena.spawn(1 - this.meIdx);
    if (this.rival.place) this.rival.place(rsp.p, rsp.yaw);
    this._myDied = false;
    if (this.net) this.net.send('d_state', this._pack(), true);
  }

  _pack() { return this.me.pack({ w: this.me.arsenal.cur, ch: this.me.arsenal.charging ? this.me.arsenal.charge : 0, firing: this.me.arsenal.firing, dt: this.me.damageTaken }); }

  _stepOnline(dt, inp) {
    const R = this.rules, me = this.me, now = performance.now();
    // host: damage race for the time-out decision comes from what each victim reports taking
    if (this.isHost) { R.dmg[0] = this.rival.damageTakenReported || 0; R.dmg[1] = me.damageTaken; }
    else if (this._lastRs) {
      // guest: advance the host's clocks locally between 'd_rs' packets
      const el = (now - this._rsRecvAt) / 1000;
      if (R.phase === 'live' || R.phase === 'countdown' || R.phase === 'end') R.t = Math.max(0, this._lastRs.t / 1000 - el);
      if (R.phase === 'live') R.clock = this._lastRs.ck / 1000 + el;
      R.dmg[1] = this.rival.damageTakenReported || 0; R.dmg[0] = me.damageTaken;
      if (R.phase === 'countdown') { const n = Math.ceil(R.t); if (n !== this._lastTick && n > 0) { this._lastTick = n; this.onRulesEvent('tick', { n }); } }
    }
    const frozen = R.phase === 'countdown' || R.phase === 'over';
    me.update(dt, inp, { frozen });
    for (const e of me.events) {
      if (e.type === 'death') this._onMyDeath(e.cause === 'fall' ? 'fall' : e.cause, e);
      this.onPilotEvent(me, e);
    }
    me.events.length = 0;
    // weapons
    const A = me.arsenal;
    if (inp.slot >= 0) { if (A.select(WEAPON_ORDER[inp.slot])) this.sfx.swap(); }
    if (inp.wheel) { if (A.cycle(inp.wheel)) this.sfx.swap(); }
    if (inp.quick) { if (A.quickSwap()) this.sfx.swap(); }
    const live = R.phase === 'live' && me.alive;
    const shots = A.tick(dt, live && !!inp.fire);
    me.setWeaponVisual(A.cur);
    me.anim.firing = live && A.firing;
    if (live && inp.fireEdge && !A.has(A.cur)) this.sfx.dry();
    for (const s of shots) {
      const homing = s.w === 'swarm' ? this.combat.pickHoming(me, this._aimO, this._aimD, DUEL_WEAPONS.swarm.cone) : undefined;
      const pl = this.combat.fire(me, s.w, { aimO: this._aimO, aimD: this._aimD, charge: s.charge, homing });
      this._myLastW = s.w;
      if (pl && this.net) { pl.t = Math.round(now); if (homing) pl.hm = 1; this.net.send('d_fire', pl); }
    }
    // remote proxy + projectiles
    this.rival.update(now);
    this.combat.update(dt);
    // host rules (own pickups by proximity; the guest asks)
    if (this.isHost) R.update(dt, [me, null]);
    else this._guestPickups();
    // send state
    if (me.alive) this.myHist.record(now, me.position.x, me.position.y, me.position.z); else this.myHist.clear();
    if (this.net && this.net.connected) {
      if (now - this._sentState >= STATE_MS - 1) { this._sentState = now; this.net.send('d_state', this._pack()); }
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
      this.net.send('d_take', { id: it.id });
    }
    if (R.power.up && R._near(me.position, R.power.p) && now - (this._asked.pw || 0) > 400) { this._asked.pw = now; this.net.send('d_take', { pw: 1 }); }
  }

  _sendRs(force) {
    if (!this.net || !this.isHost) return;
    this._rsSent = performance.now();
    this.net.send('d_rs', this.rules.pack());
  }

  _onMyDeath(cause, e) {
    if (this._myDied) return;
    this._myDied = true;
    this.world.deathBurst(this.me.position, this.myTeam);
    const by = e && e.by;
    if (this.net) this.net.send('d_died', { cause: cause || 'shot', w: (e && e.w) || null, head: !!(e && e.head) });
    this.stats.deaths++;
    if (cause !== 'fall') this._onElimination(this.meIdx, this._lastHitW || 'arc', this._lastHitHead, cause === 'self');
    if (this.isHost) this.rules.reportDeath(0, cause === 'fall' ? 'fall' : 'shot');
  }

  /** Our shot hit something (online): the rival proxy -> claim the hit; ourselves (rocket splash) -> apply. */
  onLocalHit(h) {
    if (this.rules.phase !== 'live') return;
    if (h.target === this.me) {
      const res = this.me.damage(h.dmg, { w: h.w, cause: 'self' });
      if (h.kb) this.me.applyImpulse(h.kb[0], h.kb[1], h.kb[2]);
      this.hud.hurt(null, res.taken, this.me.aegis > 0); this.sfx.hurt(res.taken, this.me.aegis > 0);
      this._lastHitW = h.w; this._lastHitHead = false;
      return;
    }
    if (h.target !== this.rival || this.rival.alive === false) return;
    const est = Math.min(h.dmg, this.rival.hp + (this.rival.armor || 0) + (this.rival.aegis || 0));
    this.hud.hitmarker(h.head ? 'head' : 'hit');
    this.hud.damageNumber(h.point, h.dmg, h.head);
    this.sfx.hitConfirm(h.head, false);
    this.stats.dmg += est; if (h.head) this.stats.heads++;
    if (this.net) this.net.send('d_hit', { dmg: Math.round(h.dmg * 10) / 10, w: h.w, head: h.head ? 1 : 0, p: h.point.map((x) => Math.round(x * 100) / 100), kb: (h.kb || [0, 0, 0]).map((x) => Math.round(x * 100) / 100), rt: Math.round(this.rival.renderT) });
  }

  onNet(type, p) {
    if (this.disposed) return;
    const R = this.rules;
    switch (type) {
      case 'd_state':
        this.rival.pushState(p, performance.now());
        break;
      case 'd_fire': {
        if (!p || !DUEL_WEAPONS[p.w]) break;
        const o = arr3(p.o), d = arr3(p.d);
        if (!o || !d) break;
        const ff = this.net ? Math.min(0.25, (this.net.clock && this.net.clock.oneWay || 40) / 1000) : 0;
        this.combat.fire(this.rival, p.w, { muzzle: v3(o), dir: v3(d), seed: p.sd >>> 0, charge: num(p.ch, 1), visual: true, id: p.id | 0, homing: p.hm ? this.me : null, fastForward: ff });
        break;
      }
      case 'd_boom': { const pt = arr3(p && p.p); this.combat.detonateRemote(p && p.id | 0, pt); break; }
      case 'd_hit': this._onRemoteHit(p); break;
      case 'd_died': {
        this.rival.alive = false;
        this.world.deathBurst(this.rival.position, this.rival.team);
        const cause = p && p.cause;
        if (cause === 'fall') this.hud.feed(`${this.names[1]} FELL INTO THE CLOUD SEA`, ME_HEX);
        else { this.hud.hitmarker('kill'); this.sfx.hitConfirm(false, true); this._onElimination(1 - this.meIdx, (p && p.w) || this._myLastW || 'arc', !!(p && p.head), cause === 'self'); }
        if (cause !== 'fall' && cause !== 'self') this.stats.kills++;
        if (this.isHost) R.reportDeath(1, cause === 'fall' ? 'fall' : 'shot');
        break;
      }
      case 'd_rs': if (!this.isHost) this._applyRs(p); break;
      case 'd_take': if (this.isHost) this._hostGrant(p); break;
      case 'd_pk': if (!this.isHost) this._guestGranted(p); break;
      case 'd_stats': this.rivalStats = p && typeof p === 'object' ? p : null; if (this.over) this._renderStats(); break;
      case 'd_sync': if (this.isHost) this._sendRs(true); break;
      case 'd_left': this._rivalLeft(); break;
    }
  }

  /** Victim side: lag-compensated plausibility check, then apply damage + knockback. */
  _onRemoteHit(p) {
    const me = this.me;
    if (!p || !me.alive || this.rules.phase !== 'live') return;
    const dmg = Math.min(400, Math.max(0, num(p.dmg)));
    const pos = arr3(p.p);
    const now = performance.now();
    // shooter claims the hit point; we were within ~2.5 m of it at the (rewound) time they saw us
    const chk = validateHit(this.myHist, pos || [me.position.x, me.position.y + 1, me.position.z], Number.isFinite(+p.rt) ? +p.rt : undefined, now, 3.2 + (p.w === 'swarm' ? 4 : 0));
    if (!chk.ok) { this.netRejects++; return; }
    this.netAccepts++;
    this._lastHitW = DUEL_WEAPONS[p.w] ? p.w : 'arc'; this._lastHitHead = !!p.head;
    const res = me.damage(dmg, { w: this._lastHitW, head: !!p.head, cause: 'shot' });
    const kb = arr3(p.kb);
    if (kb) me.applyImpulse(clampK(kb[0]), clampK(kb[1]), clampK(kb[2]));
    this.hud.hurt(this.rival.position, res.taken, me.aegis > 0);
    this.sfx.hurt(res.taken, me.aegis > 0);
    if (res.taken > 20) this.controller.shake = Math.min(1, this.controller.shake + res.taken / 80);
    for (const e of me.events) if (e.type === 'death') this._onMyDeath('shot', { w: this._lastHitW, head: !!p.head });
    me.events = me.events.filter((e) => e.type !== 'death');
  }

  _hostGrant(p) {
    const R = this.rules;
    if (!p || R.phase !== 'live' || this.rival.alive === false) return;
    const rp = this.rival.position;
    if (p.pw) {
      if (!R.power.up || Math.hypot(rp.x - R.power.p[0], rp.y - R.power.p[1], rp.z - R.power.p[2]) > 4) return;
      const kind = R.takePower(1, null);
      if (kind) this.net.send('d_pk', { pw: kind });
      return;
    }
    const it = R.items[p.id | 0];
    if (!it || !it.up || Math.hypot(rp.x - it.p[0], rp.y - it.p[1], rp.z - it.p[2]) > 4) return;
    if (R.take(1, it.id, null)) this.net.send('d_pk', { id: it.id });
  }
  _guestGranted(p) {
    const R = this.rules, me = this.me;
    if (!p || !me.alive) return;
    if (p.pw && RULES.POWER_KINDS.includes(p.pw)) { applyPower(me, p.pw); this.onRulesEvent('power_take', { who: this.meIdx, kind: p.pw }); return; }
    const it = R.items[p.id | 0];
    if (!it) return;
    applyItem(me, it);
    it.up = false;
    this.onRulesEvent('take', { who: this.meIdx, id: it.id, kind: it.kind, item: it.item });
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

  _rivalLeft() {
    if (this.over) { const rs = this.endEl.querySelector('.du-rs'); if (rs) rs.textContent = `${this.names[1].toUpperCase()} LEFT`; return; }
    this.over = true;
    this._showEndScreen('RIVAL LEFT', AMBER, `${this.names[1].toUpperCase()} LEFT THE DUEL`);
  }

  onDisconnected(reason) {
    if (this.disposed || this._gone) return;
    this._gone = true;
    this.net = null;
    this.rival.alive = false;
    if (this.over) { const rs = this.endEl.querySelector('.du-rs'); if (rs) rs.textContent = 'CONNECTION LOST'; const b = this.endEl.querySelector('[data-a="again"]'); b.disabled = true; return; }
    this.over = true;
    this._showEndScreen('CONNECTION LOST', '#ff4a3d', (reason || 'The connection to your rival was lost.') + ' Reconnecting did not succeed within 20 s.');
    const b = this.endEl.querySelector('[data-a="again"]'); b.disabled = true;
  }

  onReconnected() {
    if (this.disposed || !this.net) return;
    this.linkDown = false;
    this.rival.clearBuffer();
    this.net.send('d_state', this._pack());
    if (this.isHost) this._sendRs(true);
    else this.net.send('d_sync', { alive: this.me.alive ? 1 : 0, round: this.rules.round });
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
    return { acc: shots ? Math.round(hits / shots * 100) : 0, dmg: Math.round(st.dmg), kills: st.kills, deaths: st.deaths, dashes, air: Math.round(air), heads: st.heads, rounds: this.rules.score[this.meIdx] };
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
    const won = winner === this.meIdx;
    if (this.audio) won ? this.audio.victory() : this.audio.defeat();
    this._sendStats();
    const R = this.rules;
    this._showEndScreen(won ? 'VICTORY' : 'DEFEAT', won ? 'var(--amber)' : 'var(--red)', `${this.names[0].toUpperCase()} ${R.score[this.meIdx]} – ${R.score[1 - this.meIdx]} ${this.names[1].toUpperCase()} · ${this.arena.info.name}`);
  }
  _showEndScreen(title, color, sub) {
    this._endShown = true;
    this.sfx.stopLoops();
    const t = this.endEl.querySelector('.t'); t.textContent = title; t.style.color = color;
    this.endEl.querySelector('.s').textContent = sub;
    const again = this.endEl.querySelector('[data-a="again"]');
    again.textContent = this.online ? 'REMATCH · BACK TO LOBBY' : 'REMATCH';
    this.endEl.querySelector('.du-rs').textContent = this.online ? 'BOTH PILOTS READY UP IN THE LOBBY FOR A REMATCH' : '';
    this._renderStats();
    this.pauseEl.classList.add('hidden');
    this.endEl.classList.remove('hidden');
    this.controller.setEnabled(false); this.controller.exitLock();
    if (this.uiHooks.chat && this.uiHooks.chat.close) this.uiHooks.chat.close();
  }
  _renderStats() {
    const a = this._myStatsSummary(), b = this._rivalStatsSummary();
    const rows = [['ROUNDS', 'rounds'], ['DAMAGE DEALT', 'dmg'], ['ACCURACY', 'acc', '%'], ['HEADSHOTS', 'heads'], ['ELIMINATIONS', 'kills'], ['DASHES', 'dashes'], ['AIRTIME', 'air', ' s']];
    const tb = this.endEl.querySelector('.du-st');
    tb.innerHTML = `<tr><th></th><th>${esc(this.names[0].toUpperCase())}</th><th>${esc(this.names[1].toUpperCase())}</th></tr>` +
      rows.map(([l, k, u = '']) => `<tr><td class="l">${l}</td><td class="me">${a[k] ?? '—'}${a[k] != null ? u : ''}</td><td class="them">${b && b[k] != null ? esc(String(num(b[k]))) + u : '—'}</td></tr>`).join('');
  }

  netExtra() {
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

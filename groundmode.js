// STARFALL: GROUND ASSAULT — match runner: world + local soldier + battle + HUD + online sync + menus.
// Runs its own RAF loop; main.js's starfighter loop is not running while a ground match is active.
import * as THREE from 'three';
import { Soldier, PlayerController, RemoteSoldier, CLASSES, HERO, heroTitle } from './soldier.js';
import { ORBITAL } from './heroes.js';
import { GroundWorld } from './groundworld.js';
import { Battle, SIEGE } from './infantry.js';
import { GroundHUD } from './groundhud.js';
import { WEAPONS, LOADOUTS, SIGHTS, sanitizeLoadout, THROWABLES, GADGETS } from './weapons.js';
import { REVIVE } from './gadgets.js';
import { VEHICLES, VWEAPONS } from './vehicles.js';
import { RowDeltaEncoder, RowDeltaDecoder, PoseHistory, validateHit } from './netsync.js';

const TEAM_NAME = { blue: 'VANGUARD ACCORD', red: 'HOLLOW THRONE' };
const TEAM_HEX = { blue: '#44ccff', red: '#ff5533' };
const CLASS_ORDER = ['TROOPER', 'HEAVY', 'SCOUT'];
const RESPAWN_S = 5;
const STATE_MS = 1000 / 30, SNAP_MS = 1000 / 15, VEH_MS = 50;
const SNAP_KEYS = ['points', 'tickets', 'pd', 'sg', 'winner', 'evs']; // sent only when changed
const r2 = (x) => Math.round((+x || 0) * 100) / 100;
const v3 = (a) => new THREE.Vector3(+a[0] || 0, +a[1] || 0, +a[2] || 0);
const arr3 = (v) => [r2(v.x), r2(v.y), r2(v.z)];
const dir3 = (v) => [v.x, v.y, v.z].map(x => Math.round(x * 1e4) / 1e4);
const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export async function startGround(opts) {
  const m = new GroundMatch(opts);
  m.init();
  return m;
}

class GroundMatch {
  constructor({ container, settings = {}, net = null, isHost = false, online = false, versus = false, audio = null, onExit = null, ui = null }) {
    this.uiHooks = ui || {};
    this.container = container || document.body;
    this.settings = settings;
    this.net = online ? net : null;
    this.online = !!online && !!net;
    this.isHost = !this.online || !!isHost;
    this.authority = !this.online || !!isHost;
    this.versus = this.online && !!versus;
    this.audio = audio;
    this.onExit = onExit;
    this.disposed = false;
    this.paused = false;
    this.dead = false;
    this.over = false;
    this.deathAt = 0;
    this.stats = { kills: 0, deaths: 0 };
    this.rivalStats = { kills: 0, deaths: 0 };
    this.lastAttacker = null; // {id, t}
    this.chosenClass = CLASSES[settings.cls] ? settings.cls : 'TROOPER';
    this.mode = settings.mode === 'siege' ? 'siege' : 'conquest';
    this.loadouts = {};
    for (const k of CLASS_ORDER) this.loadouts[k] = sanitizeLoadout(k, settings.loadouts && settings.loadouts[k]);
    this._sentVeh = -1e9; this._stepPh = 0; this._ambT = 2; this._supplyHold = 0; this._killStreakBest = 0;
    this.mstats = { caps: 0, best: 0, vehKills: 0 };
    this.chosenSpawn = null;
    this.rematch = { me: false, them: false };
    this._sentState = -1e9; this._sentSnap = -1e9;
    this._lockLostAt = -1e9;
    this._wasHot = false;
    this._rayO = new THREE.Vector3(); this._rayD = new THREE.Vector3();
    this._listeners = [];
    this.shake = 0;
    this.orb = { targeting: false, valid: false, dist: 0, pos: new THREE.Vector3() };
    this._sndState = new Map(); // soldier -> {si, jet}
    // online smoothing / fairness
    this._snapEnc = { bots: new RowDeltaEncoder(), veh: new RowDeltaEncoder(), last: {}, feedSeq: -1 };
    this._snapDec = { bots: new RowDeltaDecoder(), veh: new RowDeltaDecoder() };
    this._myHist = new PoseHistory();
    this._botHist = new Map();     // host: bot id -> PoseHistory (lag-compensated validation of guest hits)
    this._botHistT = 0;
    this.netRejects = 0; this.netAccepts = 0;
    this._frames = 0;
    this.linkDown = false;
  }

  // ------------------------------------------------------------------ setup
  init() {
    const s = this.settings;
    const world = this.world = new GroundWorld(this.container, s.seed ?? 7, { mode: this.mode });
    this.myTeam = this.versus && !this.isHost ? 'red' : 'blue';
    this.rivalTeam = !this.online ? null : this.versus ? (this.isHost ? 'red' : 'blue') : 'blue';
    this.myId = !this.online ? 'player' : this.isHost ? 'host' : 'guest';
    this.rivalId = this.isHost ? 'guest' : 'host';

    const spawns = world.spawnZones(this.myTeam) || [];
    const sp = spawns.length ? spawns[(this.online && !this.isHost ? 1 : 0) % spawns.length] : { position: new THREE.Vector3(0, 0, this.myTeam === 'blue' ? 300 : -300), yaw: this.myTeam === 'blue' ? 0 : Math.PI };
    const name = String(s.name || 'TROOPER').slice(0, 14);
    const soldier = this.soldier = new Soldier(this.chosenClass, this.myTeam, sp.position.clone(), world, { id: this.myId, name, isBot: false, yaw: sp.yaw });
    for (const k of CLASS_ORDER) soldier.loadoutPrefs[k] = this.loadouts[k];
    soldier.setClass(this.chosenClass);
    soldier.respawn(sp.position.clone(), sp.yaw || 0);
    this.handle = world.addSoldier(soldier, this.myTeam);

    const humans = [{ soldier, local: true }];
    if (this.online) {
      const rc = CLASSES[s.rivalCls] ? s.rivalCls : 'TROOPER';
      this.proxy = new RemoteSoldier(rc, this.rivalTeam, { id: this.rivalId, name: String(s.rivalName || (this.versus ? 'RIVAL' : 'ALLY')).slice(0, 14),
        timing: this.net.timing('state') });
      const rsp = (world.spawnZones(this.rivalTeam) || [])[this.isHost ? 1 : 0];
      if (rsp) { this.proxy.position.copy(rsp.position); this.proxy.yaw = rsp.yaw || 0; }
      humans.push({ soldier: this.proxy, local: false });
    }
    const battle = this.battle = new Battle(world, {
      difficulty: s.difficulty || 'normal', authority: this.authority, teamSize: 12, tickets: 150, humans, mode: this.mode,
    });
    if (this.proxy) {
      this.proxyHandle = world.addSoldier(this.proxy, this.rivalTeam);
      this._proxyClass = this.proxy.classKey;
      battle.addRemote(this.proxy, this.proxyHandle);
    }
    if (this.net) {
      // shared adaptive-delay clocks: bot proxies + vehicles follow the host snapshot stream, a driven vehicle its occupant stream
      battle.botTiming = this.net.timing('snap');
      battle.vehicles.netTiming = { veh: this.net.timing('veh'), snap: this.net.timing('snap') };
    }
    battle.onEvent = (type, d) => { try { this.onBattleEvent(type, d); } catch (e) { console.error('ground event', type, e); } };
    if (this.authority) battle.spawnBots();

    const ctl = this.controller = new PlayerController(world.renderer.domElement);
    ctl.setLook ? ctl.setLook(sp.yaw || 0, 0) : (ctl.yaw = sp.yaw || 0);
    this.hud = new GroundHUD(document.body);
    this._buildUI();

    this._on(window, 'keydown', (e) => this._onKey(e));
    this._on(document, 'pointerlockchange', () => this._onLockChange());
    this._on(window, 'resize', () => this._onResize());
    if (this.net) {
      this._on(this.net, 'message', (e) => { try { this.onNet(e.detail.type, e.detail.payload); } catch (err) { console.error('ground net', err); } });
      this._on(this.net, 'disconnected', (e) => this.onDisconnected(e.detail && e.detail.reason));
      this._on(this.net, 'reconnecting', () => { this.linkDown = true; });
      this._on(this.net, 'reconnected', () => this.onReconnected());
    }
    this._onResize();
    // compile shaders up front to avoid hitches the first time things come into view
    try { world.renderer.compile(world.scene, world.camera); } catch (_) {}

    const siegeRole = this.mode === 'siege' ? (this.myTeam === SIEGE.ATTACKER ? 'ATTACK' : 'DEFEND') : null;
    const intro = this.online
      ? (this.versus ? `VERSUS — ${TEAM_NAME[this.myTeam]} vs ${TEAM_NAME[this.myTeam === 'blue' ? 'red' : 'blue']}` : `CO-OP — HOLD THE LINE WITH ${String(this.proxy.name).toUpperCase()}`)
      : `${TEAM_NAME[this.myTeam]} — CAPTURE THE CONTROL POINTS`;
    this.hud.message(intro, TEAM_HEX[this.myTeam]);
    if (siegeRole) this.hud.announce(`SIEGE — ${siegeRole}`, TEAM_HEX[this.myTeam], siegeRole === 'ATTACK' ? 'TAKE A → B → C, THEN D + E TOGETHER BEFORE THE CLOCK RUNS OUT' : 'HOLD THE LINE — THE ENEMY HAS LIMITED REINFORCEMENTS AND TIME');
    else this.hud.announce('CONQUEST', TEAM_HEX[this.myTeam], 'HOLD MORE POINTS TO DRAIN ENEMY REINFORCEMENTS');
    this.last = this._startT = performance.now();
    this._frame = (t) => this.frame(t);
    this.raf = requestAnimationFrame(this._frame);
    window.__ground = this; // test hook
  }

  _on(target, type, fn) { target.addEventListener(type, fn); this._listeners.push([target, type, fn]); }

  _onResize() {
    const r = this.world.renderer, cam = this.world.camera;
    const w = this.container.clientWidth || innerWidth, h = this.container.clientHeight || innerHeight;
    r.setSize(w, h); cam.aspect = w / h; cam.updateProjectionMatrix();
  }

  // ------------------------------------------------------------------ UI overlays (pause / death / end)
  _buildUI() {
    const root = this.ui = document.createElement('div');
    root.className = 'gm-ui';
    const st = this.uiStyle = document.createElement('style');
    st.textContent = `
      .gm-ui .overlay { z-index: 30; }
      .gm-death { position: fixed; left: 0; right: 0; bottom: 0; z-index: 30; display: flex; justify-content: center; padding-bottom: 4vh;
        background: linear-gradient(transparent, rgba(0,0,0,.75) 45%); }
      .gm-death .panel { width: min(820px, 94vw); text-align: center; padding: 18px 22px; }
      .gm-death .killed { font-size: 22px; letter-spacing: .3em; color: var(--red); font-weight: 800; }
      .gm-death .by { color: var(--dim); font-size: 12px; letter-spacing: .12em; margin: 4px 0 10px; }
      .gm-death .timer { font-size: 13px; color: var(--cyan); letter-spacing: .2em; margin: 8px 0; }
      .gm-death .ships { grid-template-columns: repeat(3, 1fr); text-align: left; }
      .gm-death .ship .n { font-size: 14px; }
      .gm-death .ship .d { min-height: 0; font-size: 10px; }
      .gm-death .row { justify-content: center; }
      .gm-death button.go:disabled { opacity: .45; cursor: default; }
      .gm-end .panel, .gm-pause .panel { text-align: center; width: min(520px, 90vw); }
      .gm-end .t { font-size: 34px; letter-spacing: .3em; font-weight: 800; }
      .gm-pause .note { font-size: 12px; color: var(--cyan); margin-top: 8px; letter-spacing: .1em; }
      .gm-pause .keys { columns: 1; text-align: left; display: inline-block; font-size: 12px; }
      .gm-load { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; text-align: left; }
      .gm-load .w.thr { border-color: #5a4c34; border-style: dotted; }
      .gm-death .revive { color: #8dffb0; font-size: 13px; letter-spacing: .2em; margin: 6px 0; min-height: 16px; }
      .gm-load .w { border: 1px solid var(--line); padding: 6px 8px; cursor: pointer; background: rgba(30,26,20,.4); font-size: 11px; }
      .gm-load .w.sel { border-color: var(--amber); background: rgba(255,179,71,.1); box-shadow: inset 0 0 0 1px var(--amber); }
      .gm-load .w.side { border-style: dashed; }
      .gm-load .w b { display: block; font-size: 11px; letter-spacing: .06em; color: #fff3dc; }
      .gm-load .w i { font-style: normal; color: var(--dim); font-size: 9px; letter-spacing: .08em; }
      @media (max-width: 760px) { .gm-load { grid-template-columns: repeat(3, 1fr); } }
      .gm-mvp { margin: 12px auto 4px; border-collapse: collapse; font-size: 12px; min-width: min(440px, 86vw); }
      .gm-mvp td, .gm-mvp th { padding: 3px 8px; text-align: left; } .gm-mvp th { color: var(--dim); font-size: 10px; letter-spacing: .15em; }
      .gm-mvp tr.me td { color: var(--amber); } .gm-mvp td.n { text-align: right; }
      .gm-end .panel { width: min(620px, 94vw); }
    `;
    document.head.appendChild(st);

    // pause
    this.pauseEl = document.createElement('div');
    this.pauseEl.className = 'overlay gm-pause hidden';
    this.pauseEl.style.background = 'rgba(0,0,0,.6)';
    this.pauseEl.innerHTML = `<div class="panel">
      <div style="font-size:28px;letter-spacing:.45em;color:var(--amber)">${this.online ? 'MENU' : 'PAUSED'}</div>
      ${this.online ? '<div class="note">ONLINE MATCH — THE BATTLE CONTINUES WHILE THIS MENU IS OPEN</div>' : ''}
      <button class="go" data-a="resume">RESUME</button><br>
      <button class="go alt" data-a="leave">LEAVE BATTLE</button>
      <div class="keys"><div><kbd>WASD</kbd> move · <kbd>Shift</kbd> sprint · <kbd>Z</kbd>/<kbd>Ctrl</kbd> crouch (while sprinting: slide)</div>
      <div><kbd>Space</kbd> jump · at a ledge: vault / climb · in the air: jet burst · <kbd>Alt</kbd> or double-tap a direction: dodge roll</div>
      <div>LMB or <kbd>F</kbd> fire · <kbd>C</kbd>/RMB aim (scoped: hold <kbd>Shift</kbd> to steady) · <kbd>R</kbd> reload</div>
      <div><kbd>1</kbd>/<kbd>2</kbd> or wheel: primary / sidearm · <kbd>3</kbd> class gadget · <kbd>G</kbd> grenade / tripmine · <kbd>V</kbd> swap shoulder</div>
      <div>Ladders: walk into them (<kbd>X</kbd> at the top to climb down) · <kbd>X</kbd> grab a zipline (fire while riding, <kbd>Space</kbd> lets go)</div>
      <div><kbd>X</kbd> enter/exit vehicle · take dropped weapon · hold at supply crate · hold on a downed ally to revive</div>
      <div>Vehicles: <kbd>WASD</kbd> drive · mouse aim · LMB fire · RMB/<kbd>C</kbd> zoom · <kbd>Shift</kbd> boost (Skimmer)</div>
      <div><kbd>H</kbd> become hero (700 battle pts) · <kbd>4</kbd> recon pulse (3 kills) · hold <kbd>5</kbd> orbital strike (5 kills)</div>
      <div>Hero: LMB 3-hit combo · <kbd>C</kbd>/RMB guard · <kbd>Q</kbd> blink dash · <kbd>E</kbd> shockwave slam</div>
      <div><kbd>Tab</kbd> roster · <kbd>M</kbd> mute</div></div>
      <div style="margin-top:10px;font-size:12px;color:var(--dim)"><kbd>Esc</kbd> / <kbd>P</kbd> resume</div></div>`;
    root.appendChild(this.pauseEl);

    // death
    this.deathEl = document.createElement('div');
    this.deathEl.className = 'gm-death hidden';
    this.deathEl.innerHTML = `<div class="panel">
      <div class="killed">YOU ARE DOWN</div><div class="by"></div><div class="revive"></div>
      <h2 style="margin-top:6px">CLASS</h2><div class="ships gm-classes"></div>
      <h2>LOADOUT <small>primary · sidearm · throwable (G) — gadget (3) comes with the class</small></h2><div class="gm-load"></div>
      <h2>DEPLOY AT <small>cyan = spawn in a vehicle's driver seat</small></h2><div class="row gm-spawns"></div>
      <div class="timer"></div>
      <button class="go" data-a="deploy">DEPLOY</button></div>`;
    root.appendChild(this.deathEl);
    const cbox = this.deathEl.querySelector('.gm-classes');
    for (const k of CLASS_ORDER) {
      const c = CLASSES[k]; if (!c) continue;
      const el = document.createElement('div');
      el.className = 'ship'; el.dataset.cls = k;
      el.innerHTML = `<div class="n">${esc(String(c.name).toUpperCase())}</div><div class="m">${c.hp} HP</div><div class="d">${esc(c.description || '')}</div>`;
      el.onclick = () => { this.chosenClass = k; this._uiClick(); this._buildLoadoutUI(); this._refreshDeathUI(true); };
      cbox.appendChild(el);
    }
    this._buildLoadoutUI();

    // end
    this.endEl = document.createElement('div');
    this.endEl.className = 'overlay gm-end hidden';
    this.endEl.style.background = 'rgba(0,0,0,.7)';
    this.endEl.innerHTML = `<div class="panel"><div class="t"></div><p class="s"></p>
      <button class="go" data-a="again"></button><div class="status gm-rs"></div><br>
      <button class="go alt" data-a="menu">MENU</button></div>`;
    root.appendChild(this.endEl);

    root.addEventListener('click', (e) => {
      const b = e.target.closest && e.target.closest('[data-a]');
      if (!b || b.disabled) return;
      this._uiClick();
      const a = b.dataset.a;
      if (a === 'resume') this.setPaused(false);
      else if (a === 'leave') this.exit(this.online && this.net ? 'lobby' : 'menu', this.online ? { note: 'You left the battle.' } : undefined);
      else if (a === 'menu') this.exit('menu');
      else if (a === 'lobby') this.exit('lobby');
      else if (a === 'deploy') this.deploy();
      else if (a === 'again') this.playAgain();
    });
    document.body.appendChild(root);
  }

  _buildLoadoutUI() {
    const box = this.deathEl && this.deathEl.querySelector('.gm-load');
    if (!box) return;
    const cls = this.chosenClass, L = LOADOUTS[cls];
    if (!L) { box.replaceChildren(); return; }
    const lo = this.loadouts[cls];
    const card = (key, side) => {
      const w = WEAPONS[key];
      const el = document.createElement('div');
      el.className = 'w' + (side ? ' side' : '') + ((side ? lo.sidearm : lo.primary) === key ? ' sel' : '');
      const ammo = w.ammo === 'heat' ? 'HEAT' : `${w.mag} CELLS`;
      el.innerHTML = `<b>${esc(w.short)}</b><i>${esc(SIGHTS[w.sight].name)} · ${ammo}</i><br><i>${esc(w.name.toUpperCase())}</i>`;
      el.title = w.desc || '';
      el.onclick = () => { if (side) lo.sidearm = key; else lo.primary = key; this._uiClick(); this._buildLoadoutUI(); };
      return el;
    };
    const thr = (key) => {
      const t = THROWABLES[key];
      const el = document.createElement('div');
      el.className = 'w thr' + ((lo.throwable || 'thermal') === key ? ' sel' : '');
      el.innerHTML = `<b>${esc(t.short)}</b><i>THROWABLE · ×${t.count}</i><br><i>${esc(t.name)}</i>`;
      el.title = t.desc || '';
      el.onclick = () => { lo.throwable = key; this._uiClick(); this._buildLoadoutUI(); };
      return el;
    };
    box.replaceChildren(...L.primaries.map((k) => card(k, false)), ...L.sidearms.map((k) => card(k, true)), ...Object.keys(THROWABLES).map(thr));
    const G = GADGETS[CLASSES[cls] && CLASSES[cls].gadget];
    if (G) { const el = document.createElement('div'); el.className = 'w'; el.style.gridColumn = '1 / -1'; el.style.cursor = 'default'; el.innerHTML = `<b>[3] ${esc(G.name)}</b><i>${esc(G.desc)} · ${G.cd} s cooldown</i>`; box.appendChild(el); }
  }

  _uiClick() { if (this.audio) { this.audio.init(); this.audio.ui(); } }

  _anyMenu() { return this.paused || this.dead || this.over; }

  setPaused(v) {
    if (this.over) v = false;
    this.paused = !!v;
    this.pauseEl.classList.toggle('hidden', !this.paused);
    if (this.paused) { this.controller.setEnabled(false); this.controller.exitLock(); }
    else if (!this.dead) { this.controller.setEnabled(true); this.controller.requestLock(); }
    if (this.audio && this.audio.ctx && !this.online) this.paused ? this.audio.ctx.suspend() : this.audio.ctx.resume();
  }

  _onKey(e) {
    const typing = e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA');
    if (typing || e.repeat) return;
    if (e.code === 'Tab') e.preventDefault();
    if (e.code === 'KeyM' && this.audio) this.audio.muted = !this.audio.muted;
    if ((e.code === 'Escape' || e.code === 'KeyP') && !this.over) {
      // Esc while pointer-locked releases the lock (and pauses via pointerlockchange) — don't toggle twice
      if (e.code === 'Escape' && performance.now() - this._lockLostAt < 400) return;
      if (this.dead && !this.paused) { this.setPaused(true); return; }
      this.setPaused(!this.paused);
    }
  }

  _onLockChange() {
    if (document.pointerLockElement) return;
    this._lockLostAt = performance.now();
    if (!this.paused && !this.dead && !this.over && !this.disposed && this._hadLock) this.setPaused(true);
    this._hadLock = false;
  }

  // ------------------------------------------------------------------ main loop
  frame(now) {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this._frame);
    const dt = Math.min(0.05, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    const { world, soldier, controller, battle } = this;
    if (document.pointerLockElement === controller.dom) this._hadLock = true;

    if (this.paused && !this.online) { world.render(); return; }

    const chatOpen = !!(this.uiHooks.chat && this.uiHooks.chat.isOpen);
    const canControl = !this.paused && !this.dead && !this.over && soldier.alive && !chatOpen;
    this._frames++;
    if (this._frames === 6 && this.net) this.net.announceHold(0); // world build + first-frame shader compile done
    if (controller.enabled !== canControl) controller.setEnabled(canControl);
    const inp = controller.sample();
    const vehs = battle.vehicles;
    let seat = vehs.localSeat();
    // ---- interact (X): exit vehicle / enter vehicle / take dropped weapon / hold at supply crate
    this.prompt = null;
    let consumed = false;
    if (canControl && !seat) {
      // v3 priorities: revive a downed ally > zipline > ladder (vehicle / pickup / supply below)
      const rv = battle.reviveTargetFor(soldier);
      if (rv && !soldier._zip && !soldier._ladder) {
        this._reviveHold = inp.interactHeld ? (this._reviveHold || 0) + dt : 0;
        this.prompt = { key: 'HOLD X', text: `REVIVE ${String(rv.name).toUpperCase()} · ${battle.reviveLeft(rv).toFixed(1)} s`, progress: Math.min(1, this._reviveHold / REVIVE.HOLD) };
        if (this._reviveHold >= REVIVE.HOLD) { this._reviveHold = 0; battle.requestRevive(soldier, rv); }
        consumed = true; inp.interact = false;
      } else {
        this._reviveHold = 0;
        if (!soldier._zip && !soldier._ladder && soldier.alive) {
          const nearZip = this._zipNear(soldier);
          if (nearZip) { this.prompt = { key: 'X', text: 'GRAB ZIPLINE' }; if (inp.interact) { if (soldier.tryZip() && this.audio && this.audio.zipline) this.audio.zipline(); inp.interact = false; consumed = true; } }
          else if (soldier.ladderTopNear && soldier.ladderTopNear()) this.prompt = { key: 'X', text: 'CLIMB DOWN' };
          else if (soldier.ladderNear && soldier.ladderNear(1.4)) this.prompt = { key: 'W', text: 'CLIMB LADDER' };
        } else if (soldier._zip) this.prompt = { key: 'SPACE', text: 'LET GO' };
        else if (soldier._ladder) this.prompt = { key: 'W/S', text: 'CLIMB · SPACE JUMP OFF' };
      }
    }
    if (canControl && !consumed) {
      if (seat) {
        if (inp.interact) { vehs.exit(soldier); seat = null; controller.setLook(controller.yaw, controller.pitch); }
      } else {
        const vt = vehs.interactTarget(soldier);
        const pk = battle.props.nearestPickup(soldier.position);
        const sup = battle.props.nearSupply(soldier.position);
        if (vt) {
          this.prompt = { key: 'X', text: vt.label };
          if (inp.interact && vehs.tryEnter(soldier, vt.v, vt.k)) { if (battle.authority) seat = vehs.localSeat(); controller._pivotInit = false; }
        } else if (pk && pk.key !== soldier.weaponKey) {
          this.prompt = { key: 'X', text: `TAKE ${WEAPONS[pk.key].short}` };
          if (inp.interact) { battle.props.take(pk, soldier); this.hud.message(`PICKED UP ${WEAPONS[pk.key].name.toUpperCase()}`, '#ffd257'); if (this.audio) this.audio.swapClack && this.audio.swapClack(); }
        } else if (sup) {
          const ready = battle.props.supplyReady();
          this._supplyHold = ready && inp.interactHeld ? this._supplyHold + dt : 0;
          this.prompt = ready ? { key: 'HOLD X', text: 'RESUPPLY', progress: Math.min(1, this._supplyHold / 0.8) } : { key: '', text: `SUPPLY RESTOCKING · ${Math.ceil(battle.props.supplyCooldown())} s` };
          if (this._supplyHold >= 0.8) {
            this._supplyHold = 0;
            if (battle.props.resupply(soldier)) { this.hud.popup('RESUPPLIED', '#8dffb0'); if (this.audio && this.audio.resupply) this.audio.resupply(); }
          }
        }
      }
    }
    if (seat && !this._wasInVeh) controller._pivotInit = false;
    if (!seat && this._wasInVeh) controller._pivotInit = false;
    this._wasInVeh = !!seat;

    if (soldier.alive && !this.dead) {
      if (!seat) {
        if (this.prompt && this.prompt.key === 'X' && this.prompt.text !== 'CLIMB DOWN' && this.prompt.text !== 'GRAB ZIPLINE') inp.interact = false; // used by the vehicle / pickup
        soldier.update(dt, inp);
        if (inp.slide && !soldier._slide) controller.crouchToggled = !controller.crouchToggled; // no slide happened: plain crouch
      }
    } else if (!soldier.alive) soldier.update(dt, null); // ragdoll / explosion fling
    if (this.proxy) { this.proxy.update(now); this._checkProxyClass(); }

    const isHero = soldier.classKey === 'HERO';
    const aiming = canControl && inp.aim && !isHero && !seat;
    if (seat) {
      const D = seat.v.def, cam = D.cam || {};
      const piv = this._vehPivot || (this._vehPivot = new THREE.Vector3());
      vehs._pivot(seat.v, seat.k, piv);
      if (seat.v.type !== 'WARDEN') piv.copy(seat.v.pos);
      const zoom = inp.aim && cam.zoom ? cam.zoom : 1;
      controller.updateVehicleCamera(world.camera, piv, world, dt, { dist: cam.dist, up: cam.up, side: cam.side || 0, zoom,
        minPitch: seat.v.type === 'WARDEN' ? -0.45 : -0.6, maxPitch: 0.6 });
    } else controller.updateCamera(world.camera, soldier, world, dt, aiming);
    world.camera.updateMatrixWorld();
    controller.crosshairRay(world.camera, this._rayO, this._rayD);
    // own body hidden while looking through a scope or sealed inside a vehicle
    const hideSelf = (!seat && controller.scoped && controller.adsT > 0.55) || (seat && seat.v.def.seats[seat.k].hidden);
    if (hideSelf !== this._hiddenSelf) { this._hiddenSelf = hideSelf; world.setSoldierVisible(this.handle, !hideSelf); }
    // hero / killstreak keys
    if (canControl && inp.hero && !seat) this.tryHero();
    if (canControl && inp.recon) {
      if (battle.useRecon()) this.hud.message('RECON PULSE — HOSTILES MARKED', '#ff6a5a');
      else if (!battle.rewards.recon) this.hud.message('RECON PULSE NEEDS A 3-KILL STREAK', '#9a9384');
    }
    const fireBlocked = this._orbitalInput(canControl, inp);
    const vctl = this._vctl || (this._vctl = {});
    vctl.throttle = canControl ? inp.moveZ : 0; vctl.steer = canControl ? inp.moveX : 0;
    vctl.aimYaw = controller.yaw; vctl.aimPitch = controller.pitch;
    vctl.fire = canControl && inp.fire && !fireBlocked; vctl.alt = canControl && inp.aim; vctl.boost = canControl && inp.sprint;
    vctl.rayO = this._rayO; vctl.rayD = this._rayD;
    battle.update(dt, {
      fire: canControl && inp.fire && !fireBlocked && !seat, fireEdge: canControl && inp.fireEdge && !fireBlocked, aim: aiming,
      grenade: canControl && inp.grenade && !seat, aimRayOrigin: this._rayO, aimRayDir: this._rayD,
      gadget: canControl && inp.gadget && !seat && !isHero,
      guard: canControl && isHero && inp.aim, dash: canControl && inp.dash, slam: canControl && inp.slam,
      moveX: inp.moveX, moveZ: inp.moveZ,
      slot: canControl ? inp.slot : -1, slotToggle: canControl && inp.slotToggle, reload: canControl && inp.reload,
      veh: vctl,
    });
    // camera recoil from this frame's shots (player can pull it down; the rest auto-recovers)
    const ro = soldier.recoilOut;
    if (ro && (ro.p || ro.y)) {
      const wd = soldier.wdef();
      controller.addRecoil(ro.p, ro.y, wd.recoil ? wd.recoil.recover : 0.06);
      this.hud.kick(ro.p);
      ro.p = 0; ro.y = 0;
    }
    if (!soldier.alive && !this.dead && !this.over) this.onLocalDeath(null);
    this._heroSounds(dt);
    this._footsteps(dt, seat);
    this._ambience(dt);
    if (this.audio && this.audio.vehicleEngine) this.audio.vehicleEngine(seat ? seat.v.type : null, seat ? Math.min(1, (seat.v.speed || 0) / (seat.v.def.maxSpeed || 10)) : 0, seat ? seat.v.boosting : false);
    // camera shake (slams, orbital blasts)
    if (this.shake > 0.001) {
      const k = this.shake * this.shake;
      world.camera.position.x += (Math.random() - 0.5) * 0.5 * k;
      world.camera.position.y += (Math.random() - 0.5) * 0.5 * k;
      world.camera.position.z += (Math.random() - 0.5) * 0.5 * k;
      this.shake = Math.max(0, this.shake - dt * 2.2);
    }

    // sandstorm: muffle + wind
    if (this.audio && this.audio.setMuffle) this.audio.setMuffle(battle.events ? battle.events.storm : 0);
    // overheat cue
    const hot = !!soldier.overheated && soldier.alive;
    if (hot && !this._wasHot && this.audio) this.audio.overheat();
    this._wasHot = hot;
    this.mstats.best = Math.max(this.mstats.best, battle.streak || 0);

    // network (the startup freeze is covered by Net's hold / local-stall handling)
    if (this.net) this._recordHistories();
    if (this.net && this.net.connected) {
      if (now - this._sentState >= STATE_MS - 1) {
        this._sentState = now;
        const st = RemoteSoldier.pack(soldier);
        st.k = this.stats.kills; st.d = this.stats.deaths;
        this.net.send('g_state', st);
      }
      if (seat && now - this._sentVeh >= VEH_MS - 1) {
        this._sentVeh = now;
        const vp = vehs.packLocal();
        if (vp) this.net.send('g_veh', vp);
      }
      if (this.authority && now - this._sentSnap >= SNAP_MS - 1) {
        this._sentSnap = now;
        this.net.send('g_snap', this._packSnap(false));
      }
    }

    // win (fallback if the event was missed)
    if (!this.over && battle.winner) this.showEnd(battle.winner);
    if (this.dead) this._refreshDeathUI(false);

    world.update(dt);
    world.render();
    this.hud.setCenter(canControl && !controller.locked ? 'CLICK TO ENGAGE' : '');
    this.hud.update(dt, {
      soldier, battle, world, camera: world.camera, myTeam: this.myTeam, myId: this.myId, aiming,
      scoreboard: (inp.scoreboard || (this.dead && controller.keys.has('Tab'))) && !this.over,
      stats: this.stats,
      online: this.online, ping: this.net ? this.net.ping : null,
      path: this.net ? (this.net.state === 'reconnecting' ? 'RECONNECTING' : this.net.path ? this.net.path.type : null) : null,
      orbital: this.orb,
      ctl: controller, seat: battle.vehicles.localSeat(), prompt: this.prompt, mode: this.mode,
      event: battle.events ? battle.events.hud() : null,
    });
  }

  // ------------------------------------------------------------------ online helpers
  /** Pose histories for lag-compensated hit validation: our own soldier (victim side) and, on the host, every bot. */
  _recordHistories() {
    const t = performance.now(), s = this.soldier;
    if (s.alive) this._myHist.record(t, s.position.x, s.position.y, s.position.z); else this._myHist.clear();
    if (!this.authority || t - this._botHistT < 30) return;
    this._botHistT = t;
    const seen = new Set();
    for (const b of this.battle.bots) {
      const so = b.soldier;
      seen.add(so.id);
      let h = this._botHist.get(so.id);
      if (!h) { h = new PoseHistory(); this._botHist.set(so.id, h); }
      if (so.alive) h.record(t, so.position.x, so.position.y, so.position.z); else h.clear();
    }
    if (this._botHist.size > seen.size + 8) for (const id of this._botHist.keys()) if (!seen.has(id)) this._botHist.delete(id);
  }

  /** Host snapshot, 15 Hz: bot + vehicle rows delta-compressed against the previous message (reliable ordered channel),
   *  slow-changing sections only when they change, kill feed only new entries. full = reset baselines (after a reconnect). */
  _packSnap(full) {
    const E = this._snapEnc, b = this.battle;
    if (full) { E.bots.reset(); E.veh.reset(); E.last = {}; E.feedSeq = -1; b._snapCount = 0; } // count 0 -> next snapshot carries stats/captures
    const snap = b.makeSnapshot();
    const q2 = (x) => Math.round(x * 100) / 100;
    for (const row of snap.bots) { row[4] = q2(row[4]); row[5] = q2(row[5]); } // yaw / pitch at 0.01 rad
    const out = { t: snap.t, z: 2, b: E.bots.encode(snap.bots) };
    if (full) out.full = 1;
    if (snap.veh) out.v = E.veh.encode(snap.veh);
    for (const k of SNAP_KEYS) {
      if (snap[k] === undefined) continue;
      const j = JSON.stringify(snap[k]);
      if (full || j !== E.last[k]) { out[k] = snap[k]; E.last[k] = j; }
    }
    const feed = (snap.feed || []).filter((f) => f[0] > E.feedSeq);
    if (feed.length) { out.feed = feed; E.feedSeq = Math.max(E.feedSeq, ...feed.map((f) => f[0])); }
    for (const k of ['gn', 'vf', 'cp', 'st', 'co']) if (snap[k] !== undefined) out[k] = snap[k];
    return out;
  }
  /** Guest: rebuild a full snapshot from the delta format (legacy full snapshots pass straight through). */
  _unpackSnap(p) {
    if (p.z !== 2) return p;
    const D = this._snapDec;
    if (p.full) { D.bots.reset(); D.veh.reset(); }
    const snap = { ...p, bots: D.bots.decode(p.b) };
    if (p.v) snap.veh = D.veh.decode(p.v);
    delete snap.b; delete snap.v;
    return snap;
  }

  /** Link came back after a drop: re-sync. Host re-sends a full snapshot; guest re-sends its soldier / seat. */
  onReconnected() {
    if (this.disposed || !this.net) return;
    this.linkDown = false;
    if (this.proxy) this.proxy.clearBuffer();
    this._sentState = -1e9; this._sentVeh = -1e9;
    if (this.authority) {
      this.net.send('g_snap', this._packSnap(true));
      this._sentSnap = performance.now();
      if (this.over && this.battle.winner) this.net.send('g_win', { team: this.battle.winner });
    } else {
      const ls = this.battle.vehicles.localSeat();
      this.net.send('g_resync', { seat: ls ? { id: ls.v.id, k: ls.k } : null, alive: this.soldier.alive, cl: this.soldier.classKey });
      const vp = ls ? this.battle.vehicles.packLocal() : null;
      if (vp) this.net.send('g_veh', vp);
    }
    const st = RemoteSoldier.pack(this.soldier);
    st.k = this.stats.kills; st.d = this.stats.deaths;
    this.net.send('g_state', st);
    this.hud.message('LINK RESTORED', '#8dffb0');
  }

  /** Host: the guest re-asserted its seat after a reconnect — keep it if still valid, otherwise grant / revoke. */
  _onResync(p) {
    const vehs = this.battle.vehicles, proxy = this.proxy;
    if (!proxy) return;
    const claim = p.seat && p.seat.id != null ? { id: p.seat.id, k: p.seat.k | 0 } : null;
    const cur = proxy.vehicle ? { id: proxy.vehicle.id, k: proxy.seat } : null;
    if (claim) {
      if (cur && cur.id === claim.id && cur.k === claim.k) { this.net.send('g_seatok', { id: claim.id, k: claim.k, ok: 1 }); return; }
      const r = vehs.onSeatRequest({ id: claim.id, k: claim.k, act: 'in' }, proxy);
      this.net.send('g_seatok', { id: claim.id, k: claim.k, ok: r.ok ? 1 : 0 });
    } else if (cur) {
      vehs.exit(proxy, true);
    }
  }

  netExtra() {
    const p = this.proxy;
    const bots = this.battle.bots.length;
    return `GROUND ${this.authority ? 'HOST' : 'GUEST'} · bots ${bots}${p ? ` · ally ${p.interpMode} err ${p.smoother.magnitude.toFixed(2)} m` : ''}\nHITS   ok ${this.netAccepts} / rejected ${this.netRejects}`;
  }

  // ------------------------------------------------------------------ heroes / killstreaks
  tryHero() {
    const b = this.battle;
    if (this.soldier.classKey === 'HERO') return false;
    if (!b.heroReady) { this.hud.message(`HERO NEEDS ${HERO.POINTS} BATTLE POINTS (${Math.floor(b.heroPoints)})`, '#9a9384'); return false; }
    const r = b.tryBecomeHero();
    if (!r.ok && r.reason === 'occupied') this.hud.message('ALLY HERO ON THE FIELD — YOU WILL DEPLOY WHEN THE SLOT FREES', '#ffb347');
    return r.ok;
  }

  /** Hold 5 to aim an orbital strike, release (or click) to call it. Returns true while targeting (blocks firing). */
  _orbitalInput(canControl, inp) {
    const o = this.orb, b = this.battle;
    const wasTargeting = o.targeting;
    if (!canControl || !b.rewards.orbital) {
      if (o.targeting) { o.targeting = false; b.fx.setTarget(null); }
      if (canControl && inp.orbital && !b.rewards.orbital) this.hud.message('ORBITAL STRIKE NEEDS A 5-KILL STREAK', '#9a9384');
      return false;
    }
    if (inp.orbital || inp.orbitalHeld) o.targeting = true;
    if (!o.targeting) return false;
    // ground point under the crosshair (max 150 m from the player)
    const hit = this.world.raycast(this._rayO, this._rayD, ORBITAL.RANGE + 40);
    o.valid = false;
    if (hit) {
      o.pos.copy(hit.point);
      const g = this.world.groundY(o.pos.x, o.pos.z, o.pos.y + 0.5);
      if (Number.isFinite(g)) o.pos.y = g;
      o.dist = o.pos.distanceTo(this.soldier.position);
      o.valid = o.dist <= ORBITAL.RANGE;
    }
    b.fx.setTarget(hit ? o.pos : null, o.valid);
    const confirm = (wasTargeting && !inp.orbitalHeld && !inp.orbital) || inp.fireEdge;
    if (confirm) {
      o.targeting = false; b.fx.setTarget(null);
      if (o.valid && b.callOrbital(o.pos.clone())) this.hud.message('ORBITAL STRIKE INBOUND', '#ff6a5a');
      else this.hud.message('ORBITAL STRIKE CANCELLED — NO VALID TARGET', '#9a9384');
      return true;
    }
    return true;
  }

  /** Swing whooshes / jet bursts of every soldier nearby + the blade hum of the nearest hero. */
  _heroSounds() {
    const a = this.audio;
    const cam = this.world.camera.position;
    let humD = 1e9, humTeam = 'blue';
    for (const s of this.battle.allSoldiers()) {
      const an = s.anim;
      if (!an) continue;
      let st = this._sndState.get(s);
      if (!st) { st = { si: an.swingId || 0, jet: an.jet || 0 }; this._sndState.set(s, st); continue; }
      const d = s.position.distanceTo(cam);
      if ((an.swingId || 0) !== st.si) {
        st.si = an.swingId || 0;
        if (a && s.alive && d < 45) a.swingWhoosh(Math.min(0.9, 12 / Math.max(4, d)), an.combo === 3);
      }
      const jet = an.jet || 0;
      if (jet > 0.8 && st.jet <= 0.8 && a && d < 60) a.jetBurst(Math.min(0.8, 14 / Math.max(5, d)));
      st.jet = jet;
      if (s.classKey === 'HERO' && s.alive && d < humD) { humD = d; humTeam = s.team; }
    }
    if (a && a.heroHum) a.heroHum(humD < 30 ? Math.min(1, 1.15 - humD / 30) : 0, humTeam);
    if (this._sndState.size > 80) this._sndState.clear();
  }

  _fxFeedback(d) {
    const a = this.audio;
    const pos = d.pos;
    const dist = pos ? pos.distanceTo(this.world.camera.position) : 999;
    switch (d.k) {
      case 'slam':
        if (a) a.slamBoom(dist);
        if (dist < 22) this.shake = Math.max(this.shake, 1 - dist / 22);
        break;
      case 'dash': if (a && dist < 50) a.dashWhoosh(Math.min(0.9, 14 / Math.max(4, dist))); break;
      case 'guardbreak': if (a && dist < 40) a.guardBreak(Math.min(1, 12 / Math.max(4, dist))); break;
      case 'recon': if (a && d.team === this.myTeam) a.reconPing(); break;
      case 'orbital': if (a) a.orbitalWarn(); break;
    }
  }

  // debug / test hooks
  debugHero() { this.battle.heroPoints = HERO.POINTS; return this.tryHero(); }
  debugStreak(n = 5) { for (let i = 0; i < n; i++) this.battle._localKill(false); return { ...this.battle.rewards }; }

  _checkProxyClass() {
    const p = this.proxy;
    if (p.classKey === this._proxyClass) return;
    this._proxyClass = p.classKey;
    // rebuild the mesh so the rival carries the right armor/weapon
    try {
      this.world.removeSoldier(this.proxyHandle);
      this.proxyHandle = this.world.addSoldier(p, this.rivalTeam);
      const r = (this.battle.remotes || []).find(x => x.soldier === p);
      if (r) r.handle = this.proxyHandle;
    } catch (e) { console.warn('proxy rebuild', e); }
  }

  // ------------------------------------------------------------------ battle events
  isMe(x) { return x === this.soldier || x === this.myId || (x && typeof x === 'object' && x.id === this.myId); }
  idOf(x) { return x == null ? null : typeof x === 'object' ? (x.id ?? null) : x; }
  nameOf(x) { return x == null ? null : typeof x === 'object' ? (x.name || x.id) : String(x); }

  _distVol(pos, near = 25, max = 0.7) {
    if (!pos) return 0.3;
    const d = pos.distanceTo(this.world.camera.position);
    return Math.min(max, near / Math.max(8, d));
  }

  onBattleEvent(type, d) {
    const a = this.audio;
    d = d || {};
    switch (type) {
      case 'fire': {
        // local player shot (sound comes from 'shot')
        this.hud.shotFired();
        if (this.net && d.origin && d.dir) this.net.send('g_fire', { o: arr3(d.origin), d: dir3(d.dir), c: d.color, s: d.speed, id: this.myId, cl: this.soldier.classKey,
          w: d.w, n: d.n > 1 ? d.n : undefined, sz: d.sz && d.sz !== 1 ? Math.round(d.sz * 100) / 100 : undefined });
        break;
      }
      case 'shot': {
        if (!a) break;
        if (d.local) { a.blaster(d.sound || this.soldier.classKey, 0.8, this.myTeam, d.charge); break; }
        const v = this._distVol(d.pos, 18, 0.5);
        if (v > 0.04) a.blaster(d.sound || d.classKey || 'TROOPER', v, d.team || 'red', d.charge);
        break;
      }
      case 'vehShot': {
        if (!a) break;
        const v = d.local ? 0.85 : this._distVol(d.pos, 22, 0.6);
        if (v > 0.04) a.blaster(d.sound || 'turret', v, d.team || 'red');
        break;
      }
      case 'swap': if (a && a.swapClack) a.swapClack(); break;
      case 'reload': if (a && a.reloadSound) a.reloadSound(d.key); break;
      case 'dryFire': if (a && a.dryClick) a.dryClick(); this.hud.message('NO CELLS — FIND A SUPPLY CRATE', '#ff9a3d'); break;
      case 'score': this.hud.popup(`+${d.pts} ${d.label}`, d.label === 'DEFEND' ? '#5fe8ff' : d.label.startsWith('CAPTURE') ? '#ffd257' : '#fff3dc'); if (d.label === 'CAPTURE') this.mstats.caps++; break;
      case 'pointAlert': this._pointAlert(d); break;
      case 'siegeStage': {
        const atk = this.myTeam === SIEGE.ATTACKER;
        this.hud.announce(atk ? `OBJECTIVE ${d.ids.join(' + ')}` : `FALL BACK TO ${d.ids.join(' + ')}`, atk ? TEAM_HEX[this.myTeam] : '#ff9a3d', `+${Math.round(d.bonus / 60 * 10) / 10} MIN · THE FRONT ADVANCES`);
        if (a && a.announcer) a.announcer(atk ? 'captured' : 'lost');
        break;
      }
      case 'siegeRefund': if (this.myTeam === SIEGE.ATTACKER) this.hud.popup(`+${d.tickets} REINFORCEMENTS`, '#9ff0ff'); break;
      case 'siegeOvertime': this.hud.alert('OVERTIME', '#ff9a3d', 'ATTACKERS ON THE OBJECTIVE'); if (a && a.announcer) a.announcer('attack'); break;
      case 'vehEnter': if (d.local) { this.hud.message(`${VEHICLES[d.type].name.toUpperCase()} — [X] EXIT`, '#ffb347'); if (a && a.vehicleEnter) a.vehicleEnter(); } break;
      case 'vehExit': break;
      case 'vehDestroyed': {
        const dist = d.pos ? d.pos.distanceTo(this.world.camera.position) : 99;
        if (a) a.grenadeBoom(Math.max(4, dist * 0.6));
        if (dist < 40) this.shake = Math.max(this.shake, Math.min(1, 1.1 - dist / 40));
        if (d.killerId === this.myId) { this.hud.popup(`+200 ${VEHICLES[d.type].name.toUpperCase()} DESTROYED`, '#ffd257'); this.battle.score += 200; this.mstats.vehKills++; }
        break;
      }
      case 'vehCrash': if (a && d.pos && this._distVol(d.pos, 15, 0.6) > 0.05) a.impact(this._distVol(d.pos, 15, 0.9)); break;
      case 'vehRam': if (a && d.pos) a.hullCrunch(); break;
      case 'vehSpawn': break;
      case 'seatReq': if (this.net) this.net.send('g_seat', { id: d.id, k: d.k, act: d.act }); break;
      case 'vehHit': if (this.net) this.net.send('g_vhit', { id: d.id, dmg: d.dmg, att: d.att, w: d.w }); break;
      case 'propHit': if (this.net) this.net.send('g_prop', { id: d.id, dmg: d.dmg, att: d.att }); break;
      case 'propDestroyed': if (this.net && this.authority) this.net.send('g_propx', { id: d.id, att: d.att }); break;
      case 'propBreak': if (a && d.pos) { const v = this._distVol(d.pos, 12, 0.6); if (v > 0.04) a.crateBreak ? a.crateBreak(v) : a.impact(v); } break;
      case 'pickTaken': if (this.net) this.net.send('g_pick', { vid: d.vid, p: d.p }); break;
      case 'hit': {
        // emitted only for hits by the local player (bots, remote human)
        this.hud.hitmarker(d.killed ? 'kill' : d.head ? 'head' : 'hit');
        if (a) d.head ? a.headshot() : a.hit();
        break;
      }
      case 'impact': if (a && d.pos) { const v = this._distVol(d.pos, 10, 0.35); if (v > 0.05) a.impact(v); } break;
      case 'playerHit': {
        this.hud.damageFrom(d.fromPos, d.dmg);
        if (a) a.hullCrunch();
        if (d.attackerId != null || d.attacker != null) this.lastAttacker = { id: this.idOf(d.attacker ?? d.attackerId), name: this.nameOf(d.attacker), t: performance.now() };
        break;
      }
      case 'kill': {
        // host/solo: from its own sim; guest: replayed from the host's kill feed (killer === local)
        if (this.isMe(d.victim)) { this.onLocalDeath(d.killer, d); break; }
        if (this.isMe(d.killer)) this._creditKill(this.nameOf(d.victim), d.head);
        break;
      }
      case 'remoteHit': {
        // something on this peer hit the REMOTE human (local player, or a bot on the host) — its owner applies damage
        if (this.net) this.net.send('g_hit', { victimId: d.victimId ?? this.rivalId, dmg: d.dmg, head: !!d.head, attackerId: d.attackerId ?? null,
          from: d.fromPos ? arr3(d.fromPos) : arr3(this.soldier.position), kb: d.kb || undefined, w: d.weapon || undefined,
          p: d.pos || undefined, rt: Number.isFinite(d.rt) ? Math.round(d.rt) : undefined });
        break;
      }
      case 'botHit': {
        if (this.net) this.net.send('g_bothit', { botId: d.botId, dmg: d.dmg, head: !!d.head, attackerId: d.attackerId ?? this.myId, kb: d.kb || undefined, w: d.weapon || undefined,
          p: d.pos || undefined, rt: Number.isFinite(d.rt) ? Math.round(d.rt) : undefined });
        break;
      }
      case 'grenade': {
        if (a) a.grenadeThrow();
        if (this.net && d.origin && d.vel) this.net.send('g_grenade', { o: arr3(d.origin), v: arr3(d.vel), id: this.myId });
        break;
      }
      case 'explosion': case 'grenadeExplode': {
        const dist = d.pos ? d.pos.distanceTo(this.world.camera.position) : 30;
        if (a) a.grenadeBoom(d.big ? dist * 0.7 : dist);
        if (d.big && dist < 25) this.shake = Math.max(this.shake, 0.8 - dist / 32);
        break;
      }
      case 'pointCaptured': break;
      // ---- v3: gadgets, mines, revives, events, call-outs
      case 'barrier': if (this.net) this.net.send('g_gadget', { k: 'barrier', id: d.id, p: d.p, y: d.y, team: d.team, owner: d.owner }); if (a && a.barrierUp) a.barrierUp(this._distVol(new THREE.Vector3(...d.p), 12, 0.7)); break;
      case 'mine': if (this.net) this.net.send('g_mine', { id: d.id, o: d.o, v: d.v, team: d.team, owner: d.owner }); if (a && d.local) a.grenadeThrow(); break;
      case 'mineBoom': if (this.net && this.authority) this.net.send('g_mineboom', { id: d.id }); break;
      case 'gadget': {
        if (!a) break;
        const v = d.local ? 0.8 : this._distVol(d.pos, 14, 0.5);
        if (d.k === 'grapple' && a.grappleFire) a.grappleFire(v);
        else if (d.k === 'ion' && a.ionCharge) a.ionCharge(v);
        break;
      }
      case 'gadgetFail': this.hud.message(d.reason || 'GADGET UNAVAILABLE', '#9a9384'); break;
      case 'vehIon': if (a && a.ionZap && d.pos) a.ionZap(this._distVol(d.pos, 20, 0.7)); break;
      case 'reviveReq': if (this.net) this.net.send('g_revive', { victimId: d.victimId, byId: d.byId }); break;
      case 'reviveRemote': if (this.net) this.net.send('g_revived', { victimId: d.victimId, byId: d.byId, by: this.nameOf(this.battle._findSoldier(d.byId)) }); break;
      case 'revived': if (d.local) this._onRevived(d.by); break;
      case 'reviveDone': {
        if (d.victim && d.victim.team === this.myTeam && d.victim !== this.soldier && d.reviver !== this.soldier) this.hud.message(`${String(d.reviver ? d.reviver.name : 'ALLY').toUpperCase()} REVIVED ${String(d.victim.name).toUpperCase()}`, '#8dffb0');
        if (d.reviver === this.soldier && a && a.reviveChime) a.reviveChime();
        break;
      }
      case 'callout': if (d.team === this.myTeam && !this.over) this.hud.callout(d.text); break;
      case 'battleEvent': this._battleEvent(d); break;
      case 'win': {
        if (this.authority && this.net) this.net.send('g_win', { team: d.team });
        this.showEnd(d.team);
        break;
      }
      // ---- heroes / killstreaks
      case 'fx': if (this.net) this.net.send('g_fx', d); break;
      case 'orbitalRequest': if (this.net) this.net.send('g_orbital', d); break;
      case 'fxShown': this._fxFeedback(d); break;
      case 'heroEnter': {
        const mine = d.team === this.myTeam;
        this.hud.announce(`${d.title || heroTitle(d.team)} HAS ENTERED THE FIELD`, mine ? TEAM_HEX[d.team] : '#ff5533',
          d.local ? 'YOU ARE THE CHAMPION — LMB COMBO · C/RMB GUARD · Q DASH · E SLAM' : (d.name ? String(d.name).toUpperCase() : (mine ? 'ALLIED CHAMPION' : 'ENEMY CHAMPION')));
        if (a) a.heroEnter(mine);
        if (d.local) this.hud.showHint('<kbd>LMB</kbd>/<kbd>F</kbd> arc-blade combo (3 hits) &nbsp; <kbd>C</kbd>/<kbd>RMB</kbd> hold: guard (blocks bolts from the front) &nbsp; <kbd>Q</kbd> blink dash &nbsp; <kbd>E</kbd> shockwave slam &nbsp; <kbd>Space</kbd> in the air: jet', 14);
        break;
      }
      case 'heroDown': this.hud.message(`${d.title} HAS FALLEN`, d.team === this.myTeam ? '#ff9a3d' : '#ffb347'); break;
      case 'heroReady': this.hud.message('HERO READY — PRESS [H]', '#ffb347'); if (a) a.heroReady(); break;
      case 'heroQueueDone': break;
      case 'streakReward': {
        this.hud.message(d.kind === 'recon' ? `${d.streak} KILL STREAK — RECON PULSE READY [4]` : `${d.streak} KILL STREAK — ORBITAL STRIKE READY [5]`, '#ffd257');
        if (a) a.streakReady();
        break;
      }
      case 'allyRecon': this.hud.message('ALLY RECON PULSE — HOSTILES MARKED', '#ff6a5a'); if (a) a.reconPing(); break;
      case 'enemyRecon': this.hud.message('ENEMY RECON PULSE DETECTED', '#ff9a3d'); break;
      case 'meleeHit': if (a && d.pos) { const v = this._distVol(d.pos, 14, 0.9); if (v > 0.04) a.bladeHit(v); } break;
      case 'guardAbsorb': if (a && d.pos) { const v = this._distVol(d.pos, 10, 0.6); if (v > 0.04) a.guardAbsorb(v); } break;
      case 'orbitalBlast': {
        const dist = d.pos ? d.pos.distanceTo(this.world.camera.position) : 99;
        if (a) a.orbitalBlast(dist);
        if (dist < 45) this.shake = Math.max(this.shake, Math.min(1, 1.2 - dist / 45));
        break;
      }
    }
  }

  _battleEvent(d) {
    const a = this.audio;
    if (d.phase === 'end') { if (d.kind === 'sandstorm') this.hud.message('THE SANDSTORM PASSES', '#e0b070'); return; }
    const where = d.where || '';
    if (d.kind === 'drop') {
      if (d.phase === 'warn') this.hud.announce('SUPPLY DROP INBOUND', '#ffd257', `POWER WEAPON LANDING · ${where} — FIRST TO IT TAKES IT [X]`);
      else this.hud.alert('SUPPLY DROP LANDED', '#ffd257', where);
    } else if (d.kind === 'artillery') {
      if (d.phase === 'warn') { this.hud.announce('ARTILLERY BARRAGE', '#ff5a3d', `${where} — CLEAR THE RED ZONE`); if (a && a.siren) a.siren(); }
    } else if (d.kind === 'sandstorm') {
      if (d.phase === 'warn') this.hud.announce('SANDSTORM', '#e0b070', 'VISIBILITY DROPPING FOR 60 SECONDS');
    } else if (d.kind === 'overload') {
      if (d.phase === 'warn') this.hud.announce(`POINT ${d.pt} OVERLOAD`, '#9ff0ff', 'DOUBLE CAPTURE SPEED, SCORE AND TICKET DRAIN FOR 60 SECONDS');
    }
    if (d.phase === 'warn' && a && a.announcer) a.announcer('attack');
  }

  _pointAlert(d) {
    const mine = d.team === this.myTeam, a = this.audio;
    let text, col, kind;
    if (d.kind === 'attack') { if (!mine) return; text = `POINT ${d.id} UNDER ATTACK`; col = '#ff9a3d'; kind = 'attack'; }
    else if (d.kind === 'lost') { text = mine ? `WE LOST ${d.id}` : `${d.id} NEUTRALIZED`; col = mine ? '#ff5533' : '#e9e2d4'; kind = mine ? 'lost' : 'neutral'; }
    else { text = mine ? `WE CAPTURED ${d.id}` : `ENEMY CAPTURED ${d.id}`; col = mine ? TEAM_HEX[this.myTeam] : '#ff5533'; kind = mine ? 'captured' : 'lost'; }
    this.hud.alert(text, col);
    if (a) { if (a.announcer) a.announcer(kind); else a.capture(kind === 'captured'); }
  }

  /** Footsteps by surface (local soldier) + landing thuds / slide / vault sounds. */
  _footsteps(dt, seat) {
    const s = this.soldier, a = this.audio, an = s.anim;
    if (!a || !a.footstep || seat || !s.alive) { this._stepPh = an.phase || 0; return; }
    const ph = an.phase || 0;
    if (s.grounded && Math.floor(ph / Math.PI) !== Math.floor(this._stepPh / Math.PI) && (an.speed || 0) > 0.8) {
      const surf = this.world.surfaceAt ? this.world.surfaceAt(s.position.x, s.position.z, s.position.y) : 'dirt';
      a.footstep(surf, Math.min(1, (an.speed || 0) / 7) * (s.crouching ? 0.45 : 1));
    }
    this._stepPh = ph;
    if ((an.slideSeq || 0) !== (this._slideSeq || 0)) { this._slideSeq = an.slideSeq; if (a.slide) a.slide(); }
    if ((an.mantleSeq || 0) !== (this._mantleSeq || 0)) { this._mantleSeq = an.mantleSeq; if (a.vault) a.vault(); }
    if ((an.rollSeq || 0) !== (this._rollSeq || 0)) { this._rollSeq = an.rollSeq; if ((an.dodgeSeq || 0) !== (this._dodgeSeq || 0)) { this._dodgeSeq = an.dodgeSeq; if (a.dodge) a.dodge(); else if (a.slide) a.slide(); } else if (a.landing) a.landing(1); }
    if (s.lastFallDamage) { s.lastFallDamage = 0; this.hud.damageFrom(null); if (a.landing) a.landing(1.4); }
    if (!this._wasGrounded && s.grounded && (s.lastLanding || 0) > 1.5 && a.landing) a.landing(Math.min(1, s.lastLanding / 6));
    this._wasGrounded = s.grounded;
  }

  /** Distant battle chatter + far explosions so the field never feels empty. */
  _ambience(dt) {
    const a = this.audio;
    if (!a || !a.distantBattle || this.over) return;
    this._ambT -= dt;
    if (this._ambT > 0) return;
    let busy = 0;
    const cam = this.world.camera.position;
    for (const b of this.battle.bots) if (b.soldier.alive && b.soldier.anim.firing && b.soldier.position.distanceToSquared(cam) > 60 * 60) busy++;
    const k = Math.min(1, 0.25 + busy / 8);
    a.distantBattle(k, Math.random() < 0.12 * k);
    this._ambT = 0.35 + Math.random() * (2.6 - 1.8 * k);
  }

  _creditKill(victimName, head) {
    this.stats.kills++;
    this.hud.hitmarker('kill');
    if (this.audio) this.audio.kill(1);
    this.hud.message(`${head ? 'HEADSHOT · ' : ''}${String(victimName || 'ENEMY').toUpperCase()} DOWN`, '#ffb347');
  }

  _zipNear(s) {
    for (const Z of this.world.ziplines || []) {
      const ax = Z.a[0], ay = Z.a[1], az = Z.a[2], dx = Z.b[0] - ax, dy = Z.b[1] - ay, dz = Z.b[2] - az;
      const L2 = dx * dx + dy * dy + dz * dz, hx = s.position.x, hy = s.position.y + 2, hz = s.position.z;
      const t = Math.max(0, Math.min(1, ((hx - ax) * dx + (hy - ay) * dy + (hz - az) * dz) / L2));
      if (t < 0.9 && Math.hypot(ax + dx * t - hx, ay + dy * t - hy, az + dz * t - hz) < 1.8) return Z;
    }
    return null;
  }
  /** Our soldier was revived where they fell. */
  _onRevived(by) {
    if (!this.dead) return;
    this.dead = false;
    this.deathEl.classList.add('hidden');
    this.controller.setEnabled(true); this.controller.requestLock();
    this.controller.setLook(this.soldier.yaw, 0);
    this.hud.message(by ? `REVIVED BY ${String(by).toUpperCase()}` : 'REVIVED', '#8dffb0');
    if (this.audio && this.audio.reviveChime) this.audio.reviveChime();
    if (this.net) this.net.send('g_respawn', { id: this.myId, cl: this.soldier.classKey, p: arr3(this.soldier.position), y: this.soldier.yaw, rv: 1 });
  }

  // ------------------------------------------------------------------ death / respawn
  onLocalDeath(killer, d) {
    if (this.dead) return;
    this.dead = true;
    this.deathAt = performance.now();
    if (this.soldier.classKey === 'HERO') this.chosenClass = CLASSES[this.soldier._prevClass] && this.soldier._prevClass !== 'HERO' ? this.soldier._prevClass : 'TROOPER';
    if (this.orb.targeting) { this.orb.targeting = false; this.battle.fx.setTarget(null); }
    this.stats.deaths++;
    let killerId = this.idOf(killer), killerName = this.nameOf(killer);
    const la = this.lastAttacker;
    if (killerId == null && la && performance.now() - la.t < 4000) { killerId = la.id; killerName = la.name || killerName; }
    if (killerId === this.rivalId && this.proxy) killerName = this.proxy.name;
    if (this.net) this.net.send('g_died', { victimId: this.myId, killerId, head: !!(d && d.head) });
    if (this.audio) this.audio.defeatSting ? this.audio.defeatSting() : this.audio.hullCrunch();
    this.controller.setEnabled(false);
    this.controller.exitLock();
    this.lastAttacker = null;
    const by = this.deathEl.querySelector('.by');
    by.textContent = killerName ? `TAKEN DOWN BY ${String(killerName).toUpperCase()}${d && d.head ? ' · HEADSHOT' : ''}` : 'TAKEN DOWN';
    this.chosenSpawn = null;
    this._buildLoadoutUI();
    this.deathEl.classList.remove('hidden');
    this._refreshDeathUI(true);
  }

  _refreshDeathUI(force) {
    const now = performance.now();
    if (!force && now - (this._deathUiT || 0) < 250) return;
    this._deathUiT = now;
    const rl = this.battle.canRevive(this.soldier) ? this.battle.reviveLeft(this.soldier) : 0;
    const near = rl > 0 && ((this.battle._teamLists && this.battle._teamLists[this.myTeam]) || []).some((o) => o !== this.soldier && o.alive && o.position.distanceTo(this.soldier.position) < 25);
    this.deathEl.querySelector('.revive').textContent = rl > 0 ? (near ? `ALLIES NEARBY CAN REVIVE YOU · ${rl.toFixed(1)} s` : `REVIVE WINDOW · ${rl.toFixed(1)} s`) : '';
    const left = Math.max(0, this.battle.respawnDelay(this.myTeam) - (now - this.deathAt) / 1000);
    this.deathEl.querySelector('.timer').textContent = left > 0 ? `REINFORCEMENTS IN ${left.toFixed(1)} s` : 'READY TO DEPLOY';
    const btn = this.deathEl.querySelector('[data-a="deploy"]');
    btn.disabled = left > 0 || this.over;
    btn.textContent = left > 0 ? `DEPLOY · ${Math.ceil(left)}` : 'DEPLOY';
    this.deathEl.querySelectorAll('.gm-classes .ship').forEach(el => el.classList.toggle('sel', el.dataset.cls === this.chosenClass));
    let opts = [];
    try { opts = this.battle.respawnOptions(this.myTeam) || []; } catch (e) { console.warn(e); }
    if (!opts.length) opts = [{ label: 'BASE', ...(this.world.spawnZones(this.myTeam) || [])[0] }];
    if (this.chosenClass !== 'HERO') { try { opts = opts.concat(this.battle.vehicles.spawnOptions(this.myTeam).map((o) => ({ ...o, label: 'IN ' + o.label }))); } catch (e) { console.warn(e); } }
    this._spawnOpts = opts;
    if (!this.chosenSpawn || !opts.some(o => o.label === this.chosenSpawn)) this.chosenSpawn = opts[0].label;
    const key = opts.map(o => o.label).join('|') + '#' + this.chosenSpawn;
    if (key !== this._spawnKey) {
      this._spawnKey = key;
      const box = this.deathEl.querySelector('.gm-spawns');
      box.replaceChildren(...opts.map(o => {
        const el = document.createElement('div');
        el.className = 'opt' + (o.label === this.chosenSpawn ? ' sel' : '');
        if (o.vehId) { el.style.borderColor = '#5fe8ff'; el.title = 'SPAWN IN VEHICLE — straight into the driver seat'; }
        el.textContent = o.label;
        el.onclick = () => { this.chosenSpawn = o.label; this._uiClick(); this._refreshDeathUI(true); };
        return el;
      }));
    }
  }

  deploy() {
    if (!this.dead || this.over) return;
    if (performance.now() - this.deathAt < this.battle.respawnDelay(this.myTeam) * 1000) return;
    const opts = this._spawnOpts && this._spawnOpts.length ? this._spawnOpts : (this.battle.respawnOptions(this.myTeam) || []);
    const pick = opts.find(o => o.label === this.chosenSpawn) || opts[0];
    if (!pick || !pick.position) return;
    const s = this.soldier, world = this.world;
    for (const k of CLASS_ORDER) s.loadoutPrefs[k] = this.loadouts[k];
    if (this.chosenClass !== s.classKey) {
      s.setClass(this.chosenClass);
      try { world.removeSoldier(this.handle); } catch (_) {}
      this.handle = world.addSoldier(s, this.myTeam);
      const h = (this.battle.humans || []).find(x => x.soldier === s);
      if (h && 'handle' in h) h.handle = this.handle;
      if (this.battle.localHandle !== undefined) this.battle.localHandle = this.handle;
    }
    const veh = pick.vehId ? this.battle.vehicles.byId.get(pick.vehId) : null;
    const pos = (veh ? veh.pos : pick.position).clone();
    const ang = Math.random() * Math.PI * 2, rad = veh ? veh.def.half[0] + 1.2 : 1 + Math.random() * 2.5;
    pos.x += Math.cos(ang) * rad; pos.z += Math.sin(ang) * rad;
    try { world.resolveCollision(pos, 0.4, 1.8); } catch (_) {}
    const g = world.groundY(pos.x, pos.z, pick.position.y + 1.5);
    pos.y = Number.isFinite(g) ? g : pick.position.y;
    const yaw = pick.yaw || 0;
    this.battle.respawnLocal(pos, yaw);
    if (!s.alive) s.respawn(pos, yaw);
    this.controller.setLook ? this.controller.setLook(yaw, 0) : (this.controller.yaw = yaw);
    this.dead = false;
    this.deathEl.classList.add('hidden');
    this.controller.setEnabled(true);
    this.controller.requestLock();
    if (this.net) this.net.send('g_respawn', { id: this.myId, cl: s.classKey, p: arr3(pos), y: yaw });
    if (veh && veh.alive && !veh.seats[0].occ) {
      if (this.battle.vehicles.tryEnter(s, veh, 0)) { this.controller.setLook(veh.yaw, 0); this.controller._pivotInit = false; }
      else this.hud.message('VEHICLE TAKEN — DEPLOYED BESIDE IT', '#9a9384');
    }
  }

  // ------------------------------------------------------------------ network
  onNet(type, p) {
    if (this.disposed || !p && type !== 'g_bye') return;
    const b = this.battle;
    switch (type) {
      case 'g_state':
        this._gotState = true;
        if (!this.proxy) break;
        this.proxy.pushState(p, performance.now());
        if (p.k != null) this.rivalStats.kills = p.k;
        if (p.d != null) this.rivalStats.deaths = p.d;
        break;
      case 'g_snap':
        if (!this.authority) b.applySnapshot(this._unpackSnap(p));
        break;
      case 'g_fire': {
        if (!p.o || !p.d) break;
        const o = v3(p.o), dir = v3(p.d).normalize();
        const color = p.c != null ? p.c : (this.rivalTeam === 'red' ? 0xff5533 : 0x44ccff);
        b.showRemoteFire(o, dir, color, p.s || 300, { w: typeof p.w === 'string' ? p.w : null, n: p.n | 0, sz: +p.sz || 0 });
        const snd = (WEAPONS[p.w] && WEAPONS[p.w].sound) || (VWEAPONS[p.w] && VWEAPONS[p.w].sound) || p.cl || (this.proxy && this.proxy.classKey) || 'TROOPER';
        if (this.audio) { const v = this._distVol(o, 18, 0.6); if (v > 0.03) this.audio.blaster(snd, v, this.rivalTeam); }
        break;
      }
      case 'g_veh': b.vehicles.applyRemote(p); break;
      case 'g_seat': {
        if (!this.authority || !this.proxy) break;
        const r = b.vehicles.onSeatRequest(p, this.proxy);
        if (p.act !== 'out' && this.net) this.net.send('g_seatok', { id: p.id, k: p.k, ok: r.ok ? 1 : 0 });
        break;
      }
      case 'g_seatok': {
        if (this.authority) break;
        const ls = b.vehicles.localSeat();
        if (!p.ok && ls && ls.v.id === p.id) { b.vehicles.exit(this.soldier); this.hud.message('SEAT LOST WHILE RECONNECTING', '#ff9a3d'); break; } // revalidation after a reconnect
        if (!b.vehicles.onSeatGrant({ id: p.id, k: p.k | 0, ok: !!p.ok }) && !p.ok) this.hud.message('SEAT TAKEN', '#9a9384');
        break;
      }
      case 'g_resync':
        if (this.authority) this._onResync(p);
        break;
      case 'g_left':
        this.onPartnerLeft();
        break;
      case 'g_vhit': b.vehicles.applyNetHit(p); break;
      case 'g_prop': if (this.authority) b.props.applyNetDamage(p); break;
      case 'g_propx': if (!this.authority) b.props.applyNetDestroy(p); break;
      case 'g_pick': b.props.removeNet(p); break;
      case 'g_hit': {
        if (p.victimId !== this.myId || !this.soldier.alive || this.dead) break;
        // lag compensation (victim side): rewind our own pose to what the shooter saw (≤ 200 ms); reject only impossible claims
        if (Array.isArray(p.p) && !this._hitPlausible(this._myHist, p.p, p.rt, 3.5)) break;
        const from = p.from ? v3(p.from) : (this.proxy ? this.proxy.position.clone() : null);
        // battle records the attacker (kill feed / tickets) and emits 'playerHit'; its death check emits 'kill'
        b.applyLocalHit(+p.dmg || 0, !!p.head, p.attackerId ?? null, from, Array.isArray(p.kb) ? p.kb : null, typeof p.w === 'string' ? p.w : null);
        break;
      }
      case 'g_bothit':
        // loose host-side validation against the bot's pose at the guest's render time (≤ 200 ms rewind)
        if (this.authority && Array.isArray(p.p) && !this._hitPlausible(this._botHist.get(p.botId), p.p, p.rt, 3.0)) break;
        if (this.authority) b.applyBotHit(p.botId, +p.dmg || 0, !!p.head, p.attackerId ?? this.rivalId, Array.isArray(p.kb) ? p.kb : null, typeof p.w === 'string' ? p.w : null);
        break;
      case 'g_died': {
        if (this.proxy && this.proxy.alive && !this.authority) b.props.dropWeapon(this.proxy);
        if (this.proxy) { if (this.proxy.alive && !this.authority) b._markDowned(this.proxy); this.proxy.alive = false; this.proxy.anim.dead = true; }
        // host: tickets + feed (+ a 'kill' event that credits the host if it was the killer); guest learns via snapshot
        if (this.authority) { try { b.remoteDied(p.victimId ?? this.rivalId, p.killerId ?? null); } catch (e) { console.warn(e); } }
        if (!this.versus && p.killerId !== this.myId) this.hud.message(`${String(this.proxy ? this.proxy.name : 'ALLY').toUpperCase()} IS DOWN`, '#ff9a3d');
        break;
      }
      case 'g_respawn':
        if (this.proxy) {
          if (p.cl && CLASSES[p.cl] && p.cl !== this.proxy.classKey) { this.proxy.classKey = p.cl; this.proxy.spec = CLASSES[p.cl]; }
          if (p.p) { this.proxy.position.copy(v3(p.p)); this.proxy.clearBuffer(); }
          this.proxy.alive = true; this.proxy.anim.dead = false; this.proxy.hp = p.rv ? this.proxy.spec.hp * REVIVE.HP : this.proxy.spec.hp;
          this.proxy._revivable = false;
        }
        break;
      case 'g_grenade':
        if (p.o && p.v) { b.showRemoteGrenade(v3(p.o), v3(p.v), p.id ?? this.rivalId); if (this.audio) this.audio.grenadeThrow(); }
        break;
      case 'g_win':
        if (!this.authority) this.showEnd(p.team);
        break;
      case 'g_fx':
        b.showFx(p);
        break;
      case 'g_gadget': if (p.k === 'barrier' && Array.isArray(p.p)) b.showRemoteBarrier(p); break;
      case 'g_mine': if (Array.isArray(p.o) && Array.isArray(p.v)) b.showRemoteMine(p); break;
      case 'g_mineboom': if (!this.authority) b.gadgets.applyBoom(p.id); break;
      case 'g_revive': {
        if (!this.authority) break;
        const victim = b._findSoldier(p.victimId), rev = b._findSoldier(p.byId) || this.proxy;
        if (victim && b.canRevive(victim)) b.performRevive(rev, victim);
        break;
      }
      case 'g_revived': if (!this.authority && p.victimId === this.myId) b.applyRevived(p.by || ''); break;
      case 'g_orbital':
        if (this.authority) b.hostOrbital(p);
        break;
      case 'g_again':
        this.rematch.them = true;
        if (this.over) this.endEl.querySelector('.gm-rs').textContent = this.rematch.me ? '' : `${String(this.proxy ? this.proxy.name : 'PARTNER').toUpperCase()} WANTS A REMATCH`;
        this._checkRematch();
        break;
      case 'g_restart':
        if (!this.authority) this.exit('again', { seed: p.seed });
        break;
      case 'g_bye':
        this.onDisconnected('Your partner left the battle.');
        break;
    }
  }

  /** Hit claim check: point within tol (+ motion slack) of the target's rewound pose. Unknown target history -> accept. */
  _hitPlausible(hist, pos, rt, tol) {
    if (!hist || !hist.n) { this.netAccepts++; return true; }
    const claim = [+pos[0] || 0, (+pos[1] || 0), +pos[2] || 0];
    const r = validateHit(hist, claim, typeof rt === 'number' ? rt : undefined, performance.now(), tol);
    if (r.ok) this.netAccepts++; else this.netRejects++;
    return r.ok;
  }

  /** The partner went back to the lobby mid-match. Host: AI fills in. Guest: the battle is over. */
  onPartnerLeft() {
    if (this.disposed) return;
    const name = String(this.proxy ? this.proxy.name : 'PARTNER').toUpperCase();
    if (this.authority) {
      if (this.proxy) { try { this.battle.removeRemote(this.rivalId); this.world.removeSoldier(this.proxyHandle); } catch (_) {} this.proxy = null; }
      this.hud.message(`${name} LEFT THE BATTLE — AI FIGHTS ON`, '#ff9a3d');
    } else if (!this.over) {
      this.over = true;
      this.endEl.querySelector('.t').textContent = 'HOST LEFT';
      this.endEl.querySelector('.t').style.color = 'var(--amber)';
      this.endEl.querySelector('.s').textContent = `${name} LEFT THE BATTLE.`;
      this._setEndButtons();
      this.deathEl.classList.add('hidden'); this.pauseEl.classList.add('hidden');
      this.endEl.classList.remove('hidden');
      this.controller.setEnabled(false); this.controller.exitLock();
    }
  }

  _setEndButtons() {
    const again = this.endEl.querySelector('[data-a="again"]');
    const menu = this.endEl.querySelector('[data-a="menu"]');
    if (this.online) {
      again.textContent = 'BACK TO LOBBY'; again.dataset.a = 'lobby';
      again.disabled = !this.net; again.classList.toggle('hidden', !this.net);
      menu.textContent = 'LEAVE · MENU';
      this.endEl.querySelector('.gm-rs').textContent = this.net ? 'REMATCH FROM THE LOBBY — BOTH PLAYERS READY UP' : '';
    } else {
      again.textContent = 'PLAY AGAIN'; again.disabled = false; again.classList.remove('hidden');
    }
  }

  onDisconnected(reason) {
    if (this.disposed || this._gone) return;
    this._gone = reason || true;
    if (this.proxy) { this.proxy.alive = false; try { this.world.setSoldierVisible(this.proxyHandle, false); } catch (_) {} }
    if (this.authority) {
      try { this.battle.removeRemote(this.rivalId); this.world.removeSoldier(this.proxyHandle); } catch (_) {}
      this.proxy = null;
      this.hud.message(`${String(this.proxy ? this.proxy.name : 'PARTNER').toUpperCase()} DISCONNECTED — AI FIGHTS ON`, '#ff9a3d');
      if (this.over) { const b = this.endEl.querySelector('[data-a="again"]'); b.disabled = true; this.endEl.querySelector('.gm-rs').textContent = 'PARTNER LEFT'; }
      this.net = null;
    } else {
      this.net = null;
      this.over = true;
      this.endEl.querySelector('.t').textContent = 'CONNECTION LOST';
      this.endEl.querySelector('.t').style.color = 'var(--red)';
      this.endEl.querySelector('.s').textContent = (reason || 'The host is gone.') + ' Reconnecting did not succeed within 20 s.';
      this._setEndButtons();
      this.deathEl.classList.add('hidden'); this.pauseEl.classList.add('hidden');
      this.endEl.classList.remove('hidden');
      this.controller.setEnabled(false); this.controller.exitLock();
    }
  }

  // ------------------------------------------------------------------ end of match
  showEnd(team) {
    if (this.over) return;
    this.over = true;
    this.paused = false;
    this.pauseEl.classList.add('hidden');
    this.deathEl.classList.add('hidden');
    const won = team === this.myTeam;
    if (this.audio) won ? this.audio.victory() : this.audio.defeat();
    const t = this.endEl.querySelector('.t');
    t.textContent = won ? 'VICTORY' : 'DEFEAT';
    t.style.color = won ? 'var(--amber)' : 'var(--red)';
    const tk = this.battle.tickets || {};
    const sg = this.battle.siege;
    const tkTxt = (v) => Number.isFinite(v) ? Math.max(0, Math.round(v || 0)) : '∞';
    this.endEl.querySelector('.s').innerHTML = `${TEAM_NAME[team] || 'NOBODY'} HOLDS THE FIELD<br>
      <span style="color:var(--dim)">${sg ? `SIEGE · ${team === sg.attacker ? 'ALL OBJECTIVES TAKEN' : 'ATTACK REPELLED AT STAGE ' + (sg.stage + 1) + '/' + SIEGE.STAGES.length} · ` : ''}REINFORCEMENTS · ACCORD ${tkTxt(tk.blue)} — THRONE ${tkTxt(tk.red)}</span><br>
      KILLS ${this.stats.kills} · DEATHS ${this.stats.deaths} · CAPTURES ${this.mstats.caps} · BEST STREAK ${this.mstats.best}${this.mstats.vehKills ? ' · VEHICLES ' + this.mstats.vehKills : ''} · SCORE ${Math.round(this.battle.score || 0)}
      ${this._mvpTable()}`;
    this._setEndButtons();
    this.endEl.classList.remove('hidden');
    this.controller.setEnabled(false);
    this.controller.exitLock();
  }

  _mvpTable() {
    let rows = [];
    try { rows = this.battle.scoreboard(); } catch (_) { return ''; }
    for (const r of rows) if (r.id === this.myId) { r.kills = this.stats.kills; r.deaths = this.stats.deaths; r.score = Math.max(r.score, Math.round(this.battle.score || 0)); }
    rows.sort((x, y) => y.score - x.score || y.kills - x.kills);
    const top = rows.slice(0, 3);
    const medal = ['MVP', '2ND', '3RD'];
    return `<table class="gm-mvp"><tr><th></th><th>SOLDIER</th><th>CLASS</th><th class="n">SCORE</th><th class="n">K</th><th class="n">D</th><th class="n">CAPS</th></tr>` +
      top.map((r, i) => `<tr class="${r.id === this.myId ? 'me' : ''}"><td style="color:${i ? 'var(--dim)' : 'var(--amber)'}">${medal[i]}</td><td style="color:${TEAM_HEX[r.team] || '#ccc'}">${esc(String(r.name).toUpperCase())}</td><td>${esc(r.classKey || '')}</td><td class="n">${Math.round(r.score)}</td><td class="n">${r.kills}</td><td class="n">${r.deaths}</td><td class="n">${r.caps || 0}</td></tr>`).join('') + '</table>';
  }

  playAgain() {
    if (!this.online) { this.exit('again'); return; }
    if (!this.net) return;
    this.rematch.me = true;
    this.net.send('g_again', {});
    const b = this.endEl.querySelector('[data-a="again"]');
    b.disabled = true; b.textContent = 'READY';
    this.endEl.querySelector('.gm-rs').textContent = 'WAITING FOR PARTNER…';
    this._checkRematch();
  }

  _checkRematch() {
    if (!this.over || !this.rematch.me || !this.rematch.them || !this.authority) return;
    const seed = this.settings.seed ?? 7;
    if (this.net) this.net.send('g_restart', { seed });
    this.exit('again', { seed });
  }

  // ------------------------------------------------------------------ teardown
  exit(why = 'menu', extra) {
    if (this.disposed) return;
    if (why === 'menu' && this.net) { try { this.net.send('g_bye', {}); } catch (_) {} }
    if (why === 'lobby' && this.net && !this.over) { try { this.net.send('g_left', {}); } catch (_) {} }
    this.dispose();
    if (this.onExit) setTimeout(() => this.onExit(why, extra), 0);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    for (const [t, type, fn] of this._listeners) { try { t.removeEventListener(type, fn); } catch (_) {} }
    this._listeners.length = 0;
    try { this.controller.dispose(); } catch (_) {}
    try { this.hud.dispose(); } catch (_) {}
    try { this.battle.dispose && this.battle.dispose(); } catch (_) {}
    try { this.ui.remove(); this.uiStyle.remove(); } catch (_) {}
    const w = this.world;
    try {
      if (w.dispose) w.dispose();
      else {
        w.scene.traverse(o => {
          if (o.geometry) o.geometry.dispose();
          const m = o.material; if (m) (Array.isArray(m) ? m : [m]).forEach(x => x.dispose && x.dispose());
        });
      }
    } catch (e) { console.warn('world dispose', e); }
    try {
      const r = w.renderer;
      r.dispose(); r.forceContextLoss && r.forceContextLoss();
      if (r.domElement && r.domElement.parentNode) r.domElement.parentNode.removeChild(r.domElement);
    } catch (_) {}
    if (document.pointerLockElement) document.exitPointerLock();
    if (this.audio && this.audio.ctx && this.audio.ctx.state === 'suspended') this.audio.ctx.resume();
    try { if (this.audio && this.audio.vehicleEngine) this.audio.vehicleEngine(null); } catch (_) {}
    try { if (this.audio && this.audio.setMuffle) this.audio.setMuffle(0); } catch (_) {}
    if (window.__ground === this) window.__ground = null;
  }
}

// STARFALL: GROUND ASSAULT — on-foot HUD (original design: amber/cyan instrument style of the STARFALL menus).
// Pure overlay: one 2D canvas for the instruments + a few DOM nodes for text-heavy panels.
import * as THREE from 'three';
import { HERO, heroTitle } from './soldier.js';
import { SIGHTS, WEAPONS, weaponIcon, weaponShort, GADGETS, THROWABLES } from './weapons.js';
import { VWEAPONS } from './vehicles.js';

const TEAM_HEX = { blue: '#44ccff', red: '#ff5533' };
const TEAM_SHORT = { blue: 'ACCORD', red: 'THRONE' };
const NEUTRAL = '#8a8478';
const AMBER = '#ffb347';
const POINT_RADIUS = 12;
const MAX_TICKETS = 150;
const _v = new THREE.Vector3();
const _f = new THREE.Vector3();
const _r = new THREE.Vector3();
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

function nameOf(x) {
  if (x == null) return '?';
  if (typeof x === 'string') return x;
  return x.name || x.id || '?';
}
function teamOf(s) { return s && s.team; }

export class GroundHUD {
  constructor(container = document.body) {
    const root = this.root = document.createElement('div');
    root.className = 'ghud';
    Object.assign(root.style, { position: 'fixed', inset: '0', pointerEvents: 'none', zIndex: 5, fontFamily: 'ui-monospace, Menlo, Consolas, monospace', color: '#e9e2d4' });
    const c = this.canvas = document.createElement('canvas');
    Object.assign(c.style, { position: 'absolute', inset: '0', width: '100%', height: '100%' });
    root.appendChild(c);
    this.ctx = c.getContext('2d');

    const style = this.style = document.createElement('style');
    style.textContent = `
      .ghud-feed { position:absolute; right:14px; top:12px; text-align:right; font-size:12px; letter-spacing:.06em; }
      .ghud-feed div { background:rgba(8,10,14,.55); padding:3px 8px; margin-bottom:3px; display:inline-block; clear:both; float:right; border-right:2px solid #3a3426; }
      .ghud-feed div.me { border-right-color:${AMBER}; background:rgba(60,40,10,.6); }
      .ghud-feed .w { color:#9a9384; margin:0 6px; font-size:10px; }
      .ghud-msg { position:absolute; left:0; right:0; top:27%; text-align:center; font-size:15px; letter-spacing:.22em; text-shadow:0 0 10px rgba(0,0,0,.9); }
      .ghud-msg div { margin:4px 0; animation: ghudfade 3.2s ease-out forwards; }
      @keyframes ghudfade { 0%{opacity:0; transform:translateY(6px)} 8%{opacity:1; transform:none} 80%{opacity:1} 100%{opacity:0} }
      .ghud-cap { position:absolute; left:0; right:0; top:63%; text-align:center; font-size:14px; letter-spacing:.3em; font-weight:700; text-shadow:0 0 8px rgba(0,0,0,.9); }
      .ghud-hint { position:absolute; left:50%; bottom:92px; transform:translateX(-50%); font-size:11px; color:#c8bfae; background:rgba(8,10,14,.6); border:1px solid #3a3426; padding:7px 12px; letter-spacing:.06em; line-height:1.7; transition:opacity 2s; max-width:calc(100vw - 32px); box-sizing:border-box; text-align:center; }
      .ghud-hint kbd { border:1px solid #5a4c34; padding:0 4px; border-radius:3px; color:#fff3dc; background:#15120d; }
      .ghud-center { position:absolute; left:0; right:0; top:42%; text-align:center; font-size:16px; letter-spacing:.35em; color:${AMBER}; text-shadow:0 0 12px rgba(0,0,0,.9); }
      .ghud-sb { position:absolute; left:50%; top:50%; transform:translate(-50%,-50%); width:min(860px,94vw); background:rgba(8,10,14,.88); border:1px solid #3a3426; padding:16px 18px; display:none; }
      .ghud-sb h3 { margin:0 0 10px; font-size:12px; letter-spacing:.3em; color:${AMBER}; text-align:center; }
      .ghud-sb .cols { display:grid; grid-template-columns:1fr 1fr; gap:16px; }
      .ghud-sb table { width:100%; border-collapse:collapse; font-size:12px; }
      .ghud-sb th { text-align:left; font-size:10px; letter-spacing:.15em; padding:3px 4px; border-bottom:1px solid #3a3426; }
      .ghud-sb td { padding:2px 4px; color:#c8bfae; }
      .ghud-sb tr.me td { color:${AMBER}; background:rgba(255,179,71,.08); }
      .ghud-sb tr.human td:first-child::after { content:' ◆'; color:#fff3dc; font-size:9px; }
      .ghud-sb tr.dead td { opacity:.45; }
      .ghud-sb td.n { text-align:right; width:34px; }
      .ghud-ann { position:absolute; left:0; right:0; top:17%; text-align:center; pointer-events:none; }
      .ghud-ann div { display:inline-block; font-size:26px; font-weight:800; letter-spacing:.32em; padding:10px 26px; background:linear-gradient(90deg, transparent, rgba(8,10,14,.75) 18%, rgba(8,10,14,.75) 82%, transparent);
        text-shadow:0 0 16px currentColor, 0 0 3px #000; animation: ghudann 4.2s ease-out forwards; }
      .ghud-ann small { display:block; font-size:11px; letter-spacing:.3em; color:#c8bfae; margin-top:4px; text-shadow:none; font-weight:400; }
      @keyframes ghudann { 0%{opacity:0; transform:scale(1.25)} 7%{opacity:1; transform:scale(1)} 82%{opacity:1} 100%{opacity:0} }
      @media (max-width: 700px) { .ghud-ann div { font-size:16px; letter-spacing:.18em; } }
      .ghud-alert { position:absolute; left:0; right:0; top:22%; text-align:center; }
      .ghud-alert div { display:inline-block; font-size:17px; font-weight:800; letter-spacing:.3em; padding:6px 20px; border-top:1px solid currentColor; border-bottom:1px solid currentColor;
        background:rgba(8,10,14,.62); text-shadow:0 0 10px currentColor; animation: ghudalert 3s ease-out forwards; }
      .ghud-alert small { display:block; font-size:10px; letter-spacing:.25em; color:#c8bfae; text-shadow:none; font-weight:400; }
      @keyframes ghudalert { 0%{opacity:0; transform:translateY(-8px)} 8%{opacity:1; transform:none} 80%{opacity:1} 100%{opacity:0} }
      .ghud-pop { position:absolute; left:50%; top:56%; transform:translateX(-50%); text-align:center; font-weight:800; letter-spacing:.14em; font-size:14px; }
      .ghud-pop div { animation: ghudpop 1.6s ease-out forwards; text-shadow:0 0 8px rgba(0,0,0,.95); }
      @keyframes ghudpop { 0%{opacity:0; transform:scale(1.4)} 10%{opacity:1; transform:scale(1)} 70%{opacity:1} 100%{opacity:0; transform:translateY(-26px)} }
      .ghud-prompt { position:absolute; left:50%; top:calc(50% + 58px); transform:translateX(-50%); font-size:12px; letter-spacing:.2em; color:#fff3dc; text-shadow:0 0 6px #000; white-space:nowrap; }
      .ghud-prompt kbd { border:1px solid #ffb347; color:#ffb347; padding:1px 6px; margin-right:6px; border-radius:3px; background:rgba(8,10,14,.7); }
      .ghud-feed svg { vertical-align:middle; margin:0 4px; }
      .ghud-feed div.rv { border-right-color:#8dffb0; }
      .ghud-call { position:absolute; left:18px; top:36%; font-size:12px; letter-spacing:.14em; text-shadow:0 0 6px #000; }
      .ghud-call div { background:rgba(8,10,14,.55); border-left:2px solid #5fe8ff; padding:4px 10px; margin-bottom:4px; color:#cfeefa; animation: ghudfade 4.5s ease-out forwards; }
      .ghud-call div::before { content:'◆ SQUAD  '; color:#5fe8ff; font-size:9px; }
      .ghud-ev { position:absolute; left:50%; top:74px; transform:translateX(-50%); font-size:12px; letter-spacing:.22em; font-weight:700; padding:4px 14px; background:rgba(8,10,14,.6); border:1px solid currentColor; white-space:nowrap; display:none; }
      .ghud-ev b { margin-left:10px; color:#fff3dc; }
    `;
    document.head.appendChild(style);

    this.feedEl = this._div('ghud-feed');
    this.msgEl = this._div('ghud-msg');
    this.capEl = this._div('ghud-cap');
    this.centerEl = this._div('ghud-center');
    this.hintEl = this._div('ghud-hint');
    this.hintEl.innerHTML = `<kbd>WASD</kbd> move &nbsp; <kbd>Shift</kbd> sprint &nbsp; <kbd>Z</kbd>/<kbd>Ctrl</kbd> crouch (sprinting: slide) &nbsp; <kbd>Space</kbd> jump · vault · climb · jet &nbsp; <kbd>Alt</kbd>/double-tap dodge roll &nbsp; <kbd>LMB</kbd>/<kbd>F</kbd> fire &nbsp; <kbd>C</kbd>/<kbd>RMB</kbd> aim<br>` +
      `<kbd>1</kbd>/<kbd>2</kbd> weapons &nbsp; <kbd>3</kbd> gadget &nbsp; <kbd>G</kbd> grenade/mine &nbsp; <kbd>R</kbd> reload &nbsp; <kbd>X</kbd> vehicles · zipline · pickups · supply · hold: revive &nbsp; <kbd>V</kbd> shoulder &nbsp; <kbd>H</kbd> hero &nbsp; <kbd>4</kbd>/<kbd>5</kbd> streaks &nbsp; <kbd>Tab</kbd> scores &nbsp; <kbd>Esc</kbd> menu`;
    this.annEl = this._div('ghud-ann');
    this.alertEl = this._div('ghud-alert');
    this.popEl = this._div('ghud-pop');
    this.promptEl = this._div('ghud-prompt');
    this.callEl = this._div('ghud-call');
    this.evEl = this._div('ghud-ev');
    this._kick = 0;
    this.sbEl = this._div('ghud-sb');
    container.appendChild(root);

    this.hit = { t: 0, kind: 'hit' };
    this.dmgDirs = []; // {angle source pos, t}
    this.hurt = 0;
    this.elapsed = 0;
    this.bloom = 0;
    this._feedSeen = new Map();
    this._msgSeen = new WeakSet();
    this._feedKey = '';
    this._sbT = 0;
    this._dpr = 1;
    this._resize = () => {
      const dpr = this._dpr = Math.min(2, devicePixelRatio || 1);
      c.width = Math.round(innerWidth * dpr); c.height = Math.round(innerHeight * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    this._resize();
    addEventListener('resize', this._resize);
  }

  _div(cls) { const d = document.createElement('div'); d.className = cls; this.root.appendChild(d); return d; }

  // kind: 'hit' | 'head' | 'kill'
  hitmarker(kind = 'hit') { this.hit = { t: kind === 'kill' ? 0.45 : 0.18, max: kind === 'kill' ? 0.45 : 0.18, kind }; }
  damageFrom(fromPos, dmg = 20) {
    if (fromPos) this.dmgDirs.push({ pos: fromPos.clone ? fromPos.clone() : new THREE.Vector3(fromPos.x, fromPos.y, fromPos.z), t: 1.4, w: Math.min(1, 0.35 + (dmg || 20) / 60) });
    if (this.dmgDirs.length > 8) this.dmgDirs.shift();
    this.hurt = Math.min(1, 0.4 + (dmg || 20) / 50);
  }
  /** Floating score / status popup under the reticle. */
  popup(text, color = '#fff3dc') {
    const d = document.createElement('div');
    d.textContent = text; d.style.color = color;
    this.popEl.appendChild(d);
    while (this.popEl.children.length > 4) this.popEl.firstChild.remove();
    setTimeout(() => d.remove(), 1650);
  }
  /** Objective alert banner (POINT C UNDER ATTACK …). */
  alert(text, color = '#ffb347', sub = '') {
    const d = document.createElement('div');
    d.textContent = text; d.style.color = color;
    if (sub) { const sm = document.createElement('small'); sm.textContent = sub; d.appendChild(sm); }
    this.alertEl.replaceChildren(d);
    clearTimeout(this._alertT);
    this._alertT = setTimeout(() => d.remove(), 3100);
  }
  /** Visual reticle kick from camera recoil. */
  kick(p) { this._kick = Math.min(1, this._kick + p * 25); }
  shotFired() { this.bloom = Math.min(1, this.bloom + 0.25); }
  message(text, color) {
    const d = document.createElement('div');
    d.textContent = text;
    if (color) d.style.color = color;
    this.msgEl.appendChild(d);
    while (this.msgEl.children.length > 3) this.msgEl.firstChild.remove();
    setTimeout(() => d.remove(), 3300);
  }
  /** Squad call-out toast (ally bots: "ENEMY ON THE ROOF AT C"). */
  callout(text) {
    const d = document.createElement('div');
    d.textContent = text;
    this.callEl.appendChild(d);
    while (this.callEl.children.length > 3) this.callEl.firstChild.remove();
    setTimeout(() => d.remove(), 4600);
  }
  setCenter(text) { if (this.centerEl.textContent !== text) this.centerEl.textContent = text || ''; }
  /** Big centered announcement (hero entering the field, etc). */
  announce(text, color, sub) {
    const d = document.createElement('div');
    d.textContent = text;
    if (sub) { const sm = document.createElement('small'); sm.textContent = sub; d.appendChild(sm); }
    if (color) d.style.color = color;
    this.annEl.replaceChildren(d);
    clearTimeout(this._annT);
    this._annT = setTimeout(() => { if (d.parentNode) d.remove(); }, 4300);
  }
  /** Temporarily replace the controls hint (e.g. hero controls). */
  showHint(html, seconds = 10) { this.hintEl.innerHTML = html; this._hintUntil = this.elapsed + seconds; }

  // st: { soldier, battle, camera, world, myTeam, myId, aiming, scoreboard, players(for scoreboard), stats, dead, ping, online }
  update(dt, st) {
    this.elapsed += dt;
    const ctx = this.ctx, W = innerWidth, H = innerHeight;
    ctx.clearRect(0, 0, W, H);
    const { soldier, battle, camera, myTeam } = st;
    if (!soldier || !battle || !camera) return;
    this.hit.t = Math.max(0, this.hit.t - dt);
    this.hurt = Math.max(0, this.hurt - dt * 1.5);
    this.bloom = Math.max(0, this.bloom - dt * 2.5);
    const alive = soldier.alive !== false;

    // hurt vignette
    const lowHp = alive ? 1 - (soldier.hp / (soldier.spec.hp || 100)) : 0;
    const vig = Math.max(this.hurt * 0.7, lowHp > 0.6 ? (lowHp - 0.6) * 1.6 * (0.75 + 0.25 * Math.sin(this.elapsed * 6)) : 0);
    if (vig > 0.01) {
      const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.3, W / 2, H / 2, Math.max(W, H) * 0.7);
      g.addColorStop(0, 'rgba(160,20,10,0)'); g.addColorStop(1, `rgba(160,20,10,${(0.55 * vig).toFixed(3)})`);
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    }

    // suppression: dark, desaturated edges
    const sup = alive ? clamp(soldier.supp || 0, 0, 1) : 0;
    if (sup > 0.03) {
      const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * (0.42 - 0.15 * sup), W / 2, H / 2, Math.max(W, H) * 0.68);
      g.addColorStop(0, 'rgba(20,18,16,0)'); g.addColorStop(1, `rgba(20,18,16,${(0.75 * sup).toFixed(3)})`);
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      if (sup > 0.45) { ctx.save(); ctx.font = 'bold 10px ui-monospace, Menlo, monospace'; ctx.textAlign = 'center'; ctx.fillStyle = `rgba(255,154,61,${(sup - 0.3).toFixed(2)})`; ctx.fillText('SUPPRESSED', W / 2, H / 2 - 46); ctx.restore(); }
    }
    // battlefield event banner (top centre, under the tickets)
    const ev = st.event;
    const evKey = ev ? ev.text + ev.t + ev.color : '';
    if (evKey !== this._evKey) {
      this._evKey = evKey;
      if (ev) { this.evEl.innerHTML = `${esc(ev.text)}<b>${esc(ev.t)}</b>`; this.evEl.style.color = ev.color; this.evEl.style.display = 'block'; } else this.evEl.style.display = 'none';
    }
    this._kick = Math.max(0, this._kick - dt * 6);
    const all = this._soldiers(st);
    this._downed(ctx, st, all, W, H);
    const seat = st.seat || null;
    const ctl = st.ctl || null;
    const scopeT = !seat && ctl && ctl.scoped && alive ? ctl.adsT : 0;
    this._markers(ctx, st, all, W, H);
    this._glints(ctx, st, all, W, H);
    if (scopeT > 0.55) this._scopeOverlay(ctx, st, W, H, scopeT);
    else if (alive && seat) this._vehReticle(ctx, st, W, H);
    else if (alive) this._crosshair(ctx, st, W, H);
    this._damageDirs(ctx, st, W, H, dt);
    this._compass(ctx, st, W);
    this._tickets(ctx, st, W);
    this._minimap(ctx, st, all);
    if (alive && seat) this._vehicleHud(ctx, st, W, H);
    else if (alive) this._vitals(ctx, st, W, H);
    if (!seat) this._heroHud(ctx, st, W, H);
    this._captureBar(ctx, st, W, H);
    this._feed(st);
    this._messages(st);
    const pr = st.prompt;
    const pk = pr ? (pr.key ? `<kbd>${esc(pr.key)}</kbd>` : '') + esc(pr.text) : '';
    if (this._promptKey !== pk) { this._promptKey = pk; this.promptEl.innerHTML = pk; }
    if (pr && pr.progress > 0) {
      ctx.save(); ctx.strokeStyle = '#8dffb0'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(W / 2, H / 2, 26, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * pr.progress); ctx.stroke(); ctx.restore();
    }
    if (this.capEl.textContent) this.capEl.textContent = '';
    const hintA = this.elapsed < 20 || this.elapsed < (this._hintUntil || 0) ? 1 : 0;
    if (this.hintEl.style.opacity !== String(hintA)) this.hintEl.style.opacity = String(hintA);
    // scoreboard
    if (st.scoreboard) {
      this.sbEl.style.display = 'block';
      this._sbT -= dt;
      if (this._sbT <= 0) { this._sbT = 0.25; this._scoreboard(st, all); }
    } else { this.sbEl.style.display = 'none'; this._sbT = 0; }
  }

  /** Downed allies you can still revive: pulsing + markers with a countdown. */
  _downed(ctx, st, all, W, H) {
    const b = st.battle, cam = st.camera;
    if (!b.canRevive) return;
    cam.getWorldDirection(_f);
    ctx.save(); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const e of all) {
      const so = e.s;
      if (e.me || so.team !== st.myTeam || !b.canRevive(so)) continue;
      _r.copy(so.position); _r.y += 0.9;
      const d = _r.distanceTo(cam.position);
      if (d > 40 || _v.copy(_r).sub(cam.position).dot(_f) <= 0) continue;
      const p = this._project(_r, cam, W, H);
      const k = 0.6 + 0.4 * Math.sin(this.elapsed * 8);
      ctx.fillStyle = `rgba(141,255,176,${k.toFixed(2)})`;
      ctx.fillRect(p.x - 2.5, p.y - 9, 5, 18); ctx.fillRect(p.x - 9, p.y - 2.5, 18, 5);
      ctx.font = '9px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#8dffb0';
      ctx.fillText(`${String(so.name).toUpperCase()} · ${b.reviveLeft(so).toFixed(1)}s`, p.x, p.y + 18);
    }
    ctx.restore();
  }

  _soldiers(st) {
    const out = [];
    const b = st.battle;
    if (st.soldier) out.push({ s: st.soldier, me: true, human: true });
    for (const r of (b.remotes || [])) if (r && r.soldier) out.push({ s: r.soldier, human: true });
    for (const bot of (b.bots || [])) if (bot && bot.soldier) out.push({ s: bot.soldier });
    return out;
  }

  _project(p, camera, W, H) {
    _v.copy(p).project(camera);
    return { x: (_v.x * 0.5 + 0.5) * W, y: (-_v.y * 0.5 + 0.5) * H, front: _v.z < 1 && _v.z > -1 };
  }

  _markers(ctx, st, all, W, H) {
    const { camera, battle, world, soldier, myTeam } = st;
    const pts = (world && world.controlPoints) || [];
    const state = new Map((battle.points || []).map(p => [p.id, p]));
    camera.getWorldDirection(_f);
    ctx.save();
    ctx.font = 'bold 12px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const cp of pts) {
      const ps = state.get(cp.id) || {};
      _r.copy(cp.position); _r.y += 5;
      const toP = _v.copy(_r).sub(camera.position);
      const dist = toP.length();
      if (toP.dot(_f) <= 0) continue;
      const s = this._project(_r, camera, W, H);
      let x = clamp(s.x, 30, W - 30), y = clamp(s.y, 120, H - 40);
      const col = ps.owner ? TEAM_HEX[ps.owner] : NEUTRAL;
      const inside = soldier && soldier.position.distanceTo(cp.position) < POINT_RADIUS;
      const a = inside ? 0.35 : 0.9;
      ctx.globalAlpha = a;
      // diamond
      ctx.beginPath(); ctx.moveTo(x, y - 13); ctx.lineTo(x + 13, y); ctx.lineTo(x, y + 13); ctx.lineTo(x - 13, y); ctx.closePath();
      ctx.fillStyle = 'rgba(8,10,14,.6)'; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = col; ctx.stroke();
      const prog = Math.abs(ps.progress || 0);
      if (prog > 0.01 && prog < 0.999) {
        ctx.beginPath(); ctx.arc(x, y, 17, -Math.PI / 2, -Math.PI / 2 + prog * Math.PI * 2);
        ctx.strokeStyle = (ps.progress || 0) > 0 ? TEAM_HEX.blue : TEAM_HEX.red; ctx.lineWidth = 2.5; ctx.stroke();
      }
      ctx.fillStyle = col; ctx.fillText(cp.id, x, y + 1);
      ctx.font = '10px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#e9e2d4';
      ctx.fillText(`${Math.round(dist)}m`, x, y + 24);
      ctx.font = 'bold 12px ui-monospace, Menlo, monospace';
    }
    ctx.globalAlpha = 1;
    // recon pulse: every enemy marked through walls
    const recon = battle.reconActive && battle.reconActive();
    if (recon) {
      for (const e of all) {
        const so = e.s;
        if (teamOf(so) === myTeam || so.alive === false) continue;
        _r.copy(so.position); _r.y += 1.2 * ((so.spec && so.spec.scale) || 1);
        const toP = _v.copy(_r).sub(camera.position);
        if (toP.dot(_f) <= 0) continue;
        const d = toP.length();
        const s = this._project(_r, camera, W, H);
        if (s.x < -20 || s.x > W + 20 || s.y < -20 || s.y > H + 20) continue;
        const sz = clamp(9 - d / 30, 4, 9) * (so.classKey === 'HERO' ? 1.5 : 1);
        ctx.globalAlpha = clamp(1.2 - d / 250, 0.45, 0.95);
        ctx.beginPath(); ctx.moveTo(s.x, s.y - sz); ctx.lineTo(s.x + sz, s.y); ctx.lineTo(s.x, s.y + sz); ctx.lineTo(s.x - sz, s.y); ctx.closePath();
        ctx.fillStyle = 'rgba(255,40,30,.25)'; ctx.fill();
        ctx.lineWidth = 1.8; ctx.strokeStyle = '#ff3b2a'; ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
    // hero name tags (both teams) with an armor bar
    for (const e of all) {
      const so = e.s;
      if (e.me || so.classKey !== 'HERO' || so.alive === false) continue;
      _r.copy(so.position); _r.y += 2.55;
      const toP = _v.copy(_r).sub(camera.position);
      const d = toP.length();
      if (d > 160 || toP.dot(_f) <= 0) continue;
      const s = this._project(_r, camera, W, H);
      if (s.x < 0 || s.x > W || s.y < 0 || s.y > H) continue;
      const col = TEAM_HEX[teamOf(so)] || '#fff';
      ctx.globalAlpha = clamp(1.5 - d / 120, 0.5, 1);
      ctx.font = 'bold 11px ui-monospace, Menlo, monospace'; ctx.fillStyle = col;
      ctx.fillText(heroTitle(teamOf(so)), s.x, s.y - 12);
      if (so.name && e.human) { ctx.font = '9px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#e9e2d4'; ctx.fillText(String(so.name).toUpperCase(), s.x, s.y - 24); }
      const bw = 54, f = clamp(so.hp / ((so.spec && so.spec.hp) || 600), 0, 1);
      ctx.fillStyle = 'rgba(8,10,14,.7)'; ctx.fillRect(s.x - bw / 2 - 1, s.y - 5, bw + 2, 6);
      ctx.fillStyle = col; ctx.fillRect(s.x - bw / 2, s.y - 4, bw * f, 4);
      ctx.font = 'bold 12px ui-monospace, Menlo, monospace';
    }
    ctx.globalAlpha = 1;
    // friendly tags (so you don't shoot friends); remote humans get names
    for (const e of all) {
      if (e.me || teamOf(e.s) !== myTeam || e.s.alive === false || e.s.classKey === 'HERO' || e.s._vehHidden) continue;
      _r.copy(e.s.position); _r.y += 2.15;
      const toP = _v.copy(_r).sub(camera.position);
      const d = toP.length();
      if (d > 120 || toP.dot(_f) <= 0) continue;
      const s = this._project(_r, camera, W, H);
      if (s.x < 0 || s.x > W || s.y < 0 || s.y > H) continue;
      if (world && world.lineOfSight && d > 6) { try { if (!world.lineOfSight(camera.position, _r)) continue; } catch (_) {} }
      ctx.globalAlpha = clamp(1.4 - d / 100, 0.35, 1);
      ctx.fillStyle = e.human ? AMBER : TEAM_HEX[myTeam];
      ctx.beginPath(); ctx.moveTo(s.x - 5, s.y - 6); ctx.lineTo(s.x + 5, s.y - 6); ctx.lineTo(s.x, s.y); ctx.closePath(); ctx.fill();
      if (e.human && e.s.name) { ctx.font = '11px ui-monospace, Menlo, monospace'; ctx.fillText(String(e.s.name).toUpperCase(), s.x, s.y - 14); }
    }
    ctx.restore();
  }

  _crosshair(ctx, st, W, H) {
    const { soldier, camera, aiming } = st;
    const w = (soldier.wdef ? soldier.wdef() : soldier.spec && soldier.spec.weapon) || {};
    let spread;
    if (soldier.currentSpread) spread = soldier.currentSpread();
    else {
      spread = aiming ? (w.aimSpread ?? 0.004) : (w.spread ?? 0.02);
      const v = soldier.velocity ? Math.hypot(soldier.velocity.x, soldier.velocity.z) : 0;
      spread *= 1 + Math.min(1.2, v / 6) * (aiming ? 0.4 : 0.8);
      if (soldier.grounded === false) spread *= 1.6;
      if (soldier.crouching) spread *= 0.75;
    }
    spread += this.bloom * (aiming ? 0.004 : 0.012);
    const focal = (H / 2) / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    if (w.pellets > 1) spread += (aiming ? w.aimPelletSpread : w.pelletSpread) || 0.06;
    const r = clamp(Math.tan(spread) * focal + this._kick * 10, 4, 120);
    const cx = W / 2, cy = H / 2;
    const hot = soldier.overheated;
    ctx.save();
    ctx.lineCap = 'round';
    const adsT = st.ctl ? st.ctl.adsT : (aiming ? 1 : 0);
    const sight = w.zoomSight;
    if (adsT > 0.5 && sight && !w.melee) {
      // ADS sight picture
      ctx.globalAlpha = clamp((adsT - 0.5) * 2.5, 0, 1);
      if (sight.overlay === 'holo') {
        ctx.strokeStyle = 'rgba(255,80,60,.75)'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(cx, cy, 15, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = '#ff4a3a'; ctx.shadowColor = '#ff4a3a'; ctx.shadowBlur = 8; ctx.beginPath(); ctx.arc(cx, cy, 2.4, 0, Math.PI * 2); ctx.fill(); ctx.shadowBlur = 0;
      } else if (sight.overlay === 'x2') {
        ctx.strokeStyle = 'rgba(8,10,14,.75)'; ctx.lineWidth = 26; ctx.beginPath(); ctx.arc(cx, cy, Math.min(W, H) * 0.32 + 13, 0, Math.PI * 2); ctx.stroke();
        ctx.strokeStyle = '#ffd257'; ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.moveTo(cx - 9, cy + 8); ctx.lineTo(cx, cy); ctx.lineTo(cx + 9, cy + 8); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(cx - 40, cy); ctx.lineTo(cx - 16, cy); ctx.moveTo(cx + 16, cy); ctx.lineTo(cx + 40, cy); ctx.stroke();
      } else {
        ctx.fillStyle = '#f4f1ea'; ctx.fillRect(cx - 1, cy - 1, 2, 9); ctx.fillRect(cx - 12, cy + 3, 6, 2); ctx.fillRect(cx + 6, cy + 3, 6, 2);
      }
      ctx.globalAlpha = 1;
    }
    const col = hot ? '#ff4a3d' : '#f4f1ea';
    ctx.globalAlpha = adsT > 0.5 && sight && !w.melee ? clamp(1 - (adsT - 0.5) * 2.5, 0.15, 1) : 1;
    const line = (x1, y1, x2, y2) => {
      ctx.strokeStyle = 'rgba(0,0,0,.55)'; ctx.lineWidth = 3.5; ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      ctx.strokeStyle = col; ctx.lineWidth = 1.6; ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    };
    const L = 7;
    line(cx - r - L, cy, cx - r, cy); line(cx + r, cy, cx + r + L, cy);
    line(cx, cy + r, cx, cy + r + L);
    // top tick replaced by a small notch: keeps the reticle distinctive
    line(cx - 3, cy - r - 4, cx, cy - r); line(cx + 3, cy - r - 4, cx, cy - r);
    ctx.fillStyle = col; ctx.beginPath(); ctx.arc(cx, cy, 1.4, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 1;
    // charge ring (charge rifle) / spin-up ring (rotary)
    const Wst = soldier.weapon;
    if (Wst && Wst.charging && Wst.charge > 0) {
      ctx.lineWidth = 3; ctx.strokeStyle = Wst.charge >= 0.999 ? '#9ff0ff' : '#5fe8ff';
      ctx.beginPath(); ctx.arc(cx, cy, r + L + 16, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Wst.charge); ctx.stroke();
    }
    if (w.type === 'spin' && soldier.spin > 0.02 && soldier.spin < 1) {
      ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(255,179,71,.8)';
      ctx.beginPath(); ctx.arc(cx, cy, r + L + 16, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * soldier.spin); ctx.stroke();
    }
    if (Wst && Wst.reloading) {
      ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,255,255,.15)'; ctx.beginPath(); ctx.arc(cx, cy, 30, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = AMBER; ctx.beginPath(); ctx.arc(cx, cy, 30, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Wst.reloadFrac); ctx.stroke();
    } else if (Wst && Wst.cycleT > 0) {
      ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(255,255,255,.45)';
      ctx.beginPath(); ctx.arc(cx, cy, 24, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (1 - Wst.cycleT * Wst.def.rate)); ctx.stroke();
    }
    // heat arc at right side of the reticle
    const heat = clamp(soldier.heat || 0, 0, 1);
    if (heat > 0.02) {
      const R = r + L + 10;
      ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,255,255,.12)';
      ctx.beginPath(); ctx.arc(cx, cy, R, -0.5, 0.5); ctx.stroke();
      ctx.strokeStyle = hot ? '#ff4a3d' : heat > 0.7 ? '#ff9a3d' : AMBER;
      ctx.beginPath(); ctx.arc(cx, cy, R, 0.5 - heat, 0.5); ctx.stroke();
    }
    // hitmarker
    if (this.hit.t > 0) {
      const k = this.hit.kind;
      const a = this.hit.t / (this.hit.max || 0.18);
      ctx.globalAlpha = clamp(a * 1.5, 0, 1);
      const hc = k === 'kill' ? '#ff4a3d' : k === 'head' ? '#ffd257' : '#ffffff';
      const r0 = k === 'kill' ? 9 : 7, r1 = k === 'kill' ? 20 : k === 'head' ? 17 : 14;
      ctx.lineWidth = k === 'kill' ? 3 : 2.2;
      for (let i = 0; i < 4; i++) {
        const ang = Math.PI / 4 + i * Math.PI / 2;
        const c = Math.cos(ang), s = Math.sin(ang);
        ctx.strokeStyle = 'rgba(0,0,0,.6)'; ctx.lineWidth += 2;
        ctx.beginPath(); ctx.moveTo(cx + c * r0, cy + s * r0); ctx.lineTo(cx + c * r1, cy + s * r1); ctx.stroke();
        ctx.lineWidth -= 2; ctx.strokeStyle = hc;
        ctx.beginPath(); ctx.moveTo(cx + c * r0, cy + s * r0); ctx.lineTo(cx + c * r1, cy + s * r1); ctx.stroke();
      }
      if (k === 'head') { ctx.beginPath(); ctx.arc(cx, cy, r1 + 5, 0, Math.PI * 2); ctx.strokeStyle = hc; ctx.lineWidth = 1.5; ctx.stroke(); }
      ctx.globalAlpha = 1;
    }
    ctx.restore();
  }

  _damageDirs(ctx, st, W, H, dt) {
    const { camera } = st;
    if (!this.dmgDirs.length) return;
    camera.getWorldDirection(_f); _f.y = 0; _f.normalize();
    _r.set(-_f.z, 0, _f.x); // right
    ctx.save();
    for (let i = this.dmgDirs.length - 1; i >= 0; i--) {
      const d = this.dmgDirs[i];
      d.t -= dt;
      if (d.t <= 0) { this.dmgDirs.splice(i, 1); continue; }
      _v.copy(d.pos).sub(camera.position); _v.y = 0;
      const ang = Math.atan2(_v.dot(_r), _v.dot(_f)) - Math.PI / 2;
      ctx.globalAlpha = clamp(d.t, 0, 1);
      const wd = 0.18 + 0.25 * (d.w || 0.5);
      ctx.strokeStyle = 'rgba(0,0,0,.45)'; ctx.lineWidth = 11;
      ctx.beginPath(); ctx.arc(W / 2, H / 2, 118, ang - wd, ang + wd); ctx.stroke();
      ctx.strokeStyle = '#ff3b2a'; ctx.lineWidth = 7;
      ctx.beginPath(); ctx.arc(W / 2, H / 2, 118, ang - wd, ang + wd); ctx.stroke();
      ctx.fillStyle = '#ff3b2a';
      const tx = W / 2 + Math.cos(ang) * 132, ty = H / 2 + Math.sin(ang) * 132;
      ctx.beginPath(); ctx.moveTo(tx + Math.cos(ang) * 10, ty + Math.sin(ang) * 10); ctx.lineTo(tx + Math.cos(ang + 1.9) * 7, ty + Math.sin(ang + 1.9) * 7); ctx.lineTo(tx + Math.cos(ang - 1.9) * 7, ty + Math.sin(ang - 1.9) * 7); ctx.fill();
    }
    ctx.restore();
  }

  _compass(ctx, st, W) {
    const yaw = st.soldier.yaw || 0;
    const heading = ((-yaw * 180 / Math.PI) % 360 + 360) % 360;
    const cx = W / 2, y = 10, w = Math.min(460, W * 0.5), pxPerDeg = w / 120;
    ctx.save();
    ctx.fillStyle = 'rgba(8,10,14,.45)'; ctx.fillRect(cx - w / 2, y, w, 22);
    ctx.beginPath(); ctx.rect(cx - w / 2, y, w, 22); ctx.clip();
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const labels = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };
    for (let d = Math.floor((heading - 70) / 15) * 15; d <= heading + 70; d += 15) {
      const dd = ((d % 360) + 360) % 360;
      const x = cx + (d - heading) * pxPerDeg;
      const lab = labels[dd];
      ctx.strokeStyle = 'rgba(233,226,212,.5)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, y + 16); ctx.lineTo(x, y + 22 - (lab ? 0 : 3)); ctx.stroke();
      if (lab) { ctx.fillStyle = dd === 0 ? AMBER : '#e9e2d4'; ctx.font = 'bold 11px ui-monospace, Menlo, monospace'; ctx.fillText(lab, x, y + 8); }
      else { ctx.fillStyle = 'rgba(233,226,212,.45)'; ctx.font = '9px ui-monospace, Menlo, monospace'; ctx.fillText(String(dd), x, y + 8); }
    }
    // control point pips on the compass
    const pts = (st.world && st.world.controlPoints) || [];
    const owners = new Map((st.battle.points || []).map(p => [p.id, p.owner]));
    for (const cp of pts) {
      const dx = cp.position.x - st.soldier.position.x, dz = cp.position.z - st.soldier.position.z;
      const bearing = ((Math.atan2(dx, -dz) * 180 / Math.PI) % 360 + 360) % 360;
      let rel = bearing - heading; if (rel > 180) rel -= 360; if (rel < -180) rel += 360;
      if (Math.abs(rel) > 60) continue;
      const o = owners.get(cp.id);
      ctx.fillStyle = o ? TEAM_HEX[o] : '#cfc6b4'; ctx.font = 'bold 10px ui-monospace, Menlo, monospace';
      ctx.fillText(cp.id, cx + rel * pxPerDeg, y + 17);
    }
    // available vehicles nearby (up to 3, within 160 m) as small cyan glyphs
    const vm = st.battle.vehicles;
    if (vm && st.soldier.alive !== false && !st.soldier.vehicle) {
      const list = [];
      for (const v of vm.vehicles) {
        if (!vm.available(v, st.myTeam)) continue;
        const d = Math.hypot(v.pos.x - st.soldier.position.x, v.pos.z - st.soldier.position.z);
        if (d < 160) list.push([d, v]);
      }
      list.sort((a, b) => a[0] - b[0]);
      for (const [d, v] of list.slice(0, 3)) {
        const bearing = ((Math.atan2(v.pos.x - st.soldier.position.x, -(v.pos.z - st.soldier.position.z)) * 180 / Math.PI) % 360 + 360) % 360;
        let rel = bearing - heading; if (rel > 180) rel -= 360; if (rel < -180) rel += 360;
        if (Math.abs(rel) > 60) continue;
        const x = cx + rel * pxPerDeg;
        ctx.fillStyle = '#9ff0ff'; ctx.font = 'bold 9px ui-monospace, Menlo, monospace';
        ctx.fillText(v.type === 'BASTION' ? '▣' : '▸', x, y + 17);
      }
    }
    ctx.restore();
    ctx.fillStyle = AMBER;
    ctx.beginPath(); ctx.moveTo(cx - 5, y + 25); ctx.lineTo(cx + 5, y + 25); ctx.lineTo(cx, y + 20); ctx.closePath(); ctx.fill();
  }

  _tickets(ctx, st, W) {
    const t = st.battle.tickets || { blue: 0, red: 0 };
    const cx = W / 2, y = 40, bw = Math.min(200, W * 0.2);
    ctx.save();
    ctx.textBaseline = 'middle';
    const draw = (team, side) => {
      const val = Math.max(0, Math.round(t[team] || 0));
      const f = clamp(val / MAX_TICKETS, 0, 1);
      const x0 = side < 0 ? cx - 26 - bw : cx + 26;
      ctx.fillStyle = 'rgba(8,10,14,.55)'; ctx.fillRect(x0, y, bw, 10);
      ctx.fillStyle = TEAM_HEX[team];
      if (side < 0) ctx.fillRect(x0 + bw * (1 - f), y, bw * f, 10); else ctx.fillRect(x0, y, bw * f, 10);
      ctx.font = 'bold 15px ui-monospace, Menlo, monospace';
      ctx.textAlign = side < 0 ? 'right' : 'left';
      ctx.fillText(String(val), side < 0 ? cx - 30 : cx + 30, y + 22);
      ctx.font = '10px ui-monospace, Menlo, monospace';
      ctx.fillStyle = team === st.myTeam ? AMBER : '#9a9384';
      ctx.textAlign = side < 0 ? 'left' : 'right';
      ctx.fillText(TEAM_SHORT[team] + (team === st.myTeam ? ' ◂ YOU' : ''), side < 0 ? x0 : x0 + bw, y + 22);
    };
    // own team always on the left
    const mine = st.myTeam || 'blue', other = mine === 'blue' ? 'red' : 'blue';
    const sg = st.battle.siege;
    if (sg) {
      const atk = sg.attacker, val = Math.max(0, Math.round(t[atk] || 0));
      const x0 = cx - bw - 26;
      ctx.fillStyle = 'rgba(8,10,14,.55)'; ctx.fillRect(x0, y, bw, 10);
      ctx.fillStyle = TEAM_HEX[atk]; ctx.fillRect(x0 + bw * (1 - clamp(val / 170, 0, 1)), y, bw * clamp(val / 170, 0, 1), 10);
      ctx.font = 'bold 15px ui-monospace, Menlo, monospace'; ctx.textAlign = 'right'; ctx.fillText(String(val), cx - 30, y + 22);
      ctx.font = '10px ui-monospace, Menlo, monospace'; ctx.textAlign = 'left'; ctx.fillStyle = atk === mine ? AMBER : '#9a9384';
      ctx.fillText('ATTACKERS' + (atk === mine ? ' ◂ YOU' : ''), x0, y + 22);
      const tm = Math.max(0, sg.timer), mm = Math.floor(tm / 60), ss = Math.floor(tm % 60);
      const urgent = tm < 60 || sg.overtime;
      ctx.font = 'bold 18px ui-monospace, Menlo, monospace'; ctx.textAlign = 'left';
      ctx.fillStyle = sg.overtime ? (Math.sin(this.elapsed * 8) > 0 ? '#ff4a3d' : '#ff9a3d') : urgent ? '#ff9a3d' : '#fff3dc';
      ctx.fillText(sg.overtime ? 'OVERTIME' : `${mm}:${String(ss).padStart(2, '0')}`, cx + 30, y + 8);
      ctx.font = '10px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#9a9384';
      ctx.fillText(`SIEGE · STAGE ${Math.min(sg.stage + 1, 4)}/4 · DEFENDERS ∞`, cx + 30, y + 24);
    } else { draw(mine, -1); draw(other, 1); }
    ctx.fillStyle = '#9a9384'; ctx.font = '9px ui-monospace, Menlo, monospace'; ctx.textAlign = 'center';
    ctx.fillText(sg ? 'SIEGE' : 'REINF', cx, y + 5);
    // point badges A–E
    const pts = st.battle.points || [];
    const n = pts.length;
    const by = y + 52, gap = 36;
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      const x = cx + (i - (n - 1) / 2) * gap;
      const col = p.owner ? TEAM_HEX[p.owner] : NEUTRAL;
      ctx.globalAlpha = st.battle.siege && !p.active && !p.locked ? 0.4 : 1;
      if (p.contested) { ctx.beginPath(); ctx.arc(x, by, 17 + 2 * Math.sin(this.elapsed * 10), 0, Math.PI * 2); ctx.strokeStyle = '#ff9a3d'; ctx.lineWidth = 1.5; ctx.stroke(); }
      if (st.battle.siege && p.active) { ctx.fillStyle = AMBER; ctx.beginPath(); ctx.moveTo(x - 4, by - 22); ctx.lineTo(x + 4, by - 22); ctx.lineTo(x, by - 17); ctx.fill(); }
      ctx.beginPath(); ctx.arc(x, by, 12, 0, Math.PI * 2);
      ctx.fillStyle = p.owner ? (p.owner === 'blue' ? 'rgba(68,204,255,.22)' : 'rgba(255,85,51,.22)') : 'rgba(8,10,14,.55)'; ctx.fill();
      ctx.lineWidth = 1.5; ctx.strokeStyle = col; ctx.stroke();
      const prog = p.progress || 0;
      if (Math.abs(prog) > 0.01 && Math.abs(prog) < 0.999) {
        ctx.beginPath(); ctx.arc(x, by, 15.5, -Math.PI / 2, -Math.PI / 2 + Math.abs(prog) * Math.PI * 2);
        ctx.strokeStyle = prog > 0 ? TEAM_HEX.blue : TEAM_HEX.red; ctx.lineWidth = 2.5; ctx.stroke();
      }
      ctx.fillStyle = p.owner ? '#fff' : '#cfc6b4'; ctx.font = 'bold 12px ui-monospace, Menlo, monospace'; ctx.textAlign = 'center';
      ctx.fillText(p.id, x, by + 1);
      if (p.locked) { ctx.font = '8px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#9a9384'; ctx.fillText('LOCKED', x, by + 21); }
      ctx.globalAlpha = 1;
    }
    ctx.restore();
  }

  _minimap(ctx, st, all) {
    const R = 82, cx = 14 + R, cy = 14 + R, range = 140;
    const s = st.soldier, yaw = s.yaw || 0;
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw), rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const k = R / range;
    const map = (x, z) => {
      const dx = x - s.position.x, dz = z - s.position.z;
      return [cx + (dx * rx + dz * rz) * k, cy - (dx * fx + dz * fz) * k];
    };
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(8,10,14,.6)'; ctx.fill();
    ctx.strokeStyle = 'rgba(255,179,71,.45)'; ctx.lineWidth = 1.2; ctx.stroke();
    ctx.clip();
    // range rings
    ctx.strokeStyle = 'rgba(233,226,212,.08)';
    for (const rr of [R / 3, (2 * R) / 3]) { ctx.beginPath(); ctx.arc(cx, cy, rr, 0, Math.PI * 2); ctx.stroke(); }
    // bounds
    const b = st.world && st.world.bounds;
    if (b) {
      ctx.strokeStyle = 'rgba(255,74,61,.4)'; ctx.beginPath();
      const c = [[b.minX, b.minZ], [b.maxX, b.minZ], [b.maxX, b.maxZ], [b.minX, b.maxZ]].map(([x, z]) => map(x, z));
      ctx.moveTo(c[0][0], c[0][1]); for (let i = 1; i < 4; i++) ctx.lineTo(c[i][0], c[i][1]); ctx.closePath(); ctx.stroke();
    }
    // points
    const owners = new Map((st.battle.points || []).map(p => [p.id, p.owner]));
    const recon = st.battle.reconActive && st.battle.reconActive();
    if (recon) { // sweeping recon arm
      const a = (this.elapsed * 3) % (Math.PI * 2);
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, R);
      g.addColorStop(0, 'rgba(255,59,42,.05)'); g.addColorStop(1, 'rgba(255,59,42,.22)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, R, a - 0.5, a); ctx.closePath(); ctx.fill();
    }
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.font = 'bold 10px ui-monospace, Menlo, monospace';
    for (const cp of ((st.world && st.world.controlPoints) || [])) {
      const [x, y] = map(cp.position.x, cp.position.z);
      const o = owners.get(cp.id);
      ctx.beginPath(); ctx.arc(x, y, POINT_RADIUS * k + 3, 0, Math.PI * 2);
      ctx.fillStyle = o ? (o === 'blue' ? 'rgba(68,204,255,.25)' : 'rgba(255,85,51,.25)') : 'rgba(138,132,120,.25)'; ctx.fill();
      const bp = (st.battle.points || []).find((q) => q.id === cp.id);
      if (bp && bp.contested) { ctx.strokeStyle = `rgba(255,154,61,${(0.5 + 0.5 * Math.sin(this.elapsed * 10)).toFixed(2)})`; ctx.lineWidth = 2; ctx.stroke(); }
      ctx.fillStyle = o ? TEAM_HEX[o] : '#cfc6b4'; ctx.fillText(cp.id, x, y);
    }
    // vehicles (big + loud: always shown)
    const vm = st.battle.vehicles;
    if (vm) for (const v of vm.vehicles) {
      if (!v.alive) continue;
      const [x, y] = map(v.pos.x, v.pos.z);
      const avail = vm.available(v, st.myTeam);
      ctx.fillStyle = v.team ? TEAM_HEX[v.team] : '#cfc6b4';
      ctx.globalAlpha = v.seats.some((q) => q.occ) || avail ? 1 : 0.5;
      const sz = v.type === 'BASTION' ? 4.5 : v.type === 'SKIMMER' ? 3 : 2.5;
      ctx.fillRect(x - sz, y - sz, sz * 2, sz * 2);
      if (avail) {
        ctx.strokeStyle = `rgba(159,240,255,${(0.6 + 0.4 * Math.sin(this.elapsed * 5)).toFixed(2)})`; ctx.lineWidth = 1.5;
        ctx.strokeRect(x - sz - 2.5, y - sz - 2.5, sz * 2 + 5, sz * 2 + 5);
      }
      ctx.globalAlpha = 1;
    }
    // soldiers: allies always, enemies only while firing
    for (const e of all) {
      if (e.me) continue;
      const so = e.s;
      if (so.alive === false || so._vehHidden) continue;
      const ally = teamOf(so) === st.myTeam;
      if (!ally && !(so.anim && so.anim.firing) && !recon) continue;
      const [x, y] = map(so.position.x, so.position.z);
      ctx.fillStyle = ally ? (e.human ? AMBER : TEAM_HEX[st.myTeam]) : TEAM_HEX[teamOf(so)] || '#f53';
      if (so.classKey === 'HERO') {
        ctx.beginPath(); ctx.moveTo(x, y - 6); ctx.lineTo(x + 6, y); ctx.lineTo(x, y + 6); ctx.lineTo(x - 6, y); ctx.closePath(); ctx.fill();
        ctx.strokeStyle = '#fff3dc'; ctx.lineWidth = 1; ctx.stroke();
      } else { ctx.beginPath(); ctx.arc(x, y, e.human ? 3.5 : 2.6, 0, Math.PI * 2); ctx.fill(); }
    }
    ctx.restore();
    // self arrow
    ctx.fillStyle = '#fff3dc';
    ctx.beginPath(); ctx.moveTo(cx, cy - 7); ctx.lineTo(cx + 5, cy + 5); ctx.lineTo(cx, cy + 2); ctx.lineTo(cx - 5, cy + 5); ctx.closePath(); ctx.fill();
  }

  _vitals(ctx, st, W, H) {
    const s = st.soldier, spec = s.spec || {}, w = spec.weapon || {};
    ctx.save();
    // health (bottom-left)
    const x = 18, y = H - 58, bw = 220;
    const hpF = clamp(s.hp / (spec.hp || 100), 0, 1);
    ctx.fillStyle = 'rgba(8,10,14,.55)'; ctx.fillRect(x - 6, y - 22, bw + 70, 52);
    ctx.font = '10px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#9a9384'; ctx.textBaseline = 'middle';
    ctx.fillText(`${(spec.hero ? heroTitle(s.team) : (spec.name || s.classKey || '')).toUpperCase()} · ARMOR`, x, y - 11);
    ctx.fillStyle = 'rgba(255,255,255,.08)'; ctx.fillRect(x, y, bw, 12);
    ctx.fillStyle = hpF < 0.3 ? '#ff4a3d' : hpF < 0.6 ? AMBER : '#9fe08a';
    ctx.fillRect(x, y, bw * hpF, 12);
    for (let i = 1; i < 10; i++) { ctx.fillStyle = 'rgba(8,10,14,.6)'; ctx.fillRect(x + (bw * i) / 10, y, 1, 12); }
    ctx.font = 'bold 20px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#fff3dc';
    ctx.fillText(String(Math.max(0, Math.ceil(s.hp))), x + bw + 10, y + 7);
    // jet fuel
    const fuel = clamp(s.jetFuel ?? 1, 0, 1), cost = (spec.jet && spec.jet.cost) || 0.5;
    ctx.fillStyle = 'rgba(255,255,255,.08)'; ctx.fillRect(x, y + 17, bw, 5);
    ctx.fillStyle = fuel >= cost ? '#ffcf7a' : '#8a6a3a'; ctx.fillRect(x, y + 17, bw * fuel, 5);
    for (let c = cost; c < 0.999; c += cost) { ctx.fillStyle = 'rgba(8,10,14,.9)'; ctx.fillRect(x + bw * c, y + 17, 1.5, 5); }
    ctx.font = '8px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#9a9384'; ctx.fillText('JET', x + bw + 10, y + 21);
    // dodge roll cooldown
    if (!spec.hero) {
      const rf = 1 - clamp((s.rollCd || 0) / 1.6, 0, 1);
      ctx.fillStyle = 'rgba(255,255,255,.08)'; ctx.fillRect(x, y + 25, 60, 3);
      ctx.fillStyle = rf >= 1 ? '#9ff0ff' : '#4a6a74'; ctx.fillRect(x, y + 25, 60 * rf, 3);
      ctx.fillStyle = rf >= 1 ? '#9ff0ff' : '#6d675c'; ctx.fillText(rf >= 1 ? 'ROLL [ALT]' : 'ROLL', x + 66, y + 27);
    }
    // weapon panel (bottom-right): name, sight, slot pips, cells or heat, reload, grenades
    const rx = W - 18 - 260, ry = H - 58;
    ctx.fillStyle = 'rgba(8,10,14,.55)'; ctx.fillRect(rx - 6, ry - 40, 272, 70);
    ctx.textAlign = 'left';
    const wd = s.wdef ? s.wdef() : w;
    let wn = (s.hero ? (w.name || 'ARC-BLADE') : (wd.name || 'BLASTER')).toUpperCase(); if (wn.length > 26) wn = wn.slice(0, 25) + '…';
    ctx.font = 'bold 12px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#fff3dc';
    ctx.fillText(wn, rx, ry - 28);
    if (s.hero) { ctx.font = '10px ui-monospace, Menlo, monospace'; this._guardBar(ctx, s, rx, ry); ctx.restore(); return; }
    ctx.font = '9px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#9a9384';
    ctx.fillText(`${(SIGHTS[wd.sight] || SIGHTS.iron).name} · ${wd.type === 'charge' ? 'HOLD TO CHARGE' : wd.type === 'burst' ? '3-ROUND BURST' : wd.type === 'bolt' ? 'BOLT CYCLE' : wd.type === 'pump' ? 'PUMP' : wd.type === 'spin' ? 'SPIN-UP' : wd.type === 'auto' ? 'AUTO' : 'SEMI'}`, rx, ry - 15);
    // slot pips [1] primary [2] sidearm
    (s.slots || []).forEach((sl, i) => {
      const x = rx + 186 + i * 38, y = ry - 34, on = i === s.slot;
      ctx.fillStyle = on ? 'rgba(255,179,71,.2)' : 'rgba(255,255,255,.05)'; ctx.fillRect(x, y, 34, 14);
      ctx.strokeStyle = on ? AMBER : 'rgba(233,226,212,.25)'; ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, y + 0.5, 33, 13);
      ctx.fillStyle = on ? '#fff3dc' : '#6d675c'; ctx.font = '8px ui-monospace, Menlo, monospace';
      ctx.fillText(`${i + 1} ${String(sl.def.short).slice(0, 5)}`, x + 3, y + 7);
    });
    const Wst = s.weapon;
    ctx.font = '10px ui-monospace, Menlo, monospace';
    if (Wst && Wst.usesMag) {
      // charge cells: big mag count + reserve + cell ticks
      const low = Wst.mag <= Math.ceil(wd.mag * 0.25);
      ctx.font = 'bold 22px ui-monospace, Menlo, monospace'; ctx.fillStyle = Wst.mag === 0 ? '#ff4a3d' : low ? '#ff9a3d' : '#fff3dc';
      ctx.fillText(String(Wst.mag), rx, ry + 10);
      ctx.font = '11px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#9a9384';
      ctx.fillText(`/ ${Wst.reserve}`, rx + 16 + 13 * String(Wst.mag).length, ry + 12);
      const n = Math.min(40, wd.mag), cw = Math.max(2, Math.min(8, 110 / n - 1));
      for (let i = 0; i < n; i++) {
        ctx.fillStyle = i < Wst.mag * n / wd.mag ? (low ? '#ff9a3d' : '#5fe8ff') : 'rgba(255,255,255,.1)';
        ctx.fillRect(rx + 70 + i * (cw + 1), ry + 3, cw, 10);
      }
      if (Wst.reloading) {
        ctx.fillStyle = 'rgba(255,255,255,.1)'; ctx.fillRect(rx + 70, ry + 16, 110, 3);
        ctx.fillStyle = AMBER; ctx.fillRect(rx + 70, ry + 16, 110 * Wst.reloadFrac, 3);
        ctx.fillStyle = AMBER; ctx.fillText('RELOADING', rx + 70, ry - 2);
      } else if (low) {
        const blink = Wst.mag === 0 || Math.sin(this.elapsed * 8) > 0;
        if (blink) { ctx.fillStyle = Wst.mag === 0 && Wst.reserve === 0 ? '#ff4a3d' : '#ffb347'; ctx.fillText(Wst.mag === 0 && Wst.reserve === 0 ? 'NO CELLS' : '[R] RELOAD', rx + 70, ry - 2); }
      }
    } else {
      const heat = clamp(s.heat || 0, 0, 1);
      ctx.fillStyle = 'rgba(255,255,255,.08)'; ctx.fillRect(rx, ry, 170, 12);
      const blink = s.overheated && Math.sin(this.elapsed * 14) > 0;
      ctx.fillStyle = s.overheated ? (blink ? '#ff4a3d' : '#7a2018') : heat > 0.7 ? '#ff9a3d' : '#5fe8ff';
      ctx.fillRect(rx, ry, 170 * heat, 12);
      ctx.fillStyle = s.overheated ? '#ff4a3d' : '#9a9384';
      ctx.textAlign = 'right';
      ctx.fillText(s.overheated ? 'VENTING' : 'HEAT', rx + 170, ry - 3);
      ctx.textAlign = 'left';
    }
    // throwables (grenade discs / tripmine pucks)
    const n = s.grenades || 0, mine = s.throwable === 'mine';
    for (let i = 0; i < 2; i++) {
      const gx = rx + 206 + i * 22, gy = ry + 8;
      ctx.fillStyle = i < n ? (mine ? '#ff9a3d' : AMBER) : 'rgba(255,255,255,.1)';
      if (mine) { ctx.fillRect(gx - 7, gy - 3, 14, 6); ctx.fillStyle = 'rgba(8,10,14,.8)'; ctx.fillRect(gx - 1, gy - 1, 2, 2); }
      else { ctx.beginPath(); ctx.arc(gx, gy, 7, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = 'rgba(8,10,14,.8)'; ctx.fillRect(gx - 2, gy - 10, 4, 4); }
    }
    ctx.font = '9px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#9a9384';
    ctx.fillText(mine ? '[G] MINE' : '[G]', rx + 206, ry + 24);
    // class gadget slot [3] with radial cooldown
    const G = s.gadget;
    if (G) this._ability(ctx, rx - 34, ry - 4, '3', G.short, (s.gadgetCd || 0) / G.cd, !!(s._grapple || (s.gadgetKey === 'barrier' && st.battle.gadgets && st.battle.gadgets.barriers.some((x) => x.owner === s.id && x.t > 0))));
    // scope breath meter
    const ctl = st.ctl;
    if (ctl && ctl.scoped && ctl.adsT > 0.5) {
      ctx.fillStyle = 'rgba(255,255,255,.1)'; ctx.fillRect(W / 2 - 60, H / 2 + 120, 120, 4);
      ctx.fillStyle = ctl.breathHeld ? '#9ff0ff' : ctl.breath < 0.35 ? '#ff9a3d' : '#5fe8ff';
      ctx.fillRect(W / 2 - 60, H / 2 + 120, 120 * ctl.breath, 4);
      ctx.textAlign = 'center'; ctx.fillStyle = '#c8bfae';
      ctx.fillText(ctl.breathHeld ? 'HOLDING BREATH' : '[SHIFT] HOLD BREATH', W / 2, H / 2 + 134);
    }
    ctx.restore();
  }

  _guardBar(ctx, s, rx, ry) {
    const H = s.hero, g = clamp(H.guardMeter, 0, 1), stun = H.stunT > 0;
    ctx.fillStyle = 'rgba(255,255,255,.08)'; ctx.fillRect(rx, ry, 230, 12);
    const blink = stun && Math.sin(this.elapsed * 14) > 0;
    ctx.fillStyle = stun ? (blink ? '#ff4a3d' : '#7a2018') : H.guard ? '#9ff0ff' : '#5fe8ff';
    ctx.fillRect(rx, ry, 230 * g, 12);
    ctx.textAlign = 'right'; ctx.fillStyle = stun ? '#ff4a3d' : '#9a9384';
    ctx.fillText(stun ? 'GUARD BROKEN' : H.guard ? 'GUARDING' : 'GUARD [C/RMB]', rx + 230, ry - 11);
    // combo pips
    ctx.textAlign = 'left';
    for (let i = 0; i < 3; i++) {
      ctx.fillStyle = i < (H.combo || 0) ? AMBER : 'rgba(255,255,255,.12)';
      ctx.beginPath(); ctx.arc(rx + 6 + i * 14, ry + 22, 4, 0, Math.PI * 2); ctx.fill();
    }
  }

  /** Radial cooldown icon. frac = remaining/total (0 = ready). */
  _ability(ctx, x, y, key, label, frac, active) {
    const r = 19, ready = frac <= 0;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = ready ? 'rgba(255,179,71,.18)' : 'rgba(8,10,14,.7)'; ctx.fill();
    if (!ready) {
      ctx.beginPath(); ctx.moveTo(x, y); ctx.arc(x, y, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * frac); ctx.closePath();
      ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fill();
    }
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.lineWidth = active ? 3 : 2; ctx.strokeStyle = ready ? AMBER : 'rgba(233,226,212,.35)'; ctx.stroke();
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = 'bold 14px ui-monospace, Menlo, monospace'; ctx.fillStyle = ready ? '#fff3dc' : '#9a9384';
    ctx.fillText(key, x, y + 1);
    ctx.font = '9px ui-monospace, Menlo, monospace'; ctx.fillStyle = ready ? AMBER : '#9a9384';
    ctx.fillText(label, x, y + r + 10);
  }

  /** Hero meter / abilities / killstreak slots / orbital targeting text. */
  _heroHud(ctx, st, W, H) {
    const s = st.soldier, b = st.battle;
    if (!s || !b) return;
    const alive = s.alive !== false;
    ctx.save();
    ctx.textBaseline = 'middle';
    const cx = W / 2, by = H - 42;
    if (alive && s.hero) {
      const Hh = s.hero;
      this._ability(ctx, cx - 120, by - 6, 'Q', 'BLINK DASH', Hh.dashCd / HERO.DASH_CD, !!s._dash);
      this._ability(ctx, cx - 66, by - 6, 'E', 'SHOCKWAVE', Hh.slamCd / HERO.SLAM_CD, !!s._slam);
      // guard arc around the reticle (left side)
      const g = clamp(Hh.guardMeter, 0, 1);
      if (g < 0.999 || Hh.guard) {
        ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,255,255,.12)';
        ctx.beginPath(); ctx.arc(W / 2, H / 2, 30, Math.PI - 0.6, Math.PI + 0.6); ctx.stroke();
        ctx.strokeStyle = Hh.stunT > 0 ? '#ff4a3d' : '#5fe8ff';
        ctx.beginPath(); ctx.arc(W / 2, H / 2, 30, Math.PI + 0.6 - 1.2 * g, Math.PI + 0.6); ctx.stroke();
      }
      if (Hh.stunT > 0) { ctx.textAlign = 'center'; ctx.font = 'bold 13px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#ff4a3d'; ctx.fillText('STAGGERED', W / 2, H / 2 + 52); }
    } else if (s.classKey !== 'HERO') {
      // hero meter (bottom-left, above vitals)
      const x = 18, y = H - 96, bw = 220;
      const f = clamp((b.heroPoints || 0) / HERO.POINTS, 0, 1);
      ctx.fillStyle = 'rgba(8,10,14,.55)'; ctx.fillRect(x - 6, y - 14, bw + 70, 26);
      ctx.fillStyle = 'rgba(255,255,255,.08)'; ctx.fillRect(x, y + 2, bw, 5);
      const ready = f >= 1;
      const pulse = 0.6 + 0.4 * Math.sin(this.elapsed * 6);
      ctx.fillStyle = ready ? `rgba(255,179,71,${pulse.toFixed(2)})` : '#c9a85a'; ctx.fillRect(x, y + 2, bw * f, 5);
      ctx.font = '10px ui-monospace, Menlo, monospace'; ctx.textAlign = 'left';
      if (ready) {
        const occupied = b.heroOnField && b.heroOnField(st.myTeam);
        ctx.fillStyle = AMBER; ctx.font = 'bold 11px ui-monospace, Menlo, monospace';
        ctx.fillText(b.heroQueued ? 'HERO QUEUED — ALLY HERO ON FIELD' : occupied ? 'HERO READY — ALLY HERO ON FIELD' : 'HERO READY — PRESS [H]', x, y - 6);
      } else {
        ctx.fillStyle = '#9a9384'; ctx.fillText(`HERO ${Math.floor(b.heroPoints || 0)} / ${HERO.POINTS}`, x, y - 6);
      }
    }
    // killstreak reward slots
    if (alive) {
      const slots = [['4', 'RECON', b.rewards && b.rewards.recon, b.reconActive && b.reconActive()], ['5', 'ORBITAL', b.rewards && b.rewards.orbital, st.orbital && st.orbital.targeting]];
      const x0 = cx - 8;
      slots.forEach(([k, label, ready, active], i) => {
        const x = x0 + i * 74, y = by - 22, w = 66, h = 30;
        const pulse = ready ? 0.55 + 0.45 * Math.sin(this.elapsed * 7) : 0;
        ctx.fillStyle = ready ? `rgba(255,179,71,${(0.15 + 0.15 * pulse).toFixed(2)})` : 'rgba(8,10,14,.55)';
        ctx.fillRect(x, y, w, h);
        ctx.lineWidth = ready || active ? 2 : 1; ctx.strokeStyle = active ? '#ff3b2a' : ready ? AMBER : 'rgba(233,226,212,.2)';
        ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
        ctx.textAlign = 'left'; ctx.font = 'bold 12px ui-monospace, Menlo, monospace'; ctx.fillStyle = ready ? '#fff3dc' : '#6d675c';
        ctx.fillText(`[${k}]`, x + 5, y + 10);
        ctx.font = '9px ui-monospace, Menlo, monospace'; ctx.fillStyle = ready ? AMBER : active ? '#ff6a5a' : '#6d675c';
        ctx.fillText(active && i === 0 ? 'ACTIVE' : ready ? 'READY' : `${i === 0 ? 3 : 5} KILLS`, x + 5, y + 22);
        ctx.font = '8px ui-monospace, Menlo, monospace'; ctx.textAlign = 'right'; ctx.fillStyle = ready ? '#e9e2d4' : '#6d675c';
        ctx.fillText(label, x + w - 4, y + 10);
      });
      ctx.textAlign = 'left'; ctx.font = '9px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#9a9384';
      ctx.fillText(`STREAK ${b.streak || 0}`, x0, by + 16);
    }
    // orbital targeting prompt
    const o = st.orbital;
    if (o && o.targeting) {
      ctx.textAlign = 'center'; ctx.font = 'bold 13px ui-monospace, Menlo, monospace';
      ctx.fillStyle = o.valid ? AMBER : '#ff4a3d';
      ctx.fillText(o.valid ? `ORBITAL STRIKE · ${Math.round(o.dist)} m · RELEASE [5] OR CLICK TO CALL` : 'ORBITAL STRIKE · NO TARGET IN RANGE (150 m)', W / 2, H / 2 + 70);
    }
    ctx.restore();
  }

  /** Enemy long-rifle scopes glint toward you while aimed. */
  _glints(ctx, st, all, W, H) {
    const { camera, myTeam, world } = st;
    camera.getWorldDirection(_f);
    let n = 0;
    for (const e of all) {
      const so = e.s;
      if (e.me || teamOf(so) === myTeam || so.alive === false || !so.anim || !so.anim.aiming || so.vehicle) continue;
      const wd = so.wdef ? so.wdef() : null;
      if (!wd || !wd.glint) continue;
      so.eyePosition(_r);
      const toP = _v.copy(_r).sub(camera.position);
      const d = toP.length();
      if (d < 8 || d > 450 || toP.dot(_f) <= 0) continue;
      // facing us?
      const fx = -Math.sin(so.yaw), fz = -Math.cos(so.yaw);
      const facing = -(toP.x * fx + toP.z * fz) / d;
      if (facing < 0.93) continue;
      if (n++ > 4) break;
      if (world && world.lineOfSight && !world.lineOfSight(camera.position, _r)) continue;
      const p = this._project(_r, camera, W, H);
      const k = (facing - 0.93) / 0.07 * (0.75 + 0.25 * Math.sin(this.elapsed * 9 + so.position.x));
      const R = 6 + 14 * k;
      ctx.save(); ctx.globalCompositeOperation = 'lighter';
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, R);
      g.addColorStop(0, `rgba(255,255,240,${(0.95 * k).toFixed(2)})`); g.addColorStop(0.3, `rgba(255,230,160,${(0.5 * k).toFixed(2)})`); g.addColorStop(1, 'rgba(255,200,120,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(p.x, p.y, R, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = `rgba(255,250,220,${(0.8 * k).toFixed(2)})`; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(p.x - R * 2, p.y); ctx.lineTo(p.x + R * 2, p.y); ctx.moveTo(p.x, p.y - R * 1.2); ctx.lineTo(p.x, p.y + R * 1.2); ctx.stroke();
      ctx.restore();
    }
  }

  /** Full-screen scope: black surround, vignette, mil-dot reticle. */
  _scopeOverlay(ctx, st, W, H, t) {
    const s = st.soldier, wd = s.wdef();
    const cx = W / 2, cy = H / 2, R = Math.min(W, H) * 0.44;
    const a = clamp((t - 0.55) / 0.3, 0, 1);
    ctx.save();
    ctx.globalAlpha = a;
    ctx.fillStyle = '#050505';
    ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.arc(cx, cy, R, 0, Math.PI * 2, true); ctx.fill('evenodd');
    const g = ctx.createRadialGradient(cx, cy, R * 0.75, cx, cy, R);
    g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,.85)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(20,20,20,.9)'; ctx.lineWidth = 6; ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();
    // reticle: thick outer posts, thin center cross, mil dots
    const ink = 'rgba(10,12,10,.95)';
    ctx.fillStyle = ink;
    ctx.fillRect(cx - R, cy - 2, R * 0.62, 4); ctx.fillRect(cx + R * 0.38, cy - 2, R * 0.62, 4); ctx.fillRect(cx - 2, cy + R * 0.38, 4, R * 0.62);
    ctx.strokeStyle = ink; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(cx - R * 0.38, cy); ctx.lineTo(cx + R * 0.38, cy); ctx.moveTo(cx, cy - R * 0.5); ctx.lineTo(cx, cy + R * 0.38); ctx.stroke();
    const step = R * 0.07;
    for (let i = 1; i <= 5; i++) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      ctx.beginPath(); ctx.arc(cx + dx * step * i, cy + dy * step * i, i % 5 === 0 ? 2.6 : 1.8, 0, Math.PI * 2); ctx.fill();
    }
    ctx.fillStyle = '#ff3a2a'; ctx.beginPath(); ctx.arc(cx, cy, 1.4, 0, Math.PI * 2); ctx.fill();
    // range readout + zoom
    ctx.font = '11px ui-monospace, Menlo, monospace'; ctx.fillStyle = 'rgba(255,200,120,.85)'; ctx.textAlign = 'left';
    ctx.fillText(`${(SIGHTS[wd.sight] || {}).name || ''}`, cx + R * 0.45, cy + R * 0.25);
    if (this.hit.t > 0) { ctx.strokeStyle = this.hit.kind === 'kill' ? '#ff4a3d' : this.hit.kind === 'head' ? '#ffd257' : '#fff'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(cx, cy, 14, 0, Math.PI * 2); ctx.stroke(); }
    const Wst = s.weapon;
    if (Wst && Wst.cycleT > 0) { ctx.fillStyle = 'rgba(255,200,120,.8)'; ctx.fillText('CYCLING', cx + R * 0.45, cy + R * 0.32); }
    ctx.restore();
  }

  _vehReticle(ctx, st, W, H) {
    const seat = st.seat, v = seat.v, k = seat.k, cam = st.camera;
    const cx = W / 2, cy = H / 2;
    ctx.save();
    ctx.strokeStyle = '#f4f1ea'; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.arc(cx, cy, 10, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = '#f4f1ea'; ctx.beginPath(); ctx.arc(cx, cy, 1.5, 0, Math.PI * 2); ctx.fill();
    // where the barrel actually points (turret lag)
    if (st.battle && st.battle.vehicles) {
      const vm = st.battle.vehicles;
      vm.muzzle(v, k, 0, _r);
      vm.seatAimDir(v, k, _f);
      _r.addScaledVector(_f, 80);
      const p = this._project(_r, cam, W, H);
      if (p.front) {
        ctx.strokeStyle = v.type === 'BASTION' && k === 0 ? AMBER : 'rgba(95,232,255,.9)'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(p.x - 14, p.y); ctx.lineTo(p.x - 5, p.y); ctx.moveTo(p.x + 5, p.y); ctx.lineTo(p.x + 14, p.y); ctx.moveTo(p.x, p.y + 5); ctx.lineTo(p.x, p.y + 14); ctx.stroke();
      }
    }
    if (this.hit.t > 0) { ctx.strokeStyle = this.hit.kind === 'kill' ? '#ff4a3d' : '#fff'; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.arc(cx, cy, 18, 0, Math.PI * 2); ctx.stroke(); }
    ctx.restore();
  }

  _vehicleHud(ctx, st, W, H) {
    const { v, k } = st.seat;
    const D = v.def, W8 = VWEAPONS[D.seats[k].weapon], ws = v.wst[k];
    ctx.save();
    ctx.textBaseline = 'middle';
    const x = 18, y = H - 70, bw = 240;
    ctx.fillStyle = 'rgba(8,10,14,.62)'; ctx.fillRect(x - 6, y - 26, bw + 80, 78);
    ctx.font = 'bold 12px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#fff3dc'; ctx.textAlign = 'left';
    ctx.fillText(`${D.name.toUpperCase()} · ${D.seats[k].role === 'driver' ? 'DRIVER' : 'GUNNER'}${D.seats.length > 1 ? ` (${v.seats.filter((x) => x.occ).length}/${D.seats.length})` : ''}`, x, y - 14);
    const f = clamp(v.hp / D.hp, 0, 1);
    ctx.fillStyle = 'rgba(255,255,255,.08)'; ctx.fillRect(x, y, bw, 12);
    const burn = f < 0.3 && Math.sin(this.elapsed * 10) > 0;
    ctx.fillStyle = f < 0.3 ? (burn ? '#ff4a3d' : '#7a2018') : f < 0.6 ? AMBER : '#9fe08a';
    ctx.fillRect(x, y, bw * f, 12);
    ctx.font = 'bold 18px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#fff3dc';
    ctx.fillText(String(Math.ceil(v.hp)), x + bw + 10, y + 6);
    ctx.font = '9px ui-monospace, Menlo, monospace';
    if (D.boostTime) {
      ctx.fillStyle = 'rgba(255,255,255,.08)'; ctx.fillRect(x, y + 18, bw, 5);
      ctx.fillStyle = v.boosting ? '#9ff0ff' : '#5fe8ff'; ctx.fillRect(x, y + 18, bw * v.boost, 5);
      ctx.fillStyle = '#9a9384'; ctx.fillText('BOOST [SHIFT]', x, y + 32);
    }
    ctx.fillStyle = f < 0.3 ? '#ff4a3d' : '#9a9384';
    ctx.fillText(f < 0.3 ? 'CRITICAL — [X] BAIL OUT' : `${Math.round(v.speed || 0)} m/s · [X] EXIT`, x + (D.boostTime ? 110 : 0), y + 32);
    // weapon box
    const rx = W - 18 - 240, ry = H - 58;
    ctx.fillStyle = 'rgba(8,10,14,.6)'; ctx.fillRect(rx - 6, ry - 24, 252, 52);
    ctx.font = 'bold 11px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#fff3dc';
    ctx.fillText(W8.name.toUpperCase(), rx, ry - 12);
    ctx.font = '9px ui-monospace, Menlo, monospace';
    if (W8.heatPerShot) {
      ctx.fillStyle = 'rgba(255,255,255,.08)'; ctx.fillRect(rx, ry, 200, 10);
      ctx.fillStyle = ws.overheated ? '#ff4a3d' : ws.heat > 0.7 ? '#ff9a3d' : '#5fe8ff'; ctx.fillRect(rx, ry, 200 * ws.heat, 10);
      ctx.fillStyle = '#9a9384'; ctx.fillText(ws.overheated ? 'VENTING' : v.type === 'SKIMMER' ? 'BLASTER HEAT' : 'TURRET HEAT', rx, ry + 18);
    } else {
      const rdy = clamp(1 - ws.cd * W8.rate, 0, 1);
      ctx.fillStyle = 'rgba(255,255,255,.08)'; ctx.fillRect(rx, ry, 200, 10);
      ctx.fillStyle = rdy >= 1 ? '#9fe08a' : AMBER; ctx.fillRect(rx, ry, 200 * rdy, 10);
      ctx.fillStyle = rdy >= 1 ? '#9fe08a' : '#9a9384'; ctx.fillText(rdy >= 1 ? 'CANNON READY' : 'LOADING SHELL', rx, ry + 18);
    }
    if (D.cam && D.cam.zoom) { ctx.fillStyle = '#9a9384'; ctx.textAlign = 'right'; ctx.fillText('[RMB] ZOOM', rx + 240, ry + 18); }
    ctx.restore();
  }

  /** Big center capture bar while inside a zone: letter, fill, attacker/defender counts, state. */
  _captureBar(ctx, st, W, H) {
    const s = st.soldier;
    if (!s || s.alive === false || !st.world) return;
    let cp = null;
    for (const c of (st.world.controlPoints || [])) if (s.position.distanceTo(c.position) <= POINT_RADIUS) { cp = c; break; }
    if (!cp) return;
    const ps = (st.battle.points || []).find((p) => p.id === cp.id) || {};
    const mine = st.myTeam, other = mine === 'blue' ? 'red' : 'blue';
    const ally = mine === 'blue' ? ps.blueCount || 0 : ps.redCount || 0, enemy = mine === 'blue' ? ps.redCount || 0 : ps.blueCount || 0;
    const signed = (ps.progress || 0) * (mine === 'blue' ? 1 : -1);
    let label, col;
    if (ps.locked) { label = 'LOCKED'; col = '#9a9384'; }
    else if (st.battle.siege && !ps.active) { label = 'NOT AN OBJECTIVE YET'; col = '#9a9384'; }
    else if (ps.contested) { label = 'CONTESTED'; col = '#ff9a3d'; }
    else if (ps.owner === mine && signed >= 0.999) { label = 'SECURED'; col = TEAM_HEX[mine]; }
    else if (ps.owner === mine) { label = enemy ? 'LOSING' : 'RESTORING'; col = enemy ? '#ff5533' : TEAM_HEX[mine]; }
    else if (ps.owner === other) { label = ally ? 'NEUTRALIZING' : 'ENEMY POINT'; col = ally ? AMBER : TEAM_HEX[other]; }
    else { label = ally && !enemy ? 'CAPTURING' : enemy && !ally ? 'ENEMY CAPTURING' : 'NEUTRAL'; col = ally && !enemy ? AMBER : enemy ? TEAM_HEX[other] : NEUTRAL; }
    const cx = W / 2, y = H * 0.66, bw = Math.min(320, W * 0.5);
    ctx.save();
    ctx.textBaseline = 'middle';
    const pulse = ps.contested ? 0.55 + 0.45 * Math.sin(this.elapsed * 10) : 1;
    ctx.fillStyle = 'rgba(8,10,14,.6)'; ctx.fillRect(cx - bw / 2 - 40, y - 20, bw + 80, 48);
    // letter diamond
    const lx = cx - bw / 2 - 20;
    ctx.beginPath(); ctx.moveTo(lx, y - 14); ctx.lineTo(lx + 14, y); ctx.lineTo(lx, y + 14); ctx.lineTo(lx - 14, y); ctx.closePath();
    ctx.fillStyle = ps.owner ? (ps.owner === 'blue' ? 'rgba(68,204,255,.3)' : 'rgba(255,85,51,.3)') : 'rgba(138,132,120,.3)'; ctx.fill();
    ctx.strokeStyle = ps.owner ? TEAM_HEX[ps.owner] : NEUTRAL; ctx.lineWidth = 2; ctx.stroke();
    ctx.font = 'bold 15px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.fillText(cp.id, lx, y + 1);
    // bar: two-stage (center = neutral). Left half = enemy hold, right half = ours
    const bx = cx - bw / 2, by = y - 6;
    ctx.fillStyle = 'rgba(255,255,255,.07)'; ctx.fillRect(bx, by, bw, 12);
    const half = bw / 2;
    const fill = clamp(Math.abs(signed), 0, 1) * half;
    ctx.globalAlpha = pulse;
    ctx.fillStyle = signed >= 0 ? TEAM_HEX[mine] : TEAM_HEX[other];
    if (signed >= 0) ctx.fillRect(cx, by, fill, 12); else ctx.fillRect(cx - fill, by, fill, 12);
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#e9e2d4'; ctx.fillRect(cx - 1, by - 3, 2, 18);
    ctx.font = 'bold 12px ui-monospace, Menlo, monospace'; ctx.fillStyle = col; ctx.globalAlpha = pulse;
    ctx.fillText(`${label} · ${Math.round(Math.abs(signed) * 100)}%`, cx, y + 18);
    ctx.globalAlpha = 1;
    ctx.font = 'bold 12px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'left'; ctx.fillStyle = TEAM_HEX[mine]; ctx.fillText(`▲${ally}`, bx + bw + 8, y - 6);
    ctx.fillStyle = TEAM_HEX[other]; ctx.fillText(`▼${enemy}`, bx + bw + 8, y + 10);
    if (ally > 1 && !ps.contested && !ps.locked) { ctx.font = '9px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#c8bfae'; ctx.textAlign = 'center'; ctx.fillText(`x${Math.min(3, 1 + 0.5 * (ally - 1)).toFixed(1)} SPEED`, cx, y - 14); }
    ctx.restore();
  }

  _feed(st) {
    const feed = st.battle.killFeed || [];
    const now = performance.now();
    const items = [];
    for (const e of feed.slice(-8)) {
      if (!this._feedSeen.has(e)) this._feedSeen.set(e, now);
      const age = (now - this._feedSeen.get(e)) / 1000;
      if (age < 7) items.push(e);
    }
    if (this._feedSeen.size > 64) { // prune
      const keep = new Set(feed.slice(-16));
      for (const k of this._feedSeen.keys()) if (!keep.has(k)) this._feedSeen.delete(k);
    }
    const shown = items.slice(-5);
    const key = shown.map(e => this._feedSeen.get(e)).join(',');
    if (key === this._feedKey) return;
    this._feedKey = key;
    this.feedEl.replaceChildren(...shown.map(e => {
      const d = document.createElement('div');
      const kn = nameOf(e.killer), vn = nameOf(e.victim);
      const myName = st.soldier && st.soldier.name;
      if (myName && (kn === myName || vn === myName)) d.className = 'me';
      if (e.revive || e.weapon === 'REVIVE') {
        const k2 = document.createElement('span'); k2.textContent = String(kn).toUpperCase(); k2.style.color = TEAM_HEX[e.killerTeam] || '#ccc';
        const w2 = document.createElement('span'); w2.className = 'w'; w2.innerHTML = '<b style="color:#8dffb0">✚ REVIVED</b>';
        const v2 = document.createElement('span'); v2.textContent = String(vn).toUpperCase(); v2.style.color = TEAM_HEX[e.victimTeam] || '#ccc';
        d.classList.add('rv'); d.append(k2, w2, v2);
        return d;
      }
      const k = document.createElement('span'); k.textContent = String(kn).toUpperCase(); k.style.color = TEAM_HEX[e.killerTeam] || '#ccc';
      const w = document.createElement('span'); w.className = 'w';
      w.innerHTML = feedIcon(weaponIcon(e.weapon)) + esc(String(weaponShort(e.weapon) || '—').toUpperCase()) + (e.head ? ' · <b style="color:#ffd257">HEAD</b>' : '');
      const v = document.createElement('span'); v.textContent = String(vn).toUpperCase(); v.style.color = TEAM_HEX[e.victimTeam] || '#ccc';
      d.append(k, w, v);
      return d;
    }));
  }

  _messages(st) {
    for (const m of (st.battle.messages || []).slice(-4)) {
      if (!m || typeof m !== 'object' || this._msgSeen.has(m)) continue;
      this._msgSeen.add(m);
      this.message(m.text);
    }
  }

  _capture(st, all) {
    const s = st.soldier;
    let txt = '', col = '#e9e2d4';
    if (s && s.alive !== false && st.world) {
      for (const cp of (st.world.controlPoints || [])) {
        if (s.position.distanceTo(cp.position) > POINT_RADIUS) continue;
        let ally = 0, enemy = 0;
        for (const e of all) {
          if (e.s.alive === false) continue;
          if (e.s.position.distanceTo(cp.position) > POINT_RADIUS) continue;
          if (teamOf(e.s) === st.myTeam) ally++; else enemy++;
        }
        const ps = (st.battle.points || []).find(p => p.id === cp.id) || {};
        const signed = (ps.progress || 0) * (st.myTeam === 'blue' ? 1 : -1);
        const pct = Math.round(Math.abs(ps.progress || 0) * 100);
        if (enemy > 0 && ally > 0) { txt = `CONTESTED · ${cp.id}`; col = '#ff9a3d'; }
        else if (ps.owner === st.myTeam && signed >= 0.999) { txt = `${cp.id} SECURED`; col = TEAM_HEX[st.myTeam]; }
        else if (ps.owner && ps.owner !== st.myTeam && signed <= 0) { txt = `NEUTRALIZING ${cp.id} · ${pct}%`; col = AMBER; }
        else { txt = `CAPTURING ${cp.id} · ${Math.round(Math.max(0, signed) * 100)}%`; col = AMBER; }
        break;
      }
    }
    if (this.capEl.textContent !== txt) this.capEl.textContent = txt;
    this.capEl.style.color = col;
  }

  _scoreboard(st, all) {
    const rows = { blue: [], red: [] };
    for (const e of all) {
      const so = e.s; const t = teamOf(so);
      if (!rows[t]) continue;
      const bs = st.battle.stats && st.battle.stats.get ? st.battle.stats.get(so.id) : null;
      let k = bs ? bs.kills : so.kills, d = bs ? bs.deaths : so.deaths;
      if (e.me && st.stats) { k = st.stats.kills; d = st.stats.deaths; }
      rows[t].push({ name: so.name || so.id || 'SOLDIER', cls: so.classKey || '', k, d, me: !!e.me, human: !!e.human, dead: so.alive === false });
    }
    const t = st.battle.tickets || {};
    const table = (team) => {
      const r = rows[team].sort((a, b) => (b.human - a.human) || ((b.k || 0) - (a.k || 0)));
      return `<table><tr><th style="color:${TEAM_HEX[team]}">${team === 'blue' ? 'VANGUARD ACCORD' : 'HOLLOW THRONE'} · ${Math.max(0, Math.round(t[team] || 0))}</th><th>CLASS</th><th class="n">K</th><th class="n">D</th></tr>` +
        r.map(x => `<tr class="${x.me ? 'me' : ''}${x.human ? ' human' : ''}${x.dead ? ' dead' : ''}"><td>${esc(String(x.name).toUpperCase())}</td><td>${esc(x.cls)}</td><td class="n">${x.k ?? '–'}</td><td class="n">${x.d ?? '–'}</td></tr>`).join('') + '</table>';
    };
    const mine = st.myTeam || 'blue', other = mine === 'blue' ? 'red' : 'blue';
    const ping = st.online && st.ping != null ? ` · PING ${Math.round(st.ping)} ms${st.path ? ' · ' + esc(st.path) : ''}` : '';
    this.sbEl.innerHTML = `<h3>BATTLE ROSTER${ping}</h3><div class="cols">${table(mine)}${table(other)}</div>`;
  }

  dispose() {
    removeEventListener('resize', this._resize);
    this.root.remove();
    this.style.remove();
  }
}

// Tiny original weapon silhouettes for the kill feed (inline SVG, 34x12).
const ICONS = {
  rifle: '<rect x="2" y="5" width="22" height="3"/><rect x="24" y="5.5" width="8" height="1.6"/><rect x="9" y="8" width="3" height="3"/><rect x="2" y="4" width="6" height="5"/>',
  burst: '<rect x="2" y="4" width="20" height="5"/><rect x="22" y="5.5" width="10" height="1.6"/><rect x="10" y="2" width="6" height="2"/><rect x="8" y="9" width="3" height="3"/>',
  smg: '<rect x="6" y="4" width="16" height="4"/><rect x="22" y="5" width="6" height="1.6"/><rect x="12" y="8" width="2.5" height="4"/><rect x="2" y="5" width="4" height="1.5"/>',
  shotgun: '<rect x="2" y="4" width="18" height="5"/><rect x="20" y="4" width="12" height="1.8"/><rect x="20" y="6.6" width="12" height="1.8"/><rect x="14" y="9" width="6" height="2"/>',
  rotary: '<rect x="2" y="3" width="14" height="7"/><rect x="16" y="3.5" width="16" height="1.4"/><rect x="16" y="5.8" width="16" height="1.4"/><rect x="16" y="8.1" width="16" height="1.4"/>',
  charge: '<rect x="2" y="5" width="20" height="3"/><rect x="22" y="4" width="10" height="5"/><circle cx="14" cy="6.5" r="2.6"/><circle cx="19" cy="6.5" r="2.6"/>',
  rocket: '<rect x="4" y="3" width="26" height="6"/><rect x="0" y="2" width="4" height="8"/><rect x="12" y="9" width="3" height="3"/>',
  dmr: '<rect x="2" y="5" width="20" height="3"/><rect x="22" y="5.6" width="11" height="1.6"/><rect x="9" y="2" width="9" height="2.4"/><rect x="10" y="8" width="3" height="3"/>',
  sniper: '<rect x="2" y="5" width="16" height="3"/><rect x="18" y="5.6" width="15" height="1.4"/><rect x="7" y="1.5" width="11" height="3"/><rect x="2" y="4" width="4" height="6"/>',
  pistol: '<rect x="8" y="3" width="16" height="4"/><rect x="9" y="7" width="4" height="5"/>',
  grenade: '<circle cx="17" cy="7" r="4.5"/><rect x="15" y="0.5" width="4" height="2.5"/>',
  blade: '<path d="M2 9 Q16 -2 32 2 Q20 4 8 11 Z"/>',
  orbital: '<rect x="16" y="0" width="2.5" height="9"/><circle cx="17" cy="9.5" r="2.5"/><rect x="8" y="11" width="18" height="1"/>',
  cannon: '<rect x="2" y="6" width="14" height="5"/><rect x="16" y="7" width="16" height="2.6"/><rect x="5" y="3" width="8" height="3"/>',
  vehicle: '<path d="M2 9 L10 4 L30 5 L32 9 Z"/><circle cx="30" cy="7" r="1.5"/>',
  blast: '<path d="M17 0 L20 4 L26 2 L23 6 L30 7 L23 8 L26 12 L19 9 L17 12 L15 9 L8 12 L11 8 L4 7 L11 6 L8 2 L14 4 Z"/>',
  fall: '<rect x="15" y="0" width="3" height="8"/><path d="M11 7 L16.5 12 L22 7 Z"/>',
  plasma: '<rect x="2" y="4" width="16" height="5"/><circle cx="23" cy="6.5" r="3.5"/><circle cx="30" cy="6.5" r="2.2"/><rect x="8" y="9" width="3" height="3"/>',
  lmg: '<rect x="2" y="4" width="18" height="5"/><rect x="20" y="5.5" width="12" height="1.8"/><rect x="8" y="9" width="7" height="3"/>',
  rail: '<rect x="2" y="5" width="18" height="3"/><rect x="18" y="4" width="15" height="1.2"/><rect x="18" y="7.8" width="15" height="1.2"/><rect x="9" y="8" width="3" height="3"/>',
  ion: '<rect x="2" y="4" width="14" height="5"/><path d="M18 2 L24 6.5 L18 11 Z"/><circle cx="29" cy="6.5" r="3"/>',
  arc: '<rect x="2" y="5" width="16" height="3"/><path d="M18 6.5 L22 2 L24 9 L28 3 L30 11 L32 6.5"/>',
  mine: '<rect x="10" y="7" width="14" height="4"/><rect x="16" y="2" width="2" height="5"/>',
};
function feedIcon(k) { return `<svg width="34" height="12" viewBox="0 0 34 12" fill="currentColor" style="color:#e9e2d4">${ICONS[k] || ICONS.rifle}</svg>`; }

function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

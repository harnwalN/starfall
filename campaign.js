// campaign.js — shared UI + audio for STARFALL's single-player starfighter missions
// (CAMPAIGN: SEVERANCE and ACE GAUNTLET). DOM overlays only; the 3D HUD stays in hud.js.
// Everything here (names, story, sounds) is original to STARFALL.
import * as THREE from 'three';

const CSS = `
#cmp { position: fixed; inset: 0; pointer-events: none; z-index: 12; font-family: ui-monospace, Menlo, Consolas, monospace; color: #e9e2d4; }
#cmp .obj { position: absolute; left: 18px; top: 14px; max-width: min(430px, 44vw); background: rgba(6,8,12,.55); border-left: 2px solid #ffb347; padding: 8px 12px 9px; }
#cmp .obj .ph { font-size: 10px; letter-spacing: .3em; color: #ffb347; opacity: .85; }
#cmp .obj .tt { font-size: 15px; letter-spacing: .14em; color: #fff3dc; font-weight: 700; margin: 2px 0 3px; }
#cmp .obj .tx { font-size: 12px; color: #cfc6b4; line-height: 1.4; }
#cmp .obj .pg { margin-top: 6px; font-size: 11px; letter-spacing: .08em; color: #b5ad9e; line-height: 1.55; }
#cmp .obj .pg b { color: #fff3dc; font-weight: 700; }
#cmp .pips { display: flex; gap: 4px; margin: 4px 0 2px; flex-wrap: wrap; }
#cmp .pip { width: 16px; height: 7px; border: 1px solid #6b5a3c; }
#cmp .pip.ok { background: #5fe8ff; border-color: #5fe8ff; box-shadow: 0 0 6px rgba(95,232,255,.7); }
#cmp .pip.bad { background: #ff4a3d; border-color: #ff4a3d; box-shadow: 0 0 6px rgba(255,74,61,.7); }
#cmp .pip.live { border-color: #ffb347; animation: cmpBlink 1s steps(2) infinite; }
#cmp .timer { position: absolute; left: 50%; top: 52px; transform: translateX(-50%); font-size: 26px; font-weight: 800; letter-spacing: .18em; color: #ff7a4a; text-shadow: 0 0 12px rgba(255,90,40,.7); }
#cmp .timer small { display: block; font-size: 10px; letter-spacing: .32em; color: #ffb347; text-align: center; font-weight: 400; }
#cmp .timer.urgent { color: #ff3b2e; animation: cmpBlink .5s steps(2) infinite; }
#cmp .banner { position: absolute; left: 0; right: 0; top: 34%; text-align: center; opacity: 0; transition: opacity .35s; }
#cmp .banner.on { opacity: 1; }
#cmp .banner .bt { font-size: 34px; font-weight: 800; letter-spacing: .4em; color: #ffb347; text-shadow: 0 0 20px rgba(255,160,60,.6); }
#cmp .banner .bs { font-size: 13px; letter-spacing: .25em; color: #e9e2d4; margin-top: 6px; }
#cmp .radio { position: absolute; left: 50%; bottom: 74px; transform: translateX(-50%); width: min(620px, 80vw); display: flex; flex-direction: column; gap: 6px; align-items: center; }
#cmp .rmsg { background: rgba(6,10,16,.78); border: 1px solid rgba(95,232,255,.35); padding: 7px 12px; font-size: 13px; line-height: 1.4; max-width: 100%; animation: cmpIn .25s ease-out; }
#cmp .rmsg.enemy { border-color: rgba(255,90,60,.45); }
#cmp .rmsg .who { font-size: 10px; letter-spacing: .28em; color: #5fe8ff; display: block; margin-bottom: 1px; }
#cmp .rmsg.enemy .who { color: #ff7a52; }
#cmp .rmsg.out { opacity: 0; transition: opacity .6s; }
#cmp .mk { position: absolute; left: 0; top: 0; will-change: transform; text-align: center; white-space: nowrap; }
#cmp .mk .sh { width: 16px; height: 16px; margin: 0 auto; border: 2px solid currentColor; transform: rotate(45deg); box-shadow: 0 0 6px currentColor; }
#cmp .mk.box .sh { transform: none; }
#cmp .mk.ring .sh { border-radius: 50%; }
#cmp .mk .lb { font-size: 10px; letter-spacing: .14em; margin-top: 4px; text-shadow: 0 0 4px #000, 0 0 2px #000; }
#cmp .mk .br { width: 44px; height: 4px; margin: 3px auto 0; background: rgba(255,255,255,.15); }
#cmp .mk .br i { display: block; height: 100%; background: currentColor; }
#cmp .mk.edge .sh { width: 0; height: 0; border: 9px solid transparent; border-left: 16px solid currentColor; border-right: 0; transform: none; box-shadow: none; }
#cmp .card { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; pointer-events: auto; background: radial-gradient(ellipse at center, rgba(4,6,12,.72), rgba(0,0,0,.9)); }
#cmp .card .pn { width: min(640px, 92vw); max-height: 90vh; overflow: auto; border: 1px solid #3a3426; background: rgba(10,12,18,.9); padding: 22px 28px; box-shadow: 0 0 60px rgba(255,160,60,.1); }
#cmp .card .kk { font-size: 11px; letter-spacing: .35em; color: #ffb347; }
#cmp .card .hd { font-size: 28px; font-weight: 800; letter-spacing: .22em; color: #fff3dc; margin: 6px 0 4px; }
#cmp .card .hd.red { color: #ff5a3d; text-shadow: 0 0 16px rgba(255,80,50,.5); }
#cmp .card .sb { font-size: 12px; letter-spacing: .18em; color: #8a8478; margin-bottom: 12px; }
#cmp .card .bd { font-size: 13px; line-height: 1.6; color: #d6cdbb; }
#cmp .card .bd p { margin: 8px 0; }
#cmp .card .bd .q { color: #ff9a7a; font-style: italic; border-left: 2px solid #ff5a3d; padding-left: 10px; margin: 12px 0; }
#cmp .card .bd .ph { color: #ffb347; letter-spacing: .12em; font-weight: 700; }
#cmp .card table { width: 100%; border-collapse: collapse; font-size: 12px; margin: 10px 0; }
#cmp .card td, #cmp .card th { padding: 4px 6px; border-bottom: 1px solid #2a261e; text-align: left; }
#cmp .card th { color: #8a8478; font-weight: 400; letter-spacing: .15em; font-size: 10px; }
#cmp .card .grade { font-size: 64px; font-weight: 800; color: #ffb347; text-shadow: 0 0 22px rgba(255,160,60,.6); line-height: 1; }
#cmp .card .btns { margin-top: 18px; display: flex; gap: 10px; flex-wrap: wrap; }
#cmp .card button { font: inherit; font-size: 14px; font-weight: 700; letter-spacing: .3em; padding: 12px 26px; border: 0; cursor: pointer; background: #ffb347; color: #1a1208; }
#cmp .card button.alt { background: #2a241a; color: #e9e2d4; border: 1px solid #3a3426; }
#cmp .card .hint { font-size: 10px; color: #8a8478; letter-spacing: .2em; margin-top: 10px; }
#cmp .flash { position: absolute; inset: 0; background: #fff; opacity: 0; pointer-events: none; }
@keyframes cmpBlink { 50% { opacity: .35; } }
@keyframes cmpIn { from { transform: translateY(8px); opacity: 0; } to { transform: none; opacity: 1; } }
`;

const _p = new THREE.Vector3(), _d = new THREE.Vector3();

export class MissionUI {
  constructor() {
    if (!document.getElementById('cmpStyle')) {
      const st = document.createElement('style'); st.id = 'cmpStyle'; st.textContent = CSS; document.head.appendChild(st);
    }
    const root = this.root = document.createElement('div');
    root.id = 'cmp';
    root.innerHTML = `<div class="obj"><div class="ph"></div><div class="tt"></div><div class="tx"></div><div class="pg"></div></div>
      <div class="timer" style="display:none"></div><div class="marks"></div>
      <div class="banner"><div class="bt"></div><div class="bs"></div></div><div class="radio"></div><div class="flash"></div>`;
    document.body.appendChild(root);
    this.el = {
      ph: root.querySelector('.obj .ph'), tt: root.querySelector('.obj .tt'), tx: root.querySelector('.obj .tx'), pg: root.querySelector('.obj .pg'),
      timer: root.querySelector('.timer'), marks: root.querySelector('.marks'), banner: root.querySelector('.banner'),
      bt: root.querySelector('.banner .bt'), bs: root.querySelector('.banner .bs'), radio: root.querySelector('.radio'), flash: root.querySelector('.flash'),
    };
    this.pool = [];
    this.card = null;
    this._cardKey = null;
    this._bannerT = null;
    this._pg = '';
  }

  setObjective(phase, title, text) {
    this.el.ph.textContent = phase || '';
    this.el.tt.textContent = title || '';
    this.el.tx.textContent = text || '';
  }
  setProgress(html) { if (html !== this._pg) { this._pg = html; this.el.pg.innerHTML = html; } }
  setTimer(sec, label = '', urgent = false) {
    const t = this.el.timer;
    if (sec == null) { t.style.display = 'none'; return; }
    t.style.display = '';
    const s = Math.max(0, sec);
    const txt = `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}.${Math.floor((s % 1) * 10)}`;
    const html = `${txt}<small>${label}</small>`;
    if (t._h !== html) { t._h = html; t.innerHTML = html; }
    t.classList.toggle('urgent', !!urgent);
  }
  banner(title, sub = '', dur = 3) {
    this.el.bt.textContent = title; this.el.bs.textContent = sub;
    this.el.banner.classList.add('on');
    clearTimeout(this._bannerT);
    this._bannerT = setTimeout(() => this.el.banner.classList.remove('on'), dur * 1000);
  }
  flash(alpha = 0.8, ms = 600, color = '#fff') {
    const f = this.el.flash;
    f.style.transition = 'none'; f.style.background = color; f.style.opacity = String(alpha);
    requestAnimationFrame(() => { f.style.transition = `opacity ${ms}ms ease-out`; f.style.opacity = '0'; });
  }
  radio(who, text, enemy = false, dur = 6) {
    const m = document.createElement('div');
    m.className = 'rmsg' + (enemy ? ' enemy' : '');
    m.innerHTML = `<span class="who">${who}</span>${text}`;
    this.el.radio.appendChild(m);
    while (this.el.radio.children.length > 3) this.el.radio.firstChild.remove();
    setTimeout(() => { m.classList.add('out'); setTimeout(() => m.remove(), 700); }, dur * 1000);
  }

  // Card overlay: {kicker, title, red, sub, body(html), buttons:[{label, alt, onClick}], hint}
  showCard(o) {
    this.hideCard();
    const c = document.createElement('div');
    c.className = 'card';
    const pn = document.createElement('div'); pn.className = 'pn';
    pn.innerHTML = `<div class="kk">${o.kicker || ''}</div><div class="hd${o.red ? ' red' : ''}">${o.title || ''}</div>
      ${o.sub ? `<div class="sb">${o.sub}</div>` : ''}<div class="bd">${o.body || ''}</div><div class="btns"></div>
      <div class="hint">${o.hint || (o.buttons && o.buttons.length ? 'ENTER / SPACE — ' + o.buttons[0].label : '')}</div>`;
    const bx = pn.querySelector('.btns');
    const btns = o.buttons || [];
    let done = false;
    const fire = (b) => { if (done) return; done = true; this.hideCard(); b.onClick && b.onClick(); };
    for (const b of btns) {
      const el = document.createElement('button');
      el.textContent = b.label; if (b.alt) el.className = 'alt';
      el.onclick = (ev) => { ev.stopPropagation(); fire(b); };
      bx.appendChild(el);
    }
    c.appendChild(pn);
    this.root.appendChild(c);
    this.card = c;
    const openT = performance.now();
    this._cardKey = (e) => {
      if (performance.now() - openT < 350) return; // don't let a held key skip the card instantly
      if ((e.code === 'Enter' || e.code === 'Space' || e.code === 'NumpadEnter') && btns[0]) { e.preventDefault(); fire(btns[0]); }
    };
    addEventListener('keydown', this._cardKey);
    if (document.pointerLockElement) try { document.exitPointerLock(); } catch (_) {}
  }
  hideCard() {
    if (this.card) { this.card.remove(); this.card = null; }
    if (this._cardKey) { removeEventListener('keydown', this._cardKey); this._cardKey = null; }
  }
  get cardOpen() { return !!this.card; }

  // markers: [{pos:Vector3, label, color, kind:'diamond'|'box'|'ring', bar:0..1|null, sub}]
  markers(list, camera) {
    const W = innerWidth, H = innerHeight;
    camera.getWorldDirection(_d);
    let i = 0;
    for (const m of list) {
      let el = this.pool[i];
      if (!el) {
        el = document.createElement('div'); el.className = 'mk';
        el.innerHTML = '<div class="sh"></div><div class="lb"></div><div class="br"><i></i></div>';
        el._lb = el.querySelector('.lb'); el._br = el.querySelector('.br'); el._bi = el.querySelector('.br i'); el._sh = el.querySelector('.sh');
        this.el.marks.appendChild(el); this.pool.push(el);
      }
      i++;
      el.style.display = '';
      const behind = _p.copy(m.pos).sub(camera.position).dot(_d) <= 0;
      _p.copy(m.pos).project(camera);
      let nx = _p.x, ny = _p.y;
      if (behind) { nx = -nx; ny = -ny; }
      let x = (nx * 0.5 + 0.5) * W, y = (-ny * 0.5 + 0.5) * H;
      const margin = 34;
      const on = !behind && x > margin && x < W - margin && y > margin && y < H - margin;
      const cls = 'mk ' + (m.kind || 'diamond') + (on ? '' : ' edge');
      if (el.className !== cls) el.className = cls;
      el.style.color = m.color || '#ffb347';
      let rot = 0;
      if (!on) {
        // clamp to the screen edge along the direction from the centre
        let dx = x - W / 2, dy = y - H / 2;
        if (behind && Math.abs(dx) < 1 && Math.abs(dy) < 1) dy = 1;
        const k = Math.min((W / 2 - margin) / Math.max(Math.abs(dx), 1e-3), (H / 2 - margin) / Math.max(Math.abs(dy), 1e-3));
        x = W / 2 + dx * k; y = H / 2 + dy * k;
        rot = Math.atan2(dy, dx);
      }
      el._sh.style.transform = on ? '' : `rotate(${rot}rad)`;
      const lbl = (m.label || '') + (m.sub ? ' ' + m.sub : '');
      if (el._lbt !== lbl) { el._lbt = lbl; el._lb.textContent = lbl; }
      if (m.bar != null) { el._br.style.display = ''; el._bi.style.width = Math.round(Math.max(0, Math.min(1, m.bar)) * 100) + '%'; }
      else el._br.style.display = 'none';
      el.style.transform = `translate(${Math.round(x - 22)}px, ${Math.round(y - 10)}px)`;
      el.style.width = '44px';
      el.style.opacity = m.alpha != null ? m.alpha : 1;
    }
    for (; i < this.pool.length; i++) this.pool[i].style.display = 'none';
  }

  setVisible(v) { this.root.style.display = v ? '' : 'none'; }
  dispose() { this.hideCard(); clearTimeout(this._bannerT); this.root.remove(); }
}

// Mission-specific synthesized sounds, built on the shared Audio engine's primitives.
export class MissionAudio {
  constructor(audio) { this.a = audio; this._rumble = null; this._klaxonT = 0; }
  get ok() { return !!(this.a && this.a.ctx && !this.a.muted); }
  // squelch-click + short two-tone chirp before a radio line
  radioBlip(enemy = false) {
    if (!this.ok) return;
    const a = this.a;
    a._burst({ dur: 0.09, freq: 2400, type: 'bandpass', gain: 0.16, q: 2 });
    a._blip(enemy ? 620 : 1320, 0.06, 0.06, 'square', null, 0.03);
    a._blip(enemy ? 470 : 1760, 0.07, 0.05, 'square', null, 0.1);
  }
  alarm() {
    if (!this.ok) return;
    for (let i = 0; i < 3; i++) { this.a._blip(660, 0.22, 0.07, 'square', 520, i * 0.5); this.a._blip(880, 0.2, 0.05, 'square', 700, i * 0.5 + 0.24); }
  }
  shieldCollapse() {
    if (!this.ok) return;
    const a = this.a;
    a._blip(1800, 1.6, 0.12, 'sawtooth', 60);
    a._blip(900, 1.2, 0.08, 'triangle', 40, 0.1);
    a._burst({ dur: 2.4, freq: 4000, type: 'bandpass', gain: 0.5, q: 0.8, sweepTo: 120 });
    a._burst({ dur: 2.8, freq: 600, sweepTo: 40, gain: 0.7, attack: 0.05 });
  }
  pylonDown() { if (!this.ok) return; this.a._blip(240, 0.6, 0.18, 'sawtooth', 50); this.a._burst({ dur: 1.0, freq: 2600, type: 'bandpass', gain: 0.3, q: 1, sweepTo: 200 }); }
  chime(good = true) {
    if (!this.ok) return;
    (good ? [587, 880, 1175] : [700, 520, 390]).forEach((f, i) => this.a._blip(f, 0.24, 0.09, 'triangle', null, i * 0.09));
  }
  tick(urgent) { if (this.ok) this.a._blip(urgent ? 1500 : 1100, 0.05, urgent ? 0.07 : 0.04, 'square'); }
  bigBoom() { if (!this.ok) return; this.a._burst({ dur: 4.5, freq: 900, sweepTo: 25, gain: 1.0 }); this.a._blip(42, 4, 0.8, 'sine', 18); }
  // continuous low rumble (0..1); call each frame while the station is destabilizing
  rumble(level) {
    const a = this.a;
    if (!a || !a.ctx) return;
    if (!this._rumble) {
      const c = a.ctx;
      const n = a._noiseSrc(true);
      const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 120;
      const o = c.createOscillator(); o.type = 'sine'; o.frequency.value = 34;
      const g = c.createGain(); g.gain.value = 0;
      n.connect(f); f.connect(g); o.connect(g); g.connect(a.out);
      n.start(); o.start();
      this._rumble = { n, o, f, g };
    }
    const t = a.ctx.currentTime;
    this._rumble.g.gain.setTargetAtTime(a.muted ? 0 : 0.5 * Math.max(0, Math.min(1, level)), t, 0.2);
    this._rumble.f.frequency.setTargetAtTime(90 + 200 * level, t, 0.3);
  }
  dispose() {
    if (this._rumble) { try { this._rumble.g.gain.value = 0; this._rumble.n.stop(); this._rumble.o.stop(); } catch (_) {} this._rumble = null; }
  }
}

export function gradeFor(score) { return score >= 90 ? 'S' : score >= 75 ? 'A' : score >= 55 ? 'B' : 'C'; }
export function fmtTime(s) { s = Math.max(0, s || 0); return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}.${Math.floor((s % 1) * 10)}`; }

// Shared prof for friendly wingmen: decent but not player-replacing.
export const WINGMAN_PROF = {
  reaction: 0.35, pull: 0.9, aimErr: 1.6 * Math.PI / 180, gunRange: 900, gunCone: 5 * Math.PI / 180,
  burst: 1.3, burstCool: 0.7, rateMul: 1.0, enemyDmgMul: 1.2, aggression: 0.85,
  evade: true, jink: false, boostUse: 0.6, speedMul: 0.92,
};

// Was the shooter sitting on the victim's six (behind it, within ~45° of its tail, under 900 m)?
export function onSix(shooter, victim) {
  if (!shooter || !victim || !victim.quaternion) return false;
  const rel = _p.copy(shooter.position).sub(victim.position);
  const d = rel.length();
  if (d > 900 || d < 1) return false;
  const vf = _d.set(0, 0, -1).applyQuaternion(victim.quaternion);
  return rel.dot(vf) / d < -0.7;
}

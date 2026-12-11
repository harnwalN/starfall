// STARFALL: SKYFALL DUEL — HUD (original amber/cyan STARFALL instrument style): per-weapon crosshairs (rail charge ring,
// swarm lock box), hit markers, floating damage numbers, health / armor / aegis, fuel arc, dash pips, grapple
// cooldown, weapon slots + ammo, round pips + timer, power-up timers, rival health, off-screen rival arrow,
// damage-direction arcs, speed lines and centre announcements. One 2D canvas + a few DOM nodes.
import * as THREE from 'three';
import { DUEL_WEAPONS, WEAPON_SLOTS, SLOT_NAMES } from './duelweapons.js';
import { MOVE, hitboxOf } from './duelpilot.js';
import { rayCapsule, raySphere } from './duelweapons.js';
import { POWER_NAMES } from './duelrules.js';

const AMBER = '#ffb347', CYAN = '#5fe8ff', RED = '#ff4a3d', INK = '#e9e2d4', DIM = '#8a8478';
const ME = '#44ccff', RIVAL = '#ff5533';
const POWER_HEX = { over: '#ff6a3a', aegis: '#4fe3ff', haste: '#b6ff3a' };
const ITEM_HEX = { arc: '#7fe9ff', smg: '#b8ff6a', scatter: '#ff9a3c', disc: '#d88cff', swarm: '#ffd04a', rail: '#5cf2ff', helix: '#6affd8', coil: '#9fd0ff', vortex: '#b06cff', lobber: '#ff6a2a', flak: '#ffe08a' };
const _v = new THREE.Vector3(), _f = new THREE.Vector3();
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

export class DuelHUD {
  constructor() {
    const root = this.root = document.createElement('div');
    Object.assign(root.style, { position: 'fixed', inset: '0', pointerEvents: 'none', zIndex: 5, fontFamily: 'ui-monospace, Menlo, Consolas, monospace', color: INK });
    const c = this.canvas = document.createElement('canvas');
    Object.assign(c.style, { position: 'absolute', inset: '0', width: '100%', height: '100%' });
    root.appendChild(c);
    this.ctx = c.getContext('2d');
    this.style = document.createElement('style');
    this.style.textContent = `
      .dh-ann { position:absolute; left:0; right:0; top:24%; text-align:center; }
      .dh-ann .t { display:inline-block; font-size:40px; font-weight:800; letter-spacing:.32em; padding:8px 30px; text-shadow:0 0 18px rgba(0,0,0,.8);
        background:linear-gradient(90deg, transparent, rgba(8,10,14,.72) 18%, rgba(8,10,14,.72) 82%, transparent); animation: dhpop 2.2s ease-out forwards; }
      .dh-ann .s { font-size:14px; letter-spacing:.2em; color:#e9e2d4; margin-top:6px; animation: dhpop 2.2s ease-out forwards; text-shadow:0 0 8px #000; }
      .dh-ann.big .t { font-size:72px; }
      @keyframes dhpop { 0%{opacity:0; transform:scale(1.5)} 10%{opacity:1; transform:none} 78%{opacity:1} 100%{opacity:0} }
      .dh-feed { position:absolute; right:14px; top:96px; text-align:right; font-size:12px; letter-spacing:.08em; }
      .dh-feed div { background:rgba(8,10,14,.6); padding:3px 9px; margin-bottom:3px; border-right:2px solid ${AMBER}; animation: dhfade 5s ease-out forwards; }
      @keyframes dhfade { 0%{opacity:0} 6%{opacity:1} 80%{opacity:1} 100%{opacity:0} }
      .dh-hint { position:absolute; left:50%; bottom:118px; transform:translateX(-50%); font-size:11px; color:#c8bfae; background:rgba(8,10,14,.62); border:1px solid #3a3426;
        padding:7px 12px; letter-spacing:.05em; line-height:1.75; text-align:center; transition:opacity 1.5s; max-width:calc(100vw - 32px); box-sizing:border-box; }
      .dh-hint kbd { border:1px solid #5a4c34; padding:0 4px; border-radius:3px; color:#fff3dc; background:#15120d; }
    `;
    document.head.appendChild(this.style);
    this.annEl = document.createElement('div'); this.annEl.className = 'dh-ann'; root.appendChild(this.annEl);
    this.feedEl = document.createElement('div'); this.feedEl.className = 'dh-feed'; root.appendChild(this.feedEl);
    this.hintEl = document.createElement('div'); this.hintEl.className = 'dh-hint';
    this.hintEl.innerHTML = `<kbd>WASD</kbd> move · <kbd>Shift</kbd> sprint / air-dash · double-tap a direction: dash · <kbd>Ctrl</kbd>/<kbd>C</kbd> slide<br>
      <kbd>Space</kbd> jump · hold: <b>JETPACK</b> · at a wall: kick off · <kbd>E</kbd> grapple · <kbd>1</kbd>–<kbd>6</kbd> weapon groups (again: next in group) · wheel · <kbd>Q</kbd> last weapon<br>
      Glowing <b>updraft columns</b> lift you between tiers · railings stop accidental falls · only the striped <b>hazard gaps</b> open onto the clouds`;
    root.appendChild(this.hintEl);
    setTimeout(() => { this.hintEl.style.opacity = '0'; }, 14000);
    document.body.appendChild(root);
    this.hit = { t: 9, kind: 'hit' };
    this.nums = [];
    this.hurtArcs = [];
    this.flash = 0; this.flashCol = RED;
    this._annT = 0;
    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
    this.resize();
  }
  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.dpr = dpr; this.W = innerWidth; this.H = innerHeight;
    this.canvas.width = Math.round(innerWidth * dpr); this.canvas.height = Math.round(innerHeight * dpr);
  }
  setVisible(b) { this.root.style.display = b ? '' : 'none'; }
  hitmarker(kind) { this.hit = { t: 0, kind }; }
  damageNumber(pos, dmg, head) { this.nums.push({ p: new THREE.Vector3(pos[0], pos[1], pos[2]), d: Math.round(dmg), head, t: 0, ox: (Math.random() - 0.5) * 30 }); if (this.nums.length > 24) this.nums.shift(); }
  hurt(fromPos, dmg, aegis) { if (fromPos) this.hurtArcs.push({ p: fromPos.clone ? fromPos.clone() : new THREE.Vector3(fromPos[0], fromPos[1], fromPos[2]), t: 0 }); this.flash = Math.min(1, this.flash + 0.2 + dmg / 80); this.flashCol = aegis ? CYAN : RED; }
  announce(text, sub = '', color = AMBER, big = false) {
    this.annEl.className = 'dh-ann' + (big ? ' big' : '');
    this.annEl.replaceChildren();
    const t = document.createElement('div'); t.className = 't'; t.textContent = text; t.style.color = color;
    this.annEl.appendChild(t);
    if (sub) { const s = document.createElement('div'); s.className = 's'; s.textContent = sub; this.annEl.appendChild(s); }
  }
  feed(text, color = AMBER) {
    const d = document.createElement('div'); d.textContent = text; d.style.borderRightColor = color;
    this.feedEl.appendChild(d);
    while (this.feedEl.children.length > 5) this.feedEl.firstChild.remove();
    setTimeout(() => d.remove(), 5200);
  }

  /** S: { pilot, arsenal, rival, rivalVisible, camera, rules, names:[me, rival], controller, dt, online, ping, path, homing } */
  update(S) {
    const ctx = this.ctx, dpr = this.dpr, W = this.W, H = this.H, dt = S.dt || 0.016;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const P = S.pilot, A = S.arsenal, R = S.rules, cam = S.camera;
    const cx = W / 2, cy = H / 2;
    // ---- speed lines
    const sp = P.velocity ? P.velocity.length() : 0;
    if (sp > 15 && P.alive) {
      const k = clamp((sp - 15) / 15, 0, 1);
      ctx.strokeStyle = `rgba(255,240,220,${0.18 * k})`; ctx.lineWidth = 1.5;
      const n = 26, t = performance.now() / 1000;
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + Math.sin(i * 12.9898 + Math.floor(t * 12)) * 0.2;
        const r0 = Math.max(W, H) * (0.36 + 0.08 * Math.sin(i * 7.1 + t * 9)), r1 = Math.max(W, H) * 0.75;
        ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0); ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      }
      ctx.stroke();
    }
    // ---- damage flash / low health vignette
    this.flash = Math.max(0, this.flash - dt * 2.2);
    const low = P.alive && P.hp < 45 ? (1 - P.hp / 45) * (0.55 + 0.25 * Math.sin(performance.now() / 160)) : 0;
    const vig = Math.max(this.flash, low);
    if (vig > 0.01) {
      const g = ctx.createRadialGradient(cx, cy, Math.min(W, H) * 0.3, cx, cy, Math.max(W, H) * 0.7);
      g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, (this.flash >= low ? this.flashCol : RED) + Math.round(clamp(vig, 0, 1) * 150).toString(16).padStart(2, '0'));
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    }
    if (P.alive && R && R.phase !== 'over') this._crosshair(ctx, cx, cy, P, A, S);
    // ---- hit marker
    this.hit.t += dt;
    if (this.hit.t < 0.22) {
      const a = 1 - this.hit.t / 0.22, k = this.hit.kind;
      ctx.strokeStyle = k === 'kill' ? `rgba(255,74,61,${a})` : k === 'head' ? `rgba(255,220,90,${a})` : `rgba(255,255,255,${a})`;
      ctx.lineWidth = k === 'hit' ? 2 : 3;
      const r0 = 7, r1 = k === 'hit' ? 14 : 18;
      ctx.beginPath();
      for (const [sx, sy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) { ctx.moveTo(cx + sx * r0, cy + sy * r0); ctx.lineTo(cx + sx * r1, cy + sy * r1); }
      ctx.stroke();
    }
    // ---- damage numbers
    for (let i = this.nums.length - 1; i >= 0; i--) {
      const n = this.nums[i]; n.t += dt;
      if (n.t > 0.9) { this.nums.splice(i, 1); continue; }
      const s = this._project(n.p, cam);
      if (!s) continue;
      const a = 1 - n.t / 0.9;
      ctx.font = `bold ${n.head ? 20 : 16}px ui-monospace, Menlo, monospace`; ctx.textAlign = 'center';
      ctx.fillStyle = n.head ? `rgba(255,220,90,${a})` : `rgba(255,255,255,${a})`;
      ctx.strokeStyle = `rgba(0,0,0,${a * 0.8})`; ctx.lineWidth = 3;
      const x = s.x + n.ox * n.t, y = s.y - 30 - n.t * 50;
      ctx.strokeText(String(n.d), x, y); ctx.fillText(String(n.d), x, y);
    }
    // ---- damage direction arcs
    for (let i = this.hurtArcs.length - 1; i >= 0; i--) {
      const h = this.hurtArcs[i]; h.t += dt;
      if (h.t > 1.1) { this.hurtArcs.splice(i, 1); continue; }
      cam.getWorldDirection(_f); _f.y = 0; _f.normalize();
      _v.copy(h.p).sub(P.position); _v.y = 0; _v.normalize();
      const ang = Math.atan2(_f.x * _v.z - _f.z * _v.x, _f.x * _v.x + _f.z * _v.z);
      const a = (1 - h.t / 1.1) * 0.85;
      ctx.strokeStyle = `rgba(255,60,40,${a})`; ctx.lineWidth = 6;
      ctx.beginPath(); ctx.arc(cx, cy, 110, ang - Math.PI / 2 - 0.3, ang - Math.PI / 2 + 0.3); ctx.stroke();
    }
    // ---- rival(s): health bar when visible, off-screen arrow; teammates marked through walls
    if (R && R.phase !== 'over') {
      if (S.rivals) for (const r of S.rivals) this._marker(ctx, S, W, H, cam, r.pilot, r.name, r.color || RIVAL, r.visible, r.ally);
      else if (S.rival) this._marker(ctx, S, W, H, cam, S.rival, S.names[1] || 'RIVAL', RIVAL, S.rivalVisible, false);
    }
    this._vitals(ctx, P, W, H);
    this._weapons(ctx, A, W, H);
    if (R) { if (S.brawl) this._brawlTop(ctx, R, S, W); else this._round(ctx, R, S, W, H); }
    if (S.respawnIn != null || S.spectating || S.specNote) {
      ctx.textAlign = 'center'; ctx.font = 'bold 15px ui-monospace, Menlo, monospace'; ctx.fillStyle = AMBER;
      let y = H * 0.68;
      if (S.respawnIn != null && S.respawnIn > 0) { ctx.fillText(`RESPAWN IN ${S.respawnIn.toFixed(1)}`, W / 2, y); y += 20; }
      ctx.font = '12px ui-monospace, Menlo, monospace'; ctx.fillStyle = INK;
      if (S.spectating) { ctx.fillText(`SPECTATING ${String(S.spectating).toUpperCase()} · SPACE: NEXT PILOT`, W / 2, y); y += 16; }
      if (S.specNote) { ctx.fillStyle = DIM; ctx.fillText(S.specNote, W / 2, y); }
    }
    if (S.scoreboard) this._scoreboard(ctx, S, W, H);
    if (S.online) {
      ctx.font = '11px ui-monospace, Menlo, monospace'; ctx.textAlign = 'right'; ctx.fillStyle = DIM;
      ctx.fillText(`PING ${S.ping == null ? '—' : S.ping + ' ms'}${S.path ? ' · ' + S.path : ''}`, W - 14, H - 10);
    }
  }

  _project(p, cam) {
    _v.copy(p).project(cam);
    if (_v.z > 1 || _v.z < -1) return null;
    return { x: (_v.x * 0.5 + 0.5) * this.W, y: (-_v.y * 0.5 + 0.5) * this.H };
  }

  _onTarget(S) {
    const cam = S.camera; if (!cam) return false;
    const foes = S.rivals ? S.rivals.filter((r) => !r.ally && r.visible).map((r) => r.pilot) : (S.rival && S.rivalVisible ? [S.rival] : []);
    let o = cam.position; if (S.aimO && S.aimD) { o = S.aimO; _f.copy(S.aimD); } else cam.getWorldDirection(_f);
    for (const T of foes) {
      if (!T || T.alive === false) continue;
      const h = T.hitbox ? T.hitbox({}) : hitboxOf(T.position, false, {});
      if (rayCapsule(o.x, o.y, o.z, _f.x, _f.y, _f.z, h.ax, h.ay, h.az, h.bx, h.by, h.bz, h.r, 400) < Infinity) return true;
      if (raySphere(o.x, o.y, o.z, _f.x, _f.y, _f.z, h.hx, h.hy, h.hz, h.hr, 400) < Infinity) return true;
    }
    return false;
  }

  _crosshair(ctx, cx, cy, P, A, S) {
    const W = DUEL_WEAPONS[A.cur];
    const air = !P.grounded;
    const spread = (W.spread || 0) * (air ? (W.airSpread || 1) : 1);
    const fovK = (this.H / 2) / Math.tan((S.camera.fov * Math.PI / 180) / 2);
    const rs = Math.max(4, Math.tan(spread * 1.6) * fovK);
    // crosshair turns red while the centre ray is on a visible enemy's body
    const onT = this._onTarget(S);
    const ink = onT ? 'rgba(255,70,60,1)' : 'rgba(255,255,255,0.95)';
    ctx.strokeStyle = ink; ctx.fillStyle = ink; ctx.lineWidth = 1.5;
    // crisp 1 px dark outline instead of a soft blur, so thin lines stay sharp on bright backgrounds
    ctx.shadowColor = 'rgba(0,0,0,.95)'; ctx.shadowBlur = 0; ctx.shadowOffsetX = 1; ctx.shadowOffsetY = 1;
    const col = ITEM_HEX[A.cur];
    ctx.beginPath();
    switch (A.cur) {
      case 'arc':
        ctx.arc(cx, cy, 1.6, 0, Math.PI * 2); ctx.fill(); ctx.beginPath();
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { ctx.moveTo(cx + dx * 6, cy + dy * 6); ctx.lineTo(cx + dx * 12, cy + dy * 12); }
        ctx.stroke(); break;
      case 'smg':
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { ctx.moveTo(cx + dx * (rs + 2), cy + dy * (rs + 2)); ctx.lineTo(cx + dx * (rs + 10), cy + dy * (rs + 10)); }
        ctx.stroke(); ctx.beginPath(); ctx.arc(cx, cy, 1.4, 0, Math.PI * 2); ctx.fill(); break;
      case 'scatter':
        ctx.arc(cx, cy, rs, 0, Math.PI * 2); ctx.stroke(); ctx.beginPath(); ctx.arc(cx, cy, 2, 0, Math.PI * 2); ctx.fill(); break;
      case 'disc':
        ctx.moveTo(cx - 14, cy - 8); ctx.lineTo(cx - 18, cy - 8); ctx.lineTo(cx - 18, cy + 8); ctx.lineTo(cx - 14, cy + 8);
        ctx.moveTo(cx + 14, cy - 8); ctx.lineTo(cx + 18, cy - 8); ctx.lineTo(cx + 18, cy + 8); ctx.lineTo(cx + 14, cy + 8);
        ctx.stroke(); ctx.beginPath(); ctx.arc(cx, cy, 2, 0, Math.PI * 2); ctx.fill(); break;
      case 'swarm':
        ctx.moveTo(cx, cy - 12); ctx.lineTo(cx + 12, cy); ctx.lineTo(cx, cy + 12); ctx.lineTo(cx - 12, cy); ctx.closePath(); ctx.stroke();
        ctx.beginPath(); ctx.arc(cx, cy, 1.6, 0, Math.PI * 2); ctx.fill();
        // homing cone + lock box on the rival
        if (S.homing) {
          const s = this._project(_v.set(S.homing.position.x, S.homing.position.y + 1, S.homing.position.z), S.camera);
          if (s) { ctx.strokeStyle = col; ctx.lineWidth = 2; const b = 22; ctx.strokeRect(s.x - b, s.y - b, b * 2, b * 2); ctx.font = 'bold 10px ui-monospace, Menlo, monospace'; ctx.fillStyle = col; ctx.textAlign = 'center'; ctx.fillText('LOCK', s.x, s.y - b - 4); }
        }
        break;
      case 'helix': {
        // twin arcs; the outer ring fills as the beam ramps on a target
        const rp = A.firing && P._helix ? (P._helix.ramp || 0) : 0;
        ctx.arc(cx, cy, 1.6, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(cx, cy, 14, -0.9, 0.9); ctx.stroke();
        ctx.beginPath(); ctx.arc(cx, cy, 14, Math.PI - 0.9, Math.PI + 0.9); ctx.stroke();
        if (rp > 0) { ctx.beginPath(); ctx.strokeStyle = col; ctx.lineWidth = 3; ctx.arc(cx, cy, 19, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * rp); ctx.stroke(); }
        break;
      }
      case 'coil': {
        // lightning glyph + lock bracket on the chain target
        ctx.moveTo(cx - 3, cy - 12); ctx.lineTo(cx + 2, cy - 2); ctx.lineTo(cx - 2, cy + 1); ctx.lineTo(cx + 3, cy + 12); ctx.stroke();
        ctx.beginPath(); ctx.arc(cx, cy, 22, 0, Math.PI * 2); ctx.strokeStyle = 'rgba(255,255,255,.25)'; ctx.lineWidth = 1; ctx.stroke();
        if (S.chainLock) {
          const s = this._project(_v.set(S.chainLock.position.x, S.chainLock.position.y + 1.1, S.chainLock.position.z), S.camera);
          if (s) { ctx.strokeStyle = col; ctx.lineWidth = 2; const b = 16; ctx.beginPath(); for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { ctx.moveTo(s.x + sx * b, s.y + sy * (b - 6)); ctx.lineTo(s.x + sx * b, s.y + sy * b); ctx.lineTo(s.x + sx * (b - 6), s.y + sy * b); } ctx.stroke(); }
        }
        break;
      }
      case 'vortex':
        ctx.arc(cx, cy, 2, 0, Math.PI * 2); ctx.fill();
        for (let k = 0; k < 3; k++) { const a0 = k * Math.PI * 2 / 3 + performance.now() / 400; ctx.beginPath(); ctx.arc(cx, cy, 15, a0, a0 + 1.2); ctx.stroke(); }
        break;
      case 'lobber': {
        // arc ladder: drop marks below the centre for lobbing at range
        ctx.arc(cx, cy, 1.8, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.moveTo(cx - 12, cy); ctx.lineTo(cx - 5, cy); ctx.moveTo(cx + 5, cy); ctx.lineTo(cx + 12, cy); ctx.stroke();
        ctx.lineWidth = 1.5;
        for (let i = 1; i <= 3; i++) { const y = cy + i * 9, w = 8 - i * 1.5; ctx.beginPath(); ctx.moveTo(cx - w, y); ctx.lineTo(cx + w, y); ctx.stroke(); }
        break;
      }
      case 'flak':
        // proximity ring with four ticks
        ctx.arc(cx, cy, 16, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath();
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { ctx.moveTo(cx + dx * 9, cy + dy * 9); ctx.lineTo(cx + dx * 14, cy + dy * 14); }
        ctx.stroke(); ctx.beginPath(); ctx.arc(cx, cy, 1.5, 0, Math.PI * 2); ctx.fill();
        break;
      case 'rail': {
        ctx.arc(cx, cy, 1.5, 0, Math.PI * 2); ctx.fill();
        const ch = A.charge || 0;
        ctx.beginPath(); ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 3; ctx.arc(cx, cy, 20, 0, Math.PI * 2); ctx.stroke();
        if (ch > 0) {
          ctx.beginPath(); ctx.strokeStyle = ch >= 1 ? '#ffffff' : col; ctx.lineWidth = ch >= 1 ? 4 : 3;
          ctx.arc(cx, cy, 20, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * ch); ctx.stroke();
          if (ch >= 1) { ctx.font = 'bold 10px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.fillText('FULL', cx, cy + 36); }
        }
        if (A.cd > 0) { ctx.beginPath(); ctx.strokeStyle = 'rgba(255,120,90,.8)'; ctx.lineWidth = 2; ctx.arc(cx, cy, 26, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (A.cd * W.rate)); ctx.stroke(); }
        break;
      }
    }
    ctx.shadowBlur = 0; ctx.shadowOffsetX = 0; ctx.shadowOffsetY = 0;
    // fuel arc (left), grapple cooldown (right), dash pips (below)
    const fuel = P.fuel / MOVE.FUEL;
    ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.beginPath(); ctx.arc(cx, cy, 44, Math.PI * 0.68, Math.PI * 1.32); ctx.stroke();
    ctx.strokeStyle = fuel < 0.2 ? RED : P.jetting ? '#ffd08a' : AMBER;
    ctx.beginPath(); ctx.arc(cx, cy, 44, Math.PI * 1.32 - Math.PI * 0.64 * fuel, Math.PI * 1.32); ctx.stroke();
    if (P.lift) { ctx.font = 'bold 10px ui-monospace, Menlo, monospace'; ctx.textAlign = 'center'; ctx.fillStyle = '#8fe6ff'; ctx.fillText('UPDRAFT', cx, cy + 72); }
    if (P.reserve === false && !P.grounded) { ctx.font = 'bold 9px ui-monospace, Menlo, monospace'; ctx.textAlign = 'right'; ctx.fillStyle = RED; ctx.fillText('RESERVE', cx - 50, cy + 34); }
    const gcd = P.grapple ? 1 : P.grappleCd / MOVE.GRAPPLE_CD;
    ctx.strokeStyle = 'rgba(255,255,255,0.14)'; ctx.beginPath(); ctx.arc(cx, cy, 44, -Math.PI * 0.32, Math.PI * 0.32); ctx.stroke();
    ctx.strokeStyle = P.grapple ? '#bff4ff' : gcd <= 0 ? CYAN : 'rgba(95,232,255,.45)';
    ctx.beginPath(); ctx.arc(cx, cy, 44, -Math.PI * 0.32, -Math.PI * 0.32 + Math.PI * 0.64 * (1 - Math.min(1, gcd))); ctx.stroke();
    ctx.font = 'bold 9px ui-monospace, Menlo, monospace'; ctx.textAlign = 'left'; ctx.fillStyle = gcd <= 0 ? CYAN : DIM;
    ctx.fillText('E', cx + 50, cy + 3);
    for (let i = 0; i < MOVE.DASH_CHARGES; i++) {
      const x = cx - 7 + i * 14, y = cy + 52, full = i < P.dashCharges;
      ctx.beginPath(); ctx.moveTo(x, y - 4); ctx.lineTo(x + 4, y); ctx.lineTo(x, y + 4); ctx.lineTo(x - 4, y); ctx.closePath();
      if (full) { ctx.fillStyle = INK; ctx.fill(); }
      else {
        ctx.strokeStyle = DIM; ctx.lineWidth = 1; ctx.stroke();
        if (i === P.dashCharges) { const k = 1 - P.dashRecharge / MOVE.DASH_RECHARGE; ctx.fillStyle = 'rgba(233,226,212,.5)'; ctx.fillRect(x - 4, y + 6, 8 * k, 2); }
      }
    }
  }

  _marker(ctx, S, W, H, cam, T, name, COL, visible, ally) {
    if (!T || T.alive === false) return;
    _v.set(T.position.x, T.position.y + 2.1, T.position.z);
    const p = _v.clone().project(cam);
    cam.getWorldDirection(_f);
    const ahead = _f.dot(_v.clone().sub(cam.position)) > 0;
    const on = ahead && Math.abs(p.x) < 0.95 && Math.abs(p.y) < 0.92;
    if (on && visible) {
      const x = (p.x * 0.5 + 0.5) * W, y = (-p.y * 0.5 + 0.5) * H;
      const w = 54, hp = clamp(T.hp / MOVE.HP, 0, 1), ar = clamp((T.armor || 0) / MOVE.ARMOR_MAX, 0, 1);
      ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fillRect(x - w / 2 - 1, y - 9, w + 2, 8);
      ctx.fillStyle = COL; ctx.fillRect(x - w / 2, y - 8, w * hp, 4);
      if (ar > 0) { ctx.fillStyle = '#5aa8ff'; ctx.fillRect(x - w / 2, y - 3.5, w * ar, 2); }
      if (T.aegis > 0) { ctx.strokeStyle = POWER_HEX.aegis; ctx.lineWidth = 1; ctx.strokeRect(x - w / 2 - 2, y - 10, w + 4, 10); }
      ctx.font = '10px ui-monospace, Menlo, monospace'; ctx.textAlign = 'center'; ctx.fillStyle = COL;
      ctx.fillText((ally ? '◆ ' : '') + String(name || 'RIVAL').toUpperCase(), x, y - 13);
      if (ally) {
        // teammate silhouette marker (drawn over walls): a bracket around the body
        const fy = _v.set(T.position.x, T.position.y, T.position.z).project(cam);
        const by = (-fy.y * 0.5 + 0.5) * H, hh = Math.max(10, by - y), hw = hh * 0.32;
        ctx.strokeStyle = COL; ctx.globalAlpha = 0.75; ctx.lineWidth = 1.5;
        ctx.strokeRect(x - hw, y + 2, hw * 2, hh - 2); ctx.globalAlpha = 1;
      }
      return;
    }
    if (ally) return; // no off-screen arrows for teammates
    if (on) {
      // occluded but on screen: small diamond marker
      const x = (p.x * 0.5 + 0.5) * W, y = (-p.y * 0.5 + 0.5) * H;
      ctx.strokeStyle = COL; ctx.globalAlpha = 0.55; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(x, y - 6); ctx.lineTo(x + 6, y); ctx.lineTo(x, y + 6); ctx.lineTo(x - 6, y); ctx.closePath(); ctx.stroke();
      ctx.globalAlpha = 1;
      return;
    }
    // off screen: arrow on an ellipse around the centre
    let ax = p.x, ay = p.y;
    if (!ahead) { ax = -ax; ay = -ay; if (Math.abs(ax) < 1e-3 && Math.abs(ay) < 1e-3) ay = -1; }
    const ang = Math.atan2(-ay, ax);
    const rx = W * 0.42, ry = H * 0.4;
    const x = W / 2 + Math.cos(ang) * rx, y = H / 2 + Math.sin(ang) * ry;
    ctx.save(); ctx.translate(x, y); ctx.rotate(ang);
    ctx.fillStyle = COL; ctx.globalAlpha = visible ? 1 : 0.55;
    ctx.beginPath(); ctx.moveTo(14, 0); ctx.lineTo(-6, -9); ctx.lineTo(-2, 0); ctx.lineTo(-6, 9); ctx.closePath(); ctx.fill();
    ctx.restore();
    ctx.globalAlpha = 1;
    const d = S.pilot.position.distanceTo(T.position);
    ctx.font = '10px ui-monospace, Menlo, monospace'; ctx.textAlign = 'center'; ctx.fillStyle = 'rgba(255,140,110,.85)';
    ctx.fillText(Math.round(d) + 'm', x - Math.cos(ang) * 22, y - Math.sin(ang) * 22 + 3);
  }

  _vitals(ctx, P, W, H) {
    const x = 22, y = H - 34, w = 250;
    // power-up timers
    let py = y - 64;
    const pw = [];
    if (P.overT > 0) pw.push(['OVERCHARGE', P.overT / MOVE.OVER_T, POWER_HEX.over, Math.ceil(P.overT) + 's']);
    if (P.hasteT > 0) pw.push(['HASTE', P.hasteT / MOVE.HASTE_T, POWER_HEX.haste, Math.ceil(P.hasteT) + 's']);
    if (P.aegis > 0) pw.push(['AEGIS', P.aegis / MOVE.AEGIS, POWER_HEX.aegis, Math.ceil(P.aegis)]);
    ctx.font = 'bold 11px ui-monospace, Menlo, monospace'; ctx.textAlign = 'left';
    for (const [n, k, c, txt] of pw) {
      ctx.fillStyle = c; ctx.fillText(`${n} ${txt}`, x, py);
      ctx.fillStyle = 'rgba(255,255,255,.12)'; ctx.fillRect(x, py + 4, 140, 3); ctx.fillStyle = c; ctx.fillRect(x, py + 4, 140 * clamp(k, 0, 1), 3);
      py -= 22;
    }
    // armor
    const ar = clamp(P.armor / MOVE.ARMOR_MAX, 0, 1);
    ctx.fillStyle = 'rgba(8,10,14,.55)'; ctx.fillRect(x - 6, y - 38, w + 70, 50);
    ctx.fillStyle = 'rgba(255,255,255,.1)'; ctx.fillRect(x, y - 22, w, 6);
    ctx.fillStyle = '#5aa8ff'; ctx.fillRect(x, y - 22, w * ar, 6);
    // health (150 max; tick at the regen cap)
    const hp = clamp(P.hp / MOVE.HP, 0, 1);
    ctx.fillStyle = 'rgba(255,255,255,.1)'; ctx.fillRect(x, y - 12, w, 14);
    ctx.fillStyle = P.hp < 45 ? RED : P.hp < 100 ? AMBER : '#e9e2d4'; ctx.fillRect(x, y - 12, w * hp, 14);
    ctx.fillStyle = 'rgba(0,0,0,.6)'; ctx.fillRect(x + w * (MOVE.REGEN_CAP / MOVE.HP), y - 12, 2, 14);
    if (P.aegis > 0) { ctx.strokeStyle = POWER_HEX.aegis; ctx.lineWidth = 2; ctx.strokeRect(x - 2, y - 14, w + 4, 18); }
    ctx.font = 'bold 20px ui-monospace, Menlo, monospace'; ctx.fillStyle = INK; ctx.textAlign = 'left';
    ctx.fillText(String(Math.ceil(P.hp)), x + w + 10, y + 2);
    ctx.font = '10px ui-monospace, Menlo, monospace'; ctx.fillStyle = '#9ec6ff';
    ctx.fillText(`ARMOR ${Math.round(P.armor)}`, x, y - 27);
    ctx.fillStyle = DIM; ctx.fillText('HEALTH', x + 90, y - 27);
    ctx.fillStyle = P.fuel < 20 ? RED : AMBER; ctx.fillText(`FUEL ${Math.round(P.fuel)}`, x + 170, y - 27);
  }

  _weapons(ctx, A, W, H) {
    // six slot groups (keys 1–6); stacked boxes inside a group (press the key again to cycle)
    const bw = 66, bh = 30, gap = 5, n = WEAPON_SLOTS.length;
    const x0 = W - 18 - n * (bw + gap) + gap, yb = H - 18;
    WEAPON_SLOTS.forEach((g, gi) => {
      const x = x0 + gi * (bw + gap);
      const anyOwn = g.some((k) => A.owned[k]);
      ctx.font = '9px ui-monospace, Menlo, monospace'; ctx.textAlign = 'left'; ctx.fillStyle = anyOwn ? DIM : 'rgba(138,132,120,.4)';
      ctx.fillText(`${gi + 1} ${SLOT_NAMES[gi]}`, x + 2, yb - g.length * (bh + 3) - 4);
      g.forEach((k, j) => {
        const D = DUEL_WEAPONS[k], y = yb - (g.length - j) * (bh + 3);
        const own = A.owned[k], cur = A.cur === k, ammo = A.ammo[k];
        ctx.fillStyle = cur ? 'rgba(255,179,71,.16)' : 'rgba(8,10,14,.55)'; ctx.fillRect(x, y, bw, bh);
        ctx.strokeStyle = cur ? AMBER : own ? 'rgba(255,255,255,.18)' : 'rgba(255,255,255,.06)'; ctx.lineWidth = cur ? 2 : 1; ctx.strokeRect(x + 0.5, y + 0.5, bw - 1, bh - 1);
        ctx.font = `bold ${cur ? 10 : 9}px ui-monospace, Menlo, monospace`; ctx.textAlign = 'left'; ctx.fillStyle = own ? (cur ? '#fff3dc' : ITEM_HEX[k]) : 'rgba(233,226,212,.25)';
        ctx.fillText(D.short, x + 5, y + 12);
        ctx.font = 'bold 13px ui-monospace, Menlo, monospace'; ctx.textAlign = 'right';
        ctx.fillStyle = !own ? 'rgba(233,226,212,.2)' : ammo === Infinity ? INK : ammo <= 0 ? RED : INK;
        ctx.fillText(!own ? '—' : ammo === Infinity ? '∞' : String(ammo), x + bw - 5, y + bh - 5);
      });
    });
  }

  _round(ctx, R, S, W, H) {
    const cx = W / 2, y = 26;
    const n = R.roundsToWin;
    const me = R.score[S.meIdx || 0], them = R.score[1 - (S.meIdx || 0)];
    ctx.fillStyle = 'rgba(8,10,14,.6)'; ctx.fillRect(cx - 190, y - 18, 380, 44);
    ctx.font = 'bold 22px ui-monospace, Menlo, monospace'; ctx.textAlign = 'center';
    const t = Math.max(0, R.phase === 'live' ? R.t : R.phase === 'countdown' ? 90 : 0);
    const m = Math.floor(t / 60), s = Math.floor(t % 60);
    ctx.fillStyle = R.phase === 'live' && t < 15 ? RED : INK;
    ctx.fillText(`${m}:${String(s).padStart(2, '0')}`, cx, y + 8);
    ctx.font = '9px ui-monospace, Menlo, monospace'; ctx.fillStyle = DIM;
    ctx.fillText(`ROUND ${R.round} · FIRST TO ${n}`, cx, y + 22);
    const pip = (x, filled, col) => { ctx.beginPath(); ctx.moveTo(x, y - 7); ctx.lineTo(x + 7, y); ctx.lineTo(x, y + 7); ctx.lineTo(x - 7, y); ctx.closePath(); if (filled) { ctx.fillStyle = col; ctx.fill(); } else { ctx.strokeStyle = col; ctx.lineWidth = 1.5; ctx.stroke(); } };
    for (let i = 0; i < n; i++) { pip(cx - 60 - i * 18, i < me, ME); pip(cx + 60 + i * 18, i < them, RIVAL); }
    ctx.font = 'bold 10px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'right'; ctx.fillStyle = ME; ctx.fillText(String(S.names[0] || 'YOU').toUpperCase().slice(0, 12), cx - 60 - n * 18, y + 22);
    ctx.textAlign = 'left'; ctx.fillStyle = RIVAL; ctx.fillText(String(S.names[1] || 'RIVAL').toUpperCase().slice(0, 12), cx + 60 + n * 18, y + 22);
    if (R.phase === 'live') {
      ctx.textAlign = 'center'; ctx.font = 'bold 11px ui-monospace, Menlo, monospace';
      if (R.power.up) { ctx.fillStyle = POWER_HEX[R.power.kind]; ctx.fillText(`◆ ${POWER_NAMES[R.power.kind]} IS UP ◆`, cx, y + 44); }
      else { const left = Math.max(0, R.power.next - R.clock); if (left < 10) { ctx.fillStyle = DIM; ctx.fillText(`${POWER_NAMES[R.power.kind]} IN ${Math.ceil(left)}`, cx, y + 44); } }
      if (S.aliveN) { ctx.font = '10px ui-monospace, Menlo, monospace'; ctx.fillStyle = DIM; const me = S.myTeam === 'red' ? 1 : 0; ctx.fillText(`ALIVE ${S.aliveN[me]} v ${S.aliveN[1 - me]}`, cx, y + 70); }
      if (S.dmgRace && t < 20) { ctx.font = '10px ui-monospace, Menlo, monospace'; ctx.fillStyle = DIM; ctx.fillText(`DAMAGE ${Math.round(S.dmgRace[0])} – ${Math.round(S.dmgRace[1])}`, cx, y + 58); }
    }
  }

  /** Brawl: timer, kill limit, my kills and the leader. */
  _brawlTop(ctx, R, S, W) {
    const cx = W / 2, y = 26, B = S.brawl;
    ctx.fillStyle = 'rgba(8,10,14,.6)'; ctx.fillRect(cx - 190, y - 18, 380, 44);
    ctx.font = 'bold 22px ui-monospace, Menlo, monospace'; ctx.textAlign = 'center';
    const t = Math.max(0, R.phase === 'live' ? R.t : R.phase === 'countdown' ? 300 : 0);
    ctx.fillStyle = R.phase === 'live' && t < 30 ? RED : INK;
    ctx.fillText(`${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`, cx, y + 8);
    ctx.font = '9px ui-monospace, Menlo, monospace'; ctx.fillStyle = DIM;
    ctx.fillText(`BRAWL · FIRST TO ${B.limit} KILLS`, cx, y + 22);
    ctx.font = 'bold 12px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'right'; ctx.fillStyle = ME; ctx.fillText(`YOU ${B.mine}`, cx - 70, y + 6);
    const lead = B.rows.find((r) => !r.me) || null;
    const top = B.rows[0];
    ctx.textAlign = 'left'; ctx.fillStyle = RIVAL;
    if (top && !top.me) ctx.fillText(`${String(top.name).toUpperCase().slice(0, 10)} ${top.k}`, cx + 70, y + 6);
    else if (lead) ctx.fillText(`NEXT ${String(lead.name).toUpperCase().slice(0, 8)} ${lead.k}`, cx + 70, y + 6);
    if (R.phase === 'live') {
      ctx.textAlign = 'center'; ctx.font = 'bold 11px ui-monospace, Menlo, monospace';
      if (R.power.up) { ctx.fillStyle = POWER_HEX[R.power.kind]; ctx.fillText(`◆ ${POWER_NAMES[R.power.kind]} IS UP ◆`, cx, y + 44); }
    }
  }

  /** Tab scoreboard (multi-player online). */
  _scoreboard(ctx, S, W, H) {
    const rows = S.scoreboard, w = Math.min(460, W - 32), rh = 22, h = 40 + rows.length * rh;
    const x = (W - w) / 2, y = Math.max(70, H * 0.25);
    ctx.fillStyle = 'rgba(8,10,14,.86)'; ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = 'rgba(255,179,71,.35)'; ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    ctx.font = '10px ui-monospace, Menlo, monospace'; ctx.fillStyle = DIM; ctx.textAlign = 'left';
    ctx.fillText('PILOT', x + 12, y + 18);
    ctx.textAlign = 'right';
    const cols = [w - 190, w - 140, w - 80, w - 14];
    ['KILLS', 'DEATHS', 'DAMAGE', 'PING'].forEach((t, i) => ctx.fillText(t, x + cols[i], y + 18));
    rows.forEach((r, i) => {
      const ry = y + 40 + i * rh;
      if (r.me) { ctx.fillStyle = 'rgba(68,204,255,.1)'; ctx.fillRect(x + 4, ry - 15, w - 8, rh - 2); }
      ctx.font = `${r.me ? 'bold ' : ''}12px ui-monospace, Menlo, monospace`; ctx.textAlign = 'left';
      ctx.fillStyle = r.team === 'blue' ? ME : r.team === 'red' ? RIVAL : r.me ? ME : INK;
      ctx.fillText(String(r.name).toUpperCase().slice(0, 14) + (r.spec ? ' (SPEC)' : ''), x + 12, ry);
      ctx.textAlign = 'right'; ctx.fillStyle = INK;
      [r.k, r.d, r.dmg, r.ping == null ? '—' : r.me ? '—' : r.ping].forEach((v, k) => ctx.fillText(String(v), x + cols[k], ry));
    });
  }

  dispose() { window.removeEventListener('resize', this._onResize); this.root.remove(); this.style.remove(); }
}

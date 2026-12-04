// hud.js — STARFALL targeting display (amber primary / cyan secondary) drawn on a 2D canvas overlay.
import * as THREE from 'three';

const AMBER = '#ffb347';
const CYAN = '#5fe8ff';
const RED = '#ff4a3d';
const WHITE = '#fff4e0';
const DIM = 'rgba(255,179,71,0.45)';
const DEG = Math.PI / 180;
const FONT = '"Eurostile","Bank Gothic","Consolas","Menlo",monospace';

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _camDir = new THREE.Vector3();
const _qi = new THREE.Quaternion();

function num(x, d = 0) { return (typeof x === 'number' && isFinite(x)) ? x : d; }
function arr(x) { return Array.isArray(x) ? x : []; }
function clamp01(x) { return Math.max(0, Math.min(1, x)); }
function wrap360(a) { a %= 360; return a < 0 ? a + 360 : a; }

export class HUD {
  constructor(container) {
    this.container = container || document.body;
    this.canvas = document.createElement('canvas');
    Object.assign(this.canvas.style, {
      position: 'fixed', left: '0', top: '0', width: '100vw', height: '100vh',
      pointerEvents: 'none', zIndex: '10',
    });
    this.container.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this.w = 0; this.h = 0; this.dpr = 1;
    this.startTime = performance.now() / 1000;
    this._lastShield = null; this._shieldDownT = 0;
    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
    this.resize();
  }

  resize() {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = window.innerWidth;
    this.h = window.innerHeight;
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
  }

  dispose() {
    window.removeEventListener('resize', this._onResize);
    if (this.canvas.parentNode) this.canvas.parentNode.removeChild(this.canvas);
  }

  // Project a world point. Returns {x, y, behind, onScreen}.
  project(p, camera) {
    camera.getWorldDirection(_camDir);
    _v2.copy(p).sub(camera.position);
    const behind = _v2.dot(_camDir) <= 0;
    _v.copy(p).project(camera);
    let nx = _v.x, ny = _v.y;
    if (behind) { nx = -nx; ny = -ny; }
    const x = (nx * 0.5 + 0.5) * this.w;
    const y = (-ny * 0.5 + 0.5) * this.h;
    const onScreen = !behind && x >= 0 && x <= this.w && y >= 0 && y <= this.h;
    return { x, y, nx, ny, behind, onScreen };
  }

  // Project a direction from the camera (no parallax).
  projectDir(dir, camera) {
    return this.project(_v3.copy(camera.position).addScaledVector(dir, 1000).clone(), camera);
  }

  /**
   * extra: { map:'space'|'planet', pvp:{me, rival, killsToWin, rivalName, ping}|null,
   *          turret:{heat, mode, overheated}|null, respawnIn:number|null }
   */
  update(playerFm, combat, camera, cameraMode, extra = {}) {
    const dprNow = Math.min(window.devicePixelRatio || 1, 2);
    if (this.canvas.width !== Math.round(window.innerWidth * dprNow) ||
        this.canvas.height !== Math.round(window.innerHeight * dprNow)) this.resize();
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    if (!playerFm || !camera) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    camera.updateMatrixWorld();

    const c = combat || {};
    const ex = extra || {};
    const planet = ex.map === 'planet';
    const now = performance.now() / 1000;
    const flashOn = Math.floor(now * 6) % 2 === 0;
    const W = this.w, H = this.h;
    this.fs = Math.max(11, Math.min(17, Math.round(H / 52)));
    const spec = playerFm.spec || {};

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    this._style(AMBER);

    // Boresight: projected nose direction
    const fwd = playerFm.forward || new THREE.Vector3(0, 0, -1);
    let bore = this.projectDir(fwd, camera);
    // nose off-screen (mouse free-look): park the boresight off-canvas rather than faking it at screen centre
    if (!bore.onScreen) bore = { x: -10000, y: -10000 };
    const cx = bore.x, cy = bore.y;
    const ppd = H / num(camera.fov, 60);

    if (playerFm.alive !== false) {
      if (planet) {
        this._pitchLadder(cx, cy, num(playerFm.pitchAngle), num(playerFm.rollAngle), ppd);
        this._headingTape(num(playerFm.heading), W / 2, 28);
        this._altTape(num(playerFm.altitude), num(playerFm.verticalSpeed), W / 2 + Math.min(W * 0.3, 330), H / 2);
      } else {
        this._rollRing(cx, cy, playerFm);
      }
      this._speedTape(num(playerFm.speed), playerFm, W / 2 - Math.min(W * 0.3, 330), H / 2);
      this._gunsight(cx, cy, c);
      this._velocityVector(playerFm, camera);
      this._target(playerFm, c, camera, cx, cy);
    }
    this._status(playerFm, c, spec, ex, flashOn);
    this._scoreboard(c, ex);
    this._radar(playerFm, c, planet, ex);
    this._maneuver(playerFm);
    this._warnings(playerFm, c, spec, planet, ex, flashOn, now);
    this._messages(c, now);
    this._hint(now, ex);
    if (cameraMode) {
      const rR = Math.max(60, Math.min(W, H) * 0.11);
      this._text(`CAM ${String(cameraMode).toUpperCase()}`, W - 18, H - rR * 2 - 22 - this.fs * 1.4, 'right', this.fs * 0.8, DIM);
    }
  }

  // ---------- drawing helpers ----------
  _style(color, glow = 6) {
    const ctx = this.ctx;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.shadowColor = color;
    ctx.shadowBlur = glow;
    ctx.lineWidth = 1.6;
  }

  _text(s, x, y, align = 'left', size = this.fs, color = null) {
    const ctx = this.ctx;
    if (color) { ctx.save(); this._style(color); }
    ctx.font = `bold ${Math.round(size)}px ${FONT}`;
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';
    ctx.fillText(s, x, y);
    if (color) ctx.restore();
  }

  _line(x1, y1, x2, y2) {
    const ctx = this.ctx;
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
  }

  _bar(x, y, w, h, frac, color, segs = 0) {
    const ctx = this.ctx;
    ctx.save();
    this._style(color, 4);
    ctx.globalAlpha = 0.18;
    ctx.fillRect(x, y, w, h);
    ctx.globalAlpha = 0.85;
    ctx.fillRect(x, y, Math.max(0, w * clamp01(frac)), h);
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1;
    ctx.strokeRect(x - 1.5, y - 1.5, w + 3, h + 3);
    if (segs > 1) {
      ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 0;
      for (let i = 1; i < segs; i++) this._line(x + (w * i) / segs, y, x + (w * i) / segs, y + h);
    }
    ctx.restore();
  }

  // corner brackets around a box
  _brackets(x, y, s, len, color) {
    const ctx = this.ctx;
    ctx.save();
    if (color) this._style(color, 8);
    ctx.lineWidth = 2;
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      ctx.beginPath();
      ctx.moveTo(x + sx * s, y + sy * (s - len));
      ctx.lineTo(x + sx * s, y + sy * s);
      ctx.lineTo(x + sx * (s - len), y + sy * s);
      ctx.stroke();
    }
    ctx.restore();
  }

  // ---------- reticles ----------
  _gunsight(cx, cy, c) {
    const ctx = this.ctx;
    const hot = !!c.overheated;
    ctx.save();
    this._style(hot ? RED : AMBER);
    ctx.lineWidth = 1.8;
    // segmented ring
    for (let i = 0; i < 4; i++) {
      const a0 = i * Math.PI / 2 + 0.25, a1 = a0 + Math.PI / 2 - 0.5;
      ctx.beginPath(); ctx.arc(cx, cy, 14, a0, a1); ctx.stroke();
    }
    this._line(cx - 26, cy, cx - 18, cy); this._line(cx + 18, cy, cx + 26, cy);
    this._line(cx, cy + 18, cx, cy + 24);
    ctx.beginPath(); ctx.arc(cx, cy, 1.6, 0, Math.PI * 2); ctx.fill();
    // heat arc under the reticle
    const heat = clamp01(num(c.heat));
    if (heat > 0.02) {
      ctx.lineWidth = 3;
      ctx.globalAlpha = 0.8;
      this._style(hot || heat > 0.8 ? RED : CYAN, 4);
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(cx, cy, 30, Math.PI * 0.75, Math.PI * 0.75 + heat * Math.PI * 0.5); ctx.stroke();
    }
    ctx.restore();
  }

  _velocityVector(fm, camera) {
    const vel = fm.velocity;
    if (!vel || vel.lengthSq() < 4) return;
    const p = this.projectDir(_v.copy(vel).normalize(), camera);
    if (p.behind) return;
    const x = Math.max(20, Math.min(this.w - 20, p.x));
    const y = Math.max(20, Math.min(this.h - 20, p.y));
    const ctx = this.ctx;
    ctx.save();
    this._style(CYAN);
    ctx.beginPath(); ctx.arc(x, y, 6, 0, Math.PI * 2); ctx.stroke();
    this._line(x - 6, y, x - 16, y);
    this._line(x + 6, y, x + 16, y);
    this._line(x, y - 6, x, y - 12);
    ctx.restore();
  }

  // Space: a thin roll ring showing ship-up vs the "galactic plane" (+Y) — purely a reference.
  _rollRing(cx, cy, fm) {
    const ctx = this.ctx;
    const R = Math.min(this.w, this.h) * 0.22;
    const roll = num(fm.rollAngle);
    ctx.save();
    ctx.globalAlpha = 0.5;
    ctx.translate(cx, cy);
    for (const a of [-60, -30, 0, 30, 60]) {
      const t = (90 + a) * DEG;
      this._line(Math.cos(t) * R, Math.sin(t) * R, Math.cos(t) * (R + (a === 0 ? 12 : 7)), Math.sin(t) * (R + (a === 0 ? 12 : 7)));
    }
    ctx.beginPath(); ctx.arc(0, 0, R, 70 * DEG, 110 * DEG); ctx.stroke();
    ctx.globalAlpha = 0.9;
    const rt = (90 - Math.max(-80, Math.min(80, roll))) * DEG;
    const px = Math.cos(rt) * (R - 2), py = Math.sin(rt) * (R - 2);
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(px + Math.cos(rt + 2.7) * 9, py + Math.sin(rt + 2.7) * 9);
    ctx.lineTo(px + Math.cos(rt - 2.7) * 9, py + Math.sin(rt - 2.7) * 9);
    ctx.closePath(); ctx.stroke();
    ctx.restore();
  }

  // ---------- planet: pitch ladder ----------
  _pitchLadder(cx, cy, pitch, roll, ppd) {
    const ctx = this.ctx;
    const R = Math.min(this.w, this.h) * 0.34;
    ctx.save();
    ctx.globalAlpha = 0.8;
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.clip();
    ctx.translate(cx, cy);
    ctx.rotate(-roll * DEG);
    const half = Math.min(this.w * 0.09, 110);
    const gap = half * 0.35;
    const hy = pitch * ppd;
    ctx.lineWidth = 2;
    this._line(-half * 3, hy, -gap, hy);
    this._line(gap, hy, half * 3, hy);
    ctx.lineWidth = 1.5;
    const start = Math.ceil((pitch - 45) / 10) * 10;
    for (let p = start; p <= pitch + 45; p += 10) {
      if (p === 0 || p < -90 || p > 90) continue;
      const y = (pitch - p) * ppd;
      const tick = p > 0 ? 8 : -8;
      if (p < 0) ctx.setLineDash([8, 6]); else ctx.setLineDash([]);
      ctx.beginPath(); ctx.moveTo(-gap, y + tick); ctx.lineTo(-gap, y); ctx.lineTo(-half, y); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(gap, y + tick); ctx.lineTo(gap, y); ctx.lineTo(half, y); ctx.stroke();
      ctx.setLineDash([]);
      const lbl = String(Math.abs(p));
      this._text(lbl, -half - 6, y, 'right', this.fs * 0.8);
      this._text(lbl, half + 6, y, 'left', this.fs * 0.8);
    }
    ctx.restore();
  }

  _headingTape(hdg, cx, y) {
    const ctx = this.ctx;
    const halfW = Math.min(this.w * 0.2, 220);
    const pxPer = halfW / 30;
    ctx.save();
    ctx.beginPath(); ctx.rect(cx - halfW, y - 20, halfW * 2, 50); ctx.clip();
    const start = Math.floor((hdg - 35) / 5) * 5;
    for (let d = start; d <= hdg + 35; d += 5) {
      const x = cx + (d - hdg) * pxPer;
      const major = ((d % 10) + 10) % 10 === 0;
      this._line(x, y, x, y + (major ? 10 : 5));
      if (major) {
        const v = wrap360(d);
        const lbl = v === 0 ? 'N' : v === 90 ? 'E' : v === 180 ? 'S' : v === 270 ? 'W' : String(Math.round(v / 10)).padStart(2, '0');
        this._text(lbl, x, y + 20, 'center', this.fs * 0.8);
      }
    }
    ctx.restore();
    this._line(cx - halfW, y, cx + halfW, y);
    ctx.beginPath(); ctx.moveTo(cx, y + 2); ctx.lineTo(cx - 5, y - 5); ctx.lineTo(cx + 5, y - 5); ctx.closePath(); ctx.stroke();
  }

  _speedTape(ms, fm, x, cy) {
    const ctx = this.ctx;
    const hh = Math.min(this.h * 0.2, 160);
    const pxPer = hh / 60;
    ctx.save();
    ctx.globalAlpha = 0.85;
    ctx.beginPath(); ctx.rect(x - 70, cy - hh, 80, hh * 2); ctx.clip();
    const start = Math.floor((ms - 70) / 10) * 10;
    for (let s = start; s <= ms + 70; s += 10) {
      if (s < 0) continue;
      const y = cy - (s - ms) * pxPer;
      const major = s % 50 === 0;
      this._line(x, y, x - (major ? 12 : 6), y);
      if (major) this._text(String(s), x - 16, y, 'right', this.fs * 0.75);
    }
    ctx.restore();
    this._line(x, cy - hh, x, cy + hh);
    // target-speed caret (throttle * maxSpeed)
    const spec = fm.spec || {};
    const tgt = fm.boost ? num(spec.boostSpeed, ms) : num(fm.throttle) * num(spec.maxSpeed, 200);
    const ty = cy - Math.max(-hh, Math.min(hh, (tgt - ms) * pxPer));
    ctx.save(); this._style(CYAN);
    ctx.beginPath(); ctx.moveTo(x + 2, ty); ctx.lineTo(x + 10, ty - 5); ctx.lineTo(x + 10, ty + 5); ctx.closePath(); ctx.fill();
    ctx.restore();
    ctx.clearRect(x - 78, cy - 13, 66, 26);
    ctx.strokeRect(x - 78, cy - 13, 66, 26);
    this._text(String(Math.round(ms)), x - 16, cy, 'right', this.fs * 1.1);
    this._text('SPD M/S', x - 45, cy - hh - 14, 'center', this.fs * 0.7);
    if (fm.boost) this._text('BOOST', x - 45, cy + hh + 16, 'center', this.fs * 0.9, CYAN);
  }

  _altTape(alt, vs, x, cy) {
    const ctx = this.ctx;
    const hh = Math.min(this.h * 0.2, 160);
    const pxPer = hh / 300;
    ctx.save();
    ctx.globalAlpha = 0.85;
    ctx.beginPath(); ctx.rect(x - 10, cy - hh, 100, hh * 2); ctx.clip();
    const start = Math.floor((alt - 330) / 50) * 50;
    for (let a = start; a <= alt + 330; a += 50) {
      const y = cy - (a - alt) * pxPer;
      const major = a % 100 === 0;
      this._line(x, y, x + (major ? 12 : 6), y);
      if (major) this._text(String(a), x + 16, y, 'left', this.fs * 0.75);
    }
    ctx.restore();
    this._line(x, cy - hh, x, cy + hh);
    ctx.clearRect(x + 12, cy - 13, 78, 26);
    ctx.strokeRect(x + 12, cy - 13, 78, 26);
    this._text(String(Math.round(alt)), x + 86, cy, 'right', this.fs * 1.1);
    this._text('ALT M', x + 50, cy - hh - 14, 'center', this.fs * 0.7);
    this._text(`VS ${vs >= 0 ? '+' : ''}${Math.round(vs)}`, x + 50, cy + hh + 16, 'center', this.fs * 0.85);
  }

  // ---------- status block (bottom-left) ----------
  _status(fm, c, spec, ex, flashOn) {
    const fs = this.fs;
    const x = 18, bw = Math.min(200, this.w * 0.2), bh = 9;
    let y = this.h - fs * 13.5;
    const ctx = this.ctx;
    ctx.save();
    ctx.globalAlpha = 0.35; ctx.fillStyle = '#000'; ctx.shadowBlur = 0;
    ctx.fillRect(x - 10, y - fs * 1.6, bw + 20, fs * 14.2);
    ctx.restore();
    this._text((spec.name || spec.key || 'STARFIGHTER').toUpperCase(), x, y - fs * 0.6, 'left', fs * 0.95, WHITE);
    y += fs * 0.8;

    const shMax = Math.max(1, num(spec.shieldMax, 100));
    const sh = Math.max(0, num(fm.shields));
    this._text(`SHIELDS ${Math.round(sh / shMax * 100)}%`, x, y, 'left', fs * 0.8, CYAN); y += fs * 0.7;
    this._bar(x, y, bw, bh, sh / shMax, CYAN, 10); y += fs * 1.6;

    const hp = Math.max(0, num(fm.health, 100)) / Math.max(1, num(spec.hullMax, 100));
    const hCol = hp < 0.3 ? RED : AMBER;
    this._text(`HULL ${Math.round(hp * 100)}%`, x, y, 'left', fs * 0.8, hCol); y += fs * 0.7;
    this._bar(x, y, bw, bh, hp, hCol, 10); y += fs * 1.6;

    const heat = clamp01(num(c.heat));
    const hot = !!c.overheated;
    const lbl = hot ? (flashOn ? 'LASERS OVERHEAT' : 'LASERS') : `LASER HEAT ${Math.round(heat * 100)}%`;
    this._text(lbl, x, y, 'left', fs * 0.8, hot ? RED : heat > 0.75 ? '#ff7a3d' : AMBER); y += fs * 0.7;
    this._bar(x, y, bw, bh * 0.7, heat, hot || heat > 0.75 ? RED : AMBER); y += fs * 1.4;

    const be = clamp01(num(fm.boostEnergy, 1));
    this._text(fm.boost ? 'BOOST ▲' : 'BOOST', x, y, 'left', fs * 0.8, CYAN); y += fs * 0.7;
    this._bar(x, y, bw, bh * 0.7, be, CYAN); y += fs * 1.4;

    // gLoad from ships.js is raw |turn accel|/9.81 (cosmetic) -> show scaled "TURN" load
    const turnG = num(fm.gLoad) / 2.5;
    this._text(`TURN ${turnG.toFixed(1)} G`, x + bw, y, 'right', fs * 0.75, turnG > 7 ? RED : DIM);
    const thr = clamp01(num(fm.throttle));
    this._text(`THROTTLE ${Math.round(thr * 100)}%`, x, y, 'left', fs * 0.8); y += fs * 0.7;
    this._bar(x, y, bw, bh * 0.7, thr, AMBER, 4); y += fs * 1.4;

    const t = ex.turret;
    if (t) {
      const tHeat = clamp01(num(t.heat));
      this._text(`TURRET ${t.mode === 'PLAYER' ? 'YOU' : t.mode}${t.overheated ? ' · HOT' : ''}`, x, y, 'left', fs * 0.8, t.overheated ? RED : CYAN);
      y += fs * 0.7;
      this._bar(x, y, bw, bh * 0.5, tHeat, t.overheated ? RED : CYAN);
    }
  }

  // ---------- score / PvP ----------
  _scoreboard(c, ex) {
    const fs = this.fs, W = this.w;
    const pvp = ex.pvp;
    if (pvp) {
      const y = 30;
      const name = String(pvp.rivalName || 'RIVAL').toUpperCase().slice(0, 14);
      const ctx = this.ctx;
      ctx.save();
      ctx.globalAlpha = 0.45; ctx.fillStyle = '#000'; ctx.shadowBlur = 0;
      ctx.fillRect(W / 2 - 190, y - fs * 1.2, 380, fs * 3.4);
      ctx.restore();
      this._text('YOU', W / 2 - 40, y, 'right', fs * 1.1, CYAN);
      this._text(`${num(pvp.me)}  –  ${num(pvp.rival)}`, W / 2, y, 'center', fs * 1.4, WHITE);
      this._text(name, W / 2 + 40, y, 'left', fs * 1.1, RED);
      const ping = (pvp.ping != null ? ` · PING ${Math.round(num(pvp.ping))} MS` : '') + (pvp.path ? ` · ${String(pvp.path)}` : '');
      this._text(`FIRST TO ${num(pvp.killsToWin, 5)}${ping}`, W / 2, y + fs * 1.4, 'center', fs * 0.75, DIM);
      return;
    }
    const x = W - 18;
    let y = 70;
    this._text(`SCORE ${num(c.score)}`, x, y, 'right', fs * 1.05, WHITE); y += fs * 1.4;
    this._text(ex.mission ? `KILLS ${num(c.kills)}` : `KILLS ${num(c.kills)}  ·  WAVE ${num(c.wave)}`, x, y, 'right', fs * 0.9); y += fs * 1.3;
    const n = arr(c.enemies).filter(e => e && e.fm && e.fm.alive !== false).length;
    this._text(`HOSTILES ${n}`, x, y, 'right', fs * 0.9);
  }

  // ---------- target ----------
  _target(fm, c, camera, cx, cy) {
    const t = c.target;
    const ctx = this.ctx;
    if (!t || !t.position || t.alive === false) return;
    const rel = t.position.clone().sub(fm.position);
    const dist = rel.length();
    let closure = 0;
    if (t.velocity && fm.velocity && dist > 1) {
      const rv = t.velocity.clone().sub(fm.velocity);
      closure = -rv.dot(rel) / dist;
    }
    const p = this.project(t.position.clone(), camera);
    const fs = this.fs;
    const distTxt = dist >= 1000 ? `${(dist / 1000).toFixed(2)} KM` : `${Math.round(dist)} M`;
    const clsTxt = `${closure >= 0 ? '+' : ''}${Math.round(closure)} M/S`;
    const ts = t.spec || {};
    const tname = (t.displayName || ts.name || ts.key || 'HOSTILE').toUpperCase();

    // info block (right side, under the score)
    const ix = this.w - 18, iy = 70 + fs * 4.4;
    this._text(`TGT ${tname}`, ix, iy, 'right', fs * 0.9, RED);
    this._text(`RNG ${distTxt}`, ix, iy + fs * 1.3, 'right', fs * 0.85);
    this._text(`VC ${clsTxt}`, ix, iy + fs * 2.5, 'right', fs * 0.85);
    const tsh = clamp01(num(t.shields) / Math.max(1, num(ts.shieldMax, 100)));
    const thp = clamp01(num(t.health, 100) / Math.max(1, num(ts.hullMax, 100)));
    this._bar(ix - 120, iy + fs * 3.5, 120, 6, tsh, CYAN);
    this._bar(ix - 120, iy + fs * 3.5 + 11, 120, 6, thp, thp < 0.3 ? RED : AMBER);

    const laserSpeed = num((fm.spec || {}).laserSpeed, 800);
    const maxRange = laserSpeed * 2.6;
    const margin = 40;
    const inside = p.onScreen && p.x > margin && p.x < this.w - margin && p.y > margin && p.y < this.h - margin;
    if (inside) {
      const s = Math.max(16, Math.min(46, 7000 / Math.max(dist, 1) + 14));
      this._brackets(p.x, p.y, s, s * 0.45, RED);
      // target shield/hull mini bars under the box
      this._bar(p.x - s, p.y + s + 6, s * 2, 3, tsh, CYAN);
      this._bar(p.x - s, p.y + s + 12, s * 2, 3, thp, thp < 0.3 ? RED : AMBER);
      this._text(distTxt, p.x + s + 6, p.y - s + 6, 'left', fs * 0.75, RED);
      this._chaseCues(fm, t, camera, p, s, dist);

      // Lead pip: lasers are straight-line and inherit our velocity -> lead on RELATIVE motion, no gravity.
      // Drawn as a direction from the ship (same convention as the boresight) so there is no camera parallax.
      if (dist < maxRange * 1.2 && t.velocity) {
        const vrel = t.velocity.clone().sub(fm.velocity || new THREE.Vector3());
        const aim = new THREE.Vector3();
        let tof = dist / laserSpeed;
        for (let k = 0; k < 4; k++) {
          aim.copy(rel).addScaledVector(vrel, tof);
          tof = aim.length() / laserSpeed;
        }
        aim.normalize();
        const lp = this.projectDir(aim, camera);
        if (lp.onScreen) {
          const sep = Math.hypot(lp.x - cx, lp.y - cy);
          const tol = Math.max(12, Math.min(40, num(ts.length, 14) * 0.55 / Math.max(dist, 1) * (this.h / (num(camera.fov, 60) * DEG))));
          const onTarget = sep < tol && dist < maxRange;
          if (!onTarget) {
            ctx.save(); ctx.globalAlpha = 0.6; ctx.setLineDash([3, 6]);
            this._style(AMBER, 2);
            ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(lp.x, lp.y); ctx.stroke(); ctx.restore();
          }
          ctx.save();
          this._style(onTarget ? RED : AMBER, onTarget ? 12 : 6);
          ctx.lineWidth = 2;
          // diamond pip
          const r = 11;
          ctx.beginPath(); ctx.moveTo(lp.x, lp.y - r); ctx.lineTo(lp.x + r, lp.y); ctx.lineTo(lp.x, lp.y + r); ctx.lineTo(lp.x - r, lp.y); ctx.closePath(); ctx.stroke();
          ctx.beginPath(); ctx.arc(lp.x, lp.y, 2, 0, Math.PI * 2); ctx.fill();
          const frac = Math.min(1, dist / maxRange);
          ctx.lineWidth = 2.5;
          ctx.beginPath(); ctx.arc(lp.x, lp.y, 18, -Math.PI / 2, -Math.PI / 2 + frac * Math.PI * 2); ctx.stroke();
          ctx.restore();
          if (dist < maxRange) this._text(onTarget ? 'FIRE' : 'LEAD', lp.x, lp.y + 32, 'center', fs * (onTarget ? 1.05 : 0.75), onTarget ? RED : undefined);
        }
      }
    } else {
      // edge arrow
      let dx = p.x - this.w / 2, dy = p.y - this.h / 2;
      if (Math.abs(dx) < 1e-3 && Math.abs(dy) < 1e-3) dy = 1;
      const ang = Math.atan2(dy, dx);
      const ex = this.w / 2 - margin - 20, ey = this.h / 2 - margin - 20;
      const sc = Math.min(ex / Math.max(Math.abs(Math.cos(ang)), 1e-6), ey / Math.max(Math.abs(Math.sin(ang)), 1e-6));
      const ax = this.w / 2 + Math.cos(ang) * sc, ay = this.h / 2 + Math.sin(ang) * sc;
      ctx.save();
      this._style(RED, 8);
      ctx.translate(ax, ay);
      ctx.rotate(ang);
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(16, 0); ctx.lineTo(-8, -11); ctx.lineTo(-3, 0); ctx.lineTo(-8, 11); ctx.closePath();
      ctx.stroke();
      ctx.restore();
      this._text(distTxt, ax - Math.cos(ang) * 34, ay - Math.sin(ang) * 34, 'center', fs * 0.8, RED);
    }
  }

  // ---------- radar ----------
  // Heading arrow (where the target's nose points), six marker (where you want to be),
  // and directional-shield readout (what multiplier your shots get from where you are).
  _chaseCues(fm, t, camera, p, s, dist) {
    const ctx = this.ctx, fs = this.fs;
    const tf = t.forward;
    if (!tf || !t.position) return;
    const L = num((t.spec || {}).length, 14);
    // heading arrow
    const hp = this.project(t.position.clone().addScaledVector(tf, Math.max(60, dist * 0.08)), camera);
    if (hp.onScreen) {
      let dx = hp.x - p.x, dy = hp.y - p.y;
      const len = Math.hypot(dx, dy);
      if (len > 2) {
        const k = Math.min(1, 42 / len) ; dx *= k; dy *= k;
        const ex = p.x + dx * (len > 42 ? 1 : 1), ey = p.y + dy;
        ctx.save(); this._style(RED, 4); ctx.lineWidth = 2;
        this._line(p.x, p.y, ex, ey);
        const a = Math.atan2(dy, dx);
        ctx.beginPath(); ctx.moveTo(ex, ey);
        ctx.lineTo(ex - 8 * Math.cos(a - 0.45), ey - 8 * Math.sin(a - 0.45));
        ctx.lineTo(ex - 8 * Math.cos(a + 0.45), ey - 8 * Math.sin(a + 0.45));
        ctx.closePath(); ctx.fill(); ctx.restore();
      }
    }
    // six marker: a point behind the target
    const sixPos = t.position.clone().addScaledVector(tf, -Math.max(180, L * 14));
    const sp = this.project(sixPos, camera);
    if (sp.onScreen) {
      ctx.save(); this._style(CYAN, 6); ctx.lineWidth = 2; ctx.globalAlpha = 0.85;
      const r = 7;
      ctx.beginPath(); ctx.moveTo(sp.x, sp.y - r); ctx.lineTo(sp.x + r, sp.y); ctx.lineTo(sp.x, sp.y + r); ctx.lineTo(sp.x - r, sp.y); ctx.closePath(); ctx.stroke();
      this._text('6', sp.x, sp.y + r + 11, 'center', fs * 0.7, CYAN);
      ctx.restore();
    }
    // directional shield readout
    const toMe = fm.position.clone().sub(t.position);
    const d = toMe.length();
    if (d > 1) {
      const f = toMe.dot(tf) / d; // +1: I'm in front of them, -1: I'm behind them
      const mul = 1.5 + (0.35 - 1.5) * (f + 1) / 2;
      const label = f < -0.5 ? 'REAR' : f > 0.5 ? 'FRONT' : 'SIDE';
      const col = mul > 1.2 ? CYAN : mul < 0.7 ? DIM : AMBER;
      this._text(`${label} ×${mul.toFixed(2)}`, p.x, p.y - s - 10, 'center', fs * 0.75, col);
      if (f < -0.7 && dist < 1500) {
        const pulse = 0.6 + 0.4 * Math.sin(performance.now() / 120);
        ctx.save(); ctx.globalAlpha = pulse;
        this._text('ON THEIR SIX', this.w / 2, this.h * 0.3, 'center', fs * 1.25, CYAN);
        ctx.restore();
      }
    }
  }

  // Air brake / evasive roll status (bottom centre)
  _maneuver(fm) {
    if (fm.alive === false) return;
    const fs = this.fs, y = this.h - 64;
    const cd = num(fm.dodgeCooldown);
    this._text(cd > 0 ? `EVASIVE ROLL ${cd.toFixed(1)}s` : 'EVASIVE ROLL READY · double-tap Q/E', this.w / 2, y, 'center', fs * 0.75, cd > 0 ? DIM : CYAN);
    if (fm.braking) this._text('AIR BRAKE', this.w / 2, y - fs * 1.4, 'center', fs * 0.95, AMBER);
  }

  _radar(fm, c, planet, ex) {
    const ctx = this.ctx;
    const R = Math.max(60, Math.min(this.w, this.h) * 0.11);
    const cx = this.w - R - 18, cy = this.h - R - 18;
    const range = 6000;
    ctx.save();
    ctx.globalAlpha = 0.45; ctx.fillStyle = '#05080c'; ctx.shadowBlur = 0;
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    ctx.save();
    this._style(AMBER, 4);
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();
    ctx.globalAlpha = 0.35;
    ctx.beginPath(); ctx.arc(cx, cy, R * 0.5, 0, Math.PI * 2); ctx.stroke();
    this._line(cx - R, cy, cx + R, cy); this._line(cx, cy - R, cx, cy + R);
    // sweep
    const sw = (performance.now() / 1000 * 1.6) % (Math.PI * 2);
    ctx.globalAlpha = 0.25;
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, R, sw - 0.5, sw); ctx.closePath(); ctx.fill();
    ctx.restore();
    this._text('6 KM', cx, cy - R - 9, 'center', this.fs * 0.65, DIM);

    if (!fm.position) return;
    const P = fm.position;
    let toLocal;
    if (planet) {
      const f = fm.forward || _v.set(0, 0, -1);
      let fx = f.x, fz = f.z;
      const fl = Math.hypot(fx, fz);
      if (fl < 1e-4) { const h = num(fm.heading) * DEG; fx = Math.sin(h); fz = -Math.cos(h); } else { fx /= fl; fz /= fl; }
      const rx = -fz, rz = fx;
      toLocal = (pos) => {
        const dx = pos.x - P.x, dz = pos.z - P.z;
        return { ahead: dx * fx + dz * fz, right: dx * rx + dz * rz, up: pos.y - P.y };
      };
    } else {
      _qi.copy(fm.quaternion || new THREE.Quaternion()).invert();
      toLocal = (pos) => {
        const l = _v.copy(pos).sub(P).applyQuaternion(_qi);
        return { ahead: -l.z, right: l.x, up: l.y };
      };
    }
    const toScope = (pos) => {
      const l = toLocal(pos);
      let { ahead, right } = l;
      const d = Math.hypot(ahead, right);
      let clipped = false;
      if (d > range) { ahead *= range / d; right *= range / d; clipped = true; }
      return { x: cx + right / range * R, y: cy - ahead / range * R, clipped, up: l.up };
    };

    // own ship
    ctx.save(); this._style(CYAN, 4);
    ctx.beginPath(); ctx.moveTo(cx, cy - 6); ctx.lineTo(cx - 4, cy + 4); ctx.lineTo(cx + 4, cy + 4); ctx.closePath(); ctx.fill();
    ctx.restore();

    const tgt = c.target;
    const blip = (efm, color, big) => {
      if (!efm || !efm.position || efm.alive === false) return;
      const s = toScope(efm.position);
      ctx.save();
      this._style(color, 4);
      ctx.globalAlpha = s.clipped ? 0.5 : 1;
      const sz = big ? 4 : 3;
      if (s.up > 150) { // above: up-triangle
        ctx.beginPath(); ctx.moveTo(s.x, s.y - sz - 2); ctx.lineTo(s.x - sz, s.y + sz); ctx.lineTo(s.x + sz, s.y + sz); ctx.closePath(); ctx.fill();
      } else if (s.up < -150) { // below: down-triangle
        ctx.beginPath(); ctx.moveTo(s.x, s.y + sz + 2); ctx.lineTo(s.x - sz, s.y - sz); ctx.lineTo(s.x + sz, s.y - sz); ctx.closePath(); ctx.fill();
      } else ctx.fillRect(s.x - sz, s.y - sz, sz * 2, sz * 2);
      if (!s.clipped && Math.abs(s.up) > 150) { // altitude stalk
        ctx.globalAlpha = 0.5;
        const k = Math.max(-1, Math.min(1, s.up / range)) * R * 0.5;
        this._line(s.x, s.y, s.x, s.y + k);
      }
      // heading tick: which way that ship is flying
      if (efm.forward && !s.clipped) {
        const h2 = toScope(efm.position.clone().addScaledVector(efm.forward, 700));
        let hx = h2.x - s.x, hy = h2.y - s.y; const hl = Math.hypot(hx, hy);
        if (hl > 0.5) { hx *= 9 / hl; hy *= 9 / hl; ctx.globalAlpha = 1; ctx.lineWidth = 1.5; this._line(s.x, s.y, s.x + hx, s.y + hy); }
      }
      if (efm === tgt) { ctx.globalAlpha = 1; ctx.strokeRect(s.x - 7, s.y - 7, 14, 14); }
      ctx.restore();
    };
    for (const e of arr(c.enemies)) blip(e && e.fm, RED, false);
    for (const a of arr(c.allies)) blip(a && a.fm, CYAN, false);
    for (const r of arr(ex.remotes)) blip(r, '#ff7a3d', true);
  }

  // ---------- warnings / messages ----------
  _warnings(fm, c, spec, planet, ex, flashOn, now) {
    const W = this.w, H = this.h, fs = this.fs;
    if (fm.alive === false || fm.crashed) {
      this._text(fm.crashed ? 'HULL BREACH — IMPACT' : 'SHIP DESTROYED', W / 2, H * 0.36, 'center', fs * 2.2, RED);
      if (ex.respawnIn != null) this._text(`REDEPLOYING IN ${Math.max(0, ex.respawnIn).toFixed(1)}`, W / 2, H * 0.36 + fs * 2.6, 'center', fs * 1.1, AMBER);
      return;
    }
    const list = [];
    const sh = num(fm.shields);
    if (this._lastShield != null && this._lastShield > 0.5 && sh <= 0.5) this._shieldDownT = now;
    this._lastShield = sh;
    if (planet) {
      let ground = 0;
      const p = fm.position;
      if (p && typeof fm.groundHeightFn === 'function') {
        try { ground = num(fm.groundHeightFn(p.x, p.z)); } catch (e) { ground = 0; }
      }
      const agl = num(fm.altitude) - Math.max(0, ground);
      const vs = num(fm.verticalSpeed);
      const tti = vs < 0 ? agl / -vs : Infinity;
      if ((agl < 150 && vs < -5) || tti < 5) list.push(['PULL UP', RED]);
    }
    if (c.overheated) list.push(['OVERHEAT', AMBER]);
    const hp = num(fm.health, 100) / Math.max(1, num(spec.hullMax, 100));
    if (hp < 0.3) list.push(['HULL CRITICAL', RED]);
    if (now - this._shieldDownT < 2.5) list.push(['SHIELDS DOWN', CYAN]);
    if (!list.length || !flashOn) return;
    let y = H * 0.64;
    const ctx = this.ctx;
    for (const [txt, col] of list) {
      ctx.save();
      this._style(col, 10);
      ctx.font = `bold ${Math.round(fs * 1.7)}px ${FONT}`;
      const tw = ctx.measureText(txt).width;
      ctx.lineWidth = 2;
      ctx.strokeRect(W / 2 - tw / 2 - 12, y - fs * 1.15, tw + 24, fs * 2.3);
      ctx.restore();
      this._text(txt, W / 2, y, 'center', fs * 1.7, col);
      y += fs * 2.9;
    }
  }

  _messages(c, now) {
    const msgs = arr(c.messages).slice(-5);
    const fs = this.fs;
    let y = this.h * 0.2;
    const ctx = this.ctx;
    for (const m of msgs) {
      if (!m) continue;
      const age = now - num(m.time, now);
      let a = 1;
      if (age > 4) a = Math.max(0, 1 - (age - 4) / 1.5);
      if (a <= 0) continue;
      ctx.save();
      ctx.globalAlpha = a;
      this._text(String(m.text ?? ''), this.w / 2, y, 'center', fs * 1.05, AMBER);
      ctx.restore();
      y += fs * 1.4;
    }
  }

  _hint(now, ex) {
    const t = now - this.startTime;
    if (t > 17) return;
    const a = t < 15 ? 1 : 1 - (t - 15) / 2;
    const ctx = this.ctx;
    ctx.save();
    ctx.globalAlpha = Math.max(0, a) * 0.85;
    const turret = ex && ex.turret ? '   GUNNER: MOUSE AIM · CLICK FIRE · G MODE' : '';
    this._text(`W/S NOSE UP/DOWN · A/D YAW · Q/E ROLL · SHIFT/CTRL THROTTLE · TAB BOOST · SPACE LASERS — put the reticle on the ◇ lead pip · Z AIR BRAKE · 2×Q/E EVASIVE ROLL · MOUSE LOOK · RMB/F PADLOCK · V RECENTRE · T TARGET · C CAM · P PAUSE${turret}`,
      this.w / 2, this.h * (ex && ex.pvp ? 0.17 : 0.13), 'center', this.fs * 0.68, DIM);
    ctx.restore();
  }
}

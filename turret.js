// Gunner turret: a dorsal twin-laser turret operated by a separate gunner
// (a second player on the mouse, or an AI crew member). Only for ships with spec.hasTurret (WARDEN).
import * as THREE from 'three';

const DEG = Math.PI / 180;
const RATE = 7;            // shots/s combined (twin barrels, alternating)
const HEAT_PER_SHOT = 0.045;
const COOL = 0.35;         // heat/s
const SLEW = 170 * DEG;    // turret traverse/elevation rate (rad/s)
const PITCH_MIN = -35 * DEG, PITCH_MAX = 88 * DEG;
const CYAN = '#5fe8ff';

const _q = new THREE.Quaternion(), _qi = new THREE.Quaternion();
const _v = new THREE.Vector3(), _v2 = new THREE.Vector3();

function wrap(a) { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; }

export class Turret {
  constructor(world, combat, player, mode = 'PLAYER') {
    this.world = world; this.combat = combat; this.player = player;
    this.mode = mode;                 // 'PLAYER' | 'AI' | 'OFF'
    const spec = player.spec || {};
    this.laserSpeed = spec.laserSpeed || 800;
    this.range = this.laserSpeed * 2.2;
    this.dmg = Math.max(2, (spec.laserDamage || 8) * 0.6);
    this.color = spec.laserColor != null ? spec.laserColor : 0x44ccff;
    const m = spec.turretMount || spec.turretOffset;
    this.mountLocal = Array.isArray(m) ? new THREE.Vector3(m[0], m[1], m[2])
      : (m && m.isVector3 ? m.clone() : new THREE.Vector3(0, 1.32, 0.12 * (spec.length || 18)));
    this.heat = 0; this.overheated = false;
    this.extraTargets = [];           // e.g. online RemoteShip proxies
    this.onFire = null;               // (origin, dir, inheritVel, color) for net forwarding if combat doesn't
    this.ammo = -1; this.maxAmmo = -1;
    this.yaw = Math.PI; this.pitch = 10 * DEG;       // desired (body frame) — start facing rearward
    this.bYaw = Math.PI; this.bPitch = 10 * DEG;     // actual barrel angles
    this.firing = false;              // true on frames the turret actually fires
    this._trigger = false; this._accum = 0; this._barrel = 0;
    this.mouse = { x: innerWidth / 2, y: innerHeight / 2 };
    this.ai = { target: null, err: new THREE.Vector3(), errT: 0, retarget: 0, burst: 0, rest: 1.5 };
    this.mount = new THREE.Vector3();
    this.cameraMode = 'chase';
    this._buildMesh();
    this._buildOverlay();
    this._bindInput();
  }

  // ---------- frames ----------
  _bodyToWorld(yaw, pitch, out) {
    out.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
    return out.applyQuaternion(this.player.quaternion);
  }
  _worldToBody(dir) { // -> {yaw, pitch}
    _qi.copy(this.player.quaternion).invert();
    _v2.copy(dir).applyQuaternion(_qi).normalize();
    return { yaw: Math.atan2(_v2.x, -_v2.z), pitch: Math.asin(THREE.MathUtils.clamp(_v2.y, -1, 1)) };
  }
  _updateMount() {
    this.mount.copy(this.mountLocal).applyQuaternion(this.player.quaternion).add(this.player.position);
  }

  // live hostile ship objects the turret can engage
  _targets() {
    const out = [];
    for (const e of this.combat.enemies || []) if (e && e.fm && e.fm.alive) out.push(e.fm);
    for (const r of this.extraTargets) if (r && r.alive !== false) out.push(r);
    return out;
  }

  // ---------- mesh ----------
  _buildMesh() {
    const metal = new THREE.MeshStandardMaterial({ color: 0x5c6670, metalness: 0.6, roughness: 0.45 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x22272c, metalness: 0.7, roughness: 0.4 });
    const glass = new THREE.MeshStandardMaterial({ color: 0x6fa8c8, metalness: 0.2, roughness: 0.1, transparent: true, opacity: 0.6 });
    this.group = new THREE.Group();
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 0.95, 0.35, 20), metal);
    this.group.add(base);
    this.pivot = new THREE.Group(); this.pivot.position.y = 0.35; this.group.add(this.pivot);
    const dome = new THREE.Mesh(new THREE.SphereGeometry(0.7, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), glass);
    this.pivot.add(dome);
    const yawGroup = this.pivot;
    this.elev = new THREE.Group(); this.elev.position.y = 0.25; yawGroup.add(this.elev);
    const housing = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.35, 0.8), metal); this.elev.add(housing);
    this.muzzles = [];
    for (const sx of [-0.28, 0.28]) {
      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.07, 2.4, 8), dark);
      barrel.rotation.x = Math.PI / 2; barrel.position.set(sx, 0, -1.4); this.elev.add(barrel);
      const flash = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 6),
        new THREE.MeshBasicMaterial({ color: this.color, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
      flash.position.set(sx, 0, -2.7); this.elev.add(flash); this.muzzles.push(flash);
    }
    this.world.scene.add(this.group);
  }

  _syncMesh() {
    const vis = this.player.alive && this.mode !== 'OFF';
    this.group.visible = vis;
    if (!vis) return;
    this.group.position.copy(this.mount).addScaledVector(this.player.up, -0.35);
    this.group.quaternion.copy(this.player.quaternion);
    this.pivot.rotation.set(0, -this.bYaw, 0);
    this.elev.rotation.set(this.bPitch, 0, 0);
    for (const m of this.muzzles) m.material.opacity *= 0.6;
  }

  // ---------- overlay ----------
  _buildOverlay() {
    const c = this.canvas = document.createElement('canvas');
    Object.assign(c.style, { position: 'fixed', inset: '0', width: '100%', height: '100%', pointerEvents: 'none', zIndex: 9 });
    document.body.appendChild(c);
    this.ctx = c.getContext('2d');
    this._resize = () => {
      const dpr = Math.min(2, devicePixelRatio || 1);
      c.width = innerWidth * dpr; c.height = innerHeight * dpr;
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    this._resize(); addEventListener('resize', this._resize);
  }

  _bindInput() {
    addEventListener('mousemove', (e) => {
      this.mouse.x = e.clientX; this.mouse.y = e.clientY;
      if (this.cameraMode === 'gunner' && document.pointerLockElement && this.mode === 'PLAYER') {
        this.yaw = wrap(this.yaw + e.movementX * 0.0028);
        this.pitch = THREE.MathUtils.clamp(this.pitch - e.movementY * 0.0028, PITCH_MIN, PITCH_MAX);
      }
    });
    addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      if (e.target && e.target.closest && e.target.closest('button, .overlay')) return;
      this._trigger = true;
      if (this.cameraMode === 'gunner' && !document.pointerLockElement && document.body.requestPointerLock) {
        try { document.body.requestPointerLock(); } catch (_) {}
      }
    });
    addEventListener('mouseup', (e) => { if (e.button === 0) this._trigger = false; });
    addEventListener('blur', () => { this._trigger = false; });
  }

  setCameraMode(m) {
    this.cameraMode = m;
    if (m !== 'gunner' && document.pointerLockElement) document.exitPointerLock();
  }

  cycleMode() {
    this.mode = this.mode === 'PLAYER' ? 'AI' : this.mode === 'AI' ? 'OFF' : 'PLAYER';
    this.combat.message(`GUNNER: ${this.mode === 'PLAYER' ? 'YOU (MOUSE)' : this.mode === 'AI' ? 'AI CREW' : 'OFF'}`);
  }

  // Lead solution for the turret against fm: unit world direction, or null.
  _lead(fm, out) {
    const p = this.player;
    const rel = _v.copy(fm.position).sub(this.mount);
    const dist = rel.length();
    if (dist > this.range || !fm.velocity) return null;
    const vrx = fm.velocity.x - p.velocity.x, vry = fm.velocity.y - p.velocity.y, vrz = fm.velocity.z - p.velocity.z;
    let tof = dist / this.laserSpeed;
    for (let k = 0; k < 4; k++) {
      out.set(rel.x + vrx * tof, rel.y + vry * tof, rel.z + vrz * tof);
      tof = out.length() / this.laserSpeed;
    }
    return out.normalize();
  }

  // ---------- per frame ----------
  update(dt, camera) {
    const p = this.player;
    this.firing = false;
    this._updateMount();
    if (!p.alive || this.mode === 'OFF') { this._syncMesh(); return; }

    if (this.mode === 'PLAYER') {
      if (this.cameraMode !== 'gunner') {
        // aim where the cursor points; converge at the distance of the enemy nearest the cursor
        let R = 800, bestPx = 90;
        for (const fm of this._targets()) {
          const d = fm.position.distanceTo(this.mount);
          if (d > this.range) continue;
          const dir = this._lead(fm, _v2.clone());
          if (!dir) continue;
          const sp = this._project(this.mount.clone().addScaledVector(dir, d), camera);
          if (!sp) continue;
          const px = Math.hypot(sp.x - this.mouse.x, sp.y - this.mouse.y);
          if (px < bestPx) { bestPx = px; R = d; }
        }
        const ndc = new THREE.Vector3((this.mouse.x / innerWidth) * 2 - 1, -(this.mouse.y / innerHeight) * 2 + 1, 0.5);
        const ray = ndc.unproject(camera).sub(camera.position).normalize();
        const aimPt = camera.position.clone().addScaledVector(ray, R);
        const a = this._worldToBody(aimPt.sub(this.mount).normalize());
        this.yaw = a.yaw; this.pitch = THREE.MathUtils.clamp(a.pitch, PITCH_MIN, PITCH_MAX);
      }
      this._wantFire = this._trigger;
    } else {
      this._aiAim(dt);
    }

    // slew the barrels toward the desired angles at a finite rate
    const maxStep = SLEW * dt;
    this.bYaw = wrap(this.bYaw + THREE.MathUtils.clamp(wrap(this.yaw - this.bYaw), -maxStep, maxStep));
    this.bPitch += THREE.MathUtils.clamp(this.pitch - this.bPitch, -maxStep, maxStep);

    // heat
    this.heat = Math.max(0, this.heat - COOL * dt);
    if (this.overheated && this.heat < 0.35) this.overheated = false;

    // fire
    if (this._wantFire && !this.overheated) {
      this._accum += RATE * dt;
      const n = Math.floor(this._accum);
      this._accum -= n;
      const dir = this._bodyToWorld(this.bYaw, this.bPitch, new THREE.Vector3());
      for (let i = 0; i < n; i++) {
        this._barrel ^= 1;
        const right = _v.set(1, 0, 0).applyQuaternion(p.quaternion);
        const origin = this.mount.clone().addScaledVector(dir, 3).addScaledVector(right, this._barrel ? 0.28 : -0.28);
        if (typeof this.combat.fireBoltDir === 'function') {
          if (this.onPreFire) this.onPreFire();
          this.combat.fireBoltDir(origin, dir, p.velocity, this.dmg, this.color, p);
          if (this.onFire) this.onFire(origin, dir, p.velocity, this.color);
        }
        this.muzzles[this._barrel].material.opacity = 1;
        this.heat += HEAT_PER_SHOT;
        if (this.heat >= 1) { this.heat = 1; this.overheated = true; this.combat.message && this.combat.message('TURRET OVERHEAT'); break; }
      }
      this.firing = true;
    } else this._accum = 0;

    this._syncMesh();
  }

  _aiAim(dt) {
    const ai = this.ai;
    ai.retarget -= dt; ai.errT -= dt;
    if (ai.errT <= 0) { ai.errT = 0.4; ai.err.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(0.08); }
    const barrel = this._bodyToWorld(this.bYaw, this.bPitch, new THREE.Vector3());
    if (ai.retarget <= 0 || !ai.target || !ai.target.alive) {
      ai.retarget = 1.0; ai.target = null;
      let best = Infinity;
      for (const fm of this._targets()) {
        const dir = this._lead(fm, new THREE.Vector3());
        if (!dir) continue;
        const score = fm.position.distanceTo(this.mount) * (2 - barrel.dot(dir));
        if (score < best) { best = score; ai.target = fm; }
      }
    }
    this._wantFire = false;
    if (!ai.target) return;
    const dir = this._lead(ai.target, new THREE.Vector3());
    if (!dir) { ai.target = null; return; }
    dir.add(ai.err).normalize();
    const a = this._worldToBody(dir);
    this.yaw = a.yaw; this.pitch = THREE.MathUtils.clamp(a.pitch, PITCH_MIN, PITCH_MAX);
    const dist = ai.target.position.distanceTo(this.mount);
    const solution = barrel.angleTo(dir) < 3 * DEG && dist < this.range * 0.7 && !this.overheated;
    // AI crew fires short bursts with pauses to re-aim
    if (ai.burst > 0) { ai.burst -= dt; if (ai.burst <= 0) ai.rest = 1.2 + Math.random() * 1.2; }
    else if (ai.rest > 0) ai.rest -= dt;
    else if (solution) ai.burst = 0.5;
    this._wantFire = ai.burst > 0;
  }

  // Gunner's-eye camera, called after world.updateCamera.
  applyGunnerCamera(camera) {
    const p = this.player;
    this._updateMount();
    const dir = this._bodyToWorld(this.yaw, this.pitch, new THREE.Vector3());
    const up = _v.set(0, 1, 0).applyQuaternion(p.quaternion);
    camera.position.copy(this.mount).addScaledVector(up, 2.0).addScaledVector(dir, -5.5);
    camera.up.copy(up);
    camera.lookAt(_v2.copy(camera.position).addScaledVector(dir, 100));
  }

  _project(pt, camera) {
    const v = pt.clone().project(camera);
    if (v.z > 1 || v.z < -1) return null;
    return { x: (v.x + 1) / 2 * innerWidth, y: (1 - v.y) / 2 * innerHeight };
  }

  // ---------- overlay drawing ----------
  draw(camera) {
    const ctx = this.ctx, W = innerWidth, H = innerHeight;
    ctx.clearRect(0, 0, W, H);
    if (!this.player.alive || this.mode === 'OFF') return;
    ctx.save();
    ctx.strokeStyle = CYAN; ctx.fillStyle = CYAN; ctx.lineWidth = 2;
    ctx.shadowColor = CYAN; ctx.shadowBlur = 6;
    ctx.font = `bold 12px ui-monospace, Menlo, monospace`;

    // lead diamonds for every enemy in turret range
    for (const fm of this._targets()) {
      const d = fm.position.distanceTo(this.mount);
      const dir = this._lead(fm, new THREE.Vector3());
      if (!dir) continue;
      const sp = this._project(this.mount.clone().addScaledVector(dir, d), camera);
      if (!sp) continue;
      const s = 9;
      ctx.beginPath(); ctx.moveTo(sp.x, sp.y - s); ctx.lineTo(sp.x + s, sp.y); ctx.lineTo(sp.x, sp.y + s); ctx.lineTo(sp.x - s, sp.y); ctx.closePath(); ctx.stroke();
      ctx.fillText(`${Math.round(d)}m`, sp.x + 12, sp.y + 4);
    }

    // where the barrels actually point
    const barrel = this._bodyToWorld(this.bYaw, this.bPitch, new THREE.Vector3());
    const bp = this._project(this.mount.clone().addScaledVector(barrel, 800), camera);
    if (bp) { ctx.beginPath(); ctx.arc(bp.x, bp.y, 4, 0, Math.PI * 2); ctx.fill(); }

    // gunner crosshair
    if (this.mode === 'PLAYER') {
      const gx = this.cameraMode === 'gunner' ? W / 2 : this.mouse.x;
      const gy = this.cameraMode === 'gunner' ? H / 2 : this.mouse.y;
      const r = 18;
      ctx.beginPath(); ctx.arc(gx, gy, r, 0, Math.PI * 2); ctx.stroke();
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        ctx.beginPath(); ctx.moveTo(gx + dx * (r - 6), gy + dy * (r - 6)); ctx.lineTo(gx + dx * (r + 10), gy + dy * (r + 10)); ctx.stroke();
      }
      if (this.firing) { ctx.beginPath(); ctx.arc(gx, gy, r + 5, 0, Math.PI * 2); ctx.stroke(); }
    }

    // status
    ctx.textAlign = 'center';
    const label = this.mode === 'AI'
      ? `AI GUNNER${this.ai.target ? ' · ENGAGING ' + (this.ai.target.spec.key || '') : ' · SEARCHING'}`
      : (this.cameraMode === 'gunner' ? 'GUNNER VIEW · MOVE MOUSE TO TRAVERSE · CLICK TO FIRE' : 'GUNNER · MOUSE AIM · CLICK FIRE');
    ctx.fillText(`${label} · HEAT ${Math.round(this.heat * 100)}%${this.overheated ? ' OVERHEAT' : ''}`, W / 2, H - 46);
    ctx.restore();
  }

  hideOverlay(v) { this.canvas.style.display = v ? 'none' : ''; }
}

// STARFALL: SKYFALL DUEL — renderer: a multi-tier hardlight citadel floating above a sunset cloud sea, built from the
// very same boxes the physics uses (duelarena.js), railings, hazard gaps, updraft columns, energy barrier walls, jump
// pads, pickup pedestals, the power-up crown, procedural jetpack pilots, projectiles, vortex fields and all combat
// effects (tracers, rail beams, helix lasers, chain lightning, bursts, explosions, sparks).
import * as THREE from 'three';

const TEAM = {
  blue: { suit: 0xd9cfb8, suit2: 0x7a8466, dark: 0x2b2c27, glow: 0x44ccff, metal: 0x5a5f60 },  // Vanguard Accord
  red: { suit: 0x5d636c, suit2: 0x3a3e45, dark: 0x18191c, glow: 0xff3a1e, metal: 0x8a9099 },   // Hollow Throne
};
const KIND_COL = {
  deck: 0xe9e1cf, stone: 0xcdbfa8, metal: 0x8a94a6, glass: 0x9fe8ff, pillar: 0xf1ead9, trim: 0xd7a75a, core: 0x5a6280,
  rail: 0xc3cad6, wall: 0xd6cbb4, step: 0xd9ccb3, hazard: 0xffc23a,
};
const ITEM_COL = { smg: 0xb8ff6a, scatter: 0xff9a3c, disc: 0xd88cff, swarm: 0xffd04a, rail: 0x5cf2ff, health: 0x5cff8a, armor: 0x5aa8ff,
  helix: 0x6affd8, coil: 0x9fd0ff, vortex: 0xb06cff, lobber: 0xff6a2a, flak: 0xffe08a };
export const POWER_COL = { over: 0xff4a2a, aegis: 0x4fe3ff, haste: 0xb6ff3a };

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _q = new THREE.Quaternion();
const _m4 = new THREE.Matrix4(), _col = new THREE.Color(), _s = new THREE.Vector3(), _UP = new THREE.Vector3(0, 1, 0);

// ------------------------------------------------------------------------------------------------ textures
function canvasTex(S, draw) {
  const cv = document.createElement('canvas'); cv.width = cv.height = S;
  const c = cv.getContext('2d'); draw(c, S);
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}
function panelTexture() {
  return canvasTex(256, (c, S) => {
    c.fillStyle = '#d8d2c4'; c.fillRect(0, 0, S, S);
    for (let i = 0; i < 1400; i++) { const g = 190 + Math.random() * 40; c.fillStyle = `rgba(${g},${g - 4},${g - 12},0.25)`; c.fillRect(Math.random() * S, Math.random() * S, 2, 2); }
    c.strokeStyle = 'rgba(70,64,56,0.55)'; c.lineWidth = 2;
    c.strokeRect(1, 1, S - 2, S - 2); c.beginPath(); c.moveTo(S / 2, 0); c.lineTo(S / 2, S); c.moveTo(0, S / 2); c.lineTo(S, S / 2); c.stroke();
    c.strokeStyle = 'rgba(255,255,255,0.35)'; c.lineWidth = 1; c.strokeRect(4, 4, S - 8, S - 8);
    c.fillStyle = 'rgba(60,55,50,0.4)'; for (const [x, y] of [[10, 10], [S - 14, 10], [10, S - 14], [S - 14, S - 14]]) c.fillRect(x, y, 4, 4);
  });
}
function stripeTexture() {
  return canvasTex(128, (c, S) => {
    c.fillStyle = '#1b1a18'; c.fillRect(0, 0, S, S);
    c.fillStyle = '#ffc23a';
    for (let i = -S; i < S * 2; i += 32) { c.beginPath(); c.moveTo(i, 0); c.lineTo(i + 16, 0); c.lineTo(i + 16 - S, S); c.lineTo(i - S, S); c.closePath(); c.fill(); }
  });
}
function glowTexture() {
  const cv = document.createElement('canvas'); cv.width = cv.height = 64; const c = cv.getContext('2d');
  const g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.3, 'rgba(255,255,255,0.55)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = g; c.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(cv);
}

// ------------------------------------------------------------------------------------------------ particles
class Particles {
  constructor(cap, tex, additive) {
    this.cap = cap; this.n = 0;
    this.p = new Float32Array(cap * 3); this.v = new Float32Array(cap * 3); this.age = new Float32Array(cap); this.life = new Float32Array(cap);
    this.s0 = new Float32Array(cap); this.s1 = new Float32Array(cap); this.c = new Float32Array(cap * 3); this.a0 = new Float32Array(cap);
    this.drag = new Float32Array(cap); this.grav = new Float32Array(cap);
    this.gPos = new Float32Array(cap * 3); this.gCol = new Float32Array(cap * 4); this.gSize = new Float32Array(cap);
    const geo = new THREE.BufferGeometry();
    this.aPos = new THREE.BufferAttribute(this.gPos, 3).setUsage(THREE.DynamicDrawUsage);
    this.aCol = new THREE.BufferAttribute(this.gCol, 4).setUsage(THREE.DynamicDrawUsage);
    this.aSize = new THREE.BufferAttribute(this.gSize, 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.aPos); geo.setAttribute('aColor', this.aCol); geo.setAttribute('aSize', this.aSize);
    geo.setDrawRange(0, 0);
    this.uniforms = { uTex: { value: tex }, uScale: { value: 800 } };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms, transparent: true, depthWrite: false,
      vertexShader: `uniform float uScale; attribute vec4 aColor; attribute float aSize; varying vec4 vC;
        void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_PointSize = min(aSize * uScale / max(-mv.z, 0.05), 700.0);
          gl_Position = projectionMatrix * mv; vC = aColor; }`,
      fragmentShader: `uniform sampler2D uTex; varying vec4 vC;
        void main(){ vec4 t = texture2D(uTex, gl_PointCoord); float a = t.a * vC.a; if (a < 0.004) discard;
          ${additive ? 'gl_FragColor = vec4(vC.rgb * t.rgb * a, 1.0);' : 'gl_FragColor = vec4(vC.rgb * t.rgb, a);'} }`,
    });
    if (additive) { mat.blending = THREE.CustomBlending; mat.blendSrc = THREE.OneFactor; mat.blendDst = THREE.OneFactor; }
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false; this.points.renderOrder = additive ? 8 : 7;
  }
  emit(px, py, pz, vx, vy, vz, life, s0, s1, r, g, b, a0 = 1, drag = 0, grav = 0) {
    if (this.n >= this.cap) return;
    const i = this.n++, i3 = i * 3;
    this.p[i3] = px; this.p[i3 + 1] = py; this.p[i3 + 2] = pz; this.v[i3] = vx; this.v[i3 + 1] = vy; this.v[i3 + 2] = vz;
    this.age[i] = 0; this.life[i] = life; this.s0[i] = s0; this.s1[i] = s1; this.c[i3] = r; this.c[i3 + 1] = g; this.c[i3 + 2] = b;
    this.a0[i] = a0; this.drag[i] = drag; this.grav[i] = grav;
  }
  update(dt) {
    let i = 0;
    while (i < this.n) {
      this.age[i] += dt;
      if (this.age[i] >= this.life[i]) {
        const s = --this.n;
        if (i !== s) {
          const d3 = i * 3, s3 = s * 3;
          for (let k = 0; k < 3; k++) { this.p[d3 + k] = this.p[s3 + k]; this.v[d3 + k] = this.v[s3 + k]; this.c[d3 + k] = this.c[s3 + k]; }
          this.age[i] = this.age[s]; this.life[i] = this.life[s]; this.s0[i] = this.s0[s]; this.s1[i] = this.s1[s];
          this.a0[i] = this.a0[s]; this.drag[i] = this.drag[s]; this.grav[i] = this.grav[s];
        }
        continue;
      }
      const i3 = i * 3, dr = Math.exp(-this.drag[i] * dt);
      this.v[i3] *= dr; this.v[i3 + 1] = this.v[i3 + 1] * dr - this.grav[i] * dt; this.v[i3 + 2] *= dr;
      this.p[i3] += this.v[i3] * dt; this.p[i3 + 1] += this.v[i3 + 1] * dt; this.p[i3 + 2] += this.v[i3 + 2] * dt;
      const t = this.age[i] / this.life[i], i4 = i * 4;
      this.gPos[i3] = this.p[i3]; this.gPos[i3 + 1] = this.p[i3 + 1]; this.gPos[i3 + 2] = this.p[i3 + 2];
      this.gCol[i4] = this.c[i3]; this.gCol[i4 + 1] = this.c[i3 + 1]; this.gCol[i4 + 2] = this.c[i3 + 2];
      this.gCol[i4 + 3] = this.a0[i] * Math.min(1, t * 10) * (1 - t);
      this.gSize[i] = this.s0[i] + (this.s1[i] - this.s0[i]) * Math.sqrt(t);
      i++;
    }
    this.points.geometry.setDrawRange(0, this.n);
    if (this.n) { this.aPos.needsUpdate = true; this.aCol.needsUpdate = true; this.aSize.needsUpdate = true; }
  }
}

/** Fading line segments (tracers, sparks, speed streaks). */
class Lines {
  constructor(cap) {
    this.cap = cap; this.n = 0;
    this.a = new Float32Array(cap * 6); this.v = new Float32Array(cap * 3); this.col = new Float32Array(cap * 3);
    this.age = new Float32Array(cap); this.life = new Float32Array(cap); this.len = new Float32Array(cap); this.grav = new Float32Array(cap); this.mode = new Uint8Array(cap);
    this.gPos = new Float32Array(cap * 6); this.gCol = new Float32Array(cap * 8);
    const geo = new THREE.BufferGeometry();
    this.aPos = new THREE.BufferAttribute(this.gPos, 3).setUsage(THREE.DynamicDrawUsage);
    this.aCol = new THREE.BufferAttribute(this.gCol, 4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.aPos); geo.setAttribute('aColor', this.aCol); geo.setDrawRange(0, 0);
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `attribute vec4 aColor; varying vec4 vC; void main(){ vC = aColor; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `varying vec4 vC; void main(){ gl_FragColor = vec4(vC.rgb * vC.a, vC.a); }`,
    });
    this.lines = new THREE.LineSegments(geo, mat); this.lines.frustumCulled = false; this.lines.renderOrder = 9;
  }
  /** static segment from a to b fading over life */
  seg(a, b, life, r, g, bl) {
    if (this.n >= this.cap) return;
    const i = this.n++, o = i * 6;
    this.a[o] = a[0]; this.a[o + 1] = a[1]; this.a[o + 2] = a[2]; this.a[o + 3] = b[0]; this.a[o + 4] = b[1]; this.a[o + 5] = b[2];
    this.mode[i] = 0; this.age[i] = 0; this.life[i] = life; this.col[i * 3] = r; this.col[i * 3 + 1] = g; this.col[i * 3 + 2] = bl;
  }
  /** moving spark: head at p with velocity v, tail len*v */
  spark(px, py, pz, vx, vy, vz, life, r, g, b, len, grav) {
    if (this.n >= this.cap) return;
    const i = this.n++, o = i * 6;
    this.a[o] = px; this.a[o + 1] = py; this.a[o + 2] = pz;
    this.v[i * 3] = vx; this.v[i * 3 + 1] = vy; this.v[i * 3 + 2] = vz;
    this.mode[i] = 1; this.age[i] = 0; this.life[i] = life; this.col[i * 3] = r; this.col[i * 3 + 1] = g; this.col[i * 3 + 2] = b; this.len[i] = len; this.grav[i] = grav;
  }
  update(dt) {
    let i = 0;
    while (i < this.n) {
      this.age[i] += dt;
      if (this.age[i] >= this.life[i]) {
        const s = --this.n;
        if (i !== s) {
          for (let k = 0; k < 6; k++) this.a[i * 6 + k] = this.a[s * 6 + k];
          for (let k = 0; k < 3; k++) { this.v[i * 3 + k] = this.v[s * 3 + k]; this.col[i * 3 + k] = this.col[s * 3 + k]; }
          this.age[i] = this.age[s]; this.life[i] = this.life[s]; this.len[i] = this.len[s]; this.grav[i] = this.grav[s]; this.mode[i] = this.mode[s];
        }
        continue;
      }
      const o = i * 6, c = i * 8, t = this.age[i] / this.life[i], al = 1 - t;
      if (this.mode[i] === 1) {
        const i3 = i * 3;
        this.v[i3 + 1] -= this.grav[i] * dt;
        this.a[o] += this.v[i3] * dt; this.a[o + 1] += this.v[i3 + 1] * dt; this.a[o + 2] += this.v[i3 + 2] * dt;
        this.gPos[o] = this.a[o]; this.gPos[o + 1] = this.a[o + 1]; this.gPos[o + 2] = this.a[o + 2];
        this.gPos[o + 3] = this.a[o] - this.v[i3] * this.len[i]; this.gPos[o + 4] = this.a[o + 1] - this.v[i3 + 1] * this.len[i]; this.gPos[o + 5] = this.a[o + 2] - this.v[i3 + 2] * this.len[i];
        this.gCol[c + 7] = 0;
      } else {
        for (let k = 0; k < 6; k++) this.gPos[o + k] = this.a[o + k];
        this.gCol[c + 7] = al * 0.7;
      }
      const r = this.col[i * 3], g = this.col[i * 3 + 1], b = this.col[i * 3 + 2];
      this.gCol[c] = r; this.gCol[c + 1] = g; this.gCol[c + 2] = b; this.gCol[c + 3] = al;
      this.gCol[c + 4] = r; this.gCol[c + 5] = g; this.gCol[c + 6] = b;
      i++;
    }
    this.lines.geometry.setDrawRange(0, this.n * 2);
    if (this.n) { this.aPos.needsUpdate = true; this.aCol.needsUpdate = true; }
  }
}

// ------------------------------------------------------------------------------------------------ pilot mesh
const PILOT_GEO = {};
function pg(key, make) { return PILOT_GEO[key] || (PILOT_GEO[key] = make()); }
const GUN_SHAPES = {
  arc: [[0.07, 0.11, 0.34, 0, 0, -0.1], [0.05, 0.05, 0.16, 0, 0.02, -0.33]],
  smg: [[0.08, 0.12, 0.5, 0, 0, -0.15], [0.05, 0.16, 0.06, 0, -0.1, -0.05], [0.04, 0.04, 0.2, 0, 0.03, -0.48]],
  scatter: [[0.13, 0.13, 0.62, 0, 0, -0.2], [0.16, 0.08, 0.2, 0, 0.0, -0.5]],
  disc: [[0.12, 0.14, 0.5, 0, 0, -0.15], [0.3, 0.04, 0.3, 0, 0.1, -0.35]],
  swarm: [[0.18, 0.18, 0.7, 0, 0.05, -0.15], [0.22, 0.22, 0.1, 0, 0.05, -0.52]],
  rail: [[0.08, 0.1, 0.95, 0, 0, -0.35], [0.03, 0.03, 0.4, 0, 0.05, -0.95], [0.06, 0.14, 0.12, 0, -0.08, -0.05]],
  helix: [[0.1, 0.12, 0.56, 0, 0, -0.16], [0.16, 0.16, 0.08, 0, 0, -0.42], [0.04, 0.04, 0.22, 0.05, 0.05, -0.52], [0.04, 0.04, 0.22, -0.05, -0.05, -0.52]],
  coil: [[0.09, 0.12, 0.4, 0, 0, -0.1], [0.14, 0.14, 0.05, 0, 0.01, -0.3], [0.14, 0.14, 0.05, 0, 0.01, -0.38], [0.14, 0.14, 0.05, 0, 0.01, -0.46], [0.03, 0.03, 0.12, 0, 0.01, -0.54]],
  vortex: [[0.14, 0.16, 0.48, 0, 0, -0.12], [0.26, 0.26, 0.05, 0, 0.02, -0.4], [0.12, 0.12, 0.14, 0, 0.02, -0.46]],
  lobber: [[0.15, 0.15, 0.5, 0, 0.02, -0.12], [0.2, 0.2, 0.16, 0, 0.02, -0.44], [0.05, 0.14, 0.06, 0, -0.12, -0.05]],
  flak: [[0.12, 0.14, 0.7, 0, 0, -0.22], [0.18, 0.06, 0.18, 0, 0.1, -0.18], [0.08, 0.08, 0.16, 0.07, 0, -0.62], [0.08, 0.08, 0.16, -0.07, 0, -0.62]],
};
const GUN_GLOW = { arc: 0x7fe9ff, smg: 0xb8ff6a, scatter: 0xff9a3c, disc: 0xd88cff, swarm: 0xffd04a, rail: 0x5cf2ff, helix: 0x6affd8, coil: 0x9fd0ff, vortex: 0xb06cff, lobber: 0xff6a2a, flak: 0xffe08a };

export function buildPilotMesh(team) {
  const T = TEAM[team] || TEAM.blue;
  const mSuit = new THREE.MeshStandardMaterial({ color: T.suit, roughness: 0.6, metalness: 0.2 });
  const mSuit2 = new THREE.MeshStandardMaterial({ color: T.suit2, roughness: 0.7, metalness: 0.15 });
  const mDark = new THREE.MeshStandardMaterial({ color: T.dark, roughness: 0.55, metalness: 0.5 });
  const mMetal = new THREE.MeshStandardMaterial({ color: T.metal, roughness: 0.35, metalness: 0.8 });
  const mGlow = new THREE.MeshBasicMaterial({ color: T.glow, toneMapped: false });
  const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
  const mesh = (g, m, parent, x = 0, y = 0, z = 0) => { const o = new THREE.Mesh(g, m); o.position.set(x, y, z); o.castShadow = true; parent.add(o); return o; };
  const root = new THREE.Group();
  const body = new THREE.Group(); root.add(body);
  const hips = new THREE.Group(); hips.position.y = 0.92; body.add(hips);
  mesh(pg('pelvis', () => box(0.36, 0.18, 0.24)), mSuit2, hips, 0, 0.02, 0);
  const legs = [-1, 1].map((sx) => {
    const t = new THREE.Group(); t.position.set(sx * 0.11, -0.02, 0); hips.add(t);
    mesh(pg('thigh', () => box(0.15, 0.44, 0.17).translate(0, -0.22, 0)), mSuit, t);
    const s = new THREE.Group(); s.position.y = -0.44; t.add(s);
    mesh(pg('shin', () => box(0.13, 0.44, 0.15).translate(0, -0.22, 0)), mSuit2, s);
    mesh(pg('boot', () => box(0.15, 0.1, 0.26).translate(0, -0.44, -0.04)), mDark, s);
    mesh(pg('knee', () => box(0.15, 0.1, 0.06)), mMetal, s, 0, 0.02, -0.09);
    return { t, s };
  });
  const torso = new THREE.Group(); torso.position.y = 0.1; hips.add(torso);
  mesh(pg('chest', () => box(0.42, 0.42, 0.26).translate(0, 0.25, 0)), mSuit, torso);
  mesh(pg('plate', () => box(0.34, 0.2, 0.06).translate(0, 0.33, -0.14)), mMetal, torso);
  mesh(pg('belt', () => box(0.4, 0.06, 0.27)), mDark, torso, 0, 0.04, 0);
  mesh(pg('stripe', () => box(0.36, 0.025, 0.02)), mGlow, torso, 0, 0.42, -0.17);
  // jetpack frame + nozzles
  mesh(pg('pack', () => box(0.36, 0.42, 0.18)), mDark, torso, 0, 0.26, 0.21);
  mesh(pg('packfin', () => box(0.05, 0.36, 0.26)), mMetal, torso, -0.2, 0.3, 0.2);
  mesh(pg('packfin', () => box(0.05, 0.36, 0.26)), mMetal, torso, 0.2, 0.3, 0.2);
  const nozzles = [-1, 1].map((sx) => {
    const n = new THREE.Group(); n.position.set(sx * 0.12, 0.04, 0.27); n.rotation.x = 0.25; torso.add(n);
    mesh(pg('nozzle', () => new THREE.CylinderGeometry(0.06, 0.08, 0.14, 10)), mMetal, n);
    mesh(pg('nozzleGlow', () => new THREE.CircleGeometry(0.055, 10).rotateX(Math.PI / 2)), mGlow, n, 0, -0.071, 0);
    return n;
  });
  const flameMat = new THREE.MeshBasicMaterial({ color: 0xffb060, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
  const coreMat = new THREE.MeshBasicMaterial({ color: 0xfff2d0, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
  const flames = nozzles.map((n) => {
    const f = new THREE.Group(); f.position.y = -0.08; n.add(f);
    f.add(new THREE.Mesh(pg('flame', () => new THREE.ConeGeometry(0.075, 0.7, 10, 1, true).rotateX(Math.PI).translate(0, -0.35, 0)), flameMat));
    f.add(new THREE.Mesh(pg('flameCore', () => new THREE.ConeGeometry(0.04, 0.4, 8, 1, true).rotateX(Math.PI).translate(0, -0.2, 0)), coreMat));
    f.visible = false;
    return f;
  });
  // head
  const head = new THREE.Group(); head.position.y = 0.52; torso.add(head);
  mesh(pg('helmet', () => new THREE.SphereGeometry(0.155, 16, 12).scale(1, 1.08, 1.1)), mSuit, head, 0, 0.13, 0);
  mesh(pg('visor', () => new THREE.SphereGeometry(0.157, 16, 8, Math.PI * 0.62, Math.PI * 0.76, Math.PI * 0.36, Math.PI * 0.22).scale(1, 1.08, 1.1)), mGlow, head, 0, 0.13, 0);
  mesh(pg('crest', () => box(0.04, 0.05, 0.26)), mMetal, head, 0, 0.3, 0.02);
  // arms (aim pivot at the shoulders)
  const arms = new THREE.Group(); arms.position.y = 0.42; torso.add(arms);
  const armR = new THREE.Group(); armR.position.set(0.25, 0, 0); arms.add(armR);
  const armL = new THREE.Group(); armL.position.set(-0.25, 0, 0); arms.add(armL);
  mesh(pg('shoulder', () => box(0.17, 0.14, 0.2)), mMetal, armR, 0.02, 0.02, 0);
  mesh(pg('shoulder', () => box(0.17, 0.14, 0.2)), mMetal, armL, -0.02, 0.02, 0);
  // upper arms angled forward to hold the gun at chest height
  mesh(pg('armR', () => box(0.11, 0.11, 0.42).translate(0, -0.1, -0.2)), mSuit2, armR).rotation.x = -0.1;
  mesh(pg('armL', () => box(0.11, 0.11, 0.48).translate(0.12, -0.1, -0.22)), mSuit2, armL).rotation.y = -0.3;
  const gun = new THREE.Group(); gun.position.set(0.25 - 0.06, -0.14, -0.42); arms.add(gun);
  const gunMat = new THREE.MeshStandardMaterial({ color: 0x30343a, roughness: 0.4, metalness: 0.7 });
  const gunGlowMat = new THREE.MeshBasicMaterial({ color: 0x7fe9ff, toneMapped: false });
  let gunKey = null;
  const setGun = (k) => {
    if (k === gunKey || !GUN_SHAPES[k]) return;
    gunKey = k;
    for (const c of gun.children.slice()) gun.remove(c);
    GUN_SHAPES[k].forEach((sh, i) => mesh(pg('gun_' + k + i, () => box(sh[0], sh[1], sh[2])), gunMat, gun, sh[3], sh[4], sh[5]));
    gunGlowMat.color.setHex(GUN_GLOW[k]);
    const g0 = GUN_SHAPES[k][0];
    mesh(pg('gunglow_' + k, () => box(0.02, 0.02, g0[2] * 0.7)), gunGlowMat, gun, g0[0] / 2 + 0.005, 0.02, g0[5]);
  };
  setGun('arc');
  const st = { death: 0, wasDead: false, dDir: 1, time: 0, air: 0, slide: 0, jet: 0, recoil: 0, visY: null, lean: 0 };
  const lerp = (a, b, t) => a + (b - a) * t;
  function animate(s, dt) {
    dt = clamp(dt, 0, 0.1); st.time += dt;
    const a = s.anim || {};
    setGun(s.duelWeapon || 'arc');
    if (st.visY === null || Math.abs(s.position.y - st.visY) > 1) st.visY = s.position.y;
    else st.visY += (s.position.y - st.visY) * (1 - Math.exp(-30 * dt));
    root.position.set(s.position.x, st.visY, s.position.z);
    root.rotation.y = s.yaw;
    const dead = s.alive === false;
    if (dead && !st.wasDead) { st.death = 0; st.dDir = Math.random() < 0.5 ? 1 : -1; }
    st.wasDead = dead;
    const k = 1 - Math.exp(-12 * dt);
    st.air += ((s.grounded === false ? 1 : 0) - st.air) * k;
    st.slide += ((a.slide ? 1 : 0) - st.slide) * (1 - Math.exp(-16 * dt));
    st.jet = Math.max(a.jet || 0, st.jet - dt * 5);
    st.recoil = Math.max(st.recoil - dt * 9, a.recoil || 0);
    const sp = a.speed || 0, move = clamp(sp / 4, 0, 1) * (1 - st.slide), run = clamp((sp - 6) / 5, 0, 1);
    const ph = a.phase || 0;
    let md = a.moveDir || 0, rev = 1;
    if (Math.abs(md) > Math.PI / 2 + 0.2) { md -= Math.sign(md) * Math.PI; rev = -1; }
    hips.rotation.y = move > 0.1 ? clamp(md, -0.9, 0.9) * 0.8 : 0;
    const amp = (0.55 + 0.4 * run) * move;
    let lT = Math.sin(ph) * amp * rev, rT = Math.sin(ph + Math.PI) * amp * rev;
    let lS = -(0.1 + Math.max(0, Math.cos(ph) * rev) * (0.8 + 0.6 * run)) * move, rS = -(0.1 + Math.max(0, Math.cos(ph + Math.PI) * rev) * (0.8 + 0.6 * run)) * move;
    // airborne: jetting = legs together hanging back, free fall = tuck
    const ai = st.air * (1 - st.slide), jt = clamp(st.jet, 0, 1) * ai;
    lT = lerp(lT, lerp(0.5, -0.15, jt), ai); rT = lerp(rT, lerp(0.1, -0.05, jt), ai);
    lS = lerp(lS, lerp(-0.9, -0.25, jt), ai); rS = lerp(rS, lerp(-0.5, -0.2, jt), ai);
    // slide: lead leg forward, trail leg tucked
    const sl = st.slide;
    lT = lerp(lT, 1.4, sl); lS = lerp(lS, -0.1, sl); rT = lerp(rT, 0.35, sl); rS = lerp(rS, -1.5, sl);
    legs[0].t.rotation.x = lT; legs[0].s.rotation.x = lS; legs[1].t.rotation.x = rT; legs[1].s.rotation.x = rS;
    const lean = -(0.12 * move + 0.18 * run) + 0.6 * sl - 0.25 * jt;
    torso.rotation.set(lean, -hips.rotation.y * 0.6, Math.sin(ph) * 0.04 * move);
    head.rotation.x = clamp((s.pitch || 0) * 0.5, -0.5, 0.5) - lean * 0.5;
    arms.rotation.x = (s.pitch || 0) - lean + st.recoil * 0.12;
    hips.position.y = 0.92 - Math.abs(Math.cos(ph)) * 0.04 * move - 0.45 * sl;
    for (const f of flames) {
      f.visible = st.jet > 0.05 && !dead;
      const fl = 0.6 + 0.4 * st.jet + Math.sin(st.time * 47) * 0.12;
      f.scale.set(1, fl, 1);
    }
    // death: fall over / tumble
    if (dead) {
      st.death = Math.min(1, st.death + dt / 0.7);
      const e = 1 - Math.pow(1 - st.death, 3);
      body.rotation.set(st.dDir * (Math.PI / 2 - 0.1) * e, 0, 0.3 * e);
      body.position.y = 0.15 * e;
    } else {
      const tb = a.tumble ? 1 : 0;
      body.rotation.set(-0.5 * tb + Math.sin(st.time * 9) * 0.15 * tb, 0, Math.sin(st.time * 7) * 0.12 * tb);
      body.position.y = 0;
    }
  }
  // bright outline shell so pilots pop against the bright arena (inverted hull, back faces only)
  const mOutline = new THREE.MeshBasicMaterial({ color: T.glow, side: THREE.BackSide, toneMapped: false });
  const shells = [], outlines = [];
  root.traverse((o) => { if (o.isMesh && o.geometry && o.geometry.type === 'BoxGeometry' && o.material !== mGlow) shells.push(o); });
  for (const o of shells) {
    const s = new THREE.Mesh(o.geometry, mOutline);
    s.scale.set(1 + 0.1 / Math.max(0.05, o.geometry.parameters.width), 1 + 0.1 / Math.max(0.05, o.geometry.parameters.height), 1 + 0.1 / Math.max(0.05, o.geometry.parameters.depth));
    s.castShadow = false; s.userData.outline = true; o.add(s); outlines.push(s);
  }
  return { group: root, animate, setVisible(b) { root.visible = !!b; }, setOutline(b) { for (const s of outlines) s.visible = !!b; } };
}

// ------------------------------------------------------------------------------------------------ world
const SKY_VS = `varying vec3 vDir; void main(){ vDir = normalize((modelMatrix * vec4(position, 0.0)).xyz); gl_Position = projectionMatrix * viewMatrix * vec4(position + cameraPosition, 1.0); gl_Position.z = gl_Position.w; }`;
const SKY_FS = `uniform vec3 uSun; uniform vec3 uZen; uniform vec3 uMid; uniform vec3 uHor; uniform vec3 uGlow; uniform float uTime; varying vec3 vDir;
  float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  void main(){ vec3 d = normalize(vDir); float y = d.y; float s = max(dot(d, uSun), 0.0);
    vec3 col = mix(uHor, uMid, smoothstep(-0.05, 0.25, y)); col = mix(col, uZen, smoothstep(0.2, 0.85, y));
    col += uGlow * (pow(s, 5.0) * 0.55 + pow(s, 40.0) * 0.6);
    col = mix(col, vec3(1.4, 1.15, 0.85), smoothstep(0.9993, 0.9997, s));
    // faint high stars toward the zenith
    vec2 g = floor(d.xz / max(0.2, d.y + 1.0) * 300.0); float st = step(0.9985, h(g)) * smoothstep(0.35, 0.9, y);
    col += vec3(st) * 0.7;
    if (y < 0.0) col = mix(uHor, uHor * 0.75, smoothstep(0.0, -0.4, y));
    gl_FragColor = vec4(col, 1.0); }`;
const CLOUD_VS = `varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
const CLOUD_FS = `uniform float uTime; uniform vec3 uLit; uniform vec3 uShade; uniform vec3 uHor; uniform vec3 uSun; uniform vec3 uCam; varying vec3 vW;
  float hash(vec2 p){ return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
  float n2(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
  float fbm(vec2 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++){ s += a * n2(p); p = p * 2.07 + vec2(3.1, 1.7); a *= 0.5; } return s; }
  void main(){ vec2 p = vW.xz * 0.012 + vec2(uTime * 0.006, uTime * 0.0025);
    float c = fbm(p); float c2 = fbm(p * 2.3 + 7.0 + uTime * 0.01);
    float dens = smoothstep(0.35, 0.75, c * 0.7 + c2 * 0.4);
    float lit = clamp(fbm(p + uSun.xz * 0.04) - c + 0.55, 0.0, 1.0);
    vec3 col = mix(uShade, uLit, lit * 0.8 + 0.2);
    col = mix(uShade * 0.6, col, dens);
    float dist = length(vW.xz - uCam.xz);
    float fade = smoothstep(150.0, 900.0, dist);
    col = mix(col, uHor, fade);
    gl_FragColor = vec4(col, 1.0); }`;
const BARRIER_FS = `uniform float uTime; uniform vec3 uColor; uniform vec3 uFocus; uniform float uFlash; varying vec3 vW; varying vec2 vUv;
  void main(){ vec2 g = vec2(vW.x + vW.z, vW.y) * 0.5; vec2 f = abs(fract(g) - 0.5);
    float line = smoothstep(0.47, 0.5, max(f.x, f.y));
    float near = 1.0 - smoothstep(4.0, 18.0, distance(vW, uFocus));
    float band = 0.5 + 0.5 * sin(vW.y * 0.6 - uTime * 2.0);
    float a = line * (0.05 + 0.55 * near + 0.08 * band) + near * 0.06 + uFlash * near * 0.5;
    float vfade = smoothstep(-24.0, -6.0, vW.y) * (1.0 - smoothstep(38.0, 50.0, vW.y));
    gl_FragColor = vec4(uColor * a * vfade, 1.0); }`;
const BARRIER_VS = `varying vec3 vW; varying vec2 vUv; void main(){ vUv = uv; vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;

export class DuelWorld {
  constructor(container, arena) {
    this.container = container; this.arena = arena; this.time = 0;
    const r = this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    r.outputColorSpace = THREE.SRGBColorSpace; r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 1.0;
    r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.domElement.style.display = 'block';
    container.appendChild(r.domElement);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(78, 1, 0.08, 2000);
    const halo = arena.variant === 'halo';
    // sunset palette (TWIN HALO is later in the evening)
    this.pal = halo
      ? { zen: 0x1a1d4a, mid: 0x6a3f7a, hor: 0xf08a5a, glow: 0xff9a50, lit: 0xf6a27c, shade: 0x5b4470, fog: 0xb07484, sun: 0xffb27a, hemiSky: 0x9a8ac8, hemiGnd: 0x8a5a52 }
      : { zen: 0x24346e, mid: 0x8a6fa0, hor: 0xffb070, glow: 0xffb060, lit: 0xffd2a0, shade: 0x7a6890, fog: 0xd8a088, sun: 0xffd2a0, hemiSky: 0xb4b8e8, hemiGnd: 0xa8786a };
    this.sunDir = halo ? new THREE.Vector3(-0.55, 0.12, -0.83).normalize() : new THREE.Vector3(0.62, 0.2, -0.76).normalize();
    this.scene.fog = new THREE.Fog(this.pal.fog, 160, 720);
    this.glowTex = glowTexture();
    this.panelTex = panelTexture();
    this.stripeTex = stripeTexture();
    this._buildSky(); this._buildLights(); this._buildArena(); this._buildBarrier(); this._buildPads(); this._buildItems(); this._buildFx();
    this.pilots = [];
    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
    this.resize();
  }

  _buildSky() {
    const P = this.pal;
    this.skyU = { uSun: { value: this.sunDir }, uZen: { value: new THREE.Color(P.zen) }, uMid: { value: new THREE.Color(P.mid) }, uHor: { value: new THREE.Color(P.hor) }, uGlow: { value: new THREE.Color(P.glow) }, uTime: { value: 0 } };
    const sky = new THREE.Mesh(new THREE.SphereGeometry(10, 32, 16), new THREE.ShaderMaterial({ uniforms: this.skyU, vertexShader: SKY_VS, fragmentShader: SKY_FS, side: THREE.BackSide, depthWrite: false, fog: false }));
    sky.frustumCulled = false; sky.renderOrder = -10;
    this.scene.add(sky);
    this.cloudU = { uTime: { value: 0 }, uLit: { value: new THREE.Color(P.lit) }, uShade: { value: new THREE.Color(P.shade) }, uHor: { value: new THREE.Color(P.hor).lerp(new THREE.Color(P.fog), 0.4) }, uSun: { value: this.sunDir }, uCam: { value: new THREE.Vector3() } };
    const clouds = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({ uniforms: this.cloudU, vertexShader: CLOUD_VS, fragmentShader: CLOUD_FS, fog: false }));
    clouds.position.y = -60;
    this.clouds = clouds;
    this.scene.add(clouds);
    // a few soft cloud puffs drifting just below the arena for depth
    const puffMat = new THREE.SpriteMaterial({ map: this.glowTex, color: new THREE.Color(P.lit).multiplyScalar(0.9), transparent: true, opacity: 0.35, depthWrite: false, fog: true });
    this.puffs = [];
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let i = 0; i < 26; i++) {
      const s = new THREE.Sprite(puffMat);
      const a = rnd() * Math.PI * 2, d = 40 + rnd() * 160;
      s.position.set(Math.cos(a) * d, -30 - rnd() * 22, Math.sin(a) * d);
      const k = 30 + rnd() * 50; s.scale.set(k * 1.8, k, 1);
      s.userData.v = 0.6 + rnd() * 1.2;
      this.scene.add(s); this.puffs.push(s);
    }
    // distant sun disc glow sprite
    const sun = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color: P.sun, transparent: true, opacity: 0.9, depthWrite: false, fog: false, blending: THREE.AdditiveBlending }));
    sun.scale.set(260, 260, 1); this.sunSprite = sun; this.scene.add(sun);
  }

  _buildLights() {
    const P = this.pal;
    this.scene.add(new THREE.HemisphereLight(P.hemiSky, P.hemiGnd, 1.15));
    const sun = this.sun = new THREE.DirectionalLight(P.sun, 2.6);
    sun.position.copy(this.sunDir).multiplyScalar(140);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const c = sun.shadow.camera; c.left = -75; c.right = 75; c.top = 75; c.bottom = -75; c.near = 10; c.far = 320;
    sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.04;
    this.scene.add(sun); this.scene.add(sun.target);
    // counter-sun fill (sky bounce) so pilots facing away from the low sun stay readable
    const fill = new THREE.DirectionalLight(0xb8b0ff, 1.1); fill.position.set(-this.sunDir.x, 0.55, -this.sunDir.z).multiplyScalar(100); this.scene.add(fill);
  }

  _buildArena() {
    const A = this.arena;
    const groups = {};
    for (const b of A.boxes) { const k = b.hazard ? 'hazard' : b.kind; (groups[k] || (groups[k] = [])).push(b); }
    this.arenaGroup = new THREE.Group(); this.scene.add(this.arenaGroup);
    for (const kind in groups) {
      const geo = boxesGeometry(groups[kind], kind);
      let mat;
      if (kind === 'glass') {
        mat = new THREE.MeshStandardMaterial({ color: KIND_COL.glass, transparent: true, opacity: 0.22, roughness: 0.05, metalness: 0.2, emissive: 0x3cc8ff, emissiveIntensity: 0.25, depthWrite: false, side: THREE.DoubleSide });
      } else if (kind === 'core') {
        mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.45, metalness: 0.2, map: this.panelTex, vertexColors: true, emissive: 0x101830 });
      } else if (kind === 'hazard') {
        mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, metalness: 0.1, map: this.stripeTex, emissive: 0x3a2400, emissiveIntensity: 0.6 });
      } else if (kind === 'rail') {
        mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.35, metalness: 0.55, vertexColors: true, emissive: 0x0d2a36, emissiveIntensity: 0.6 });
      } else {
        mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: kind === 'metal' ? 0.45 : 0.75, metalness: kind === 'metal' || kind === 'trim' ? 0.25 : 0.05, map: this.panelTex, vertexColors: true });
      }
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = kind !== 'glass' && kind !== 'rail'; m.receiveShadow = true;
      if (kind === 'glass') m.renderOrder = 3;
      this.arenaGroup.add(m);
    }
    // glowing edge strips along the top rims of walkable platforms, stair noses, railing tops + glass outlines
    const pts = [], gpts = [], rpts = [], spts = [];
    for (const b of A.boxes) {
      const y = b.y1 + 0.02;
      const c = [[b.x0, b.z0], [b.x1, b.z0], [b.x1, b.z1], [b.x0, b.z1]];
      if (b.kind === 'rail') {
        if (b.hazard) continue;
        const along = (b.x1 - b.x0) >= (b.z1 - b.z0);
        if (along) rpts.push(b.x0, y, (b.z0 + b.z1) / 2, b.x1, y, (b.z0 + b.z1) / 2); else rpts.push((b.x0 + b.x1) / 2, y, b.z0, (b.x0 + b.x1) / 2, y, b.z1);
        continue;
      }
      if (b.kind === 'step') { // stair nose lines (both long edges of the tread; the visible one reads as the nose)
        const along = (b.x1 - b.x0) >= (b.z1 - b.z0);
        if (along) spts.push(b.x0, y, b.z0, b.x1, y, b.z0, b.x0, y, b.z1, b.x1, y, b.z1); else spts.push(b.x0, y, b.z0, b.x0, y, b.z1, b.x1, y, b.z0, b.x1, y, b.z1);
        continue;
      }
      const big = (b.x1 - b.x0) > 2.5 && (b.z1 - b.z0) > 2.5;
      const arr = b.kind === 'glass' ? gpts : big && b.kind !== 'pillar' && b.kind !== 'core' && b.kind !== 'wall' && b.name !== 'FOUNDATION' ? pts : null;
      if (!arr) continue;
      for (let i = 0; i < 4; i++) { const p = c[i], q = c[(i + 1) % 4]; arr.push(p[0], y, p[1], q[0], y, q[1]); }
      if (b.kind === 'glass') { const yb = b.y0; for (let i = 0; i < 4; i++) { const p = c[i], q = c[(i + 1) % 4]; arr.push(p[0], yb, p[1], q[0], yb, q[1]); } }
    }
    const lineMesh = (arr, color, op) => {
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
      const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity: op, toneMapped: false }));
      this.arenaGroup.add(l); return l;
    };
    lineMesh(pts, 0xffd08a, 0.75);
    lineMesh(gpts, 0x8ff0ff, 0.9);
    lineMesh(rpts, 0x7fe9ff, 0.85);
    lineMesh(spts, 0xffe2b0, 0.45);
    // hardlight emitters under the raised platforms (soft glow discs facing down)
    const emMat = new THREE.MeshBasicMaterial({ map: this.glowTex, color: 0x6fe0ff, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, side: THREE.DoubleSide });
    for (const b of A.boxes) {
      const w = b.x1 - b.x0, d = b.z1 - b.z0;
      if (w < 8 || d < 8 || b.y0 < 2 || b.kind === 'glass') continue;
      const e = new THREE.Mesh(new THREE.PlaneGeometry(Math.min(w, d) * 0.9, Math.min(w, d) * 0.9).rotateX(Math.PI / 2), emMat);
      e.position.set((b.x0 + b.x1) / 2, b.y0 - 0.05, (b.z0 + b.z1) / 2);
      this.arenaGroup.add(e);
    }
    // spire bands (emissive rings on core boxes)
    const bandMat = new THREE.MeshBasicMaterial({ color: 0x66e6ff, toneMapped: false });
    for (const b of A.boxes) {
      if (b.kind !== 'core') continue;
      for (let y = b.y0 + 3; y < b.y1 - 1; y += 4.5) {
        const g = new THREE.BoxGeometry(b.x1 - b.x0 + 0.06, 0.12, b.z1 - b.z0 + 0.06);
        const m = new THREE.Mesh(g, bandMat); m.position.set((b.x0 + b.x1) / 2, y, (b.z0 + b.z1) / 2); this.arenaGroup.add(m);
      }
    }
    this._buildHazards();
    this._buildLifts();
  }

  /** Hazard gaps: red glowing rim, warning-stripe apron, a red haze down the shaft. */
  _buildHazards() {
    const A = this.arena;
    this.hazardFx = [];
    const rim = [], apron = new THREE.MeshStandardMaterial({ map: this.stripeTex, color: 0xffffff, roughness: 0.7, emissive: 0x2a1a00, emissiveIntensity: 0.5, polygonOffset: true, polygonOffsetFactor: -2 });
    const haze = new THREE.MeshBasicMaterial({ color: 0xff3a22, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    for (const h of A.holes) {
      const y = 0.03, o = 1.5;
      const c = [[h.x0, h.z0], [h.x1, h.z0], [h.x1, h.z1], [h.x0, h.z1]];
      for (let i = 0; i < 4; i++) { const p = c[i], q = c[(i + 1) % 4]; rim.push(p[0], y, p[1], q[0], y, q[1]); rim.push(p[0], -1.5, p[1], q[0], -1.5, q[1]); }
      // striped apron around the railing (decal on the deck; not a collider)
      for (const [x0, x1, z0, z1] of [[h.x0 - o, h.x1 + o, h.z1 + 0.3, h.z1 + o], [h.x0 - o, h.x1 + o, h.z0 - o, h.z0 - 0.3], [h.x1 + 0.3, h.x1 + o, h.z0 - 0.3, h.z1 + 0.3], [h.x0 - o, h.x0 - 0.3, h.z0 - 0.3, h.z1 + 0.3]]) {
        const g = new THREE.PlaneGeometry(x1 - x0, z1 - z0).rotateX(-Math.PI / 2);
        const uv = g.attributes.uv; for (let k = 0; k < uv.count; k++) uv.setXY(k, uv.getX(k) * (x1 - x0) / 1.2, uv.getY(k) * (z1 - z0) / 1.2);
        const m = new THREE.Mesh(g, apron); m.position.set((x0 + x1) / 2, 0.012, (z0 + z1) / 2); m.receiveShadow = true; this.arenaGroup.add(m);
      }
      // haze curtain down the shaft
      for (let k = 0; k < 4; k++) {
        const p = c[k], q = c[(k + 1) % 4], len = Math.hypot(q[0] - p[0], q[1] - p[1]);
        const g = new THREE.PlaneGeometry(len, 16);
        const m = new THREE.Mesh(g, haze); m.position.set((p[0] + q[0]) / 2, -9, (p[1] + q[1]) / 2); m.rotation.y = Math.atan2(-(q[1] - p[1]), q[0] - p[0]); this.arenaGroup.add(m);
      }
      this.hazardFx.push({ h });
    }
    if (rim.length) {
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(rim, 3));
      this.hazardRim = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xff3a22, transparent: true, opacity: 1, toneMapped: false }));
      this.arenaGroup.add(this.hazardRim);
    }
  }

  /** Updraft columns: grilled vent at the base, a translucent rising column, a ring marking the top. */
  _buildLifts() {
    this.liftFx = [];
    this.liftU = { uTime: { value: 0 }, uColor: { value: new THREE.Color(0x8fe6ff) } };
    const colMat = new THREE.ShaderMaterial({
      uniforms: this.liftU, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `uniform float uTime; uniform vec3 uColor; varying vec2 vUv;
        void main(){ float band = 0.5 + 0.5 * sin(vUv.y * 40.0 - uTime * 9.0 + sin(vUv.x * 18.85) * 1.5);
          float edge = smoothstep(0.0, 0.08, vUv.y) * (1.0 - smoothstep(0.85, 1.0, vUv.y));
          float a = (0.06 + 0.16 * band * band) * edge; gl_FragColor = vec4(uColor * a, 1.0); }`,
    });
    const ventMat = new THREE.MeshStandardMaterial({ color: 0x2c303a, metalness: 0.75, roughness: 0.35 });
    const ringMat = new THREE.MeshBasicMaterial({ color: 0x8fe6ff, toneMapped: false });
    const topMat = new THREE.MeshBasicMaterial({ color: 0x8fe6ff, transparent: true, opacity: 0.5, toneMapped: false, blending: THREE.AdditiveBlending, depthWrite: false });
    for (const L of this.arena.lifts) {
      const g = new THREE.Group(); g.position.set(L.x, L.y0, L.z);
      const base = new THREE.Mesh(new THREE.CylinderGeometry(L.r, L.r * 1.05, 0.1, 28), ventMat); base.position.y = 0.05; base.receiveShadow = true; g.add(base);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(L.r * 0.95, 0.05, 6, 32).rotateX(Math.PI / 2), ringMat); ring.position.y = 0.11; g.add(ring);
      for (let k = -2; k <= 2; k++) { const bar = new THREE.Mesh(new THREE.BoxGeometry(L.r * 1.7 * Math.sqrt(1 - (k / 2.6) ** 2), 0.04, 0.06), ringMat); bar.position.set(0, 0.11, k * L.r * 0.32); g.add(bar); }
      const H = L.y1 - L.y0 + 2.6;
      const col = new THREE.Mesh(new THREE.CylinderGeometry(L.r * 0.92, L.r * 0.92, H, 24, 1, true), colMat); col.position.y = H / 2 + 0.1; col.renderOrder = 5; g.add(col);
      const top = new THREE.Mesh(new THREE.TorusGeometry(L.r * 1.05, 0.04, 6, 32).rotateX(Math.PI / 2), topMat); top.position.y = L.y1 - L.y0 + 2.1; g.add(top);
      this.scene.add(g);
      this.liftFx.push({ L, g, acc: Math.random() });
    }
  }

  _buildBarrier() {
    const A = this.arena, B = A.bound, H0 = A.killY - 4, H1 = A.ceil;
    this.barrierU = { uTime: { value: 0 }, uColor: { value: new THREE.Color(0x5fd8ff) }, uFocus: { value: new THREE.Vector3(0, -999, 0) }, uFlash: { value: 0 } };
    const mat = new THREE.ShaderMaterial({ uniforms: this.barrierU, vertexShader: BARRIER_VS, fragmentShader: BARRIER_FS, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false });
    const g = new THREE.PlaneGeometry(2 * B, H1 - H0);
    for (const [x, z, ry] of [[0, -B, 0], [0, B, Math.PI], [-B, 0, Math.PI / 2], [B, 0, -Math.PI / 2]]) {
      const m = new THREE.Mesh(g, mat); m.position.set(x, (H0 + H1) / 2, z); m.rotation.y = ry; m.renderOrder = 4; this.scene.add(m);
    }
    // corner pylons
    const pyl = new THREE.MeshStandardMaterial({ color: 0x3b3f52, metalness: 0.6, roughness: 0.4, emissive: 0x2a8fbf, emissiveIntensity: 0.4 });
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 1.2, H1 - H0, 8), pyl); m.position.set(sx * B, (H0 + H1) / 2, sz * B); this.scene.add(m);
    }
  }

  _buildPads() {
    this.padFx = [];
    const baseMat = new THREE.MeshStandardMaterial({ color: 0x2c2f3a, metalness: 0.7, roughness: 0.35 });
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xffb347, toneMapped: false });
    const riseMat = new THREE.MeshBasicMaterial({ color: 0xffc070, transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    for (const pad of this.arena.pads) {
      const g = new THREE.Group(); g.position.set(pad.p[0], pad.p[1], pad.p[2]);
      const base = new THREE.Mesh(new THREE.CylinderGeometry(pad.r, pad.r * 1.1, 0.12, 24), baseMat); base.position.y = 0.06; base.receiveShadow = true; g.add(base);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(pad.r * 0.85, 0.05, 6, 32).rotateX(Math.PI / 2), ringMat); ring.position.y = 0.13; g.add(ring);
      // direction chevron
      const dir = Math.atan2(pad.t[0] - pad.p[0], pad.t[2] - pad.p[2]);
      const chev = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.5, 3).rotateX(Math.PI / 2), ringMat); chev.position.set(Math.sin(dir) * 0.35, 0.16, Math.cos(dir) * 0.35); chev.rotation.y = dir; chev.scale.y = 0.2; g.add(chev);
      const rises = [0, 1, 2].map((i) => { const r = new THREE.Mesh(new THREE.RingGeometry(pad.r * 0.55, pad.r * 0.75, 28).rotateX(-Math.PI / 2), riseMat.clone()); r.userData.o = i / 3; g.add(r); return r; });
      this.scene.add(g);
      this.padFx.push({ g, rises, flash: 0 });
    }
  }

  _buildItems() {
    this.itemFx = [];
    const pedMat = new THREE.MeshStandardMaterial({ color: 0x3a3e4a, metalness: 0.7, roughness: 0.3 });
    for (const it of this.arena.items) {
      const g = new THREE.Group(); g.position.set(it.p[0], it.p[1], it.p[2]);
      const ped = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.65, 0.14, 18), pedMat); ped.position.y = 0.07; ped.receiveShadow = true; g.add(ped);
      const col = ITEM_COL[it.item] || 0xffffff;
      const ringMat = new THREE.MeshBasicMaterial({ color: col, toneMapped: false, transparent: true, opacity: 0.9 });
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.03, 6, 28).rotateX(Math.PI / 2), ringMat); ring.position.y = 0.15; g.add(ring);
      const holo = new THREE.Group(); holo.position.y = 0.95; g.add(holo);
      const mat = new THREE.MeshStandardMaterial({ color: col, emissive: col, emissiveIntensity: 0.9, metalness: 0.3, roughness: 0.3 });
      if (it.kind === 'weapon') {
        const gm = new THREE.MeshStandardMaterial({ color: 0x30343a, metalness: 0.7, roughness: 0.35 });
        GUN_SHAPES[it.item].forEach((sh) => { const m = new THREE.Mesh(new THREE.BoxGeometry(sh[0] * 1.6, sh[1] * 1.6, sh[2] * 1.6), gm); m.position.set(sh[3], sh[4], sh[5] * 1.6 + 0.3); holo.add(m); });
        const strip = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.04, GUN_SHAPES[it.item][0][2] * 1.3), mat); strip.position.set(GUN_SHAPES[it.item][0][0] * 0.8 + 0.02, 0.04, GUN_SHAPES[it.item][0][5] * 1.6 + 0.3); holo.add(strip);
      } else if (it.kind === 'health') {
        holo.add(new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.16, 0.16), mat), new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.5, 0.16), mat));
      } else {
        holo.add(new THREE.Mesh(new THREE.OctahedronGeometry(0.28, 0).scale(0.8, 1.3, 0.8), mat));
      }
      const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color: col, transparent: true, opacity: 0.5, depthWrite: false, blending: THREE.AdditiveBlending }));
      glow.scale.set(1.6, 1.6, 1); glow.position.y = 0.95; g.add(glow);
      this.scene.add(g);
      this.itemFx.push({ g, holo, glow, ring, up: true, t: Math.random() * 6 });
    }
    // power-up crown pedestal
    const P = this.arena.power.p;
    const g = new THREE.Group(); g.position.set(P[0], P[1], P[2]);
    const ped = new THREE.Mesh(new THREE.CylinderGeometry(1.0, 1.2, 0.2, 24), pedMat); ped.position.y = 0.1; g.add(ped);
    this.powerRingMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
    const pring = new THREE.Mesh(new THREE.TorusGeometry(0.95, 0.05, 6, 36).rotateX(Math.PI / 2), this.powerRingMat); pring.position.y = 0.22; g.add(pring);
    this.powerOrbMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 1.4, roughness: 0.2, metalness: 0.1, transparent: true, opacity: 0.92 });
    const orb = new THREE.Mesh(new THREE.IcosahedronGeometry(0.45, 1), this.powerOrbMat); orb.position.y = 1.3; g.add(orb);
    const shell = new THREE.Mesh(new THREE.IcosahedronGeometry(0.7, 0), new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.5, toneMapped: false })); shell.position.y = 1.3; g.add(shell);
    this.powerBeamMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.18, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.9, 40, 16, 1, true), this.powerBeamMat); beam.position.y = 20; g.add(beam);
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color: 0xffffff, transparent: true, opacity: 0.7, depthWrite: false, blending: THREE.AdditiveBlending })); glow.scale.set(3, 3, 1); glow.position.y = 1.3; g.add(glow);
    this.power = { g, orb, shell, beam, glow, up: false, kind: 'over' };
    this.scene.add(g);
    this.setPower(false, 'over');
  }

  setItem(id, up) { const f = this.itemFx[id]; if (!f || f.up === up) return; f.up = up; f.holo.visible = up; f.glow.visible = up; f.ring.material.opacity = up ? 0.9 : 0.25; if (up) f.pop = 1; }
  setPower(up, kind) {
    const P = this.power; P.up = up; P.kind = kind;
    const c = POWER_COL[kind] || 0xffffff;
    this.powerOrbMat.color.setHex(c); this.powerOrbMat.emissive.setHex(c); this.powerBeamMat.color.setHex(c); P.glow.material.color.setHex(c);
    this.powerRingMat.color.setHex(up ? c : 0x555555);
    P.orb.visible = P.shell.visible = P.beam.visible = P.glow.visible = up;
  }
  padPulse(id) { const f = this.padFx[id]; if (f) f.flash = 1; }

  _buildFx() {
    this.fire = new Particles(3000, this.glowTex, true);
    this.smoke = new Particles(1200, this.glowTex, false);
    this.lines = new Lines(2500);
    this.scene.add(this.smoke.points, this.fire.points, this.lines.lines);
    // rail beams: additive cylinders fading
    this.beams = [];
    this.beamMat = new THREE.MeshBasicMaterial({ color: 0x5cf2ff, transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    for (let i = 0; i < 6; i++) {
      const g = new THREE.Group();
      const core = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1, 6, 1, true).rotateX(Math.PI / 2).translate(0, 0, 0.5), this.beamMat.clone());
      const glow = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 1, 8, 1, true).rotateX(Math.PI / 2).translate(0, 0, 0.5), this.beamMat.clone());
      glow.material.opacity = 0.35;
      g.add(core, glow); g.visible = false; g.userData = { t: 1, life: 0.5, core, glow };
      this.scene.add(g); this.beams.push(g);
    }
    // projectile instances
    const projMat = (c) => new THREE.MeshBasicMaterial({ color: c, toneMapped: false });
    this.discMesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.32, 0.32, 0.06, 18), projMat(0xe6b8ff), 32);
    this.rocketMesh = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.07, 0.32, 3, 6).rotateX(Math.PI / 2), projMat(0xffe08a), 48);
    this.boltMesh = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.06, 0.9, 3, 6).rotateX(Math.PI / 2), projMat(0xbff4ff), 64);
    this.grenadeMesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.2, 1), projMat(0xff8a4a), 32);
    this.flakMesh = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.08, 0.3, 3, 6).rotateX(Math.PI / 2), projMat(0xfff0b0), 48);
    this.wellMesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.32, 1), projMat(0xd8b0ff), 16);
    for (const m of [this.discMesh, this.rocketMesh, this.boltMesh, this.grenadeMesh, this.flakMesh, this.wellMesh]) { m.count = 0; m.frustumCulled = false; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.scene.add(m); }
    // vortex fields: pooled swirling shells
    this.fieldFx = Array.from({ length: 6 }, () => {
      const g = new THREE.Group();
      const shell = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 2), new THREE.MeshBasicMaterial({ color: 0xb06cff, wireframe: true, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
      const core = new THREE.Mesh(new THREE.SphereGeometry(0.5, 16, 10), new THREE.MeshBasicMaterial({ color: 0x1a0830, transparent: true, opacity: 0.85, depthWrite: false }));
      const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color: 0xb06cff, transparent: true, opacity: 0.8, depthWrite: false, blending: THREE.AdditiveBlending }));
      halo.scale.set(3.2, 3.2, 1);
      g.add(shell, core, halo); g.visible = false; this.scene.add(g);
      return { g, shell, core, halo, used: false };
    });
    // flash lights
    this.flashes = [0, 1, 2].map(() => { const l = new THREE.PointLight(0xffaa66, 0, 20, 2); l.userData = { t: 1, life: 0.1, peak: 0 }; this.scene.add(l); return l; });
    this._fi = 0;
    // grapple cables (one per pilot handle)
    // shockwave rings
    this.rings = Array.from({ length: 6 }, () => {
      const m = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 10), new THREE.MeshBasicMaterial({ color: 0xffc890, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }));
      m.visible = false; m.userData.t = 1; this.scene.add(m); return m;
    });
  }

  _flash(pos, color, peak, life, dist) {
    const l = this.flashes[this._fi++ % this.flashes.length];
    l.position.set(pos[0] ?? pos.x, pos[1] ?? pos.y, pos[2] ?? pos.z); l.color.set(color); l.distance = dist; l.userData.t = 0; l.userData.life = life; l.userData.peak = peak; l.intensity = peak;
  }

  // ---- pilots
  addPilot(pilot, team) {
    const mesh = buildPilotMesh(team || pilot.team);
    this.scene.add(mesh.group);
    const cable = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), new THREE.LineBasicMaterial({ color: 0xbff4ff, transparent: true, opacity: 0.9, toneMapped: false }));
    cable.frustumCulled = false; cable.visible = false; this.scene.add(cable);
    const h = { pilot, mesh, cable, visible: true, team: team || pilot.team, jetAcc: 0, aura: null };
    // power-up aura shell
    const aura = new THREE.Mesh(new THREE.SphereGeometry(1.15, 18, 12).scale(0.75, 1.15, 0.75), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
    aura.visible = false; this.scene.add(aura); h.aura = aura;
    this.pilots.push(h);
    return h;
  }
  setPilotVisible(h, v) { h.visible = !!v; h.mesh.setVisible(v); }
  removePilot(h) {
    const i = this.pilots.indexOf(h);
    if (i >= 0) this.pilots.splice(i, 1);
    for (const o of [h.mesh.group, h.cable, h.aura]) if (o) this.scene.remove(o);
  }

  _updatePilots(dt) {
    for (const h of this.pilots) {
      const s = h.pilot;
      h.mesh.animate(s, dt);
      h.mesh.group.visible = h.visible;
      // jet exhaust
      const jet = s.alive !== false && ((s.jetting || (s.anim && s.anim.jet > 0.5)));
      if (jet && dt > 0) {
        h.jetAcc += dt * 70;
        const bx = Math.sin(s.yaw) * 0.3, bz = Math.cos(s.yaw) * 0.3;
        while (h.jetAcc > 1) {
          h.jetAcc -= 1;
          const side = (Math.random() < 0.5 ? -1 : 1) * 0.12;
          const px = s.position.x + bx + Math.cos(s.yaw) * side, pz = s.position.z + bz - Math.sin(s.yaw) * side, py = s.position.y + (s.sliding ? 0.6 : 1.05);
          this.fire.emit(px, py, pz, bx * 2 + (Math.random() - 0.5) * 1.5, -8 - Math.random() * 5, bz * 2 + (Math.random() - 0.5) * 1.5, 0.16 + Math.random() * 0.1, 0.32, 0.08, 1.6, 0.9, 0.4, 1, 2, 0);
          if (Math.random() < 0.25) this.smoke.emit(px, py - 0.4, pz, (Math.random() - 0.5), -2.5, (Math.random() - 0.5), 0.7 + Math.random() * 0.4, 0.3, 1.4, 0.75, 0.68, 0.7, 0.25, 2, -0.5);
        }
      }
      // dash streak
      if (s.dashing || s.dashT > 0) for (let i = 0; i < 3; i++) this.lines.spark(s.position.x + (Math.random() - 0.5) * 0.6, s.position.y + 0.4 + Math.random() * 1.2, s.position.z + (Math.random() - 0.5) * 0.6, -s.velocity.x * 0.3, 0, -s.velocity.z * 0.3, 0.2, 0.6, 0.9, 1.2, 0.08, 0);
      // grapple cable
      const g = s.alive !== false && s.grapple;
      h.cable.visible = !!g && h.visible !== false || (!!g && h.firstPerson);
      if (g) {
        const arr = h.cable.geometry.attributes.position.array;
        const cy = Math.cos(s.yaw), sy = Math.sin(s.yaw);
        arr[0] = s.position.x - 0.3 * cy - 0.4 * sy; arr[1] = s.position.y + 1.25; arr[2] = s.position.z + 0.3 * sy - 0.4 * cy;
        arr[3] = g.ax; arr[4] = g.ay; arr[5] = g.az;
        h.cable.geometry.attributes.position.needsUpdate = true;
        h.cable.visible = true;
      }
      // power-up aura
      const over = s.overT > 0 || (s.pw & 1), aegis = s.aegis > 0 || (s.pw & 2), haste = s.hasteT > 0 || (s.pw & 4);
      const any = (over || aegis || haste) && s.alive !== false && h.visible;
      h.aura.visible = any;
      if (any) {
        h.aura.position.set(s.position.x, s.position.y + 0.95, s.position.z);
        h.aura.material.color.setHex(aegis ? POWER_COL.aegis : over ? POWER_COL.over : POWER_COL.haste);
        h.aura.material.opacity = 0.12 + 0.06 * Math.sin(this.time * 8);
      }
    }
  }

  // ---- combat fx hooks (DuelCombat.fx)
  get fxHooks() {
    return {
      tracer: (from, to, color, w) => this.tracer(from, to, color, w),
      beam: (from, to, charge, color) => this.beam(from, to, charge, color),
      muzzle: (pos, dir, color, w) => this.muzzle(pos, dir, color, w),
      impact: (pos, normal, color, w) => this.impact(pos, normal, color, w),
      explode: (pos, r, color, w) => this.explode(pos, r, color, w),
      bounce: (pos, n, color) => this.bounceFx(pos, n, color),
      laser: (from, to, ramp, color, shooter) => this.laser(from, to, ramp, color, shooter),
      zap: (pts, color) => this.zap(pts, color),
      field: (pos, r, color) => this.fieldOpen(pos, r, color),
      implode: (pos, r, color) => this.implode(pos, r, color),
    };
  }
  tracer(from, to, color, w) {
    _col.set(color);
    const a = [from.x, from.y, from.z];
    this.lines.seg(a, to, w === 'scatter' ? 0.09 : 0.07, _col.r * 1.6, _col.g * 1.6, _col.b * 1.6);
  }
  beam(from, to, charge, color) {
    const b = this.beams.find((x) => x.userData.t >= 1) || this.beams[0];
    _v1.set(to[0], to[1], to[2]);
    const len = from.distanceTo(_v1);
    b.position.copy(from); b.lookAt(_v1); b.scale.set(0.6 + charge * 0.8, 0.6 + charge * 0.8, len);
    b.userData.t = 0; b.userData.life = 0.35 + charge * 0.3; b.visible = true;
    b.userData.core.material.color.set(color); b.userData.glow.material.color.set(color);
    // spiral sparks along the beam
    _col.set(color);
    for (let i = 0; i < 24 * (0.4 + charge); i++) {
      const u = Math.random();
      this.fire.emit(from.x + (to[0] - from.x) * u, from.y + (to[1] - from.y) * u, from.z + (to[2] - from.z) * u, (Math.random() - 0.5) * 1.5, (Math.random() - 0.5) * 1.5, (Math.random() - 0.5) * 1.5, 0.35 + Math.random() * 0.3, 0.12, 0.02, _col.r * 1.4, _col.g * 1.4, _col.b * 1.4, 0.9, 1, 0);
    }
    this.impact(to, null, color, 'rail');
  }
  muzzle(pos, dir, color, w) {
    _col.set(color);
    const k = w === 'scatter' || w === 'swarm' ? 1.6 : w === 'rail' ? 1.4 : 1;
    this.fire.emit(pos.x, pos.y, pos.z, dir.x * 2, dir.y * 2, dir.z * 2, 0.06, 0.35 * k, 0.15, _col.r * 2, _col.g * 2, _col.b * 2, 1, 0, 0);
    for (let i = 0; i < 3 * k; i++) this.lines.spark(pos.x, pos.y, pos.z, dir.x * 16 + (Math.random() - 0.5) * 6, dir.y * 16 + (Math.random() - 0.5) * 6, dir.z * 16 + (Math.random() - 0.5) * 6, 0.07, _col.r * 1.6, _col.g * 1.6, _col.b * 1.6, 0.012, 0);
    if (pos.distanceToSquared(this.camera.position) < 900) this._flash(pos, color, 4 * k, 0.06, 8);
  }
  impact(pos, normal, color, w) {
    const n = normal || [0, 1, 0];
    _col.set(color);
    const k = w === 'disc' ? 1.4 : w === 'rail' ? 1.6 : 1;
    for (let i = 0; i < 8 * k; i++) {
      _v1.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(1.5).add(_v2.set(n[0], n[1], n[2])).normalize().multiplyScalar(4 + Math.random() * 8);
      this.lines.spark(pos[0], pos[1], pos[2], _v1.x, _v1.y, _v1.z, 0.15 + Math.random() * 0.25, _col.r * 1.8, _col.g * 1.8, _col.b * 1.8, 0.025, 10);
    }
    this.fire.emit(pos[0], pos[1], pos[2], 0, 0, 0, 0.12, 0.7 * k, 0.25, _col.r * 2, _col.g * 2, _col.b * 2, 1, 0, 0);
  }
  bounceFx(pos, n, color) {
    _col.set(color);
    for (let i = 0; i < 10; i++) {
      _v1.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).add(_v2.set(n[0], n[1], n[2])).normalize().multiplyScalar(5 + Math.random() * 6);
      this.lines.spark(pos[0], pos[1], pos[2], _v1.x, _v1.y, _v1.z, 0.2, _col.r * 2, _col.g * 2, _col.b * 2, 0.03, 4);
    }
    this.fire.emit(pos[0], pos[1], pos[2], 0, 0, 0, 0.15, 0.9, 0.3, _col.r * 2, _col.g * 2, _col.b * 2, 1, 0, 0);
  }
  /** Helix beam tick: a bright core plus two counter-rotating strands; thicker as the ramp builds. */
  laser(from, to, ramp, color, shooter) {
    _col.set(color);
    const a = [from.x, from.y, from.z];
    const dx = to[0] - from.x, dy = to[1] - from.y, dz = to[2] - from.z, L = Math.hypot(dx, dy, dz) || 1;
    const k = 1.2 + ramp * 1.2;
    this.lines.seg(a, to, 0.075, _col.r * k * 1.4, _col.g * k * 1.4, _col.b * k * 1.4);
    // perpendicular basis for the strands
    _v1.set(dx / L, dy / L, dz / L); _v2.set(0, 1, 0); if (Math.abs(_v1.y) > 0.9) _v2.set(1, 0, 0);
    _v3.crossVectors(_v1, _v2).normalize(); _v2.crossVectors(_v3, _v1).normalize();
    const n = Math.min(40, Math.max(6, Math.round(L / 1.2))), rad = 0.07 + ramp * 0.1, ph = this.time * 14;
    for (const sgn of [1, -1]) {
      let px = from.x, py = from.y, pz = from.z;
      for (let i = 1; i <= n; i++) {
        const u = i / n, ang = sgn * (u * L * 2.2 + ph), c = Math.cos(ang) * rad, sn = Math.sin(ang) * rad;
        const qx = from.x + dx * u + _v3.x * c + _v2.x * sn, qy = from.y + dy * u + _v3.y * c + _v2.y * sn, qz = from.z + dz * u + _v3.z * c + _v2.z * sn;
        this.lines.seg([px, py, pz], [qx, qy, qz], 0.07, _col.r * k, _col.g * k, _col.b * k);
        px = qx; py = qy; pz = qz;
      }
    }
    this.fire.emit(to[0], to[1], to[2], 0, 0, 0, 0.08, 0.35 + ramp * 0.5, 0.1, _col.r * 2, _col.g * 2, _col.b * 2, 1, 0, 0);
    this.fire.emit(from.x, from.y, from.z, 0, 0, 0, 0.06, 0.25 + ramp * 0.2, 0.1, _col.r * 2, _col.g * 2, _col.b * 2, 1, 0, 0);
    if (from.distanceToSquared(this.camera.position) < 900 && Math.random() < 0.3) this._flash(from, color, 2 + ramp * 3, 0.06, 6);
  }
  /** Storm Coil: jagged lightning through every link of the chain. */
  zap(pts, color) {
    _col.set(color);
    for (let s = 0; s < pts.length - 1; s++) {
      const a = pts[s], b = pts[s + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      for (let rep = 0; rep < 2; rep++) {
        const n = Math.max(3, Math.round(L / 1.1)), j = 0.25 + L * 0.02;
        let p = a;
        for (let i = 1; i <= n; i++) {
          const u = i / n, q = i === n ? b : [a[0] + (b[0] - a[0]) * u + (Math.random() - 0.5) * j, a[1] + (b[1] - a[1]) * u + (Math.random() - 0.5) * j, a[2] + (b[2] - a[2]) * u + (Math.random() - 0.5) * j];
          this.lines.seg(p, q, 0.11 + rep * 0.05, _col.r * 2.2, _col.g * 2.2, _col.b * 2.2);
          p = q;
        }
      }
      if (s > 0 || pts.length === 2) {
        for (let i = 0; i < 6; i++) this.lines.spark(b[0], b[1], b[2], (Math.random() - 0.5) * 10, (Math.random() - 0.5) * 10, (Math.random() - 0.5) * 10, 0.18, _col.r * 2, _col.g * 2, _col.b * 2, 0.02, 4);
        this.fire.emit(b[0], b[1], b[2], 0, 0, 0, 0.14, 1.1, 0.3, _col.r * 2.2, _col.g * 2.2, _col.b * 2.2, 1, 0, 0);
      }
    }
    this._flash(pts[pts.length - 1], color, 18, 0.1, 12);
  }
  fieldOpen(pos, r, color) {
    _col.set(color);
    for (let i = 0; i < 30; i++) {
      _v1.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize().multiplyScalar(2 + Math.random() * 4);
      this.fire.emit(pos[0], pos[1], pos[2], _v1.x, _v1.y, _v1.z, 0.4, 0.6, 0.1, _col.r * 1.6, _col.g * 1.6, _col.b * 1.6, 1, 2, 0);
    }
    this._flash(pos, color, 20, 0.3, r * 2);
  }
  implode(pos, r, color) {
    _col.set(color);
    for (let i = 0; i < 40; i++) {
      _v1.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize().multiplyScalar(6 + Math.random() * 12);
      this.lines.spark(pos[0], pos[1], pos[2], _v1.x, _v1.y, _v1.z, 0.3 + Math.random() * 0.3, _col.r * 2, _col.g * 2, _col.b * 2, 0.03, 0);
    }
    this.fire.emit(pos[0], pos[1], pos[2], 0, 0, 0, 0.3, 1.2, r * 1.6, _col.r * 2, _col.g * 2, _col.b * 2, 1, 0, 0);
    this._flash(pos, color, 45, 0.35, 22);
    const ring = this.rings.find((m) => m.userData.t >= 1) || this.rings[0];
    ring.position.set(pos[0], pos[1], pos[2]); ring.userData.t = 0; ring.userData.r = r; ring.visible = true; ring.material.color.set(color);
  }
  /** Active vortex fields (DuelCombat.fields): swirling shells shrinking toward the implosion, debris spiralling in. */
  drawFields(fields) {
    for (const f of this.fieldFx) f.used = false;
    let i = 0;
    for (const F of fields) {
      if (F.dead || i >= this.fieldFx.length) continue;
      const fx = this.fieldFx[i++]; fx.used = true;
      const u = F.age / F.life, R = 9 * (1 - u * 0.55);
      fx.g.visible = true; fx.g.position.set(F.p[0], F.p[1], F.p[2]);
      fx.shell.scale.setScalar(R * 0.6); fx.shell.rotation.y += 0.08; fx.shell.rotation.x += 0.03;
      fx.shell.material.opacity = 0.18 + 0.25 * u;
      fx.core.scale.setScalar(0.6 + u * 0.9);
      fx.halo.material.opacity = 0.5 + 0.4 * Math.sin(this.time * 20);
      if (Math.random() < 0.9) for (let k = 0; k < 3; k++) {
        const a = Math.random() * Math.PI * 2, e = (Math.random() - 0.5) * 2, d = R * (0.6 + Math.random() * 0.4);
        const px = F.p[0] + Math.cos(a) * d, py = F.p[1] + e * d * 0.5, pz = F.p[2] + Math.sin(a) * d;
        const sp = 1.5 / 0.45;
        this.lines.spark(px, py, pz, (F.p[0] - px) * sp - Math.sin(a) * 6, (F.p[1] - py) * sp, (F.p[2] - pz) * sp + Math.cos(a) * 6, 0.3, 1.2, 0.8, 2.0, 0.04, 0);
      }
    }
    for (const f of this.fieldFx) if (!f.used) f.g.visible = false;
  }
  explode(pos, r = 3.5, color = 0xffd04a, w = 'swarm') {
    if (w === 'flak') {
      // airburst: hot white core, dark shrapnel smoke, lots of fast fragments
      for (let i = 0; i < 34; i++) {
        _v1.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize().multiplyScalar(16 + Math.random() * 20);
        this.lines.spark(pos[0], pos[1], pos[2], _v1.x, _v1.y, _v1.z, 0.18 + Math.random() * 0.2, 2, 1.7, 1.1, 0.02, 6);
      }
      for (let i = 0; i < 8; i++) {
        _v1.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize().multiplyScalar(1 + Math.random() * 2);
        this.smoke.emit(pos[0], pos[1], pos[2], _v1.x, _v1.y, _v1.z, 0.9 + Math.random() * 0.5, 0.8, 2.6, 0.22, 0.2, 0.2, 0.75, 1.5, -0.2);
      }
      this.fire.emit(pos[0], pos[1], pos[2], 0, 0, 0, 0.12, 1.6, 2.8, 2.2, 2, 1.6, 1, 0, 0);
      this._flash(pos, 0xfff0c0, 30, 0.15, 16);
      return;
    }
    _col.set(color);
    for (let i = 0; i < 26; i++) {
      _v1.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize().multiplyScalar((1 + Math.random() * 5) * r / 3.5);
      this.fire.emit(pos[0], pos[1], pos[2], _v1.x, _v1.y, _v1.z, 0.3 + Math.random() * 0.35, 0.8, 2.6 * r / 3.5, 1.8, 1.1, 0.45, 1, 3, -1);
    }
    for (let i = 0; i < 10; i++) {
      _v1.set(Math.random() - 0.5, Math.random() * 0.8, Math.random() - 0.5).normalize().multiplyScalar(1 + Math.random() * 3);
      const g = 0.3 + Math.random() * 0.1;
      this.smoke.emit(pos[0], pos[1], pos[2], _v1.x, _v1.y, _v1.z, 1.2 + Math.random(), 1, 3.5, g * 1.4, g * 1.2, g * 1.25, 0.6, 1.5, -0.4);
    }
    for (let i = 0; i < 24; i++) {
      _v1.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize().multiplyScalar(10 + Math.random() * 16);
      this.lines.spark(pos[0], pos[1], pos[2], _v1.x, _v1.y, _v1.z, 0.3 + Math.random() * 0.4, 1.8, 1.2, 0.5, 0.03, 12);
    }
    this._flash(pos, 0xffa060, 40, 0.3, 20);
    const ring = this.rings.find((m) => m.userData.t >= 1) || this.rings[0];
    ring.position.set(pos[0], pos[1], pos[2]); ring.userData.t = 0; ring.userData.r = r; ring.visible = true; ring.material.color.set(color);
  }
  /** Pilot eliminated: hardlight burst. */
  deathBurst(pos, team) {
    const c = new THREE.Color(TEAM[team] ? TEAM[team].glow : 0xffffff);
    for (let i = 0; i < 40; i++) {
      _v1.set(Math.random() - 0.5, Math.random(), Math.random() - 0.5).normalize().multiplyScalar(3 + Math.random() * 8);
      this.fire.emit(pos.x, pos.y + 1, pos.z, _v1.x, _v1.y, _v1.z, 0.5 + Math.random() * 0.5, 0.25, 0.05, c.r * 2, c.g * 2, c.b * 2, 1, 2, 3);
    }
    this._flash([pos.x, pos.y + 1, pos.z], c, 30, 0.4, 14);
  }
  padLaunch(pos) {
    for (let i = 0; i < 16; i++) {
      const a = Math.random() * Math.PI * 2;
      this.fire.emit(pos.x + Math.cos(a) * 0.6, pos.y + 0.2, pos.z + Math.sin(a) * 0.6, Math.cos(a) * 2, 6 + Math.random() * 4, Math.sin(a) * 2, 0.4, 0.3, 0.05, 1.8, 1.1, 0.4, 1, 2, 0);
    }
  }
  barrierHit(pos) { this.barrierU.uFlash.value = 1; }
  landDust(pos, k = 1) {
    for (let i = 0; i < 8 * k; i++) {
      const a = Math.random() * Math.PI * 2;
      this.smoke.emit(pos.x, pos.y + 0.1, pos.z, Math.cos(a) * 3 * k, 0.4, Math.sin(a) * 3 * k, 0.5 + Math.random() * 0.3, 0.3, 1.2, 0.9, 0.85, 0.8, 0.35, 3, 0);
    }
  }

  drawProjectiles(list) {
    let nd = 0, nr = 0, nb = 0, ng = 0, nf = 0, nw = 0;
    for (const p of list) {
      if (p.dead) continue;
      _v1.copy(p.v).normalize();
      if (p.kind === 'disc' && nd < 32) {
        _q.setFromAxisAngle(_UP, p.spin);
        _m4.compose(p.p, _q, _s.set(1, 1, 1)); this.discMesh.setMatrixAt(nd++, _m4);
        if (Math.random() < 0.6) this.fire.emit(p.p.x, p.p.y, p.p.z, 0, 0, 0, 0.18, 0.5, 0.1, 1.4, 0.9, 1.8, 0.8, 0, 0);
      } else if (p.kind === 'rocket' && nr < 48) {
        _q.setFromUnitVectors(_v2.set(0, 0, 1), _v1);
        _m4.compose(p.p, _q, _s.set(1, 1, 1)); this.rocketMesh.setMatrixAt(nr++, _m4);
        this.fire.emit(p.p.x - _v1.x * 0.25, p.p.y - _v1.y * 0.25, p.p.z - _v1.z * 0.25, -_v1.x * 3, -_v1.y * 3, -_v1.z * 3, 0.12, 0.28, 0.05, 1.8, 1.2, 0.4, 1, 0, 0);
        if (Math.random() < 0.5) this.smoke.emit(p.p.x, p.p.y, p.p.z, (Math.random() - 0.5) * 0.4, 0.3, (Math.random() - 0.5) * 0.4, 0.8, 0.2, 0.8, 0.8, 0.78, 0.8, 0.35, 1, -0.3);
      } else if (p.kind === 'bolt' && nb < 64) {
        _q.setFromUnitVectors(_v2.set(0, 0, 1), _v1);
        _m4.compose(p.p, _q, _s.set(1, 1, 1)); this.boltMesh.setMatrixAt(nb++, _m4);
      } else if (p.kind === 'grenade' && ng < 32) {
        _q.setFromAxisAngle(_v2.set(1, 0, 0), p.spin * 0.4);
        const pulse = p.age > p.life - 0.4 ? 1 + 0.35 * Math.sin(p.age * 60) : 1;
        _m4.compose(p.p, _q, _s.set(pulse, pulse, pulse)); this.grenadeMesh.setMatrixAt(ng++, _m4);
        if (!p.rest || Math.random() < 0.3) this.fire.emit(p.p.x, p.p.y, p.p.z, 0, 0.5, 0, 0.2, 0.35, 0.05, 1.8, 0.7, 0.25, 0.9, 0, 0);
      } else if (p.kind === 'flak' && nf < 48) {
        _q.setFromUnitVectors(_v2.set(0, 0, 1), _v1);
        _m4.compose(p.p, _q, _s.set(1, 1, 1)); this.flakMesh.setMatrixAt(nf++, _m4);
        this.fire.emit(p.p.x, p.p.y, p.p.z, 0, 0, 0, 0.08, 0.3, 0.05, 1.8, 1.6, 1.0, 0.8, 0, 0);
      } else if (p.kind === 'well' && nw < 16) {
        _q.setFromAxisAngle(_UP, p.spin);
        _m4.compose(p.p, _q, _s.set(1, 1, 1)); this.wellMesh.setMatrixAt(nw++, _m4);
        for (let k = 0; k < 2; k++) { const a = p.spin + k * Math.PI; this.fire.emit(p.p.x + Math.cos(a) * 0.6, p.p.y, p.p.z + Math.sin(a) * 0.6, -Math.cos(a) * 2, 0, -Math.sin(a) * 2, 0.25, 0.3, 0.05, 1.2, 0.7, 2.0, 0.9, 0, 0); }
      }
    }
    this.discMesh.count = nd; this.rocketMesh.count = nr; this.boltMesh.count = nb;
    this.grenadeMesh.count = ng; this.flakMesh.count = nf; this.wellMesh.count = nw;
    if (ng) this.grenadeMesh.instanceMatrix.needsUpdate = true;
    if (nf) this.flakMesh.instanceMatrix.needsUpdate = true;
    if (nw) this.wellMesh.instanceMatrix.needsUpdate = true;
    if (nd) this.discMesh.instanceMatrix.needsUpdate = true;
    if (nr) this.rocketMesh.instanceMatrix.needsUpdate = true;
    if (nb) this.boltMesh.instanceMatrix.needsUpdate = true;
  }

  update(dt, focus) {
    dt = clamp(dt || 0, 0, 0.1);
    this.time += dt;
    this.skyU.uTime.value = this.time; this.cloudU.uTime.value = this.time;
    this.barrierU.uTime.value = this.time;
    if (this.liftU) this.liftU.uTime.value = this.time;
    // updraft motes rising through each column
    if (this.liftFx) for (const f of this.liftFx) {
      const L = f.L;
      if (this.camera.position.distanceToSquared(f.g.position) > 140 * 140) continue;
      f.acc += dt * (6 + (L.y1 - L.y0) * 0.4);
      while (f.acc > 1) {
        f.acc -= 1;
        const a = Math.random() * Math.PI * 2, d = Math.random() * L.r * 0.85;
        this.fire.emit(L.x + Math.cos(a) * d, L.y0 + 0.2, L.z + Math.sin(a) * d, 0, 13, 0, (L.y1 - L.y0 + 2) / 13, 0.16, 0.08, 0.6, 1.4, 1.8, 0.7, 0, 0);
      }
    }
    if (this.hazardRim) this.hazardRim.material.opacity = 0.65 + 0.35 * Math.sin(this.time * 5);
    this.barrierU.uFlash.value = Math.max(0, this.barrierU.uFlash.value - dt * 2.5);
    if (focus) this.barrierU.uFocus.value.copy(focus);
    this._updatePilots(dt);
    this.fire.update(dt); this.smoke.update(dt); this.lines.update(dt);
    for (const b of this.beams) {
      if (b.userData.t >= 1) { b.visible = false; continue; }
      b.userData.t = Math.min(1, b.userData.t + dt / b.userData.life);
      const a = 1 - b.userData.t;
      b.userData.core.material.opacity = a; b.userData.glow.material.opacity = a * 0.35;
      b.scale.x = b.scale.y = b.scale.x * (1 + dt * 0.8);
    }
    for (const l of this.flashes) {
      if (l.userData.t >= 1) { l.intensity = 0; continue; }
      l.userData.t = Math.min(1, l.userData.t + dt / l.userData.life);
      l.intensity = l.userData.peak * (1 - l.userData.t) ** 2;
    }
    for (const m of this.rings) {
      if (m.userData.t >= 1) { m.visible = false; continue; }
      m.userData.t = Math.min(1, m.userData.t + dt / 0.35);
      m.scale.setScalar(0.3 + m.userData.t * m.userData.r);
      m.material.opacity = (1 - m.userData.t) * 0.5;
    }
    // pads, items, power
    for (const f of this.padFx) {
      f.flash = Math.max(0, f.flash - dt * 3);
      for (const r of f.rises) {
        const u = (this.time * 0.8 + r.userData.o) % 1;
        r.position.y = 0.15 + u * 1.6; r.scale.setScalar(1 - u * 0.35);
        r.material.opacity = (1 - u) * (0.45 + f.flash);
      }
    }
    for (const f of this.itemFx) {
      f.t += dt;
      f.holo.rotation.y = f.t * 1.4; f.holo.position.y = 0.95 + Math.sin(f.t * 2.2) * 0.08;
      if (f.pop) { f.pop = Math.max(0, f.pop - dt * 2); f.holo.scale.setScalar(1 + f.pop * 0.6); }
      f.glow.material.opacity = 0.35 + 0.15 * Math.sin(f.t * 3);
    }
    const P = this.power;
    if (P.up) {
      P.orb.rotation.y += dt * 1.5; P.shell.rotation.y -= dt * 0.8; P.shell.rotation.x += dt * 0.5;
      P.orb.position.y = P.shell.position.y = P.glow.position.y = 1.3 + Math.sin(this.time * 2) * 0.12;
      this.powerBeamMat.opacity = 0.14 + 0.06 * Math.sin(this.time * 5);
    }
    for (const s of this.puffs) { s.position.x += s.userData.v * dt; if (s.position.x > 220) s.position.x = -220; }
  }

  render() {
    const cam = this.camera;
    this.cloudU.uCam.value.copy(cam.position);
    this.sunSprite.position.copy(cam.position).addScaledVector(this.sunDir, 900);
    const sc = this.renderer.domElement.height / (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2));
    this.fire.uniforms.uScale.value = sc; this.smoke.uniforms.uScale.value = sc;
    this.renderer.render(this.scene, cam);
  }

  resize() {
    const w = this.container.clientWidth || window.innerWidth, h = this.container.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h); this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }

  dispose() {
    window.removeEventListener('resize', this._onResize);
    this.scene.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => { if (m.map && m.map !== this.glowTex && m.map !== this.panelTex) m.map.dispose(); m.dispose(); });
    });
    this.glowTex.dispose(); this.panelTex.dispose();
    this.renderer.dispose();
    try { this.renderer.forceContextLoss(); } catch (_) {}
    if (this.renderer.domElement.parentNode) this.renderer.domElement.parentNode.removeChild(this.renderer.domElement);
  }
}

/** Merge boxes into one geometry with world-space UVs and vertex-color shading (top lighter, base grime). */
function boxesGeometry(boxes, kind) {
  const P = [], N = [], U = [], C = [], I = [];
  const base = new THREE.Color(KIND_COL[kind] || 0xcccccc);
  let v = 0;
  const s = kind === 'glass' ? 0.25 : 0.33;
  for (const b of boxes) {
    const { x0, y0, z0, x1, y1, z1 } = b;
    const tall = (y1 - y0) > 3;
    const top = base.clone().multiplyScalar(1.06), side = base.clone().multiplyScalar(0.92), low = base.clone().multiplyScalar(tall ? 0.62 : 0.8);
    const face = (pts, n, uv, cols) => {
      for (let k = 0; k < 4; k++) { P.push(...pts[k]); N.push(...n); U.push(...uv[k]); C.push(cols[k].r, cols[k].g, cols[k].b); }
      I.push(v, v + 1, v + 2, v, v + 2, v + 3); v += 4;
    };
    const sideCols = [low, low, side, side];
    face([[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]], [1, 0, 0], [[-z1 * s, y0 * s], [-z0 * s, y0 * s], [-z0 * s, y1 * s], [-z1 * s, y1 * s]], sideCols);
    face([[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], [-1, 0, 0], [[z0 * s, y0 * s], [z1 * s, y0 * s], [z1 * s, y1 * s], [z0 * s, y1 * s]], sideCols);
    face([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1], [[x0 * s, y0 * s], [x1 * s, y0 * s], [x1 * s, y1 * s], [x0 * s, y1 * s]], sideCols);
    face([[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]], [0, 0, -1], [[-x1 * s, y0 * s], [-x0 * s, y0 * s], [-x0 * s, y1 * s], [-x1 * s, y1 * s]], sideCols);
    face([[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]], [0, 1, 0], [[x0 * s, -z1 * s], [x1 * s, -z1 * s], [x1 * s, -z0 * s], [x0 * s, -z0 * s]], [top, top, top, top]);
    face([[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [0, -1, 0], [[0, 0], [1, 0], [1, 1], [0, 1]], [low, low, low, low]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
  g.setIndex(I);
  g.computeBoundingSphere();
  return g;
}

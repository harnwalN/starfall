// Background fleet engagement for the deep-space map: two original capital ships trading
// heavy cannon fire high above the play area, plus distant fighter squadrons dogfighting.
// Purely visual (no colliders, no gameplay effect). Few draw calls (instancing + pooled sprites).
import * as THREE from 'three';

const ACCORD = 0x4cc8ff, THRONE = 0xff5533;

function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

function glowTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d'); const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.25, 'rgba(255,230,190,0.85)');
  r.addColorStop(0.6, 'rgba(255,140,60,0.25)'); r.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = r; g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

// Box list -> one merged, vertex-coloured BufferGeometry (no addons needed).
function mergeBoxes(boxes) {
  const pos = [], col = [], nor = [], idx = [];
  let base = 0;
  const tmp = new THREE.Color();
  for (const b of boxes) {
    const g = new THREE.BoxGeometry(b.s[0], b.s[1], b.s[2]);
    const p = g.attributes.position, n = g.attributes.normal;
    tmp.set(b.c);
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i) + b.p[0], p.getY(i) + b.p[1], p.getZ(i) + b.p[2]);
      nor.push(n.getX(i), n.getY(i), n.getZ(i));
      const k = b.shade ? (0.85 + 0.3 * ((i * 7919) % 13) / 13) : 1;
      col.push(tmp.r * k, tmp.g * k, tmp.b * k);
    }
    for (let i = 0; i < g.index.count; i++) idx.push(g.index.getX(i) + base);
    base += p.count;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  out.setIndex(idx);
  return out;
}

// Accord "Bastion"-class carrier: long spine with ring modules and a forward command tower.
function accordCarrier(R) {
  const hull = 0x9aa3ab, dark = 0x4c545c, trim = 0x2f6c9a;
  const B = [];
  B.push({ p: [0, 0, 0], s: [70, 60, 900], c: hull, shade: 1 });            // spine
  B.push({ p: [0, -20, -380], s: [140, 40, 160], c: hull, shade: 1 });      // prow deck
  B.push({ p: [0, 70, -300], s: [40, 90, 60], c: dark, shade: 1 });         // command tower
  B.push({ p: [0, 125, -300], s: [90, 14, 30], c: hull });
  for (let i = 0; i < 5; i++) {                                              // ring modules
    const z = -180 + i * 120;
    B.push({ p: [0, 0, z], s: [200, 24, 50], c: hull, shade: 1 });
    B.push({ p: [0, 0, z], s: [30, 170, 50], c: hull, shade: 1 });
    B.push({ p: [0, 0, z], s: [204, 6, 54], c: trim });
  }
  for (const sx of [-1, 1]) B.push({ p: [sx * 60, 0, 420], s: [50, 50, 120], c: dark, shade: 1 }); // engine blocks
  for (let i = 0; i < 40; i++) B.push({ p: [(R() - 0.5) * 70, 30 + R() * 12, (R() - 0.5) * 820], s: [6 + R() * 14, 4 + R() * 10, 6 + R() * 20], c: dark, shade: 1 });
  return { geo: mergeBoxes(B), engines: [[-60, 0, 482], [60, 0, 482]], guns: Array.from({ length: 10 }, (_, i) => [((i % 2) ? 1 : -1) * 100, 14, -180 + Math.floor(i / 2) * 120]), engineColor: 0x66ccff };
}

// Throne "Dread"-class battleship: dark, tall-finned blade hull with a trailing reactor cluster.
function throneBattleship(R) {
  const hull = 0x3b3e44, dark = 0x232529, red = 0x8a2a1c;
  const B = [];
  B.push({ p: [0, 0, 0], s: [90, 50, 820], c: hull, shade: 1 });            // keel
  B.push({ p: [0, 60, 40], s: [30, 90, 600], c: hull, shade: 1 });          // dorsal blade
  B.push({ p: [0, -55, 60], s: [24, 70, 520], c: hull, shade: 1 });         // ventral blade
  for (const sx of [-1, 1]) {
    B.push({ p: [sx * 80, 0, 120], s: [70, 18, 360], c: dark, shade: 1 }); // side sponsons
    B.push({ p: [sx * 120, 0, 260], s: [20, 110, 90], c: hull, shade: 1 }); // fins
  }
  B.push({ p: [0, 0, -440], s: [50, 30, 80], c: dark, shade: 1 });          // ram prow
  B.push({ p: [0, 0, 440], s: [120, 90, 80], c: dark, shade: 1 });          // reactor cluster
  for (let i = 0; i < 6; i++) B.push({ p: [0, 108, -200 + i * 90], s: [34, 4, 30], c: red });
  for (let i = 0; i < 40; i++) B.push({ p: [(R() - 0.5) * 90, 26 + R() * 8, (R() - 0.5) * 760], s: [6 + R() * 12, 4 + R() * 8, 6 + R() * 18], c: dark, shade: 1 });
  return { geo: mergeBoxes(B), engines: [[-35, 20, 482], [35, 20, 482], [0, -20, 482]], guns: Array.from({ length: 10 }, (_, i) => [((i % 2) ? 1 : -1) * 110, 12, -160 + Math.floor(i / 2) * 110]), engineColor: 0xff7744 };
}

export class FleetBattle {
  constructor(scene, seed = 1337) {
    const R = rng(seed ^ 0xF1EE7);
    this.scene = scene;
    this.group = new THREE.Group();
    scene.add(this.group);
    this.time = 0;
    const tex = this.tex = glowTexture();

    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0.45 });
    const mk = (def, pos, yaw, team) => {
      const m = new THREE.Mesh(def.geo, mat);
      m.position.copy(pos); m.rotation.y = yaw;
      this.group.add(m);
      for (const e of def.engines) {
        const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, color: def.engineColor, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false }));
        s.position.set(e[0], e[1], e[2]); s.scale.setScalar(140); m.add(s);
      }
      // hull windows / running lights
      const lights = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(
        Array.from({ length: 220 }, () => [(R() - 0.5) * 90, (R() - 0.3) * 60, (R() - 0.5) * 860]).flat(), 3)),
        new THREE.PointsMaterial({ color: team === 'blue' ? 0xbfe8ff : 0xffb08a, size: 3, sizeAttenuation: true, fog: false }));
      m.add(lights);
      return { mesh: m, def, team };
    };
    // Far above and to the sides of the arena; parallel, broadside to broadside.
    this.ships = [
      mk(accordCarrier(R), new THREE.Vector3(-5200, 2600, 1200), 0.12, 'blue'),
      mk(throneBattleship(R), new THREE.Vector3(5400, 3000, -900), Math.PI + 0.1, 'red'),
    ];

    // heavy cannon bolts (instanced, additive)
    this.MAXB = 160;
    const bg = new THREE.CylinderGeometry(1, 1, 1, 6, 1, true); bg.rotateX(Math.PI / 2);
    this.boltMesh = new THREE.InstancedMesh(bg, new THREE.MeshBasicMaterial({ color: 0xffffff, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, fog: false, toneMapped: false }), this.MAXB);
    this.boltMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(this.MAXB * 3), 3);
    this.boltMesh.frustumCulled = false;
    this.group.add(this.boltMesh);
    this.bolts = Array.from({ length: this.MAXB }, () => ({ on: false, p: new THREE.Vector3(), v: new THREE.Vector3(), t: 0, life: 0, c: new THREE.Color(), len: 90, w: 3, target: null }));

    // explosion flashes (pooled sprites)
    this.flashes = Array.from({ length: 40 }, () => {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, color: 0xffc890, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0, fog: false }));
      s.visible = true; s.scale.setScalar(1); this.group.add(s);
      return { s, t: 1, dur: 1, size: 100 };
    });
    this._fi = 0;

    // distant fighter squadrons (instanced darts with engine glow points)
    this.NF = 48;
    const fg = new THREE.ConeGeometry(4, 16, 4); fg.rotateX(-Math.PI / 2);
    this.fighters = new THREE.InstancedMesh(fg, new THREE.MeshStandardMaterial({ color: 0x777b80, roughness: 0.6, metalness: 0.5 }), this.NF);
    this.fighters.frustumCulled = false;
    this.group.add(this.fighters);
    this.fdata = Array.from({ length: this.NF }, (_, i) => ({
      team: i % 2 ? 'red' : 'blue',
      c: new THREE.Vector3((R() - 0.5) * 3000, 2300 + R() * 900, (R() - 0.5) * 2600),
      ax: 500 + R() * 900, ay: 120 + R() * 300, az: 400 + R() * 900,
      w: 0.12 + R() * 0.12, ph: R() * 6.28, ph2: R() * 6.28, cool: R() * 3,
    }));
    this.fGlow = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(this.NF * 3), 3))
      .setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(this.NF * 3), 3)),
      new THREE.PointsMaterial({ size: 14, map: tex, vertexColors: true, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false }));
    this.fGlow.frustumCulled = false;
    this.group.add(this.fGlow);
    const gc = this.fGlow.geometry.attributes.color;
    this.fdata.forEach((f, i) => { const c = new THREE.Color(f.team === 'blue' ? 0x66ccff : 0xff7744); gc.setXYZ(i, c.r, c.g, c.b); });

    this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion(); this._s = new THREE.Vector3();
    this._a = new THREE.Vector3(); this._b = new THREE.Vector3(); this._Z = new THREE.Vector3(0, 0, 1);
    this._volley = 0.5;
    this.R = R;
  }

  _flash(pos, size, dur, color) {
    const f = this.flashes[this._fi++ % this.flashes.length];
    f.s.position.copy(pos); f.t = 0; f.dur = dur; f.size = size;
    f.s.material.color.set(color ?? 0xffc890);
  }

  _fire(from, to, color, speed, len, w) {
    const b = this.bolts.find((x) => !x.on);
    if (!b) return;
    b.on = true; b.p.copy(from); b.v.subVectors(to, from);
    const d = b.v.length(); b.v.multiplyScalar(speed / d);
    b.life = d / speed; b.t = 0; b.c.set(color); b.len = len; b.w = w; b.target = to.clone();
  }

  _gunWorld(ship, i, out) {
    const g = ship.def.guns[i % ship.def.guns.length];
    return out.set(g[0], g[1], g[2]).applyMatrix4(ship.mesh.matrixWorld);
  }

  update(dt) {
    const R = this.R;
    this.time += dt;
    const [A, T] = this.ships;
    for (const s of this.ships) s.mesh.updateMatrixWorld();

    // capital volleys
    this._volley -= dt;
    if (this._volley <= 0) {
      this._volley = 0.35 + R() * 0.9;
      const shooter = R() < 0.5 ? A : T, target = shooter === A ? T : A;
      const n = 2 + Math.floor(R() * 4);
      for (let i = 0; i < n; i++) {
        const from = this._gunWorld(shooter, Math.floor(R() * 10), new THREE.Vector3());
        const to = new THREE.Vector3((R() - 0.5) * 120, (R() - 0.3) * 80, (R() - 0.5) * 800).applyMatrix4(target.mesh.matrixWorld);
        this._fire(from, to, shooter.team === 'blue' ? ACCORD : THRONE, 2200 + R() * 600, 140, 5);
      }
    }

    // fighters
    const fd = this.fdata, gp = this.fGlow.geometry.attributes.position;
    for (let i = 0; i < this.NF; i++) {
      const f = fd[i], t = this.time * f.w;
      const x = f.c.x + Math.sin(t + f.ph) * f.ax, y = f.c.y + Math.sin(t * 1.7 + f.ph2) * f.ay, z = f.c.z + Math.cos(t * 0.8 + f.ph) * f.az;
      const dx = Math.cos(t + f.ph) * f.ax * f.w, dy = Math.cos(t * 1.7 + f.ph2) * 1.7 * f.ay * f.w, dz = -Math.sin(t * 0.8 + f.ph) * 0.8 * f.az * f.w;
      this._a.set(x, y, z); this._b.set(dx, dy, dz).normalize();
      this._q.setFromUnitVectors(this._Z, this._b);
      this._m.compose(this._a, this._q, this._s.set(1, 1, 1));
      this.fighters.setMatrixAt(i, this._m);
      gp.setXYZ(i, x - this._b.x * 9, y - this._b.y * 9, z - this._b.z * 9);
      f.cool -= dt;
      if (f.cool <= 0) {
        f.cool = 0.6 + R() * 2.5;
        const to = this._a.clone().addScaledVector(this._b, 600).add(new THREE.Vector3((R() - 0.5) * 200, (R() - 0.5) * 200, (R() - 0.5) * 200));
        this._fire(this._a, to, f.team === 'blue' ? ACCORD : THRONE, 900, 26, 0.9);
        if (R() < 0.06) this._flash(to, 120 + R() * 80, 0.9, 0xffb070); // a distant fighter goes down
      }
    }
    this.fighters.instanceMatrix.needsUpdate = true;
    gp.needsUpdate = true;

    // bolts
    let n = 0;
    for (const b of this.bolts) {
      if (!b.on) continue;
      b.t += dt;
      b.p.addScaledVector(b.v, dt);
      if (b.t >= b.life) {
        b.on = false;
        if (b.len > 60) this._flash(b.target, 160 + R() * 120, 0.6 + R() * 0.4, R() < 0.5 ? 0xffd2a0 : 0xffa060);
        continue;
      }
      this._a.copy(b.v).normalize();
      this._q.setFromUnitVectors(this._Z, this._a);
      this._b.copy(b.p).addScaledVector(this._a, -b.len * 0.5);
      this._m.compose(this._b, this._q, this._s.set(b.w, b.w, b.len));
      this.boltMesh.setMatrixAt(n, this._m);
      this.boltMesh.setColorAt(n, b.c);
      n++;
    }
    this.boltMesh.count = n;
    this.boltMesh.instanceMatrix.needsUpdate = true;
    this.boltMesh.instanceColor.needsUpdate = true;

    // flashes
    for (const f of this.flashes) {
      if (f.t >= f.dur) { f.s.material.opacity = 0; continue; }
      f.t += dt;
      const k = f.t / f.dur;
      f.s.material.opacity = Math.max(0, 1 - k) * 0.95;
      f.s.scale.setScalar(f.size * (0.4 + k * 1.2));
    }
  }

  dispose() {
    this.scene.remove(this.group);
  }
}

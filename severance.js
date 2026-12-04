// severance.js — CAMPAIGN: SEVERANCE. Original 3-phase superweapon mission for STARFALL.
//
// The Hollow Throne's Severance Engine — a ~2.9 km ring of reactors and guns — is charging to split the
// crust of the Accord world Merrow. You fly Halberd Four with three AI wingmen.
//   PHASE 1 INTERCEPT   — run down cell couriers (fast, unarmed, evasive) before they dock. Every cell that
//                         docks lights a ring segment and shortens the phase-3 countdown.
//   PHASE 2 SHIELD BREAK— four pylons hold a shield sheath around the ring. Their armour faces the ring;
//                         the vents can only be hit from outside / above.
//   PHASE 3 CORE DIVE   — dive into the channel on the ring's inner face and kill three shuttered core nodes
//                         (cover plates block shots from the open side), chased by interceptors.
//   ESCAPE              — the ring destabilizes: get 4 km clear in 30 s.
// Death -> RETRY PHASE (checkpoint at the start of the current phase) or QUIT.
//
// Ring collision is analytic and matches the visible lathe geometry; it is merged into world.collide
// so ships, AI and lasers all respect it.
import * as THREE from 'three';
import { MissionUI, MissionAudio, gradeFor, fmtTime, WINGMAN_PROF, onSix } from './campaign.js';

const DEG = Math.PI / 180;
// ring cross-section (r = distance from ring axis, h = along axis)
const R_IN = 1300, R_OUT = 1460, HALF_H = 95;
const CH_DEPTH = 70, CH_HALF = 34;
const SPOKES = 4, SPOKE_HALF_W = 34, SPOKE_HALF_H = 40;
const HUB_R = 190, HUB_HALF_H = 140;
const R_MID = 1380;                       // ring-body centre radius (shield sheath / escape distance)
const SHEATH_R = 178;                     // shield sheath tube radius
const DOCK_R = 1720;                      // courier docking ports (outside the sheath)
const PYLON_R = 1425, PYLON_H = 270, PYLON_HP = 300, PYLON_HEAD = 30;
const TURRET_HP = 70, TURRET_RANGE = 1500, TURRET_COOL = 1.3, TURRET_DMG = 6, TURRET_BOLT = 650;
const NODES = 3, NODE_HP = 300, NODE_SHIELD = 120, NODE_REGEN = 10, NODE_REGEN_DELAY = 6;
const SHUTTER_PERIOD = 7.5, SHUTTER_CLOSED = 2.2;
const COURIERS = 6;
const ESCAPE_TIME = 30, ESCAPE_DIST = 4000;
const BASE_COUNTDOWN = 150, CHARGE_PER_CELL = 15, MIN_COUNTDOWN = 75;

export const SEVERANCE_CENTER = new THREE.Vector3(0, 600, -12000);

const VS_HEAD = '#include <common>\n#include <logdepthbuf_pars_vertex>\n';
const VS_TAIL = '\n#include <logdepthbuf_vertex>\n';
const FS_HEAD = '#include <common>\n#include <logdepthbuf_pars_fragment>\n';
const FS_TAIL = '\n#include <logdepthbuf_fragment>\n';

function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _c = new THREE.Color();

// Shootable / targetable station part. combat treats it as a "remote" target; damage is applied here.
class StationTarget {
  constructor(kind, name, pos, hp, shield = 0, len = 30) {
    this.kind = kind; this.isMissionTarget = true; this.customImpact = true;
    this.position = pos.clone(); this.velocity = new THREE.Vector3(); this.quaternion = new THREE.Quaternion();
    this.spec = { key: kind.toUpperCase(), name, length: len, shieldMax: shield, hullMax: hp };
    this.displayName = name;
    this.health = hp; this.shields = shield; this.alive = true; this.team = 'red';
    this._lastHit = -99;
  }
  get forward() { return new THREE.Vector3(0, 0, -1).applyQuaternion(this.quaternion); }
  get speed() { return 0; }
  hurt(amount, t) {
    if (!this.alive) return { shield: 0, hull: 0 };
    this._lastHit = t;
    const s = Math.min(this.shields, amount); this.shields -= s;
    const h = amount - s; this.health -= h;
    if (this.health <= 0) { this.health = 0; this.alive = false; }
    return { shield: s, hull: h };
  }
}

const WING = [
  { callsign: 'VARRO', key: 'LANCER', title: 'HALBERD LEAD' },
  { callsign: 'ODDY', key: 'KESTREL', title: 'HALBERD TWO' },
  { callsign: 'BRANNOCK', key: 'LANCER', title: 'HALBERD THREE' },
];
const PHASE_NAMES = { 1: 'PHASE 1 · INTERCEPT', 2: 'PHASE 2 · SHIELD BREAK', 3: 'PHASE 3 · CORE DIVE', 4: 'PHASE 3 · ESCAPE' };

export class SeveranceCampaign {
  /**
   * hooks: { respawn(pos, quat), restart(), menu() }
   */
  constructor({ world, combat, player, audio, hooks = {}, skipBriefing = false }) {
    this.world = world; this.combat = combat; this.player = player; this.hooks = hooks;
    this.audio = audio; this.sfx = new MissionAudio(audio);
    this.handlesDeath = true; this.noWaves = true; this.kind = 'severance';
    this.C = SEVERANCE_CENTER.clone();
    this.R = rng(9157);
    this.t = 0; this.phase = 0; this.phaseT = 0; this.state = 'briefing';
    this.docked = 0; this.stopped = 0; this.tailKills = 0; this.dmgTaken = 0; this.retries = 0; this.bonus = 0;
    this.couriers = []; this.courierLog = []; this.waveIdx = 0; this.nextWaveT = 0;
    this.chasers = 0; this.reinforce = 0;
    this.phaseStartT = 0; this.missionTime = 0;
    this.group = new THREE.Group(); this.group.position.copy(this.C);
    world.scene.add(this.group);

    this._buildStation();
    this._buildSegments();
    this._buildSheath();
    this._buildPylons();
    this._buildTurrets();
    this._buildNodes();
    this._buildBeam();
    this.ui = new MissionUI();

    // merge station collision into the world (ships, AI and lasers all use world.collide)
    this._origCollide = world.collide.bind(world);
    world.collide = (p, r) => this._origCollide(p, r) || this.collide(p, r);

    combat.preferRemotes = false;
    combat.arena.center.copy(this.C); combat.arena.radius = 9500;
    for (const t of this.turrets) combat.addRemote(t.proxy, null);

    this._prevOnEvent = combat.onEvent;
    combat.onEvent = (type, d) => this._onEvent(type, d);

    this._placePlayer(1);
    if (skipBriefing) this._startPhase(1, true);
    else this._briefing();
  }

  get blocking() { return this.ui.cardOpen; }

  // ======================= collision (analytic) =======================
  collide(p, r = 0) {
    const dx = p.x - this.C.x, dy = p.y - this.C.y, dz = p.z - this.C.z;
    // pylon heads + masts
    for (const py of this.pylons || []) {
      if (!py.proxy.alive) continue;
      const hx = p.x - py.head.x, hy = p.y - py.head.y, hz = p.z - py.head.z;
      if (hx * hx + hy * hy + hz * hz < (PYLON_HEAD + 6 + r) ** 2) return true;
      const mz = Math.abs(dz) - HALF_H;
      if (mz > 0 && mz < PYLON_H && Math.sign(dz) === py.face) {
        const mx = p.x - py.head.x, my = p.y - py.head.y;
        if (mx * mx + my * my < (12 + r) ** 2) return true;
      }
    }
    if (Math.abs(dz) > HUB_HALF_H + r + 10 && Math.abs(dz) > HALF_H + r) return false;
    const rad = Math.hypot(dx, dy);
    if (rad > R_IN - r && rad < R_OUT + r && Math.abs(dz) < HALF_H + r) {
      const inChannel = rad < R_IN + CH_DEPTH - r && Math.abs(dz) < CH_HALF - r;
      if (!inChannel) return true;
    }
    if (this.state === 'gone') return false;
    if (rad < HUB_R + r && Math.abs(dz) < HUB_HALF_H + r) return true;
    if (Math.abs(dz) < SPOKE_HALF_H + r && rad > HUB_R - 5 && rad < R_IN + 5) {
      for (let i = 0; i < SPOKES; i++) {
        const a = (i / SPOKES) * Math.PI * 2 + Math.PI / 4;
        const ux = Math.cos(a), uy = Math.sin(a);
        const along = dx * ux + dy * uy;
        const perp = Math.abs(-dx * uy + dy * ux);
        if (along > 0 && perp < SPOKE_HALF_W + r) return true;
      }
    }
    return false;
  }
  // distance from the ring body's centre circle (escape + shield sheath)
  ringDist(p) {
    const dx = p.x - this.C.x, dy = p.y - this.C.y, dz = p.z - this.C.z;
    return Math.hypot(Math.hypot(dx, dy) - R_MID, dz);
  }
  inChannel(p) {
    const dx = p.x - this.C.x, dy = p.y - this.C.y, dz = p.z - this.C.z;
    const rad = Math.hypot(dx, dy);
    return Math.abs(dz) < CH_HALF + 10 && rad > R_IN - 60 && rad < R_IN + CH_DEPTH;
  }
  _local(angle, r, z, out = new THREE.Vector3()) { return out.set(Math.cos(angle) * r, Math.sin(angle) * r, z).add(this.C); }

  // ======================= visuals =======================
  _buildStation() {
    const hull = new THREE.MeshStandardMaterial({ color: 0x3a3d44, roughness: 0.7, metalness: 0.55 });
    const dark = this.darkMat = new THREE.MeshStandardMaterial({ color: 0x1d1f24, roughness: 0.8, metalness: 0.5 });
    const prof = [
      [R_IN, -HALF_H], [R_OUT, -HALF_H], [R_OUT, HALF_H], [R_IN, HALF_H],
      [R_IN, CH_HALF], [R_IN + CH_DEPTH, CH_HALF], [R_IN + CH_DEPTH, -CH_HALF], [R_IN, -CH_HALF], [R_IN, -HALF_H],
    ].map(([r, h]) => new THREE.Vector2(r, h));
    const lathe = new THREE.LatheGeometry(prof, 180);
    lathe.rotateX(Math.PI / 2);
    this.ringMesh = new THREE.Mesh(lathe, hull);
    this.group.add(this.ringMesh);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(HUB_R, HUB_R, HUB_HALF_H * 2, 48), dark);
    hub.rotation.x = Math.PI / 2; this.group.add(hub);
    this.coreMat = new THREE.MeshBasicMaterial({ color: 0xff4422, transparent: true, opacity: 0.4, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    const core = new THREE.Mesh(new THREE.SphereGeometry(HUB_R * 0.62, 32, 16), this.coreMat);
    core.position.z = -(HUB_HALF_H + 10); core.scale.z = 0.35; this.group.add(core);
    this.core = core;
    this.structure = [this.ringMesh, hub, core];
    for (let i = 0; i < SPOKES; i++) {
      const a = (i / SPOKES) * Math.PI * 2 + Math.PI / 4;
      const len = R_IN - HUB_R + 10;
      const sp = new THREE.Mesh(new THREE.BoxGeometry(len, SPOKE_HALF_W * 2, SPOKE_HALF_H * 2), hull);
      sp.position.set(Math.cos(a) * (HUB_R + len / 2 - 5), Math.sin(a) * (HUB_R + len / 2 - 5), 0);
      sp.rotation.z = a;
      this.group.add(sp); this.structure.push(sp);
    }
    const R = this.R;
    const n = 700;
    const greeb = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), dark, n);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), pos = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      const a = R() * Math.PI * 2;
      const face = R() < 0.5 ? 1 : -1;
      const rr = R_IN + 8 + R() * (R_OUT - R_IN - 16);
      pos.set(Math.cos(a) * rr, Math.sin(a) * rr, face * (HALF_H + 3));
      q.setFromAxisAngle(new THREE.Vector3(0, 0, 1), a);
      s.set(10 + R() * 40, 6 + R() * 20, 4 + R() * 8);
      m.compose(pos, q, s); greeb.setMatrixAt(i, m);
    }
    this.group.add(greeb); this.structure.push(greeb);
    const lights = [];
    for (let i = 0; i < 360; i++) {
      const a = (i / 360) * Math.PI * 2;
      for (const side of [-1, 1]) lights.push(Math.cos(a) * (R_IN + 4), Math.sin(a) * (R_IN + 4), side * (CH_HALF - 3));
    }
    const lg = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(lights, 3));
    this.chanLights = new THREE.Points(lg, new THREE.PointsMaterial({ color: 0xff7a4a, size: 5, sizeAttenuation: true, fog: false }));
    this.group.add(this.chanLights); this.structure.push(this.chanLights);
    const rim = [];
    for (let i = 0; i < 120; i++) { const a = (i / 120) * Math.PI * 2; rim.push(Math.cos(a) * (R_OUT + 2), Math.sin(a) * (R_OUT + 2), 0); }
    this.rimMat = new THREE.PointsMaterial({ color: 0xff3020, size: 9, sizeAttenuation: true, fog: false });
    const rimPts = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(rim, 3)), this.rimMat);
    this.group.add(rimPts); this.structure.push(rimPts);
    // docking ports (where couriers deliver cells)
    this.docks = [];
    const dockMat = new THREE.MeshStandardMaterial({ color: 0x55585e, roughness: 0.6, metalness: 0.6 });
    this.dockLightMat = new THREE.MeshBasicMaterial({ color: 0xffa040, toneMapped: false });
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      const arm = new THREE.Mesh(new THREE.BoxGeometry(DOCK_R - R_OUT + 20, 24, 24), dockMat);
      arm.position.set(Math.cos(a) * (R_OUT + (DOCK_R - R_OUT) / 2), Math.sin(a) * (R_OUT + (DOCK_R - R_OUT) / 2), 0);
      arm.rotation.z = a; this.group.add(arm); this.structure.push(arm);
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(10, 10, 8), this.dockLightMat);
      lamp.position.set(Math.cos(a) * (DOCK_R + 14), Math.sin(a) * (DOCK_R + 14), 0); this.group.add(lamp); this.structure.push(lamp);
      this.docks.push({ angle: a, pos: this._local(a, DOCK_R + 40, 0) });
    }
  }

  // six charge segments on the front face: one lights for every courier that docks
  _buildSegments() {
    this.segments = [];
    for (let i = 0; i < COURIERS; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: 0x401810, toneMapped: false });
      const arc = (Math.PI * 2) / COURIERS * 0.8;
      const g = new THREE.TorusGeometry(R_IN + 115, 7, 6, 40, arc);
      const m = new THREE.Mesh(g, mat);
      m.rotation.z = (i / COURIERS) * Math.PI * 2 + 0.1 * Math.PI / COURIERS;
      m.position.z = HALF_H + 4;
      const m2 = m.clone(); m2.position.z = -HALF_H - 4;
      this.group.add(m, m2); this.structure.push(m, m2);
      this.segments.push({ mat, lit: false });
    }
  }

  _buildSheath() {
    const g = new THREE.TorusGeometry(R_MID, SHEATH_R, 28, 220);
    this.sheathU = { uTime: { value: 0 }, uCollapse: { value: 0 }, uColor: { value: new THREE.Color(0xff6a3a) }, uHit: { value: 0 } };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.sheathU, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      vertexShader: VS_HEAD + `varying vec3 vN; varying vec3 vV; varying vec3 vP;
        void main(){ vP = position; vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; ${VS_TAIL} }`,
      fragmentShader: FS_HEAD + `uniform float uTime; uniform float uCollapse; uniform float uHit; uniform vec3 uColor;
        varying vec3 vN; varying vec3 vV; varying vec3 vP;
        float h3(vec3 p){ p = fract(p * 0.3183099 + vec3(0.1,0.2,0.3)); p *= 17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
        float n3(vec3 x){ vec3 i = floor(x); vec3 f = fract(x); f = f*f*(3.0-2.0*f);
          return mix(mix(mix(h3(i),h3(i+vec3(1,0,0)),f.x),mix(h3(i+vec3(0,1,0)),h3(i+vec3(1,1,0)),f.x),f.y),
                     mix(mix(h3(i+vec3(0,0,1)),h3(i+vec3(1,0,1)),f.x),mix(h3(i+vec3(0,1,1)),h3(i+vec3(1,1,1)),f.x),f.y),f.z); }
        void main(){
          float fr = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.2);
          float n = n3(vP * 0.006 + vec3(0.0, 0.0, uTime * 0.15)) * 0.6 + n3(vP * 0.02) * 0.4;
          float grid = smoothstep(0.93, 1.0, abs(sin(atan(vP.y, vP.x) * 360.0))) + smoothstep(0.94, 1.0, abs(sin(vP.z * 0.09)));
          float flick = 1.0 + uCollapse * 2.0 * step(0.5, fract(uTime * 13.0));
          if (n < uCollapse * 1.15 - 0.05) discard;
          float edge = uCollapse > 0.0 ? smoothstep(0.08, 0.0, n - (uCollapse * 1.15 - 0.05)) : 0.0;
          float a = (0.035 + fr * 0.4 + grid * 0.06 + n * 0.05 + uHit * 0.25) * flick;
          gl_FragColor = vec4(uColor * (a + edge * 2.5), clamp(a + edge, 0.0, 1.0)); ${FS_TAIL} }`,
    });
    this.sheath = new THREE.Mesh(g, mat);
    this.sheath.renderOrder = 4;
    this.group.add(this.sheath);
  }

  // four shield pylons on the faces: tall mast + emitter head. Weak vent faces outward + "up" (face normal).
  _buildPylons() {
    this.pylons = [];
    const mastMat = new THREE.MeshStandardMaterial({ color: 0x45484f, roughness: 0.6, metalness: 0.65 });
    const armMat = new THREE.MeshStandardMaterial({ color: 0x2a2c31, roughness: 0.5, metalness: 0.7 });
    const defs = [[Math.PI / 2, 1, 'A'], [-Math.PI / 2, 1, 'B'], [0, -1, 'C'], [Math.PI, -1, 'D']];
    for (const [a, face, letter] of defs) {
      const out = new THREE.Vector3(Math.cos(a), Math.sin(a), 0);
      const faceN = new THREE.Vector3(0, 0, face);
      const headLocal = new THREE.Vector3(out.x * PYLON_R, out.y * PYLON_R, face * (HALF_H + PYLON_H));
      const head = headLocal.clone().add(this.C);
      const weakN = out.clone().multiplyScalar(0.85).addScaledVector(faceN, 0.5).normalize();
      const g = new THREE.Group(); g.position.copy(headLocal); this.group.add(g);
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(9, 14, PYLON_H, 10), mastMat);
      mast.rotation.x = Math.PI / 2; mast.position.z = -face * PYLON_H / 2; g.add(mast);
      // armoured shell (faces the ring centre) + exposed glowing vent on the outer/upper side
      const shell = new THREE.Mesh(new THREE.SphereGeometry(PYLON_HEAD, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.62), armMat);
      shell.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), weakN.clone().negate());
      g.add(shell);
      const ventMat = new THREE.MeshBasicMaterial({ color: 0xff8a3a, toneMapped: false });
      const vent = new THREE.Mesh(new THREE.SphereGeometry(PYLON_HEAD * 0.82, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.42), ventMat);
      vent.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), weakN);
      g.add(vent);
      // emitter beam: head down to the sheath
      const beamMat = new THREE.MeshBasicMaterial({ color: 0xff6a3a, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
      const beam = new THREE.Mesh(new THREE.CylinderGeometry(3, 3, PYLON_H - 40, 6, 1, true), beamMat);
      beam.rotation.x = Math.PI / 2; beam.position.copy(out).multiplyScalar(-(PYLON_R - R_MID) * 0.5); beam.position.z = -face * (PYLON_H / 2 + 20);
      g.add(beam);
      const proxy = new StationTarget('pylon', `SHIELD PYLON ${letter}`, head, PYLON_HP, 0, PYLON_HEAD * 2.2);
      this.pylons.push({ letter, angle: a, face, out, weakN, head, g, vent, ventMat, beam, proxy, msgT: -99 });
    }
  }

  _buildTurrets() {
    this.turrets = [];
    const mat = new THREE.MeshStandardMaterial({ color: 0x55585e, roughness: 0.6, metalness: 0.6 });
    const barrelMat = new THREE.MeshStandardMaterial({ color: 0x222428, roughness: 0.5, metalness: 0.7 });
    const eyeMat = new THREE.MeshBasicMaterial({ color: 0xff3020, toneMapped: false });
    let k = 0;
    for (const py of this.pylons) {
      for (const off of [-0.07, 0.07, 0]) {
        const a = py.angle + off;
        const rr = off === 0 ? R_OUT + 60 : PYLON_R;
        const z = py.face * (off === 0 ? 40 : HALF_H + 160);
        const local = new THREE.Vector3(Math.cos(a) * rr, Math.sin(a) * rr, z);
        const g = new THREE.Group(); g.position.copy(local); this.group.add(g);
        const body = new THREE.Mesh(new THREE.BoxGeometry(16, 16, 16), mat); g.add(body);
        const barrel = new THREE.Mesh(new THREE.CylinderGeometry(2, 2, 18, 6), barrelMat); barrel.position.y = 12; g.add(barrel);
        const eye = new THREE.Mesh(new THREE.SphereGeometry(3.5, 8, 6), eyeMat); eye.position.set(0, 0, 9 * py.face); g.add(eye);
        const proxy = new StationTarget('turret', 'DEFENCE TURRET', local.clone().add(this.C), TURRET_HP, 0, 20);
        proxy.noAutoTarget = true;
        this.turrets.push({ g, proxy, cool: this.R() * TURRET_COOL + k * 0.05 });
        k++;
      }
    }
  }

  _buildNodes() {
    this.nodes = [];
    const housingMat = new THREE.MeshStandardMaterial({ color: 0x2a2c31, roughness: 0.6, metalness: 0.7 });
    const plateMat = new THREE.MeshStandardMaterial({ color: 0x4a4d55, roughness: 0.5, metalness: 0.75 });
    for (let i = 0; i < NODES; i++) {
      const a = (i / NODES) * Math.PI * 2 + Math.PI / 6;
      const out = new THREE.Vector3(Math.cos(a), Math.sin(a), 0);
      const local = out.clone().multiplyScalar(R_IN + CH_DEPTH - 20);
      const proxy = new StationTarget('node', `CORE NODE ${'ABC'[i]}`, local.clone().add(this.C), NODE_HP, NODE_SHIELD, 40);
      proxy.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), out.clone().negate());
      const g = new THREE.Group(); g.position.copy(local);
      g.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), out.clone().negate()); // +Y points at the ring centre
      const housing = new THREE.Mesh(new THREE.CylinderGeometry(24, 28, 14, 14), housingMat); housing.position.y = -8; g.add(housing);
      const coreMat = new THREE.MeshBasicMaterial({ color: 0xff6633, toneMapped: false });
      const core = new THREE.Mesh(new THREE.SphereGeometry(14, 18, 12), coreMat); core.position.y = 5; g.add(core);
      const haloMat = new THREE.MeshBasicMaterial({ color: 0xff7040, transparent: true, opacity: 0.25, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
      const halo = new THREE.Mesh(new THREE.SphereGeometry(26, 18, 12), haloMat); halo.position.y = 5; g.add(halo);
      // cover plate facing the open side of the channel (blocks shots from the ring's interior)
      const cover = new THREE.Mesh(new THREE.BoxGeometry(56, 4, 26), plateMat); cover.position.y = 30; g.add(cover);
      // shutters that close over the core periodically
      const shL = new THREE.Mesh(new THREE.BoxGeometry(30, 34, 4), plateMat), shR = shL.clone();
      g.add(shL, shR);
      this.group.add(g);
      this.nodes.push({ i, angle: a, out, g, core, coreMat, halo, haloMat, shL, shR, proxy, phase: i * 2.4, closed: false, msgT: -99 });
    }
  }

  _buildBeam() {
    this.planetDir = new THREE.Vector3(-0.62, -0.22, -0.75).normalize();
    const geo = new THREE.CylinderGeometry(60, 60, 1, 16, 1, true); geo.translate(0, 0.5, 0);
    this.beamMat = new THREE.MeshBasicMaterial({ color: 0xff5522, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, fog: false });
    this.beam = new THREE.Mesh(geo, this.beamMat);
    this.beam.position.copy(this.C);
    this.beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), this.planetDir);
    this.beam.scale.set(1, 85000, 1);
    this.beam.frustumCulled = false; this.beam.visible = false;
    this.world.scene.add(this.beam);
    // escape shockwave
    this.waveMat = new THREE.MeshBasicMaterial({ color: 0xffb070, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    this.shock = new THREE.Mesh(new THREE.RingGeometry(0.85, 1, 96), this.waveMat);
    this.shock.position.copy(this.C); this.shock.visible = false; this.shock.frustumCulled = false;
    this.world.scene.add(this.shock);
  }

  // ======================= flow =======================
  _briefing() {
    this.ui.showCard({
      kicker: 'CAMPAIGN · OPERATION SEVERANCE', title: 'THE SEVERANCE ENGINE', sub: 'HALBERD FLIGHT · VANGUARD ACCORD',
      body: `<p>The Hollow Throne has parked a world-breaker off Merrow: the <b>Severance Engine</b>, a three-kilometre ring of reactors and guns.
        Fully charged, its beam splits a planet's crust like fruit. Nine million people live on Merrow. <b>It is not charged yet.</b></p>
        <p>You are <b>Halberd Four</b>, flying with Captain Varro, Oddy and Brannock. Bastion control is on the line.</p>
        <p><span class="ph">PHASE 1 · INTERCEPT</span> — Throne couriers are running power cells to the ring. They're fast, unarmed and will not turn to fight.
        Run them down from behind. Every cell that docks lights the ring and <b>shortens your clock later</b>.</p>
        <p><span class="ph">PHASE 2 · SHIELD BREAK</span> — Four pylons hold a shield around the ring. Their armour faces inward:
        swing wide and hit the glowing vents from <b>outside and above</b>.</p>
        <p><span class="ph">PHASE 3 · CORE DIVE</span> — Dive into the channel on the ring's inner face and kill three core nodes before it fires.
        Then get <b>4 km clear in 30 seconds</b>.</p>`,
      buttons: [{ label: 'LAUNCH', onClick: () => this._startPhase(1) }],
    });
  }

  // sim-time scheduler (pauses with the game, unlike setTimeout)
  _after(sec, fn) { (this._timers || (this._timers = [])).push({ at: this.t + sec, fn }); }
  _runTimers() {
    if (!this._timers || !this._timers.length) return;
    const due = this._timers.filter((x) => x.at <= this.t);
    this._timers = this._timers.filter((x) => x.at > this.t);
    for (const x of due) try { x.fn(); } catch (e) { console.warn(e); }
  }

  say(who, text, enemy = false, dur = 6) {
    this.ui.radio(who, text, enemy, dur);
    this.sfx.radioBlip(enemy);
  }

  _placePlayer(phase) {
    const p = this.player;
    let pos, look;
    if (phase === 1) { pos = this.C.clone().add(new THREE.Vector3(0, 400, 6200)); look = this.C; }
    else if (phase === 2) { pos = this.C.clone().add(new THREE.Vector3(2400, 300, 2600)); look = this.pylons[0].head; }
    else if (phase === 3) {
      // just inside the ring hole, lined up with the channel opening between nodes
      const a = -Math.PI / 6 - 0.5;
      pos = this._local(a, R_IN - 520, 0);
      look = this._local(a + 0.55, R_IN + 20, 0);
    } else { // escape checkpoint: in the channel near the last node
      const n = this.nodes[this.lastNodeIdx ?? 0];
      pos = this._local(n.angle - 0.12, R_IN + CH_DEPTH * 0.45, 0);
      look = this._local(n.angle - 0.2, R_IN + CH_DEPTH * 0.45, 0);
    }
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, -1), look.clone().sub(pos).normalize());
    if (this.hooks.respawn) this.hooks.respawn(pos, q);
    else { p.position.copy(pos); p.quaternion.copy(q); p.velocity.set(0, 0, -1).applyQuaternion(q).multiplyScalar(p.spec.maxSpeed * 0.6); }
    return { pos, q };
  }

  _spawnWing(alive) {
    const p = this.player;
    const fwd = p.forward, right = p.right;
    WING.forEach((w, i) => {
      if (alive && !alive.includes(w.callsign)) return;
      const side = i % 2 ? -1 : 1, rank = 1 + (i >> 1);
      const pos = p.position.clone().addScaledVector(right, side * 70 * rank).addScaledVector(fwd, -90 * rank).add(new THREE.Vector3(0, 20 * rank, 0));
      this.combat.spawnShip(w.key, pos, p.quaternion, { team: 'blue', role: 'wingman', callsign: w.callsign, slot: i, prof: WINGMAN_PROF,
        displayName: `${w.callsign} (${w.title})`, speedFrac: 0.6 });
    });
  }
  wingAlive() { return this.combat.allies.filter((a) => a.fm.alive).map((a) => a.callsign); }

  _startPhase(n, quiet = false) {
    const c = this.combat;
    if (!this.checkpoint || this.checkpoint.phase !== n) {
      this.checkpoint = { phase: n, wing: n === 1 ? WING.map((w) => w.callsign) : this.wingAlive(),
        docked: this.docked, stopped: this.stopped, score: c.score, kills: c.kills, tail: this.tailKills, bonus: this.bonus, log: [...this.courierLog] };
    }
    c.clearAI();
    for (const r of [...c.remotes]) if (r.fm.kind === 'pylon' || r.fm.kind === 'node') c.removeRemote(r.fm);
    this.phase = n; this.phaseT = 0; this.state = 'running'; this.reinforce = 0;
    this._placePlayer(n);
    this._spawnWing(this.checkpoint.wing);
    this.deathNotified = false;
    this.sheath.visible = n <= 2; this.sheathU.uCollapse.value = 0;
    if (n === 1) {
      this.couriers = []; this.waveIdx = 0; this.nextWaveT = 4;
      this.ui.banner('PHASE 1 · INTERCEPT', 'RUN DOWN THE CELL COURIERS', 4);
      if (!quiet) {
        this.say('BASTION', 'Halberd, Bastion. Courier traffic inbound to the ring. Every cell you stop buys Merrow time.');
        this._after(4.5, () => this.state === 'running' && this.phase === 1 && this.say('VARRO · HALBERD LEAD', 'Couriers won\'t fight — they run. Get on their six and stay there. We\'ll keep the escorts busy.'));
      }
    } else if (n === 2) {
      for (const py of this.pylons) { if (py.proxy.alive) c.addRemote(py.proxy, null); }
      this.reinforce = 0;
      this._spawnDefenders(3);
      this.ui.banner('PHASE 2 · SHIELD BREAK', 'DESTROY THE FOUR SHIELD PYLONS', 4);
      this.say('VARRO · HALBERD LEAD', 'That glow around the ring is their shield. Pylons on both faces — armour faces in. Swing wide and hit the vents from outside.');
    } else if (n === 3) {
      for (const nd of this.nodes) { if (nd.proxy.alive) c.addRemote(nd.proxy, null); }
      this.countdown = this.countdownMax = Math.max(MIN_COUNTDOWN, BASE_COUNTDOWN - CHARGE_PER_CELL * this.docked);
      this.chaserT = 6; this.chasersSpawned = 0;
      this._spawnDefenders(3);
      this.ui.banner('PHASE 3 · CORE DIVE', `THE ENGINE IS CHARGING — ${this.countdownMax} S`, 4);
      this.sfx.alarm();
      this.say('BASTION', `Shield's down and the Engine is spinning up. Firing solution in ${this.countdownMax} seconds. Get in that channel.`);
      this._after(5, () => this.phase === 3 && this.say('VARRO · HALBERD LEAD', 'Core nodes sit in the channel on the inner face. Cover plates block anything from the hole — fly INSIDE the channel and shoot along it. We\'ll hold the door.'));
    } else if (n === 4) {
      this._startEscape(true);
    }
    this.phaseStartT = this.missionTime;
  }

  _spawnDefenders(n) {
    const keys = ['TALON', 'WRAITH', 'TALON', 'BRUTE'];
    for (let i = 0; i < n; i++) {
      const a = this.R() * Math.PI * 2;
      const pos = this._local(a, R_OUT + 900 + this.R() * 600, (this.R() - 0.5) * 1200);
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, -1), this.player.position.clone().sub(pos).normalize());
      this.combat.spawnShip(keys[(i + this.reinforce) % keys.length], pos, q, { team: 'red', role: 'fighter' });
    }
  }

  // ---------------- phase 1: couriers ----------------
  _courierWave() {
    // [start direction in station frame, lateral swing, escorts]
    const waves = [
      [[[0.95, 0.25, 0.45], 1, 1], [[-0.9, -0.15, 0.5], -1, 1]],
      [[[0.35, 1.0, -0.2], -1, 1], [[-0.5, -0.95, -0.1], 1, 1]],
      [[[0.85, -0.4, -0.5], 1, 2], [[-0.75, 0.55, -0.45], -1, 2]],
    ][this.waveIdx];
    if (!waves) return false;
    this.waveIdx++;
    for (const [dir, swing, escorts] of waves) this._spawnCourier(new THREE.Vector3(...dir).normalize(), swing, escorts);
    this.say('BASTION', this.waveIdx === 1 ? 'Two couriers on scope, port and starboard. Run them down!'
      : this.waveIdx === 2 ? 'Second pair inbound — one high, one low. They\'re jinking harder now.'
        : 'Last two couriers, heavier escort. Don\'t let them dock.');
    this.sfx.chime(false);
    return true;
  }

  _spawnCourier(dir, swing, escorts) {
    const C = this.C;
    const start = C.clone().addScaledVector(dir, 7600);
    // nearest dock by angle in the ring plane
    const ang = Math.atan2(dir.y, dir.x);
    let dock = this.docks[0], best = 9;
    for (const d of this.docks) { let da = Math.abs(((d.angle - ang + Math.PI * 3) % (Math.PI * 2)) - Math.PI); if (da < best) { best = da; dock = d; } }
    const approach = this._local(dock.angle, DOCK_R + 1500, 0);
    const side = new THREE.Vector3().crossVectors(approach.clone().sub(start), new THREE.Vector3(0, 0, 1));
    if (side.lengthSq() < 1) side.set(1, 0, 0);
    side.normalize();
    const lift = new THREE.Vector3().crossVectors(side, approach.clone().sub(start)).normalize();
    const m1 = start.clone().lerp(approach, 0.33).addScaledVector(side, swing * 1600).addScaledVector(lift, 500);
    const m2 = start.clone().lerp(approach, 0.68).addScaledVector(side, -swing * 1100).addScaledVector(lift, -400);
    const route = [m1, m2, approach, dock.pos.clone()];
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, -1), m1.clone().sub(start).normalize());
    const id = this.couriers.length;
    const e = this.combat.spawnShip('COURIER', start, q, { team: 'red', role: 'courier', route, displayName: `COURIER ${id + 1}`,
      prof: { courierThrottle: 0.86 }, speedFrac: 0.85 });
    e.fm._allyPriority = 1.8;
    let len = 0, prev = start;
    for (const w of route) { len += prev.distanceTo(w); prev = w; }
    const cr = { id, e, fm: e.fm, route, len, dock, status: 'live', escorts: [] };
    this.couriers.push(cr);
    const keys = escorts > 1 ? ['TALON', 'WRAITH'] : ['TALON'];
    // escorts are line pilots, not aces: a little less accurate / punchy than the difficulty's baseline
    const N = this.combat.diff;
    const prof = { aimErr: N.aimErr * 1.5, enemyDmgMul: N.enemyDmgMul * 0.7 };
    for (let k = 0; k < escorts; k++) {
      const off = new THREE.Vector3((k ? -1 : 1) * 80, 30, 120).applyQuaternion(q);
      const es = this.combat.spawnShip(keys[k % keys.length], start.clone().add(off), q, { team: 'red', role: 'escort', guard: e, slot: k + 1, speedFrac: 0.85, prof });
      cr.escorts.push(es);
    }
  }

  _courierRemaining(cr) {
    const fm = cr.fm, ai = fm._ai;
    if (!ai) return 0;
    let d = fm.position.distanceTo(cr.route[ai.wp]);
    for (let i = ai.wp; i < cr.route.length - 1; i++) d += cr.route[i].distanceTo(cr.route[i + 1]);
    return d;
  }

  _updatePhase1(dt) {
    // waves: on a timer, or early if everything in flight is resolved
    const live = this.couriers.filter((c) => c.status === 'live').length;
    this.nextWaveT -= dt;
    if (this.waveIdx < 3 && (this.nextWaveT <= 0 || (live === 0 && this.nextWaveT > 6 && this.couriers.length))) {
      if (live === 0 && this.nextWaveT > 6) this.nextWaveT = 6;
      else { this._courierWave(); this.nextWaveT = 47; }
    }
    for (const cr of this.couriers) {
      if (cr.status !== 'live') continue;
      if (!cr.fm.alive) { this._courierStopped(cr); continue; }
      if (cr.fm.position.distanceTo(cr.dock.pos) < 190) this._courierDocked(cr);
    }
    if (this.waveIdx >= 3 && this.couriers.length === COURIERS && this.couriers.every((c) => c.status !== 'live') && !this._p1Done) {
      this._p1Done = true;
      const msg = this.docked === 0 ? 'All six cells stopped. Outstanding, Halberd.' : `${this.stopped} of six stopped. ${this.docked} cell${this.docked > 1 ? 's' : ''} got through — the clock will be shorter.`;
      this.say('BASTION', msg);
      if (this.docked === 0) { this.bonus += 500; this.combat.score += 500; }
      this._after(3.5, () => { if (this.phase === 1 && this.state === 'running') this._startPhase(2); });
    }
  }

  _courierStopped(cr) {
    cr.status = 'stopped'; this.stopped++; this.courierLog.push('ok');
    // escorts lose their charge and go hunting
    for (const es of cr.escorts) if (es.fm.alive) es.ai.role = 'fighter';
  }

  _courierDocked(cr) {
    cr.status = 'docked'; this.docked++; this.courierLog.push('bad');
    this.combat.removeShip(cr.fm);
    for (const es of cr.escorts) if (es.fm.alive) es.ai.role = 'fighter';
    const seg = this.segments[this.docked - 1];
    if (seg) { seg.lit = true; seg.mat.color.set(0xff4a20); }
    this.world.spawnExplosion(cr.dock.pos.clone(), 0.6);
    this.sfx.alarm();
    this.say('BASTION', `Cell docked. The Engine just got ${CHARGE_PER_CELL} seconds closer to firing.`);
    this.ui.banner('CELL DOCKED', `RING CHARGE ${this.docked}/${COURIERS}`, 2.5);
  }

  // ---------------- phase 2: pylons ----------------
  _pylonHit(py, d) {
    const dir = d.dir || new THREE.Vector3();
    const weak = dir.dot(py.weakN) < -0.55;
    if (!weak) {
      this.world.spawnSparks(d.pos.clone());
      if (this.t - py.msgT > 3) { py.msgT = this.t; this.combat.message(`PYLON ${py.letter} ARMOURED — HIT THE VENT FROM OUTSIDE / ABOVE`); }
      if (this.audio && this.audio._blip && this.audio.ctx && !this.audio.muted) this.audio._blip(300, 0.05, 0.05, 'square', 200);
      return;
    }
    py.proxy.hurt(d.dmg, this.t);
    this.world.spawnSparks(d.pos.clone());
    this._feedbackHit(d, py.proxy);
    py.ventMat.color.setRGB(1, 1, 0.8);
    if (!py.proxy.alive) this._pylonDown(py);
  }

  _pylonDown(py) {
    this.world.spawnExplosion(py.head.clone(), 4);
    this.sfx.pylonDown();
    py.g.visible = false;
    this.combat.removeRemote(py.proxy);
    this.combat.score += 400;
    const left = this.pylons.filter((p) => p.proxy.alive).length;
    this.combat._emit && this._prevOnEvent && this._prevOnEvent('kill', { pos: py.head.clone(), fm: py.proxy, how: 'laser', points: 400, streak: 1 });
    this.sheathU.uHit.value = 1.5;
    if (left) {
      this.say('VARRO · HALBERD LEAD', left === 3 ? 'Pylon down! Shield\'s flickering. Three to go.' : left === 2 ? 'Two left — the turrets are getting desperate.' : 'One pylon left. Finish it!');
    } else this._shieldCollapse();
  }

  _shieldCollapse() {
    this.state = 'collapse'; this.collapseT = 0;
    this.sfx.shieldCollapse();
    this.ui.flash(0.55, 1200, '#ffb080');
    this.ui.banner('SHIELD DOWN', 'THE RING IS EXPOSED', 3);
    this.world._shake = (this.world._shake || 0) + 1.2;
    this.say('BASTION', 'Shield collapse confirmed! All Halberd: the Engine is spinning up — it\'s now or never.');
  }

  // ---------------- phase 3: nodes ----------------
  _nodeHit(nd, d) {
    const dir = d.dir || new THREE.Vector3();
    const covered = Math.abs(dir.dot(nd.out)) > 0.6; // shot from the open side, straight at the cover plate
    if (nd.closed || covered) {
      this.world.spawnSparks(d.pos.clone());
      if (this.t - nd.msgT > 3) {
        nd.msgT = this.t;
        this.combat.message(nd.closed ? `${nd.proxy.displayName} SHUTTERED — WAIT FOR IT TO OPEN` : `${nd.proxy.displayName} COVERED — FLY INSIDE THE CHANNEL`);
      }
      return;
    }
    const res = nd.proxy.hurt(d.dmg, this.t);
    this._feedbackHit(d, nd.proxy, res.shield > 0);
    if (!nd.proxy.alive) this._nodeDown(nd);
  }

  _nodeDown(nd) {
    this.world.spawnExplosion(nd.proxy.position.clone(), 3.5);
    this.combat.removeRemote(nd.proxy);
    nd.core.visible = false; nd.halo.visible = false;
    this.combat.score += 600;
    this._prevOnEvent && this._prevOnEvent('kill', { pos: nd.proxy.position.clone(), fm: nd.proxy, how: 'laser', points: 600, streak: 1 });
    this.lastNodeIdx = nd.i;
    const left = this.nodes.filter((n) => n.proxy.alive).length;
    if (left) {
      this.say('BASTION', left === 2 ? 'Core node down! Two left.' : 'One node left — it\'s all on you, Four.');
      this.chaserT = Math.min(this.chaserT, 2);
    } else this._startEscape(false);
  }

  _spawnChasers(n) {
    const p = this.player;
    const dx = p.position.x - this.C.x, dy = p.position.y - this.C.y;
    const pa = Math.atan2(dy, dx);
    // which way round the ring is the player flying?
    const tang = new THREE.Vector3(-Math.sin(pa), Math.cos(pa), 0);
    const sgn = p.velocity.dot(tang) >= 0 ? 1 : -1;
    for (let i = 0; i < n; i++) {
      const a = pa - sgn * (0.42 + i * 0.12);
      const pos = this._local(a, R_IN + CH_DEPTH * 0.45, (i - 0.5) * 14);
      const fwd = new THREE.Vector3(-Math.sin(a), Math.cos(a), 0).multiplyScalar(sgn);
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, -1), fwd);
      const e = this.combat.spawnShip('TALON', pos, q, { team: 'red', role: 'fighter', personality: 'hound', displayName: 'CHANNEL INTERCEPTOR',
        prof: { minSpeedFrac: 0.6, gunRange: 700 }, speedFrac: 0.8 });
      e.ai.forceTarget = p; e.ai.avoidR = 7;
    }
    this.chasersSpawned += n;
    this.say('ODDY · HALBERD TWO', 'Four, you\'ve got two on your tail in the channel!', false, 4);
  }

  _startEscape(fromCheckpoint) {
    this.phase = 4; this.state = 'escape'; this.escapeT = ESCAPE_TIME; this.phaseT = 0;
    if (!fromCheckpoint) {
      this.checkpoint = { phase: 4, wing: this.wingAlive(), docked: this.docked, stopped: this.stopped, score: this.combat.score,
        kills: this.combat.kills, tail: this.tailKills, bonus: this.bonus, log: [...this.courierLog] };
    }
    for (const nd of this.nodes) { nd.proxy.alive = false; nd.core.visible = false; nd.halo.visible = false; }
    this.player.boostEnergy = 1; this.player._boostLock = false;
    this.ui.banner('ESCAPE', `THE RING IS COMING APART — ${ESCAPE_DIST / 1000} KM IN ${ESCAPE_TIME} S`, 4);
    this.ui.flash(0.4, 700, '#ff9050');
    this.sfx.alarm();
    this.say('VARRO · HALBERD LEAD', 'That\'s the last one! The whole ring\'s going — BURN, Four, burn!');
    this.world._shake = (this.world._shake || 0) + 1.5;
  }

  _escapeEnd(success) {
    if (success) {
      this.state = 'finale'; this.finaleT = 0;
      this.sfx.bigBoom();
      this.ui.flash(1, 2200);
      this.world.spawnExplosion(this.C.clone(), 14);
      for (let i = 0; i < 10; i++) { const a = i / 10 * Math.PI * 2; this.world.spawnExplosion(this._local(a, R_MID, 0), 8); }
      for (const s of this.structure) s.visible = false;
      for (const py of this.pylons) py.g.visible = false;
      for (const t of this.turrets) t.g.visible = false;
      for (const nd of this.nodes) nd.g.visible = false;
      this.shock.visible = true;
      this.state = 'finale';
      this.say('BASTION', 'Severance Engine destroyed! Merrow is safe. Bring them home, Halberd.');
    } else {
      this.state = 'blast';
      this.world.spawnExplosion(this.C.clone(), 14);
      this.ui.flash(1, 1600);
      this.sfx.bigBoom();
      this.failReason = 'CAUGHT IN THE BLAST';
      if (this.player.alive) this.player.damage(9999);
    }
  }

  // ======================= events =======================
  _feedbackHit(d, fm, shield = false) {
    if (this._prevOnEvent) this._prevOnEvent('hit', { pos: d.pos, fm, shield, dmg: d.dmg });
  }

  _onEvent(type, d) {
    const prev = this._prevOnEvent;
    if (type === 'remoteHit' && d && d.target && d.target.isMissionTarget) {
      const tg = d.target;
      if (tg.kind === 'pylon') { const py = this.pylons.find((p) => p.proxy === tg); if (py) this._pylonHit(py, d); }
      else if (tg.kind === 'node') { const nd = this.nodes.find((n) => n.proxy === tg); if (nd) this._nodeHit(nd, d); }
      else if (tg.kind === 'turret') {
        tg.hurt(d.dmg, this.t); this.world.spawnSparks(d.pos.clone()); this._feedbackHit(d, tg);
        if (!tg.alive) {
          const t = this.turrets.find((x) => x.proxy === tg);
          if (t) { t.g.visible = false; this.world.spawnExplosion(tg.position.clone(), 1.5); }
          this.combat.removeRemote(tg); this.combat.score += 100;
          this.combat.message('DEFENCE TURRET DESTROYED');
        }
      }
      return;
    }
    if (type === 'kill' && d && d.fm) {
      if (d.role === 'courier') {
        const tail = onSix(this.player, d.fm);
        if (tail) {
          this.tailKills++; this.combat.score += 250; this.bonus += 250;
          d.points = (d.points || 0) + 250;
          this.ui.banner('TAIL KILL', '+250 · COURIER STOPPED', 1.8);
        }
        const lines = ['Courier down! Cell\'s scattered.', 'Splash one courier. Nice flying, Four.', 'That cell isn\'t going anywhere.'];
        this._after(0.4, () => this.say('VARRO · HALBERD LEAD', lines[(this.stopped + this.docked) % lines.length], false, 4));
      }
    }
    if (type === 'allyKill' && d && d.role === 'courier') this.say('BRANNOCK · HALBERD THREE', 'Got one of the couriers!', false, 4);
    if (type === 'allyDown' && d) {
      this.say('BASTION', `We've lost ${d.callsign}. Halberd, stay sharp.`);
      this.ui.banner(`${d.callsign} DOWN`, 'WINGMAN LOST', 2.5);
      this.sfx.chime(false);
    }
    if (type === 'playerHit' && d) this.dmgTaken += d.dmg || 0;
    if (prev) prev(type, d);
  }

  // main.js calls this once, ~2 s after the player's ship is destroyed
  onPlayerDeath() {
    if (this.state === 'done') return;
    const phase = this.phase;
    const reason = this.failReason || (this.player.crashed ? 'COLLISION' : 'SHIP DESTROYED');
    this.failReason = null;
    this.ui.showCard({
      kicker: `CHECKPOINT · ${PHASE_NAMES[phase] || ''}`, title: reason, red: true,
      sub: phase === 4 ? 'THE RING TOOK YOU WITH IT' : 'HALBERD FOUR IS DOWN',
      body: `<p>Restart from the beginning of <b>${PHASE_NAMES[phase] || 'this phase'}</b>.${phase >= 3 ? ` Countdown: <b>${Math.max(MIN_COUNTDOWN, BASE_COUNTDOWN - CHARGE_PER_CELL * this.docked)} s</b>.` : ''}</p>`,
      buttons: [{ label: 'RETRY PHASE', onClick: () => this.retryPhase() }, { label: 'QUIT', alt: true, onClick: () => this.hooks.menu && this.hooks.menu() }],
    });
  }

  retryPhase() {
    const cp = this.checkpoint;
    this.retries++;
    this.docked = cp.docked; this.stopped = cp.stopped; this.tailKills = cp.tail; this.bonus = cp.bonus; this.courierLog = [...cp.log];
    this.combat.score = cp.score; this.combat.kills = cp.kills;
    this._p1Done = false;
    for (let i = 0; i < this.segments.length; i++) { const s = this.segments[i]; s.lit = i < this.docked; s.mat.color.set(s.lit ? 0xff4a20 : 0x401810); }
    if (cp.phase === 2) for (const py of this.pylons) if (!py.proxy.alive || py.proxy.health < PYLON_HP) {
      py.proxy.alive = true; py.proxy.health = PYLON_HP; py.g.visible = true;
    }
    if (cp.phase === 3) for (const nd of this.nodes) { nd.proxy.alive = true; nd.proxy.health = NODE_HP; nd.proxy.shields = NODE_SHIELD; nd.core.visible = true; nd.halo.visible = true; }
    for (const s of this.structure) s.visible = true;
    this.beam.visible = false; this.beamMat.opacity = 0;
    this._startPhase(cp.phase, true);
    this.say('BASTION', 'Halberd Four, you\'re back on the board. Go.', false, 4);
  }

  // ======================= per-frame =======================
  update(dt) {
    if (this.blocking || this.state === 'briefing' || this.state === 'done') { this._hud(); return; }
    this.t += dt; this.phaseT += dt;
    this._runTimers();
    if (this.player.alive && this.state !== 'finale') this.missionTime += dt;
    const p = this.player;

    this._visuals(dt);
    if (this.state === 'running' || this.state === 'collapse' || this.state === 'escape') this._turrets(dt);
    if (this.phase <= 2 && this.sheath.visible && this.state !== 'collapse') this._sheathPush(p);

    if (this.phase === 1 && this.state === 'running') this._updatePhase1(dt);
    else if (this.phase === 2) {
      if (this.state === 'running') {
        const reds = this.combat.enemies.filter((e) => e.fm.alive).length;
        if (reds === 0 && this.reinforce < 3 && this.phaseT > 10) { this.reinforce++; this._spawnDefenders(2); }
      } else if (this.state === 'collapse') {
        this.collapseT += dt;
        this.sheathU.uCollapse.value = Math.min(1, this.collapseT / 2.6);
        if (this.R() < dt * 6) this.world.spawnExplosion(this._local(this.R() * Math.PI * 2, R_MID + SHEATH_R * (this.R() - 0.5) * 2, (this.R() - 0.5) * SHEATH_R * 2), 1.5);
        if (this.collapseT > 4) { this.sheath.visible = false; this._startPhase(3); }
      }
    } else if (this.phase === 3 && this.state === 'running') {
      this.countdown -= dt;
      if (Math.ceil(this.countdown) !== Math.ceil(this.countdown + dt) && this.countdown < 20) this.sfx.tick(this.countdown < 10);
      if (this.countdown <= 0) { this.countdown = 0; this._engineFires(); }
      // chasers when the player is in (or diving at) the channel
      this.chaserT -= dt;
      const reds = this.combat.enemies.filter((e) => e.fm.alive && e.ai.personality === 'hound').length;
      if (this.chaserT <= 0 && reds < 2 && p.alive && this.ringDist(p.position) < 400 && this.chasersSpawned < 10) { this._spawnChasers(2 - reds); this.chaserT = 14; }
      // node shields regen
      for (const nd of this.nodes) {
        const n = nd.proxy;
        if (n.alive && this.t - n._lastHit > NODE_REGEN_DELAY) n.shields = Math.min(NODE_SHIELD, n.shields + NODE_REGEN * dt);
      }
      const outside = this.combat.enemies.filter((e) => e.fm.alive && e.ai.personality !== 'hound').length;
      if (outside === 0 && this.phaseT > 20 && this.reinforce < 6) { this.reinforce++; this._spawnDefenders(2); }
    } else if (this.phase === 4 && this.state === 'escape') {
      this.escapeT -= dt;
      this.sfx.rumble(0.5 + 0.5 * (1 - this.escapeT / ESCAPE_TIME));
      this.world._shake = Math.max(this.world._shake || 0, 0.25 + 0.35 * (1 - this.escapeT / ESCAPE_TIME));
      if (this.R() < dt * 14) {
        const a = this.R() * Math.PI * 2;
        this.world.spawnExplosion(this._local(a, R_IN + this.R() * (R_OUT - R_IN), (this.R() - 0.5) * 2 * HALF_H), 3 + this.R() * 5);
      }
      // debris bursts near the player's path (cosmetic, but loud)
      if (p.alive && this.R() < dt * 2.5 && this.ringDist(p.position) < 2500) {
        _v.copy(p.position).addScaledVector(p.velocity, 1.2 + this.R()).add(_w.set(this.R() - 0.5, this.R() - 0.5, this.R() - 0.5).multiplyScalar(260));
        this.world.spawnExplosion(_v.clone(), 1.4);
      }
      if (p.alive && this.ringDist(p.position) >= ESCAPE_DIST) { this.escapeT = Math.max(0, this.escapeT); this._escapeEnd(true); }
      else if (this.escapeT <= 0) { this.escapeT = 0; this._escapeEnd(false); }
    } else if (this.state === 'finale') {
      this.finaleT += dt;
      this.sfx.rumble(Math.max(0, 0.8 - this.finaleT * 0.15));
      const s = 200 + this.finaleT * 2400;
      this.shock.scale.set(s, s, s);
      this.shock.lookAt(this.world.camera.position);
      this.waveMat.opacity = Math.max(0, 0.9 - this.finaleT * 0.15);
      if (this.finaleT < 3 && this.R() < dt * 10) this.world.spawnExplosion(this._local(this.R() * Math.PI * 2, R_MID + (this.R() - 0.5) * 600, (this.R() - 0.5) * 300), 6 + this.R() * 6);
      if (this.finaleT > 6 && !this._resultsShown) { this._resultsShown = true; this.sfx.rumble(0); this._results(); }
    } else if (this.state === 'firing') {
      this.fireT += dt;
      this.beamMat.opacity = Math.min(1, this.fireT * 1.5) * (0.85 + 0.15 * Math.sin(this.t * 40));
      this.beam.scale.x = this.beam.scale.z = 1 + this.fireT * 0.8;
      if (this.fireT > 3 && p.alive) { this.failReason = 'THE ENGINE FIRED'; p.damage(9999); }
    }
    this._hud();
  }

  _engineFires() {
    this.state = 'firing'; this.fireT = 0; this.beam.visible = true;
    this.say('BASTION', 'It\'s firing — oh no. Merrow… Halberd, abort, ABORT!', false, 5);
    this.sfx.bigBoom();
  }

  _sheathPush(p) {
    for (const fm of [p, ...this.combat.allies.map((a) => a.fm)]) {
      if (!fm.alive) continue;
      const dx = fm.position.x - this.C.x, dy = fm.position.y - this.C.y, dz = fm.position.z - this.C.z;
      const rad = Math.hypot(dx, dy);
      const dr = rad - R_MID, dist = Math.hypot(dr, dz);
      if (dist >= SHEATH_R + 8) continue;
      // push out along the tube normal, bounce velocity, sting the shields
      const nr = dr / Math.max(dist, 1e-3), nz = dz / Math.max(dist, 1e-3);
      const n = _v.set(dx / Math.max(rad, 1) * nr, dy / Math.max(rad, 1) * nr, nz).normalize();
      fm.position.addScaledVector(n, SHEATH_R + 10 - dist);
      const vn = fm.velocity.dot(n);
      if (vn < 0) fm.velocity.addScaledVector(n, -1.6 * vn);
      if (fm === p) {
        const res = p.damage(12, p.position.clone().addScaledVector(n, -5));
        if (this.world.shieldFlash) this.world.shieldFlash(p, p.position.clone().addScaledVector(n, -5));
        this.dmgTaken += 12;
        this.sheathU.uHit.value = 1;
        if (this.t - (this._sheathMsgT || -9) > 3) { this._sheathMsgT = this.t; this.combat.message('SHIELD BARRIER — YOU CAN\'T GET THROUGH WHILE THE PYLONS STAND'); }
        if (res && this.combat.onEvent) this.combat.onEvent('playerHit', { pos: p.position.clone(), shield: (res.shield || 0) > 0, dmg: 0 });
      }
    }
  }

  _turrets(dt) {
    const targets = [this.player, ...this.combat.allies.map((a) => a.fm)].filter((f) => f && f.alive);
    // phase 1: the ring's guns only cover the docks' close approach (couriers are the point, not the turrets)
    const p1 = this.phase === 1;
    const range = p1 ? 1000 : TURRET_RANGE;
    const dmg = TURRET_DMG * (this.combat.diff.enemyDmgMul || 1) * (p1 ? 0.6 : 1);
    for (const t of this.turrets) {
      if (!t.proxy.alive) continue;
      t.cool -= dt;
      if (t.cool > 0) continue;
      let best = null, bd = range;
      for (const f of targets) { const d = f.position.distanceTo(t.proxy.position) * (f === this.player ? 1 : 1.3); if (d < bd) { bd = d; best = f; } }
      if (!best) { t.cool = 0.5; continue; }
      t.cool = TURRET_COOL * (0.7 + this.R() * 0.6);
      const d = best.position.distanceTo(t.proxy.position);
      const tof = d / TURRET_BOLT;
      const aim = best.position.clone().addScaledVector(best.velocity, tof).sub(t.proxy.position).normalize();
      aim.x += (this.R() - 0.5) * 0.06; aim.y += (this.R() - 0.5) * 0.06; aim.z += (this.R() - 0.5) * 0.06; aim.normalize();
      const origin = t.proxy.position.clone().addScaledVector(aim, 16);
      const b = this.combat._spawnBolt(1, null, origin, aim, null, TURRET_BOLT, dmg, 0xff5533, 0);
      if (b) { b.wMul = 1.6; b.lenMul = 0.7; }
    }
  }

  _visuals(dt) {
    const charge = this.phase >= 3 && this.countdownMax ? 1 - (this.countdown || 0) / this.countdownMax : this.docked / COURIERS * 0.4;
    const unstable = this.state === 'escape' ? 1 : 0;
    this.coreMat.opacity = 0.25 + 0.6 * charge + 0.1 * Math.sin(this.t * (2 + charge * 10)) + unstable * 0.3 * Math.random();
    this.core.scale.set(1 + charge * 0.3, 1 + charge * 0.3, 0.35);
    this.rimMat.size = 7 + 4 * Math.max(0, Math.sin(this.t * (1.5 + charge * 8 + unstable * 20)));
    this.sheathU.uTime.value = this.t;
    this.sheathU.uHit.value = Math.max(0, this.sheathU.uHit.value - dt * 2);
    for (let i = 0; i < this.segments.length; i++) {
      const s = this.segments[i];
      if (s.lit) { const k = 0.7 + 0.3 * Math.sin(this.t * 5 + i); s.mat.color.setRGB(k, 0.3 * k, 0.12 * k); }
    }
    for (const py of this.pylons) {
      if (!py.proxy.alive) continue;
      const hp = py.proxy.health / PYLON_HP;
      const k = 0.6 + 0.4 * Math.sin(this.t * (3 + (1 - hp) * 10) + py.angle);
      py.ventMat.color.lerp(_c.setRGB(1, 0.45 * k + 0.1, 0.15 * k), 0.2);
      py.beam.material.opacity = 0.25 + 0.3 * k;
    }
    for (const nd of this.nodes) {
      if (!nd.proxy.alive) continue;
      const ph = (this.t + nd.phase) % SHUTTER_PERIOD;
      const closed = this.phase === 3 && ph > SHUTTER_PERIOD - SHUTTER_CLOSED;
      nd.closed = this.phase !== 3 || closed;
      const target = nd.closed ? 15 : 46; // shutter x offset
      nd.shL.position.x += (-target - nd.shL.position.x) * Math.min(1, dt * 8);
      nd.shR.position.x += (target - nd.shR.position.x) * Math.min(1, dt * 8);
      nd.shL.position.y = nd.shR.position.y = 6; nd.shL.position.z = nd.shR.position.z = 0;
      const k = 0.7 + 0.3 * Math.sin(this.t * 6 + nd.i);
      nd.coreMat.color.setRGB(1, 0.4 * k, 0.15 * k);
      nd.haloMat.opacity = nd.closed ? 0.08 : 0.18 + 0.2 * (nd.proxy.shields / NODE_SHIELD) + (this.t - nd.proxy._lastHit < 0.15 ? 0.3 : 0);
    }
  }

  // ======================= HUD =======================
  _hud() {
    const ui = this.ui, cam = this.world.camera;
    const wing = WING.map((w) => {
      const alive = this.combat.allies.some((a) => a.callsign === w.callsign && a.fm.alive);
      return `<span style="color:${alive ? '#5fe8ff' : '#ff4a3d'}">${w.callsign}${alive ? '' : ' ✕'}</span>`;
    }).join(' · ');
    const marks = [];
    if (this.state !== 'briefing' && this.player.alive) {
      for (const a of this.combat.allies) if (a.fm.alive) marks.push({ pos: a.fm.position, label: a.callsign, color: '#5fe8ff', kind: 'ring', alpha: 0.75 });
    }
    const pips = (n, fn) => `<div class="pips">${Array.from({ length: n }, (_, i) => `<div class="pip ${fn(i)}"></div>`).join('')}</div>`;
    if (this.phase === 1) {
      ui.setObjective(PHASE_NAMES[1], 'STOP THE CELL COURIERS', 'Couriers run, jink and boost — get on their six. Each docked cell shortens the phase 3 clock.');
      const live = this.couriers.filter((c) => c.status === 'live');
      ui.setProgress(`COURIERS ${pips(COURIERS, (i) => this.courierLog[i] || (i < this.courierLog.length + live.length ? 'live' : ''))}
        STOPPED <b>${this.stopped}</b> · DOCKED <b>${this.docked}</b> · TAIL KILLS <b>${this.tailKills}</b><br>WING ${wing}`);
      for (const cr of live) {
        const rem = this._courierRemaining(cr);
        marks.push({ pos: cr.fm.position, label: `COURIER ${cr.id + 1}`, sub: `${(cr.fm.position.distanceTo(this.player.position) / 1000).toFixed(1)}KM`, color: '#ff5a3d', kind: 'diamond', bar: 1 - rem / cr.len });
      }
      ui.setTimer(this.waveIdx < 3 && this.couriers.length ? this.nextWaveT : null, 'NEXT CONVOY');
    } else if (this.phase === 2) {
      const left = this.pylons.filter((p) => p.proxy.alive);
      ui.setObjective(PHASE_NAMES[2], this.state === 'collapse' ? 'SHIELD COLLAPSING' : 'DESTROY THE SHIELD PYLONS', 'Armour faces the ring. Hit the glowing vents from OUTSIDE the ring and above. Turrets guard each pylon.');
      ui.setProgress(`PYLONS ${pips(4, (i) => (this.pylons[i].proxy.alive ? 'live' : 'ok'))}${left.length} REMAINING<br>WING ${wing}`);
      for (const py of left) marks.push({ pos: py.head, label: `PYLON ${py.letter}`, color: '#ffb347', kind: 'box', bar: py.proxy.health / PYLON_HP });
      ui.setTimer(null);
    } else if (this.phase === 3) {
      const left = this.nodes.filter((n) => n.proxy.alive);
      const inCh = this.inChannel(this.player.position);
      ui.setObjective(PHASE_NAMES[3], 'DESTROY THE CORE NODES', inCh ? 'IN THE CHANNEL — shoot along it. Shutters cycle: wait for the glow.' : 'Dive into the channel on the ring\'s INNER face. Cover plates block shots from the hole.');
      ui.setProgress(`CORE NODES ${pips(3, (i) => (this.nodes[i].proxy.alive ? 'live' : 'ok'))}CELLS DOCKED ${this.docked} · CLOCK −${this.docked * CHARGE_PER_CELL}s<br>WING ${wing}`);
      for (const nd of left) marks.push({ pos: nd.proxy.position, label: nd.proxy.displayName.replace('CORE ', ''), sub: nd.closed ? 'SHUT' : '', color: nd.closed ? '#8a8478' : '#ff5a3d', kind: 'diamond', bar: (nd.proxy.health + nd.proxy.shields) / (NODE_HP + NODE_SHIELD) });
      ui.setTimer(this.countdown, 'ENGINE FIRES IN', this.countdown < 20);
    } else if (this.phase === 4) {
      const d = this.ringDist(this.player.position);
      ui.setObjective(PHASE_NAMES[4], this.state === 'finale' ? 'SEVERANCE ENGINE DESTROYED' : 'GET CLEAR OF THE RING', `Safe distance ${(ESCAPE_DIST / 1000).toFixed(1)} km. Boost is recharged — use it.`);
      ui.setProgress(`DISTANCE <b>${(d / 1000).toFixed(2)}</b> / ${(ESCAPE_DIST / 1000).toFixed(1)} KM<div class="pips">${Array.from({ length: 10 }, (_, i) => `<div class="pip ${d / ESCAPE_DIST > (i + 1) / 10 ? 'ok' : ''}"></div>`).join('')}</div>WING ${wing}`);
      if (this.state === 'escape') {
        ui.setTimer(this.escapeT, 'RING COLLAPSE', this.escapeT < 10);
        // "exit" marker: straight away from the ring along its axis
        const dz = this.player.position.z - this.C.z;
        const exit = this.player.position.clone(); exit.z = this.C.z + (dz >= 0 ? 1 : -1) * (ESCAPE_DIST + 200);
        marks.push({ pos: exit, label: 'CLEAR', color: '#5fe8ff', kind: 'box' });
      } else ui.setTimer(null);
    } else ui.setTimer(null);
    if (cam) ui.markers(marks, cam);
  }

  _results() {
    this.state = 'done';
    const wingAlive = this.wingAlive().length;
    const t = this.missionTime;
    const sc = {
      couriers: (this.stopped / COURIERS) * 30,
      wing: (wingAlive / 3) * 20,
      damage: 20 * clamp(1 - this.dmgTaken / 900, 0, 1),
      time: 20 * clamp((900 - t) / 480, 0, 1),
      escape: 10 * clamp(this.escapeT / 12, 0, 1),
    };
    const total = Math.max(0, sc.couriers + sc.wing + sc.damage + sc.time + sc.escape - this.retries * 5);
    const grade = gradeFor(total);
    this.grade = grade; this.gradeScore = total;
    let best = null;
    try {
      best = JSON.parse(localStorage.getItem('starfall-severance-best') || 'null');
      if (!this._debugUsed && (!best || total > best.score)) localStorage.setItem('starfall-severance-best', JSON.stringify({ score: Math.round(total), grade, time: t }));
    } catch (_) {}
    const row = (a, b, c) => `<tr><td>${a}</td><td>${b}</td><td style="text-align:right">${Math.round(c)}</td></tr>`;
    this.ui.setVisible(true);
    this.ui.showCard({
      kicker: 'CAMPAIGN · OPERATION SEVERANCE', title: 'ENGINE DESTROYED', sub: 'MERROW IS SAFE',
      body: `<div style="display:flex;gap:24px;align-items:center"><div class="grade">${grade}</div><div>
        <div>MISSION TIME <b>${fmtTime(t)}</b></div><div>SCORE <b>${this.combat.score}</b></div>
        ${best ? `<div style="color:#8a8478">BEST: ${best.grade} (${best.score})</div>` : ''}</div></div>
        <table><tr><th>RESULT</th><th></th><th style="text-align:right">PTS</th></tr>
        ${row('Couriers stopped', `${this.stopped}/${COURIERS} · tail kills ${this.tailKills}`, sc.couriers)}
        ${row('Wingmen alive', `${wingAlive}/3`, sc.wing)}
        ${row('Damage taken', `${Math.round(this.dmgTaken)}`, sc.damage)}
        ${row('Mission time', fmtTime(t), sc.time)}
        ${row('Escape margin', `${this.escapeT.toFixed(1)} s`, sc.escape)}
        ${this.retries ? row('Checkpoint retries', `${this.retries}`, -this.retries * 5) : ''}
        </table>`,
      buttons: [{ label: 'FLY AGAIN', onClick: () => this.hooks.restart && this.hooks.restart() }, { label: 'MENU', alt: true, onClick: () => this.hooks.menu && this.hooks.menu() }],
    });
  }

  // test / debug: complete the current phase instantly
  debugSkip() {
    this._debugUsed = true; // debug-skipped runs never write best times
    if (this.ui.cardOpen && this.state === 'briefing') { this.ui.hideCard(); this._startPhase(1); return 'launch'; }
    if (this.phase === 1) {
      while (this.waveIdx < 3) this._courierWave();
      for (const cr of this.couriers) if (cr.status === 'live') { cr.fm._killer = 'player'; cr.fm._killedBy = 'laser'; cr.fm.damage(9999); }
      this.nextWaveT = 0;
      return 'phase1';
    }
    if (this.phase === 2 && this.state === 'running') { for (const py of this.pylons) if (py.proxy.alive) { py.proxy.alive = false; py.proxy.health = 0; this._pylonDown(py); } return 'phase2'; }
    if (this.phase === 2 && this.state === 'collapse') { this.collapseT = 99; return 'collapse'; }
    if (this.phase === 3) { for (const nd of this.nodes) if (nd.proxy.alive) { nd.proxy.alive = false; this._nodeDown(nd); } return 'phase3'; }
    if (this.phase === 4 && this.state === 'escape') {
      const p = this.player; p.position.z = this.C.z + ESCAPE_DIST + 600; return 'escape';
    }
    if (this.state === 'finale') { this.finaleT = 99; return 'finale'; }
    return null;
  }

  dispose() {
    this.world.collide = this._origCollide;
    this.combat.onEvent = this._prevOnEvent;
    for (const r of [...this.combat.remotes]) if (r.fm.isMissionTarget) this.combat.removeRemote(r.fm);
    this.world.scene.remove(this.group); this.world.scene.remove(this.beam); this.world.scene.remove(this.shock);
    this.sfx.dispose();
    this.ui.dispose();
  }
}

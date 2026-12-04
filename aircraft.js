// aircraft.js — jet data + hybrid flight model (Agent A)
// Body frame: forward = -Z, up = +Y, right = +X. Units: m, s, kg, N.
import * as THREE from 'three';

const G = 9.80665;
const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
const MAX_SUBSTEP = 1 / 120;
const Q_REF = 14000;        // dynamic pressure (Pa) for full control authority
const WEATHERCOCK = 1.0;    // pitch/yaw static stability (1/s at Q_REF)
const TRIM_FACTOR = 1.0;    // FBW auto-trim toward 1 g along body up (wings level holds ~level flight)
const AOA_GAIN = 4.0;       // AoA limiter gain (1/s)
const STALL_DROP = 2.2;     // nose-drop rate per rad beyond stall (1/s)
const FUEL_SCALE = 0.6;     // gameplay scaling of real fuel burn
const CY_BETA = 0.9;        // side-force slope per rad (ref. wing area)

// ----------------------------------------------------------------------------
// Aircraft data (published / plausible open-source figures)
// tsfc in kg/(N*s): ~0.75 lb/lbf/h dry = 2.1e-5, ~2.0 lb/lbf/h reheat = 5.7e-5
// postStall: 0..1 controllability beyond stall (TVC / high-AoA design)
// aoaLimit: flight-control AoA limiter (deg)
// ----------------------------------------------------------------------------
export const AIRCRAFT = {
  'F-16C': {
    key: 'F-16C', name: 'F-16C Fighting Falcon', nation: 'USA', role: 'Multirole fighter', modelType: 'f16',
    emptyMass: 8570, fuelMass: 3200, wingArea: 27.87, wingSpan: 9.96, length: 15.06,
    dryThrust: 76300, abThrust: 127000,
    cd0: 0.0175, k: 0.112, clAlpha: 3.65, clMax: 1.7, stallAoA: 26,
    maxG: 9, minG: -3, maxRollRate: 320, maxPitchRate: 26, maxYawRate: 12, maxMach: 2.0,
    aoaLimit: 25, postStall: 0.0, tsfcDry: 2.1e-5, tsfcAB: 5.6e-5,
    gunName: 'M61A1 Vulcan 20mm', gunAmmo: 511, gunRpm: 6000,
    missiles: 6, missileName: 'AIM-9X', flares: 30,
    description: 'Lightweight fly-by-wire dogfighter. Blistering roll rate, 9 G sustained turns and excellent visibility, but the FBW limiter holds AoA to 25 deg and fuel is limited.',
  },
  'F-15C': {
    key: 'F-15C', name: 'F-15C Eagle', nation: 'USA', role: 'Air superiority fighter', modelType: 'f15',
    emptyMass: 12700, fuelMass: 6100, wingArea: 56.5, wingSpan: 13.05, length: 19.43,
    dryThrust: 129800, abThrust: 211400,
    cd0: 0.0145, k: 0.132, clAlpha: 3.5, clMax: 1.5, stallAoA: 30,
    maxG: 9, minG: -3, maxRollRate: 220, maxPitchRate: 24, maxYawRate: 12, maxMach: 2.5,
    aoaLimit: 32, postStall: 0.15, tsfcDry: 2.1e-5, tsfcAB: 5.6e-5,
    gunName: 'M61A1 Vulcan 20mm', gunAmmo: 940, gunRpm: 6000,
    missiles: 8, missileName: 'AIM-9M', flares: 30,
    description: 'Big-wing energy fighter with huge thrust and fuel. Fastest jet here at altitude; low wing loading, but heavier and slower to roll than the Viper.',
  },
  'FA-18E': {
    key: 'FA-18E', name: 'F/A-18E Super Hornet', nation: 'USA', role: 'Carrier multirole fighter', modelType: 'f18',
    emptyMass: 14552, fuelMass: 6780, wingArea: 46.45, wingSpan: 13.62, length: 18.31,
    dryThrust: 124600, abThrust: 195800,
    cd0: 0.022, k: 0.1, clAlpha: 3.9, clMax: 1.95, stallAoA: 40,
    maxG: 7.5, minG: -3, maxRollRate: 190, maxPitchRate: 25, maxYawRate: 16, maxMach: 1.8,
    aoaLimit: 45, postStall: 0.5, tsfcDry: 2.1e-5, tsfcAB: 5.7e-5,
    gunName: 'M61A2 Vulcan 20mm', gunAmmo: 412, gunRpm: 6000,
    missiles: 8, missileName: 'AIM-9X', flares: 30,
    description: 'LEX-equipped "Rhino" with superb high-AoA handling and nose authority at low speed. Draggy and limited to 7.5 G; bleeds energy quickly.',
  },
  'F-22A': {
    key: 'F-22A', name: 'F-22A Raptor', nation: 'USA', role: 'Stealth air dominance fighter', modelType: 'f22',
    emptyMass: 19700, fuelMass: 8200, wingArea: 78.04, wingSpan: 13.56, length: 18.92,
    dryThrust: 232000, abThrust: 312000,
    cd0: 0.016, k: 0.14, clAlpha: 3.4, clMax: 1.8, stallAoA: 35,
    maxG: 9, minG: -3, maxRollRate: 240, maxPitchRate: 30, maxYawRate: 20, maxMach: 2.25,
    aoaLimit: 60, postStall: 1.0, tsfcDry: 2.0e-5, tsfcAB: 5.4e-5,
    gunName: 'M61A2 Vulcan 20mm', gunAmmo: 480, gunRpm: 6000,
    missiles: 6, missileName: 'AIM-9X', flares: 24,
    description: 'Thrust-vectoring supercruiser. Highest thrust-to-weight, controllable to 60 deg AoA and pitch authority even at very low speed.',
  },
  'F-35A': {
    key: 'F-35A', name: 'F-35A Lightning II', nation: 'USA', role: 'Stealth multirole fighter', modelType: 'f35',
    emptyMass: 13290, fuelMass: 8278, wingArea: 42.7, wingSpan: 10.7, length: 15.67,
    dryThrust: 125000, abThrust: 191000,
    cd0: 0.021, k: 0.14, clAlpha: 3.5, clMax: 1.65, stallAoA: 35,
    maxG: 9, minG: -3, maxRollRate: 200, maxPitchRate: 24, maxYawRate: 14, maxMach: 1.6,
    aoaLimit: 50, postStall: 0.4, tsfcDry: 2.0e-5, tsfcAB: 5.5e-5,
    gunName: 'GAU-22/A 25mm', gunAmmo: 182, gunRpm: 3300,
    missiles: 6, missileName: 'AIM-9X', flares: 24,
    description: 'Single-engine stealth jet with lots of internal fuel and strong high-AoA nose authority. Heavy and draggy in sustained turns; small gun magazine.',
  },
  'Su-27': {
    key: 'Su-27', name: 'Su-27 Flanker-B', nation: 'Russia', role: 'Air superiority fighter', modelType: 'su27',
    emptyMass: 16380, fuelMass: 9400, wingArea: 62.0, wingSpan: 14.7, length: 21.9,
    dryThrust: 149000, abThrust: 245200,
    cd0: 0.0155, k: 0.11, clAlpha: 3.6, clMax: 1.7, stallAoA: 30,
    maxG: 9, minG: -3, maxRollRate: 240, maxPitchRate: 25, maxYawRate: 13, maxMach: 2.35,
    aoaLimit: 35, postStall: 0.35, tsfcDry: 2.2e-5, tsfcAB: 5.8e-5,
    gunName: 'GSh-30-1 30mm', gunAmmo: 150, gunRpm: 1500,
    missiles: 6, missileName: 'R-73', flares: 32,
    description: 'Long-legged, fast, agile Flanker with an enormous fuel load. Soft AoA limiter lets you pull past the stall into a Cobra if you dare.',
  },
  'MiG-29': {
    key: 'MiG-29', name: 'MiG-29 Fulcrum-A', nation: 'Russia', role: 'Frontline fighter', modelType: 'mig29',
    emptyMass: 11000, fuelMass: 3500, wingArea: 38.0, wingSpan: 11.36, length: 17.32,
    dryThrust: 98800, abThrust: 162800,
    cd0: 0.0175, k: 0.115, clAlpha: 3.6, clMax: 1.65, stallAoA: 30,
    maxG: 9, minG: -3, maxRollRate: 250, maxPitchRate: 27, maxYawRate: 14, maxMach: 2.25,
    aoaLimit: 33, postStall: 0.25, tsfcDry: 2.6e-5, tsfcAB: 6.8e-5,
    gunName: 'GSh-30-1 30mm', gunAmmo: 150, gunRpm: 1500,
    missiles: 6, missileName: 'R-73', flares: 30,
    description: 'Nimble point-defence fighter: fast pitch, punchy climb and a high-AoA capable airframe, but thirsty RD-33 engines and small tanks.',
  },
  'Su-57': {
    key: 'Su-57', name: 'Su-57 Felon', nation: 'Russia', role: 'Stealth multirole fighter', modelType: 'su57',
    emptyMass: 18000, fuelMass: 10300, wingArea: 78.8, wingSpan: 14.1, length: 20.1,
    dryThrust: 176600, abThrust: 294200,
    cd0: 0.017, k: 0.14, clAlpha: 3.5, clMax: 1.85, stallAoA: 35,
    maxG: 9, minG: -3, maxRollRate: 250, maxPitchRate: 32, maxYawRate: 22, maxMach: 2.0,
    aoaLimit: 70, postStall: 1.0, tsfcDry: 2.1e-5, tsfcAB: 5.6e-5,
    gunName: 'GSh-30-1 30mm', gunAmmo: 150, gunRpm: 1800,
    missiles: 6, missileName: 'R-74M2', flares: 32,
    description: '3D thrust-vectoring supermaneuverable fighter. Huge thrust, extreme post-stall agility to 70 deg AoA and big internal fuel.',
  },
};

// ----------------------------------------------------------------------------
// helpers
// ----------------------------------------------------------------------------
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

const _atm = { rho: 1.225, a: 340.3, sigma: 1 };
function isa(h) {
  h = clamp(h, -500, 30000);
  let T, p;
  if (h < 11000) {
    T = 288.15 - 0.0065 * h;
    p = 101325 * Math.pow(T / 288.15, 5.25588);
  } else {
    T = 216.65;
    p = 22632.1 * Math.exp((-G * (h - 11000)) / (287.053 * T));
  }
  _atm.rho = p / (287.053 * T);
  _atm.a = Math.sqrt(1.4 * 287.053 * T);
  _atm.sigma = _atm.rho / 1.225;
  return _atm;
}

function machLiftFactor(M) {
  if (M <= 1) return 1 + 0.25 * M * M;
  return Math.max(0.65, 1.25 - 0.45 * (M - 1));
}

function waveDrag(s, M) {
  let cd = 0;
  if (M > 0.8) {
    if (M < 1.05) { const t = (M - 0.8) / 0.25; cd = s.cd0 * 2.3 * t * t; }
    else cd = s.cd0 * 2.3 * (1 - 0.4 * Math.min(1, (M - 1.05) / 1.2));
  }
  if (M > s.maxMach) { const o = M - s.maxMach; cd += 0.25 * o + 2.0 * o * o; }
  return cd;
}

// CL for alpha >= 0 (rad); smooth saturation to clMax, post-stall decay to flat-plate.
function liftCoef(s, a, clA, stallRad) {
  const lin = clA * a;
  const knee = 0.72 * s.clMax;
  let cl = lin <= knee ? lin : knee + (s.clMax - knee) * Math.tanh((lin - knee) / (s.clMax - knee));
  if (a > stallRad) {
    const over = a - stallRad;
    const keep = 0.45 + 0.4 * (s.postStall || 0); // TVC / vortex-lift jets keep more lift
    const decay = cl * Math.max(keep, 1 - 1.8 * over);
    const flat = 0.95 * Math.sin(2 * Math.min(a, Math.PI / 2));
    cl = Math.max(flat, Math.min(cl, decay));
    if (a > Math.PI / 2) cl = flat;
  }
  return cl;
}

// scratch objects (no allocation in the hot loop)
const _fwd = new THREE.Vector3();
const _up = new THREE.Vector3();
const _right = new THREE.Vector3();
const _vhat = new THREE.Vector3();
const _liftDir = new THREE.Vector3();
const _sideDir = new THREE.Vector3();
const _force = new THREE.Vector3();
const _acc = new THREE.Vector3();
const _w = new THREE.Vector3();
const _dq = new THREE.Quaternion();
const _ctl = { pitch: 0, roll: 0, yaw: 0 };

// ----------------------------------------------------------------------------
export class FlightModel {
  constructor(specKey, position, quaternion) {
    const spec = AIRCRAFT[specKey] || AIRCRAFT['F-16C'];
    this.spec = spec;
    this.position = position ? position.clone() : new THREE.Vector3(0, 3000, 0);
    this.quaternion = quaternion ? quaternion.clone() : new THREE.Quaternion();
    this.velocity = new THREE.Vector3(0, 0, -250).applyQuaternion(this.quaternion);

    this.throttle = 0.7;
    this.afterburner = false;
    this.health = 100;
    this.alive = true;
    this.crashed = false;
    this.fuel = spec.fuelMass;
    this.groundHeightFn = (x, z) => 0;

    this.stalled = false;
    this.maxGLoad = 1;
    this.thrust = 0;              // current engine thrust (N)

    // internal state
    this._stallRad = spec.stallAoA * DEG;
    this._aoaLimRad = spec.aoaLimit * DEG;
    this._aoaNegRad = 15 * DEG;
    this._pitchRad = spec.maxPitchRate * DEG;
    this._rollRad = spec.maxRollRate * DEG;
    this._yawRad = spec.maxYawRate * DEG;
    this._pitchRate = 0; this._rollRate = 0; this._yawRate = 0;   // rad/s, body
    this._gammaDot = 0;
    this._aoa = 0; this._beta = 0; this._g = 1; this._mach = 0;
    this._tumble = new THREE.Vector3();
    this._time = 0;

    // start the engine at its steady value for the initial throttle
    isa(this.position.y);
    this.thrust = this._thrustTarget(250 / _atm.a, _atm.sigma);
    this.afterburner = false;
    this._mach = 250 / _atm.a;
  }

  get mass() { return this.spec.emptyMass + Math.max(0, this.fuel); }

  _thrustTarget(M, sigma) {
    const s = this.spec;
    if (this.fuel <= 0) { this.afterburner = false; return 0; }
    const t = clamp(this.throttle, 0, 1);
    let T;
    if (t > 0.9) {
      this.afterburner = true;
      const f = (t - 0.9) / 0.1;
      T = s.dryThrust + (s.abThrust - s.dryThrust) * (0.55 + 0.45 * f);
      T *= 1 + 0.45 * Math.min(M, 2.5);
    } else {
      this.afterburner = false;
      T = s.dryThrust * (0.06 + 0.94 * Math.pow(t / 0.9, 1.6));
      T *= 1 + 0.12 * Math.min(M, 2.5);
    }
    return T * Math.pow(sigma, 0.75);
  }

  update(dt, controls) {
    if (!(dt > 0)) return;
    dt = Math.min(dt, 0.1);
    const c = controls || {};
    if (typeof c.throttle === 'number' && isFinite(c.throttle)) this.throttle = clamp(c.throttle, 0, 1);
    _ctl.pitch = clamp(+c.pitch || 0, -1, 1);
    _ctl.roll = clamp(+c.roll || 0, -1, 1);
    _ctl.yaw = clamp(+c.yaw || 0, -1, 1);

    if (this.crashed) return;
    const n = Math.max(1, Math.ceil(dt / MAX_SUBSTEP - 1e-9));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      if (this.alive) this._step(h, _ctl);
      else this._deadStep(h);
      if (this._checkGround()) break;
    }
  }

  _checkGround() {
    const gh = this.groundHeightFn(this.position.x, this.position.z);
    if (this.position.y < gh + 2) {
      this.position.y = gh + 2;
      this.crashed = true;
      this.alive = false;
      this.health = 0;
      this.velocity.set(0, 0, 0);
      this.thrust = 0;
      this.afterburner = false;
      return true;
    }
    return false;
  }

  _axes() {
    const q = this.quaternion;
    _fwd.set(0, 0, -1).applyQuaternion(q);
    _up.set(0, 1, 0).applyQuaternion(q);
    _right.set(1, 0, 0).applyQuaternion(q);
  }

  _step(dt, c) {
    const s = this.spec;
    const v = this.velocity;
    const m = this.mass;
    this._time += dt;
    const atm = isa(this.position.y);

    // ---------------- flow angles (pre-rotation) ----------------
    this._axes();
    let V = v.length();
    if (!isFinite(V)) { v.copy(_fwd).multiplyScalar(200); V = 200; }
    const Vs = Math.max(V, 1);
    let vF = v.dot(_fwd), vU = v.dot(_up), vR = v.dot(_right);
    let alpha = Math.atan2(-vU, vF);
    let beta = Math.asin(clamp(vR / Vs, -1, 1));
    const M = V / atm.a;
    const qd = 0.5 * atm.rho * V * V;
    const qS = Math.max(qd * s.wingArea, 1);
    const clA = s.clAlpha * machLiftFactor(M);
    const stallRad = this._stallRad;
    const alphaC = clamp(alpha, -Math.PI / 2, Math.PI / 2);

    // ---------------- engine ----------------
    const target = this._thrustTarget(M, atm.sigma);
    const spoolT = target > this.thrust ? (this.afterburner ? 0.5 : 0.9) : 0.6;
    this.thrust += (target - this.thrust) * Math.min(1, dt / spoolT);
    if (this.fuel > 0) {
      const tsfc = this.afterburner ? s.tsfcAB : s.tsfcDry;
      this.fuel = Math.max(0, this.fuel - this.thrust * tsfc * FUEL_SCALE * dt);
    }

    // ---------------- control laws (rate commands) ----------------
    const qRatio = qd / Q_REF;
    const auth = clamp(Math.pow(Math.max(qRatio, 0), 0.75), 0.05, 1);
    const tvc = s.postStall * clamp(this.thrust / s.abThrust, 0, 1) * 0.8;
    const pAuth = Math.max(auth, tvc);
    const kwc = WEATHERCOCK * clamp(qRatio, 0.15, 1.4);
    const upY = _up.y;

    // Pitch: stick rate + partial 1g auto-trim - weathercock, then g / AoA limiter
    let aTrim = (m * G * upY) / (qS * clA);
    aTrim = clamp(aTrim, -0.08, 0.6 * stallRad);
    // stick = pitch-rate demand; static stability (weathercock toward trim AoA) fades as stick is applied
    const stickAbs = Math.abs(c.pitch);
    let wNet = c.pitch * this._pitchRad * pAuth + kwc * (aTrim * TRIM_FACTOR - alphaC) * (1 - 0.85 * stickAbs);
    // very low dynamic pressure: nose falls toward the flight path
    const lowQ = clamp(1 - qRatio / 0.2, 0, 1) * (1 - 0.7 * s.postStall);
    wNet -= lowQ * 0.8 * alphaC;
    const gd = this._gammaDot;
    const hiG = ((s.maxG - upY) * G) / Vs;
    const loG = ((s.minG - upY) * G) / Vs;
    const hiA = gd + AOA_GAIN * (this._aoaLimRad - alphaC);
    const loA = gd + AOA_GAIN * (-this._aoaNegRad - alphaC);
    let hi = Math.min(hiG, hiA), lo = Math.max(loG, loA);
    if (hi < lo) { const mid = 0.5 * (hi + lo); hi = mid; lo = mid; }
    wNet = clamp(wNet, lo, hi);
    // stall: nose drops (less for TVC / high-AoA jets)
    const absA = Math.abs(alphaC);
    this.stalled = absA > stallRad;
    if (this.stalled) {
      wNet -= Math.sign(alphaC) * STALL_DROP * (absA - stallRad) * (1 - 0.75 * s.postStall);
    }
    const maxW = this._pitchRad * 1.6;
    wNet = clamp(wNet, -maxW, maxW);

    // Roll: reduced at high AoA and low q
    const highA = clamp(1 - (absA - 0.5 * stallRad) / (1.5 * stallRad), 0.3, 1);
    const rollAuth = Math.max(auth, tvc * 0.5) * highA * (M > 1.2 ? 0.85 : 1);
    let wRoll = c.roll * this._rollRad * rollAuth;
    // post-stall wing rock for non-TVC jets
    if (this.stalled && s.postStall < 0.6) {
      wRoll += Math.sin(this._time * 6) * 0.6 * (absA - stallRad) * (1 - s.postStall);
    }

    // Yaw: rudder + directional stability (nose into the relative wind)
    const wYaw = c.yaw * this._yawRad * pAuth + 1.5 * clamp(qRatio, 0.15, 1.4) * beta;

    const kp = Math.min(1, dt / 0.1), kr = Math.min(1, dt / 0.09), ky = Math.min(1, dt / 0.25);
    this._pitchRate += (wNet - this._pitchRate) * kp;
    this._rollRate += (wRoll - this._rollRate) * kr;
    this._yawRate += (wYaw - this._yawRate) * ky;

    // integrate attitude: body angular velocity (pitch about +X, yaw-right about -Y, roll-right about -Z)
    _w.set(this._pitchRate, -this._yawRate, -this._rollRate);
    const wl = _w.length();
    if (wl > 1e-9) {
      _dq.setFromAxisAngle(_w.multiplyScalar(1 / wl), wl * dt);
      this.quaternion.multiply(_dq).normalize();
    }

    // ---------------- forces (post-rotation) ----------------
    this._axes();
    vF = v.dot(_fwd); vU = v.dot(_up); vR = v.dot(_right);
    alpha = Math.atan2(-vU, vF);
    beta = Math.asin(clamp(vR / Vs, -1, 1));
    const aAbs = Math.abs(alpha);

    if (V > 0.5) _vhat.copy(v).multiplyScalar(1 / V); else _vhat.copy(_fwd);

    // lift direction: body up, made perpendicular to velocity
    _liftDir.copy(_up).addScaledVector(_vhat, -_up.dot(_vhat));
    let ll = _liftDir.length();
    if (ll > 1e-6) _liftDir.multiplyScalar(1 / ll); else _liftDir.copy(_up);
    _sideDir.copy(_right).addScaledVector(_vhat, -_right.dot(_vhat));
    ll = _sideDir.length();
    if (ll > 1e-6) _sideDir.multiplyScalar(1 / ll); else _sideDir.copy(_right);

    let CL = Math.sign(alpha) * liftCoef(s, aAbs, clA, stallRad);
    let L = qd * s.wingArea * CL;
    const Lmax = s.maxG * m * G * 1.08, Lmin = s.minG * m * G * 1.08;
    if (L > Lmax) L = Lmax; else if (L < Lmin) L = Lmin;
    CL = L / qS; // effective CL for induced drag

    const kInd = s.k * (1 + 0.6 * Math.max(0, M - 1));
    let CD = s.cd0 + waveDrag(s, M) + kInd * CL * CL;
    const aD = Math.min(aAbs, Math.PI / 2);
    if (aD > stallRad) { const sa = Math.sin(aD), ss = Math.sin(stallRad); CD += 1.2 * (sa * sa - ss * ss); }
    const sb = Math.sin(beta); CD += 0.5 * sb * sb;
    const D = qd * s.wingArea * CD;
    const Y = -qd * s.wingArea * CY_BETA * beta;

    _force.set(0, 0, 0)
      .addScaledVector(_fwd, this.thrust)
      .addScaledVector(_liftDir, L)
      .addScaledVector(_sideDir, Y)
      .addScaledVector(_vhat, -D);

    this._g = _force.dot(_up) / (m * G);
    if (isFinite(this._g) && this._g > this.maxGLoad) this.maxGLoad = this._g;

    _acc.copy(_force).multiplyScalar(1 / m);
    _acc.y -= G;
    this._gammaDot = _acc.dot(_liftDir) / Vs;

    v.addScaledVector(_acc, dt);
    this.position.addScaledVector(v, dt);

    this._aoa = alpha * RAD;
    this._beta = beta * RAD;
    this._mach = M;
  }

  _deadStep(dt) {
    const v = this.velocity;
    const atm = isa(this.position.y);
    const V = v.length();
    this.thrust = 0;
    this.afterburner = false;
    // tumbling wreck: gravity + heavy drag
    const drag = (0.5 * atm.rho * V * 0.08 * this.spec.wingArea) / this.mass;
    v.addScaledVector(v, -Math.min(drag * dt, 0.5));
    v.y -= G * dt;
    this.position.addScaledVector(v, dt);
    if (this._tumble.lengthSq() === 0) this._tumble.set(Math.random() - 0.5, Math.random() - 0.5, (Math.random() - 0.5) * 3);
    _w.copy(this._tumble);
    const wl = _w.length();
    if (wl > 1e-9) {
      _dq.setFromAxisAngle(_w.multiplyScalar(1 / wl), wl * dt);
      this.quaternion.multiply(_dq).normalize();
    }
    this._g = 0;
    this._mach = V / atm.a;
  }

  damage(amount) {
    if (!this.alive) return;
    this.health -= amount;
    if (this.health <= 0) {
      this.health = 0;
      this.alive = false;
    }
  }

  // ---------------- getters ----------------
  get forward() { return new THREE.Vector3(0, 0, -1).applyQuaternion(this.quaternion); }
  get up() { return new THREE.Vector3(0, 1, 0).applyQuaternion(this.quaternion); }
  get right() { return new THREE.Vector3(1, 0, 0).applyQuaternion(this.quaternion); }
  get speed() { return this.velocity.length(); }
  get mach() { return this.velocity.length() / isa(this.position.y).a; }
  get altitude() { return this.position.y; }
  get aoa() { return this._aoa; }
  get sideslip() { return this._beta; }
  get gLoad() { return this._g; }
  get heading() {
    _fwd.set(0, 0, -1).applyQuaternion(this.quaternion);
    let hdg = Math.atan2(_fwd.x, -_fwd.z) * RAD;
    if (hdg < 0) hdg += 360;
    return hdg;
  }
  get pitchAngle() {
    _fwd.set(0, 0, -1).applyQuaternion(this.quaternion);
    return Math.asin(clamp(_fwd.y, -1, 1)) * RAD;
  }
  get rollAngle() {
    _up.set(0, 1, 0).applyQuaternion(this.quaternion);
    _right.set(1, 0, 0).applyQuaternion(this.quaternion);
    return Math.atan2(-_right.y, _up.y) * RAD;
  }
  get verticalSpeed() { return this.velocity.y; }
}

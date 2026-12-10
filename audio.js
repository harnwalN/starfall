// Synthesized combat audio (WebAudio, no asset files — every sound is generated here).
export class Audio {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this._cannon = 0;
    this._lastPew = 0;
    this._wasBoost = false;
    this._wasHot = false;
  }

  // Must be called from a user gesture (click / key).
  init() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const c = this.ctx = new AC();
    this.master = c.createGain(); this.master.gain.value = 0.5; this.master.connect(c.destination);
    const comp = c.createDynamicsCompressor(); comp.connect(this.master); this.out = comp;

    const len = c.sampleRate * 2;
    this.noise = c.createBuffer(1, len, c.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

    // engine hum: two detuned low oscillators + filtered noise rumble
    this.engNoise = this._noiseSrc(true);
    this.engFilter = c.createBiquadFilter(); this.engFilter.type = 'lowpass'; this.engFilter.frequency.value = 300;
    this.engGain = c.createGain(); this.engGain.gain.value = 0;
    this.engNoise.connect(this.engFilter).connect(this.engGain).connect(this.out);
    this.engNoise.start();
    this.engOsc = c.createOscillator(); this.engOsc.type = 'sawtooth'; this.engOsc.frequency.value = 55;
    this.engOsc2 = c.createOscillator(); this.engOsc2.type = 'triangle'; this.engOsc2.frequency.value = 82;
    this.engOscGain = c.createGain(); this.engOscGain.gain.value = 0;
    const of = c.createBiquadFilter(); of.type = 'lowpass'; of.frequency.value = 260;
    this.engOsc.connect(of); this.engOsc2.connect(of);
    of.connect(this.engOscGain).connect(this.out);
    this.engOsc.start(); this.engOsc2.start();

    // boost: band-passed noise roar
    this.boostN = this._noiseSrc(true);
    this.boostF = c.createBiquadFilter(); this.boostF.type = 'bandpass'; this.boostF.frequency.value = 600; this.boostF.Q.value = 0.6;
    this.boostGain = c.createGain(); this.boostGain.gain.value = 0;
    this.boostN.connect(this.boostF).connect(this.boostGain).connect(this.out); this.boostN.start();

    // alarm tone (overheat / hull critical)
    this.warnOsc = c.createOscillator(); this.warnOsc.type = 'square'; this.warnOsc.frequency.value = 880;
    this.warnGain = c.createGain(); this.warnGain.gain.value = 0;
    const wf = c.createBiquadFilter(); wf.type = 'lowpass'; wf.frequency.value = 2200;
    this.warnOsc.connect(wf).connect(this.warnGain).connect(this.out); this.warnOsc.start();
  }

  _noiseSrc(loop) {
    const s = this.ctx.createBufferSource(); s.buffer = this.noise; s.loop = loop;
    s.loopStart = Math.random(); return s;
  }

  _burst({ dur = 0.3, freq = 800, type = 'lowpass', gain = 0.5, sweepTo = null, q = 1, attack = 0 }) {
    if (!this.ctx || this.muted) return;
    const c = this.ctx, t = c.currentTime;
    const s = this._noiseSrc(false);
    const f = c.createBiquadFilter(); f.type = type; f.frequency.setValueAtTime(freq, t); f.Q.value = q;
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + dur);
    const g = c.createGain();
    if (attack > 0) { g.gain.setValueAtTime(0.001, t); g.gain.exponentialRampToValueAtTime(gain, t + attack); }
    else g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    s.connect(f).connect(g).connect(this.out);
    s.start(t, Math.random()); s.stop(t + dur + 0.05);
  }

  _blip(freq, dur, gain = 0.2, type = 'sine', slideTo = null, delay = 0) {
    if (!this.ctx || this.muted) return;
    const c = this.ctx, t = c.currentTime + delay;
    const o = c.createOscillator(); o.type = type; o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    const g = c.createGain(); g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g).connect(this.out); o.start(t); o.stop(t + dur + 0.02);
  }

  // Laser shot. faction 'accord' = brighter sine/triangle zip, 'throne' = harsher saw growl.
  // Alternates pitch per cannon. vol 0..1 (distance-scaled by caller for remote shots).
  laser(faction = 'accord', vol = 1) {
    if (!this.ctx || this.muted) return;
    const now = this.ctx.currentTime;
    if (now - this._lastPew < 0.025) return; // avoid stacking dozens per frame
    this._lastPew = now;
    this._cannon ^= 1;
    const alt = this._cannon ? 1 : 0.89;
    const c = this.ctx, t = now;
    const throne = faction === 'throne';
    const f0 = (throne ? 1150 : 1700) * alt, f1 = (throne ? 140 : 260) * alt;
    const dur = throne ? 0.2 : 0.16;
    const o = c.createOscillator(); o.type = throne ? 'sawtooth' : 'triangle';
    o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const o2 = c.createOscillator(); o2.type = throne ? 'square' : 'sine';
    o2.frequency.setValueAtTime(f0 * (throne ? 0.5 : 1.5), t); o2.frequency.exponentialRampToValueAtTime(f1 * 0.7, t + dur);
    const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.setValueAtTime(throne ? 2600 : 5000, t);
    f.frequency.exponentialRampToValueAtTime(400, t + dur);
    const g = c.createGain(); const peak = 0.16 * vol;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    const g2 = c.createGain(); g2.gain.value = throne ? 0.35 : 0.25;
    o.connect(f); o2.connect(g2).connect(f); f.connect(g).connect(this.out);
    o.start(t); o2.start(t); o.stop(t + dur + 0.02); o2.stop(t + dur + 0.02);
  }

  // our bolt hit something (hull)
  hit() { this._blip(1400, 0.05, 0.1, 'square', 700); this._burst({ dur: 0.06, freq: 3000, type: 'highpass', gain: 0.12 }); }
  // our bolt hit shields
  shieldHitOut() { this._blip(2400, 0.07, 0.07, 'sine', 3600); }
  // we got hit on shields: electric zap
  shieldZap() {
    this._blip(3200, 0.12, 0.1, 'sawtooth', 600);
    this._burst({ dur: 0.14, freq: 4200, type: 'bandpass', gain: 0.25, q: 6, sweepTo: 1500 });
  }
  // we got hit on hull: metallic crunch
  hullCrunch() {
    this._burst({ dur: 0.22, freq: 900, type: 'bandpass', gain: 0.7, q: 1.5, sweepTo: 250 });
    this._blip(160, 0.18, 0.25, 'square', 70);
    this._blip(530, 0.09, 0.08, 'triangle', 380);
  }
  playerHit(shield) { shield ? this.shieldZap() : this.hullCrunch(); }
  explosion(size = 1, dist = 1000) {
    const v = Math.min(1, 1500 / Math.max(300, dist)) * Math.min(1.2, size);
    this._burst({ dur: 1.8, freq: 1500, sweepTo: 50, gain: 0.9 * v });
    this._blip(80, 1.3, 0.6 * v, 'sine', 28);
  }
  kill(streak = 1) {
    const base = 660 * Math.pow(1.122, Math.min(streak - 1, 6));
    this._blip(base, 0.15, 0.18, 'triangle');
    this._blip(base * 1.5, 0.25, 0.18, 'triangle', null, 0.11);
  }
  victory() { [523, 659, 784, 1046].forEach((f, i) => this._blip(f, 0.35, 0.16, 'triangle', null, i * 0.14)); }
  defeat() { [392, 330, 262].forEach((f, i) => this._blip(f, 0.45, 0.16, 'triangle', null, i * 0.2)); }
  boostWhoosh() { this._burst({ dur: 0.9, freq: 250, type: 'bandpass', gain: 0.6, q: 0.7, sweepTo: 2200, attack: 0.08 }); }
  overheat() { this._blip(700, 0.25, 0.12, 'square', 300); this._burst({ dur: 0.5, freq: 5000, type: 'highpass', gain: 0.15 }); }
  ui() { this._blip(1200, 0.05, 0.08, 'triangle'); }

  // ---------- ground assault ----------
  // Infantry blaster per class. TROOPER = clipped mid zap, HEAVY = short low chug, SCOUT = sharp crack with a tail.
  // team 'red' is detuned lower and grittier.
  blaster(cls = 'TROOPER', vol = 1, team = 'blue', charge = 1) {
    if (!this.ctx || this.muted || vol <= 0.01) return;
    const c = this.ctx, t = c.currentTime;
    this._gLast = this._gLast || {};
    const key = cls + (vol > 0.6 ? 'L' : 'R');
    if (t - (this._gLast[key] || 0) < 0.035) return;
    this._gLast[key] = t;
    const red = team === 'red', k = red ? 0.84 : 1;
    const P = {
      TROOPER: { f0: 1500, f1: 230, dur: 0.11, a: 'square', b: 'sine', lp: 3800, g: 0.11, n: 2600 },
      HEAVY: { f0: 620, f1: 95, dur: 0.075, a: 'sawtooth', b: 'square', lp: 1700, g: 0.12, n: 900 },
      SCOUT: { f0: 2600, f1: 170, dur: 0.26, a: 'triangle', b: 'sawtooth', lp: 6000, g: 0.14, n: 4200 },
      carbine: { f0: 1500, f1: 230, dur: 0.11, a: 'square', b: 'sine', lp: 3800, g: 0.11, n: 2600 },
      burst: { f0: 1850, f1: 300, dur: 0.09, a: 'square', b: 'triangle', lp: 4400, g: 0.11, n: 3200 },
      scatter: { f0: 900, f1: 80, dur: 0.22, a: 'sawtooth', b: 'square', lp: 2400, g: 0.16, n: 1400, boom: 1 },
      smg: { f0: 2100, f1: 420, dur: 0.06, a: 'square', b: 'sine', lp: 5200, g: 0.08, n: 3600 },
      rotary: { f0: 620, f1: 95, dur: 0.075, a: 'sawtooth', b: 'square', lp: 1700, g: 0.12, n: 900 },
      charge: { f0: 3200, f1: 140, dur: 0.38, a: 'sawtooth', b: 'triangle', lp: 7000, g: 0.15, n: 5000, boom: 0.6 },
      rocket: { f0: 260, f1: 60, dur: 0.45, a: 'sawtooth', b: 'square', lp: 900, g: 0.12, n: 600, boom: 1.2 },
      dmr: { f0: 2600, f1: 170, dur: 0.26, a: 'triangle', b: 'sawtooth', lp: 6000, g: 0.14, n: 4200 },
      sniper: { f0: 3600, f1: 110, dur: 0.42, a: 'triangle', b: 'sawtooth', lp: 8000, g: 0.17, n: 5200, boom: 0.8 },
      pistol: { f0: 1250, f1: 160, dur: 0.14, a: 'square', b: 'triangle', lp: 3600, g: 0.13, n: 2200 },
      autopistol: { f0: 1900, f1: 380, dur: 0.06, a: 'square', b: 'sine', lp: 4600, g: 0.08, n: 3000 },
      bike: { f0: 1700, f1: 350, dur: 0.08, a: 'square', b: 'square', lp: 4200, g: 0.1, n: 2800 },
      turret: { f0: 820, f1: 140, dur: 0.09, a: 'sawtooth', b: 'square', lp: 2200, g: 0.13, n: 1300 },
      cannon: { f0: 180, f1: 40, dur: 0.6, a: 'sawtooth', b: 'square', lp: 700, g: 0.2, n: 500, boom: 2 },
    }[cls] || null;
    const q = P || { f0: 1500, f1: 230, dur: 0.11, a: 'square', b: 'sine', lp: 3800, g: 0.11, n: 2600 };
    const jit = 0.94 + Math.random() * 0.12;
    const o = c.createOscillator(); o.type = red && q.a === 'triangle' ? 'sawtooth' : q.a;
    o.frequency.setValueAtTime(q.f0 * k * jit, t); o.frequency.exponentialRampToValueAtTime(q.f1 * k, t + q.dur);
    const o2 = c.createOscillator(); o2.type = q.b;
    o2.frequency.setValueAtTime(q.f0 * 0.5 * k * jit, t); o2.frequency.exponentialRampToValueAtTime(q.f1 * 0.6 * k, t + q.dur);
    const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.setValueAtTime(q.lp * (red ? 0.8 : 1), t);
    f.frequency.exponentialRampToValueAtTime(300, t + q.dur);
    const g = c.createGain(); const peak = q.g * vol;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.001, t + q.dur);
    const g2 = c.createGain(); g2.gain.value = 0.3;
    o.connect(f); o2.connect(g2).connect(f); f.connect(g).connect(this.out);
    o.start(t); o2.start(t); o.stop(t + q.dur + 0.02); o2.stop(t + q.dur + 0.02);
    this._burst({ dur: 0.04, freq: q.n, type: 'bandpass', gain: 0.18 * vol, q: 1.2 });
    if (cls === 'SCOUT' || cls === 'dmr' || cls === 'sniper') this._blip(q.f0 * 0.3 * k, 0.2, 0.03 * vol, 'sine', 90, 0.09); // slap-back echo
    if (q.boom) { this._burst({ dur: 0.35 * q.boom, freq: 700, sweepTo: 60, gain: 0.35 * vol * q.boom * (cls === 'charge' ? charge : 1) }); this._blip(70, 0.3 * q.boom, 0.2 * vol, 'sine', 35); }
  }
  swapClack() { this._burst({ dur: 0.05, freq: 1800, type: 'bandpass', gain: 0.2, q: 3 }); this._blip(420, 0.05, 0.06, 'square', 300, 0.07); this._burst({ dur: 0.04, freq: 2400, type: 'bandpass', gain: 0.15, q: 4 }); }
  reloadSound() {
    this._blip(600, 0.06, 0.06, 'square', 300); this._burst({ dur: 0.25, freq: 900, type: 'bandpass', gain: 0.18, q: 2, sweepTo: 2600, attack: 0.05 });
    this._blip(1500, 0.08, 0.06, 'triangle', 2200, 0.35);
  }
  dryClick() { this._blip(2200, 0.03, 0.08, 'square'); }
  resupply() { [660, 880, 1100].forEach((f, i) => this._blip(f, 0.12, 0.08, 'triangle', null, i * 0.07)); }
  footstep(surface = 'dirt', vol = 0.5) {
    if (vol < 0.05) return;
    const v = 0.5 * vol;
    if (surface === 'metal' || surface === 'darkmetal' || surface === 'hull' || surface === 'tank' || surface === 'container' || surface === 'rust') {
      this._burst({ dur: 0.08, freq: 1300 + Math.random() * 400, type: 'bandpass', gain: 0.22 * v, q: 5 }); this._blip(240 + Math.random() * 40, 0.06, 0.05 * v, 'triangle');
    } else if (surface === 'concrete' || surface === 'stone' || surface === 'rock' || surface === 'crate') {
      this._burst({ dur: 0.06, freq: 2200 + Math.random() * 600, type: 'bandpass', gain: 0.16 * v, q: 1.5 });
    } else {
      this._burst({ dur: 0.11, freq: 700 + Math.random() * 300, type: 'lowpass', gain: 0.22 * v });
    }
  }
  slide() { this._burst({ dur: 0.7, freq: 600, type: 'bandpass', gain: 0.22, q: 0.8, sweepTo: 220 }); }
  vault() { this._burst({ dur: 0.25, freq: 400, type: 'bandpass', gain: 0.2, q: 1, sweepTo: 1200 }); this._blip(150, 0.12, 0.08, 'triangle', 90, 0.15); }
  landing(k = 1) { this._burst({ dur: 0.18 * k, freq: 500, type: 'lowpass', gain: 0.35 * Math.min(1, k) }); this._blip(80, 0.18, 0.18 * Math.min(1.4, k), 'sine', 45); }
  crateBreak(v = 0.5) { this._burst({ dur: 0.3, freq: 1200, type: 'bandpass', gain: 0.5 * v, q: 1.2, sweepTo: 300 }); this._blip(180, 0.15, 0.1 * v, 'square', 90); }
  vehicleEnter() { this._blip(220, 0.25, 0.08, 'sawtooth', 440); this._burst({ dur: 0.4, freq: 300, type: 'bandpass', gain: 0.2, q: 1, sweepTo: 900 }); }
  /** Announcer-style objective chimes (synthesized). kind: attack | lost | captured | neutral */
  announcer(kind) {
    if (kind === 'attack') { for (let i = 0; i < 3; i++) { this._blip(988, 0.13, 0.1, 'square', null, i * 0.22); this._blip(740, 0.13, 0.08, 'square', null, i * 0.22 + 0.11); } }
    else if (kind === 'lost') { [784, 622, 523, 392].forEach((f, i) => { this._blip(f, 0.3, 0.11, 'sawtooth', null, i * 0.12); this._blip(f / 2, 0.3, 0.05, 'sine', null, i * 0.12); }); }
    else if (kind === 'captured') { [523, 659, 784, 1046, 1318].forEach((f, i) => { this._blip(f, 0.26, 0.11, 'triangle', null, i * 0.09); this._blip(f * 1.5, 0.2, 0.03, 'sine', null, i * 0.09); }); }
    else { [660, 660].forEach((f, i) => this._blip(f, 0.18, 0.08, 'triangle', null, i * 0.16)); }
  }
  /** Far-off firefight: a muffled burst of zaps (+ an occasional distant boom). */
  distantBattle(k = 0.5, boom = false) {
    if (!this.ctx || this.muted) return;
    const n = 2 + Math.floor(Math.random() * 6 * k);
    const base = 500 + Math.random() * 700;
    for (let i = 0; i < n; i++) this._blip(base * (0.9 + Math.random() * 0.2), 0.07, 0.012 + 0.012 * k, Math.random() < 0.5 ? 'square' : 'sawtooth', base * 0.3, i * (0.07 + Math.random() * 0.05));
    if (boom) { this._burst({ dur: 1.6, freq: 260, sweepTo: 40, gain: 0.18 * k }); this._blip(46, 1.2, 0.12 * k, 'sine', 25); }
  }
  /** Continuous vehicle engine for the local occupant (type null = silent). */
  vehicleEngine(type, speed = 0, boost = false) {
    if (!this.ctx) return;
    const c = this.ctx, t = c.currentTime;
    if (!this._veng) {
      const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = 60;
      const o2 = c.createOscillator(); o2.type = 'triangle'; o2.frequency.value = 120;
      const n = this._noiseSrc(true);
      const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 400;
      const g = c.createGain(); g.gain.value = 0;
      o.connect(f); o2.connect(f); n.connect(f); f.connect(g).connect(this.out);
      o.start(); o2.start(); n.start();
      this._veng = { o, o2, f, g };
    }
    const E = this._veng, m = this.muted || !type || type === 'WARDEN' ? 0 : 1;
    const bike = type === 'SKIMMER';
    E.g.gain.setTargetAtTime(m * (bike ? 0.035 + speed * 0.05 : 0.05 + speed * 0.03) * (boost ? 1.5 : 1), t, 0.15);
    E.o.frequency.setTargetAtTime(bike ? 90 + speed * 160 + (boost ? 80 : 0) : 38 + speed * 22, t, 0.2);
    E.o2.frequency.setTargetAtTime(bike ? 181 + speed * 300 : 57 + speed * 30, t, 0.2);
    E.f.frequency.setTargetAtTime(bike ? 700 + speed * 1800 + (boost ? 1200 : 0) : 260 + speed * 300, t, 0.2);
  }
  impact(vol = 0.3) {
    this._burst({ dur: 0.07, freq: 2600 + Math.random() * 1500, type: 'bandpass', gain: 0.35 * vol, q: 2 });
    this._blip(380 + Math.random() * 200, 0.05, 0.12 * vol, 'square', 160);
  }
  headshot() { this._blip(1900, 0.06, 0.12, 'triangle', 2600); this._blip(2800, 0.09, 0.07, 'sine', null, 0.04); }
  grenadeThrow() { this._burst({ dur: 0.18, freq: 500, type: 'bandpass', gain: 0.18, q: 1.5, sweepTo: 1400 }); this._blip(900, 0.04, 0.05, 'square'); }
  grenadeBoom(dist = 30) {
    const v = Math.min(1, 30 / Math.max(8, dist));
    if (v < 0.03) return;
    this._burst({ dur: 1.3, freq: 1800, sweepTo: 60, gain: 0.95 * v });
    this._burst({ dur: 0.25, freq: 5000, type: 'highpass', gain: 0.3 * v });
    this._blip(75, 0.9, 0.65 * v, 'sine', 28);
  }
  capture(good = true) {
    const seq = good ? [587, 740, 880] : [740, 587, 440];
    seq.forEach((f, i) => { this._blip(f, 0.22, 0.12, 'triangle', null, i * 0.1); this._blip(f * 2, 0.16, 0.03, 'sine', null, i * 0.1); });
  }

  // ---------- ground assault: heroes, jets, killstreaks ----------
  // Continuous arc-blade hum for the nearest hero (level 0..1 from distance). One shared voice: cheap.
  heroHum(level = 0, team = 'blue') {
    if (!this.ctx) return;
    const c = this.ctx, t = c.currentTime;
    if (!this._hum) {
      const o1 = c.createOscillator(); o1.type = 'sawtooth'; o1.frequency.value = 74;
      const o2 = c.createOscillator(); o2.type = 'triangle'; o2.frequency.value = 149;
      const lfo = c.createOscillator(); lfo.type = 'sine'; lfo.frequency.value = 5.3;
      const lfoG = c.createGain(); lfoG.gain.value = 0.25;
      const trem = c.createGain(); trem.gain.value = 0.75;
      lfo.connect(lfoG).connect(trem.gain);
      const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 520; f.Q.value = 3;
      const g = c.createGain(); g.gain.value = 0;
      o1.connect(f); o2.connect(f); f.connect(trem).connect(g).connect(this.out);
      o1.start(); o2.start(); lfo.start();
      this._hum = { o1, o2, f, g };
    }
    const h = this._hum, red = team === 'red';
    h.g.gain.setTargetAtTime(this.muted ? 0 : 0.055 * Math.max(0, Math.min(1, level)), t, 0.12);
    h.o1.frequency.setTargetAtTime(red ? 62 : 74, t, 0.3);
    h.o2.frequency.setTargetAtTime(red ? 123 : 149, t, 0.3);
    h.f.frequency.setTargetAtTime(380 + 500 * level, t, 0.2);
  }
  swingWhoosh(vol = 1, heavy = false) {
    if (vol < 0.03) return;
    this._burst({ dur: heavy ? 0.32 : 0.22, freq: heavy ? 380 : 520, type: 'bandpass', gain: 0.5 * vol, q: 1.4, sweepTo: heavy ? 1800 : 2600, attack: 0.04 });
    this._blip(heavy ? 160 : 210, heavy ? 0.28 : 0.2, 0.07 * vol, 'sawtooth', heavy ? 70 : 110);
  }
  bladeHit(vol = 1) {
    if (vol < 0.03) return;
    this._burst({ dur: 0.16, freq: 3400, type: 'bandpass', gain: 0.45 * vol, q: 3, sweepTo: 900 });
    this._blip(880, 0.08, 0.12 * vol, 'square', 220);
    this._blip(140, 0.18, 0.18 * vol, 'sawtooth', 60);
  }
  guardAbsorb(vol = 1) {
    if (vol < 0.03) return;
    this._blip(2600, 0.09, 0.08 * vol, 'sine', 1300);
    this._burst({ dur: 0.1, freq: 5200, type: 'bandpass', gain: 0.2 * vol, q: 5, sweepTo: 2600 });
  }
  guardBreak(vol = 1) { this._blip(600, 0.4, 0.14 * vol, 'square', 90); this._burst({ dur: 0.35, freq: 2600, type: 'bandpass', gain: 0.35 * vol, q: 2, sweepTo: 300 }); }
  dashWhoosh(vol = 1) {
    if (vol < 0.03) return;
    this._burst({ dur: 0.35, freq: 300, type: 'bandpass', gain: 0.55 * vol, q: 0.9, sweepTo: 3200, attack: 0.02 });
    this._blip(420, 0.22, 0.06 * vol, 'triangle', 1400);
  }
  slamBoom(dist = 20) {
    const v = Math.min(1, 28 / Math.max(6, dist));
    if (v < 0.03) return;
    this._burst({ dur: 0.9, freq: 900, sweepTo: 45, gain: 0.9 * v });
    this._blip(58, 0.8, 0.7 * v, 'sine', 24);
    this._blip(190, 0.25, 0.2 * v, 'square', 60);
  }
  jetBurst(vol = 1) {
    if (vol < 0.03) return;
    this._burst({ dur: 0.45, freq: 700, type: 'bandpass', gain: 0.45 * vol, q: 0.6, sweepTo: 260, attack: 0.02 });
    this._burst({ dur: 0.2, freq: 2400, type: 'highpass', gain: 0.12 * vol });
  }
  reconPing() { [0, 0.18, 0.36].forEach((d, i) => this._blip(1320 - i * 180, 0.5, 0.11, 'sine', 900 - i * 100, d)); }
  orbitalWarn() {
    for (let i = 0; i < 6; i++) this._blip(i % 2 ? 740 : 990, 0.16, 0.09, 'square', null, i * 0.45);
    this._blip(110, 3.0, 0.07, 'sawtooth', 420);
  }
  orbitalBlast(dist = 40) {
    const v = Math.min(1, 50 / Math.max(10, dist));
    if (v < 0.03) return;
    this._burst({ dur: 1.8, freq: 2200, sweepTo: 40, gain: 1.0 * v });
    this._burst({ dur: 0.3, freq: 6000, type: 'highpass', gain: 0.35 * v });
    this._blip(48, 1.4, 0.8 * v, 'sine', 22);
  }
  heroEnter(good = true) {
    const seq = good ? [196, 247, 294, 392] : [220, 208, 175, 147];
    seq.forEach((f, i) => { this._blip(f, 0.5, 0.12, 'sawtooth', null, i * 0.16); this._blip(f * 2, 0.4, 0.04, 'triangle', null, i * 0.16); });
  }
  heroReady() { [523, 784, 1046].forEach((f, i) => this._blip(f, 0.3, 0.12, 'triangle', null, i * 0.09)); }
  streakReady() { [880, 1175].forEach((f, i) => this._blip(f, 0.22, 0.11, 'square', null, i * 0.1)); }

  // per-frame continuous sounds
  update(player, combat, gunFiring) {
    if (!this.ctx) return;
    const c = this.ctx, t = c.currentTime, m = this.muted ? 0 : 1;
    const alive = player.alive !== false;
    const thr = alive ? (player.throttle || 0) : 0;
    const boost = alive && !!player.boost;
    this.engGain.gain.setTargetAtTime(m * (alive ? 0.04 + thr * 0.08 : 0), t, 0.2);
    this.engFilter.frequency.setTargetAtTime(180 + thr * 400 + (boost ? 500 : 0), t, 0.2);
    this.engOsc.frequency.setTargetAtTime(45 + thr * 35 + (boost ? 25 : 0), t, 0.3);
    this.engOsc2.frequency.setTargetAtTime(67 + thr * 52 + (boost ? 38 : 0), t, 0.3);
    this.engOscGain.gain.setTargetAtTime(m * (alive ? 0.05 + thr * 0.05 : 0), t, 0.2);

    if (boost && !this._wasBoost) this.boostWhoosh();
    this._wasBoost = boost;
    this.boostGain.gain.setTargetAtTime(m * (boost ? 0.22 : 0), t, boost ? 0.1 : 0.3);
    this.boostF.frequency.setTargetAtTime(boost ? 1100 : 500, t, 0.3);

    const hot = alive && !!(combat && combat.overheated);
    if (hot && !this._wasHot) this.overheat();
    this._wasHot = hot;
    const spec = player.spec || {};
    const critical = alive && (player.health || 0) / (spec.hullMax || 100) < 0.25;
    const phase = (t * (hot ? 5 : 2.5)) % 1;
    const warn = (hot || critical) && phase < 0.5;
    this.warnOsc.frequency.setTargetAtTime(hot ? 990 : 620, t, 0.01);
    this.warnGain.gain.setTargetAtTime(m * (warn ? 0.045 : 0), t, 0.01);
  }
}

// ---------- ground assault v3 (appended): new weapon voices, gadgets, traversal, revives, events, sandstorm muffle ----------
const GA3_VOICES = {
  plasma: { f0: 520, f1: 180, dur: 0.12, a: 'sawtooth', b: 'triangle', lp: 1600, g: 0.07, n: 700, hiss: 1 },
  pulse: { f0: 980, f1: 160, dur: 0.09, a: 'square', b: 'sawtooth', lp: 2600, g: 0.11, n: 1600 },
  rail: { f0: 4200, f1: 300, dur: 0.18, a: 'triangle', b: 'square', lp: 9000, g: 0.13, n: 6000, crack: 1 },
  ion: { f0: 260, f1: 1400, dur: 0.5, a: 'sawtooth', b: 'sine', lp: 3000, g: 0.12, n: 900 },
  arclance: { f0: 1800, f1: 90, dur: 0.5, a: 'sawtooth', b: 'square', lp: 6000, g: 0.16, n: 3000, crack: 1 },
};
const _ga3Blaster = Audio.prototype.blaster;
Audio.prototype.blaster = function (cls = 'TROOPER', vol = 1, team = 'blue', charge = 1) {
  const q = GA3_VOICES[cls];
  if (!q) return _ga3Blaster.call(this, cls, vol, team, charge);
  if (!this.ctx || this.muted || vol <= 0.01) return;
  const c = this.ctx, t = c.currentTime;
  this._gLast = this._gLast || {};
  const key = cls + (vol > 0.6 ? 'L' : 'R');
  if (t - (this._gLast[key] || 0) < 0.035) return;
  this._gLast[key] = t;
  const k = team === 'red' ? 0.86 : 1, jit = 0.94 + Math.random() * 0.12;
  const o = c.createOscillator(); o.type = q.a;
  o.frequency.setValueAtTime(q.f0 * k * jit, t); o.frequency.exponentialRampToValueAtTime(q.f1 * k, t + q.dur);
  const o2 = c.createOscillator(); o2.type = q.b;
  o2.frequency.setValueAtTime(q.f0 * 0.5 * k, t); o2.frequency.exponentialRampToValueAtTime(q.f1 * 0.6 * k, t + q.dur);
  const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.setValueAtTime(q.lp, t); f.frequency.exponentialRampToValueAtTime(300, t + q.dur);
  const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(q.g * vol, t + 0.005); g.gain.exponentialRampToValueAtTime(0.001, t + q.dur);
  const g2 = c.createGain(); g2.gain.value = 0.3;
  o.connect(f); o2.connect(g2).connect(f); f.connect(g).connect(this.out);
  o.start(t); o2.start(t); o.stop(t + q.dur + 0.02); o2.stop(t + q.dur + 0.02);
  this._burst({ dur: q.hiss ? 0.16 : 0.04, freq: q.n, type: 'bandpass', gain: (q.hiss ? 0.22 : 0.18) * vol, q: q.hiss ? 0.6 : 1.2 });
  if (q.crack) this._burst({ dur: 0.08, freq: 7000, type: 'highpass', gain: 0.2 * vol });
};
Object.assign(Audio.prototype, {
  /** Sandstorm: lowpass the whole mix + a wind bed (k 0..1). */
  setMuffle(k = 0) {
    if (!this.ctx || !this.master) return;
    const c = this.ctx, t = c.currentTime;
    if (!this._muff) {
      if (k < 0.01) return;
      const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 20000;
      try { this.master.disconnect(); } catch (_) { /* ignore */ }
      this.master.connect(f).connect(c.destination);
      const n = this._noiseSrc(true), wf = c.createBiquadFilter(); wf.type = 'bandpass'; wf.frequency.value = 420; wf.Q.value = 0.5;
      const wg = c.createGain(); wg.gain.value = 0;
      n.connect(wf).connect(wg).connect(c.destination); n.start();
      this._muff = { f, wg, wf, k: 0 };
    }
    const M = this._muff;
    if (Math.abs(k - M.k) < 0.01) return;
    M.k = k;
    M.f.frequency.setTargetAtTime(20000 * Math.pow(1 - 0.92 * k, 2.2) + 600 * k, t, 0.3);
    M.wg.gain.setTargetAtTime(this.muted ? 0 : 0.09 * k, t, 0.4);
    M.wf.frequency.setTargetAtTime(380 + 160 * Math.sin(t * 0.7), t, 0.5);
  },
  dodge() { this._burst({ dur: 0.32, freq: 900, type: 'bandpass', gain: 0.22, q: 1.2, sweepTo: 260 }); this._blip(140, 0.12, 0.08, 'triangle', 80, 0.25); },
  zipline() { this._blip(1800, 0.05, 0.06, 'square'); this._burst({ dur: 1.2, freq: 2400, type: 'bandpass', gain: 0.12, q: 6, sweepTo: 3600, attack: 0.1 }); },
  grappleFire(v = 0.7) { this._blip(1200, 0.08, 0.1 * v, 'square', 400); this._burst({ dur: 0.5, freq: 1800, type: 'bandpass', gain: 0.18 * v, q: 4, sweepTo: 600 }); },
  ionCharge(v = 0.7) { this._blip(220, 0.4, 0.1 * v, 'sawtooth', 1600); this._burst({ dur: 0.45, freq: 3000, type: 'bandpass', gain: 0.15 * v, q: 8, sweepTo: 900 }); },
  ionZap(v = 0.6) { this._burst({ dur: 0.6, freq: 4200, type: 'bandpass', gain: 0.4 * v, q: 5, sweepTo: 900 }); this._blip(90, 0.5, 0.15 * v, 'square', 60); },
  barrierUp(v = 0.6) { [330, 495, 660].forEach((f, i) => this._blip(f, 0.25, 0.06 * v, 'sine', f * 1.5, i * 0.05)); this._burst({ dur: 0.4, freq: 1500, type: 'bandpass', gain: 0.12 * v, q: 3 }); },
  reviveChime() { [523, 784, 1046].forEach((f, i) => this._blip(f, 0.22, 0.09, 'triangle', null, i * 0.08)); },
  siren() { for (let i = 0; i < 3; i++) this._blip(520, 0.45, 0.07, 'sawtooth', 880, i * 0.5); },
});

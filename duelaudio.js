// STARFALL: SKYFALL DUEL — synthesized sound set (WebAudio, no assets), built on the shared Audio context/helpers
// from audio.js: per-weapon shots, rail charge whine, disc ricochets, rockets, explosions, jetpack loop, dash,
// grapple, pads, pickups, power-ups, hit / headshot / kill confirms, countdown and round stingers — plus the helix
// beam hum, storm-coil cracks, cinder-lobber thunks and bounces, flak airbursts, vortex swell + implosion, updraft
// whoosh, reserve-fuel blip and out-of-bounds recovery chime.
export class DuelAudio {
  constructor(audio) { this.a = audio; this._last = {}; this._jet = null; this._charge = null; this._beam = null; }
  get ok() { return !!(this.a && this.a.ctx && !this.a.muted); }
  _rl(key, gap) { const t = this.a.ctx ? this.a.ctx.currentTime : 0; if (t - (this._last[key] || 0) < gap) return false; this._last[key] = t; return true; }
  _b(o) { this.a._burst(o); }
  _p(f, d, g, type, slide, delay) { this.a._blip(f, d, g, type, slide, delay); }
  vol(dist) { return Math.min(1, 14 / Math.max(6, dist || 0)); }

  shot(w, v = 1, enemy = false) {
    if (!this.ok || v < 0.03) return;
    const k = enemy ? 0.86 : 1;
    switch (w) {
      case 'arc':
        if (!this._rl('arc' + enemy, 0.04)) return;
        this._p(1900 * k, 0.09, 0.12 * v, 'square', 420 * k); this._p(950 * k, 0.07, 0.05 * v, 'sine', 260);
        this._b({ dur: 0.04, freq: 3800, type: 'bandpass', gain: 0.14 * v, q: 1.4 }); break;
      case 'smg':
        if (!this._rl('smg' + enemy, 0.05)) return;
        this._p(2600 * k, 0.045, 0.07 * v, 'square', 900); this._b({ dur: 0.03, freq: 4600, type: 'bandpass', gain: 0.12 * v, q: 2 }); break;
      case 'scatter':
        this._b({ dur: 0.32, freq: 1600, sweepTo: 90, gain: 0.55 * v }); this._p(140 * k, 0.25, 0.25 * v, 'sawtooth', 45);
        this._p(720 * k, 0.12, 0.06 * v, 'square', 180); break;
      case 'disc':
        this._p(420 * k, 0.28, 0.1 * v, 'sawtooth', 1400); this._p(880 * k, 0.2, 0.05 * v, 'triangle', 2600);
        this._b({ dur: 0.25, freq: 900, type: 'bandpass', gain: 0.2 * v, q: 3, sweepTo: 3000 }); break;
      case 'swarm':
        if (!this._rl('swarm' + enemy, 0.03)) return;
        this._b({ dur: 0.4, freq: 500, type: 'bandpass', gain: 0.3 * v, q: 0.8, sweepTo: 2200, attack: 0.02 }); this._p(300 * k, 0.15, 0.05 * v, 'square', 120); break;
      case 'helix':
        // the continuous hum is the beam() loop; ticks only add a faint fizz
        if (!this._rl('helix' + enemy, 0.12)) return;
        this._b({ dur: 0.05, freq: 5200 * k, type: 'bandpass', gain: 0.05 * v, q: 3 }); break;
      case 'coil':
        this._b({ dur: 0.16, freq: 2600 * k, type: 'highpass', gain: 0.32 * v }); this._p(90 * k, 0.12, 0.12 * v, 'sawtooth', 40);
        this._p(3400 * k, 0.06, 0.05 * v, 'square', 1200); this._b({ dur: 0.08, freq: 7000, type: 'bandpass', gain: 0.18 * v, q: 1.5, attack: 0.002 }); break;
      case 'lobber':
        this._p(180 * k, 0.18, 0.22 * v, 'sine', 70); this._b({ dur: 0.14, freq: 700 * k, type: 'bandpass', gain: 0.3 * v, q: 1.5, sweepTo: 220 });
        this._p(520 * k, 0.06, 0.05 * v, 'square', 300); break;
      case 'flak':
        this._b({ dur: 0.22, freq: 1300 * k, sweepTo: 160, gain: 0.42 * v }); this._p(110 * k, 0.16, 0.18 * v, 'square', 60);
        this._b({ dur: 0.05, freq: 4200, type: 'highpass', gain: 0.18 * v }); break;
      case 'vortex':
        this._p(240 * k, 0.4, 0.14 * v, 'sine', 60); this._p(480 * k, 0.35, 0.06 * v, 'triangle', 120);
        this._b({ dur: 0.4, freq: 300, type: 'bandpass', gain: 0.22 * v, q: 2, sweepTo: 1800 }); break;
      case 'rail':
        this._p(5200 * k, 0.45, 0.1 * v, 'sawtooth', 120); this._p(2600 * k, 0.6, 0.08 * v, 'sine', 300);
        this._b({ dur: 0.5, freq: 6000, type: 'highpass', gain: 0.25 * v }); this._b({ dur: 0.6, freq: 900, sweepTo: 60, gain: 0.45 * v });
        this._p(60, 0.5, 0.25 * v, 'sine', 30); break;
    }
  }
  /** Continuous rail-lance charge whine (level 0..1, 0 = off). */
  charge(level) {
    if (!this.a.ctx) return;
    const c = this.a.ctx, t = c.currentTime;
    if (!this._charge) {
      const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = 200;
      const o2 = c.createOscillator(); o2.type = 'sine'; o2.frequency.value = 400;
      const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 900; f.Q.value = 4;
      const g = c.createGain(); g.gain.value = 0;
      o.connect(f); o2.connect(f); f.connect(g).connect(this.a.out); o.start(); o2.start();
      this._charge = { o, o2, f, g };
    }
    const C = this._charge, on = level > 0.01 && !this.a.muted;
    C.g.gain.setTargetAtTime(on ? 0.025 + level * 0.05 : 0, t, 0.03);
    C.o.frequency.setTargetAtTime(180 + level * 900, t, 0.05);
    C.o2.frequency.setTargetAtTime(360 + level * 1900, t, 0.05);
    C.f.frequency.setTargetAtTime(700 + level * 3200, t, 0.05);
  }
  /** Continuous jetpack roar for the local pilot (+ the rival, distance-scaled). */
  jet(level, rival = 0) {
    if (!this.a.ctx) return;
    const c = this.a.ctx, t = c.currentTime;
    if (!this._jet) {
      const n = this.a._noiseSrc(true);
      const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 700; f.Q.value = 0.7;
      const g = c.createGain(); g.gain.value = 0;
      const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = 70;
      const of = c.createBiquadFilter(); of.type = 'lowpass'; of.frequency.value = 220;
      const og = c.createGain(); og.gain.value = 0;
      n.connect(f).connect(g).connect(this.a.out); o.connect(of).connect(og).connect(this.a.out);
      n.start(); o.start();
      this._jet = { f, g, o, og };
    }
    const J = this._jet, m = this.a.muted ? 0 : 1, L = Math.max(level, rival * 0.5);
    J.g.gain.setTargetAtTime(m * L * 0.2, t, level > 0 ? 0.04 : 0.12);
    J.og.gain.setTargetAtTime(m * level * 0.06, t, 0.06);
    J.f.frequency.setTargetAtTime(600 + level * 500, t, 0.1);
  }
  /** Continuous helix-beam hum while the local pilot holds the beam (ramp 0..1 raises the pitch). */
  beam(on, ramp = 0) {
    if (!this.a.ctx) return;
    const c = this.a.ctx, t = c.currentTime;
    if (!this._beam) {
      const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = 140;
      const o2 = c.createOscillator(); o2.type = 'square'; o2.frequency.value = 283;
      const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1200; f.Q.value = 3;
      const lfo = c.createOscillator(); lfo.frequency.value = 22; const lg = c.createGain(); lg.gain.value = 300; lfo.connect(lg).connect(f.frequency);
      const g = c.createGain(); g.gain.value = 0;
      o.connect(f); o2.connect(f); f.connect(g).connect(this.a.out); o.start(); o2.start(); lfo.start();
      this._beam = { o, o2, f, g };
    }
    const B = this._beam, live = on && !this.a.muted;
    B.g.gain.setTargetAtTime(live ? 0.035 + ramp * 0.03 : 0, t, 0.03);
    B.o.frequency.setTargetAtTime(140 + ramp * 160, t, 0.05); B.o2.frequency.setTargetAtTime(283 + ramp * 330, t, 0.05);
    B.f.frequency.setTargetAtTime(1100 + ramp * 1400, t, 0.05);
  }
  stopLoops() { this.jet(0, 0); this.charge(0); this.beam(false); }
  grenadeBounce(v) { if (!this.ok || v < 0.04 || !this._rl('gb', 0.05)) return; this._p(900, 0.06, 0.08 * v, 'triangle', 600); this._b({ dur: 0.04, freq: 2500, type: 'bandpass', gain: 0.12 * v, q: 4 }); }
  flakBurst(v) {
    if (!this.ok || v < 0.03 || !this._rl('flakb', 0.04)) return;
    this._b({ dur: 0.35, freq: 2400, sweepTo: 120, gain: 0.5 * v }); this._b({ dur: 0.06, freq: 6000, type: 'highpass', gain: 0.3 * v }); this._p(90, 0.25, 0.25 * v, 'sine', 40);
  }
  fieldOpen(v) { if (!this.ok || v < 0.03) return; this._p(70, 1.3, 0.2 * v, 'sine', 160); this._p(140, 1.2, 0.07 * v, 'sawtooth', 380); this._b({ dur: 1.3, freq: 200, type: 'bandpass', gain: 0.18 * v, q: 3, sweepTo: 900, attack: 0.3 }); }
  implode(v) {
    if (!this.ok || v < 0.03) return;
    this._b({ dur: 0.25, freq: 3000, sweepTo: 80, gain: 0.55 * v }); this._p(50, 0.5, 0.4 * v, 'sine', 25); this._p(1600, 0.15, 0.06 * v, 'square', 200);
  }
  zap(v, n = 1) { if (!this.ok || v < 0.03) return; for (let i = 0; i < Math.min(3, n); i++) this._b({ dur: 0.07, freq: 3000 + i * 900, type: 'bandpass', gain: 0.2 * v, q: 2, attack: 0.002 }); }
  lift() { if (this.ok && this._rl('lift', 0.4)) { this._b({ dur: 0.8, freq: 250, type: 'bandpass', gain: 0.28, q: 1.2, sweepTo: 1400, attack: 0.05 }); this._p(330, 0.5, 0.05, 'sine', 660); } }
  reserve() { if (this.ok) { this._p(660, 0.08, 0.1, 'square', 990); this._p(990, 0.12, 0.08, 'square', null, 0.08); } }
  recover() { if (this.ok) { [880, 660, 990].forEach((f, i) => this._p(f, 0.18, 0.08, 'triangle', null, i * 0.07)); this._b({ dur: 0.5, freq: 600, type: 'bandpass', gain: 0.22, q: 1, sweepTo: 3000 }); } }

  hitConfirm(head, kill) {
    if (!this.ok) return;
    if (kill) { this.a.kill(2); this._p(1320, 0.3, 0.1, 'triangle', null, 0.2); return; }
    if (head) { this.a.headshot(); return; }
    if (!this._rl('hit', 0.035)) return;
    this._p(1500, 0.04, 0.08, 'square', 1100); this._b({ dur: 0.03, freq: 5200, type: 'highpass', gain: 0.1 });
  }
  hurt(dmg, aegis) {
    if (!this.ok || !this._rl('hurt', 0.06)) return;
    const k = Math.min(1.4, 0.4 + dmg / 40);
    if (aegis) { this._p(2400, 0.12, 0.08 * k, 'sine', 3800); this._b({ dur: 0.12, freq: 4500, type: 'bandpass', gain: 0.18 * k, q: 6 }); return; }
    this._b({ dur: 0.2, freq: 700, type: 'bandpass', gain: 0.5 * k, q: 1.2, sweepTo: 200 }); this._p(110, 0.16, 0.2 * k, 'square', 55);
  }
  impact(w, v) { if (!this.ok || v < 0.04 || !this._rl('imp', 0.03)) return; this._b({ dur: 0.06, freq: 2400 + Math.random() * 1500, type: 'bandpass', gain: 0.3 * v, q: 2 }); }
  bounce(v) { if (!this.ok || v < 0.04) return; this._p(1800, 0.12, 0.08 * v, 'triangle', 3200); this._b({ dur: 0.05, freq: 5200, type: 'bandpass', gain: 0.15 * v, q: 5 }); }
  explosion(v) {
    if (!this.ok || v < 0.03 || !this._rl('boom', 0.04)) return;
    this._b({ dur: 0.9, freq: 1600, sweepTo: 50, gain: 0.7 * v }); this._p(70, 0.6, 0.45 * v, 'sine', 30); this._b({ dur: 0.18, freq: 5000, type: 'highpass', gain: 0.2 * v });
  }
  dash() { if (this.ok) this.a.dashWhoosh(0.8); }
  jump() { if (this.ok) this._b({ dur: 0.12, freq: 600, type: 'bandpass', gain: 0.12, q: 1, sweepTo: 1200 }); }
  jetStart() { if (this.ok) this.a.jetBurst(0.5); }
  wallKick() { if (this.ok) { this._b({ dur: 0.1, freq: 1400, type: 'bandpass', gain: 0.3, q: 4 }); this._p(320, 0.1, 0.1, 'square', 600); this.a.jetBurst(0.4); } }
  slide() { if (this.ok) this.a.slide(); }
  land(speed) { if (this.ok && speed > 6) this.a.landing(Math.min(1.3, speed / 18)); }
  pad() { if (this.ok) { this._p(220, 0.35, 0.16, 'sine', 880); this._p(440, 0.3, 0.08, 'triangle', 1760, 0.05); this._b({ dur: 0.4, freq: 400, type: 'bandpass', gain: 0.3, q: 1, sweepTo: 2400 }); } }
  grapple() { if (this.ok) { this._p(1200, 0.12, 0.08, 'square', 300); this._b({ dur: 0.25, freq: 2000, type: 'bandpass', gain: 0.22, q: 3, sweepTo: 600 }); } }
  grappleZip() { if (this.ok) this._b({ dur: 0.5, freq: 300, type: 'bandpass', gain: 0.25, q: 2, sweepTo: 1600 }); }
  grappleMiss() { if (this.ok) this._p(300, 0.08, 0.06, 'square', 200); }
  barrier() { if (this.ok) { this._p(3000, 0.2, 0.07, 'sawtooth', 900); this._b({ dur: 0.2, freq: 4000, type: 'bandpass', gain: 0.2, q: 6 }); } }
  pickup(kind) {
    if (!this.ok) return;
    if (kind === 'weapon') { this.a.swapClack(); this._p(880, 0.1, 0.08, 'triangle', null, 0.05); }
    else if (kind === 'health') [660, 990].forEach((f, i) => this._p(f, 0.14, 0.09, 'sine', null, i * 0.07));
    else [740, 1110, 1480].forEach((f, i) => this._p(f, 0.1, 0.07, 'triangle', null, i * 0.05));
  }
  power(kind, mine) {
    if (!this.ok) return;
    const seq = kind === 'over' ? [330, 440, 660] : kind === 'aegis' ? [520, 780, 1040] : [600, 900, 1350];
    seq.forEach((f, i) => { this._p(f, 0.35, mine ? 0.12 : 0.07, 'sawtooth', null, i * 0.09); this._p(f * 2, 0.25, 0.04, 'sine', null, i * 0.09); });
  }
  powerSpawn() { if (this.ok) [523, 784, 523, 784].forEach((f, i) => this._p(f, 0.14, 0.08, 'square', null, i * 0.12)); }
  tick(n) { if (this.ok) this._p(n > 0 ? 880 : 1320, n > 0 ? 0.12 : 0.4, 0.12, 'square'); }
  roundWin() { if (this.ok) [523, 659, 784].forEach((f, i) => this._p(f, 0.3, 0.13, 'triangle', null, i * 0.1)); }
  roundLose() { if (this.ok) [440, 349, 262].forEach((f, i) => this._p(f, 0.35, 0.12, 'triangle', null, i * 0.13)); }
  swap() { if (this.ok && this._rl('swap', 0.05)) this.a.swapClack(); }
  dry() { if (this.ok && this._rl('dry', 0.2)) this.a.dryClick(); }
  ui() { if (this.ok) this.a.ui(); }
}

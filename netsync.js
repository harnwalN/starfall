// STARFALL — online timing / smoothing toolkit (pure logic, no DOM, no three.js).
// Shared by net.js (RemoteShip), soldier.js (RemoteSoldier), infantry.js (bot proxies), vehicles.js and the UIs.
//  - ClockSync      NTP-style remote clock offset + RTT from ping/pong
//  - StreamTiming   per-stream jitter meter + adaptive interpolation delay (60–150 ms) + render clock
//  - InterpTrack    hermite (position + velocity) interpolation, capped extrapolation, teleport detection
//  - ErrorSmoother  decaying visual correction offset (no visible snaps except teleports)
//  - PoseHistory    short pose history (≤ 250 ms) for lag-compensated hit validation
//  - RowDelta       per-row delta compression for bot / vehicle snapshot arrays
//  - invite links, chat sanitizing, ICE helpers

const perfNow = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

export const INTERP_MIN_MS = 60;
export const INTERP_MAX_MS = 150;
export const MAX_REWIND_MS = 200;
export const HISTORY_MS = 250;

// ============================================================================ ClockSync
/** Estimates (remote clock - local clock) and round-trip time from ping/pong exchanges.
 *  Each sample: t0 local send, t1 remote receive, t2 remote send, t3 local receive.
 *  The sample with the smallest RTT in a sliding window carries the least queueing error (NTP's clock filter). */
export class ClockSync {
  constructor({ window = 12 } = {}) {
    this.window = window;
    this.samples = [];
    this.offset = 0;      // remote - local (ms), filtered
    this.rtt = 0;         // ms, smoothed
    this.minRtt = Infinity;
    this.rttVar = 0;      // ms, smoothed mean deviation
    this.count = 0;
  }
  get ready() { return this.count >= 3; }
  /** One-way latency estimate (ms). */
  get oneWay() { return Math.max(0, (Number.isFinite(this.minRtt) ? (this.minRtt * 0.5 + this.rtt * 0.5) : this.rtt) / 2); }

  addSample(t0, t1, t2, t3) {
    if (![t0, t1, t2, t3].every(Number.isFinite)) return false;
    const rtt = Math.max(0, (t3 - t0) - Math.max(0, t2 - t1));
    const off = ((t1 - t0) + (t2 - t3)) / 2;
    this.samples.push({ rtt, off, at: t3 });
    if (this.samples.length > this.window) this.samples.shift();
    let best = this.samples[0];
    for (const s of this.samples) if (s.rtt < best.rtt) best = s;
    if (this.count === 0) {
      this.offset = best.off; this.rtt = rtt; this.rttVar = 0;
    } else {
      const d = best.off - this.offset;
      // big jumps (first samples were congested / clock reset) snap; otherwise slew gently
      if (Math.abs(d) > 250) this.offset = best.off;
      else this.offset += d * 0.25;
      this.rttVar += (Math.abs(rtt - this.rtt) - this.rttVar) * 0.25;
      this.rtt += (rtt - this.rtt) * 0.2;
    }
    this.minRtt = Math.min(...this.samples.map((s) => s.rtt));
    this.count++;
    return true;
  }
  /** Remote clock reading for a local time. */
  toRemote(localMs) { return localMs + this.offset; }
  /** Local clock reading for a remote time. */
  toLocal(remoteMs) { return remoteMs - this.offset; }
  reset() { this.samples.length = 0; this.count = 0; this.offset = 0; this.rtt = 0; this.minRtt = Infinity; this.rttVar = 0; }
}

// ============================================================================ StreamTiming
/** Timing for one incoming stream of timestamped snapshots (sender clock = remote performance.now()).
 *  renderTime(now) returns the SENDER-clock time to display: the newest data we can expect to hold
 *  minus an adaptive interpolation delay sized from measured jitter (interval + 2.5·J + margin, 60–150 ms). */
export class StreamTiming {
  constructor(clock = null, intervalMs = 33, opts = {}) {
    this.clock = clock;
    this.interval = intervalMs;
    this.minDelay = opts.minDelay ?? INTERP_MIN_MS;
    this.maxDelay = opts.maxDelay ?? INTERP_MAX_MS;
    this.jitter = 0;        // RFC 3550-style interarrival jitter (ms)
    this.jitterPeak = 0;    // peak-hold, decays
    this.delay = opts.initialDelay ?? 100;
    this.target = this.delay;
    this.underruns = 0;
    this._underBonus = 0;
    this._lastTransit = null;
    this._lastSender = null;
    this._fallbackBase = null;  // max(senderT - recvLocal): sender-clock lead of the freshest packet
    this._base = null;          // slewed (senderT - localArrival) mapping actually used
    this._lastRenderLocal = null;
    this.packets = 0;
    this.lastRecv = 0;
    this.newest = -Infinity;    // newest sender timestamp seen
  }

  /** Feed every packet of this stream: senderT (remote ms), recvLocal (local ms). */
  onPacket(senderT, recvLocal = perfNow()) {
    if (!Number.isFinite(senderT)) return;
    this.packets++;
    this.lastRecv = recvLocal;
    if (senderT > this.newest) this.newest = senderT;
    const transit = recvLocal - senderT;
    if (this._lastTransit !== null && senderT > this._lastSender) {
      const D = Math.abs(transit - this._lastTransit);
      // a gap longer than 1 s is a stall/outage, not jitter
      if (D < 1000) this.jitter += (D - this.jitter) / 16;
    }
    if (senderT >= (this._lastSender ?? -Infinity)) { this._lastTransit = transit; this._lastSender = senderT; }
    this.jitterPeak = Math.max(this.jitter, this.jitterPeak);
    const lead = senderT - recvLocal;
    // freshest-packet mapping; creep down slowly so a latency increase is absorbed
    if (this._fallbackBase === null || lead > this._fallbackBase || Math.abs(lead - this._fallbackBase) > 1000) this._fallbackBase = lead;
    else this._fallbackBase += (lead - this._fallbackBase) * 0.01;
  }

  /** Sender-clock time of the freshest data that has had time to arrive, minus nothing. */
  _targetBase() {
    if (this.clock && this.clock.ready) return this.clock.offset - this.clock.oneWay;
    return this._fallbackBase;
  }

  /** Call once per frame (or whenever); returns the sender-clock render time for local time `now`. */
  renderTime(now = perfNow()) {
    const tb = this._targetBase();
    if (tb === null || tb === undefined) return -Infinity;
    // many proxies share one stream: evaluate the clock once per frame, reuse it for calls within 4 ms
    if (this._lastRenderLocal !== null && now >= this._lastRenderLocal && now - this._lastRenderLocal < 4 && this._lastRt !== undefined) return this._lastRt + (now - this._lastRenderLocal);
    const dt = this._lastRenderLocal === null ? 0 : clamp((now - this._lastRenderLocal) / 1000, 0, 0.5);
    this._lastRenderLocal = now;
    if (this._base === null || Math.abs(tb - this._base) > 300) this._base = tb;
    else this._base += (tb - this._base) * Math.min(1, dt * 2);
    // adaptive delay
    this.jitterPeak = Math.max(this.jitter, this.jitterPeak * Math.exp(-dt / 4));
    this._underBonus = Math.max(0, this._underBonus - dt * 4);
    this.target = clamp(this.interval + 2.5 * this.jitterPeak + 10 + this._underBonus, this.minDelay, this.maxDelay);
    const d = this.target - this.delay;
    // grow fast (avoid starving), shrink slowly (avoid visible speed-ups)
    const step = (d > 0 ? 60 : 12) * dt;
    this.delay += clamp(d, -step, step);
    const rt = now + this._base - this.delay;
    if (rt > this.newest + 2 && this.packets > 3 && now - this.lastRecv < 1000) { // starving (extrapolating)
      this.underruns++;
      this._underBonus = Math.min(40, this._underBonus + 0.5);
    }
    this._lastRt = rt;
    return rt;
  }

  /** Local time at which a sender timestamp was (approximately) shown/rendered here. */
  senderToLocal(senderT) { return this._base === null ? senderT : senderT - this._base + this.delay; }

  reset() {
    this._lastTransit = null; this._lastSender = null; this._fallbackBase = null; this._base = null;
    this._lastRenderLocal = null; this._lastRt = undefined; this.newest = -Infinity; this.packets = 0;
  }
}

/** Fixed-delay timing (no clock, constant delay) — fallback when a proxy has no stream attached. */
export class LocalTiming {
  constructor(delayMs = 100) { this.delay = delayMs; this._fb = null; }
  onPacket(senderT, recvLocal = perfNow()) {
    if (!Number.isFinite(senderT)) return;
    const lead = senderT - recvLocal;
    if (this._fb === null || lead > this._fb || Math.abs(lead - this._fb) > 1000) this._fb = lead;
    else this._fb += (lead - this._fb) * 0.02;
  }
  renderTime(now = perfNow()) { return this._fb === null ? -Infinity : now + this._fb - this.delay; }
  senderToLocal(t) { return this._fb === null ? t : t - this._fb + this.delay; }
  reset() { this._fb = null; }
}

// ============================================================================ InterpTrack
/** Hermite interpolation of {t, p:[3], v:[3]} samples in sender time. Missing velocities are estimated
 *  (central differences), so 15 Hz bot snapshots without velocities still move smoothly. */
export class InterpTrack {
  constructor({ maxExtrapMs = 200, snapDist = 50, bufferMs = 1500 } = {}) {
    this.maxExtrapMs = maxExtrapMs;
    this.snapDist = snapDist;
    this.bufferMs = bufferMs;
    this.buf = [];
    this.mode = 'empty';
  }
  get length() { return this.buf.length; }
  get newest() { return this.buf[this.buf.length - 1] || null; }

  /** Returns the stored sample (or null if stale / duplicate). `extra` is carried along untouched. */
  push(t, p, v, extra) {
    const buf = this.buf;
    const last = buf[buf.length - 1];
    if (last && t <= last.t) return null;
    const s = { t, p: [p[0], p[1], p[2]], v: v ? [v[0], v[1], v[2]] : null, est: !v, extra };
    if (s.est) {
      if (last) {
        const dt = (t - last.t) / 1000;
        const tele = dist3(last.p, s.p) > this.snapDist;
        s.v = tele || dt <= 0 ? [0, 0, 0] : [(s.p[0] - last.p[0]) / dt, (s.p[1] - last.p[1]) / dt, (s.p[2] - last.p[2]) / dt];
        // refine the previous estimated velocity to a central difference
        const prev = buf[buf.length - 2];
        if (last.est && prev && !tele && dist3(prev.p, last.p) <= this.snapDist) {
          const span = (t - prev.t) / 1000;
          if (span > 0) last.v = [(s.p[0] - prev.p[0]) / span, (s.p[1] - prev.p[1]) / span, (s.p[2] - prev.p[2]) / span];
        }
      } else s.v = [0, 0, 0];
    }
    buf.push(s);
    while (buf.length > 2 && buf[1].t < t - this.bufferMs) buf.shift();
    return s;
  }

  /** Drop history (respawn / teleport): next sample starts a fresh track. */
  reset(keepLast = false) {
    const last = this.buf[this.buf.length - 1];
    this.buf.length = 0;
    if (keepLast && last) this.buf.push(last);
  }

  /** Sample at sender time rt into outP/outV (arrays). Returns {a, b, u, mode, near} or null if empty.
   *  mode: 'interp' | 'extrap' | 'hold' (before first / extrapolation exhausted) | 'teleport'. */
  sample(rt, outP, outV) {
    const buf = this.buf;
    if (!buf.length) { this.mode = 'empty'; return null; }
    const first = buf[0], last = buf[buf.length - 1];
    let res;
    if (rt <= first.t) {
      copy3(outP, first.p); copy3(outV, first.v);
      res = { a: first, b: first, u: 0, mode: 'hold', near: first };
    } else if (rt >= last.t) {
      const ex = Math.min(rt - last.t, this.maxExtrapMs) / 1000;
      outP[0] = last.p[0] + last.v[0] * ex; outP[1] = last.p[1] + last.v[1] * ex; outP[2] = last.p[2] + last.v[2] * ex;
      copy3(outV, last.v);
      res = { a: last, b: last, u: 0, mode: rt - last.t > this.maxExtrapMs ? 'hold' : 'extrap', near: last, ex };
    } else {
      let i = buf.length - 2;
      while (i > 0 && buf[i].t > rt) i--;
      const a = buf[i], b = buf[i + 1];
      const span = b.t - a.t;
      const u = span > 0 ? (rt - a.t) / span : 1;
      const dt = span / 1000;
      const gap = dist3(a.p, b.p);
      const expected = (len3(a.v) + len3(b.v)) * 0.5 * dt;
      if (gap > this.snapDist + expected * 2) {
        const src = u < 1 ? a : b;
        copy3(outP, src.p); copy3(outV, src.v);
        res = { a, b, u, mode: 'teleport', near: src };
      } else {
        hermite3(outP, a.p, a.v, b.p, b.v, u, dt);
        for (let k = 0; k < 3; k++) outV[k] = a.v[k] + (b.v[k] - a.v[k]) * u;
        res = { a, b, u, mode: 'interp', near: u < 0.5 ? a : b };
      }
    }
    this.mode = res.mode;
    return res;
  }
}

// ============================================================================ ErrorSmoother
/** Keeps the displayed position continuous: any jump of the interpolation target relative to where
 *  continuous motion would have put it becomes an offset that decays (rate k per second).
 *  Jumps larger than snapDist (respawns / teleports) are applied immediately. */
export class ErrorSmoother {
  constructor({ decay = 10, snapDist = 50 } = {}) {
    this.decay = decay; this.snapDist = snapDist;
    this.err = [0, 0, 0];
    this._lastT = [0, 0, 0]; this._lastV = [0, 0, 0];
    this._init = false;
  }
  /** target/vel: arrays (this frame's interpolation target); dt seconds since last call; out: displayed position. */
  apply(target, vel, dt, out, teleport = false) {
    const e = this.err;
    if (!this._init || teleport) { e[0] = e[1] = e[2] = 0; this._init = true; }
    else if (dt > 0) {
      for (let k = 0; k < 3; k++) e[k] -= target[k] - (this._lastT[k] + this._lastV[k] * dt);
      const f = Math.exp(-this.decay * dt);
      e[0] *= f; e[1] *= f; e[2] *= f;
      if (len3(e) > this.snapDist) e[0] = e[1] = e[2] = 0;
    }
    copy3(this._lastT, target); copy3(this._lastV, vel);
    out[0] = target[0] + e[0]; out[1] = target[1] + e[1]; out[2] = target[2] + e[2];
    return out;
  }
  reset() { this._init = false; this.err[0] = this.err[1] = this.err[2] = 0; }
  get magnitude() { return len3(this.err); }
}

// ============================================================================ PoseHistory
/** Ring buffer of {t (local ms), x, y, z} samples covering the last ~250 ms. */
export class PoseHistory {
  constructor(spanMs = HISTORY_MS, cap = 48) {
    this.span = spanMs; this.cap = cap;
    this.t = new Float64Array(cap); this.x = new Float64Array(cap); this.y = new Float64Array(cap); this.z = new Float64Array(cap);
    this.n = 0; this.head = 0; // head = index of next write
  }
  record(t, x, y, z) {
    if (this.n) { const li = (this.head - 1 + this.cap) % this.cap; if (t <= this.t[li]) { this.x[li] = x; this.y[li] = y; this.z[li] = z; return; } }
    const i = this.head;
    this.t[i] = t; this.x[i] = x; this.y[i] = y; this.z[i] = z;
    this.head = (i + 1) % this.cap; this.n = Math.min(this.cap, this.n + 1);
    // forget samples older than the span (keep at least 2)
    while (this.n > 2 && t - this.t[(this.head - this.n + this.cap) % this.cap] > this.span + 34) this.n--;
  }
  clear() { this.n = 0; }
  get oldest() { return this.n ? this.t[(this.head - this.n + this.cap) % this.cap] : NaN; }
  get newest() { return this.n ? this.t[(this.head - 1 + this.cap) % this.cap] : NaN; }
  _at(k) { return (this.head - this.n + k + this.cap) % this.cap; } // k-th oldest
  /** Pose at time t (linear), clamped to the stored range. out = [x,y,z]. Returns false if empty. */
  sample(t, out) {
    if (!this.n) return false;
    const n = this.n;
    let i0 = this._at(0);
    if (t <= this.t[i0]) { out[0] = this.x[i0]; out[1] = this.y[i0]; out[2] = this.z[i0]; return true; }
    for (let k = 1; k < n; k++) {
      const i1 = this._at(k);
      if (t <= this.t[i1]) {
        const span = this.t[i1] - this.t[i0];
        const u = span > 0 ? (t - this.t[i0]) / span : 1;
        out[0] = this.x[i0] + (this.x[i1] - this.x[i0]) * u;
        out[1] = this.y[i0] + (this.y[i1] - this.y[i0]) * u;
        out[2] = this.z[i0] + (this.z[i1] - this.z[i0]) * u;
        return true;
      }
      i0 = i1;
    }
    out[0] = this.x[i0]; out[1] = this.y[i0]; out[2] = this.z[i0];
    return true;
  }
  /** Smallest distance from point p ([x,y,z]) to the (piecewise-linear) pose track within [t0, t1]. */
  minDistance(p, t0, t1) {
    if (!this.n) return Infinity;
    const a = [0, 0, 0], b = [0, 0, 0];
    if (this.n === 1 || t1 <= this.oldest || t0 >= this.newest) {
      this.sample(Math.min(Math.max((t0 + t1) / 2, this.oldest), this.newest), a);
      return Math.hypot(a[0] - p[0], a[1] - p[1], a[2] - p[2]);
    }
    let best = Infinity;
    for (let k = 0; k < this.n - 1; k++) {
      const i0 = this._at(k), i1 = this._at(k + 1);
      const s0 = Math.max(t0, this.t[i0]), s1 = Math.min(t1, this.t[i1]);
      if (s1 < s0) continue;
      this.sample(s0, a); this.sample(s1, b);
      best = Math.min(best, segDist(p, a, b));
    }
    return best;
  }
}

/** Lag-compensated hit validation (victim / authority side).
 *  hist: PoseHistory of the target in the validator's local clock; claimPos: [x,y,z] where the shooter saw it;
 *  rtLocal: local time the shooter's view corresponds to (undefined = unknown); tol: allowed distance (m).
 *  The rewind is capped at MAX_REWIND_MS. Returns {ok, dist, rewind}. */
export function validateHit(hist, claimPos, rtLocal, now, tol, slackMs = 50) {
  if (!hist || !hist.n || !claimPos) return { ok: true, dist: 0, rewind: 0, unchecked: true };
  let rt = Number.isFinite(rtLocal) ? rtLocal : now - 100;
  const rewind = clamp(now - rt, 0, MAX_REWIND_MS);
  rt = now - rewind;
  const d = hist.minDistance(claimPos, rt - slackMs, Math.min(now, rt + slackMs));
  return { ok: d <= tol, dist: d, rewind };
}

// ============================================================================ RowDelta
/** Delta compression for arrays of rows [id, f1, f2, ...] sent over an ordered reliable channel.
 *  Encoded row: [id, mask, ...changedValues] (bit k-1 of mask = field k changed); an unchanged row is [id, 0].
 *  Every current id is listed each message, so removals are implicit. reset() forces full rows. */
export class RowDeltaEncoder {
  constructor() { this.base = new Map(); }
  reset() { this.base.clear(); }
  encode(rows) {
    const out = [];
    const seen = new Set();
    for (const row of rows) {
      const id = row[0];
      seen.add(id);
      const prev = this.base.get(id);
      let mask = 0;
      const vals = [];
      for (let k = 1; k < row.length; k++) {
        if (!prev || k >= prev.length || !same(prev[k], row[k])) { mask |= 1 << (k - 1); vals.push(row[k]); }
      }
      if (prev && prev.length > row.length) mask |= 1 << 30; // shrink marker (rare)
      out.push(mask ? [id, mask, ...vals] : [id, 0]);
      this.base.set(id, row.slice());
    }
    for (const id of this.base.keys()) if (!seen.has(id)) this.base.delete(id);
    return out;
  }
}
export class RowDeltaDecoder {
  constructor() { this.base = new Map(); }
  reset() { this.base.clear(); }
  decode(enc) {
    const rows = [];
    const seen = new Set();
    for (const e of enc || []) {
      if (!Array.isArray(e) || e.length < 2) continue;
      const id = e[0], mask = e[1] | 0;
      seen.add(id);
      let row = this.base.get(id);
      row = row ? row.slice() : [id];
      if (mask & (1 << 30)) row.length = 1;
      let vi = 2;
      for (let k = 1; k < 31 && vi <= e.length; k++) {
        if (mask & (1 << (k - 1))) { row[k] = e[vi++]; }
      }
      this.base.set(id, row);
      rows.push(row);
    }
    for (const id of this.base.keys()) if (!seen.has(id)) this.base.delete(id);
    return rows;
  }
}
function same(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!same(a[i], b[i])) return false;
    return true;
  }
  return false;
}

// ============================================================================ teams
/** Team assignment for a lobby: list = [{id, pick:'blue'|'red'|'auto'}] in join order, cap = max per team.
 *  Picks are honoured while the team has room; everyone else (and overflow) goes to the smaller team (ties: blue).
 *  Returns {id: 'blue'|'red'}. */
export function balanceTeams(list, cap = Infinity) {
  const out = {}, n = { blue: 0, red: 0 };
  const rest = [];
  for (const m of list || []) {
    if ((m.pick === 'blue' || m.pick === 'red') && n[m.pick] < cap) { out[m.id] = m.pick; n[m.pick]++; }
    else rest.push(m);
  }
  for (const m of rest) {
    let t = n.blue <= n.red ? 'blue' : 'red';
    if (n[t] >= cap) t = t === 'blue' ? 'red' : 'blue';
    out[m.id] = t; n[t]++;
  }
  // nobody on one side (e.g. everyone picked blue and fits): move the last auto / pick across so both teams exist
  if (list && list.length >= 2 && (!n.blue || !n.red)) {
    const from = n.blue ? 'blue' : 'red', to = from === 'blue' ? 'red' : 'blue';
    const mv = [...rest].reverse().find((m) => out[m.id] === from) || [...list].reverse().find((m) => out[m.id] === from);
    if (mv) { out[mv.id] = to; n[from]--; n[to]++; }
  }
  return out;
}

// ============================================================================ invite links / chat / misc
const CODE_RE = /^[A-HJ-NP-Z]{4}-\d{2}$/;
/** 'abcd12' / ' ABCD-12 ' -> 'ABCD-12' (or the trimmed upper-cased input when it can't be normalized). */
export function normalizeCode(code) {
  const raw = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (raw.length === 6) return raw.slice(0, 4) + '-' + raw.slice(4);
  return String(code || '').trim().toUpperCase();
}
export function isValidCode(code) { return CODE_RE.test(normalizeCode(code)); }

/** `${origin}${pathname}#join=ABCD-12` — keeps the page path, so it works under a sub-path (e.g. /starfall/). */
export function makeInviteLink(code, loc = (typeof location !== 'undefined' ? location : null)) {
  const base = loc ? `${loc.origin}${loc.pathname}` : '';
  return `${base}#join=${normalizeCode(code)}`;
}
/** Returns the normalized code from a URL / hash string ('#join=abcd-12', full link, '?join=…'), or null. */
export function parseInvite(input) {
  if (!input) return null;
  const s = String(input);
  const m = s.match(/[#?&]join=([A-Za-z0-9-]{6,8})/) || s.match(/^join=([A-Za-z0-9-]{6,8})$/);
  if (!m) return null;
  const code = normalizeCode(decodeURIComponent(m[1]));
  return isValidCode(code) ? code : null;
}

export const CHAT_MAX = 120;
const BAD_CHAR = [[0x0, 0x1f], [0x7f, 0x9f], [0x200b, 0x200f], [0x2028, 0x202e], [0x2066, 0x2069], [0xfeff, 0xfeff]];
/** Chat text: plain text only (rendered with textContent), control chars stripped, whitespace collapsed, length capped. */
export function sanitizeChat(text, max = CHAT_MAX) {
  let s = String(text ?? '');
  // control chars, zero-width and bidi-override characters -> space (they can spoof / garble names and lines)
  let o = '';
  for (const ch of s) { const c = ch.codePointAt(0); o += BAD_CHAR.some(([lo, hi]) => c >= lo && c <= hi) ? ' ' : ch; }
  s = o;
  s = s.replace(/\s+/g, ' ').trim();
  if (s.length > max) s = s.slice(0, max);
  return s;
}
/** HTML-escape (for the rare places a string must go through innerHTML). */
export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
export function sanitizeName(name, fallback = 'PILOT') {
  const s = sanitizeChat(name, 14);
  return s || fallback;
}

/** Classify an RTCPeerConnection getStats() report as {type:'DIRECT'|'RELAY', local, remote, proto} or null. */
export function classifyStats(report) {
  const byId = new Map();
  const list = [];
  const add = (r) => { if (r && r.id) { byId.set(r.id, r); list.push(r); } };
  if (report && typeof report.forEach === 'function') report.forEach((r) => add(r));
  else if (Array.isArray(report)) report.forEach(add);
  let pair = null;
  for (const r of list) {
    if (r.type === 'transport' && r.selectedCandidatePairId && byId.get(r.selectedCandidatePairId)) { pair = byId.get(r.selectedCandidatePairId); break; }
  }
  if (!pair) for (const r of list) if (r.type === 'candidate-pair' && r.selected) { pair = r; break; }
  if (!pair) for (const r of list) if (r.type === 'candidate-pair' && r.state === 'succeeded' && r.nominated) { pair = r; break; }
  if (!pair) return null;
  const lc = byId.get(pair.localCandidateId) || {}, rc = byId.get(pair.remoteCandidateId) || {};
  const local = lc.candidateType || 'unknown', remote = rc.candidateType || 'unknown';
  return {
    type: local === 'relay' || remote === 'relay' ? 'RELAY' : 'DIRECT',
    local, remote, proto: lc.protocol || lc.relayProtocol || '',
    rtt: Number.isFinite(pair.currentRoundTripTime) ? pair.currentRoundTripTime * 1000 : null,
  };
}

/** Accepts a pasted ICE config: an iceServers array, {iceServers:[...]}, {v:{iceServers}} (Twilio-like), or a single server object.
 *  Returns a cleaned iceServers array or throws a readable Error. */
export function parseIceJson(input) {
  let j = input;
  if (typeof j === 'string') {
    const t = j.trim();
    if (!t) throw new Error('Empty ICE configuration.');
    try { j = JSON.parse(t); } catch (_) { throw new Error('That is not valid JSON.'); }
  }
  let arr = Array.isArray(j) ? j : j && Array.isArray(j.iceServers) ? j.iceServers
    : j && j.v && Array.isArray(j.v.iceServers) ? j.v.iceServers
    : j && j.ice_servers && Array.isArray(j.ice_servers) ? j.ice_servers
    : j && (j.urls || j.url) ? [j] : null;
  if (!arr) throw new Error('Expected an iceServers array (e.g. [{"urls":"turn:…","username":"…","credential":"…"}]).');
  arr = arr.map((s) => {
    const urls = s.urls || s.url;
    const list = (Array.isArray(urls) ? urls : [urls]).map((u) => String(u || '').trim()).filter((u) => /^(stuns?|turns?):/i.test(u));
    if (!list.length) return null;
    const o = { urls: list.length === 1 ? list[0] : list };
    if (s.username != null) o.username = String(s.username);
    if (s.credential != null) o.credential = String(s.credential);
    return o;
  }).filter(Boolean);
  if (!arr.length) throw new Error('No usable stun:/turn: URLs found.');
  return arr;
}

/** Builds iceServers from the manual TURN form (urls separated by commas / whitespace). */
export function iceFromForm(urls, username, credential) {
  const list = String(urls || '').split(/[\s,;]+/).map((u) => u.trim()).filter(Boolean);
  const bad = list.filter((u) => !/^(stuns?|turns?):/i.test(u));
  if (bad.length) throw new Error(`"${bad[0]}" is not a stun:/turn: URL.`);
  if (!list.length) throw new Error('Enter at least one TURN URL (turn:host:3478).');
  const turn = list.filter((u) => /^turns?:/i.test(u)), stun = list.filter((u) => /^stuns?:/i.test(u));
  const out = [];
  if (stun.length) out.push({ urls: stun.length === 1 ? stun[0] : stun });
  if (turn.length) {
    if (!username || !credential) throw new Error('TURN servers need a username and credential.');
    out.push({ urls: turn.length === 1 ? turn[0] : turn, username: String(username), credential: String(credential) });
  }
  return out;
}

// ---------------------------------------------------------------- small vector helpers
function segDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const L = dx * dx + dy * dy + dz * dz;
  let u = L > 0 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy + (p[2] - a[2]) * dz) / L : 0;
  u = u < 0 ? 0 : u > 1 ? 1 : u;
  return Math.hypot(a[0] + dx * u - p[0], a[1] + dy * u - p[1], a[2] + dz * u - p[2]);
}
function copy3(o, a) { o[0] = a[0]; o[1] = a[1]; o[2] = a[2]; return o; }
function len3(a) { return Math.hypot(a[0], a[1], a[2]); }
function dist3(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); }
export function hermite3(out, p0, v0, p1, v1, u, dt) {
  const u2 = u * u, u3 = u2 * u;
  const h00 = 2 * u3 - 3 * u2 + 1, h10 = u3 - 2 * u2 + u, h01 = -2 * u3 + 3 * u2, h11 = u3 - u2;
  for (let k = 0; k < 3; k++) out[k] = h00 * p0[k] + h10 * dt * v0[k] + h01 * p1[k] + h11 * dt * v1[k];
  return out;
}
export const _internals = { clamp, dist3, len3 };

// STARFALL — online networking (PeerJS / WebRTC DataChannel) + RemoteShip proxy.
// UI-free. PeerJS is loaded lazily inside host()/join() so RemoteShip can be used/tested without it.
//
// v2: configurable ICE (STUN default, custom TURN or a credentials URL), DIRECT/RELAY diagnostics via getStats,
//     auto-reconnect (20 s) that keeps the match alive, build-version check, NTP-style clock sync, per-stream
//     jitter + adaptive interpolation delay, traffic stats, and a debug latency/jitter/loss simulator.
import * as THREE from 'three';
import { SHIPS } from './ships.js';
import {
  ClockSync, StreamTiming, LocalTiming, InterpTrack, ErrorSmoother, PoseHistory,
  classifyStats, normalizeCode, isValidCode, parseIceJson, iceFromForm,
} from './netsync.js';

const PEERJS_URL = 'https://esm.sh/peerjs@1.5.4?bundle-deps';
const ID_PREFIX = 'starfall-';
const CONNECT_TIMEOUT_MS = 15000;
const PING_INTERVAL_MS = 1000;
const TICK_MS = 250;
const SILENCE_TIMEOUT_MS = 6000;    // no data for this long (and no announced hold) -> reconnect
const RECONNECT_WINDOW_MS = 20000;  // keep trying this long before giving up
const REDIAL_EVERY_MS = 3000;
const STATS_EVERY_MS = 3000;
const STATE_INTERVAL_MS = 1000 / 30;
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I / O
const DEFAULT_ICE = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
];
const ICE_KEY = 'starfall-ice';
export const NET_VERSION = 2;
/** Bump on every deploy that changes gameplay or the protocol — peers on different builds refuse to play. */
export const BUILD_VERSION = '2026.12.10-g3';

// incoming message types that carry a sender timestamp `t` and feed a timing stream
const STREAM_OF = { state: 'state', g_state: 'state', d_state: 'state', g_snap: 'snap', g_veh: 'veh' };
const STREAM_INTERVAL = { state: 1000 / 30, snap: 1000 / 15, veh: 1000 / 20 };
// types that the debug loss simulator may drop (everything else models the reliable channel: delayed, in order)
const LOSSY = new Set(['state', 'g_state', 'd_state', 'g_snap', 'g_veh']);

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const r = (x, d) => { const m = 10 ** d; return Math.round((+x || 0) * m) / m; };
const rid = () => Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);

let _peerModPromise = null;
function loadPeerJS() {
  if (!_peerModPromise) {
    _peerModPromise = import(/* @vite-ignore */ PEERJS_URL).catch((e) => {
      _peerModPromise = null;
      throw netError('Could not load the networking library (PeerJS). Check your internet connection. (' + (e?.message || e) + ')', 'LIB');
    });
  }
  return _peerModPromise;
}

function netError(message, code, cause) {
  const e = new Error(message);
  e.code = code;
  if (cause) e.cause = cause;
  return e;
}

const MSG = {
  network: 'Could not reach the matchmaking server — check your internet connection (or try again in a minute).',
  notFound: (code) => `No game found with code ${code}. Check the code — or the host closed their lobby / page.`,
  nat: 'Found the game, but a peer-to-peer link could not be opened — one of you is behind a strict NAT or firewall. Open ⚙ ONLINE SETTINGS and add a TURN relay, then try again.',
  timeout: 'Could not reach the host. Check the code; if it is right, one of you may be behind a strict firewall — add a TURN relay in ⚙ ONLINE SETTINGS.',
  version: 'Your friend is on a different version of STARFALL — both refresh the page (Ctrl/⌘+Shift+R) and try again.',
};

// ---------------------------------------------------------------- debug (latency simulator etc.)
function parseNetSim() {
  try {
    const q = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
    const s = q.get('netsim');
    if (!s) return {};
    const [lat, jit, loss] = s.split(',').map(Number);
    return { latency: lat || 0, jitter: jit || 0, loss: loss || 0 };
  } catch (_) { return {}; }
}

export class Net extends EventTarget {
  /** Debug knobs (also settable from the console / tests): one-way receive latency (ms), +random jitter (ms),
   *  loss (0..1, only state/snapshot types), build override (tests the version check). URL: ?netsim=120,30,0.02 */
  static debug = Object.assign({ latency: 0, jitter: 0, loss: 0, build: null }, parseNetSim());

  /** 'ABCD-12' style room code. */
  static makeCode() {
    let s = '';
    for (let i = 0; i < 4; i++) s += CODE_LETTERS[Math.floor(Math.random() * CODE_LETTERS.length)];
    s += '-';
    for (let i = 0; i < 2; i++) s += Math.floor(Math.random() * 10);
    return s;
  }
  /** Normalizes user input ('abcd12', ' abcd-12 ') -> 'ABCD-12'. */
  static normalizeCode(code) { return normalizeCode(code); }
  static isValidCode(code) { return isValidCode(code); }
  static peerId(code) { return ID_PREFIX + Net.normalizeCode(code).toLowerCase(); }
  static get build() { return Net.debug.build || BUILD_VERSION; }

  // ------------------------------------------------------------ ICE settings (persisted in localStorage)
  /** {mode:'default'|'custom'|'url', urls, username, credential, json, fetchUrl, forceRelay} */
  static loadIceSettings() {
    let s = null;
    try { s = JSON.parse(localStorage.getItem(ICE_KEY) || 'null'); } catch (_) { s = null; }
    return Object.assign({ mode: 'default', urls: '', username: '', credential: '', json: '', fetchUrl: '', forceRelay: false }, s || {});
  }
  static saveIceSettings(s) {
    const clean = {
      mode: ['default', 'custom', 'url'].includes(s && s.mode) ? s.mode : 'default',
      urls: String(s.urls || '').slice(0, 1000), username: String(s.username || '').slice(0, 300),
      credential: String(s.credential || '').slice(0, 300), json: String(s.json || '').slice(0, 8000),
      fetchUrl: String(s.fetchUrl || '').slice(0, 1000), forceRelay: !!s.forceRelay,
    };
    try { localStorage.setItem(ICE_KEY, JSON.stringify(clean)); } catch (_) {}
    return clean;
  }
  /** Validates settings without contacting anything (except 'url' mode, which needs a fetch). Throws readable errors. */
  static async resolveIce(s = Net.loadIceSettings(), fetchFn = (typeof fetch !== 'undefined' ? fetch : null)) {
    const mode = s.mode || 'default';
    if (mode === 'custom') {
      const servers = String(s.json || '').trim() ? parseIceJson(s.json) : iceFromForm(s.urls, s.username, s.credential);
      const hasTurn = servers.some((x) => [].concat(x.urls).some((u) => /^turns?:/i.test(u)));
      return {
        config: { iceServers: [...DEFAULT_ICE.slice(0, 1), ...servers], iceTransportPolicy: s.forceRelay && hasTurn ? 'relay' : 'all' },
        mode: hasTurn ? 'TURN' : 'STUN', label: hasTurn ? `TURN RELAY (CUSTOM)${s.forceRelay ? ' · RELAY ONLY' : ''}` : 'STUN (CUSTOM)',
      };
    }
    if (mode === 'url') {
      const url = String(s.fetchUrl || '').trim();
      if (!/^https?:\/\//i.test(url)) throw netError('Enter an http(s) URL that returns an iceServers JSON array.', 'ICE_URL');
      if (!fetchFn) throw netError('fetch() is not available.', 'ICE_URL');
      let res;
      const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const to = setTimeout(() => ctl && ctl.abort(), 8000);
      try { res = await fetchFn(url, { cache: 'no-store', signal: ctl ? ctl.signal : undefined }); }
      catch (e) { throw netError('Could not fetch TURN credentials from that URL (' + (e?.message || e) + ').', 'ICE_URL', e); }
      finally { clearTimeout(to); }
      if (!res.ok) throw netError(`TURN credentials URL answered HTTP ${res.status}.`, 'ICE_URL');
      let j;
      try { j = await res.json(); } catch (_) { throw netError('TURN credentials URL did not return JSON.', 'ICE_URL'); }
      const servers = parseIceJson(j);
      const hasTurn = servers.some((x) => [].concat(x.urls).some((u) => /^turns?:/i.test(u)));
      return {
        config: { iceServers: [...DEFAULT_ICE.slice(0, 1), ...servers], iceTransportPolicy: s.forceRelay && hasTurn ? 'relay' : 'all' },
        mode: hasTurn ? 'TURN' : 'STUN', label: hasTurn ? `TURN RELAY (FROM URL)${s.forceRelay ? ' · RELAY ONLY' : ''}` : 'STUN (FROM URL)',
      };
    }
    return { config: { iceServers: DEFAULT_ICE.slice() }, mode: 'STUN', label: 'STUN ONLY (DEFAULT)' };
  }
  /** Short description of the saved settings (no network). */
  static iceLabel(s = Net.loadIceSettings()) {
    if (s.mode === 'custom') return 'TURN RELAY (CUSTOM)' + (s.forceRelay ? ' · RELAY ONLY' : '');
    if (s.mode === 'url') return 'TURN RELAY (FROM URL)' + (s.forceRelay ? ' · RELAY ONLY' : '');
    return 'STUN ONLY (DEFAULT)';
  }

  /** opts.hello = {name, ship, ...} — sent automatically when the channel opens (and again after a reconnect). */
  constructor(opts = {}) {
    super();
    this.hello = opts.hello || null;
    this.autoReconnect = opts.autoReconnect !== false;
    this.isHost = false;
    this.connected = false;
    this.state = 'idle';        // idle | waiting | connecting | open | reconnecting | closed
    this.ping = 0;              // ms, smoothed RTT (kept for compatibility; = clock.rtt)
    this.code = null;
    this.remoteHello = null;
    this.peer = null;
    this.conn = null;
    this.sid = rid();           // this session's identity (lets the host recognise a re-joining guest)
    this.remoteSid = null;
    this.clock = new ClockSync();
    this.streams = new Map();
    this.path = null;           // {type:'DIRECT'|'RELAY', local, remote, proto}
    this.iceInfo = null;        // {mode, label}
    this.versionMismatch = null;
    this.reconnects = 0;
    this.reconnectDeadline = 0;
    this.lastLostReason = '';
    this.stats = { inBps: 0, outBps: 0, inPps: 0, outPps: 0, totIn: 0, totOut: 0, byType: {} };
    this._win = { t: now(), inB: 0, outB: 0, inP: 0, outP: 0, types: {} };
    this._lastRecv = 0;
    this._lastStateSend = -Infinity;
    this._timer = null;
    this._lastTick = 0;
    this._lastPing = -Infinity;
    this._lastStats = -Infinity;
    this._lastDial = -Infinity;
    this._pingBurst = 0;
    this._remoteHoldUntil = 0;
    this._remoteLeft = false;
    this._disposed = false;
    this._pingSeq = 0;
    this._simQueueT = 0;
    this._pendingConn = null;
    this._iceSeen = new Set();
    this._onPageHide = () => { try { if (this.connected) this.conn.send({ type: 'bye', payload: {} }); } catch (_) {} };
    if (typeof window !== 'undefined') window.addEventListener('pagehide', this._onPageHide);
  }

  /** StreamTiming for 'state' (ships/soldiers 30 Hz), 'snap' (host snapshots 15 Hz) or 'veh' (vehicle occupant 20 Hz). */
  timing(name) {
    let t = this.streams.get(name);
    if (!t) { t = new StreamTiming(this.clock, STREAM_INTERVAL[name] || 33); this.streams.set(name, t); }
    return t;
  }
  /** Remote clock reading now (ms) — for converting timestamps. */
  remoteNow(t = now()) { return this.clock.toRemote(t); }

  async _rtcConfig() {
    let info;
    try { info = await Net.resolveIce(); }
    catch (e) {
      // bad settings must not block play: fall back to STUN and tell the UI
      info = { config: { iceServers: DEFAULT_ICE.slice() }, mode: 'STUN', label: 'STUN ONLY (TURN SETTINGS FAILED)', warning: e.message };
      this.dispatchEvent(new CustomEvent('icewarning', { detail: { message: e.message } }));
    }
    this.iceInfo = info;
    return info.config;
  }

  // ------------------------------------------------------------------------ host
  /** Host a room. Resolves when a guest's DataChannel is open. Rejects (err.code 'ID_TAKEN') if the code is in use. */
  async host(code) {
    if (this.peer) throw netError('Net already in use — create a new Net instance.', 'BUSY');
    code = Net.normalizeCode(code || Net.makeCode());
    this.code = code;
    this.isHost = true;
    this.state = 'waiting';
    const [{ Peer }, config] = await Promise.all([loadPeerJS(), this._rtcConfig()]);
    if (this._disposed) throw netError('Cancelled.', 'CANCELLED');
    this._Peer = Peer; this._config = config;

    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(regTimer);
        this._destroyPeer();
        this.state = 'closed';
        reject(err);
      };
      const peer = this._makeHostPeer(code);
      const regTimer = setTimeout(() => fail(netError(MSG.network, 'TIMEOUT')), CONNECT_TIMEOUT_MS);
      peer.on('open', () => {
        clearTimeout(regTimer);
        if (!settled) this.dispatchEvent(new CustomEvent('hosting', { detail: { code } }));
      });
      this._hostFirst = (conn) => { // first guest's channel opened
        if (settled) return;
        settled = true;
        this.conn = conn;
        this._attach(conn);
        this._onOpen(false);
        resolve();
      };
      this._hostFail = (err) => {
        if (!settled) {
          const t = err?.type;
          if (t === 'unavailable-id') fail(netError(`Room code ${code} is already in use — try another code.`, 'ID_TAKEN', err));
          else if (t === 'network' || t === 'server-error' || t === 'socket-error' || t === 'socket-closed') fail(netError(MSG.network, 'NETWORK', err));
          else if (t === 'browser-incompatible') fail(netError('This browser does not support WebRTC.', 'UNSUPPORTED', err));
          else fail(netError('Network error: ' + (err?.message || t || err), t || 'ERROR', err));
          return true;
        }
        return false;
      };
    });
  }

  _makeHostPeer(code) {
    const peer = new this._Peer(Net.peerId(code), { config: this._config, debug: 1 });
    this.peer = peer;
    peer.on('connection', (conn) => this._onIncoming(conn));
    peer.on('error', (err) => {
      if (this._hostFail && this._hostFail(err)) return;
      if (err?.type === 'peer-unavailable') return;
      this._emitError(err);
    });
    peer.on('disconnected', () => { // lost the broker; the DataChannel itself can survive
      if (!this._disposed && !peer.destroyed) setTimeout(() => { try { if (!peer.destroyed && peer.disconnected) peer.reconnect(); } catch (_) {} }, 500);
    });
    return peer;
  }

  _onIncoming(conn) {
    const sid = conn.metadata && conn.metadata.sid;
    if (this.state === 'waiting') {
      // first guest (or the same guest retrying before its first attempt opened — take the newer one)
      if (this._pendingConn && this._pendingConn !== conn) { try { this._pendingConn.close(); } catch (_) {} }
      this._pendingConn = conn;
      conn.on('open', () => {
        if (this.state !== 'waiting' || conn !== this._pendingConn) return;
        this._pendingConn = null;
        this.remoteSid = sid || null;
        if (this._hostFirst) this._hostFirst(conn);
      });
      conn.on('error', () => { if (conn === this._pendingConn) this._pendingConn = null; });
      conn.on('close', () => { if (conn === this._pendingConn) this._pendingConn = null; });
      return;
    }
    const rejoin = (this.state === 'reconnecting' || this.state === 'open') && sid && sid === this.remoteSid;
    if (rejoin) {
      conn.on('open', () => {
        if (this._disposed || this.state === 'closed') { try { conn.close(); } catch (_) {} return; }
        const old = this.conn;
        this.conn = conn;
        if (old && old !== conn) { try { old.close(); } catch (_) {} }
        this._attach(conn);
        this._onOpen(true);
      });
      return;
    }
    // somebody else: the room is full
    conn.on('open', () => { try { conn.send({ type: 'full', payload: { build: Net.build } }); } catch (_) {} setTimeout(() => { try { conn.close(); } catch (_) {} }, 400); });
  }

  // ------------------------------------------------------------------------ join
  /** Join a room. Resolves when the DataChannel is open; rejects with a readable Error (err.code NOT_FOUND / NAT / NETWORK / FULL / TIMEOUT). */
  async join(code) {
    if (this.peer) throw netError('Net already in use — create a new Net instance.', 'BUSY');
    code = Net.normalizeCode(code);
    if (!Net.isValidCode(code)) throw netError(`"${code}" is not a valid room code (looks like ABCD-12).`, 'BAD_CODE');
    this.code = code;
    this.isHost = false;
    this.state = 'connecting';
    const [{ Peer }, config] = await Promise.all([loadPeerJS(), this._rtcConfig()]);
    if (this._disposed) throw netError('Cancelled.', 'CANCELLED');
    this._Peer = Peer; this._config = config;
    this._iceSeen.clear();

    return new Promise((resolve, reject) => {
      let settled = false;
      let retryTimer = null;
      let brokerOk = false;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(retryTimer);
        this._destroyPeer();
        this.state = 'closed';
        reject(err);
      };
      const timer = setTimeout(() => {
        const reached = this._iceSeen.has('checking') || this._iceSeen.has('failed') || this._iceSeen.has('disconnected');
        fail(!brokerOk ? netError(MSG.network, 'NETWORK') : reached ? netError(MSG.nat, 'NAT') : netError(MSG.timeout, 'TIMEOUT'));
      }, CONNECT_TIMEOUT_MS);

      const peer = new Peer({ config, debug: 1 });
      this.peer = peer;
      const attempt = (n) => {
        if (settled) return;
        const conn = this._dial();
        const stale = () => conn !== this._pendingConn;
        conn.on('open', () => {
          if (settled || stale()) return;
          settled = true;
          clearTimeout(timer); clearTimeout(retryTimer);
          this._pendingConn = null;
          this.conn = conn;
          this._attach(conn);
          this._onOpen(false);
          resolve();
        });
        conn.on('data', (m) => {
          if (settled || stale() || !m) return;
          if (m.type === 'full') fail(netError(m.payload && m.payload.build && m.payload.build !== Net.build ? MSG.version : 'That game is already full.', 'FULL'));
        });
        conn.on('error', (e) => {
          if (stale() || settled) return;
          if (this._iceSeen.has('failed')) fail(netError(MSG.nat, 'NAT', e));
          else fail(netError('Connection failed: ' + (e?.message || e), 'CONN', e));
        });
        conn.on('close', () => { if (stale() || settled) return; fail(netError(this._iceSeen.has('failed') ? MSG.nat : 'The host closed the connection.', this._iceSeen.has('failed') ? 'NAT' : 'CLOSED')); });
        // ICE negotiation occasionally stalls on the first try — retry once before the overall timeout.
        if (n === 0) retryTimer = setTimeout(() => attempt(1), 7000);
      };
      peer.on('open', () => { brokerOk = true; attempt(0); });
      peer.on('error', (err) => {
        const t = err?.type;
        if (!settled) {
          if (t === 'peer-unavailable') fail(netError(MSG.notFound(code), 'NOT_FOUND', err));
          else if (t === 'network' || t === 'server-error' || t === 'socket-error' || t === 'socket-closed') fail(netError(MSG.network, 'NETWORK', err));
          else if (t === 'browser-incompatible') fail(netError('This browser does not support WebRTC.', 'UNSUPPORTED', err));
          else fail(netError('Network error: ' + (err?.message || t || err), t || 'ERROR', err));
        } else if (t !== 'peer-unavailable' || this.state !== 'reconnecting') {
          if (t !== 'peer-unavailable') this._emitError(err);
        }
      });
      peer.on('disconnected', () => {
        if (!this._disposed && !peer.destroyed) setTimeout(() => { try { if (!peer.destroyed && peer.disconnected) peer.reconnect(); } catch (_) {} }, 500);
      });
    });
  }

  /** Guest: open a DataConnection to the host (tracks ICE states for diagnostics). */
  _dial() {
    if (this._pendingConn) { try { this._pendingConn.close(); } catch (_) {} }
    const conn = this.peer.connect(Net.peerId(this.code), { reliable: true, serialization: 'json', metadata: { sid: this.sid, v: NET_VERSION, b: Net.build } });
    this._pendingConn = conn;
    this._lastDial = now();
    const pc = conn.peerConnection;
    if (pc && pc.addEventListener) pc.addEventListener('iceconnectionstatechange', () => this._iceSeen.add(pc.iceConnectionState));
    return conn;
  }

  // ------------------------------------------------------------------------ sending
  /** Send {type, payload} over the reliable JSON channel. Returns false if not connected. */
  send(type, payload = {}) {
    const c = this.conn;
    if (!this.connected || !c || !c.open) return false;
    const msg = { type, payload };
    try { c.send(msg); } catch (e) { this._emitError(e); return false; }
    this._count(false, type, msg);
    return true;
  }

  /** Pack a ship into the compact 'state' message and send it, self-throttled to 30 Hz. Returns true if sent. */
  sendState(ship, extras = {}, force = false) {
    const t = now();
    if (!force && t - this._lastStateSend < STATE_INTERVAL_MS - 1) return false;
    if (!this.connected) return false;
    this._lastStateSend = t;
    return this.send('state', Net.packState(ship, extras, t));
  }

  static packState(ship, extras = {}, t = now()) {
    const p = ship.position, q = ship.quaternion, v = ship.velocity;
    const s = {
      t: Math.round(t),
      p: [r(p.x, 2), r(p.y, 2), r(p.z, 2)],
      q: [r(q.x, 4), r(q.y, 4), r(q.z, 4), r(q.w, 4)],
      v: [r(v.x, 1), r(v.y, 1), r(v.z, 1)],
      thr: r(ship.throttle, 2),
      boost: !!ship.boost,
      hp: r(ship.health, 1),
      sh: r(ship.shields, 1),
      alive: ship.alive !== false,
      turretYaw: 0, turretPitch: 0, turretFiring: false,
    };
    if (ship.crashed) s.crashed = true;
    if (ship.gLoad) s.g = r(ship.gLoad, 1);
    if (ship.spec && ship.spec.key) s.ship = ship.spec.key;
    for (const k in extras) {
      const x = extras[k];
      s[k] = typeof x === 'number' ? r(x, 3) : x;
    }
    return s;
  }

  /** Tell the other side we are about to block (world build / shader compile) so it doesn't treat our silence as a drop.
   *  ms = 0 releases the hold. */
  announceHold(ms) { this.send('hold', { ms: Math.max(0, Math.min(60000, ms | 0)) }); }

  /** Debug: break the data channel as if the network dropped (both sides then auto-reconnect). */
  debugDrop() {
    const c = this.conn;
    if (!c) return false;
    try { if (c.dataChannel) c.dataChannel.close(); else c.close(); } catch (_) { try { c.close(); } catch (__) {} }
    return true;
  }

  /** Snapshot of link quality for the net graph. */
  netStats() {
    const st = this.streams.get('state'), sn = this.streams.get('snap');
    return {
      ping: Math.round(this.clock.rtt || this.ping || 0), rttVar: Math.round(this.clock.rttVar || 0),
      jitter: Math.round(((st && st.jitter) || (sn && sn.jitter) || 0) * 10) / 10,
      inPps: this.stats.inPps, outPps: this.stats.outPps, inBps: this.stats.inBps, outBps: this.stats.outBps,
      delay: Math.round((st && st.packets ? st.delay : sn ? sn.delay : 0) || 0), snapDelay: sn ? Math.round(sn.delay) : null,
      path: this.path ? this.path.type : null, pathDetail: this.path, offset: Math.round(this.clock.offset), synced: this.clock.ready,
      state: this.state, reconnects: this.reconnects, byType: this.stats.byType, ice: this.iceInfo ? this.iceInfo.label : Net.iceLabel(),
      underruns: st ? st.underruns : 0,
    };
  }

  /** Close the connection and destroy the peer. Safe to call multiple times. */
  dispose() {
    if (this._disposed) return;
    const wasOpen = this.connected && this.conn && this.conn.open;
    if (wasOpen) { try { this.conn.send({ type: 'bye', payload: {} }); } catch (_) {} }
    this._disposed = true;
    this._stopTimer();
    this.connected = false;
    this.state = 'closed';
    if (typeof window !== 'undefined') window.removeEventListener('pagehide', this._onPageHide);
    // give the 'bye' a moment to leave before tearing the transport down
    if (wasOpen) { const c = this.conn, p = this.peer; this.conn = null; this.peer = null; setTimeout(() => { try { c.close(); } catch (_) {} try { p && !p.destroyed && p.destroy(); } catch (_) {} }, 120); }
    else this._destroyPeer();
  }

  // ---------------------------------------------------------------- internals
  _attach(conn) {
    conn.on('data', (m) => { if (conn === this.conn) this._onRaw(m); });
    conn.on('close', () => { if (conn === this.conn) this._onLost(this._remoteLeft ? 'Opponent left the game.' : 'Connection closed.'); });
    conn.on('error', (e) => { if (conn !== this.conn) return; this._emitError(e); this._onLost('Connection error: ' + (e?.message || e)); });
    const pc = conn.peerConnection;
    if (pc && pc.addEventListener) {
      let discTimer = null;
      pc.addEventListener('iceconnectionstatechange', () => {
        if (conn !== this.conn) return;
        const s = pc.iceConnectionState;
        if (s === 'failed' || s === 'closed') this._onLost('Network path failed.');
        else if (s === 'disconnected') { clearTimeout(discTimer); discTimer = setTimeout(() => { if (conn === this.conn && pc.iceConnectionState === 'disconnected') this._onLost('Network path lost.'); }, 4000); }
        else clearTimeout(discTimer);
      });
    }
  }

  _onOpen(isReconnect) {
    this.state = 'open';
    this.connected = true;
    this._remoteLeft = false;
    this._lastRecv = now();
    this._remoteHoldUntil = 0;
    this._startTimer();
    if (this.hello) this.send('hello', { ...this.hello, version: NET_VERSION, build: Net.build, sid: this.sid });
    this._pingBurst = 5;
    this._sendPing();
    this._lastStats = now() - STATS_EVERY_MS + 800; // probe the ICE path shortly after opening
    this.dispatchEvent(new CustomEvent(isReconnect ? 'reconnected' : 'connected', { detail: { isHost: this.isHost, code: this.code } }));
  }

  /** Raw incoming message — passes through the debug latency/jitter/loss simulator when enabled. */
  _onRaw(m) {
    const D = Net.debug;
    if (!(D.latency > 0 || D.jitter > 0 || D.loss > 0)) { this._onData(m); return; }
    const type = m && m.type;
    if (D.loss > 0 && LOSSY.has(type) && Math.random() < D.loss) return;
    const t = now();
    // reliable ordered channel: random extra delay but never overtaking (head-of-line blocking)
    const at = Math.max(this._simQueueT, t + (D.latency || 0) + Math.random() * (D.jitter || 0));
    this._simQueueT = at;
    const conn = this.conn;
    setTimeout(() => { if (conn === this.conn && !this._disposed) this._onData(m); }, at - t);
  }

  _onData(m) {
    const t = now();
    this._lastRecv = t;
    if (!m || typeof m !== 'object' || typeof m.type !== 'string') return;
    this._count(true, m.type, m);
    const p = m.payload;
    switch (m.type) {
      case 'ping':
        this.send('pong', { t: p?.t, t0: p?.t0 ?? p?.t, t1: t, t2: now() });
        return;
      case 'pong': {
        const t0 = p?.t0 ?? p?.t;
        if (typeof t0 === 'number') {
          if (typeof p.t1 === 'number') this.clock.addSample(t0, p.t1, typeof p.t2 === 'number' ? p.t2 : p.t1, t);
          else { const rtt = Math.max(0, t - t0); this.clock.rtt = this.clock.rtt ? this.clock.rtt * 0.7 + rtt * 0.3 : rtt; }
          this.ping = Math.round(this.clock.rtt);
        }
        return;
      }
      case 'hold': this._remoteHoldUntil = (p && p.ms > 0) ? t + Math.min(60000, p.ms) : 0; return;
      case 'bye': this._remoteLeft = true; this._onLost('Opponent left the game.', true); return;
      case 'full': return;
      case 'hello': {
        this.remoteHello = p;
        if (p && p.sid) this.remoteSid = this.remoteSid || p.sid;
        const mismatch = !p || p.version !== NET_VERSION || (p.build || null) !== Net.build;
        if (mismatch) {
          this.versionMismatch = { local: Net.build, remote: (p && (p.build || ('v' + p.version))) || 'unknown', message: MSG.version };
          this.dispatchEvent(new CustomEvent('version', { detail: this.versionMismatch }));
        } else this.versionMismatch = null;
        break;
      }
    }
    const st = STREAM_OF[m.type];
    if (st && p && typeof p.t === 'number') this.timing(st).onPacket(p.t, t);
    this.dispatchEvent(new CustomEvent('message', { detail: { type: m.type, payload: p } }));
  }

  _count(incoming, type, msg) {
    let n = 0;
    try { n = JSON.stringify(msg).length; } catch (_) { n = 0; }
    const w = this._win;
    if (incoming) { w.inB += n; w.inP++; this.stats.totIn += n; } else { w.outB += n; w.outP++; this.stats.totOut += n; }
    const k = (w.types[type] || (w.types[type] = { inB: 0, outB: 0, inP: 0, outP: 0 }));
    if (incoming) { k.inB += n; k.inP++; } else { k.outB += n; k.outP++; }
  }

  _rollStats(t) {
    const w = this._win, span = (t - w.t) / 1000;
    if (span < 1) return;
    this.stats.inBps = Math.round(w.inB / span); this.stats.outBps = Math.round(w.outB / span);
    this.stats.inPps = Math.round(w.inP / span); this.stats.outPps = Math.round(w.outP / span);
    const bt = {};
    for (const k in w.types) { const x = w.types[k]; bt[k] = { inBps: Math.round(x.inB / span), outBps: Math.round(x.outB / span), inPps: Math.round(x.inP / span), outPps: Math.round(x.outP / span) }; }
    this.stats.byType = bt;
    this._win = { t, inB: 0, outB: 0, inP: 0, outP: 0, types: {} };
  }

  _sendPing() { this._lastPing = now(); this.send('ping', { t: this._lastPing, t0: this._lastPing, s: ++this._pingSeq }); }

  _startTimer() {
    if (this._timer) return;
    this._lastTick = now();
    this._timer = setInterval(() => this._tick(), TICK_MS);
  }
  _stopTimer() { if (this._timer) { clearInterval(this._timer); this._timer = null; } }

  _tick() {
    const t = now();
    // our own main thread was blocked (world build, shader compile, background tab): don't blame the link
    if (t - this._lastTick > 1200) this._lastRecv = Math.max(this._lastRecv, t - 500);
    this._lastTick = t;
    this._rollStats(t);
    if (this.state === 'open') {
      if (t - this._lastRecv > SILENCE_TIMEOUT_MS && t > this._remoteHoldUntil) { this._onLost('Connection timed out.'); return; }
      const every = this._pingBurst > 0 ? 200 : PING_INTERVAL_MS;
      if (t - this._lastPing >= every) { if (this._pingBurst > 0) this._pingBurst--; this._sendPing(); }
      if (t - this._lastStats >= STATS_EVERY_MS) { this._lastStats = t; this._probePath(); }
    } else if (this.state === 'reconnecting') {
      if (t > this.reconnectDeadline) { this._final(this.lastLostReason || 'Connection lost.'); return; }
      if (!this.isHost && t - this._lastDial >= REDIAL_EVERY_MS) this._redial();
      if (this.isHost && this.peer && !this.peer.destroyed && this.peer.disconnected) { try { this.peer.reconnect(); } catch (_) {} }
    }
  }

  async _probePath() {
    const pc = this.conn && this.conn.peerConnection;
    if (!pc || !pc.getStats) return;
    try {
      const rep = await pc.getStats();
      const info = classifyStats(rep);
      if (!info) return;
      const changed = !this.path || this.path.type !== info.type;
      this.path = info;
      if (changed) this.dispatchEvent(new CustomEvent('path', { detail: info }));
    } catch (_) {}
  }

  _onLost(reason, remoteLeft = false) {
    if (this._disposed || this.state === 'closed') return;
    this.lastLostReason = reason;
    if (this.state === 'reconnecting') return; // already handling it
    if (this.state === 'open' && this.autoReconnect && !remoteLeft && !this._remoteLeft) { this._beginReconnect(reason); return; }
    this._final(reason);
  }

  _beginReconnect(reason) {
    this.state = 'reconnecting';
    this.connected = false;
    this.reconnects++;
    this.reconnectDeadline = now() + RECONNECT_WINDOW_MS;
    const old = this.conn;
    this.conn = null;
    if (old) { try { old.close(); } catch (_) {} }
    this.path = null;
    this.dispatchEvent(new CustomEvent('reconnecting', { detail: { reason, deadline: this.reconnectDeadline, windowMs: RECONNECT_WINDOW_MS } }));
    if (!this.isHost) { this._lastDial = -Infinity; setTimeout(() => { if (this.state === 'reconnecting') this._redial(); }, 300); }
    else if (this.peer && this.peer.destroyed && this._Peer) {
      try { this._makeHostPeer(this.code); } catch (e) { this._emitError(e); }
    }
  }

  _redial() {
    if (this._disposed || this.state !== 'reconnecting') return;
    this._lastDial = now();
    const peer = this.peer;
    try {
      if (!peer || peer.destroyed) {
        const p = new this._Peer({ config: this._config, debug: 1 });
        this.peer = p;
        p.on('open', () => { if (this.state === 'reconnecting') this._redialConn(); });
        p.on('error', (err) => { if (err?.type !== 'peer-unavailable') this._emitError(err); });
        p.on('disconnected', () => { if (!this._disposed && !p.destroyed) setTimeout(() => { try { if (!p.destroyed && p.disconnected) p.reconnect(); } catch (_) {} }, 500); });
        return;
      }
      if (peer.disconnected) { peer.reconnect(); return; } // the redial happens on the next tick once the broker is back
      this._redialConn();
    } catch (e) { this._emitError(e); }
  }

  _redialConn() {
    const conn = this._dial();
    conn.on('open', () => {
      if (conn !== this._pendingConn || this.state !== 'reconnecting') { try { conn.close(); } catch (_) {} return; }
      this._pendingConn = null;
      this.conn = conn;
      this._attach(conn);
      this._onOpen(true);
    });
    conn.on('error', () => { if (conn === this._pendingConn) this._pendingConn = null; });
    conn.on('close', () => { if (conn === this._pendingConn) this._pendingConn = null; });
  }

  _final(reason) {
    if (this.state === 'closed') return;
    this.state = 'closed';
    this.connected = false;
    this._stopTimer();
    try { this.conn && this.conn.close(); } catch (_) {}
    this.dispatchEvent(new CustomEvent('disconnected', { detail: { reason } }));
  }

  _emitError(err) {
    const error = err instanceof Error ? err : new Error(String(err?.message || err));
    this.dispatchEvent(new CustomEvent('error', { detail: { error, message: error.message, type: err?.type } }));
  }

  _destroyPeer() {
    try { this._pendingConn && this._pendingConn.close(); } catch (_) {}
    try { this.conn && this.conn.close(); } catch (_) {}
    try { this.peer && !this.peer.destroyed && this.peer.destroy(); } catch (_) {}
    this._pendingConn = null;
    this.conn = null;
    this.peer = null;
  }
}

// ======================================================================= RemoteShip
const INTERP_DELAY_MS = 100;   // fallback delay when no StreamTiming is attached
const MAX_EXTRAP_MS = 200;
const SNAP_DIST = 200;
const ERR_DECAY = 10; // 1/s — how fast visual correction offsets fade
const RAD = 180 / Math.PI;
const _fwd = new THREE.Vector3(), _up = new THREE.Vector3(), _right = new THREE.Vector3();
const _q = new THREE.Quaternion(), _qa = new THREE.Quaternion(), _qb = new THREE.Quaternion();
const _P = [0, 0, 0], _V = [0, 0, 0], _O = [0, 0, 0];

function fallbackSpec(key) {
  return {
    key: key || 'UNKNOWN', name: key || 'Unknown', team: 'red', modelType: String(key || 'lancer').toLowerCase(),
    length: 14, wingSpan: 12, maxSpeed: 220, boostSpeed: 320, hullMax: 100, shieldMax: 60,
    laserSpeed: 800, laserDamage: 8, laserColor: 0xff5533, laserOffsets: [[0, 0, -7]], hasTurret: false,
  };
}

export class RemoteShip {
  /** key: SHIPS key. opts: {team, name, groundHeightFn, delayMs, timing (StreamTiming from net.timing('state'))} */
  constructor(key, opts = {}) {
    this.setShip(key);
    this.team = opts.team || (this.spec && this.spec.team) || 'red';
    this.name = opts.name || 'RIVAL';
    this.isRemote = true;
    this.groundHeightFn = opts.groundHeightFn || null;

    this.position = new THREE.Vector3();
    this.quaternion = new THREE.Quaternion();
    this.velocity = new THREE.Vector3();
    this.throttle = 0;
    this.boost = false;
    this.boostEnergy = 1;
    this.health = 100;
    this.shields = this.spec.shieldMax ?? 0;
    this.alive = true;
    this.crashed = false;
    this.gLoad = 1;
    this.turretYaw = 0;
    this.turretPitch = 0;
    this.turretFiring = false;
    this.lastState = null;   // most recent raw state payload
    this.lastRecvTime = 0;   // local ms of the most recent snapshot
    this.hasState = false;
    this.renderT = -Infinity; // sender-clock time currently displayed (for lag-compensated hit claims)
    this.interpMode = 'empty';

    this._ownTiming = !opts.timing;
    this.timing = opts.timing || new LocalTiming(opts.delayMs ?? INTERP_DELAY_MS);
    this.track = new InterpTrack({ maxExtrapMs: MAX_EXTRAP_MS, snapDist: SNAP_DIST });
    this.smoother = new ErrorSmoother({ decay: ERR_DECAY, snapDist: SNAP_DIST });
    this.history = new PoseHistory();
    this._target = new THREE.Vector3();
    this._lastUpdate = null;
    this._teleport = false;
  }

  /** Attach a shared StreamTiming (net.timing('state')); Net feeds it, so the proxy stops feeding its own. */
  setTiming(timing) { if (timing) { this.timing = timing; this._ownTiming = false; } }
  get delayMs() { return this.timing.delay; }
  set delayMs(v) { if (this._ownTiming) this.timing.delay = v; }
  get _buf() { return this.track.buf; }

  setShip(key) {
    this.key = key;
    this.spec = SHIPS[key] || fallbackSpec(key);
  }

  /** Buffer an incoming 'state' snapshot. recvTimeMs = local performance.now() at receipt. */
  pushState(s, recvTimeMs = now()) {
    if (!s || !s.p || !s.q) return;
    const t = typeof s.t === 'number' ? s.t : recvTimeMs;
    if (this._ownTiming) this.timing.onPacket(t, recvTimeMs);
    if (s.alive && !this.alive && this.hasState) { this.track.reset(); this._teleport = true; } // respawn: don't sweep
    const q = new THREE.Quaternion(s.q[0], s.q[1], s.q[2], s.q[3]).normalize();
    const last = this.track.newest;
    if (last && last.extra.q.dot(q) < 0) q.set(-q.x, -q.y, -q.z, -q.w); // consistent hemisphere for clean slerp
    const smp = this.track.push(t, s.p, s.v || null, { q, s });
    if (!smp) return; // stale / duplicate

    // Discrete / authoritative fields apply immediately.
    this.lastState = s;
    this.lastRecvTime = recvTimeMs;
    if (s.ship && s.ship !== this.key && SHIPS[s.ship]) this.setShip(s.ship);
    if (s.hp !== undefined) this.health = s.hp;
    if (s.sh !== undefined) this.shields = s.sh;
    if (s.alive !== undefined) this.alive = !!s.alive;
    this.crashed = !!s.crashed;
    this.boost = !!s.boost;
    if (s.g !== undefined) this.gLoad = s.g;
    if (!this.hasState) { this.position.set(s.p[0], s.p[1], s.p[2]); this.quaternion.copy(q); }
    this.hasState = true;
  }

  /** Recompute pose for the render time. Call once per frame. */
  update(nowMs = now()) {
    if (!this.track.length) return;
    const rt = this.timing.renderTime(nowMs);
    this.renderT = rt;
    const res = this.track.sample(rt, _P, _V);
    this.interpMode = res.mode;
    const a = res.a, b = res.b;
    let s;
    if (res.mode === 'interp') {
      this.quaternion.copy(_qa.copy(a.extra.q)).slerp(_qb.copy(b.extra.q), res.u);
      const u = res.u;
      this.throttle = lerpNum(a.extra.s.thr, b.extra.s.thr, u, this.throttle);
      this.turretYaw = lerpAngle(a.extra.s.turretYaw, b.extra.s.turretYaw, u, this.turretYaw);
      this.turretPitch = lerpNum(a.extra.s.turretPitch, b.extra.s.turretPitch, u, this.turretPitch);
      this.turretFiring = !!res.near.extra.s.turretFiring;
    } else {
      this.quaternion.copy(res.near.extra.q);
      // extrapolate rotation using the angular velocity implied by the last two snapshots
      const buf = this.track.buf;
      if (res.mode !== 'teleport' && res.ex > 0 && buf.length >= 2) {
        const pa = buf[buf.length - 1], pb = buf[buf.length - 2];
        const span = (pa.t - pb.t) / 1000;
        if (span > 0.001 && span < 0.5) {
          _q.copy(pb.extra.q).invert().premultiply(pa.extra.q); // delta = a * b^-1 (world frame)
          if (_q.w < 0) _q.set(-_q.x, -_q.y, -_q.z, -_q.w);
          scaleQuat(_q, Math.min(res.ex / span, 3));
          this.quaternion.premultiply(_q).normalize();
        }
      }
      s = res.near.extra.s;
    }
    if (s) {
      if (s.thr !== undefined) this.throttle = s.thr;
      if (s.turretYaw !== undefined) this.turretYaw = s.turretYaw;
      if (s.turretPitch !== undefined) this.turretPitch = s.turretPitch;
      this.turretFiring = !!s.turretFiring;
    }
    const dt = this._lastUpdate === null ? 0 : Math.min(Math.max((nowMs - this._lastUpdate) / 1000, 0), 0.25);
    this._lastUpdate = nowMs;
    this._target.set(_P[0], _P[1], _P[2]);
    this.smoother.apply(_P, _V, dt, _O, this._teleport || res.mode === 'teleport');
    this._teleport = false;
    this.position.set(_O[0], _O[1], _O[2]);
    this.velocity.set(_V[0], _V[1], _V[2]);
    this.history.record(nowMs, _O[0], _O[1], _O[2]);
  }

  /** Force the pose to the newest snapshot (e.g. after respawn). */
  snap() {
    const a = this.track.newest;
    if (!a) return;
    this.position.set(a.p[0], a.p[1], a.p[2]); this.quaternion.copy(a.extra.q); this.velocity.set(a.v[0], a.v[1], a.v[2]);
    this.smoother.reset(); this.history.clear();
  }

  clearBuffer() { this.track.reset(); this.smoother.reset(); this._lastUpdate = null; this.history.clear(); }

  /** Damage is authoritative on the owner's side — no-op here. */
  damage() { return { shield: 0, hull: 0 }; }
  respawn() {}

  get forward() { return new THREE.Vector3(0, 0, -1).applyQuaternion(this.quaternion); }
  get up() { return new THREE.Vector3(0, 1, 0).applyQuaternion(this.quaternion); }
  get right() { return new THREE.Vector3(1, 0, 0).applyQuaternion(this.quaternion); }
  get speed() { return this.velocity.length(); }
  get mach() { return this.velocity.length() / 343; }
  get altitude() {
    if (!this.groundHeightFn) return this.position.y;
    const g = this.groundHeightFn(this.position.x, this.position.z);
    return Number.isFinite(g) ? this.position.y - Math.max(g, 0) : this.position.y;
  }
  get heading() {
    _fwd.set(0, 0, -1).applyQuaternion(this.quaternion);
    let h = Math.atan2(_fwd.x, -_fwd.z) * RAD;
    if (h < 0) h += 360;
    return h;
  }
  get pitchAngle() {
    _fwd.set(0, 0, -1).applyQuaternion(this.quaternion);
    return Math.asin(Math.max(-1, Math.min(1, _fwd.y))) * RAD;
  }
  get rollAngle() {
    _up.set(0, 1, 0).applyQuaternion(this.quaternion);
    _right.set(1, 0, 0).applyQuaternion(this.quaternion);
    return Math.atan2(-_right.y, _up.y) * RAD;
  }
  get verticalSpeed() { return this.velocity.y; }
  get aoa() {
    const sp = this.velocity.length();
    if (sp < 1) return 0;
    _fwd.set(0, 0, -1).applyQuaternion(this.quaternion);
    _up.set(0, 1, 0).applyQuaternion(this.quaternion);
    // angle of velocity below the nose, in the body pitch plane (deg)
    return Math.atan2(-this.velocity.dot(_up), this.velocity.dot(_fwd)) * RAD;
  }
}

// ---------------------------------------------------------------- helpers
/** q^k for a unit quaternion (rotation angle scaled by k). */
function scaleQuat(q, k) {
  const w = Math.max(-1, Math.min(1, q.w));
  const ang = 2 * Math.acos(w);
  const sn = Math.sqrt(Math.max(0, 1 - w * w));
  if (sn < 1e-6 || ang < 1e-6) { q.set(0, 0, 0, 1); return q; }
  const na = ang * k * 0.5, s = Math.sin(na) / sn;
  q.set(q.x * s, q.y * s, q.z * s, Math.cos(na));
  return q;
}

function lerpNum(a, b, u, fallback) {
  if (typeof a !== 'number') return typeof b === 'number' ? b : fallback;
  if (typeof b !== 'number') return a;
  return a + (b - a) * u;
}

function lerpAngle(a, b, u, fallback) {
  if (typeof a !== 'number' || typeof b !== 'number') return lerpNum(a, b, u, fallback);
  let d = b - a;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return a + d * u;
}

// STARFALL — online networking (PeerJS / WebRTC DataChannel) + RemoteShip proxy.
// UI-free. PeerJS is loaded lazily inside host()/join() so RemoteShip can be used/tested without it.
//
// v2: configurable ICE (STUN default, custom TURN or a credentials URL), DIRECT/RELAY diagnostics via getStats,
//     auto-reconnect (20 s) that keeps the match alive, build-version check, NTP-style clock sync, per-stream
//     jitter + adaptive interpolation delay, traffic stats, and a debug latency/jitter/loss simulator.
// v3: star topology for rooms of more than two — the host accepts up to maxPlayers-1 guests, assigns stable ids
//     (p0 = host, p1.. = guests), relays every guest message to the others (stamped with `from`; `to` targets one
//     player), keeps per-player clocks / pings / paths / reconnect windows, and caps relayed state rates.
import * as THREE from 'three';
import { SHIPS } from './ships.js';
import {
  ClockSync, StreamTiming, LocalTiming, InterpTrack, ErrorSmoother, PoseHistory,
  classifyStats, normalizeCode, isValidCode, parseIceJson, iceFromForm, sanitizeName,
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
const ROSTER_EVERY_MS = 2000;     // host re-broadcasts the roster (per-player ping / path) this often
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I / O
const DEFAULT_ICE = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  // standard-port STUN fallbacks: many school / work firewalls block Google's port 19302 but allow 3478
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:3478' },
];
const ICE_KEY = 'starfall-ice';
export const NET_VERSION = 3; // v3: star topology (host relays, player ids p0..pN)
/** Bump on every deploy that changes gameplay or the protocol — peers on different builds refuse to play. */
export const BUILD_VERSION = '2026.12.11-sky4';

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
  if (Net.peerLib) return Promise.resolve(Net.peerLib); // test seam: an in-memory PeerJS stand-in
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

/** Per-peer connection state. Guest: one Link to the host (id 'p0'). Host: one Link per guest (ids 'p1'..). */
class Link {
  constructor(id) {
    this.id = id;
    this.conn = null;
    this.sid = null;
    this.hello = null;
    this.clock = new ClockSync();
    this.path = null;
    this.state = 'connecting';   // connecting | open | reconnecting | gone
    this.lastRecv = 0;
    this.holdUntil = 0;
    this.lastPing = -Infinity;
    this.pingBurst = 0;
    this.pingSeq = 0;
    this.lastStats = -Infinity;
    this.deadline = 0;
    this.left = false;
    this.kicked = false;
    this.reconnects = 0;
    this.simQueueT = 0;
    this.relayT = Object.create(null);
    this.lostReason = '';
    this.mismatch = null;
    this.bytesIn = 0; this.bytesOut = 0;
    this._iceDisc = null;
  }
  get open() { return this.state === 'open' && !!this.conn && !!this.conn.open; }
  get ping() { return Math.round(this.clock.rtt || 0); }
}

export class Net extends EventTarget {
  /** Debug knobs (also settable from the console / tests): one-way receive latency (ms), +random jitter (ms),
   *  loss (0..1, only state/snapshot types), build override (tests the version check). URL: ?netsim=120,30,0.02 */
  static debug = Object.assign({ latency: 0, jitter: 0, loss: 0, build: null }, parseNetSim());
  /** Tests only: { Peer } replacement for the PeerJS module. */
  static peerLib = null;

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
  /** State send rate for a room of n players: 30 Hz up to 3, 20 Hz up to 6, 15 Hz above. */
  static stateHzFor(n) { return n <= 3 ? 30 : n <= 6 ? 20 : 15; }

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

  /** opts.hello = {name, ship, ...} — sent automatically when a link opens (and again after a reconnect).
   *  opts.maxPlayers = room size including the host (host only; guests learn it from the host). */
  constructor(opts = {}) {
    super();
    this.hello = opts.hello || null;
    this.autoReconnect = opts.autoReconnect !== false;
    this.maxPlayers = Math.max(2, Math.min(16, opts.maxPlayers | 0 || 2));
    this.isHost = false;
    this.myId = null;           // 'p0' = host, 'p1'.. = guests (assigned by the host)
    this.links = new Map();     // host: guest id -> Link; guest: 'p0' -> Link (the host)
    this.roster = [];           // [{id, name, st, ping, path, host}] (guest: from the host; host: built locally)
    this.banned = new Set();    // host: session ids that may not come back (kicked / wrong build)
    this._state = 'idle';       // idle | waiting | connecting | open | reconnecting | closed
    this.code = null;
    this.peer = null;
    this.sid = rid();           // this session's identity (lets the host recognise a re-joining guest)
    this.streams = new Map();
    this.iceInfo = null;        // {mode, label}
    this.versionMismatch = null;
    this.reconnects = 0;
    this.reconnectDeadline = 0;
    this.lastLostReason = '';
    this.stats = { inBps: 0, outBps: 0, inPps: 0, outPps: 0, totIn: 0, totOut: 0, byType: {}, relayed: 0, relayDropped: 0 };
    this._win = { t: now(), inB: 0, outB: 0, inP: 0, outP: 0, types: {} };
    this._timer = null;
    this._lastTick = 0;
    this._lastDial = -Infinity;
    this._lastRosterPush = 0;
    this._disposed = false;
    this._pendingConn = null;
    this._iceSeen = new Set();
    this._clock0 = new ClockSync();
    this._onPageHide = () => { for (const L of this.links.values()) { try { if (L.open) L.conn.send({ type: 'bye', payload: {} }); } catch (_) {} } };
    if (typeof window !== 'undefined') window.addEventListener('pagehide', this._onPageHide);
  }

  // ------------------------------------------------------------ compatibility views (2-player code reads these)
  /** The link that 2-player code talks about: guest -> host link; host -> lowest-numbered guest. */
  get primary() {
    if (!this.isHost) return this.links.get('p0') || null;
    let best = null;
    for (const L of this.links.values()) if (!best || idNum(L.id) < idNum(best.id)) best = L;
    return best;
  }
  get state() {
    if (!this.isHost || this._state !== 'open') return this._state;
    const p = this.primary;
    return this.legacy && p && p.state === 'reconnecting' ? 'reconnecting' : 'open';
  }
  set state(v) { this._state = v; }
  get connected() { return this._state === 'open' && (this.isHost || !!(this.links.get('p0') && this.links.get('p0').open)); }
  get conn() { const p = this.primary; return p ? p.conn : null; }
  get clock() { const p = this.primary; return p ? p.clock : this._clock0; }
  get ping() { const p = this.primary; return p ? p.ping : 0; }
  get path() { const p = this.primary; return p ? p.path : null; }
  get remoteHello() { const p = this.primary; return p ? p.hello : null; }
  get remoteSid() { const p = this.primary; return p ? p.sid : null; }
  /** Room of two (starfighter / ground today): the host also gets the old single-peer events. */
  get legacy() { return this.maxPlayers <= 2; }
  /** Players in the room right now (host + guests, including guests that are reconnecting). */
  get playerCount() { return this.isHost ? 1 + this.links.size : Math.max(2, this.roster.length); }
  /** Per-sender state rate for the current room size. */
  stateHz() { return Net.stateHzFor(this.playerCount); }
  stateInterval() { return 1000 / this.stateHz(); }
  setMaxPlayers(n) { this.maxPlayers = Math.max(2, Math.min(16, n | 0)); if (this.isHost) this._rosterChanged(); }

  /** StreamTiming for 'state' (ships/soldiers/pilots), 'snap' (host snapshots 15 Hz) or 'veh' (vehicle occupant 20 Hz)
   *  of one sender. from = player id; default = the primary peer (2-player code). */
  timing(name, from) {
    if (from === undefined || from === null) from = this.isHost ? (this.primary ? this.primary.id : 'p1') : 'p0';
    const key = name + '|' + from;
    let t = this.streams.get(key);
    if (!t) {
      // direct link -> clock-synced; a guest's view of another guest (relayed via the host) -> empirical mapping
      const direct = this.isHost || from === 'p0';
      const clock = direct ? this._clockOf(from) : null;
      t = new StreamTiming(clock, STREAM_INTERVAL[name] || 33);
      this.streams.set(key, t);
    }
    return t;
  }
  _clockOf(id) {
    const net = this;
    return {
      get ready() { const L = net.links.get(id); return !!L && L.clock.ready; },
      get offset() { const L = net.links.get(id); return L ? L.clock.offset : 0; },
      get oneWay() { const L = net.links.get(id); return L ? L.clock.oneWay : 0; },
    };
  }
  /** Remote clock reading now (ms) — for converting timestamps (primary peer). */
  remoteNow(t = now()) { return this.clock.toRemote(t); }
  pingOf(id) { if (id === this.myId) return 0; const L = this.isHost ? this.links.get(id) : null; if (L) return L.ping; const r = this.roster.find((x) => x.id === id); return r ? r.ping : null; }
  pathOf(id) { const L = this.isHost ? this.links.get(id) : (id === 'p0' ? this.links.get('p0') : null); if (L) return L.path ? L.path.type : null; const r = this.roster.find((x) => x.id === id); return r ? r.path : null; }
  /** Everyone in the room: [{id, name, host, me, st, ping, path}] sorted by id. */
  players() {
    const list = this.isHost ? this._buildRoster() : this.roster.slice();
    return list.map((r) => ({ ...r, me: r.id === this.myId })).sort((a, b) => idNum(a.id) - idNum(b.id));
  }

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
  /** Host a room. Resolves once the room is registered with the broker (guests then join one by one:
   *  'peerjoin' / 'peerdrop' / 'peerreconnected' / 'peerleft' / 'roster' events). Rejects (err.code 'ID_TAKEN') if the code is in use. */
  async host(code) {
    if (this.peer) throw netError('Net already in use — create a new Net instance.', 'BUSY');
    code = Net.normalizeCode(code || Net.makeCode());
    this.code = code;
    this.isHost = true;
    this.myId = 'p0';
    this._state = 'waiting';
    const [{ Peer }, config] = await Promise.all([loadPeerJS(), this._rtcConfig()]);
    if (this._disposed) throw netError('Cancelled.', 'CANCELLED');
    this._Peer = Peer; this._config = config;

    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(regTimer);
        this._hostFail = null;
        this._destroyPeer();
        this._state = 'closed';
        reject(err);
      };
      const regTimer = setTimeout(() => fail(netError(MSG.network, 'TIMEOUT')), CONNECT_TIMEOUT_MS);
      this._hostFail = (err) => {
        if (settled) return false;
        const t = err?.type;
        if (t === 'unavailable-id') fail(netError(`Room code ${code} is already in use — try another code.`, 'ID_TAKEN', err));
        else if (t === 'network' || t === 'server-error' || t === 'socket-error' || t === 'socket-closed') fail(netError(MSG.network, 'NETWORK', err));
        else if (t === 'browser-incompatible') fail(netError('This browser does not support WebRTC.', 'UNSUPPORTED', err));
        else fail(netError('Network error: ' + (err?.message || t || err), t || 'ERROR', err));
        return true;
      };
      const peer = this._makeHostPeer(code);
      peer.on('open', () => {
        clearTimeout(regTimer);
        if (settled) return;
        settled = true;
        this._hostFail = null;
        this._state = 'open';
        this._startTimer();
        this._rosterChanged();
        this.dispatchEvent(new CustomEvent('hosting', { detail: { code } }));
        resolve();
      });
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
    peer.on('disconnected', () => { // lost the broker; the DataChannels themselves survive
      if (!this._disposed && !peer.destroyed) setTimeout(() => { try { if (!peer.destroyed && peer.disconnected) peer.reconnect(); } catch (_) {} }, 500);
    });
    return peer;
  }

  _freeId() { for (let i = 1; ; i++) if (!this.links.has('p' + i)) return 'p' + i; }
  _findBySid(sid) { if (!sid) return null; for (const L of this.links.values()) if (L.sid === sid) return L; return null; }

  _refuse(conn, type, payload = {}) {
    conn.on('open', () => { try { conn.send({ type, payload: { build: Net.build, ...payload } }); } catch (_) {} setTimeout(() => { try { conn.close(); } catch (_) {} }, 400); });
  }

  _onIncoming(conn) {
    const md = conn.metadata || {};
    const sid = typeof md.sid === 'string' ? md.sid.slice(0, 40) : null;
    if (this._state === 'closed' || this._disposed) { try { conn.close(); } catch (_) {} return; }
    if (sid && this.banned.has(sid)) { this._refuse(conn, md.b && md.b !== Net.build ? 'full' : 'kicked'); return; }
    if (md.b && md.b !== Net.build) { this._refuse(conn, 'full'); return; }
    if (!this._findBySid(sid) && this.links.size >= this.maxPlayers - 1) { this._refuse(conn, 'full'); return; }
    conn.on('open', () => {
      if (this._disposed || this._state === 'closed') { try { conn.close(); } catch (_) {} return; }
      let L = this._findBySid(sid);
      if (!L) {
        if (this.links.size >= this.maxPlayers - 1) { try { conn.send({ type: 'full', payload: { build: Net.build } }); } catch (_) {} setTimeout(() => { try { conn.close(); } catch (_) {} }, 400); return; }
        L = new Link(this._freeId());
        L.sid = sid || rid();
        this.links.set(L.id, L);
        this._linkOpen(L, conn, false);
      } else {
        const old = L.conn;
        L.conn = conn;
        if (old && old !== conn) { try { old.close(); } catch (_) {} }
        this._linkOpen(L, conn, L.state === 'reconnecting' || L.state === 'open');
      }
    });
  }

  /** Host: a guest link (new or re-dialled) is open. */
  _linkOpen(L, conn, isRe) {
    const wasDown = L.state === 'reconnecting';
    L.conn = conn;
    L.state = 'open'; L.left = false; L.lastRecv = now(); L.holdUntil = 0; L.pingBurst = 5;
    L.lastStats = now() - STATS_EVERY_MS + 800;
    this._attach(L, conn);
    this._sendRaw(L, { type: 'welcome', payload: { id: L.id, max: this.maxPlayers } });
    if (this.hello) this._sendRaw(L, { type: 'hello', payload: { ...this.hello, version: NET_VERSION, build: Net.build, sid: this.sid } });
    this._sendPing(L);
    this._startTimer();
    if (isRe) {
      if (wasDown) L.reconnects++;
      this.reconnects++;
      this.dispatchEvent(new CustomEvent('peerreconnected', { detail: { id: L.id, name: this._nameOf(L) } }));
      if (this.legacy && L === this.primary) this.dispatchEvent(new CustomEvent('reconnected', { detail: { isHost: true, code: this.code } }));
    } else {
      this.dispatchEvent(new CustomEvent('peerjoin', { detail: { id: L.id } }));
      if (this.legacy) this.dispatchEvent(new CustomEvent('connected', { detail: { isHost: true, code: this.code } }));
    }
    this._rosterChanged();
  }

  /** Host: remove a player from the room (they are told and may not re-join this room). */
  kick(id) {
    if (!this.isHost) return false;
    const L = this.links.get(id);
    if (!L) return false;
    L.kicked = true;
    this.banned.add(L.sid);
    try { if (L.open) L.conn.send({ type: 'kicked', payload: {} }); } catch (_) {}
    const c = L.conn;
    setTimeout(() => { try { c && c.close(); } catch (_) {} }, 300);
    this._removeLink(L, 'kicked');
    return true;
  }

  _nameOf(L) { return (L.hello && sanitizeName(L.hello.name, L.id.toUpperCase())) || L.id.toUpperCase(); }

  _buildRoster() {
    const out = [{ id: 'p0', name: sanitizeName(this.hello && this.hello.name, 'HOST'), host: true, st: 'open', ping: 0, path: null }];
    for (const L of this.links.values()) out.push({ id: L.id, name: this._nameOf(L), host: false, st: L.state, ping: L.ping, path: L.path ? L.path.type : null, mm: L.mismatch ? 1 : 0 });
    return out.sort((a, b) => idNum(a.id) - idNum(b.id));
  }

  _rosterChanged() {
    if (!this.isHost) return;
    this.roster = this._buildRoster();
    this._lastRosterPush = now();
    const msg = { type: 'roster', payload: { players: this.roster, max: this.maxPlayers } };
    for (const L of this.links.values()) if (L.open) this._sendRaw(L, msg);
    this.dispatchEvent(new CustomEvent('roster', { detail: { players: this.players() } }));
  }

  _removeLink(L, reason) {
    if (!this.links.has(L.id) || this.links.get(L.id) !== L) return;
    const wasPrimary = L === this.primary;
    this.links.delete(L.id);
    L.state = 'gone';
    const c = L.conn; L.conn = null;
    if (c && !L.kicked) { try { c.close(); } catch (_) {} }
    for (const k of [...this.streams.keys()]) if (k.endsWith('|' + L.id)) this.streams.delete(k);
    const name = this._nameOf(L);
    this.dispatchEvent(new CustomEvent('peerleft', { detail: { id: L.id, name, reason, left: !!L.left, kicked: !!L.kicked } }));
    if (this.legacy && wasPrimary) this.dispatchEvent(new CustomEvent('disconnected', { detail: { reason: L.left ? 'Opponent left the game.' : reason } }));
    this._rosterChanged();
  }

  // ------------------------------------------------------------------------ join
  /** Join a room. Resolves when the host has assigned us a player id; rejects with a readable Error
   *  (err.code NOT_FOUND / NAT / NETWORK / FULL / KICKED / TIMEOUT). */
  async join(code) {
    if (this.peer) throw netError('Net already in use — create a new Net instance.', 'BUSY');
    code = Net.normalizeCode(code);
    if (!Net.isValidCode(code)) throw netError(`"${code}" is not a valid room code (looks like ABCD-12).`, 'BAD_CODE');
    this.code = code;
    this.isHost = false;
    this._state = 'connecting';
    const [{ Peer }, config] = await Promise.all([loadPeerJS(), this._rtcConfig()]);
    if (this._disposed) throw netError('Cancelled.', 'CANCELLED');
    this._Peer = Peer; this._config = config;
    this._iceSeen.clear();
    const HL = new Link('p0');
    this.links.set('p0', HL);

    return new Promise((resolve, reject) => {
      let settled = false;
      let retryTimer = null;
      let brokerOk = false;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        this._joinDone = null;
        clearTimeout(timer);
        clearTimeout(retryTimer);
        this._stopTimer();
        this._destroyPeer();
        this._state = 'closed';
        reject(err);
      };
      this._joinDone = () => {
        if (settled) return;
        settled = true;
        this._joinDone = null;
        clearTimeout(timer); clearTimeout(retryTimer);
        resolve();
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
        const mine = () => conn === this._pendingConn || conn === HL.conn;
        conn.on('open', () => {
          if (settled || conn !== this._pendingConn) return;
          clearTimeout(retryTimer);
          this._pendingConn = null;
          HL.conn = conn;
          this._attach(HL, conn);
          this._guestOpen(false);
        });
        conn.on('data', (m) => {
          if (settled || !mine() || !m) return;
          if (m.type === 'full') fail(netError(m.payload && m.payload.build && m.payload.build !== Net.build ? MSG.version : 'That game is full.', 'FULL'));
          else if (m.type === 'kicked') fail(netError('The host removed you from that room.', 'KICKED'));
        });
        conn.on('error', (e) => {
          if (!mine() || settled) return;
          if (this._iceSeen.has('failed')) fail(netError(MSG.nat, 'NAT', e));
          else fail(netError('Connection failed: ' + (e?.message || e), 'CONN', e));
        });
        conn.on('close', () => { if (!mine() || settled) return; fail(netError(this._iceSeen.has('failed') ? MSG.nat : 'The host closed the connection.', this._iceSeen.has('failed') ? 'NAT' : 'CLOSED')); });
        // ICE negotiation occasionally stalls on the first try — retry once before the overall timeout.
        if (n === 0) retryTimer = setTimeout(() => { if (!HL.conn) attempt(1); }, 7000);
      };
      peer.on('open', () => { brokerOk = true; attempt(0); });
      peer.on('error', (err) => {
        const t = err?.type;
        if (!settled) {
          if (t === 'peer-unavailable') fail(netError(MSG.notFound(code), 'NOT_FOUND', err));
          else if (t === 'network' || t === 'server-error' || t === 'socket-error' || t === 'socket-closed') fail(netError(MSG.network, 'NETWORK', err));
          else if (t === 'browser-incompatible') fail(netError('This browser does not support WebRTC.', 'UNSUPPORTED', err));
          else fail(netError('Network error: ' + (err?.message || t || err), t || 'ERROR', err));
        } else if (t !== 'peer-unavailable') this._emitError(err);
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

  /** Guest: the channel to the host is open (first time or after a reconnect). */
  _guestOpen(isReconnect) {
    const L = this.links.get('p0');
    this._state = 'open';
    L.state = 'open'; L.left = false; L.lastRecv = now(); L.holdUntil = 0; L.pingBurst = 5;
    L.lastStats = now() - STATS_EVERY_MS + 800;
    this._startTimer();
    if (this.hello) this._sendRaw(L, { type: 'hello', payload: { ...this.hello, version: NET_VERSION, build: Net.build, sid: this.sid } });
    this._sendPing(L);
    if (isReconnect) { this.reconnects++; L.reconnects++; }
    this.dispatchEvent(new CustomEvent(isReconnect ? 'reconnected' : 'connected', { detail: { isHost: false, code: this.code } }));
  }

  // ------------------------------------------------------------------------ sending
  /** Send {type, payload}. to = a player id for a targeted message (guests' messages travel via the host);
   *  no `to` = everyone else in the room. Returns false if nothing could be sent. */
  send(type, payload = {}, to) {
    if (this._state !== 'open') return false;
    if (this.isHost) {
      const msg = { type, payload, from: 'p0' };
      if (to) { const L = this.links.get(to); return !!(L && L.open && this._sendRaw(L, msg)); }
      let any = false;
      for (const L of this.links.values()) if (L.open) any = this._sendRaw(L, msg) || any;
      return any;
    }
    const L = this.links.get('p0');
    if (!L || !L.open) return false;
    return this._sendRaw(L, to ? { type, payload, to } : { type, payload });
  }

  _sendRaw(L, msg) {
    try { L.conn.send(msg); } catch (e) { this._emitError(e); return false; }
    this._count(false, msg.type, msg, L);
    return true;
  }

  /** Pack a ship into the compact 'state' message and send it, self-throttled to the room's state rate. Returns true if sent. */
  sendState(ship, extras = {}, force = false) {
    const t = now();
    if (!force && t - (this._lastStateSend ?? -Infinity) < this.stateInterval() - 1) return false;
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

  /** Tell everyone we are about to block (world build / shader compile) so our silence isn't treated as a drop.
   *  ms = 0 releases the hold. */
  announceHold(ms) {
    const msg = { type: 'hold', payload: { ms: Math.max(0, Math.min(60000, ms | 0)) } };
    for (const L of this.links.values()) if (L.open) this._sendRaw(L, msg);
  }

  /** Debug: break a data channel as if the network dropped (both sides then auto-reconnect). Host: id = which guest (default all). */
  debugDrop(id) {
    let n = 0;
    for (const L of this.links.values()) {
      if (id && L.id !== id) continue;
      const c = L.conn;
      if (!c) continue;
      try { if (c.dataChannel) c.dataChannel.close(); else c.close(); } catch (_) { try { c.close(); } catch (__) {} }
      n++;
    }
    return n > 0;
  }

  /** Snapshot of link quality for the net graph. */
  netStats() {
    const P = this.primary;
    const from = this.isHost ? (P ? P.id : 'p1') : 'p0';
    const st = this.streams.get('state|' + from), sn = this.streams.get('snap|p0');
    const clock = P ? P.clock : this._clock0;
    const peers = [];
    for (const L of this.links.values()) peers.push({ id: L.id, name: this._nameOf(L), ping: L.ping, path: L.path ? L.path.type : null, state: L.state, inBps: L.inBps || 0, outBps: L.outBps || 0 });
    return {
      ping: Math.round(clock.rtt || 0), rttVar: Math.round(clock.rttVar || 0),
      jitter: Math.round(((st && st.jitter) || (sn && sn.jitter) || 0) * 10) / 10,
      inPps: this.stats.inPps, outPps: this.stats.outPps, inBps: this.stats.inBps, outBps: this.stats.outBps,
      delay: Math.round((st && st.packets ? st.delay : sn ? sn.delay : 0) || 0), snapDelay: sn ? Math.round(sn.delay) : null,
      path: P && P.path ? P.path.type : null, pathDetail: P ? P.path : null, offset: Math.round(clock.offset), synced: clock.ready,
      state: this.state, reconnects: this.reconnects, byType: this.stats.byType, ice: this.iceInfo ? this.iceInfo.label : Net.iceLabel(),
      underruns: st ? st.underruns : 0,
      players: this.playerCount, max: this.maxPlayers, stateHz: this.stateHz(), peers, myId: this.myId, isHost: this.isHost,
      relayed: this.stats.relayed, relayDropped: this.stats.relayDropped,
    };
  }

  /** Close every connection and destroy the peer. Safe to call multiple times. */
  dispose() {
    if (this._disposed) return;
    const open = [...this.links.values()].filter((L) => L.open);
    for (const L of open) { try { L.conn.send({ type: 'bye', payload: {} }); } catch (_) {} }
    this._disposed = true;
    this._stopTimer();
    this._state = 'closed';
    if (typeof window !== 'undefined') window.removeEventListener('pagehide', this._onPageHide);
    // give the 'bye' a moment to leave before tearing the transport down
    if (open.length) {
      const cs = open.map((L) => L.conn), p = this.peer;
      for (const L of this.links.values()) L.conn = null;
      this.peer = null;
      setTimeout(() => { for (const c of cs) { try { c.close(); } catch (_) {} } try { p && !p.destroyed && p.destroy(); } catch (_) {} }, 120);
    } else this._destroyPeer();
  }

  // ---------------------------------------------------------------- internals
  _attach(L, conn) {
    conn.on('data', (m) => { if (conn === L.conn) this._onRaw(L, m); });
    conn.on('close', () => { if (conn === L.conn) this._linkLost(L, L.left ? 'left' : 'Connection closed.', L.left); });
    conn.on('error', (e) => { if (conn !== L.conn) return; this._emitError(e); this._linkLost(L, 'Connection error: ' + (e?.message || e)); });
    const pc = conn.peerConnection;
    if (pc && pc.addEventListener) {
      pc.addEventListener('iceconnectionstatechange', () => {
        if (conn !== L.conn) return;
        const s = pc.iceConnectionState;
        if (s === 'failed' || s === 'closed') this._linkLost(L, 'Network path failed.');
        else if (s === 'disconnected') { clearTimeout(L._iceDisc); L._iceDisc = setTimeout(() => { if (conn === L.conn && pc.iceConnectionState === 'disconnected') this._linkLost(L, 'Network path lost.'); }, 4000); }
        else clearTimeout(L._iceDisc);
      });
    }
  }

  /** Raw incoming message — passes through the debug latency/jitter/loss simulator when enabled. */
  _onRaw(L, m) {
    const D = Net.debug;
    if (!(D.latency > 0 || D.jitter > 0 || D.loss > 0)) { this._onData(L, m); return; }
    const type = m && m.type;
    if (D.loss > 0 && LOSSY.has(type) && Math.random() < D.loss) return;
    const t = now();
    // reliable ordered channel: random extra delay but never overtaking (head-of-line blocking)
    const at = Math.max(L.simQueueT, t + (D.latency || 0) + Math.random() * (D.jitter || 0));
    L.simQueueT = at;
    const conn = L.conn;
    setTimeout(() => { if (conn === L.conn && !this._disposed) this._onData(L, m); }, at - t);
  }

  _onData(L, m) {
    const t = now();
    L.lastRecv = t;
    if (!m || typeof m !== 'object' || typeof m.type !== 'string') return;
    this._count(true, m.type, m, L);
    const p = m.payload;
    switch (m.type) {
      case 'ping':
        this._sendRaw(L, { type: 'pong', payload: { t: p?.t, t0: p?.t0 ?? p?.t, t1: t, t2: now() } });
        return;
      case 'pong': {
        const t0 = p?.t0 ?? p?.t;
        if (typeof t0 === 'number') {
          if (typeof p.t1 === 'number') L.clock.addSample(t0, p.t1, typeof p.t2 === 'number' ? p.t2 : p.t1, t);
          else { const rtt = Math.max(0, t - t0); L.clock.rtt = L.clock.rtt ? L.clock.rtt * 0.7 + rtt * 0.3 : rtt; }
        }
        return;
      }
      case 'hold': L.holdUntil = (p && p.ms > 0) ? t + Math.min(60000, p.ms) : 0; return;
      case 'bye': L.left = true; this._linkLost(L, this.isHost ? 'left' : 'The host left the game.', true); return;
      case 'full':
        if (!this.isHost && this._state !== 'closed' && !this._joinDone) this._final(p && p.build && p.build !== Net.build ? MSG.version : 'The room is full.');
        return;
      case 'kicked':
        if (!this.isHost) { L.left = true; this._final('The host removed you from the room.'); }
        return;
      case 'welcome':
        if (this.isHost) return;
        this.myId = typeof p?.id === 'string' ? p.id : this.myId;
        if (p && p.max) this.maxPlayers = Math.max(2, Math.min(16, p.max | 0));
        this.dispatchEvent(new CustomEvent('welcome', { detail: { id: this.myId, max: this.maxPlayers } }));
        if (this._joinDone) this._joinDone();
        return;
      case 'roster':
        if (this.isHost || !p || !Array.isArray(p.players)) return;
        this.roster = p.players.slice(0, 16).map((x) => ({ id: String(x.id), name: sanitizeName(x.name, String(x.id).toUpperCase()), host: !!x.host,
          st: x.st === 'reconnecting' ? 'reconnecting' : 'open', ping: Number.isFinite(+x.ping) ? +x.ping : null, path: x.path === 'RELAY' ? 'RELAY' : x.path === 'DIRECT' ? 'DIRECT' : null }));
        // our own ping/path to the host is measured here
        for (const r of this.roster) if (r.id === 'p0') { r.ping = L.ping; r.path = L.path ? L.path.type : null; }
        if (p.max) this.maxPlayers = Math.max(2, Math.min(16, p.max | 0));
        this.dispatchEvent(new CustomEvent('roster', { detail: { players: this.players() } }));
        return;
      case 'hello': {
        L.hello = p;
        if (p && p.sid && !L.sid) L.sid = String(p.sid).slice(0, 40);
        const mismatch = !p || p.version !== NET_VERSION || (p.build || null) !== Net.build;
        if (mismatch) {
          const info = { local: Net.build, remote: (p && (p.build || ('v' + p.version))) || 'unknown', message: MSG.version, id: this.isHost ? L.id : 'p0' };
          L.mismatch = info;
          if (this.isHost) {
            // a guest on another build: refuse it (it sees the mismatch from our hello too)
            this.banned.add(L.sid);
            try { L.conn.send({ type: 'full', payload: { build: Net.build } }); } catch (_) {}
            const c = L.conn; L.kicked = true;
            setTimeout(() => { try { c && c.close(); } catch (_) {} }, 400);
            this.dispatchEvent(new CustomEvent('version', { detail: info }));
            this._removeLink(L, 'version');
            return;
          }
          this.versionMismatch = info;
          this.dispatchEvent(new CustomEvent('version', { detail: info }));
        } else { L.mismatch = null; if (!this.isHost) this.versionMismatch = null; }
        if (this.isHost) this._rosterChanged();
        this.dispatchEvent(new CustomEvent('message', { detail: { type: 'hello', payload: p, from: this.isHost ? L.id : 'p0' } }));
        return;
      }
    }
    // application message: the host stamps the sender and relays it (star topology)
    let from;
    if (this.isHost) {
      from = L.id;
      const to = typeof m.to === 'string' ? m.to : null;
      if (to && to !== 'p0') { const T = this.links.get(to); if (T && T.open) this._relay(L, T, m); return; }
      if (!to) for (const T of this.links.values()) if (T !== L && T.open) this._relay(L, T, m);
    } else from = typeof m.from === 'string' ? m.from : 'p0';
    const st = STREAM_OF[m.type];
    if (st && p && typeof p.t === 'number') this.timing(st, from).onPacket(p.t, t);
    this.dispatchEvent(new CustomEvent('message', { detail: { type: m.type, payload: p, from } }));
  }

  /** Host: forward a guest's message to another guest; high-rate state streams are capped per sender. */
  _relay(L, T, m) {
    if (LOSSY.has(m.type)) {
      const k = m.type + '>' + T.id, t = now();
      const iv = m.type === 'g_veh' ? 50 : m.type === 'g_snap' ? 1000 / 15 : this.stateInterval();
      if (t - (L.relayT[k] ?? -1e9) < iv * 0.6) { this.stats.relayDropped++; return; }
      L.relayT[k] = t;
    }
    this.stats.relayed++;
    this._sendRaw(T, { type: m.type, payload: m.payload, from: L.id });
  }

  _count(incoming, type, msg, L) {
    let n = 0;
    try { n = JSON.stringify(msg).length; } catch (_) { n = 0; }
    const w = this._win;
    if (incoming) { w.inB += n; w.inP++; this.stats.totIn += n; } else { w.outB += n; w.outP++; this.stats.totOut += n; }
    if (L) { if (incoming) L.bytesIn += n; else L.bytesOut += n; }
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
    for (const L of this.links.values()) {
      L.inBps = Math.round((L.bytesIn - (L._bin || 0)) / span); L.outBps = Math.round((L.bytesOut - (L._bout || 0)) / span);
      L._bin = L.bytesIn; L._bout = L.bytesOut;
    }
    this._win = { t, inB: 0, outB: 0, inP: 0, outP: 0, types: {} };
  }

  _sendPing(L) { L.lastPing = now(); this._sendRaw(L, { type: 'ping', payload: { t: L.lastPing, t0: L.lastPing, s: ++L.pingSeq } }); }

  _startTimer() {
    if (this._timer) return;
    this._lastTick = now();
    this._timer = setInterval(() => this._tick(), TICK_MS);
  }
  _stopTimer() { if (this._timer) { clearInterval(this._timer); this._timer = null; } }

  _tick() {
    const t = now();
    // our own main thread was blocked (world build, shader compile, background tab): don't blame the links
    const stalled = t - this._lastTick > 1200;
    this._lastTick = t;
    this._rollStats(t);
    for (const L of [...this.links.values()]) {
      if (stalled) L.lastRecv = Math.max(L.lastRecv, t - 500);
      if (L.state === 'open') {
        if (t - L.lastRecv > SILENCE_TIMEOUT_MS && t > L.holdUntil) { this._linkLost(L, 'Connection timed out.'); continue; }
        const every = L.pingBurst > 0 ? 200 : PING_INTERVAL_MS;
        if (t - L.lastPing >= every) { if (L.pingBurst > 0) L.pingBurst--; this._sendPing(L); }
        if (t - L.lastStats >= STATS_EVERY_MS) { L.lastStats = t; this._probePath(L); }
      } else if (L.state === 'reconnecting') {
        if (this.isHost) {
          if (t > L.deadline) this._removeLink(L, L.lostReason || 'Connection lost.');
        } else {
          if (t > this.reconnectDeadline) { this._final(this.lastLostReason || 'Connection lost.'); return; }
          if (t - this._lastDial >= REDIAL_EVERY_MS) this._redial();
        }
      }
    }
    if (this.isHost) {
      if (this.peer && !this.peer.destroyed && this.peer.disconnected && [...this.links.values()].some((L) => L.state === 'reconnecting')) { try { this.peer.reconnect(); } catch (_) {} }
      if (this.links.size && t - this._lastRosterPush > ROSTER_EVERY_MS) this._rosterChanged(); // keeps per-player pings fresh
    }
  }

  async _probePath(L) {
    const pc = L.conn && L.conn.peerConnection;
    if (!pc || !pc.getStats) return;
    try {
      const rep = await pc.getStats();
      const info = classifyStats(rep);
      if (!info) return;
      const changed = !L.path || L.path.type !== info.type;
      L.path = info;
      if (changed) { this.dispatchEvent(new CustomEvent('path', { detail: { ...info, id: L.id } })); if (this.isHost) this._rosterChanged(); }
    } catch (_) {}
  }

  _linkLost(L, reason, left = false) {
    if (this._disposed || this._state === 'closed') return;
    L.lostReason = reason;
    if (this.isHost) {
      if (left || L.kicked) { this._removeLink(L, left ? 'left' : reason); return; }
      if (L.state !== 'open') return;
      if (!this.autoReconnect) { this._removeLink(L, reason); return; }
      L.state = 'reconnecting';
      L.deadline = now() + RECONNECT_WINDOW_MS;
      const old = L.conn; L.conn = null; L.path = null;
      if (old) { try { old.close(); } catch (_) {} }
      this.dispatchEvent(new CustomEvent('peerdrop', { detail: { id: L.id, name: this._nameOf(L), reason, deadline: L.deadline, windowMs: RECONNECT_WINDOW_MS } }));
      if (this.legacy && L === this.primary) this.dispatchEvent(new CustomEvent('reconnecting', { detail: { reason, deadline: L.deadline, windowMs: RECONNECT_WINDOW_MS } }));
      if (this.peer && this.peer.destroyed && this._Peer) { try { this._makeHostPeer(this.code); } catch (e) { this._emitError(e); } }
      this._rosterChanged();
      return;
    }
    // guest: the link to the host
    this.lastLostReason = reason;
    if (L.state === 'reconnecting') return; // already handling it
    if (L.state === 'open' && this.autoReconnect && !left && !L.left) { this._beginReconnect(reason); return; }
    this._final(reason);
  }

  _beginReconnect(reason) {
    const L = this.links.get('p0');
    this._state = 'reconnecting';
    L.state = 'reconnecting';
    this.reconnectDeadline = now() + RECONNECT_WINDOW_MS;
    const old = L.conn;
    L.conn = null; L.path = null;
    if (old) { try { old.close(); } catch (_) {} }
    this.dispatchEvent(new CustomEvent('reconnecting', { detail: { reason, deadline: this.reconnectDeadline, windowMs: RECONNECT_WINDOW_MS } }));
    this._lastDial = -Infinity;
    setTimeout(() => { if (L.state === 'reconnecting') this._redial(); }, 300);
  }

  _redial() {
    const L = this.links.get('p0');
    if (this._disposed || !L || L.state !== 'reconnecting') return;
    this._lastDial = now();
    const peer = this.peer;
    try {
      if (!peer || peer.destroyed) {
        const p = new this._Peer({ config: this._config, debug: 1 });
        this.peer = p;
        p.on('open', () => { if (L.state === 'reconnecting') this._redialConn(); });
        p.on('error', (err) => { if (err?.type !== 'peer-unavailable') this._emitError(err); });
        p.on('disconnected', () => { if (!this._disposed && !p.destroyed) setTimeout(() => { try { if (!p.destroyed && p.disconnected) p.reconnect(); } catch (_) {} }, 500); });
        return;
      }
      if (peer.disconnected) { peer.reconnect(); return; } // the redial happens on the next tick once the broker is back
      this._redialConn();
    } catch (e) { this._emitError(e); }
  }

  _redialConn() {
    const L = this.links.get('p0');
    const conn = this._dial();
    conn.on('open', () => {
      if (conn !== this._pendingConn || L.state !== 'reconnecting') { try { conn.close(); } catch (_) {} return; }
      this._pendingConn = null;
      L.conn = conn;
      this._attach(L, conn);
      this._guestOpen(true);
    });
    conn.on('data', (m) => { if (conn === this._pendingConn && m && m.type === 'kicked') { L.left = true; this._final('The host removed you from the room.'); } });
    conn.on('error', () => { if (conn === this._pendingConn) this._pendingConn = null; });
    conn.on('close', () => { if (conn === this._pendingConn) this._pendingConn = null; });
  }

  _final(reason) {
    if (this._state === 'closed') return;
    this._state = 'closed';
    this._stopTimer();
    for (const L of this.links.values()) { L.state = 'gone'; try { L.conn && L.conn.close(); } catch (_) {} }
    this.dispatchEvent(new CustomEvent('disconnected', { detail: { reason } }));
  }

  _emitError(err) {
    const error = err instanceof Error ? err : new Error(String(err?.message || err));
    this.dispatchEvent(new CustomEvent('error', { detail: { error, message: error.message, type: err?.type } }));
  }

  _destroyPeer() {
    try { this._pendingConn && this._pendingConn.close(); } catch (_) {}
    for (const L of this.links.values()) { try { L.conn && L.conn.close(); } catch (_) {} L.conn = null; }
    try { this.peer && !this.peer.destroyed && this.peer.destroy(); } catch (_) {}
    this._pendingConn = null;
    this.peer = null;
  }
}

function idNum(id) { const n = parseInt(String(id).slice(1), 10); return Number.isFinite(n) ? n : 99; }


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

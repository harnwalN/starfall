// STARFALL — small online-play UI widgets shared by the starfighter and ground modes:
//   NetGraph (F3), ChatBox (Enter to type in-match, messages shown as toasts), ReconnectBanner,
//   IceSettingsPanel (TURN / ICE settings, persisted by Net.saveIceSettings).
// All user-provided text is rendered with textContent — never innerHTML.
import { Net } from './net.js';
import { sanitizeChat, CHAT_MAX } from './netsync.js';

const STYLE = `
.nu-graph { position: fixed; right: 8px; top: 8px; z-index: 40; pointer-events: none; font: 11px/1.45 ui-monospace, Menlo, monospace;
  color: #cfe9d8; background: rgba(4,8,10,.72); border: 1px solid rgba(95,232,255,.25); padding: 6px 9px; min-width: 210px; white-space: pre; }
.nu-graph b { color: #5fe8ff; font-weight: 600; }
.nu-graph canvas { display: block; margin-top: 4px; }
.nu-toasts { position: fixed; left: 12px; bottom: 64px; z-index: 39; display: flex; flex-direction: column; gap: 4px; pointer-events: none; max-width: min(520px, 80vw); }
.nu-toast { font: 13px ui-monospace, Menlo, monospace; color: #fff3dc; background: rgba(8,10,14,.72); border-left: 2px solid #ffb347; padding: 4px 9px;
  animation: nuFade 8s ease-out forwards; overflow-wrap: anywhere; }
.nu-toast.me { border-left-color: #5fe8ff; }
.nu-toast.sys { border-left-color: #8a8478; color: #b5ad9e; }
.nu-toast .who { color: #ffb347; margin-right: 6px; }
.nu-toast.me .who { color: #5fe8ff; }
@keyframes nuFade { 0% { opacity: 0; transform: translateY(6px); } 4% { opacity: 1; transform: none; } 85% { opacity: 1; } 100% { opacity: 0; } }
.nu-chatin { position: fixed; left: 12px; bottom: 26px; z-index: 41; width: min(520px, 80vw); font: 14px ui-monospace, Menlo, monospace; padding: 6px 9px;
  background: rgba(8,10,14,.92); color: #fff3dc; border: 1px solid #ffb347; outline: none; }
.nu-recon { position: fixed; left: 50%; top: 14%; transform: translateX(-50%); z-index: 45; pointer-events: none; text-align: center;
  font: 700 22px ui-monospace, Menlo, monospace; letter-spacing: .3em; color: #ffb347; background: rgba(0,0,0,.66); padding: 12px 26px; border: 1px solid #3a3426; }
.nu-recon small { display: block; font-size: 12px; letter-spacing: .12em; color: #b5ad9e; font-weight: 400; margin-top: 6px; }
.nu-recon .pulse { animation: nuPulse 1.2s ease-in-out infinite; } @keyframes nuPulse { 50% { opacity: .4; } }
.nu-ice { position: fixed; inset: 0; z-index: 60; display: flex; align-items: center; justify-content: center; background: rgba(0,0,0,.72); }
.nu-ice .panel { width: min(640px, 94vw); text-align: left; }
.nu-ice label { display: block; font-size: 11px; color: #8a8478; letter-spacing: .12em; margin: 10px 0 4px; }
.nu-ice input[type=text], .nu-ice input[type=password], .nu-ice textarea { width: 100%; box-sizing: border-box; font: 13px ui-monospace, Menlo, monospace;
  background: #0b0a08; color: #fff3dc; border: 1px solid #3a3426; padding: 7px 9px; letter-spacing: .02em; }
.nu-ice textarea { height: 86px; resize: vertical; }
.nu-ice .note { font-size: 11px; color: #9a9384; line-height: 1.5; margin-top: 8px; }
.nu-ice .res { font-size: 12px; margin-top: 10px; min-height: 18px; white-space: pre-wrap; }
.nu-ice .res.ok { color: #8dffb0; } .nu-ice .res.bad { color: #ff4a3d; }
.nu-ice .btns { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 14px; }
`;
let styled = false;
function ensureStyle() {
  if (styled || typeof document === 'undefined') return;
  styled = true;
  const st = document.createElement('style');
  st.textContent = STYLE;
  document.head.appendChild(st);
}
const kb = (n) => (n >= 10240 ? (n / 1024).toFixed(0) + ' KB/s' : n >= 1024 ? (n / 1024).toFixed(1) + ' KB/s' : n + ' B/s');

// ============================================================================ NetGraph
export class NetGraph {
  constructor() {
    ensureStyle();
    this.el = document.createElement('div');
    this.el.className = 'nu-graph';
    this.el.style.display = 'none';
    this.text = document.createElement('div');
    this.canvas = document.createElement('canvas');
    this.canvas.width = 210; this.canvas.height = 34;
    this.el.append(this.text, this.canvas);
    document.body.appendChild(this.el);
    this.source = null; // () => stats object | null
    this.pings = [];
    let on = false;
    try { on = localStorage.getItem('starfall-netgraph') === '1'; } catch (_) {}
    this.visible = false;
    if (on) this.setVisible(true);
    addEventListener('keydown', (e) => {
      if (e.code !== 'F3') return;
      e.preventDefault();
      this.setVisible(!this.visible);
      try { localStorage.setItem('starfall-netgraph', this.visible ? '1' : '0'); } catch (_) {}
    });
    this._timer = setInterval(() => this.refresh(), 250);
  }
  setVisible(v) { this.visible = !!v; this.el.style.display = this.visible ? '' : 'none'; if (v) this.refresh(); }
  refresh() {
    if (!this.visible) return;
    const s = this.source ? this.source() : null;
    if (!s) { this.text.textContent = 'NET  offline\n(F3 hides)'; return; }
    const lines = [];
    lines.push(`PING   ${s.ping} ms  ±${s.rttVar}   ${s.path || '…'}${s.pathDetail ? ` (${s.pathDetail.local}/${s.pathDetail.remote}${s.pathDetail.proto ? ' ' + s.pathDetail.proto : ''})` : ''}`);
    lines.push(`JITTER ${s.jitter} ms   CLOCK ${s.synced ? (s.offset >= 0 ? '+' : '') + s.offset + ' ms' : 'syncing'}`);
    lines.push(`IN     ${s.inPps} pkt/s  ${kb(s.inBps)}`);
    lines.push(`OUT    ${s.outPps} pkt/s  ${kb(s.outBps)}`);
    lines.push(`INTERP ${s.delay} ms${s.snapDelay != null ? `   SNAP ${s.snapDelay} ms` : ''}`);
    if (s.players > 2) lines.push(`ROOM   ${s.players}/${s.max} players · ${s.stateHz} Hz state${s.isHost ? ` · relayed ${s.relayed}${s.relayDropped ? ' (capped ' + s.relayDropped + ')' : ''}` : ''}`);
    if (s.peerLines) for (const l of s.peerLines) lines.push('  ' + l);
    if (s.extra) lines.push(s.extra);
    if (s.state && s.state !== 'open') lines.push(`LINK   ${s.state.toUpperCase()}`);
    this.text.textContent = lines.join('\n');
    // ping sparkline
    this.pings.push(s.ping); if (this.pings.length > 60) this.pings.shift();
    const c = this.canvas.getContext('2d'), W = c.canvas.width, H = c.canvas.height;
    c.clearRect(0, 0, W, H);
    const max = Math.max(80, ...this.pings);
    c.strokeStyle = '#5fe8ff'; c.lineWidth = 1; c.beginPath();
    this.pings.forEach((p, i) => { const x = (i / 59) * (W - 1), y = H - 1 - (p / max) * (H - 2); i ? c.lineTo(x, y) : c.moveTo(x, y); });
    c.stroke();
  }
}

// ============================================================================ ChatBox
export class ChatBox {
  constructor() {
    ensureStyle();
    this.toasts = document.createElement('div');
    this.toasts.className = 'nu-toasts';
    this.input = document.createElement('input');
    this.input.className = 'nu-chatin';
    this.input.maxLength = CHAT_MAX;
    this.input.placeholder = 'Say something — Enter to send, Esc to cancel';
    this.input.spellcheck = false;
    this.input.autocomplete = 'off';
    this.input.style.display = 'none';
    document.body.append(this.toasts, this.input);
    this.enabled = false;     // in-match chat (Enter) active
    this.isOpen = false;
    this.onSend = null;       // (text) => void
    this.onOpenChange = null; // (open) => void
    this._relock = null;
    // capture phase so the game's own key handlers never see the Enter / typing
    addEventListener('keydown', (e) => {
      if (this.isOpen) {
        if (e.target !== this.input) return;
        if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); this.submit(); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.close(); }
        else e.stopPropagation();
        return;
      }
      if (!this.enabled || e.key !== 'Enter' || e.repeat) return;
      const tg = e.target;
      if (tg && (tg.tagName === 'INPUT' || tg.tagName === 'TEXTAREA' || tg.tagName === 'BUTTON')) return;
      e.preventDefault(); e.stopPropagation();
      this.open();
    }, true);
  }
  setEnabled(v) { this.enabled = !!v; if (!v) this.close(); }
  open() {
    if (this.isOpen) return;
    this.isOpen = true;
    this._relock = document.pointerLockElement || null;
    this.input.value = '';
    this.input.style.display = '';
    this.input.focus();
    if (this.onOpenChange) this.onOpenChange(true);
  }
  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.input.blur();
    this.input.style.display = 'none';
    if (this.onOpenChange) this.onOpenChange(false);
  }
  submit() {
    const text = sanitizeChat(this.input.value);
    this.close();
    if (text && this.onSend) this.onSend(text);
  }
  /** Show a chat line as a toast. kind: 'me' | 'them' | 'sys'. */
  toast(who, text, kind = 'them') {
    const el = document.createElement('div');
    el.className = 'nu-toast' + (kind === 'me' ? ' me' : kind === 'sys' ? ' sys' : '');
    if (who) { const w = document.createElement('span'); w.className = 'who'; w.textContent = who; el.appendChild(w); }
    el.appendChild(document.createTextNode(sanitizeChat(text)));
    this.toasts.appendChild(el);
    while (this.toasts.children.length > 6) this.toasts.firstChild.remove();
    setTimeout(() => el.remove(), 8200);
  }
}

// ============================================================================ ReconnectBanner
export class ReconnectBanner {
  constructor() {
    ensureStyle();
    this.el = document.createElement('div');
    this.el.className = 'nu-recon';
    this.el.style.display = 'none';
    this.title = document.createElement('div'); this.title.className = 'pulse'; this.title.textContent = 'RECONNECTING…';
    this.sub = document.createElement('small');
    this.el.append(this.title, this.sub);
    document.body.appendChild(this.el);
    this._timer = null;
    this.visible = false;
  }
  show(deadline, who = 'RIVAL') {
    this.visible = true;
    this.el.style.display = '';
    clearInterval(this._timer);
    const tick = () => {
      const left = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
      this.sub.textContent = `LINK TO ${String(who).toUpperCase()} LOST — RETRYING (${left} s)`;
    };
    tick();
    this._timer = setInterval(tick, 250);
  }
  flash(text) {
    this.visible = true;
    clearInterval(this._timer);
    this.el.style.display = '';
    this.title.textContent = text; this.sub.textContent = '';
    setTimeout(() => { this.hide(); this.title.textContent = 'RECONNECTING…'; }, 1600);
  }
  hide() { this.visible = false; clearInterval(this._timer); this.el.style.display = 'none'; }
}

// ============================================================================ IceSettingsPanel
/** Gather candidates with a config for a few seconds -> {host, srflx, relay, error}. Proves a TURN server answers. */
export async function testIce(config, ms = 6000) {
  if (typeof RTCPeerConnection === 'undefined') return { error: 'WebRTC not available' };
  const pc = new RTCPeerConnection(config);
  const counts = { host: 0, srflx: 0, prflx: 0, relay: 0 };
  let error = null;
  try {
    pc.createDataChannel('probe');
    pc.addEventListener('icecandidateerror', (e) => { if (/^turns?:/i.test(e.url || '')) error = `${e.url}: ${e.errorText || e.errorCode}`; });
    const done = new Promise((res) => {
      pc.addEventListener('icecandidate', (e) => {
        if (!e.candidate) { res(); return; }
        const m = / typ (\w+)/.exec(e.candidate.candidate || '');
        if (m && counts[m[1]] !== undefined) counts[m[1]]++;
      });
      setTimeout(res, ms);
    });
    await pc.setLocalDescription(await pc.createOffer());
    await done;
  } catch (e) { error = e.message || String(e); }
  try { pc.close(); } catch (_) {}
  return { ...counts, error };
}

export class IceSettingsPanel {
  constructor({ onSaved } = {}) {
    ensureStyle();
    this.onSaved = onSaved || null;
    const root = this.el = document.createElement('div');
    root.className = 'nu-ice';
    root.style.display = 'none';
    root.innerHTML = `<div class="panel">
      <h2 style="margin-top:0">ONLINE SETTINGS <small>connection relay (TURN) — saved in this browser</small></h2>
      <div class="row" data-k="mode"></div>
      <div data-box="custom">
        <label>TURN SERVER URL(S) — comma separated, e.g. turn:relay.example.net:3478, turns:relay.example.net:443?transport=tcp</label>
        <input type="text" data-f="urls" spellcheck="false" autocomplete="off">
        <div style="display:flex;gap:8px"><div style="flex:1"><label>USERNAME</label><input type="text" data-f="username" spellcheck="false" autocomplete="off"></div>
        <div style="flex:1"><label>CREDENTIAL</label><input type="password" data-f="credential" autocomplete="off"></div></div>
        <label>…OR PASTE AN iceServers JSON BLOB (overrides the fields above)</label>
        <textarea data-f="json" spellcheck="false" placeholder='[{"urls":"turn:relay.example.net:3478","username":"…","credential":"…"}]'></textarea>
      </div>
      <div data-box="url">
        <label>CREDENTIALS URL — must return JSON: an iceServers array or {"iceServers":[…]} (Metered / Cloudflare-style endpoints)</label>
        <input type="text" data-f="fetchUrl" spellcheck="false" autocomplete="off" placeholder="https://…/turn-credentials">
      </div>
      <label style="display:flex;gap:8px;align-items:center;cursor:pointer"><input type="checkbox" data-f="forceRelay"> RELAY ONLY (force TURN — for testing a relay)</label>
      <div class="note">By default STARFALL connects players directly (Google STUN). That fails when one side is behind a strict NAT / firewall
        (some mobile hotspots, campus and office networks). A TURN relay forwards the game traffic instead — either of you adding one is usually enough.
        Free / trial TURN services and self-hosted coturn both work. Credentials stay in this browser.</div>
      <div class="res" data-r></div>
      <div class="btns"><button class="sm" data-a="test">TEST</button><button class="sm" data-a="save">SAVE</button><button class="sm" data-a="reset">RESET TO DEFAULT</button><button class="sm" data-a="close">CLOSE</button></div>
    </div>`;
    document.body.appendChild(root);
    this.res = root.querySelector('[data-r]');
    const modes = [['default', 'DEFAULT · STUN ONLY'], ['custom', 'CUSTOM TURN'], ['url', 'FETCH FROM URL']];
    const mbox = root.querySelector('[data-k="mode"]');
    for (const [k, label] of modes) {
      const o = document.createElement('div'); o.className = 'opt'; o.dataset.mode = k; o.textContent = label;
      o.onclick = () => { this.mode = k; this._sync(); };
      mbox.appendChild(o);
    }
    root.addEventListener('click', (e) => {
      const b = e.target.closest && e.target.closest('[data-a]');
      if (!b) return;
      const a = b.dataset.a;
      if (a === 'close') this.close();
      else if (a === 'save') this.save();
      else if (a === 'reset') { this.load({ mode: 'default' }); this.save(); }
      else if (a === 'test') this.test();
    });
    root.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') this.close(); });
  }
  get isOpen() { return this.el.style.display !== 'none'; }
  _f(n) { return this.el.querySelector(`[data-f="${n}"]`); }
  load(s = Net.loadIceSettings()) {
    this.mode = s.mode || 'default';
    for (const n of ['urls', 'username', 'credential', 'json', 'fetchUrl']) this._f(n).value = s[n] || '';
    this._f('forceRelay').checked = !!s.forceRelay;
    this._sync();
  }
  _sync() {
    this.el.querySelectorAll('[data-mode]').forEach((o) => o.classList.toggle('sel', o.dataset.mode === this.mode));
    this.el.querySelector('[data-box="custom"]').style.display = this.mode === 'custom' ? '' : 'none';
    this.el.querySelector('[data-box="url"]').style.display = this.mode === 'url' ? '' : 'none';
  }
  _collect() {
    const s = { mode: this.mode, forceRelay: this._f('forceRelay').checked };
    for (const n of ['urls', 'username', 'credential', 'json', 'fetchUrl']) s[n] = this._f(n).value.trim();
    return s;
  }
  _say(text, ok) { this.res.textContent = text; this.res.className = 'res' + (ok === true ? ' ok' : ok === false ? ' bad' : ''); }
  open() { this.load(); this._say(''); this.el.style.display = ''; }
  close() { this.el.style.display = 'none'; }
  async save() {
    const s = this._collect();
    if (s.mode === 'custom') {
      try { await Net.resolveIce(s); } catch (e) { this._say(e.message, false); return; }
    }
    if (s.mode === 'url' && !/^https?:\/\//i.test(s.fetchUrl)) { this._say('Enter an http(s) URL.', false); return; }
    const saved = Net.saveIceSettings(s);
    this._say(`Saved — ${Net.iceLabel(saved)}.`, true);
    if (this.onSaved) this.onSaved(saved);
  }
  async test() {
    const s = this._collect();
    this._say('Testing…');
    let info;
    try { info = await Net.resolveIce(s); } catch (e) { this._say(e.message, false); return; }
    const r = await testIce(info.config);
    if (r.error && !r.relay) { this._say(`${info.label}\nRelay test failed: ${r.error}`, false); return; }
    const hasTurn = info.mode === 'TURN';
    const ok = hasTurn ? r.relay > 0 : (r.srflx > 0 || r.host > 0);
    this._say(`${info.label}\nCandidates — host ${r.host} · public (srflx) ${r.srflx} · relay ${r.relay}` +
      (hasTurn ? (r.relay ? '\nTURN relay answered ✓' : '\nNo relay candidate — check the URL / username / credential.') : ''), ok);
  }
}

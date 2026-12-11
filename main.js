// STARFALL — game bootstrap, menus, solo waves and online head-to-head.
import * as THREE from 'three';
import { SHIPS, MAPS, ShipModel } from './ships.js';
import { SpaceWorld } from './spaceworld.js';
import { Combat } from './combat.js';
import { Net, RemoteShip } from './net.js';
import { NetGraph, ChatBox, ReconnectBanner, IceSettingsPanel } from './netui.js';
import { makeInviteLink, parseInvite, sanitizeChat, sanitizeName, validateHit, PoseHistory, balanceTeams } from './netsync.js';
import { HUD } from './hud.js';
import { Audio } from './audio.js';
import { Turret } from './turret.js';
import { SeveranceCampaign } from './severance.js';
import { AceGauntlet } from './gauntlet.js';

const audio = new Audio();
addEventListener('pointerdown', () => { if (!paused) audio.init(); });

const $ = (id) => document.getElementById(id);
const SHIP_ORDER = ['LANCER', 'KESTREL', 'WARDEN', 'TALON', 'BRUTE', 'WRAITH'];
const MAP_ORDER = ['space', 'planet'];
const SKEY = 'starfall-settings';

// ---------- settings ----------
function loadSaved() {
  try { return JSON.parse(sessionStorage.getItem(SKEY) || 'null'); } catch (_) { return null; }
}
let storedName = null;
try { storedName = localStorage.getItem('starfall-name'); } catch (_) {}
const settings = Object.assign({
  mode: 'solo', map: 'space', ship: 'LANCER', difficulty: 'normal', count: 2, gunner: 'PLAYER', killsToWin: 5,
  assist: 'LOW', mission: 'free', game: 'starfighter', gclass: 'TROOPER', gmatch: 'coop', gmode: 'conquest', gload: {}, darena: 'sunspire', drounds: 3, dmode: 'duel', dfrags: 10,
  name: storedName || 'PILOT-' + Math.floor(100 + Math.random() * 900),
}, loadSaved() || {});
if (!SHIPS[settings.ship]) settings.ship = 'LANCER';
if (!MAPS[settings.map]) settings.map = 'space';
function saveSettings() {
  try { sessionStorage.setItem(SKEY, JSON.stringify(settings)); } catch (_) {}
  try { localStorage.setItem('starfall-name', settings.name); } catch (_) {}
}

// ---------- menu ----------
function statBars(s, max) {
  const rows = [
    ['SPEED', s.maxSpeed / max.maxSpeed, ''],
    ['AGILITY', (s.rollRate + s.pitchRate) / max.turn, ''],
    ['SHIELDS', s.shieldMax / max.shieldMax, 'c'],
    ['FIREPOWER', (s.laserDamage * s.laserRate) / max.fire, ''],
  ];
  return rows.map(([n, f, cls]) => `<div class="stat"><span>${n}</span><div class="b"><i class="${cls}" style="width:${Math.round(Math.max(0.06, Math.min(1, f)) * 100)}%"></i></div></div>`).join('');
}

function makeOpts(id, field, list, onPick) {
  const box = $(id);
  box.replaceChildren();
  for (const [val, label] of list) {
    const el = document.createElement('div');
    el.className = 'opt' + (settings[field] === val ? ' sel' : '') + (id === 'mode' ? ' big' : '');
    el.textContent = label;
    el.onclick = () => {
      settings[field] = val; audio.init(); audio.ui();
      box.querySelectorAll('.opt').forEach(o => o.classList.remove('sel')); el.classList.add('sel');
      if (onPick) onPick(val);
    };
    box.appendChild(el);
  }
}

function refreshMenu() {
  const online = settings.mode === 'online';
  const duel = settings.game === 'duel';
  const ground = settings.game === 'ground' || duel; // duel: hide the starfighter boxes like ground does
  $('soloBox').classList.toggle('hidden', online);
  $('onlineBox').classList.toggle('hidden', !online);
  $('gunnerBox').classList.toggle('hidden', ground || !(SHIPS[settings.ship] && SHIPS[settings.ship].hasTurret));
  $('mapNote').textContent = online ? 'host picks — the guest flies the host’s battlefield' : '';
  for (const id of ['sfShipBox', 'mapBox', 'assistBox', 'countBox', 'ktw', 'sfKeys', 'missionBox']) $(id).classList.toggle('hidden', ground);
  const sev = !ground && !online && settings.mission !== 'free';
  if (sev) $('mapNote').textContent = (settings.mission === 'gauntlet' ? 'ACE GAUNTLET' : 'CAMPAIGN: SEVERANCE') + ' is fought in deep space';
  for (const id of ['groundBox', 'gmatch', 'groundKeys']) $(id).classList.toggle('hidden', !ground || duel);
  for (const id of ['duelBox', 'duelKeys']) { const el = $(id); if (el) el.classList.toggle('hidden', !duel); }
  if (duel) { $('countBox').classList.add('hidden'); $('missionBox').classList.add('hidden'); }
  $('menuSub').textContent = duel ? 'VANGUARD ACCORD vs HOLLOW THRONE — SKYFALL DUEL' : ground ? 'VANGUARD ACCORD vs HOLLOW THRONE — GROUND ASSAULT' : 'VANGUARD ACCORD vs HOLLOW THRONE — STARFIGHTER COMBAT';
  $('hostHead').innerHTML = duel ? 'HOST A SKYFALL ROOM <small>up to 4 pilots — 1v1 rounds, brawl or 2v2: pick the mode in the lobby</small>' : ground ? 'HOST A BATTLE <small>you pick co-op or versus</small>' : 'HOST A DUEL <small>you pick the battlefield &amp; kill limit</small>';
  $('joinHead').textContent = duel ? 'JOIN A SKYFALL ROOM' : ground ? 'JOIN A BATTLE' : 'JOIN A DUEL';
  $('start').textContent = duel ? 'FIGHT' : ground ? 'DEPLOY' : 'LAUNCH';
}

function buildModeOpts() {
  const ground = settings.game === 'ground';
  makeOpts('mode', 'mode', settings.game === 'duel'
    ? [['solo', 'SOLO · VS BOT'], ['online', 'ONLINE · 2–4 PILOTS']]
    : ground
    ? [['solo', 'SOLO · YOU + AI SQUAD'], ['online', 'ONLINE · 2 PLAYERS']]
    : [['solo', 'SOLO · AI WAVES'], ['online', 'ONLINE · HEAD-TO-HEAD']], refreshMenu);
}

// ground-assault class cards (filled with live stats from soldier.js when it loads)
const GCLASS_ORDER = ['TROOPER', 'HEAVY', 'SCOUT'];
const GCLASS_FALLBACK = {
  TROOPER: { name: 'TROOPER', role: 'BALANCED · AUTO BLASTER RIFLE', description: 'Steady all-rounder. Reliable automatic rifle for any range.' },
  HEAVY: { name: 'HEAVY', role: 'TOUGH · ROTARY REPEATER', description: 'Slow and armored. The repeater spins up into a wall of bolts — mind the heat.' },
  SCOUT: { name: 'SCOUT', role: 'FAST · MARKSMAN RIFLE', description: 'Light and quick. Semi-auto rifle with a zoom scope and big headshot damage.' },
};
function buildClassCards(CLASSES) {
  const box = $('gclasses');
  box.replaceChildren();
  const specs = CLASSES ? GCLASS_ORDER.map(k => CLASSES[k]).filter(Boolean) : [];
  const max = specs.length ? {
    hp: Math.max(...specs.map(c => c.hp)), sp: Math.max(...specs.map(c => c.sprintSpeed || c.walkSpeed)),
    dps: Math.max(...specs.map(c => c.weapon.damage * c.weapon.rate)), rng: Math.max(...specs.map(c => c.weapon.range)),
  } : null;
  for (const key of GCLASS_ORDER) {
    const fb = GCLASS_FALLBACK[key], c = CLASSES && CLASSES[key];
    const el = document.createElement('div');
    el.className = 'ship' + (settings.gclass === key ? ' sel' : '');
    let bars = '';
    if (c && max) {
      const rows = [['ARMOR', c.hp / max.hp, 'c'], ['SPEED', (c.sprintSpeed || c.walkSpeed) / max.sp, ''],
        ['FIREPOWER', (c.weapon.damage * c.weapon.rate) / max.dps, ''], ['RANGE', c.weapon.range / max.rng, '']];
      bars = rows.map(([n, f, cls]) => `<div class="stat"><span>${n}</span><div class="b"><i class="${cls}" style="width:${Math.round(Math.max(0.06, Math.min(1, f)) * 100)}%"></i></div></div>`).join('');
    }
    el.innerHTML = `<div class="n">${(c && c.name) || fb.name}</div><div class="m">${fb.role}${c && c.weapon ? ' · ' + String(c.weapon.name).toUpperCase() : ''}</div>${bars}<div class="d">${(c && c.description) || fb.description}</div>`;
    el.onclick = () => {
      settings.gclass = key; audio.init(); audio.ui();
      box.querySelectorAll('.ship').forEach(j => j.classList.remove('sel')); el.classList.add('sel');
      buildLoadoutCards();
    };
    box.appendChild(el);
  }
  buildLoadoutCards();
}
// ground-assault loadout picker (primary + sidearm for the selected class)
let WMOD = null;
import('./weapons.js').then(m => { WMOD = m; buildLoadoutCards(); }).catch(() => {});
function buildLoadoutCards() {
  const box = $('gload');
  if (!box || !WMOD) return;
  const cls = settings.gclass, L = WMOD.LOADOUTS[cls];
  if (!L) { box.replaceChildren(); return; }
  if (!settings.gload || typeof settings.gload !== 'object') settings.gload = {};
  const lo = settings.gload[cls] = WMOD.sanitizeLoadout(cls, settings.gload[cls]);
  const mk = (key, side) => {
    const w = WMOD.WEAPONS[key];
    const el = document.createElement('div');
    el.className = 'opt' + ((side ? lo.sidearm : lo.primary) === key ? ' sel' : '');
    el.style.fontSize = '11px';
    el.innerHTML = `${w.short} <span style="color:var(--dim);font-size:10px">${WMOD.SIGHTS[w.sight].name} · ${w.ammo === 'heat' ? 'HEAT' : w.mag + ' CELLS'}</span>`;
    el.title = w.name + ' — ' + (w.desc || '');
    el.onclick = () => { if (side) lo.sidearm = key; else lo.primary = key; audio.init(); audio.ui(); buildLoadoutCards(); };
    return el;
  };
  const row1 = document.createElement('div'); row1.className = 'row'; row1.append(...L.primaries.map(k => mk(k, false)));
  const row2 = document.createElement('div'); row2.className = 'row'; row2.append(...L.sidearms.map(k => mk(k, true)));
  box.replaceChildren(row1, row2);
}

function buildMenu() {
  makeOpts('gameSel', 'game', [['starfighter', 'STARFIGHTER'], ['ground', 'GROUND ASSAULT'], ['duel', 'SKYFALL DUEL']], () => { buildModeOpts(); refreshMenu(); });
  if (!['sunspire', 'halo'].includes(settings.darena)) settings.darena = 'sunspire';
  if (![3, 5, 7].includes(settings.drounds)) settings.drounds = 3;
  if ($('darena')) makeOpts('darena', 'darena', [['sunspire', 'SUNSPIRE · SUNSET SPIRE'], ['halo', 'TWIN HALO · DUSK RINGS']]);
  if ($('drounds')) makeOpts('drounds', 'drounds', [[3, 'FIRST TO 3'], [5, 'FIRST TO 5'], [7, 'FIRST TO 7']]);
  $('gameSel').querySelectorAll('.opt').forEach(o => o.classList.add('big'));
  buildModeOpts();
  if (!GCLASS_ORDER.includes(settings.gclass)) settings.gclass = 'TROOPER';
  buildClassCards(null);
  import('./soldier.js').then(m => buildClassCards(m.CLASSES)).catch(() => {});

  const keys = SHIP_ORDER.filter(k => SHIPS[k]);
  const specs = keys.map(k => SHIPS[k]);
  const max = {
    maxSpeed: Math.max(...specs.map(s => s.maxSpeed)),
    turn: Math.max(...specs.map(s => s.rollRate + s.pitchRate)),
    shieldMax: Math.max(...specs.map(s => s.shieldMax)),
    fire: Math.max(...specs.map(s => s.laserDamage * s.laserRate)),
  };
  const shipsEl = $('ships');
  for (const key of keys) {
    const s = SHIPS[key];
    const el = document.createElement('div');
    el.className = 'ship' + (key === settings.ship ? ' sel' : '');
    const fac = s.faction === 'throne' ? 'HOLLOW THRONE' : 'VANGUARD ACCORD';
    el.innerHTML = `<span class="fac ${s.faction}">${fac}</span><div class="n">${s.name || key}</div>
      <div class="m">${(s.role || '').toUpperCase()}${s.hasTurret ? ' · 2-SEAT TURRET' : ''}</div>
      ${statBars(s, max)}<div class="d">${s.description || ''}</div>`;
    el.onclick = () => {
      settings.ship = key; audio.init(); audio.ui();
      shipsEl.querySelectorAll('.ship').forEach(j => j.classList.remove('sel')); el.classList.add('sel');
      refreshMenu();
    };
    shipsEl.appendChild(el);
  }
  const mapsEl = $('maps');
  for (const key of MAP_ORDER.filter(k => MAPS[k])) {
    const m = MAPS[key];
    const el = document.createElement('div');
    el.className = `map ${key}` + (key === settings.map ? ' sel' : '');
    el.innerHTML = `<div class="n">${(m.name || key).toUpperCase()}</div><div class="d">${m.description || ''}</div>`;
    el.onclick = () => {
      settings.map = key; audio.init(); audio.ui();
      mapsEl.querySelectorAll('.map').forEach(j => j.classList.remove('sel')); el.classList.add('sel');
    };
    mapsEl.appendChild(el);
  }
  if (!['free', 'severance', 'gauntlet'].includes(settings.mission)) settings.mission = 'free';
  makeOpts('mission', 'mission', [['free', 'FREE BATTLE'], ['severance', 'CAMPAIGN: SEVERANCE'], ['gauntlet', 'ACE GAUNTLET']], refreshMenu);
  makeOpts('diff', 'difficulty', [['easy', 'ROOKIE'], ['normal', 'VETERAN'], ['ace', 'ACE']]);
  makeOpts('count', 'count', [[1, '1'], [2, '2'], [3, '3'], [4, '4']]);
  makeOpts('gunner', 'gunner', [['PLAYER', 'YOU / 2ND PLAYER (MOUSE)'], ['AI', 'AI CREW'], ['OFF', 'NO GUNNER']]);
  makeOpts('assist', 'assist', [['HIGH', 'HIGH (8°)'], ['LOW', 'LOW (4°)'], ['OFF', 'OFF']]);
  makeOpts('ktw', 'killsToWin', [[5, 'FIRST TO 5'], [10, 'FIRST TO 10'], [15, 'FIRST TO 15']]);
  makeOpts('gmatch', 'gmatch', [['coop', 'CO-OP · BOTH ACCORD vs AI'], ['versus', 'VERSUS · YOU vs RIVAL (+ AI SQUADS)']]);
  makeOpts('gmode', 'gmode', [['conquest', 'CONQUEST · HOLD THE POINTS'], ['siege', 'SIEGE · ACCORD ATTACKS A→B→C→D+E']]);
  $('nameIn').value = settings.name;
  $('nameIn').oninput = () => { settings.name = sanitizeName($('nameIn').value, 'PILOT'); };
  $('codeIn').addEventListener('keydown', (e) => { if (e.key === 'Enter') joinGame(); });
  $('start').onclick = () => {
    saveSettings();
    if (settings.game === 'ground') launchGround({ online: false });
    else if (settings.game === 'duel') launchDuel({ online: false });
    else startGame({ online: false });
  };
  $('hostBtn').onclick = hostGame;
  $('joinBtn').onclick = joinGame;
  $('lobbyCancel').onclick = cancelLobby;
  $('copyBtn').onclick = copyCode;
  $('inviteBtn').onclick = copyInvite;
  $('iceBtn').onclick = () => icePanel.open();
  $('lobbyIceBtn').onclick = () => icePanel.open();
  $('lbReady').onclick = toggleReady;
  $('lbStart').onclick = hostStart;
  $('lbChatIn').addEventListener('keydown', (e) => { if (e.key === 'Enter') { if (sendChat($('lbChatIn').value)) $('lbChatIn').value = ''; } });
  $('leaveMatchBtn').onclick = () => { if (online && net) net.send('left', {}); setPaused(false); returnToLobby('You left the match.'); };
  refreshIceLabel();
  $('again').onclick = restart;
  $('resumeBtn').onclick = () => setPaused(false);
  $('changeBtn').onclick = changeShip;
  $('changeBtn2').onclick = changeShip;
  $('restartBtn').onclick = restart;
  $('rematchBtn').onclick = () => returnToLobby();
  $('leaveBtn').onclick = backToMenu;
  $('disconBtn').onclick = backToMenu;
  refreshMenu();
}

function setPaused(v) {
  paused = v;
  $('pauseNote').classList.toggle('hidden', !paused);
  $('pauseOnline').classList.toggle('hidden', !online);
  $('restartBtn').classList.toggle('hidden', !!online);
  $('changeBtn').classList.toggle('hidden', !!online);
  $('leaveMatchBtn').classList.toggle('hidden', !online);
  keys.clear();
  if (paused) { document.body.style.cursor = ''; if (document.pointerLockElement) document.exitPointerLock(); }
  if (audio.ctx && !online) paused ? audio.ctx.suspend() : audio.ctx.resume();
}

function disposeMission() { if (mission) { try { mission.dispose(); } catch (e) { console.warn(e); } mission = null; } }
function changeShip() {
  disposeMission();
  saveSettings();
  try { sessionStorage.removeItem('starfall-autostart'); } catch (_) {}
  if (net) net.dispose();
  location.reload();
}

function restart() {
  if (online) return;
  disposeMission();
  saveSettings();
  try { sessionStorage.setItem('starfall-autostart', '1'); } catch (_) {}
  location.reload();
}

// ---------- online: lobby, invite links, reconnect, chat ----------
const netGraph = new NetGraph();
const chat = new ChatBox();
const recon = new ReconnectBanner();
const icePanel = new IceSettingsPanel({ onSaved: () => refreshIceLabel() });
function refreshIceLabel() { const el = $('iceLabel'); if (el) el.textContent = Net.iceLabel(); }

// room size per game (host + guests). Skyfall Duel rooms hold 4 (1v1 rounds / brawl / 2v2); the starfighter and
// ground modes are still head-to-head / 2-player co-op online.
const MAX_PLAYERS = { duel: 4, ground: 2, starfighter: 2 };
const DMODES = [['duel', '1v1 ROUNDS'], ['brawl', 'BRAWL · FREE-FOR-ALL'], ['team', '2v2 TEAM ROUNDS']];
const FORCE_START_S = 10;

let net = null, lobbyCancelled = false;
// lobby = { isHost, code, settings (host's match settings), me:{ready, team}, players: Map(id -> {name,ship,cls,load,ready,inLobby,team}),
//           phase:'connecting'|'room'|'ingame', mismatch, failed, forceSince, matchRoster }
let lobby = null;
let lobbyTimer = null;
const GDIFF = [['easy', 'ROOKIE'], ['normal', 'VETERAN'], ['ace', 'ACE']];
const idNum = (id) => { const n = parseInt(String(id).slice(1), 10); return Number.isFinite(n) ? n : 99; };

function newLobby(isHost) { return { isHost, code: null, settings: null, me: { ready: false, team: 'auto' }, players: new Map(), phase: 'connecting', mismatch: null, failed: false, chatLog: [], forceSince: 0 }; }
/** The other player (2-player modes): lowest-id entry. */
function lobbyThem() {
  if (!lobby || !lobby.players.size) return null;
  const id = [...lobby.players.keys()].sort((a, b) => idNum(a) - idNum(b))[0];
  return lobby.players.get(id);
}
function playerName(id) {
  if (net && id === net.myId) return sanitizeName(settings.name);
  const p = lobby && lobby.players.get(id);
  if (p) return p.name;
  const r = net && net.players().find((x) => x.id === id);
  return r ? r.name : 'PILOT';
}

function showLobby() {
  $('menu').classList.add('hidden');
  $('namePrompt').classList.add('hidden');
  $('lobby').classList.remove('hidden');
  $('lobbyErr').textContent = '';
  $('lobbyErrHelp').classList.add('hidden');
  chat.setEnabled(false);
  clearInterval(lobbyTimer);
  lobbyTimer = setInterval(() => { if (!$('lobby').classList.contains('hidden')) { renderLobbyNet(); if (lobby && lobby.isHost && lobby.phase === 'room') renderStartState(); } }, 500);
  renderLobby();
}
function lobbyStatus(t, pulse = true) { $('lobbyStatus').textContent = t; $('lobbyStatus').classList.toggle('pulse', !!pulse && !!t); }
function lobbyError(t, code) {
  $('lobbyErr').textContent = t;
  lobbyStatus('', false);
  // NAT / timeout failures: offer the relay settings right there
  $('lobbyErrHelp').classList.toggle('hidden', !(code === 'NAT' || code === 'TIMEOUT' || /TURN/.test(t || '')));
}

function cancelLobby() {
  lobbyCancelled = true;
  clearInterval(lobbyTimer);
  recon.hide();
  if (net) { net.dispose(); net = null; }
  lobby = null;
  chat.setEnabled(false);
  $('lobby').classList.add('hidden');
  $('menu').classList.remove('hidden');
  clearInviteHash();
}

function clearInviteHash() {
  if (/join=/.test(location.hash)) { try { history.replaceState(null, '', location.pathname + location.search); } catch (_) {} }
}

async function copyText(text, btn, label, selEl) {
  try { await navigator.clipboard.writeText(text); btn.textContent = 'COPIED'; }
  catch (_) {
    if (selEl) { const r = document.createRange(); r.selectNodeContents(selEl); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); }
    btn.textContent = 'SELECTED — PRESS ⌘/CTRL+C';
  }
  setTimeout(() => { btn.textContent = label; }, 1800);
}
function copyCode() { copyText($('lobbyCode').textContent, $('copyBtn'), 'COPY CODE', $('lobbyCode')); }
function copyInvite() { if (lobby && lobby.code) copyText(makeInviteLink(lobby.code), $('inviteBtn'), 'COPY INVITE LINK', $('inviteText')); }

function makeNet(maxPlayers) {
  const n = new Net({ hello: { name: settings.name, ship: settings.ship, cls: settings.gclass }, maxPlayers });
  n.addEventListener('message', (e) => { if (n === net) onNetMessage(e.detail.type, e.detail.payload, e.detail.from); });
  n.addEventListener('disconnected', (e) => { if (n === net) onDisconnected(e.detail && e.detail.reason); });
  n.addEventListener('reconnecting', (e) => { if (n === net) onReconnecting(e.detail); });
  n.addEventListener('reconnected', () => { if (n === net) onReconnected(); });
  n.addEventListener('version', (e) => { if (n === net) onVersionMismatch(e.detail); });
  n.addEventListener('path', () => { if (n === net) renderLobbyNet(); });
  n.addEventListener('roster', (e) => { if (n === net) onRoster(e.detail.players); });
  n.addEventListener('peerjoin', (e) => { if (n === net && lobby && lobby.isHost && lobby.settings) net.send('settings', lobby.settings, e.detail.id); });
  n.addEventListener('peerdrop', (e) => { if (n === net && lobby && !n.legacy) lobbySys(`${e.detail.name} lost connection — holding the slot for 20 s…`); });
  n.addEventListener('peerreconnected', (e) => { if (n === net && lobby && !n.legacy) { lobbySys(`${e.detail.name} reconnected.`); if (lobby.settings) net.send('settings', lobby.settings, e.detail.id); sendLobby(); } });
  n.addEventListener('peerleft', (e) => { if (n === net && lobby && e.detail.kicked) lobbySys(`${e.detail.name} was removed from the room.`); });
  n.addEventListener('icewarning', (e) => { if (n === net) lobbySys('TURN settings failed (' + e.detail.message + ') — trying without a relay.'); });
  n.addEventListener('error', (e) => console.warn('net error', e.detail && e.detail.message));
  return n;
}

function hostMatchSettings() {
  if (settings.game === 'duel') return { game: 'duel', arena: settings.darena === 'halo' ? 'halo' : 'sunspire', roundsToWin: [3, 5, 7].includes(settings.drounds) ? settings.drounds : 3,
    dmode: ['duel', 'brawl', 'team'].includes(settings.dmode) ? settings.dmode : 'duel', frags: [5, 10, 15].includes(settings.dfrags) ? settings.dfrags : 10, seed: 0 };
  return settings.game === 'ground'
    ? { game: 'ground', mode: settings.gmatch === 'versus' ? 'versus' : 'coop', gmode: settings.gmode === 'siege' ? 'siege' : 'conquest', seed: 7, difficulty: settings.difficulty }
    : { game: 'starfighter', map: MAPS[settings.map] ? settings.map : 'space', seed: (Math.random() * 1e9) | 0, killsToWin: settings.killsToWin };
}

async function hostGame() {
  audio.init();
  saveSettings();
  lobbyCancelled = false;
  lobby = newLobby(true);
  lobby.settings = hostMatchSettings();
  for (let attempt = 0; attempt < 5; attempt++) {
    lobby.code = Net.makeCode();
    showLobby();
    lobbyStatus('Contacting matchmaking server…');
    net = makeNet(MAX_PLAYERS[lobby.settings.game] || 2);
    try {
      await net.host(lobby.code);
      if (lobbyCancelled) return;
      onLobbyConnected();
      return;
    } catch (e) {
      if (lobbyCancelled) return;
      if (net) net.dispose();
      net = null;
      if (e && e.code === 'ID_TAKEN') continue;
      lobby.failed = true;
      lobbyError(e && e.message ? e.message : String(e), e && e.code);
      return;
    }
  }
  lobbyError('Could not get a free room code — try again.');
}

async function joinGame(codeArg) {
  audio.init();
  const raw = typeof codeArg === 'string' ? codeArg : $('codeIn').value;
  const code = Net.normalizeCode(raw);
  if (!Net.isValidCode(code)) { $('onlineErr').textContent = 'Codes look like ABCD-12.'; return; }
  $('onlineErr').textContent = '';
  $('codeIn').value = code;
  saveSettings();
  lobbyCancelled = false;
  lobby = newLobby(false);
  lobby.code = code;
  showLobby();
  lobbyStatus(`Joining ${code}…`);
  net = makeNet(2);
  try {
    await net.join(code);
    if (lobbyCancelled) return;
    clearInviteHash();
    onLobbyConnected();
  } catch (e) {
    if (lobbyCancelled) return;
    if (net) { net.dispose(); net = null; }
    lobby.failed = true;
    lobbyError(e && e.message ? e.message : String(e), e && e.code);
  }
}

function onLobbyConnected() {
  lobby.phase = 'room';
  lobbyStatus(lobby.isHost ? 'Room open — share the code or the invite link' : '', lobby.isHost);
  if (lobby.isHost) net.send('settings', lobby.settings);
  sendLobby();
  lobbySys(lobby.isHost ? `Room ${lobby.code} open — up to ${net.maxPlayers} players.` : `Connected to ${lobby.code}.`);
  onRoster(net.players());
  renderLobby();
  audio.ui && audio.ui();
}

/** Roster from the net layer (who is in the room): add / drop lobby entries, greet newcomers. */
function onRoster(list) {
  if (!lobby || !net) return;
  const ids = new Set();
  let joined = false;
  for (const r of list || []) {
    if (r.id === net.myId) continue;
    ids.add(r.id);
    let p = lobby.players.get(r.id);
    if (!p) {
      p = cleanRemoteLobby({ name: r.name, ready: false, inLobby: true });
      lobby.players.set(r.id, p);
      if (lobby.phase !== 'connecting') lobbySys(`${p.name} joined.`);
      joined = true;
    }
    p.st = r.st; p.ping = r.ping; p.path = r.path;
  }
  for (const id of [...lobby.players.keys()]) {
    if (ids.has(id)) continue;
    const p = lobby.players.get(id);
    lobby.players.delete(id);
    lobbySys(`${p.name} left.`);
  }
  if (joined) sendLobby();
  if (lobby.phase === 'room') renderLobby(); else renderLobbyNet();
}

function myLobbyState() {
  const load = settings.gload && settings.gload[settings.gclass];
  return { name: settings.name, ship: settings.ship, cls: settings.gclass, load: load ? { p: load.primary, s: load.sidearm } : null,
    ready: !!(lobby && lobby.me.ready), inLobby: !!lobby && lobby.phase !== 'ingame', team: lobby ? lobby.me.team : 'auto' };
}
function sendLobby() { if (net && lobby) net.send('lobby', myLobbyState()); }

function cleanRemoteLobby(p) {
  p = p || {};
  return {
    name: sanitizeName(p.name, 'RIVAL'), ship: SHIPS[p.ship] ? p.ship : 'TALON',
    cls: GCLASS_ORDER.includes(p.cls) ? p.cls : 'TROOPER',
    load: p.load && typeof p.load === 'object' ? { p: String(p.load.p || '').slice(0, 20), s: String(p.load.s || '').slice(0, 20) } : null,
    ready: !!p.ready, inLobby: p.inLobby !== false, team: p.team === 'blue' || p.team === 'red' ? p.team : 'auto',
  };
}
function cleanSettings(p) {
  p = p || {};
  if (p.game === 'duel') return { game: 'duel', arena: p.arena === 'halo' ? 'halo' : 'sunspire', roundsToWin: [3, 5, 7].includes(+p.roundsToWin) ? +p.roundsToWin : 3,
    dmode: ['duel', 'brawl', 'team'].includes(p.dmode) ? p.dmode : 'duel', frags: [5, 10, 15].includes(+p.frags) ? +p.frags : 10, seed: 0 };
  if (p.game === 'ground') {
    return { game: 'ground', mode: p.mode === 'versus' ? 'versus' : 'coop', gmode: p.gmode === 'siege' ? 'siege' : 'conquest', seed: Number.isFinite(+p.seed) ? +p.seed : 7,
      difficulty: ['easy', 'normal', 'ace'].includes(p.difficulty) ? p.difficulty : 'normal' };
  }
  return { game: 'starfighter', map: MAPS[p.map] ? p.map : 'space', seed: Number.isFinite(+p.seed) ? +p.seed | 0 : 1337, killsToWin: [5, 10, 15].includes(+p.killsToWin) ? +p.killsToWin : 5 };
}

/** Match roster from the host's 'start': [{id, name, team}] (null = legacy 2-player start). */
function cleanRoster(r) {
  if (!Array.isArray(r)) return null;
  const out = [];
  for (const x of r.slice(0, 16)) {
    if (!x || typeof x.id !== 'string' || !/^p\d{1,2}$/.test(x.id)) continue;
    out.push({ id: x.id, name: sanitizeName(x.name, x.id.toUpperCase()), team: x.team === 'blue' || x.team === 'red' ? x.team : null, spec: !!x.spec });
  }
  return out.length ? out : null;
}

/** Everyone in the room as lobby rows (me included), id order. */
function lobbyMembers() {
  const myId = (net && net.myId) || (lobby && lobby.isHost ? 'p0' : 'p?');
  const out = [{ id: myId, me: true, ...myLobbyState(), name: sanitizeName(settings.name), st: 'open' }];
  if (lobby) for (const [id, p] of lobby.players) out.push({ id, me: false, ...p });
  return out.sort((a, b) => idNum(a.id) - idNum(b.id));
}
/** Team mode: final teams with picks honoured where they fit (2 per side), everyone else auto-balanced. */
function lobbyTeams(members) {
  return balanceTeams(members.map((m) => ({ id: m.id, pick: m.team })), 2);
}
function modeLimits(s) {
  if (!s) return { min: 2, max: 2, label: '' };
  if (s.game === 'duel') {
    if (s.dmode === 'brawl') return { min: 2, max: 4, label: 'BRAWL NEEDS 2–4 PILOTS (BEST WITH 3–4)' };
    if (s.dmode === 'team') return { min: 2, max: 4, label: 'TEAM ROUNDS NEED 2–4 PILOTS (2v2 BEST)' };
    return { min: 2, max: 2, label: '1v1 ROUNDS NEED EXACTLY 2 PILOTS — PICK BRAWL OR 2v2 FOR MORE' };
  }
  return { min: 2, max: 2, label: 'NEEDS EXACTLY 2 PLAYERS' };
}
/** Host start state: {ok (everyone ready), force (override allowed), wait (seconds until override), hint}. */
function startState() {
  const r = { ok: false, force: false, wait: 0, hint: '' };
  if (!lobby || !lobby.isHost || lobby.phase !== 'room' || !net || !net.connected) return r;
  const M = lobbyMembers(), L = modeLimits(lobby.settings);
  const others = M.filter((m) => !m.me);
  if (!others.length) { r.hint = 'Waiting for players — share the code or the invite link'; lobby.forceSince = 0; return r; }
  if (M.length < L.min || M.length > L.max) { r.hint = L.label; lobby.forceSince = 0; return r; }
  const away = others.filter((m) => !m.inLobby || m.st === 'reconnecting');
  if (away.length) { r.hint = `${away[0].name} is ${away[0].st === 'reconnecting' ? 'reconnecting' : 'still on the results screen'}…`; lobby.forceSince = 0; return r; }
  if (!lobby.me.ready) { r.hint = 'Press READY when you are set'; lobby.forceSince = 0; return r; }
  const notReady = others.filter((m) => !m.ready);
  if (!notReady.length) { r.ok = true; r.hint = M.length > 2 ? 'Everyone is ready — press START' : 'Both ready — press START'; return r; }
  if (!lobby.forceSince) lobby.forceSince = performance.now();
  r.wait = Math.max(0, FORCE_START_S - (performance.now() - lobby.forceSince) / 1000);
  r.force = r.wait <= 0;
  r.hint = `Waiting for ${notReady.map((m) => m.name).join(', ')} to ready up…` + (r.force ? ' — you can force START' : ` (force start in ${Math.ceil(r.wait)} s)`);
  return r;
}
function canStart() { const s = startState(); return s.ok || s.force; }
function renderStartState() {
  const sb = $('lbStart');
  if (!lobby || !lobby.isHost) return;
  const s = startState();
  sb.disabled = !(s.ok || s.force);
  sb.textContent = s.ok ? 'START' : s.force ? 'FORCE START' : 'START';
  if (lobby.phase === 'room' && !lobby.mismatch) $('lbHint').textContent = s.hint;
}

function memberPick(p, duel, ground) {
  if (duel) return 'JETPACK PILOT';
  if (ground) {
    const c = p.cls || 'TROOPER';
    const lo = p.load && WMOD && WMOD.WEAPONS[p.load.p] ? ` · ${WMOD.WEAPONS[p.load.p].short}${WMOD.WEAPONS[p.load.s] ? ' + ' + WMOD.WEAPONS[p.load.s].short : ''}` : '';
    return `${c}${lo}`;
  }
  const sp = SHIPS[p.ship];
  return sp ? `${sp.name || p.ship} · ${sp.faction === 'throne' ? 'HOLLOW THRONE' : 'VANGUARD ACCORD'}` : p.ship;
}

function renderLobby() {
  if (!lobby) return;
  const host = lobby.isHost, s = lobby.settings, ground = s ? s.game === 'ground' : settings.game === 'ground';
  const duel = s ? s.game === 'duel' : settings.game === 'duel';
  $('lobbyTitle').textContent = host ? (duel ? 'HOSTING SKYFALL DUEL' : ground ? 'HOSTING GROUND BATTLE' : 'HOSTING DUEL') : `JOINED ${lobby.code || ''}`;
  $('lobbyCodeBox').classList.toggle('hidden', !host || !lobby.code);
  if (host && lobby.code) { $('lobbyCode').textContent = lobby.code; $('inviteText').textContent = makeInviteLink(lobby.code); }
  const room = lobby.phase === 'room' || lobby.phase === 'ingame';
  $('lobbyRoom').classList.toggle('hidden', !room);
  renderLobbyNet();
  if (!room) return;
  // ---- player list
  const M = lobbyMembers();
  const team = duel && s && s.dmode === 'team';
  const teams = team ? lobbyTeams(M) : null;
  const max = net ? net.maxPlayers : 2;
  $('lbCount').textContent = `${M.length} / ${max}`;
  const box = $('lbPlayers');
  box.replaceChildren();
  for (const p of M) {
    const row = document.createElement('div');
    row.className = 'lb-row' + (p.me ? ' me' : '') + (p.st === 'reconnecting' ? ' recon' : '');
    const nm = document.createElement('div'); nm.className = 'nm';
    nm.textContent = p.name;
    const tag = document.createElement('small'); tag.textContent = (p.id === 'p0' ? ' HOST' : '') + (p.me ? ' · YOU' : '');
    nm.appendChild(tag);
    const pk = document.createElement('div'); pk.className = 'pk'; pk.textContent = memberPick(p, duel, ground);
    const tm = document.createElement('div'); tm.className = 'tm';
    if (team) {
      const t = teams[p.id] || 'blue';
      tm.textContent = (t === 'blue' ? 'ACCORD' : 'THRONE') + (p.team === 'auto' ? ' (AUTO)' : '');
      tm.style.color = t === 'blue' ? 'var(--cyan)' : 'var(--red)';
    } else if (duel && s && s.dmode === 'brawl') tm.textContent = 'FREE-FOR-ALL';
    const rd = document.createElement('div');
    rd.className = 'rd' + (p.ready && p.inLobby ? ' on' : '');
    rd.textContent = p.st === 'reconnecting' ? 'RECONNECTING…' : !p.inLobby ? 'IN MATCH' : p.ready ? 'READY ✓' : 'NOT READY';
    const nt = document.createElement('div'); nt.className = 'nt';
    if (p.me) nt.textContent = net && !host && net.ping ? `${net.ping} ms · ${net.path ? net.path.type : '…'}` : '';
    else if (p.id === 'p0' && net && !host) nt.textContent = `${net.ping} ms · ${net.path ? net.path.type : '…'}`;
    else nt.textContent = p.ping != null ? `${p.ping} ms${p.path ? ' · ' + p.path : ''}` : '';
    if (/RELAY/.test(nt.textContent)) nt.classList.add('relay');
    row.append(nm, pk, tm, rd, nt);
    if (host && !p.me) {
      const k = document.createElement('button'); k.className = 'sm kick'; k.textContent = 'KICK'; k.title = 'Remove ' + p.name + ' from the room';
      k.onclick = () => { if (net) { net.kick(p.id); audio.ui && audio.ui(); } };
      row.appendChild(k);
    }
    box.appendChild(row);
  }
  // ---- host settings (live; read-only for guests)
  const sbox = $('lbSettings');
  sbox.replaceChildren();
  $('lbSetNote').textContent = host ? 'you are the host — everyone sees changes live' : 'picked by the host';
  if (s) {
    const row = (label, field, list) => {
      const r = document.createElement('div'); r.className = 'row';
      const l = document.createElement('span'); l.textContent = label; l.style.cssText = 'width:110px;color:var(--dim);font-size:11px;letter-spacing:.12em';
      r.appendChild(l);
      for (const [val, text] of list) {
        const o = document.createElement('div');
        o.className = 'opt' + (s[field] === val ? ' sel' : '') + (host ? '' : ' ro');
        o.textContent = text;
        if (host) o.onclick = () => { s[field] = val; audio.ui && audio.ui(); net && net.send('settings', s); lobby.forceSince = 0; renderLobby(); };
        r.appendChild(o);
      }
      sbox.appendChild(r);
    };
    if (duel) {
      row('MODE', 'dmode', DMODES);
      row('ARENA', 'arena', [['sunspire', 'SUNSPIRE'], ['halo', 'TWIN HALO']]);
      if (s.dmode === 'brawl') row('KILLS TO WIN', 'frags', [[5, '5'], [10, '10'], [15, '15']]);
      else row('ROUNDS TO WIN', 'roundsToWin', [[3, '3'], [5, '5'], [7, '7']]);
    } else if (ground) {
      row('MODE', 'gmode', [['conquest', 'CONQUEST'], ['siege', 'SIEGE']]);
      row('TEAMS', 'mode', [['coop', 'CO-OP vs AI'], ['versus', 'VERSUS']]);
      row('DIFFICULTY', 'difficulty', GDIFF);
    } else {
      row('BATTLEFIELD', 'map', MAP_ORDER.filter(k => MAPS[k]).map(k => [k, (MAPS[k].name || k).toUpperCase()]));
      row('KILLS TO WIN', 'killsToWin', [[5, '5'], [10, '10'], [15, '15']]);
    }
  }
  // ---- my ship / class / team picker
  $('lbPickHead').textContent = duel ? (team ? 'YOUR TEAM' : 'LOADOUT') : ground ? 'YOUR CLASS & LOADOUT' : 'YOUR STARFIGHTER';
  const pick = $('lbPick');
  pick.replaceChildren();
  const optRow = (items) => { const r = document.createElement('div'); r.className = 'row'; r.style.margin = '3px 0'; r.append(...items); pick.appendChild(r); };
  const mkOpt = (text, sel, fn, title) => { const o = document.createElement('div'); o.className = 'opt' + (sel ? ' sel' : ''); o.textContent = text; if (title) o.title = title; o.onclick = () => { fn(); audio.ui && audio.ui(); saveSettings(); sendLobby(); renderLobby(); }; return o; };
  if (duel) {
    if (team) optRow([['auto', 'AUTO-BALANCE'], ['blue', 'VANGUARD ACCORD'], ['red', 'HOLLOW THRONE']].map(([k, t]) => mkOpt(t, lobby.me.team === k, () => { lobby.me.team = k; })));
    const d = document.createElement('div'); d.className = 'lb-set';
    d.textContent = s && s.dmode === 'brawl' ? 'Free-for-all: everyone for themselves, respawn after 3 s — first to the kill limit (or most kills when the 5:00 clock runs out) wins.'
      : team ? 'Teams of up to two: a round ends when one team is wiped out. No friendly fire; your teammate is marked through walls.'
      : 'Everyone starts each round with the Arc Pistol — grab weapons, armor and power-ups in the arena.';
    pick.appendChild(d);
  } else if (ground) {
    optRow(GCLASS_ORDER.map(k => mkOpt(k, settings.gclass === k, () => { settings.gclass = k; })));
    if (WMOD && WMOD.LOADOUTS[settings.gclass]) {
      const L = WMOD.LOADOUTS[settings.gclass];
      if (!settings.gload || typeof settings.gload !== 'object') settings.gload = {};
      const lo = settings.gload[settings.gclass] = WMOD.sanitizeLoadout(settings.gclass, settings.gload[settings.gclass]);
      optRow(L.primaries.map(k => mkOpt(WMOD.WEAPONS[k].short, lo.primary === k, () => { lo.primary = k; }, WMOD.WEAPONS[k].name)));
      optRow(L.sidearms.map(k => mkOpt(WMOD.WEAPONS[k].short, lo.sidearm === k, () => { lo.sidearm = k; }, WMOD.WEAPONS[k].name)));
    }
  } else {
    optRow(SHIP_ORDER.filter(k => SHIPS[k]).map(k => mkOpt(SHIPS[k].name || k, settings.ship === k, () => { settings.ship = k; }, SHIPS[k].role || '')));
  }
  // ---- ready / start / late join
  const hostP = lobby.players.get('p0');
  const matchRunning = !host && hostP && !hostP.inLobby && duel;
  const rb = $('lbReady');
  rb.textContent = matchRunning ? 'JOIN MATCH IN PROGRESS' : lobby.me.ready ? 'READY ✓' : 'READY';
  rb.classList.toggle('ready', !matchRunning && !!lobby.me.ready);
  rb.disabled = !!lobby.mismatch || !(net && net.connected) || (matchRunning && lobby.lateAsked);
  const sb = $('lbStart');
  sb.classList.toggle('hidden', !host);
  let hint = '';
  if (lobby.mismatch) hint = lobby.mismatch.message;
  else if (host) { renderStartState(); return; }
  else if (matchRunning) hint = lobby.lateAsked ? 'Joining the match…' : 'A match is running — join now (you spectate until the next round / respawn)';
  else if (!hostP) hint = 'Waiting for the host…';
  else if (!hostP.inLobby) hint = `${hostP.name} is still on the results screen…`;
  else hint = !lobby.me.ready ? 'Press READY — the host starts the match' : hostP.ready ? 'Waiting for the host to press START…' : 'Waiting for the host to ready up…';
  $('lbHint').textContent = hint;
}

function renderLobbyNet() {
  const el = $('lobbyNet');
  if (!el) return;
  el.replaceChildren();
  if (!net) { el.textContent = `RELAY SETTING: ${Net.iceLabel()}`; return; }
  const parts = [];
  if (net.isHost && net.connected) {
    parts.push(['PLAYERS ', `${net.playerCount} / ${net.maxPlayers}`]);
    if (net.playerCount > 1) parts.push(['STATE RATE ', `${net.stateHz()} Hz`]);
  } else if (net.connected) {
    const s = net.netStats();
    parts.push(['PING ', `${s.ping} ms`]);
    parts.push(['LINK ', s.path || 'checking…', s.path === 'RELAY' ? 'relay' : '']);
  } else if (net.state === 'reconnecting') parts.push(['', 'RECONNECTING…']);
  parts.push(['ICE ', net.iceInfo ? net.iceInfo.label : Net.iceLabel()]);
  parts.forEach(([k, v, cls], i) => {
    if (i) el.appendChild(document.createTextNode(' · '));
    el.appendChild(document.createTextNode(k));
    const b = document.createElement('b'); b.textContent = v; if (cls) b.className = cls; el.appendChild(b);
  });
}

function toggleReady() {
  if (!lobby || lobby.phase !== 'room' || lobby.mismatch) return;
  const hostP = lobby.players.get('p0');
  if (!lobby.isHost && hostP && !hostP.inLobby && lobby.settings && lobby.settings.game === 'duel') {
    // late join: ask the host to let us into the running match
    lobby.lateAsked = true;
    net.send('latejoin', { name: settings.name }, 'p0');
    setTimeout(() => { if (lobby && lobby.lateAsked && lobby.phase === 'room') { lobby.lateAsked = false; renderLobby(); } }, 5000);
    renderLobby();
    return;
  }
  lobby.me.ready = !lobby.me.ready;
  audio.ui && audio.ui();
  sendLobby();
  renderLobby();
}

function hostStart() {
  if (!canStart()) return;
  if (lobby.settings.game === 'starfighter') lobby.settings.seed = (Math.random() * 1e9) | 0; // fresh asteroid field each match
  const M = lobbyMembers();
  const teams = lobby.settings.game === 'duel' && lobby.settings.dmode === 'team' ? lobbyTeams(M) : null;
  const roster = M.map((m, i) => ({ id: m.id, name: m.name, team: teams ? teams[m.id] : (lobby.settings.game === 'duel' && lobby.settings.dmode === 'duel' ? (i === 0 ? 'blue' : 'red') : null) }));
  net.send('settings', lobby.settings);
  net.send('start', { settings: lobby.settings, roster });
  launchMatch(roster);
}

/** Both peers: leave the lobby and start the match with lobby.settings. roster = [{id, name, team}] (everyone in the match). */
function launchMatch(roster, late = false) {
  const s = lobby.settings, them = lobbyThem() || cleanRemoteLobby(net && net.remoteHello);
  lobby.phase = 'ingame';
  lobby.me.ready = false;
  lobby.lateAsked = false;
  lobby.matchRoster = roster || null;
  sendLobby();
  clearInterval(lobbyTimer);
  $('lobby').classList.add('hidden');
  chat.setEnabled(true);
  if (net) net.announceHold(25000); // world build + shader warm-up can freeze this tab for seconds
  if (s.game === 'duel') {
    launchDuel({ online: true, isHost: lobby.isHost, arena: s.arena, roundsToWin: s.roundsToWin, rivalName: them.name, dmode: s.dmode, frags: s.frags,
      roster: roster || null, myId: net ? net.myId : 'p0', late });
    return;
  }
  if (s.game === 'ground') {
    launchGround({ online: true, isHost: lobby.isHost, seed: s.seed, versus: s.mode === 'versus', difficulty: s.difficulty, gmode: s.gmode,
      rivalName: them.name, rivalCls: them.cls });
    return;
  }
  settings.map = MAPS[s.map] ? s.map : 'space';
  startGame({ online: true, isHost: lobby.isHost, seed: s.seed, killsToWin: s.killsToWin, rivalName: them.name, rivalShip: them.ship });
}

/** After a match (or when leaving one): tear down the game, keep the connection, show the lobby for a rematch. */
function returnToLobby(note) {
  if (running) teardownStarfighter();
  chat.setEnabled(false);
  recon.hide();
  if (!net || net.state === 'closed' || !lobby) { backToMenu(); return; }
  lobby.phase = 'room';
  lobby.me.ready = false;
  lobby.forceSince = 0;
  showLobby();
  sendLobby();
  onRoster(net.players());
  if (note) lobbySys(note);
}

function backToMenu() {
  if (running) teardownStarfighter();
  clearInterval(lobbyTimer);
  recon.hide();
  chat.setEnabled(false);
  if (net) { net.dispose(); net = null; }
  lobby = null;
  saveSettings();
  document.body.style.cursor = '';
  for (const id of ['lobby', 'results', 'discon', 'pauseNote', 'endscreen', 'namePrompt']) $(id).classList.add('hidden');
  $('menu').classList.remove('hidden');
}

// ---- chat (lobby log + in-match toasts) ----
function lobbyLine(who, text, kind) {
  const log = $('lbChatLog');
  const line = document.createElement('div');
  line.className = kind;
  if (who) { const w = document.createElement('span'); w.className = 'who'; w.textContent = who; line.appendChild(w); }
  line.appendChild(document.createTextNode(text));
  log.appendChild(line);
  while (log.children.length > 80) log.firstChild.remove();
  log.scrollTop = log.scrollHeight;
}
function lobbySys(text) {
  lobbyLine('', text, 'sys');
  if ($('lobby').classList.contains('hidden') && (running || groundActive || duelActive)) chat.toast('', text, 'sys');
}
function showChat(who, text, kind) {
  lobbyLine(who, text, kind);
  if ($('lobby').classList.contains('hidden')) chat.toast(who, text, kind);
}
let chatSentAt = [];
function sendChat(raw) {
  const text = sanitizeChat(raw);
  if (!text || !net || !net.connected) return false;
  const t = performance.now();
  chatSentAt = chatSentAt.filter(x => t - x < 5000);
  if (chatSentAt.length >= 6) { showChat('', 'Slow down — chat is rate limited.', 'sys'); return false; }
  chatSentAt.push(t);
  net.send('chat', { text });
  showChat(sanitizeName(settings.name), text, 'me');
  return true;
}
const chatRecvAt = new Map();
function onChat(p, from) {
  const text = sanitizeChat(p && p.text);
  if (!text) return;
  const t = performance.now();
  const key = from || 'p?';
  const arr = (chatRecvAt.get(key) || []).filter(x => t - x < 5000);
  if (arr.length >= 10) return; // flood guard (per sender)
  arr.push(t); chatRecvAt.set(key, arr);
  const who = from ? playerName(from) : (lobbyThem() ? lobbyThem().name : sanitizeName(net && net.remoteHello && net.remoteHello.name, 'RIVAL'));
  showChat(who, text, 'them');
}
chat.onSend = (text) => sendChat(text);
chat.onOpenChange = () => { keys.clear(); };

// ---- connection lifecycle ----
function rivalLabel() { return (lobby && !lobby.isHost ? 'HOST' : null) || (lobbyThem() && lobbyThem().name) || (online && online.rivalName) || 'RIVAL'; }
function onReconnecting(d) {
  recon.show(d.deadline, rivalLabel());
  if (lobby) { lobbySys('Connection dropped — reconnecting…'); renderLobby(); }
}
function onReconnected() {
  recon.flash('RECONNECTED');
  if (lobby) {
    if (lobby.isHost && lobby.settings) net.send('settings', lobby.settings);
    sendLobby();
    lobbySys('Reconnected.');
    renderLobby();
  }
  if (running && online && !groundActive) {
    // resume the duel: fresh pose stream, then each side re-asserts its own death count (= the other's score)
    if (remote) remote.clearBuffer();
    net.sendState(player, turretExtras(), true);
    net.send('sync', { deaths: online.myDeaths, alive: player.alive, over: online.over });
  }
}
function onVersionMismatch(d) {
  if (!lobby) return;
  if (lobby.isHost && d && d.id && d.id !== 'p0') { lobbySys(`A player on a different build (${d.remote}) was turned away — they need to refresh.`); return; }
  lobby.mismatch = d;
  lobby.me.ready = false;
  lobbyError(d.message);
  lobbySys(`Version mismatch: you ${d.local}, host ${d.remote}.`);
  renderLobby();
}

// ---- invite link / name prompt ----
function showNamePrompt(code) {
  $('menu').classList.add('hidden');
  $('npCode').textContent = code;
  $('npName').value = settings.name;
  $('namePrompt').classList.remove('hidden');
  setTimeout(() => { $('npName').focus(); $('npName').select(); }, 50);
  const go = () => {
    settings.name = sanitizeName($('npName').value, settings.name);
    $('nameIn').value = settings.name;
    $('namePrompt').classList.add('hidden');
    saveSettings();
    joinGame(code);
  };
  $('npJoin').onclick = go;
  $('npName').onkeydown = (e) => { if (e.key === 'Enter') go(); };
  $('npCancel').onclick = () => { $('namePrompt').classList.add('hidden'); clearInviteHash(); $('menu').classList.remove('hidden'); };
}
function bootInvite() {
  const code = parseInvite(location.hash) || parseInvite(location.search);
  if (!code) return false;
  settings.mode = 'online';
  buildModeOpts(); refreshMenu();
  $('codeIn').value = code;
  if (!storedName) showNamePrompt(code);
  else joinGame(code);
  return true;
}
addEventListener('hashchange', () => { if (!lobby && !running && !groundActive && !duelActive) bootInvite(); });

// ---------- ground assault (separate game loop in groundmode.js) ----------
let groundActive = false;
async function launchGround(opts) {
  groundActive = true;
  $('menu').classList.add('hidden');
  $('lobby').classList.add('hidden');
  audio.init();
  try {
    const mod = await import('./groundmode.js');
    await mod.startGround({
      container: $('game'),
      settings: {
        cls: settings.gclass, difficulty: opts.difficulty || settings.difficulty, name: settings.name,
        seed: opts.seed ?? 7, rivalName: opts.rivalName, rivalCls: opts.rivalCls,
        mode: opts.online ? (opts.gmode === 'siege' ? 'siege' : 'conquest') : settings.gmode, loadouts: settings.gload,
      },
      net: opts.online ? net : null,
      isHost: !!opts.isHost,
      online: !!opts.online,
      versus: !!opts.versus,
      audio,
      ui: { chat, netGraph },
      onExit: (why, extra) => onGroundExit(why, extra, opts),
    });
  } catch (e) {
    console.error('ground mode failed to start', e);
    groundActive = false;
    if (opts.online && net && lobby) { returnToLobby('Ground Assault failed to start: ' + (e && e.message ? e.message : e)); return; }
    if (net) { net.dispose(); net = null; }
    $('menu').classList.remove('hidden');
    $('onlineErr').textContent = 'Ground Assault failed to start: ' + (e && e.message ? e.message : e);
  }
}
function onGroundExit(why, extra, opts) {
  groundActive = false;
  if (why === 'again') { launchGround(Object.assign({}, opts, extra || {})); return; }
  document.body.style.cursor = '';
  if (why === 'lobby' && opts.online) { returnToLobby(extra && extra.note); return; }
  backToMenu();
}

// ---------- skyfall duel (separate game loop in duel.js) ----------
let duelActive = false, duelRef = null;
async function launchDuel(opts) {
  duelActive = true;
  $('menu').classList.add('hidden');
  $('lobby').classList.add('hidden');
  audio.init();
  try {
    const mod = await import('./duel.js');
    duelRef = await mod.startDuel({
      container: $('game'),
      settings: {
        name: settings.name, rivalName: opts.rivalName, difficulty: settings.difficulty,
        arena: opts.online ? opts.arena : settings.darena, roundsToWin: opts.online ? opts.roundsToWin : settings.drounds,
        dmode: opts.online ? opts.dmode || 'duel' : 'duel', frags: opts.frags || 10, roster: opts.roster || null, myId: opts.myId || null, late: !!opts.late,
      },
      net: opts.online ? net : null,
      isHost: !!opts.isHost,
      online: !!opts.online,
      audio,
      ui: { chat, netGraph },
      onExit: (why, extra) => onDuelExit(why, extra, opts),
    });
  } catch (e) {
    console.error('duel failed to start', e);
    duelActive = false;
    if (opts.online && net && lobby) { returnToLobby('Skyfall Duel failed to start: ' + (e && e.message ? e.message : e)); return; }
    if (net) { net.dispose(); net = null; }
    $('menu').classList.remove('hidden');
    $('onlineErr').textContent = 'Skyfall Duel failed to start: ' + (e && e.message ? e.message : e);
  }
}
function onDuelExit(why, extra, opts) {
  duelActive = false; duelRef = null;
  if (why === 'again') { launchDuel({ ...opts, late: false }); return; }
  document.body.style.cursor = '';
  if (why === 'lobby' && opts.online) { returnToLobby(extra && extra.note); return; }
  backToMenu();
}

// ---------- input ----------
const keys = new Set();
const pressed = new Set();
addEventListener('keydown', (e) => {
  const typing = e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA');
  if (typing) return;
  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(e.code)) e.preventDefault();
  if (running && !groundActive && e.ctrlKey && e.code === 'KeyS') e.preventDefault(); // Ctrl+S = air brake, not save-page
  if (!paused) audio.init();
  if (!keys.has(e.code)) pressed.add(e.code);
  keys.add(e.code);
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => keys.clear());
const held = (...c) => c.some(k => keys.has(k));
const hit = (...c) => c.some(k => pressed.has(k));

// ---------- game ----------
let world, combat, hud, player, playerHandle, turret = null;
let mission = null; // SeveranceCampaign / AceGauntlet (solo story missions) or null
let missionDeathSent = false;
// missions put the player back at a checkpoint through this
function respawnForMission(pos, quat) {
  player.respawn(pos, quat);
  ctl.throttle = 0.75; player.throttle = 0.75; ctl.pitch = ctl.yaw = ctl.roll = 0; matchSpeed = false;
  setShipVisible('player', true);
  if (camMode === 'free') camMode = 'chase';
  if (turret) turret.setCameraMode(camMode);
  overTimer = 0; missionDeathSent = false;
  if (combat) { combat.heat = 0; combat.overheated = false; }
  look.yaw = look.pitch = 0;
}
let camMode = 'chase';
let paused = false, over = false, running = false;
let online = null; // PvP state when online
let remote = null, remoteHandle = null, myTeam = 'blue', rivalTeam = 'red';
const ctl = { pitch: 0, roll: 0, yaw: 0, throttle: 0.75, boost: false, brake: false, dodge: 0 };
const dodgeTap = { q: -1e9, e: -1e9 };
let matchSpeed = false;
let last = 0, waveDelay = 0, overTimer = 0;
let mapKey = 'space';

// ---------- starfighter mouse free-look (camera only — the keyboard flies the ship) ----------
const look = { yaw: 0, pitch: 0, lastMove: -1e9, recenter: false };
const LOOK_SENS = 0.0025;
const _lkAxis = new THREE.Vector3(), _lkQ = new THREE.Quaternion(), _lkQ2 = new THREE.Quaternion(), _lkOff = new THREE.Vector3();
function freeLookAllowed() {
  return running && !groundActive && !paused && !over && !!player && player.alive && !(turret && turret.mode === 'PLAYER')
    && !(online && (online.over || online.disconnected)) && (camMode === 'chase' || camMode === 'cockpit');
}
addEventListener('mousemove', (e) => {
  if (!document.pointerLockElement || !freeLookAllowed()) return;
  const dx = e.movementX || 0, dy = e.movementY || 0;
  if (!dx && !dy) return;
  const cockpit = camMode === 'cockpit';
  const maxY = (cockpit ? 120 : 160) * Math.PI / 180, maxP = (cockpit ? 60 : 75) * Math.PI / 180;
  look.yaw = Math.max(-maxY, Math.min(maxY, look.yaw - dx * LOOK_SENS));
  look.pitch = Math.max(-maxP, Math.min(maxP, look.pitch - dy * LOOK_SENS));
  look.lastMove = performance.now();
  look.recenter = false;
});
addEventListener('mousedown', (e) => {
  if (e.button !== 0 || !freeLookAllowed() || document.pointerLockElement) return;
  if (e.target && e.target.closest && e.target.closest('button, .overlay, input')) return;
  try { const r = document.body.requestPointerLock(); if (r && r.catch) r.catch(() => {}); } catch (_) {}
});
// padlock: hold right mouse (or F) to keep the camera looking at the current target
let rmbHeld = false, padT = 0;
const _padM = new THREE.Matrix4(), _padQ = new THREE.Quaternion(), _padUp = new THREE.Vector3();
addEventListener('mousedown', (e) => { if (e.button === 2 && running && !groundActive) rmbHeld = true; });
addEventListener('mouseup', (e) => { if (e.button === 2) rmbHeld = false; });
addEventListener('blur', () => { rmbHeld = false; });
addEventListener('contextmenu', (e) => { if (running && !groundActive) e.preventDefault(); });

// rotate the already-placed camera around the ship (chase) or in place (cockpit)
function applyFreeLook(dt) {
  if (!freeLookAllowed()) { look.yaw = look.pitch = 0; padT = 0; return; }
  const tgt = combat && combat.target && combat.target.alive !== false ? combat.target : null;
  const padWant = (rmbHeld || held('KeyF')) && tgt ? 1 : 0;
  padT += (padWant - padT) * (1 - Math.exp(-7 * dt));
  if (padWant) { look.yaw = look.pitch = 0; look.recenter = false; } // padlock replaces free-look while held
  if (padT > 0.002 && tgt) {
    const cam = world.camera;
    _padUp.set(0, 1, 0).applyQuaternion(player.quaternion);           // keep the ship's up vector
    _padM.lookAt(cam.position, tgt.position, _padUp);
    _padQ.setFromRotationMatrix(_padM);
    cam.quaternion.slerp(_padQ, Math.min(1, padT));
    cam.up.copy(_padUp);
    if (padWant) return;
  }
  const cockpit = camMode === 'cockpit';
  const maxY = (cockpit ? 120 : 160) * Math.PI / 180, maxP = (cockpit ? 60 : 75) * Math.PI / 180;
  look.yaw = Math.max(-maxY, Math.min(maxY, look.yaw)); look.pitch = Math.max(-maxP, Math.min(maxP, look.pitch));
  if (look.recenter || performance.now() - look.lastMove > 1500) {
    const k = Math.exp(-5 * dt);
    look.yaw *= k; look.pitch *= k;
    if (Math.abs(look.yaw) < 1e-3 && Math.abs(look.pitch) < 1e-3) { look.yaw = look.pitch = 0; look.recenter = false; }
  }
  if (!look.yaw && !look.pitch) return;
  const cam = world.camera;
  _lkAxis.set(0, 1, 0).applyQuaternion(player.quaternion);           // ship up
  _lkQ.setFromAxisAngle(_lkAxis, look.yaw);
  _lkAxis.set(1, 0, 0).applyQuaternion(cam.quaternion).applyQuaternion(_lkQ); // camera right (after yaw)
  _lkQ2.setFromAxisAngle(_lkAxis, look.pitch);
  _lkQ.premultiply(_lkQ2);
  if (!cockpit) {
    _lkOff.copy(cam.position).sub(player.position).applyQuaternion(_lkQ);
    cam.position.copy(player.position).add(_lkOff);
    if (mapKey === 'planet') { const gh = world.groundHeight(cam.position.x, cam.position.z) + 3; if (cam.position.y < gh) cam.position.y = gh; }
  }
  cam.quaternion.premultiply(_lkQ);
  cam.up.set(0, 1, 0).applyQuaternion(cam.quaternion);
}

function approach(cur, target, rate, dt) {
  const d = target - cur, step = rate * dt;
  return Math.abs(d) <= step ? target : cur + Math.sign(d) * step;
}

function camModes() {
  const m = ['chase', 'cockpit'];
  if (turret && turret.mode === 'PLAYER') m.push('gunner');
  m.push('free');
  return m;
}

// show/hide a ship's mesh. Prefers toggling the handle's object; falls back to remove/re-add.
function setShipVisible(which, v) {
  const isPlayer = which === 'player';
  const ship = isPlayer ? player : remote;
  let h = isPlayer ? playerHandle : remoteHandle;
  const obj = h && (h.group || h.mesh || h.root || h.object || (h.isObject3D ? h : null));
  if (obj && obj.isObject3D) { obj.visible = v; if (h.trail) h.trail.visible = v; return; }
  if (!v && h) { try { world.removeAircraft(h); } catch (e) { console.warn(e); } h = null; }
  else if (v && !h) h = world.addAircraft(ship, isPlayer ? myTeam : rivalTeam);
  if (isPlayer) playerHandle = h;
  else {
    remoteHandle = h;
    const r = combat && combat.remotes && combat.remotes.find(x => x.fm === remote);
    if (r) r.handle = h;
  }
}

let gameToken = 0, frameNo = 0, remoteShown = true;
const playerHist = new PoseHistory();
function turretExtras() {
  return turret ? { turretYaw: turret.bYaw, turretPitch: turret.bPitch, turretFiring: !!turret.firing } : { turretYaw: 0, turretPitch: 0, turretFiring: false };
}

function startGame(opts) {
  $('menu').classList.add('hidden');
  running = true;
  over = false; paused = false; overTimer = 0; waveDelay = 0; frameNo = 0; camMode = 'chase';
  playerHist.clear();
  mapKey = settings.map;
  if (!opts.online && settings.mission !== 'free') mapKey = 'space'; // story missions are fought in deep space
  const seed = opts.online ? opts.seed : 1337;
  world = new SpaceWorld($('game'), mapKey, seed);
  const env = {
    map: mapKey,
    groundHeightFn: (x, z) => world.groundHeight(x, z),
    collideFn: (p, r) => world.collide(p, r),
  };
  if (opts.online) {
    myTeam = opts.isHost ? 'blue' : 'red';
    rivalTeam = opts.isHost ? 'red' : 'blue';
  } else { myTeam = 'blue'; rivalTeam = 'red'; }
  const sp = pickSpawn(myTeam, null);
  player = new ShipModel(settings.ship, sp.position.clone(), sp.quaternion.clone(), env);
  player.team = myTeam;
  player.throttle = ctl.throttle;
  playerHandle = world.addAircraft(player, myTeam);
  combat = new Combat(world, player, { difficulty: settings.difficulty, map: mapKey, ai: !opts.online,
    aimAssistDeg: ({ HIGH: 8, LOW: 4, OFF: 0 })[settings.assist] ?? 8 });
  matchSpeed = false;
  combat.onEvent = onCombatEvent;
  hud = new HUD($('game'));

  if (opts.online) {
    online = {
      isHost: opts.isHost, me: 0, rival: 0, killsToWin: opts.killsToWin || 5,
      rivalName: sanitizeName(opts.rivalName || 'RIVAL', 'RIVAL'), respawnAt: 0, dead: false,
      over: false, rematchMe: false, rematchThem: false, myDeaths: 0, rejected: 0, accepted: 0,
    };
    remote = new RemoteShip(SHIPS[opts.rivalShip] ? opts.rivalShip : 'TALON', { team: rivalTeam, name: online.rivalName, groundHeightFn: env.groundHeightFn,
      timing: net ? net.timing('state') : undefined });
    remoteShown = true;
    remote.team = rivalTeam;
    remote.displayName = online.rivalName;
    const rsp = pickSpawn(rivalTeam, null);
    remote.position.copy(rsp.position); remote.quaternion.copy(rsp.quaternion);
    remoteHandle = world.addAircraft(remote, rivalTeam);
    combat.addRemote(remote, remoteHandle);
    combat.message(`DUEL vs ${online.rivalName.toUpperCase()} — FIRST TO ${online.killsToWin}`);
  } else if (settings.mission === 'severance' || settings.mission === 'gauntlet') {
    // story missions: created after onEvent is set (they wrap it); they spawn their own ships
    const hooks = { respawn: respawnForMission, restart, menu: changeShip };
    const Cls = settings.mission === 'severance' ? SeveranceCampaign : AceGauntlet;
    mission = new Cls({ world, combat, player, audio, hooks, difficulty: settings.difficulty });
  } else {
    combat.wave = 1;
    combat.spawnWave(settings.count);
  }

  if (player.spec.hasTurret && settings.gunner !== 'OFF') {
    turret = new Turret(world, combat, player, settings.gunner);
    if (remote) turret.extraTargets = [remote];
    turret.onPreFire = () => { sawFireEvent = false; };
    turret.onFire = (o, d, v, c) => { if (!sawFireEvent) sendFire(o, d, v, c, true); };
  }
  warmUpGPU();
  last = performance.now();
  const tok = ++gameToken;
  const step = (t) => { if (tok !== gameToken) return; requestAnimationFrame(step); loop(t); };
  requestAnimationFrame(step);
}

/** Dispose the starfighter match (world, HUD, combat, turret) so the lobby / menu can start another without a reload. */
function teardownStarfighter() {
  gameToken++;
  running = false;
  disposeMission();
  try { if (turret) { turret.mode = 'OFF'; if (turret.canvas) turret.canvas.remove(); if (turret.group && world) world.scene.remove(turret.group); } } catch (e) { console.warn(e); }
  try { if (combat) combat.dispose(); } catch (e) { console.warn(e); }
  try { if (hud) hud.dispose(); } catch (e) { console.warn(e); }
  try { if (world) world.dispose(); } catch (e) { console.warn(e); }
  world = combat = hud = player = playerHandle = remote = remoteHandle = turret = null;
  online = null; over = false; paused = false; overTimer = 0; camMode = 'chase';
  look.yaw = look.pitch = 0; matchSpeed = false;
  for (const id of ['results', 'discon', 'pauseNote', 'endscreen']) $(id).classList.add('hidden');
  $('killfeed').replaceChildren();
  keys.clear();
  document.body.style.cursor = '';
  if (document.pointerLockElement) document.exitPointerLock();
}

// spawn point for team; if `avoid` given, the one farthest from it
function pickSpawn(team, avoid) {
  let pts = [];
  try { pts = world.spawnPoints(team) || []; } catch (e) { console.warn(e); }
  if (!pts.length) {
    const z = team === 'blue' ? 1500 : -1500;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), team === 'blue' ? 0 : Math.PI);
    return { position: new THREE.Vector3(0, mapKey === 'planet' ? 1500 : 0, z), quaternion: q };
  }
  if (!avoid) return pts[0];
  let best = pts[0], bd = -1;
  for (const p of pts) { const d = p.position.distanceToSquared(avoid); if (d > bd) { bd = d; best = p; } }
  return best;
}

// ---------- shooting feedback ----------
let hmTimer = null;
function flashHitmarker(kind) {
  const el = $('hitmarker');
  el.classList.toggle('kill', kind === 'kill');
  el.classList.toggle('shield', kind === 'shield');
  el.classList.add('on');
  clearTimeout(hmTimer);
  hmTimer = setTimeout(() => el.classList.remove('on'), kind === 'kill' ? 350 : 70);
}
let dmgTimer = null;
function damageFlash(shield, strong) {
  const f = $('dmgflash');
  f.classList.toggle('shield', !!shield);
  f.classList.add('on');
  clearTimeout(dmgTimer);
  dmgTimer = setTimeout(() => f.classList.remove('on'), strong ? 250 : 70);
}
function killPopup(title, sub, bad) {
  const el = document.createElement('div');
  el.className = 'kpop' + (bad ? ' bad' : '');
  const sm = document.createElement('small');
  sm.textContent = sub;
  el.append(document.createTextNode(title), sm); // names come from the network — never innerHTML
  $('killfeed').replaceChildren(el);
}
const v3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);
const arr3 = (v) => [Math.round(v.x * 100) / 100, Math.round(v.y * 100) / 100, Math.round(v.z * 100) / 100];
const faction = (spec) => (spec && spec.faction) || 'accord';

let sawFireEvent = false;
function sendFire(origin, dir, inheritVel, color, playSound) {
  if (playSound) audio.laser(faction(player.spec), 0.8);
  if (online && net) net.send('fire', { o: arr3(origin), d: [dir.x, dir.y, dir.z].map(x => Math.round(x * 1e4) / 1e4), iv: arr3(inheritVel || new THREE.Vector3()), c: color });
}

let hitSoundT = 0;
function onCombatEvent(type, d) {
  const dist = d && d.pos && world ? d.pos.distanceTo(world.camera.position) : 1000;
  switch (type) {
    case 'fire':
      sawFireEvent = true;
      sendFire(d.origin, d.dir, d.inheritVel, d.color, true);
      break;
    case 'hit':
      if (d && d.remote) break; // handled by 'remoteHit'
      flashHitmarker(d && d.shield ? 'shield' : 'hit');
      if (performance.now() - hitSoundT > 60) { hitSoundT = performance.now(); d && d.shield ? audio.shieldHitOut() : audio.hit(); }
      break;
    case 'remoteHit':
      flashHitmarker(d.shield ? 'shield' : 'hit');
      if (performance.now() - hitSoundT > 60) { hitSoundT = performance.now(); d.shield ? audio.shieldHitOut() : audio.hit(); }
      // lag compensation: rt = the rival's own clock time of the pose we were looking at (it rewinds its history to check)
      if (net && online && remote && remote.alive) net.send('hit', { dmg: d.dmg, pos: arr3(d.pos || remote.position), rt: Number.isFinite(remote.renderT) ? Math.round(remote.renderT) : undefined });
      break;
    case 'kill': {
      flashHitmarker('kill'); audio.explosion(1.2, dist); audio.kill(d.streak || 1);
      const name = (d.fm && d.fm.spec && (d.fm.spec.name || d.fm.spec.key)) || 'HOSTILE';
      const streak = d.streak >= 2 ? ` · ${['', '', 'DOUBLE', 'TRIPLE', 'QUAD'][d.streak] || d.streak + 'x'} KILL` : '';
      killPopup(`${String(name).toUpperCase()} DOWN`, `CONFIRMED KILL${streak}${d.points ? ' · +' + d.points : ''}`);
      break;
    }
    case 'enemyFire': {
      if (!d || !d.pos) break;
      const ed = d.pos.distanceTo(world.camera.position);
      if (ed < 2000) audio.laser(faction(d.fm && d.fm.spec), Math.min(0.6, 250 / Math.max(150, ed)));
      break;
    }
    case 'playerHit':
      audio.playerHit(!!(d && d.shield));
      damageFlash(d && d.shield, false);
      break;
  }
}

// ---------- online messages ----------
function onNetMessage(type, p, from) {
  // lobby-level messages work in every phase (lobby, starfighter, ground, duel)
  switch (type) {
    case 'chat': onChat(p, from); return;
    case 'hello':
      if (lobby && from && !lobby.players.has(from)) { lobby.players.set(from, cleanRemoteLobby({ ...p, ready: false, inLobby: true })); if (lobby.phase === 'room') renderLobby(); }
      return;
    case 'lobby':
      if (lobby && from) {
        const prev = lobby.players.get(from);
        const np = cleanRemoteLobby(p);
        if (prev) { np.st = prev.st; np.ping = prev.ping; np.path = prev.path; }
        lobby.players.set(from, np);
        if (lobby.phase === 'room') renderLobby();
      }
      return;
    case 'settings':
      if (lobby && !lobby.isHost && from === 'p0') { lobby.settings = cleanSettings(p); if (lobby.phase === 'room') renderLobby(); }
      return;
    case 'start': {
      if (!lobby || lobby.isHost || from !== 'p0' || lobby.phase !== 'room' || lobby.mismatch || running || groundActive || duelActive) return;
      lobby.settings = cleanSettings(p && p.settings ? p.settings : lobby.settings);
      const roster = cleanRoster(p && p.roster);
      // multi-player rosters list who plays; a player who wasn't in the lobby at START stays behind (and can join late)
      if (roster && net && net.myId && !roster.some((r) => r.id === net.myId)) { lobbySys('A match started without you — you can join it in progress.'); renderLobby(); return; }
      launchMatch(roster, !!(p && p.late));
      return;
    }
    case 'latejoin':
      if (lobby && lobby.isHost && from && duelActive && duelRef && duelRef.addLatePlayer) {
        const roster = duelRef.addLatePlayer(from, playerName(from));
        if (roster) net.send('start', { settings: lobby.settings, roster, late: 1 }, from);
      }
      return;
  }
  if (groundActive || duelActive) return; // groundmode.js / duel.js listen to the net themselves
  if (!running || !online) return;
  switch (type) {
    case 'state':
      remote.pushState(p, performance.now());
      break;
    case 'fire': {
      if (!p || !p.o || !p.d) break;
      const o = v3(p.o), dir = v3(p.d).normalize(), iv = p.iv ? v3(p.iv) : new THREE.Vector3();
      combat.showRemoteBolt(o, dir, iv, p.c != null ? p.c : remote.spec.laserColor);
      const dd = o.distanceTo(world.camera.position);
      if (dd < 2500) audio.laser(faction(remote.spec), Math.min(0.8, 300 / Math.max(150, dd)));
      break;
    }
    case 'hit': {
      if (!player.alive || !p) break;
      const pos = Array.isArray(p.pos) ? v3(p.pos) : player.position.clone();
      // shooter-favoured lag compensation with limits: rewind our own pose history to what the shooter saw (≤ 200 ms)
      // and only reject claims that are impossible (hit point far from where we were).
      const tol = (player.spec.length || 14) * 0.55 + 12;
      const chk = validateHit(playerHist, [pos.x, pos.y, pos.z], typeof p.rt === 'number' ? p.rt : undefined, performance.now(), tol);
      if (!chk.ok) { online.rejected++; break; }
      online.accepted++;
      const res = player.damage(+p.dmg || 0, pos) || {}; // hit position -> directional shields
      const shield = (res.shield || 0) > 0 && !(res.hull > 0);
      if (shield) { if (world.shieldFlash) world.shieldFlash(playerHandle || player, pos); }
      else world.spawnSparks(pos);
      audio.playerHit(shield);
      damageFlash(shield, !shield);
      break;
    }
    case 'died':
      onRivalDied(p && p.by);
      break;
    case 'respawn':
      remote.alive = true;
      break;
    case 'sync':
      // after a reconnect: the rival re-asserts how often it died (= our score)
      if (p && Number.isFinite(+p.deaths) && !online.over) { online.me = Math.max(0, +p.deaths | 0); checkWin(); }
      break;
    case 'left':
      onRivalLeft();
      break;
  }
}

function onRivalDied(by) {
  if (!remote) return;
  world.spawnExplosion(remote.position.clone(), 1.6);
  audio.explosion(1.4, remote.position.distanceTo(world.camera.position));
  remote.alive = false;
  if (online.over) return;
  online.me++;
  flashHitmarker('kill'); audio.kill(1);
  killPopup('RIVAL DOWN', `${online.rivalName.toUpperCase()} ${by === 'crash' ? 'CRASHED' : 'DESTROYED'} · ${online.me} – ${online.rival}`);
  checkWin();
}

function onPlayerDied() {
  const by = player.crashed ? 'crash' : 'laser';
  if (net) net.send('died', { by });
  world.spawnExplosion(player.position.clone(), 2);
  audio.explosion(2, 50);
  setShipVisible('player', false);
  online.dead = true;
  online.respawnAt = performance.now() + 3000;
  if (!online.over) {
    online.rival++;
    online.myDeaths++;
    killPopup('YOU WERE DESTROYED', `${by === 'crash' ? 'COLLISION' : online.rivalName.toUpperCase() + ' SCORES'} · ${online.me} – ${online.rival}`, true);
    checkWin();
  }
}

function respawnPlayer() {
  const sp = pickSpawn(myTeam, remote && remote.position);
  player.respawn(sp.position.clone(), sp.quaternion.clone());
  ctl.throttle = 0.75; player.throttle = 0.75;
  setShipVisible('player', true);
  playerHist.clear();
  online.dead = false;
  if (camMode === 'free') camMode = 'chase';
  if (turret) turret.setCameraMode(camMode);
  if (net) net.send('respawn', {});
}

function showResults(title, color, lines) {
  const t = $('resTitle');
  t.textContent = title;
  t.style.color = color;
  const st = $('resStats');
  st.replaceChildren();
  lines.forEach(([text, dim], i) => {
    if (i) st.appendChild(document.createElement('br'));
    const sp = document.createElement('span'); sp.textContent = text; if (dim) sp.style.color = 'var(--dim)'; st.appendChild(sp);
  });
  $('rematchBtn').disabled = false; $('rematchBtn').textContent = 'BACK TO LOBBY';
  $('rematchStatus').textContent = 'REMATCH FROM THE LOBBY — BOTH PLAYERS READY UP';
  $('results').classList.remove('hidden');
  document.body.style.cursor = '';
  if (document.pointerLockElement) document.exitPointerLock();
  chat.close();
}

function checkWin() {
  const k = online.killsToWin;
  if (online.me < k && online.rival < k) return;
  online.over = true;
  const won = online.me >= k;
  won ? audio.victory() : audio.defeat();
  showResults(won ? 'VICTORY' : 'DEFEAT', won ? 'var(--amber)' : 'var(--red)', [
    [`YOU ${online.me} – ${online.rival} ${online.rivalName.toUpperCase()}`], [`${player.spec.name} vs ${remote.spec.name}`, true]]);
}

function onRivalLeft() {
  if (!online || online.over) return;
  online.over = true;
  showResults('RIVAL LEFT', 'var(--amber)', [[`${online.rivalName.toUpperCase()} LEFT THE MATCH`], [`SCORE ${online.me} – ${online.rival}`, true]]);
}

function onDisconnected(reason) {
  recon.hide();
  if (lobby && net && net.isHost && net.state !== 'closed' && !running && !groundActive && !duelActive) { renderLobby(); return; } // a guest left: the room stays open
  if (lobby && !running && !groundActive && !duelActive) {
    if (!lobbyCancelled) { lobbyError('Connection lost' + (reason ? ': ' + reason : '.')); lobbySys('The connection is gone — LEAVE and host / join again.'); }
    lobby.me.ready = false;
    renderLobby();
    return;
  }
  if (groundActive || duelActive) return; // handled inside groundmode.js / duel.js
  if (!running || !online) return;
  online.disconnected = true;
  chat.setEnabled(false);
  $('disconTitle').textContent = 'RIVAL DISCONNECTED';
  $('disconMsg').textContent = (reason || 'The connection to your rival was lost.') + ' Reconnecting did not succeed within 20 s.';
  $('discon').classList.remove('hidden');
  $('results').classList.add('hidden');
  document.body.style.cursor = '';
  if (document.pointerLockElement) document.exitPointerLock();
}

// Compile every shader and upload every texture up front, including hidden objects.
// Otherwise the GPU compiles them the first time they come into view -> multi-hundred-ms freezes.
function warmUpGPU() {
  const hidden = [];
  const textures = new Set();
  world.scene.traverse((o) => {
    if (!o.visible) { hidden.push(o); o.visible = true; }
    const mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
    for (const m of mats) for (const k in m) { const v = m[k]; if (v && v.isTexture) textures.add(v); }
  });
  try {
    world.renderer.compile(world.scene, world.camera);
    for (const t of textures) world.renderer.initTexture(t);
    world.render();
  } catch (e) { console.warn('warm-up failed', e); }
  for (const o of hidden) o.visible = false;
}

// small FPS readout (bottom-right corner)
const fpsEl = Object.assign(document.createElement('div'), { id: 'fps' });
Object.assign(fpsEl.style, { position: 'fixed', right: '8px', bottom: '4px', font: '11px ui-monospace,monospace', color: '#a8916a', zIndex: 11, pointerEvents: 'none' });
document.body.appendChild(fpsEl);
let fpsFrames = 0, fpsT = 0, worstMs = 0;
function tickFps(ms) {
  fpsFrames++; fpsT += ms; worstMs = Math.max(worstMs, ms);
  if (fpsT >= 1000) { fpsEl.textContent = `${Math.round(fpsFrames * 1000 / fpsT)} FPS · worst ${Math.round(worstMs)}ms`; fpsFrames = 0; fpsT = 0; worstMs = 0; }
}

function endGame(won) {
  if (over) return;
  over = true;
  document.body.style.cursor = '';
  const t = $('endTitle');
  t.textContent = won ? 'MISSION COMPLETE' : (player.crashed ? 'HULL BREACH' : 'SHIP DESTROYED');
  t.style.color = won ? 'var(--amber)' : 'var(--red)';
  $('endStats').innerHTML = `Starfighter: ${player.spec.name}<br>Score: ${combat.score} · Kills: ${combat.kills} · Waves survived: ${Math.max(0, (combat.wave || 1) - (won ? 0 : 1))}`;
  $('endscreen').classList.remove('hidden');
}

function loop(now) {
  tickFps(now - last);
  frameNo++;
  if (frameNo === 6 && online && net) net.announceHold(0); // warm-up done: our silence counts again
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;

  if (hit('KeyP', 'Escape') && !over) setPaused(!paused);
  if (hit('KeyR') && !online) restart();
  if (hit('KeyM')) audio.muted = !audio.muted;
  if (hit('KeyC')) { const m = camModes(); camMode = m[(m.indexOf(camMode) + 1) % m.length]; if (turret) turret.setCameraMode(camMode); }
  if (hit('KeyG') && turret) { turret.cycleMode(); if (camMode === 'gunner' && turret.mode !== 'PLAYER') { camMode = 'chase'; turret.setCameraMode(camMode); } }
  if (paused && !online) { pressed.clear(); world.render(); return; }
  // story-mission card (briefing / ace intro / retry / results) is up: hold the sim, keep rendering
  if (mission && mission.blocking) {
    mission.update(0);
    world.updateCamera(player, player.alive ? (camMode === 'gunner' ? 'chase' : camMode) : 'free', dt);
    world.render();
    hud.canvas.style.display = 'none';
    pressed.clear();
    return;
  }

  // controls: simple non-inverted keys. W/S nose up/down, A/D yaw, Q/E roll. Snappy ramp-up, near-instant release.
  const ctrlHeld = held('ControlLeft', 'ControlRight');
  ctl.brake = held('KeyZ') || (ctrlHeld && held('KeyS'));               // air brake (ships.js reads controls.brake)
  const tp = (held('KeyW', 'ArrowUp') ? 1 : 0) - ((held('KeyS') && !ctrlHeld) || held('ArrowDown') ? 1 : 0);
  // evasive roll: double-tap Q (left) / E (right) within 0.25 s; ships.js applies the cooldown
  ctl.dodge = 0;
  const tnow = performance.now();
  if (hit('KeyQ')) { if (tnow - dodgeTap.q < 250) { ctl.dodge = -1; dodgeTap.q = -1e9; } else dodgeTap.q = tnow; }
  if (hit('KeyE')) { if (tnow - dodgeTap.e < 250) { ctl.dodge = 1; dodgeTap.e = -1e9; } else dodgeTap.e = tnow; }
  const ty = (held('KeyD', 'ArrowRight') ? 1 : 0) - (held('KeyA', 'ArrowLeft') ? 1 : 0);
  let tr = (held('KeyE') ? 1 : 0) - (held('KeyQ') ? 1 : 0);
  if (tr === 0 && mapKey === 'planet' && player.alive) {
    tr = Math.max(-0.7, Math.min(0.7, -(player.rollAngle || 0) * Math.PI / 180 * 1.5)); // auto wings-level
  }
  ctl.pitch = approach(ctl.pitch, tp, tp === 0 ? 40 : 10, dt);
  ctl.yaw = approach(ctl.yaw, ty, ty === 0 ? 40 : 10, dt);
  ctl.roll = approach(ctl.roll, tr, (held('KeyQ', 'KeyE') || tr !== 0) ? 10 : 40, dt);
  if (held('ShiftLeft', 'ShiftRight')) ctl.throttle = Math.min(1, ctl.throttle + 0.5 * dt);
  if (ctrlHeld && !held('KeyS')) ctl.throttle = Math.max(0, ctl.throttle - 0.5 * dt);
  ctl.boost = held('Tab', 'KeyB');

  // match speed (X): hold the target's speed so you can sit on its tail
  if (hit('KeyX')) { matchSpeed = !matchSpeed; combat.message(matchSpeed ? 'SPEED MATCH ON' : 'SPEED MATCH OFF'); }
  if (held('ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight') && matchSpeed) { matchSpeed = false; combat.message('SPEED MATCH OFF'); }
  if (matchSpeed && combat.target && combat.target.alive !== false) {
    const ts = combat.target.velocity ? combat.target.velocity.length() : 0;
    const want = Math.max(0.1, Math.min(1, ts / (player.spec.maxSpeed || 200)));
    ctl.throttle += (want - ctl.throttle) * Math.min(1, 3 * dt);
  }

  if (player.alive) player.update(dt, ctl);
  if (mission) mission.update(dt);

  if (online) {
    const tnow = performance.now();
    if (remote) {
      remote.update(tnow);
      if (remote.alive !== remoteShown) { remoteShown = remote.alive; setShipVisible('remote', remoteShown); }
    }
    if (player.alive) playerHist.record(tnow, player.position.x, player.position.y, player.position.z);
    if (net) net.sendState(player, turretExtras());
    if (!player.alive && !online.dead) onPlayerDied();
    if (online.dead && !online.over) {
      if (performance.now() >= online.respawnAt) respawnPlayer();
    }
  }

  combat.update(dt, {
    gun: player.alive && held('Space'),
    missile: false,
    flare: false,
    cycleTarget: hit('KeyT'),
  });

  if (!online) {
    // waves
    if (!mission && !over && player.alive && combat.allEnemiesDead()) {
      waveDelay += dt;
      if (waveDelay > 4) {
        waveDelay = 0;
        combat.wave = (combat.wave || 1) + 1;
        combat.message(`WAVE ${combat.wave} INBOUND`);
        combat.spawnWave(Math.min(6, settings.count + combat.wave - 1));
      }
    }
    if (!player.alive && !over) {
      if (overTimer === 0) {
        audio.explosion(2, 50); camMode = 'free'; if (turret) turret.setCameraMode('free');
        world.spawnExplosion(player.position.clone(), 2); setShipVisible('player', false);
      }
      overTimer += dt;
      if (mission && mission.handlesDeath) { if (overTimer > 2.2 && !missionDeathSent) { missionDeathSent = true; mission.onPlayerDeath(); } }
      else if (overTimer > 2.5) endGame(false);
    }
  }

  world.update(dt);
  const viewMode = camMode === 'gunner' ? 'chase' : (!player.alive ? 'free' : camMode);
  world.updateCamera(player, viewMode, dt, combat.target ? combat.target.position : undefined);
  if (hit('KeyV')) look.recenter = true;
  applyFreeLook(dt);
  if (camMode === 'gunner' && player.alive && turret) turret.applyGunnerCamera(world.camera);
  world.camera.updateMatrixWorld();
  if (turret) turret.update(dt, world.camera);
  world.render();
  hud.canvas.style.display = camMode === 'gunner' ? 'none' : '';
  hud.update(player, combat, world.camera, camMode, {
    map: mapKey,
    pvp: online ? { me: online.me, rival: online.rival, killsToWin: online.killsToWin, rivalName: online.rivalName, ping: net ? net.ping : null,
      path: net ? (net.state === 'reconnecting' ? 'RECONNECTING' : net.path ? net.path.type : null) : null } : null,
    turret: turret && turret.mode !== 'OFF' ? { heat: turret.heat, mode: turret.mode, overheated: turret.overheated } : null,
    respawnIn: online && online.dead && !online.over ? (online.respawnAt - performance.now()) / 1000 : null,
    remotes: remote ? [remote] : [],
    mission: !!mission,
  });
  if (turret) turret.draw(world.camera);
  document.body.style.cursor = (turret && turret.mode === 'PLAYER' && player.alive && !paused && !(online && (online.over || online.disconnected))) ? 'none' : '';
  audio.update(player, combat, held('Space') || (turret && turret.firing));
  pressed.clear();
}

buildMenu();
let auto = false;
try { auto = !!sessionStorage.getItem('starfall-autostart'); sessionStorage.removeItem('starfall-autostart'); } catch (_) {}
if (!bootInvite() && auto && settings.mode !== 'online' && settings.game !== 'ground') startGame({ online: false });

// F3 net graph data
netGraph.source = () => {
  if (!net || net.state === 'idle') return null;
  const s = net.netStats();
  if (s.isHost && s.peers && s.peers.length > 1) s.peerLines = s.peers.map((x) => `${x.id} ${String(x.name).slice(0, 10).padEnd(10)} ${String(x.ping).padStart(4)} ms ${x.path || '…'}${x.state !== 'open' ? ' ' + x.state.toUpperCase() : ''} ↑${Math.round(x.outBps / 102.4) / 10}K`);
  if (running && online && remote) s.extra = `RIVAL  ${remote.interpMode} · err ${remote.smoother.magnitude.toFixed(2)} m · hits ok ${online.accepted} / rejected ${online.rejected}`;
  else if (groundActive && window.__ground && window.__ground.netExtra) s.extra = window.__ground.netExtra();
  else if (duelActive && window.__duel && window.__duel.netExtra) s.extra = window.__duel.netExtra();
  return s;
};

// test hook (headless verification)
window.__starfall = { get lobby() { return lobby; }, chat, netGraph, recon, icePanel, Net, returnToLobby, sendChat, hostGame, joinGame, get running() { return running; },
  get mission() { return mission; }, look, launchGround, launchDuel, get duelActive() { return duelActive; }, get groundActive() { return groundActive; }, get player() { return player; }, get combat() { return combat; }, get world() { return world; }, get remote() { return remote; }, get online() { return online; }, get net() { return net; }, settings, startGame };

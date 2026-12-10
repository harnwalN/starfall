// bottactics.js — STARFALL: GROUND ASSAULT v3 bot tactics, mixed into Battle (infantry.js):
//   multi-level routing (grid -> graph entry -> stairs / ladders / ziplines / drops), perches (windows, doorways, roofs,
//   sky-bridges, mesa nests) for defenders and overwatch, flanking through buildings, cover-to-cover advances under fire,
//   suppression response, gadget use (barrier / ion lance / grapple / tripmines), ally revives, retreat-to-heal,
//   supply-drop races, artillery avoidance, and squad call-outs ("ENEMY ON THE ROOF AT C").
import * as THREE from 'three';
import { NavGraph } from './groundnav.js';
import { REVIVE } from './gadgets.js';
import { WEAPONS } from './weapons.js';

const INF = 1e9;
const ENEMY = { blue: 'red', red: 'blue' };
const rand = (a, b) => a + Math.random() * (b - a);
const yawTo = (dx, dz) => Math.atan2(-dx, -dz);
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();
const LONG = new Set(['dmr', 'sniper', 'rail']);

export const tacticMethods = {
  // ============================================================================================ setup
  _navInit() {
    const L = this.world.layout;
    this.graph = new NavGraph(L || null);
    this.graph.setGrid((x, z) => this._freeAt(x, z));
    this._perchByPoint = new Map();
    this._perchClaim = new Map();       // node id -> bot
    this._badNode = new Map();          // node id -> until time
    this._callT = { blue: -99, red: -99 };
    this._callSeen = new Map();
    this._callLog = [];
    const tmpA = new THREE.Vector3(), tmpB = new THREE.Vector3();
    // forward reachability from the ground grid (and a way back down)
    const G = this.graph, q = [];
    for (const nd of G.nodes) { nd.fromGrid = !!nd.gridOk; if (nd.gridOk) q.push(nd.id); }
    while (q.length) { const a = q.pop(); for (const l of G.nodes[a].links) if (!G.nodes[l.to].fromGrid) { G.nodes[l.to].fromGrid = true; q.push(l.to); } }
    const reachable = (id) => G.nodes[id].fromGrid && G.exitDist[id] < INF;
    for (const p of this.points) {
      const list = [];
      for (const nd of this.graph.perches()) {
        const d = Math.hypot(nd.x - p.position.x, nd.z - p.position.z);
        if (d > 110) continue;
        const fx = (p.position.x - nd.x) / (d || 1), fz = (p.position.z - nd.z) / (d || 1);
        if (fx * nd.perch.dx + fz * nd.perch.dz < -0.1 && d > 10) continue;
        if (!reachable(nd.id)) continue;
        // overlooks the capture zone: clear line to the centre or to a spot on its rim
        tmpA.set(nd.x + nd.perch.dx * 0.6, nd.y + 1.45, nd.z + nd.perch.dz * 0.6);
        let seen = 0;
        for (const [ox, oz] of [[0, 0], [7, 0], [-7, 0], [0, 7], [0, -7]]) {
          tmpB.set(p.position.x + ox, this._groundAt(p.position.x + ox, p.position.z + oz) + 1.0, p.position.z + oz);
          if (this.world.lineOfSight(tmpA, tmpB)) seen++;
        }
        if (!seen) continue;
        list.push({ node: nd, d, elev: nd.y - this.world.heightAt(nd.x, nd.z), seen });
      }
      this._perchByPoint.set(p.id, list);
    }
    this._clusterFields = new Map();
    for (const c of (L && L.perchClusters) || []) this._clusterField(c.id);   // precompute (no mid-match hitches)
  },
  /** Flow field toward a perch cluster's grid entries (lazy). */
  _clusterField(cid) {
    if (cid == null || cid < 0) return null;
    if (this._clusterFields.has(cid)) return this._clusterFields.get(cid);
    const seeds = this.graph.nodes.filter((nd) => nd.gridOk && nd.cluster === cid);
    let f = null;
    if (seeds.length) {
      const N = this.nav.nx * this.nav.nz;
      this._heap = { idx: new Int32Array(N * 8 + 16), key: new Float32Array(N * 8 + 16), n: 0 };
      f = this._dijkstraSeeds(seeds.map((s) => this._cellIndex(s.x, s.z)).filter((k) => k >= 0));
      this._heap = null;
    }
    this._clusterFields.set(cid, f);
    return f;
  },
  /** Flow field to one grid entry node (lazy, LRU of 24). */
  _entryField(E) {
    if (!this._entryFields) this._entryFields = new Map();
    let f = this._entryFields.get(E.id);
    if (f) return f;
    const N = this.nav.nx * this.nav.nz;
    if (!this._eheap) this._eheap = { idx: new Int32Array(N * 8 + 16), key: new Float32Array(N * 8 + 16), n: 0 };
    const keep = this._heap; this._heap = this._eheap;
    const k = this._cellIndex(E.x, E.z);
    f = k >= 0 ? this._dijkstraSeeds([k], 34) : null;   // local field (≤ ~70 m of walking)
    this._heap = keep;
    if (this._entryFields.size >= 24) this._entryFields.delete(this._entryFields.keys().next().value);
    this._entryFields.set(E.id, f);
    return f;
  },
  _dijkstraSeeds(cells, maxCost = Infinity) {
    const { nx, nz, blocked } = this.nav;
    const dist = new Float32Array(nx * nz).fill(Infinity);
    const H = this._heap; H.n = 0;
    const push = (i, k) => { let n = H.n++; while (n > 0) { const p = (n - 1) >> 1; if (H.key[p] <= k) break; H.idx[n] = H.idx[p]; H.key[n] = H.key[p]; n = p; } H.idx[n] = i; H.key[n] = k; };
    const pop = () => { const top = H.idx[0]; const n = --H.n; if (n > 0) { const li = H.idx[n], lk = H.key[n]; let i = 0; for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && H.key[c + 1] < H.key[c]) c++; if (H.key[c] >= lk) break; H.idx[i] = H.idx[c]; H.key[i] = H.key[c]; i = c; } H.idx[i] = li; H.key[i] = lk; } return top; };
    for (const k of cells) if (!blocked[k]) { dist[k] = 0; push(k, 0); }
    while (H.n > 0) {
      const k0 = H.key[0], k = pop();
      if (k0 > dist[k]) continue;
      if (k0 > maxCost) break;
      const i = k % nx, j = (k / nx) | 0;
      for (let dj = -1; dj <= 1; dj++) { const jj = j + dj; if (jj < 0 || jj >= nz) continue; for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue; const ii = i + di; if (ii < 0 || ii >= nx) continue; const n = jj * nx + ii;
        if (blocked[n] || (di && dj && (blocked[j * nx + ii] || blocked[jj * nx + i]))) continue;
        const nd = dist[k] + (di && dj ? Math.SQRT2 : 1); if (nd < dist[n]) { dist[n] = nd; push(n, nd); }
      } }
    }
    return dist;
  },

  // ============================================================================================ places / call-outs
  /** Human-readable location: "AT C", "IN THE OUTPOST", "AT THE RELAY TOWERS" … */
  placeName(x, z, y = null) {
    const L = this.world.layout;
    for (const d of (L && L.districts) || []) if (Math.abs(x - d.x) < d.hx && Math.abs(z - d.z) < d.hz) return 'THE OUTPOST';
    let best = null, bd = 1e9;
    for (const p of this.points) { const d = Math.hypot(p.position.x - x, p.position.z - z); if (d < bd) { bd = d; best = p; } }
    if (best && bd < 26) return 'POINT ' + best.id;
    for (const c of (L && L.perchClusters) || []) if (Math.hypot(c.x - x, c.z - z) < c.r) return 'THE ' + c.name;
    return best ? (bd < 70 ? 'NEAR ' + best.id : 'BETWEEN THE LINES') : 'OUT THERE';
  },
  _callout(team, text, key = text, cd = 6) {
    if (!this.authority) return;
    if (this.time - (this._callT[team] ?? -99) < cd) return;
    if (this.time - (this._callSeen.get(team + key) ?? -99) < 22) return;
    this._callT[team] = this.time; this._callSeen.set(team + key, this.time);
    if (this._callSeen.size > 200) this._callSeen.clear();
    this._callLog.push([team === 'blue' ? 0 : 1, text]);
    if (this._callLog.length > 6) this._callLog.shift();
    this._emit('callout', { team, text });
  },
  _describeContact(s, t) {
    const gy = this.world.heightAt(t.position.x, t.position.z);
    const elev = t.position.y - gy;
    const place = this.placeName(t.position.x, t.position.z, t.position.y);
    const at = place.startsWith('POINT ') ? 'AT ' + place.slice(6) : place.startsWith('NEAR') || place.startsWith('BETWEEN') || place.startsWith('OUT') ? place : 'IN ' + place;
    let who = 'ENEMY';
    if (t.vehicle) return { text: `ENEMY ${String(t.vehicle.def && t.vehicle.def.name || 'VEHICLE').toUpperCase()} ${at}`, key: 'veh' + place };
    const wk = t.weaponKey;
    if (wk === 'sniper' || wk === 'dmr') who = 'SNIPER';
    else if (t.classKey === 'HEAVY') who = 'ENEMY HEAVY';
    let where = at;
    if (elev > 5) where = 'ON THE ROOF ' + at; else if (elev > 2.2) where = 'UPSTAIRS ' + at;
    else if (t.anim && t.anim.zip) where = 'ON THE ZIPLINE ' + at;
    return { text: `${who} ${where}`, key: who + where };
  },

  // ============================================================================================ suppression
  /** Near-miss pressure from one bolt passing a soldier. */
  _suppress(s, amount, from) {
    s.supp = Math.min(1, (s.supp || 0) + amount);
    if (from) s._suppBy = from;
    s._suppT = this.time;
  },

  // ============================================================================================ routes
  _elevated(s) { return s.position.y > this.world.heightAt(s.position.x, s.position.z) + 1.5; },
  /** Clear straight walk from a soldier to a nav node (no wall between). */
  _seesNode(s, nd) {
    _a.set(s.position.x, s.position.y + 0.9, s.position.z); _b.set(nd.x, nd.y + 0.9, nd.z);
    if (!this.world.lineOfSight(_a, _b)) return false;
    _a.y = s.position.y + 0.35; _b.y = nd.y + 0.35;
    return Math.abs(nd.y - s.position.y) > 0.6 || this.world.lineOfSight(_a, _b);
  },
  _newRoute(target, purpose) {
    if (target == null || !this.graph || !this.graph.nodes[target]) return null;
    if ((this._badNode.get(target) ?? -1) > this.time) return null;
    return { target, purpose, stage: 'grid', cur: null, entry: null, entryT: 0, stuckT: 0, fails: 0, t0: this.time, zip: false, best: INF };
  },
  _exitRoute() { return { target: -1, exit: true, purpose: 'exit', stage: 'graph', cur: null, stuckT: 0, fails: 0, t0: this.time, zip: false, best: INF }; },
  _routeField(R) { return R.exit || R.exitFirst ? this.graph.exitDist : this.graph.distTo(R.target); },
  /**
   * Steer a bot along its route. Writes a horizontal unit direction into `want`; may set b.navCtl {moveZ, interact,
   * faceYaw}. Returns 'move' | 'arrived' | null (no route / failed).
   */
  _routeDrive(bot, want) {
    const s = bot.soldier, b = bot.brain, R = b.route, G = this.graph;
    b.navCtl = null;
    if (!R || !G) return null;
    const p = s.position;
    if (s._zip) { R.zip = true; return 'move'; }
    if (s._grapple || s._mantle) return 'move';
    const dist = this._routeField(R);
    const scan = this.time >= (R.scanT || 0);
    if (scan) R.scanT = this.time + 0.25;
    if (scan && R.stage === 'grid' && !R.exit && this._elevated(s)) {
      // up on a structure but the goal isn't reachable from here through the graph: climb down first
      const tgtD = this.graph.distTo(R.target);
      const nt = G.nearest(p, 2.5, 1.1, (nd) => tgtD[nd.id] < INF && this._seesNode(s, nd));
      if (!nt) {
        const ne = G.nearest(p, 3.5, 1.3, (nd) => G.exitDist[nd.id] < INF && this._seesNode(s, nd));
        if (ne) { R.exitFirst = true; R.stage = 'graph'; R.cur = ne.id; }
      }
    }
    if (R.stage === 'grid') {
      const near = scan ? G.nearest(p, 1.6, 1.1, (nd) => dist[nd.id] < INF && (nd.gridOk || this._elevated(s)) && this._seesNode(s, nd)) : null;
      if (near) { R.stage = 'graph'; R.cur = near.id; }
      else {
        if (!R.entry || this.time > R.entryT) { R.entry = R.exit ? null : G.bestEntry(p, R.target); R.entryT = this.time + 5; }
        const E = R.entry;
        if (!E) { this._routeFail(bot); return null; }
        const dx = E.x - p.x, dz = E.z - p.z, d = Math.hypot(dx, dz);
        if (d < 0.9) { R.stage = 'graph'; R.cur = E.id; }
        else {
          let used = false;
          const ek = this._cellIndex(E.x, E.z);
          if (!(d < 3 && ek >= 0 && this._lineFree(p, ek))) {
            const f = d < 55 ? this._entryField(E) : this._clusterField(E.cluster);
            if (f) { const dir = this._flowDirField(f, p, _a); if (dir) { want.copy(dir); used = true; } }
          }
          if (!used) want.set(dx / d, 0, dz / d);
          R.dist = d;
          return 'move';
        }
      }
    }
    // graph stage
    if (R.cur == null) { const n0 = G.nearest(p, 3.5, 1.4, (nd) => dist[nd.id] < INF && this._seesNode(s, nd)); if (!n0) { R.stage = 'grid'; R.entry = null; if (R.exit && !this._elevated(s)) { b.route = null; return null; } return 'move'; } R.cur = n0.id; }
    const cur = G.nodes[R.cur];
    if (R.zip && !s._zip) { R.zip = false; const nx = G.nearest(p, 6, 3, (nd) => dist[nd.id] < INF && this._seesNode(s, nd)); if (nx) R.cur = nx.id; }
    if (R.exitFirst && cur.gridOk && dist[R.cur] === 0) { R.exitFirst = false; R.stage = 'grid'; R.entry = null; R.cur = null; return 'move'; }
    if (dist[R.cur] === 0 || (R.exit && cur.gridOk && !this._elevated(s))) {
      if (R.exit) { b.route = null; return null; }
      const dx = cur.x - p.x, dz = cur.z - p.z, d = Math.hypot(dx, dz);
      if (d > 0.55) { want.set(dx / d, 0, dz / d); return 'move'; }
      return 'arrived';
    }
    const link = G.nextLink(R.cur, dist);
    if (!link) { this._routeFail(bot); return null; }
    const N = G.nodes[link.to];
    const dxN = N.x - p.x, dzN = N.z - p.z, dN = Math.hypot(dxN, dzN), dyN = N.y - p.y;
    R.dist = dN + Math.abs(dyN);
    if (link.type === 'ladder') {
      const L = this.world.ladders && this.world.ladders[cur.ladder ?? N.ladder];
      const up = N.y > cur.y;
      if (s._ladder) { b.navCtl = { moveZ: up ? 1 : -1, faceYaw: L ? yawTo(-L.nx, -L.nz) : null }; want.set(0, 0, 0); return 'move'; }
      if (dN < 1.0 && Math.abs(dyN) < 0.8) { R.cur = N.id; return 'move'; }
      if (up) {
        const dx = cur.x - p.x, dz = cur.z - p.z, d = Math.hypot(dx, dz);
        if (d > 0.5) want.set(dx / d, 0, dz / d);
        else if (L) want.set(-L.nx, 0, -L.nz);
        return 'move';
      }
      // climbing down: stand at the top node and grab with "X"
      const dx = cur.x - p.x, dz = cur.z - p.z, d = Math.hypot(dx, dz);
      if (d > 0.6) want.set(dx / d, 0, dz / d); else b.navCtl = { interact: true };
      return 'move';
    }
    if (link.type === 'zip') {
      const dx = cur.x - p.x, dz = cur.z - p.z, d = Math.hypot(dx, dz);
      if (d > 0.9) { want.set(dx / d, 0, dz / d); return 'move'; }
      if (s.tryZip()) { R.zip = true; R.cur = N.id; }
      else { want.set(dx / (d || 1), 0, dz / (d || 1)); }
      return 'move';
    }
    const tol = N.stairMid ? 0.9 : 0.6;
    if (dN < tol && Math.abs(dyN) < (N.stairMid ? 1.4 : 1.0)) { R.cur = N.id; R.stuckT = 0; R.best = INF; return this._routeDrive(bot, want) || 'move'; }
    want.set(dxN / (dN || 1), 0, dzN / (dN || 1));
    return 'move';
  },
  _routeFail(bot) {
    const b = bot.brain, R = b.route;
    if (R && R.target >= 0) this._badNode.set(R.target, this.time + 40);
    if (R && R.target >= 0 && this._perchClaim.get(R.target) === bot) this._perchClaim.delete(R.target);
    b.route = null; b.holdNode = null; b.hold = null; b.routeFails = (b.routeFails || 0) + 1;
  },
  /** Called from _think (~3 Hz): route progress / stuck handling. */
  _routeThink(bot) {
    const s = bot.soldier, b = bot.brain, R = b.route;
    if (!R) {
      // stranded upstairs / on a roof with nothing to do there: find the way down
      if (this._elevated(s) && !b.holdNode && b.mode !== 'fight' && b.mode !== 'cover' && this.graph.nodes.length) b.route = this._exitRoute();
      return;
    }
    if (s._ladder || s._zip || s._grapple) { R.stuckT = 0; return; }
    const d = R.dist ?? INF;
    if (d < R.best - 0.25) { R.best = d; R.stuckT = 0; }
    else R.stuckT += 0.3;
    if (this.time - R.t0 > 120) { this._routeFail(bot); return; }
    if (R.stuckT > 2.7) {
      R.fails++; R.stuckT = 0; R.best = INF;
      const dist = this._routeField(R);
      const n0 = this.graph.nearest(s.position, 4, 1.5, (nd) => dist[nd.id] < INF && nd.id !== R.cur && this._seesNode(s, nd));
      if (n0) { R.cur = n0.id; R.stage = 'graph'; } else { R.stage = 'grid'; R.entry = null; }
      if (R.fails > 3) this._routeFail(bot);
    }
  },
  _flowDirField(f, pos, out) {
    const { nx, nz, blocked } = this.nav;
    let k = this._cellIndex(pos.x, pos.z);
    if (k < 0) return null;
    if (blocked[k] || !Number.isFinite(f[k])) {
      // standing in a blocked cell (hugging a wall): step to the best nearby reachable cell
      let best = -1, bv = Infinity;
      const i0 = k % nx, j0 = (k / nx) | 0;
      for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
        const i = i0 + di, j = j0 + dj; if (i < 0 || j < 0 || i >= nx || j >= nz) continue;
        const n = j * nx + i; if (blocked[n] || !Number.isFinite(f[n])) continue;
        this._cellCenter(n, out);
        if (!this.world.lineOfSight(_b.set(pos.x, pos.y + 0.6, pos.z), _c.set(out.x, pos.y + 0.6, out.z))) continue;
        const v = f[n] + Math.hypot(di, dj) * 0.5; if (v < bv) { bv = v; best = n; }
      }
      if (best < 0) return null;
      this._cellCenter(best, out); out.x -= pos.x; out.z -= pos.z; out.y = 0;
      const l = out.length(); return l > 1e-3 ? out.divideScalar(l) : null;
    }
    if (f[k] === 0) return null;
    let cur = k;
    for (let step = 0; step < 4; step++) {
      const i = cur % nx, j = (cur / nx) | 0; let best = cur, bv = f[cur];
      for (let dj = -1; dj <= 1; dj++) { const jj = j + dj; if (jj < 0 || jj >= nz) continue; for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue; const ii = i + di; if (ii < 0 || ii >= nx) continue; const n = jj * nx + ii;
        if (blocked[n] || f[n] >= bv || (di && dj && (blocked[j * nx + ii] || blocked[jj * nx + i]))) continue; best = n; bv = f[n];
      } }
      if (best === cur) break;
      if (step > 0 && !this._lineFree(pos, best)) break;
      cur = best;
    }
    if (cur === k) return null;
    this._cellCenter(cur, out); out.x -= pos.x; out.z -= pos.z; out.y = 0;
    const l = out.length(); return l > 1e-3 ? out.divideScalar(l) : null;
  },

  // ============================================================================================ perches / flanks
  _pickPerch(bot, obj, sq) {
    const s = bot.soldier, b = bot.brain;
    const list = this._perchByPoint && this._perchByPoint.get(obj.id);
    if (!list || !list.length || s.spec.hero) return null;
    const role = sq ? sq.role : 'attack';
    const long = LONG.has(s.weaponKey);
    let chance = role === 'defend' ? (long ? 0.65 : 0.33) : (long ? 0.5 : 0.1);
    if (b.routeFails > 4) chance *= 0.3;
    if (Math.random() > chance) return null;
    const cands = [];
    for (const e of list) {
      const nd = e.node;
      const claim = this._perchClaim.get(nd.id);
      if (claim && claim !== bot && claim.soldier.alive && claim.brain.holdNode === nd.id) continue;
      if ((this._badNode.get(nd.id) ?? -1) > this.time) continue;
      if (role === 'attack' && !long && e.d > 40) continue;
      if (role === 'attack' && long && (e.d < 20 || e.d > (s.weaponKey === 'sniper' ? 110 : 85))) continue;
      if (role === 'defend' && e.d > (long ? 100 : 50)) continue;
      const travel = Math.hypot(nd.x - s.position.x, nd.z - s.position.z);
      if (travel > 260) continue;
      let score = Math.random() * 10 - travel * 0.03;
      if (long) score += Math.min(9, e.elev) * 1.4 + (nd.perch.kind === 'roof' || nd.perch.kind === 'nest' || nd.perch.kind === 'bridge' ? 4 : 0);
      else score += nd.perch.kind === 'window' || nd.perch.kind === 'door' ? 4 : 0;
      cands.push({ nd, score });
    }
    if (!cands.length) return null;
    cands.sort((x, y) => y.score - x.score);
    return cands[0].nd;
  },
  /** Flank squads heading to a point near a building cluster sometimes route through it (upper floors / roofs). */
  _pickVia(bot, obj) {
    const s = bot.soldier, L = this.world.layout;
    if (!L || !L.districts || !L.districts.length || s.spec.hero || Math.random() > 0.45) return null;
    for (const d of L.districts) {
      const dObj = Math.hypot(obj.position.x - d.x, obj.position.z - d.z);
      const dMe = Math.hypot(s.position.x - d.x, s.position.z - d.z);
      const dMeObj = Math.hypot(obj.position.x - s.position.x, obj.position.z - s.position.z);
      if (dObj > 95 || dMe > 140 || dMe + dObj > dMeObj * 1.35 || dMeObj < 40) continue;
      const cid = L.perchClusters.findIndex((c) => c.district);
      const nodes = this.graph.nodes.filter((nd) => !nd.bad && nd.cluster === cid
        && (nd.kind === 'room' || nd.kind === 'roof' || nd.kind === 'bridge' || nd.kind === 'plank') && nd.y > this.world.heightAt(nd.x, nd.z) + 2.5
        && Math.hypot(nd.x - obj.position.x, nd.z - obj.position.z) < dObj + 6 && nd.fromGrid);
      if (!nodes.length) continue;
      return nodes[(Math.random() * nodes.length) | 0];
    }
    return null;
  },

  // ============================================================================================ cover bounding
  /** Cover spot 5–18 m ahead (toward goal) that hides from threatPos. */
  _coverAhead(s, threatPos, goal) {
    const cols = this._collidersNear(s.position.x, s.position.z, 18);
    if (!cols.length) return null;
    const myGoalD = Math.hypot(goal.x - s.position.x, goal.z - s.position.z);
    const tEye = _c.set(threatPos.x, threatPos.y + 1.5, threatPos.z);
    let best = null, bs = -1e9, checks = 0;
    for (const c of cols) {
      if (checks >= 7) break;
      const col = c.c;
      const cx = (col.min.x + col.max.x) * 0.5, cz = (col.min.z + col.max.z) * 0.5;
      const g = this._groundAt(cx, cz);
      if (col.max.y - g < 1.0 || col.min.y - g > 0.6 || col.max.y - g > 6) continue;
      const hx = (col.max.x - col.min.x) * 0.5, hz = (col.max.z - col.min.z) * 0.5;
      let tx = cx - threatPos.x, tz = cz - threatPos.z;
      const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
      const k = Math.min(Math.abs(tx) > 1e-3 ? hx / Math.abs(tx) : 1e9, Math.abs(tz) > 1e-3 ? hz / Math.abs(tz) : 1e9) + 0.9;
      const x = cx + tx * k, z = cz + tz * k;
      const dMe = Math.hypot(x - s.position.x, z - s.position.z), dGoal = Math.hypot(goal.x - x, goal.z - z);
      if (dMe < 4 || dMe > 18 || dGoal > myGoalD - 4) continue;
      if (!this._freeAt(x, z)) continue;
      checks++;
      const gy = this._groundAt(x, z);
      if (this.world.lineOfSight(tEye, _b.set(x, gy + 1.0, z))) continue;
      const sc = (myGoalD - dGoal) - dMe * 0.3 + Math.random() * 2;
      if (sc > bs) { bs = sc; best = new THREE.Vector3(x, gy, z); }
    }
    return best;
  },

  // ============================================================================================ think hooks
  /** Extra per-think tactics (called from Battle._think after perception). */
  _tacticsThink(bot) {
    const s = bot.soldier, b = bot.brain, D = this.diff;
    if (s.spec.hero) { this._routeThink(bot); return; }
    const hpFrac = s.hp / s.spec.hp;
    // artillery zone: get out
    if (this.events && this.events.dangerAt(s.position)) {
      const c = this.events.cur;
      b.evadeDir.set(s.position.x - c.x, 0, s.position.z - c.z); if (b.evadeDir.lengthSq() < 1e-3) b.evadeDir.set(1, 0, 0);
      b.evadeDir.normalize(); b.evadeT = this.time + 1.4;
      if (b.route) b.route = null;
    }
    // suppression: worse aim (in _aimAndShouldFire) + duck into cover
    if ((s.supp || 0) > 0.55 && b.mode !== 'cover' && this.time > b.coverCd && s._suppBy && s._suppBy.alive) {
      const spot = this._findCover(s, s._suppBy.position);
      b.coverCd = this.time + rand(7, 12);
      if (spot) { b.coverSpot = spot; b.mode = 'cover'; b.coverUntil = this.time + rand(2.2, 3.8); b.peekT = 0; b.route = null; if (Math.random() < 0.35) this._callout(s.team, 'PINNED DOWN ' + this._atPlace(s.position), 'pinned', 9); }
    }
    // retreat to heal at an owned point
    if (hpFrac < 0.35 && !b.healPt && b.mode !== 'cover' && (b.target || this.time - b.alertT < 4)) {
      let best = null, bd = 75;
      for (const p of this.points) { if (p.owner !== s.team) continue; const d = p.position.distanceTo(s.position); if (d > 14 && d < bd) { bd = d; best = p; } }
      if (best) { b.healPt = best; b.route = null; b.holdNode = null; b.hold = null; if (Math.random() < 0.4) this._callout(s.team, 'FALLING BACK TO HEAL AT ' + best.id, 'heal' + best.id, 8); }
    }
    if (b.healPt && (hpFrac > 0.8 || b.healPt.owner !== s.team)) { b.healPt = null; b.hold = null; }
    // revive downed allies (not while in a gunfight)
    if (!b.reviving && !(b.target && b.visible) && b.mode !== 'cover') {
      let best = null, bd = 18;
      for (const o of this.downedAllies(s.team)) {
        if (o._reviveClaim && o._reviveClaim !== bot && o._reviveClaim.soldier.alive && o._reviveClaim.brain.reviving) continue;
        const d = o.position.distanceTo(s.position) - (o._botRef ? 0 : 6);
        if (d < bd) { bd = d; best = o; }
      }
      if (best) { b.reviving = { v: best, t: 0 }; best._reviveClaim = bot; if (!best._botRef) this._callout(s.team, 'HOLD ON, ' + String(best.name).toUpperCase() + ' — COMING TO REVIVE', 'rev' + best.id, 3); }
    }
    if (b.reviving && (!this.canRevive(b.reviving.v) || (b.target && b.visible && b.target.position.distanceTo(s.position) < 14))) b.reviving = null;
    // gadgets
    this._botGadget(bot, hpFrac);
    // cover-to-cover advance toward an attack objective while there's danger around
    const sq = b.squad;
    const obj = sq && sq.objective ? this._pointById.get(sq.objective) : null;
    const danger = (s.supp || 0) > 0.2 || this.time - b.alertT < 4 || (this.time - b.lastSeenT < 6 && !b.visible);
    if (b.mode === 'move' && obj && sq.role === 'attack' && danger && !b.route && !b.healPt && !b.reviving) {
      const dObj = obj.position.distanceTo(s.position);
      if (dObj > 22 && (!b.bound || this.time > b.boundUntil)) {
        const threat = (b.alertBy && b.alertBy.alive ? b.alertBy.position : null) || (b.target ? b.lastKnown : null) || obj.position;
        const spot = this._coverAhead(s, threat, obj.position);
        if (spot) { b.bound = spot; b.boundUntil = this.time + rand(5, 8); b.boundWait = 0; }
        else b.boundUntil = this.time + 2;
      }
    } else if (b.bound && (b.mode === 'fight' || !danger && this.time > b.boundUntil)) b.bound = null;
    // supply-drop race
    if (b.dropGoal && (!this.props.pickups.includes(b.dropGoal) || b.target && b.visible && b.target.position.distanceTo(s.position) < 20)) b.dropGoal = null;
    this._routeThink(bot);
  },
  _atPlace(pos) { const p = this.placeName(pos.x, pos.z); return p.startsWith('POINT ') ? 'AT ' + p.slice(6) : p.startsWith('NEAR') || p.startsWith('BETWEEN') || p.startsWith('OUT') ? p : 'IN ' + p; },

  _botGadget(bot, hpFrac) {
    const s = bot.soldier, b = bot.brain;
    if (s.gadgetCd > 0 || s.vehicle || this.winner) return;
    const key = s.gadgetKey;
    const t = b.target;
    if (key === 'barrier') {
      if (b.mode === 'fight' && t && b.visible && ((s.supp || 0) > 0.35 || hpFrac < 0.6)) {
        const d = t.position.distanceTo(s.position);
        if (d > 10 && d < 70 && !this._nearCover(s.position.x, s.position.z) && Math.abs(((yawTo(t.position.x - s.position.x, t.position.z - s.position.z) - s.yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI) < 0.5) {
          if (this.useGadget(s)) this._callout(s.team, 'BARRIER UP ' + this._atPlace(s.position), 'bar', 10);
        }
      }
    } else if (key === 'ion') {
      // enemy vehicle in sight within 90 m
      let best = null, bd = 90;
      for (const v of this.vehicles.vehicles) {
        if (!v.alive || v.def.stationary && !v.seats.some((x) => x.occ)) continue;
        const occ = v.seats.find((x) => x.occ);
        const vt = occ ? occ.occ.team : v.team;
        if (!vt || vt === s.team) continue;
        const d = v.pos.distanceTo(s.position);
        if (d > bd || d < 8) continue;
        if (!this.world.lineOfSight(s.eyePosition(_a), _b.set(v.pos.x, v.pos.y + 0.8, v.pos.z))) continue;
        bd = d; best = v;
      }
      if (best) {
        const lead = bd / 95;
        const aim = new THREE.Vector3(best.pos.x + best.vel.x * lead, best.pos.y + 0.6, best.pos.z + best.vel.z * lead);
        s.yaw = yawTo(aim.x - s.position.x, aim.z - s.position.z);
        if (this.useGadget(s, null, null, aim)) this._callout(s.team, 'ION SHOT ON THE ' + String(best.def.name || 'VEHICLE').toUpperCase(), 'ion' + best.id, 10);
      }
    } else if (key === 'grapple') {
      const R = b.route;
      if (R && R.stage === 'grid' && R.target >= 0 && !s._ladder && s.grounded) {
        const T = this.graph.nodes[R.target];
        const elev = T.y - this.world.heightAt(T.x, T.z);
        const hd = Math.hypot(T.x - s.position.x, T.z - s.position.z);
        if (elev > 2.5 && hd < 26 && hd > 4 && T.y > s.position.y + 1.5) {
          if (this.world.lineOfSight(s.eyePosition(_a), _b.set(T.x, T.y + 0.6, T.z)) && this.useGadget(s, null, null, _c.set(T.x, T.y + 0.02, T.z))) {
            R.stage = 'graph'; R.cur = null; R.stuckT = 0;
          }
        }
      }
    }
    // tripmines: defenders holding a point lay them toward the enemy approach
    if (s.throwable === 'mine' && s.grenades > 0 && !t && b.mode === 'move' && b.squad && b.squad.role === 'defend' && this.time > (b.mineCd || 0)) {
      const h = b.hold;
      if (h && h.distanceTo(s.position) < 2) {
        b.mineCd = this.time + rand(20, 35);
        const e = this._base[ENEMY[s.team]];
        const dir = new THREE.Vector3(e.x - s.position.x, 0, e.z - s.position.z).normalize();
        dir.x += rand(-0.5, 0.5); dir.z += rand(-0.5, 0.5); dir.y = -0.15; dir.normalize();
        this.throwMineFrom(s, dir);
      }
    }
  },

  /** Commander-level: race bots to a fresh supply drop (2 per team). */
  _dropRace() {
    const pk = this.events && this.events.dropPickup();
    if (!pk) return;
    for (const team of ['blue', 'red']) {
      const racers = this.bots.filter((x) => x.soldier.team === team && x.brain.dropGoal === pk && x.soldier.alive).length;
      if (racers >= 2) continue;
      const cand = this.bots.filter((x) => x.soldier.team === team && x.soldier.alive && !x.soldier.vehicle && !x.soldier.spec.hero && !x.brain.dropGoal
        && x.soldier.position.distanceTo(pk.pos) < 160 && !(x.brain.target && x.brain.visible))
        .sort((x, y) => x.soldier.position.distanceTo(pk.pos) - y.soldier.position.distanceTo(pk.pos));
      for (const x of cand.slice(0, 2 - racers)) { x.brain.dropGoal = pk; x.brain.route = null; x.brain.holdNode = null; }
    }
  },

  /** Movement intent overrides from tactics (revive / heal / drop / bound / route). Returns true if it set `want`. */
  _tacticsDrive(bot, want, dt, out) {
    const s = bot.soldier, b = bot.brain;
    // revive: go to the body, crouch and hold
    if (b.reviving) {
      const v = b.reviving.v;
      const dx = v.position.x - s.position.x, dz = v.position.z - s.position.z, d = Math.hypot(dx, dz);
      if (d > 1.4) { want.set(dx / d, 0, dz / d); out.sprint = d > 5; out.yaw = yawTo(dx, dz); b.reviving.t = 0; return true; }
      out.crouch = true; out.yaw = yawTo(dx, dz);
      b.reviving.t += dt;
      if (b.reviving.t >= REVIVE.HOLD) { this.requestRevive(s, v); b.reviving = null; }
      return true;
    }
    if (b.dropGoal) {
      const pk = b.dropGoal;
      const dx = pk.pos.x - s.position.x, dz = pk.pos.z - s.position.z, d = Math.hypot(dx, dz);
      if (d < 1.6 && Math.abs(pk.pos.y - s.position.y) < 2) {
        if (this.props.take(pk, s)) this._callout(s.team, 'WE HAVE THE ARC LANCE', 'lance', 3);
        b.dropGoal = null;
      } else {
        const f = d > 12 ? this._flowDirTo(pk.pos, s.position) : null;
        if (f) want.copy(f); else want.set(dx / d, 0, dz / d);
        out.sprint = d > 6; out.yaw = yawTo(want.x, want.z);
        return true;
      }
    }
    if (b.route) {
      const r = this._routeDrive(bot, want);
      if (r === 'move') { out.sprint = !s._ladder && (b.route && b.route.stage === 'grid' && (b.route.dist ?? 0) > 14); out.yaw = want.lengthSq() > 1e-4 ? yawTo(want.x, want.z) : null; out.graph = !!(b.route && b.route.stage === 'graph'); return true; }
      if (r === 'arrived') {
        const R = b.route;
        if (R.purpose === 'via') { b.route = null; b.hold = null; return false; }
        out.arrived = true; return false;
      }
      return false;
    }
    if (b.bound) {
      const dx = b.bound.x - s.position.x, dz = b.bound.z - s.position.z, d = Math.hypot(dx, dz);
      if (d > 0.9) { want.set(dx / d, 0, dz / d); out.sprint = true; out.yaw = yawTo(dx, dz); return true; }
      // at the cover: crouch, watch the threat, then bound again
      if (!b.boundWait) b.boundWait = this.time + rand(1.0, 2.2);
      out.crouch = true;
      const th = b.alertBy && b.alertBy.alive ? b.alertBy.position : b.lastKnown;
      if (th) out.yaw = yawTo(th.x - s.position.x, th.z - s.position.z);
      if (this.time > b.boundWait) { b.bound = null; b.boundUntil = 0; }
      return true;
    }
    return false;
  },
  /** Straight-line flow toward an arbitrary point via the nearest control point's field (long trips). */
  _flowDirTo(goal, pos) {
    let best = null, bd = 1e9;
    for (const p of this.points) { const d = p.position.distanceTo(goal); if (d < bd) { bd = d; best = p; } }
    if (!best || bd > 60) return null;
    if (pos.distanceTo(goal) < bd + 8) return null;
    return this._flowDir(best.id, pos, _a) ? _a.clone() : null;
  },
};
// unused helper import guard
void WEAPONS;

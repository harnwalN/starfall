// groundnav.js — STARFALL: GROUND ASSAULT multi-level navigation queries over the layout nav graph (groundbuild.js).
// The open battlefield is still the 2 m ground grid + flow fields (infantry.js); this graph covers everything above /
// inside structures: rooms, stairwells, ladders, roofs, plank walks, sky-bridges, ziplines and drops. Nodes that sit on
// the terrain in a free grid cell are "gridOk" entry/exit points that join the two systems.
const INF = 1e9;

export class NavGraph {
  constructor(layout) {
    this.layout = layout;
    this.nodes = (layout && layout.navNodes) || [];
    const n = this.nodes.length;
    // reverse adjacency for "distance to target" searches
    this.rev = Array.from({ length: n }, () => []);
    for (const a of this.nodes) for (const l of a.links) this.rev[l.to].push({ from: a.id, cost: l.cost, type: l.type });
    this._cache = new Map();
    this._heapI = new Int32Array(n * 4 + 8); this._heapK = new Float32Array(n * 4 + 8);
    // spatial hash (4 m)
    this._hash = new Map();
    for (const nd of this.nodes) {
      if (nd.bad) continue;
      const k = this._key(Math.floor(nd.x / 4), Math.floor(nd.z / 4));
      let a = this._hash.get(k); if (!a) this._hash.set(k, a = []); a.push(nd);
    }
    this.exitDist = null;
  }
  _key(i, j) { return i * 73856093 ^ j * 19349663; }

  /** Mark grid entry nodes (terrain level + free ground cell) and build the "way out" field. */
  setGrid(isFree) {
    const L = this.layout;
    for (const nd of this.nodes) nd.gridOk = !nd.bad && nd.y < L.heightAt(nd.x, nd.z) + 0.6 && isFree(nd.x, nd.z);
    this.exitDist = this._dijkstra(this.nodes.filter((nd) => nd.gridOk).map((nd) => nd.id));
  }

  /** Dijkstra over REVERSED links from targets: dist[i] = cost to walk from node i to the nearest target. */
  _dijkstra(targets) {
    const n = this.nodes.length, dist = new Float32Array(n).fill(INF);
    const HI = this._heapI, HK = this._heapK;
    let hn = 0;
    const push = (i, k) => { let c = hn++; while (c > 0) { const p = (c - 1) >> 1; if (HK[p] <= k) break; HI[c] = HI[p]; HK[c] = HK[p]; c = p; } HI[c] = i; HK[c] = k; };
    const pop = () => {
      const top = HI[0], last = --hn;
      if (last > 0) {
        const li = HI[last], lk = HK[last]; let i = 0;
        for (;;) { let c = 2 * i + 1; if (c >= last) break; if (c + 1 < last && HK[c + 1] < HK[c]) c++; if (HK[c] >= lk) break; HI[i] = HI[c]; HK[i] = HK[c]; i = c; }
        HI[i] = li; HK[i] = lk;
      }
      return top;
    };
    for (const t of targets) { if (t == null || t < 0 || t >= n) continue; dist[t] = 0; push(t, 0); }
    while (hn > 0) {
      if (hn >= HI.length - 4) break;
      const k0 = HK[0], i = pop();
      if (k0 > dist[i]) continue;
      for (const r of this.rev[i]) {
        const nd = dist[i] + r.cost;
        if (nd < dist[r.from]) { dist[r.from] = nd; push(r.from, nd); }
      }
    }
    return dist;
  }
  /** Cached distance-to-node field. */
  distTo(target) {
    let d = this._cache.get(target);
    if (!d) {
      d = this._dijkstra([target]);
      if (this._cache.size > 96) this._cache.delete(this._cache.keys().next().value);
      this._cache.set(target, d);
    }
    return d;
  }
  /** Next link from node `from` toward the field (null at the goal / unreachable). */
  nextLink(from, dist) {
    const a = this.nodes[from];
    if (!a || dist[from] >= INF || dist[from] === 0) return null;
    let best = null, bv = dist[from] - 1e-4;
    for (const l of a.links) { const v = l.cost + dist[l.to]; if (v < bv + 1e-3 && dist[l.to] < dist[from]) { if (!best || v < best.v) best = { link: l, v }; } }
    return best ? best.link : null;
  }
  /** Nearest valid node to a position (same level: |dy| <= dyMax). los(node) optional extra filter. */
  nearest(pos, maxD = 5, dyMax = 1.3, filter = null) {
    const i0 = Math.floor((pos.x - maxD) / 4), i1 = Math.floor((pos.x + maxD) / 4);
    const j0 = Math.floor((pos.z - maxD) / 4), j1 = Math.floor((pos.z + maxD) / 4);
    let best = null, bd = maxD;
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const arr = this._hash.get(this._key(i, j)); if (!arr) continue;
      for (const nd of arr) {
        if (Math.abs(nd.y - pos.y) > dyMax) continue;
        const d = Math.hypot(nd.x - pos.x, nd.z - pos.z) + Math.abs(nd.y - pos.y) * 0.5;
        if (d < bd && (!filter || filter(nd))) { bd = d; best = nd; }
      }
    }
    return best;
  }
  /** Best grid entry for reaching `target` from a ground position. */
  bestEntry(pos, target, maxStraight = 400) {
    const dist = this.distTo(target);
    let best = null, bv = INF;
    for (const nd of this.nodes) {
      if (!nd.gridOk || dist[nd.id] >= INF) continue;
      const s = Math.hypot(nd.x - pos.x, nd.z - pos.z);
      if (s > maxStraight) continue;
      const v = s + dist[nd.id];
      if (v < bv) { bv = v; best = nd; }
    }
    return best;
  }
  /** Is a node reachable from any grid entry? */
  reachable(id) {
    let best = INF;
    const d = this.distTo(id);
    for (const nd of this.nodes) if (nd.gridOk && d[nd.id] < best) best = d[nd.id];
    return best < INF;
  }
  perches(filter) { return this.nodes.filter((nd) => nd.perch && !nd.bad && (!filter || filter(nd))); }
}

// groundbuild.js — STARFALL: GROUND ASSAULT v3 structures: the Dustwell outpost district (eight enterable multi-storey
// buildings between B and C with stairwells, windows, balconies, rooftop plank walks, street sky-bridges, ladders and
// ziplines), scattered hangars + bunkers, destructible light panels, and the multi-level nav graph bots use to get into,
// up and across them. Mixed into GroundLayout (groundworld.js); everything is deterministic from the layout so both
// online peers build identical colliders, nodes and props.
//
// Conventions (local frame = this.F, see GroundLayout._frame): walls run on ODD local coordinates and doors are centred
// on odd coordinates, so with even frame origins every wall line passes through the bots' 2 m nav-grid cell centres
// (walls block cells, doorways leave exactly one free cell) — the ground grid then sees the real room layout.
import * as THREE from 'three';

const T = 0.3;            // wall thickness
const SH = 3.2;           // storey height
const FLOOR0 = 0.12;      // ground floor slab top
const PARAPET = 0.9;
const RISE = 0.32, RUN = 0.36;
const LAMP_AMBER = 0xffa040, LAMP_CYAN = 0x55ddff, LAMP_TEAL = 0x3affc8;

/** Floor height of storey k (k = number of storeys -> roof). */
export const fy = (k) => FLOOR0 + k * SH;

export const buildingMethods = {
  // ------------------------------------------------------------------------------------------------ primitives
  _initV3() {
    this.navNodes = []; this.navLinks = []; this.ladders = []; this.ziplines = []; this._panels = [];
    this.perchClusters = []; this.buildings = []; this.districts = [];
  },
  /** Local direction -> world direction for the current frame rotation. */
  _rotDir(dx, dz) {
    switch (this.F.rot) {
      case 1: return [-dz, dx];
      case 2: return [-dx, -dz];
      case 3: return [dz, -dx];
      default: return [dx, dz];
    }
  },
  /** Nav node at local (lx, lz), height ly above the frame base. opts: {kind, bld, perch: [ldx, ldz] facing, cluster}. */
  _node(lx, ly, lz, kind = 'room', opts = {}) {
    const [x, z] = this._tx(lx, lz);
    const n = { id: this.navNodes.length, x, y: this.F.y + ly, z, kind, bld: opts.bld || null, cluster: opts.cluster ?? this._cluster ?? -1, perch: null, links: [] };
    if (opts.perch) {
      const [dx, dz] = this._rotDir(opts.perch[0], opts.perch[1]);
      n.perch = { yaw: Math.atan2(-dx, -dz), kind: opts.perchKind || kind, dx, dz };
    }
    this.navNodes.push(n);
    return n.id;
  },
  /** Explicit nav link (stairs / ladders / ziplines / drops). */
  _link(a, b, type = 'walk', oneway = false) { this.navLinks.push({ a, b, type, oneway }); },
  /** Destructible light panel (board, door, partition) — a prop collider created later in _buildProps. */
  _panel(lx, lz, sx, sz, y0, sy, tint = null) {
    const [x0, z0, x1, z1] = this._rect(lx, lz, sx, sz);
    const b = { min: new THREE.Vector3(x0, this.F.y + y0, z0), max: new THREE.Vector3(x1, this.F.y + y0 + sy, z1), mat: 'plank', collide: true, prop: true };
    this._panels.push({ collider: b, tint });
    return b;
  },
  /** Ladder on a wall face at local (lx, lz) whose outward normal is local (nx, nz). Returns [bottomNode, topNode]. */
  _ladder(lx, lz, nx, nz, y0, y1, bld) {
    const [x, z] = this._tx(lx, lz);
    const [wx, wz] = this._rotDir(nx, nz);
    const L = { id: this.ladders.length, x, z, nx: wx, nz: wz, y0: this.F.y + y0, y1: this.F.y + y1, w: 0.9 };
    this.ladders.push(L);
    const nb = this._node(lx + nx * 0.75, y0 > 0.05 ? y0 : 0, lz + nz * 0.75, 'ladder', { bld });
    if (y0 <= 0.05) this.navNodes[nb].y = this.heightAt(this.navNodes[nb].x, this.navNodes[nb].z) + 0.0;
    const nt = this._node(lx - nx * 0.95, y1, lz - nz * 0.95, 'ladder', { bld });
    this.navNodes[nb].ladder = L.id; this.navNodes[nt].ladder = L.id;
    this._link(nb, nt, 'ladder', false);
    // glowing rung marker at the foot for readability
    this.L(lx + nx * 0.06, lz + nz * 0.06, Math.abs(nz) > 0.5 ? 0.7 : 0.04, Math.abs(nx) > 0.5 ? 0.7 : 0.04, y0 + 0.25, 0.05, LAMP_AMBER);
    return [nb, nt];
  },
  /** Zipline from local a=[x,y,z] (high, cable height) to b (low). Nodes: grab spot under a, landing spot under b. */
  _zipline(a, b, bld) {
    const [ax, az] = this._tx(a[0], a[2]), [bx, bz] = this._tx(b[0], b[2]);
    const by = b[1] == null ? this.heightAt(bx, bz) + 2.45 : this.F.y + b[1];
    const Z = { id: this.ziplines.length, a: [ax, this.F.y + a[1], az], b: [bx, by, bz] };
    this.ziplines.push(Z);
    // grab node: on the roof just behind the mast (hands reach the cable at the anchor)
    const dx = bx - ax, dz = bz - az, dl = Math.hypot(dx, dz) || 1;
    const gs = { id: this.navNodes.length, x: ax - dx / dl * 0.62, y: Z.a[1] - 2.9, z: az - dz / dl * 0.62, kind: 'zip', bld, cluster: this._cluster ?? -1, perch: null, links: [], zip: Z.id };
    this.navNodes.push(gs);
    const ge = { id: this.navNodes.length, x: bx - dx / dl * 1.5, y: this.heightAt(bx - dx / dl * 1.5, bz - dz / dl * 1.5), z: bz - dz / dl * 1.5, kind: 'zipEnd', bld: null, cluster: this._cluster ?? -1, perch: null, links: [], zip: Z.id };
    this.navNodes.push(ge);
    this._link(gs.id, ge.id, 'zip', true);
    return Z;
  },
  /** Straight stair rising from local (x, z) (front of the bottom step) along dir for height H; returns geometry info. */
  _stairUp(x, z, dir, y0, H, w, mat = 'metal') {
    const n = Math.max(1, Math.round(H / RISE)), rise = H / n;
    const [ux, uz] = dir === '+x' ? [1, 0] : dir === '-x' ? [-1, 0] : dir === '+z' ? [0, 1] : [0, -1];
    for (let k = 0; k < n; k++) {
      const c = (k + 0.5) * RUN;
      this.B(x + ux * c, z + uz * c, ux ? RUN + 0.002 : w, uz ? RUN + 0.002 : w, y0, rise * (k + 1), mat);
    }
    const len = n * RUN;
    const fx0 = Math.min(x, x + ux * len) - (ux ? 0 : w / 2), fx1 = Math.max(x, x + ux * len) + (ux ? 0 : w / 2);
    const fz0 = Math.min(z, z + uz * len) - (uz ? 0 : w / 2), fz1 = Math.max(z, z + uz * len) + (uz ? 0 : w / 2);
    return { ux, uz, len, top: [x + ux * (len - RUN * 0.5), z + uz * (len - RUN * 0.5)], bottom: [x, z], rect: [fx0, fz0, fx1, fz1] };
  },
  /** Wall along a side with openings [{a, b, y0, y1}] (wall-local coordinate a..b along the wall, heights relative). */
  _wallSide(axis, a0, a1, c, y0, h, opens, mat, tint) {
    const ops = (opens || []).slice().sort((p, q) => p.a - q.a);
    const put = (lo, hi, yy, hh) => {
      if (hi - lo < 0.02 || hh < 0.02) return;
      if (axis === 'x') this.B((lo + hi) / 2, c, hi - lo, T, yy, hh, mat, true, tint);
      else this.B(c, (lo + hi) / 2, T, hi - lo, yy, hh, mat, true, tint);
    };
    let cur = a0;
    for (const o of ops) {
      put(cur, o.a, y0, h);
      put(o.a, o.b, y0, o.y0 - y0);                 // sill (doors: none)
      put(o.a, o.b, o.y1, y0 + h - o.y1);           // header / lintel
      cur = o.b;
    }
    put(cur, a1, y0, h);
  },
  /** Slab rect minus one hole -> up to 4 boxes. */
  _slab(x0, z0, x1, z1, y0, th, hole, mat, tint) {
    if (!hole || hole[2] <= x0 || hole[0] >= x1 || hole[3] <= z0 || hole[1] >= z1) {
      this.B((x0 + x1) / 2, (z0 + z1) / 2, x1 - x0, z1 - z0, y0, th, mat, true, tint); return;
    }
    const hx0 = Math.max(x0, hole[0]), hz0 = Math.max(z0, hole[1]), hx1 = Math.min(x1, hole[2]), hz1 = Math.min(z1, hole[3]);
    const box = (a, b, c, d) => { if (c - a > 0.05 && d - b > 0.05) this.B((a + c) / 2, (b + d) / 2, c - a, d - b, y0, th, mat, true, tint); };
    box(x0, z0, x1, hz0); box(x0, hz1, x1, z1); box(x0, hz0, hx0, hz1); box(hx1, hz0, x1, hz1);
  },

  // ------------------------------------------------------------------------------------------------ building
  /**
   * Multi-storey building with exact AABB walls, openings, stairwells, roof parapet and auto nav nodes.
   * def = { id, x0, x1, z0, z1 (wall centrelines), n (storeys), mat, tint,
   *   open: [{ lvl, side 's'|'n'|'w'|'e', c, w, kind 'door'|'win'|'bdoor'|'bwin'|'gate', h }],
   *   stairs: [{ lvl, x, z, dir, w }]   (bottom-front point; rises one storey along dir)
   *   slabs: { [lvl]: [x0, z0, x1, z1] } partial floor (mezzanine), gaps: [{ side, c, w }] parapet gaps,
   *   noRoofNodes, balconies: [{ lvl, side, c, w, d, dropSide }] }
   */
  _bld(def) {
    const { x0, x1, z0, z1, n } = def;
    const mat = def.mat || 'adobe', tint = def.tint ?? null;
    const bld = def.id;
    const ix0 = x0 + T / 2, ix1 = x1 - T / 2, iz0 = z0 + T / 2, iz1 = z1 - T / 2;
    // ground floor slab (sunk into the terrain by B)
    this.B((x0 + x1) / 2, (z0 + z1) / 2, x1 - x0 + T, z1 - z0 + T, 0, FLOOR0, 'concrete');
    const stairs = [];
    for (const st of def.stairs || []) stairs[st.lvl] = this._stairUp(st.x, st.z, st.dir, fy(st.lvl), SH, st.w || 1.2, def.stairMat || 'metal');
    // walls per storey with openings
    const sideInfo = {
      s: { axis: 'x', c: z0, a0: x0 - T / 2, a1: x1 + T / 2, out: [0, -1] }, n: { axis: 'x', c: z1, a0: x0 - T / 2, a1: x1 + T / 2, out: [0, 1] },
      w: { axis: 'z', c: x0, a0: z0 + T / 2, a1: z1 - T / 2, out: [-1, 0] }, e: { axis: 'z', c: x1, a0: z0 + T / 2, a1: z1 - T / 2, out: [1, 0] },
    };
    const doorsAt = [];
    for (let k = 0; k < n; k++) {
      const y0 = k === 0 ? 0 : fy(k), y1 = fy(k + 1);
      for (const side of ['s', 'n', 'w', 'e']) {
        const S = sideInfo[side];
        const ops = [];
        for (const o of def.open || []) {
          if (o.lvl !== k || o.side !== side) continue;
          const w = o.w || (o.kind === 'win' || o.kind === 'bwin' ? 1.6 : 2);
          const isDoor = o.kind === 'door' || o.kind === 'bdoor' || o.kind === 'gate';
          const oy0 = fy(k) + (isDoor ? -0.2 : 1.0), oy1 = fy(k) + (o.h || (isDoor ? 2.4 : 2.1));
          ops.push({ a: o.c - w / 2, b: o.c + w / 2, y0: isDoor ? y0 : oy0, y1: oy1 });
          // breakable boards / doors fill the opening with a destructible panel
          if (o.kind === 'bdoor' || o.kind === 'bwin') {
            const ph = oy1 - (isDoor ? fy(k) : oy0);
            if (S.axis === 'x') this._panel(o.c, S.c, w, 0.12, isDoor ? fy(k) : oy0, ph);
            else this._panel(S.c, o.c, 0.12, w, isDoor ? fy(k) : oy0, ph);
          }
          if (o.kind !== 'bwin') doorsAt.push({ ...o, w, S, isDoor });
          else doorsAt.push({ ...o, w, S, isDoor: false, boarded: true });
        }
        this._wallSide(S.axis, S.a0, S.a1, S.c, y0, y1 - y0, ops, mat, tint);
      }
      // slab above this storey (floor k+1 or the roof)
      const sr = def.slabs && def.slabs[k + 1];
      const rx0 = sr ? sr[0] : ix0, rz0 = sr ? sr[1] : iz0, rx1 = sr ? sr[2] : ix1, rz1 = sr ? sr[3] : iz1;
      const hole = stairs[k] ? [stairs[k].rect[0] - 0.06, stairs[k].rect[1] - 0.06, stairs[k].rect[2] + 0.06, stairs[k].rect[3] + 0.06] : null;
      this._slab(rx0, rz0, rx1, rz1, fy(k + 1) - 0.3, 0.3, hole, k + 1 === n ? 'darkmetal' : 'concrete');
    }
    // roof parapet with gaps (planks / ladders / zip masts)
    const ry = fy(n);
    for (const side of ['s', 'n', 'w', 'e']) {
      const S = sideInfo[side];
      const gaps = (def.gaps || []).filter((g) => g.side === side).map((g) => ({ a: g.c - (g.w || 1.6) / 2, b: g.c + (g.w || 1.6) / 2, y0: ry, y1: ry + PARAPET + 1 }));
      this._wallSide(S.axis, S.a0, S.a1, S.c, ry, PARAPET, gaps, mat, tint);
    }
    // a lamp strip over every ground-floor door (readability)
    for (const d of doorsAt) if (d.lvl === 0 && d.isDoor) {
      const [ox, oz] = d.S.out;
      if (d.S.axis === 'x') this.L(d.c, d.S.c + oz * (T / 2 + 0.03), d.w * 0.8, 0.04, (d.h || 2.4) + 0.12, 0.08, d.kind === 'bdoor' ? LAMP_AMBER : LAMP_CYAN);
      else this.L(d.S.c + ox * (T / 2 + 0.03), d.c, 0.04, d.w * 0.8, (d.h || 2.4) + 0.12, 0.08, d.kind === 'bdoor' ? LAMP_AMBER : LAMP_CYAN);
    }
    // balconies (slab + rail, one open end for dropping to the street)
    for (const b of def.balconies || []) {
      const S = sideInfo[b.side], [ox, oz] = S.out, y = fy(b.lvl);
      const d = b.d || 1.6, w = b.w || 2.8;
      if (S.axis === 'x') {
        const zc = S.c + oz * (T / 2 + d / 2);
        this.B(b.c, zc, w, d, y - 0.25, 0.25, 'concrete');
        this.B(b.c, S.c + oz * (T / 2 + d - 0.05), w, 0.1, y, 1.0, 'darkmetal');
        if (b.dropSide !== -1) this.B(b.c - w / 2 + 0.05, zc, 0.1, d, y, 1.0, 'darkmetal');
        if (b.dropSide !== 1) this.B(b.c + w / 2 - 0.05, zc, 0.1, d, y, 1.0, 'darkmetal');
        const nb = this._node(b.c, y, zc, 'balcony', { bld, perch: [ox, oz] });
        const dropX = b.c + (b.dropSide || 1) * (w / 2 + 0.9);
        const ng = this._node(dropX, 0, zc + oz * 0.6, 'street', { bld: null });
        this.navNodes[ng].y = this.heightAt(this.navNodes[ng].x, this.navNodes[ng].z);
        const ne = this._node(b.c + (b.dropSide || 1) * (w / 2 - 0.45), y, zc, 'balcony', { bld });
        this._link(ne, ng, 'drop', true);
        void nb;
      } else {
        const xc = S.c + ox * (T / 2 + d / 2);
        this.B(xc, b.c, d, w, y - 0.25, 0.25, 'concrete');
        this.B(S.c + ox * (T / 2 + d - 0.05), b.c, 0.1, w, y, 1.0, 'darkmetal');
        this._node(xc, y, b.c, 'balcony', { bld, perch: [ox, oz] });
      }
    }

    // ---------------------------------------------------------------- nav nodes
    // room lattice on 2 m odd-aligned points (validated + auto-linked in _buildNavGraph)
    for (let k = 0; k <= n; k++) {
      const y = k === 0 ? FLOOR0 : fy(k);
      if (k === n && def.noRoofNodes) continue;
      const sr = k > 0 && k < n && def.slabs && def.slabs[k];
      const lx0 = (sr ? sr[0] : ix0) + 0.75, lx1 = (sr ? sr[2] : ix1) - 0.75, lz0 = (sr ? sr[1] : iz0) + 0.75, lz1 = (sr ? sr[3] : iz1) - 0.75;
      for (let x = Math.ceil((lx0 - 1) / 2) * 2 + 1; x <= lx1 + 1e-6; x += 2) {
        for (let z = Math.ceil((lz0 - 1) / 2) * 2 + 1; z <= lz1 + 1e-6; z += 2) {
          this._node(x, y, z, k === n ? 'roof' : 'room', { bld, lvl: k });
        }
      }
      if (k === n) {
        // roof edge perches (behind the parapet), one per side
        for (const side of ['s', 'n', 'w', 'e']) {
          const S = sideInfo[side], [ox, oz] = S.out;
          const mid = (S.a0 + S.a1) / 2;
          if (S.axis === 'x') this._node(mid, y, S.c - oz * 0.85, 'roof', { bld, perch: [ox, oz] });
          else this._node(S.c - ox * 0.85, y, mid, 'roof', { bld, perch: [ox, oz] });
        }
      }
    }
    // doors (inside + outside nodes) and windows (perches facing out)
    for (const d of doorsAt) {
      const [ox, oz] = d.S.out, y = d.lvl === 0 ? FLOOR0 : fy(d.lvl);
      const px = (o) => (d.S.axis === 'x' ? d.c : d.S.c + ox * o), pz = (o) => (d.S.axis === 'x' ? d.S.c + oz * o : d.c);
      if (d.isDoor) {
        this._node(px(-0.9), y, pz(-0.9), 'door', { bld, perch: [ox, oz], perchKind: 'door' });
        const no = this._node(px(1.0), d.lvl === 0 ? 0 : y, pz(1.0), d.lvl === 0 ? 'street' : 'ledge', { bld: d.lvl === 0 ? null : bld });
        if (d.lvl === 0) this.navNodes[no].y = this.heightAt(this.navNodes[no].x, this.navNodes[no].z);
      } else if (!d.boarded || true) {
        this._node(px(-0.75), y, pz(-0.75), 'window', { bld, perch: [ox, oz], perchKind: 'window' });
      }
    }
    // stairs: front-of-bottom-step node and top-step node, explicit link
    for (const st of def.stairs || []) {
      const g = stairs[st.lvl];
      const yb = st.lvl === 0 ? FLOOR0 : fy(st.lvl);
      const nb = this._node(g.bottom[0] - g.ux * 0.55, yb, g.bottom[1] - g.uz * 0.55, 'stair', { bld });
      const nm = this._node(g.bottom[0] + g.ux * g.len * 0.5, yb + SH * 0.5, g.bottom[1] + g.uz * g.len * 0.5, 'stair', { bld });
      const nt = this._node(g.top[0], fy(st.lvl + 1), g.top[1], 'stair', { bld });
      this.navNodes[nb].stairBottom = true; this.navNodes[nt].stairTop = true; this.navNodes[nm].stairMid = true;
      this._link(nb, nm, 'stair'); this._link(nm, nt, 'stair');
    }
    this.buildings.push({ id: bld, frame: { ...this.F }, def });
  },

  // ------------------------------------------------------------------------------------------------ district
  /** Dustwell outpost: authored half (north row) — called once per frame (rot 0 and point-mirrored rot 2). */
  _districtHalf(tag) {
    const A = 'adobe', A2 = 0xc79a6c, A3 = 0xa88462;
    // H1: three storeys + roof, the tall house next to the B road
    this._bld({ id: tag + 'H1', x0: -21, x1: -13, z0: 5, z1: 13, n: 3, mat: A,
      open: [
        { lvl: 0, side: 's', c: -17, kind: 'door' }, { lvl: 0, side: 'n', c: -15, kind: 'bdoor', w: 1.6 }, { lvl: 0, side: 'w', c: 7, kind: 'win' }, { lvl: 0, side: 's', c: -14.5, kind: 'bwin', w: 1.2 },
        { lvl: 1, side: 's', c: -17, kind: 'win' }, { lvl: 1, side: 'w', c: 9, kind: 'win' }, { lvl: 1, side: 'e', c: 7, kind: 'win', w: 1.2 },
        { lvl: 2, side: 's', c: -17, kind: 'win' }, { lvl: 2, side: 'w', c: 6.6, kind: 'win', w: 1.2 }, { lvl: 2, side: 'n', c: -14.2, kind: 'win', w: 1.2 }, { lvl: 2, side: 'e', c: 6.6, kind: 'door', w: 1.6 },
      ],
      stairs: [{ lvl: 0, x: -20.25, z: 11.6, dir: '-z' }, { lvl: 1, x: -19.0, z: 12.25, dir: '+x' }, { lvl: 2, x: -13.75, z: 11.6, dir: '-z' }],
      gaps: [{ side: 'w', c: 9, w: 1.4 }],
    });
    // H2: two storeys, street balcony, through-door to the back
    this._bld({ id: tag + 'H2', x0: -11, x1: -3, z0: 5, z1: 13, n: 2, mat: A, tint: A2,
      open: [
        { lvl: 0, side: 's', c: -7, kind: 'door' }, { lvl: 0, side: 'n', c: -5, kind: 'door' }, { lvl: 0, side: 's', c: -9.6, kind: 'win', w: 1.2 }, { lvl: 0, side: 'e', c: 6.6, kind: 'bwin', w: 1.2 },
        { lvl: 1, side: 's', c: -5, kind: 'door', w: 1.6 }, { lvl: 1, side: 'n', c: -7, kind: 'win' }, { lvl: 1, side: 's', c: -9.2, kind: 'win', w: 1.2 },
      ],
      stairs: [{ lvl: 0, x: -3.75, z: 11.6, dir: '-z' }, { lvl: 1, x: -10.25, z: 11.6, dir: '-z' }],
      gaps: [{ side: 'w', c: 6.6, w: 1.4 }, { side: 'e', c: 9, w: 1.4 }, { side: 's', c: -7, w: 1.4 }],
      balconies: [{ lvl: 1, side: 's', c: -5, w: 2.8, d: 1.5, dropSide: 1 }],
    });
    // H3: tall hall with a mezzanine, hangar gate on the street, ladder + zipline on the back
    this._bld({ id: tag + 'H3', x0: -1, x1: 13, z0: 5, z1: 15, n: 2, mat: 'metal', tint: 0x8a8274,
      open: [
        { lvl: 0, side: 's', c: 7, kind: 'gate', w: 4, h: 3.0 }, { lvl: 0, side: 'n', c: 3, kind: 'bdoor', w: 1.6 }, { lvl: 0, side: 's', c: 1.4, kind: 'win', w: 1.2 }, { lvl: 0, side: 's', c: 11.4, kind: 'win', w: 1.2 },
        { lvl: 1, side: 'n', c: 5, kind: 'win' }, { lvl: 1, side: 'n', c: 9, kind: 'win' }, { lvl: 1, side: 'e', c: 13.6, kind: 'win', w: 1.2 }, { lvl: 1, side: 's', c: 3, kind: 'win', w: 1.2 }, { lvl: 1, side: 's', c: 11, kind: 'win', w: 1.2 },
      ],
      stairs: [{ lvl: 0, x: -0.25, z: 8.55, dir: '+z' }],
      slabs: { 1: [-0.85, 12.15, 12.85, 14.85] },
      gaps: [{ side: 'w', c: 9, w: 1.4 }, { side: 'e', c: 8, w: 1.4 }, { side: 'n', c: 10, w: 1.2 }, { side: 'n', c: 6, w: 1.2 }, { side: 's', c: 7, w: 1.4 }],
    });
    // hall partition: breakable plywood screen splitting the floor
    this._panel(9.5, 9.0, 0.12, 3.0, FLOOR0, 2.4);
    // H4: two storeys at the C end, ladder on the east face
    this._bld({ id: tag + 'H4', x0: 15, x1: 23, z0: 5, z1: 11, n: 2, mat: A, tint: A3,
      open: [
        { lvl: 0, side: 's', c: 19, kind: 'door' }, { lvl: 0, side: 'e', c: 8, kind: 'win', w: 1.4 }, { lvl: 0, side: 'n', c: 19, kind: 'bwin', w: 1.2 },
        { lvl: 1, side: 's', c: 19.6, kind: 'win', w: 1.2 }, { lvl: 1, side: 'e', c: 8, kind: 'win', w: 1.4 }, { lvl: 1, side: 'n', c: 17, kind: 'win' },
      ],
      stairs: [{ lvl: 0, x: 16.6, z: 10.25, dir: '+x' }, { lvl: 1, x: 21.6, z: 5.75, dir: '-x' }],
      gaps: [{ side: 'e', c: 8, w: 1.2 }, { side: 'w', c: 8, w: 1.4 }],
    });
    const R = fy(2);
    // rooftop plank walks (across the 2 m alleys) and the street sky-bridge
    const plank = (cx, cz, sx, sz) => { this.B(cx, cz, sx, sz, R - 0.2, 0.2, 'plank'); };
    plank(-12, 6.6, 2.4, 1.4); plank(-2, 9, 2.4, 1.4); plank(14, 8, 2.4, 1.4);
    this._node(-12, R, 6.6, 'plank', { bld: tag + 'P1' }); this._node(-2, R, 9, 'plank', { bld: tag + 'P2' }); this._node(14, R, 8, 'plank', { bld: tag + 'P3' });
    // sky-bridge over the street from the H2 roof to the opposite hall roof (rails keep you on it)
    this.B(-7, 0, 1.8, 10.6, R - 0.25, 0.25, 'metal');
    this.B(-7.85, 0, 0.1, 10.6, R, 1.0, 'darkmetal'); this.B(-6.15, 0, 0.1, 10.6, R, 1.0, 'darkmetal');
    this.L(-7.9, 0, 0.04, 9.4, R + 1.0, 0.05, LAMP_AMBER); this.L(-6.1, 0, 0.04, 9.4, R + 1.0, 0.05, LAMP_AMBER);
    for (const z of [-3.6, -1.2, 1.2, 3.6]) this._node(-7, R, z, 'bridge', { bld: tag + 'SB', perch: [z > 0 ? -1 : 1, 0], perchKind: 'bridge' });
    // ladders (H3 back wall, H4 east wall) and ziplines (H1 roof -> B road, H3 roof -> north flank)
    this._ladder(10, 15, 0, 1, 0, R, tag + 'H3');
    this._ladder(23, 8, 1, 0, 0, R, tag + 'H4');
    this.B(-20.55, 9, 0.3, 0.3, fy(3), 3.1, 'darkmetal'); this.L(-20.55, 9, 0.36, 0.36, fy(3) + 2.95, 0.12, LAMP_AMBER, 1);
    this._zipline([-20.55, fy(3) + 2.9, 9], [-37, null, 1], tag + 'H1');
    this.B(6, 14.55, 0.3, 0.3, R, 3.1, 'darkmetal'); this.L(6, 14.55, 0.36, 0.36, R + 2.95, 0.12, LAMP_AMBER, 1);
    this._zipline([6, R + 2.9, 14.55], [6, null, 35], tag + 'H3');
    // street furniture: low walls, crates, a market stall (cover inside the district)
    this.B(-9, 1.8, 3, 0.6, 0, 1.1, 'adobe', true, A2);
    this.B(12.5, -1.5, 1.4, 1.4, 0, 1.4, 'crate');
    this.B(14.5, -2.4, 2.2, 1.0, 0, 1.0, 'plank'); this.B(14.5, -2.4, 2.6, 1.4, 2.3, 0.1, 'rust', false); this.B(13.3, -2.4, 0.1, 0.1, 1.0, 1.3, 'darkmetal', false);
    this.B(-20, 2.0, 1.2, 1.2, 0, 1.2, 'crate');
    this.L(0, 2.4, 0.3, 0.3, 4.2, 0.2, LAMP_AMBER, 2);
    // perch-friendly cover in the back yards
    this.B(-6, 17.5, 3.2, 0.8, 0, 1.15, 'sandbag'); this.B(8, 18.5, 3.2, 0.8, 0, 1.15, 'sandbag');
  },
  _district(cx, cz) {
    const level = this._districtLevel;
    const id = this.perchClusters.length;
    this.perchClusters.push({ id, name: 'OUTPOST', x: cx, z: cz, r: 30, district: true });
    this.districts.push({ name: 'THE OUTPOST', x: cx, z: cz, hx: 26, hz: 22 });
    this._cluster = id;
    this._frame(cx, cz, 0, level); this._districtHalf('N');
    this._frame(cx, cz, 2, level); this._districtHalf('S');
    // street lamps along the main street
    this._frame(cx, cz, 0, level);
    for (const x of [-16, 0, 16]) { this.B(x, -3.6, 0.25, 0.25, 0, 5, 'darkmetal'); this.L(x, -3.6, 0.5, 0.5, 5, 0.12, LAMP_AMBER); }
    this._cluster = -1;
  },

  // ------------------------------------------------------------------------------------------------ scattered
  /** Hangar: open hall with a side mezzanine and an exterior roof ladder. */
  _hangar(tag) {
    this._bld({ id: tag, x0: -9, x1: 9, z0: -7, z1: 7, n: 2, mat: 'metal', tint: 0x7d7a70,
      open: [
        { lvl: 0, side: 's', c: -1, kind: 'gate', w: 6, h: 4.0 }, { lvl: 0, side: 'n', c: -3, kind: 'gate', w: 6, h: 4.0 }, { lvl: 0, side: 'w', c: -3, kind: 'door' }, { lvl: 0, side: 'e', c: -3, kind: 'bdoor', w: 1.6 },
        { lvl: 1, side: 'e', c: -3, kind: 'win' }, { lvl: 1, side: 'e', c: 2, kind: 'win' }, { lvl: 1, side: 's', c: 7.5, kind: 'win', w: 1.2 }, { lvl: 1, side: 'n', c: 7.5, kind: 'win', w: 1.2 },
      ],
      stairs: [{ lvl: 0, x: 2.55, z: 6.25, dir: '+x' }],
      slabs: { 1: [6.15, -6.85, 8.85, 6.85] },
      gaps: [{ side: 'w', c: 3, w: 1.2 }],
    });
    this._ladder(-9, 3, -1, 0, 0, fy(2), tag);
    // parked cargo inside for cover
    this.B(-4, 2, 3, 2, 0, 1.6, 'container', true, 0x6b7444); this.B(1, -3.5, 1.4, 1.4, 0, 1.4, 'crate'); this.B(-6, -4.5, 2.2, 1.2, 0, 1.1, 'metal');
    this.L(-1, -7.2, 5, 0.04, 4.2, 0.12, LAMP_AMBER); this.L(1, 7.2, 5, 0.04, 4.2, 0.12, LAMP_AMBER);
  },
  _scattered() {
    for (const m of [1, -1]) {
      const id = this.perchClusters.length;
      this.perchClusters.push({ id, name: 'HANGAR', x: -122 * m, z: 128 * m, r: 16 });
      this._cluster = id;
      this._frame(-122 * m, 128 * m, m > 0 ? 0 : 2, this._hangarLevel[m > 0 ? 0 : 1]);
      this._hangar('HG' + (m > 0 ? 'N' : 'S'));
      this._cluster = -1;
    }
    for (const m of [1, -1]) {
      const id = this.perchClusters.length;
      this.perchClusters.push({ id, name: 'FLANK BUNKER', x: -214 * m, z: -20 * m, r: 12 });
      this._cluster = id;
      this._frame(-214 * m, -20 * m, m > 0 ? 1 : 3, this._bunkerLevel[m > 0 ? 0 : 1]);
      this._bunker(0, 0, 0);
      this._bunkerNodes('BK' + (m > 0 ? 'W' : 'E'));
      this._cluster = -1;
    }
  },
  /** Nav nodes for a _bunker() at the current frame origin (roof perches + exterior stair). */
  _bunkerNodes(tag) {
    const sb = this._node(-13.3, 0, 0, 'stair', { bld: tag });
    this.navNodes[sb].y = this.heightAt(this.navNodes[sb].x, this.navNodes[sb].z);
    const sm = this._node(-9.3, 1.7, 0, 'stair', { bld: tag });
    const st = this._node(-5.2, 3.4, 0, 'stair', { bld: tag });
    this._link(sb, sm, 'stair'); this._link(sm, st, 'stair');
    this._node(-3, 3.4, 0, 'roof', { bld: tag }); this._node(1, 3.4, 0, 'roof', { bld: tag });
    this._node(0, 3.4, 2.8, 'roof', { bld: tag, perch: [0, 1] }); this._node(0, 3.4, -2.8, 'roof', { bld: tag, perch: [0, -1] });
    this._node(4.6, 3.4, 0, 'roof', { bld: tag, perch: [1, 0] });
    // inside (doors on both long walls)
    this._node(0, 0.05, 0, 'room', { bld: tag }); this._node(-4.4, 0.05, 2.6, 'window', { bld: tag, perch: [0, 1], perchKind: 'window' }); this._node(-2.5, 0.05, -2.6, 'window', { bld: tag, perch: [0, -1], perchKind: 'window' });
    this._node(0, 0.05, 2.5, 'door', { bld: tag, perch: [0, 1], perchKind: 'door' }); this._node(4.2, 0.05, -2.5, 'door', { bld: tag, perch: [0, -1], perchKind: 'door' });
    this._node(0, 0, 5, 'street', { bld: null }); this._node(4.2, 0, -5, 'street', { bld: null });
  },
  /** Nav nodes for a relay tower (called from _relayTower in its own frame). */
  _towerNodes(tag) {
    const n0 = this._node(-11.8, 0, -3.1, 'stair', { bld: tag });
    this.navNodes[n0].y = this.heightAt(this.navNodes[n0].x, this.navNodes[n0].z);
    const nm = this._node(-8.1, 2.2, -3.1, 'stair', { bld: tag });
    const n1 = this._node(-4.3, 4.4, -3.1, 'stair', { bld: tag });
    this._link(n0, nm, 'stair'); this._link(nm, n1, 'stair');
    const n2 = this._node(-4.3, 4.4, -1.55, 'terrace', { bld: tag });
    const n3 = this._node(-4.85, 4.4 + 0.3, 0, 'stair', { bld: tag });
    const n3m = this._node(-3.0, 6.3, 0, 'stair', { bld: tag });
    const n4 = this._node(-0.55, 8.0, 0, 'stair', { bld: tag });
    this._link(n2, n3, 'stair'); this._link(n3, n3m, 'stair'); this._link(n3m, n4, 'stair');
    // terrace: south walk + north walk around the upper room (crossing over the low end of the roof stair)
    this._node(-4.2, 4.4, -3.8, 'terrace', { bld: tag }); this._node(-1.2, 4.4, -3.8, 'terrace', { bld: tag, perch: [0, -1] });
    this._node(1.8, 4.4, -3.6, 'terrace', { bld: tag }); this._node(3.7, 4.4, -3.6, 'terrace', { bld: tag, perch: [1, -1] });

    this._node(1.5, 8.0, 0, 'roof', { bld: tag }); this._node(3.8, 8.0, 1.6, 'roof', { bld: tag, perch: [0, 1] }); this._node(3.8, 8.0, -1.6, 'roof', { bld: tag, perch: [0, -1] });
    this._node(4.0, 8.0, 0, 'roof', { bld: tag });
  },

  // ------------------------------------------------------------------------------------------------ nav graph
  /**
   * Validate nodes (standing room, real floor) and auto-link every pair within reach on the same level whose straight
   * path is walkable (floor all the way, no wall, no hole). Explicit links (stairs, ladders, ziplines, drops) are kept.
   * Each node gets: links [{to, cost, type}], and the graph gets perches per control point.
   */
  _buildNavGraph() {
    const N = this.navNodes;
    const tmp = new THREE.Vector3(), o = new THREE.Vector3(), d = new THREE.Vector3();
    // 1) snap + validate
    for (const n of N) {
      if (n.kind === 'street' || n.kind === 'zipEnd' || (n.kind === 'ladder' && n.y <= this.heightAt(n.x, n.z) + 0.1) || (n.kind === 'stair' && n.y <= this.heightAt(n.x, n.z) + 0.1)) {
        n.y = this.groundY(n.x, n.z, this.heightAt(n.x, n.z) + 0.3);
      } else if (!n.stairMid) {
        const g = this.groundY(n.x, n.z, n.y + 0.2);
        if (Math.abs(g - n.y) < 0.45) n.y = g;
      }
      tmp.set(n.x, n.y, n.z);
      this.resolveCollision(tmp, 0.36, 1.7);
      n.bad = !n.stairMid && (Math.hypot(tmp.x - n.x, tmp.z - n.z) > 0.12 || Math.abs(this.groundY(n.x, n.z, n.y + 0.2) - n.y) > 0.3);
    }
    // 2) explicit links
    const addLink = (a, b, type, cost) => { if (!N[a].links.some((l) => l.to === b)) N[a].links.push({ to: b, cost, type }); };
    for (const L of this.navLinks) {
      const A = N[L.a], Bn = N[L.b];
      const base = Math.hypot(A.x - Bn.x, A.y - Bn.y, A.z - Bn.z);
      const cost = L.type === 'ladder' ? base * 2.2 + 1.5 : L.type === 'zip' ? base * 0.35 : L.type === 'drop' ? base + 1 : base * 1.3;
      addLink(L.a, L.b, L.type, cost);
      if (!L.oneway) addLink(L.b, L.a, L.type, L.type === 'drop' ? cost : cost);
      if (L.type !== 'stair' || true) { A.bad = A.bad && L.type !== 'zip'; Bn.bad = Bn.bad && L.type !== 'zip'; }
    }
    // 3) auto links: same level, within 4.3 m, straight walk validated
    const walkable = (A, Bn) => {
      const dx = Bn.x - A.x, dz = Bn.z - A.z, L = Math.hypot(dx, dz);
      if (L < 0.05) return true;
      const ux = dx / L, uz = dz / L;
      const steps = Math.ceil(L / 0.25);
      for (let i = 1; i < steps; i++) {
        const t = i / steps, x = A.x + dx * t, z = A.z + dz * t, yl = A.y + (Bn.y - A.y) * t;
        const g = this.groundY(x, z, yl + 0.1);
        if (Math.abs(g - yl) > 0.36) return false;
        // side clearance (shoulders)
        for (const sgn of [-1, 1]) {
          const g2 = this.groundY(x - uz * 0.3 * sgn, z + ux * 0.3 * sgn, yl + 0.1);
          if (g2 < yl - 0.6) return false;
        }
      }
      for (const h of [0.45, 1.35]) for (const off of [-0.34, 0, 0.34]) {
        o.set(A.x - uz * off, A.y + h, A.z + ux * off);
        d.set(dx, (Bn.y - A.y), dz);
        const hit = this.raycast(o, d, Math.hypot(dx, Bn.y - A.y, dz));
        if (hit) return false;
      }
      return true;
    };
    // spatial hash
    const cell = 5, hash = new Map();
    N.forEach((n) => { if (n.bad || n.stairMid) return; const k = Math.floor(n.x / cell) * 73856093 ^ Math.floor(n.z / cell) * 19349663; let a = hash.get(k); if (!a) hash.set(k, a = []); a.push(n); });
    for (const A of N) {
      if (A.bad || A.stairMid) continue;
      const ci = Math.floor(A.x / cell), cj = Math.floor(A.z / cell);
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
        const arr = hash.get((ci + di) * 73856093 ^ (cj + dj) * 19349663);
        if (!arr) continue;
        for (const Bn of arr) {
          if (Bn.id <= A.id) continue;
          if (Math.abs(Bn.y - A.y) > 0.38) continue;
          const dist = Math.hypot(Bn.x - A.x, Bn.z - A.z);
          if (dist > 4.3) continue;
          if (A.links.some((l) => l.to === Bn.id)) continue;
          if (!walkable(A, Bn)) continue;
          addLink(A.id, Bn.id, 'walk', dist); addLink(Bn.id, A.id, 'walk', dist);
        }
      }
    }
    this.navGraph = { nodes: N };
  },
};

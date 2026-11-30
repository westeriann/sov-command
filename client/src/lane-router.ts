// Finding the way a trade lane runs: through the water (round headlands, through straits and canals)
// and over land by caravan, from coast to coast. Pure computation on a copy of the province map, so it
// runs in a worker (lane-worker.ts) and never holds up the game; Shipping draws what it returns.

export type Pt = [number, number];
export const GW = 1024, GH = 512; // the sea grid: about 40 km a cell

/** What the router needs of each province. */
export interface RouterProvince { id: number; kind: 'land' | 'sea'; adj: number[]; label: Pt }
/** The province map, as the router sees it. */
export interface RouterMap { width: number; height: number; grid: Uint16Array; provinces: RouterProvince[] }
export interface Stretch { pts: Pt[]; land: boolean }

export class LaneRouter {
  private zoneOf = new Int32Array(GW * GH).fill(-1); // the sea zone under each cell (-1 land or unknown)
  private sea: Uint8Array; // 1 = open water, 2 = water next to land
  private pol: { width: number; height: number; grid: Uint16Array; provinces: Map<number, RouterProvince>; provinceAt(lat: number, lon: number): RouterProvince | undefined };

  constructor(m: RouterMap) {
    const provinces = new Map(m.provinces.map((p) => [p.id, p]));
    this.pol = {
      width: m.width, height: m.height, grid: m.grid, provinces,
      provinceAt(lat, lon) {
        const x = Math.floor((((lon + 180) % 360 + 360) % 360) / 360 * m.width) % m.width;
        const y = Math.min(m.height - 1, Math.max(0, Math.floor((90 - lat) / 180 * m.height)));
        return provinces.get(m.grid[y * m.width + x]);
      },
    };
    this.sea = this.seaGrid();
  }

  /** A route in stretches: by water (sea and canals) and overland (caravans), drawn from coast to coast. */
  stretches(path: number[], canals: Set<number>, ends?: [number | null, number | null]): { pts: Pt[]; land: boolean }[] {
    const P = (id: number | null | undefined) => (id === null || id === undefined ? undefined : this.pol.provinces.get(id));
    const water = (id: number) => P(id)?.kind === 'sea' || canals.has(id);
    // edge i joins path[i-1] and path[i]: by water only when both ends are water
    const runs: { from: number; to: number; land: boolean }[] = [];
    for (let i = 1; i < path.length; i++) {
      const land = !(water(path[i - 1]) && water(path[i]));
      const last = runs[runs.length - 1];
      if (last && last.land === land) last.to = i; else runs.push({ from: i - 1, to: i, land });
    }
    // where the sea meets a land province: the water cell next to it (both the ships and the caravans meet there)
    const coast = (id: number): Pt | undefined => { const l = P(id)?.label; return l ? this.seaPoint(l) : undefined; };
    const out: { pts: Pt[]; land: boolean }[] = [];
    for (const r of runs) {
      const ids = path.slice(r.from, r.to + 1);
      if (r.land) {
        // caravans: over the land provinces, from the coast where the ships put in (never from a sea zone's middle)
        const pts: Pt[] = [];
        ids.forEach((id, k) => {
          const p = P(id);
          if (!p) return;
          if (p.kind !== 'sea') { pts.push(p.label as Pt); return; }
          const land = ids[k === 0 ? 1 : k - 1];
          const c = land !== undefined ? coast(land) : undefined;
          if (c) pts.push(c);
        });
        if (pts.length > 1) out.push({ pts: smooth(continuous(pts)), land: true });
        continue;
      }
      // by water: from the port (or the land before the run) to the port (or the land after it), through any canal
      const startLand = r.from > 0 ? path[r.from - 1] : ends?.[0];
      const endLand = r.to < path.length - 1 ? path[r.to + 1] : ends?.[1];
      const first = P(ids[0]), last = P(ids[ids.length - 1]);
      let at = (first?.kind === 'sea' ? P(startLand)?.label ?? first?.label : first?.label) as Pt | undefined;
      const end = (last?.kind === 'sea' ? P(endLand)?.label ?? last?.label : last?.label) as Pt | undefined;
      if (!at || !end) continue;
      const pts: Pt[] = [at];
      let zones: number[] = [];
      const sail = (to: Pt) => { if (zones.length) pts.push(...this.seaPath(at!, to, zones).slice(1)); else pts.push(to); at = to; zones = []; };
      for (const [k, id] of ids.entries()) {
        if (canals.has(id)) {
          if (k > 0) sail(P(id)!.label as Pt); // through the canal: straight across the land between the two seas
          continue;
        }
        zones.push(id);
      }
      sail(end);
      if (pts.length > 1) out.push({ pts: smooth(simplify(continuous(pts))), land: false });
    }
    return out;
  }

  /** The water cell nearest a point, as lon/lat (where a line from the land meets the sea). */
  private seaPoint(p: Pt): Pt {
    const [x, y] = this.nearestSea(this.cell(p));
    return [((x + 0.5) / GW) * 360 - 180, 90 - ((y + 0.5) / GH) * 180];
  }

  // ---- routing through water ----
  private seaGrid() {
    const g = new Uint8Array(GW * GH), pol = this.pol;
    for (let y = 0; y < GH; y++) {
      const lat = 90 - ((y + 0.5) / GH) * 180;
      for (let x = 0; x < GW; x++) {
        const lon = ((x + 0.5) / GW) * 360 - 180;
        const p = pol.provinceAt(lat, lon);
        g[y * GW + x] = !p || p.kind === 'sea' ? 1 : 0;
        this.zoneOf[y * GW + x] = p && p.kind === 'sea' ? p.id : -1;
      }
    }
    // water touching land costs more: ships keep a little off the coast
    const out = g.slice();
    for (let y = 1; y < GH - 1; y++) for (let x = 0; x < GW; x++) {
      const i = y * GW + x;
      if (!g[i]) continue;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (!g[(y + dy) * GW + ((x + dx + GW) % GW)]) { out[i] = 2; break; }
    }
    return out;
  }

  private cell(p: Pt): [number, number] {
    return [Math.floor(((p[0] + 180) / 360) * GW) % GW, Math.min(GH - 1, Math.max(0, Math.floor(((90 - p[1]) / 180) * GH)))];
  }

  /**
   * By water from a to b through these sea zones (in order). The search keeps to the zones and the ones
   * beside them (then a ring wider, then anywhere within a short search); where none gets through (a strait
   * too narrow for the coarse grid) the way is split at a zone in the middle and each half tried again, down
   * to single hops looked up on the full province map. Never an open-ended search: that froze the game.
   */
  private seaPath(a: Pt, b: Pt, zones: number[]): Pt[] {
    const ring = (set: Set<number>) => { const out = new Set(set); for (const id of set) for (const q of this.pol.provinces.get(id)?.adj ?? []) if (this.pol.provinces.get(q)?.kind === 'sea') out.add(q); return out; };
    const near = ring(new Set(zones));
    // a strait the coarse grid cannot see: the detailed map nearby; an open search only if it does not wander far
    const r = this.leg(a, b, near) ?? this.leg(a, b, ring(near)) ?? this.fineOnly(a, b) ?? this.direct(a, b, this.leg(a, b, null));
    if (r) return r;
    if (zones.length <= 2) return this.fine(a, b);
    const m = zones.length >> 1, mid = this.pol.provinces.get(zones[m])?.label as Pt | undefined;
    if (!mid) return this.fine(a, b);
    return [...this.seaPath(a, mid, zones.slice(0, m + 1)), ...this.seaPath(mid, b, zones.slice(m)).slice(1)];
  }

  /** One leg by water (inside a corridor of sea zones, or anywhere), found once and shared by every lane that uses it (null: no way through). */
  private legs = new Map<string, Pt[] | null>();
  private leg(a: Pt, b: Pt, corridor: Set<number> | null): Pt[] | null {
    const k = (p: Pt) => `${p[0].toFixed(2)},${p[1].toFixed(2)}`;
    const z = corridor ? [...corridor].sort((x, y) => x - y).join('.') : 'all';
    const key = `${k(a)}>${k(b)}|${z}`;
    if (!this.legs.has(key)) {
      const back = this.legs.get(`${k(b)}>${k(a)}|${z}`);
      this.legs.set(key, back !== undefined ? back && [...back].reverse() : this.route(a, b, corridor, corridor ? 200_000 : 60_000));
    }
    const h = this.legs.get(key)!;
    return h && h.map((p) => [p[0], p[1]] as Pt);
  }

  /** A route kept only if it is not a long detour (more than 2.5 times the direct distance and 600 km more). */
  private direct(a: Pt, b: Pt, r: Pt[] | null): Pt[] | null {
    if (!r) return null;
    const km = (p: Pt, q: Pt) => dist(p, q) * 111;
    let L = 0;
    for (let i = 1; i < r.length; i++) L += km(r[i - 1], r[i]);
    const D = km(a, b);
    return L > D * 2.5 && L - D > 600 ? null : r;
  }

  /** The detailed map near the two ends, or null when it finds no way (or the box is too big). */
  private fineOnly(a: Pt, b: Pt): Pt[] | null {
    const key = `${a.join()}>${b.join()}`;
    if (this.fines.has(key)) return this.fines.get(key)!.map((p) => [p[0], p[1]] as Pt);
    const h = this.fineRoute(a, b, 60);
    if (h) this.fines.set(key, h);
    return h;
  }

  /** A short hop on the full province map, for straits the coarse grid cannot see (kept, like the legs). */
  private fines = new Map<string, Pt[]>();
  private fine(a: Pt, b: Pt): Pt[] {
    const key = `${a.join()}>${b.join()}`;
    let h = this.fines.get(key);
    if (!h) { h = this.fineRoute(a, b, 60) ?? [a, b]; this.fines.set(key, h); }
    return h.map((p) => [p[0], p[1]] as Pt);
  }

  // search memory, kept between searches; a stamp marks which cells this search has touched
  private cost = new Float32Array(GW * GH);
  private prev = new Int32Array(GW * GH);
  private seen = new Uint32Array(GW * GH);
  private stamp = 0;

  /** The cheapest way by water from a to b on the sea grid (A*), as lon/lat points. */
  private route(a: Pt, b: Pt, corridor: Set<number> | null, maxSteps: number): Pt[] | null {
    const zoneOf = this.zoneOf;
    const [ax, ay] = this.nearestSea(this.cell(a)), [bx, by] = this.nearestSea(this.cell(b));
    const start = ay * GW + ax, goal = by * GW + bx;
    const cost = this.cost, prev = this.prev, seen = this.seen, stamp = ++this.stamp;
    const costOf = (i: number) => (seen[i] === stamp ? cost[i] : Infinity);
    const h = (i: number) => { const x = i % GW, y = (i / GW) | 0; const dx = Math.min(Math.abs(x - bx), GW - Math.abs(x - bx)); return Math.hypot(dx, y - by); };
    const heap = new Heap();
    cost[start] = 0; prev[start] = -1; seen[start] = stamp; heap.push(start, h(start));
    let steps = 0;
    while (heap.size && steps++ < maxSteps) {
      const i = heap.pop();
      if (i === goal) break;
      const x = i % GW, y = (i / GW) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const ny = y + dy;
        if (ny < 0 || ny >= GH) continue;
        const j = ny * GW + ((x + dx + GW) % GW);
        if (!this.sea[j]) continue;
        if (corridor && j !== goal && zoneOf[j] >= 0 && !corridor.has(zoneOf[j])) continue;
        // never slip diagonally between two land cells (that is how lanes cut across isthmuses)
        if (dx && dy && !(this.sea[y * GW + ((x + dx + GW) % GW)] && this.sea[ny * GW + x])) continue;
        const c = cost[i] + (dx && dy ? 1.414 : 1) * (this.sea[j] === 2 ? 2.2 : 1);
        if (c < costOf(j)) { cost[j] = c; prev[j] = i; seen[j] = stamp; heap.push(j, c + h(j) * 1.15); } // a touch greedy: long legs (ocean to ocean) stay quick
      }
    }
    // no way found on the coarse grid: a strait too narrow for it. Look again on the full province map.
    if (seen[goal] !== stamp || (prev[goal] < 0 && goal !== start)) return null;
    const cells: number[] = [];
    for (let i = goal; i >= 0; i = prev[i]) { cells.push(i); if (i === start) break; }
    cells.reverse();
    const pts: Pt[] = cells.map((i) => [((i % GW) + 0.5) / GW * 360 - 180, 90 - (((i / GW) | 0) + 0.5) / GH * 180]);
    // keep longitudes continuous across the date line
    for (let k = 1; k < pts.length; k++) { while (pts[k][0] - pts[k - 1][0] > 180) pts[k][0] -= 360; while (pts[k][0] - pts[k - 1][0] < -180) pts[k][0] += 360; }
    return pts;
  }

  /**
   * The way by water on the full-resolution province map (about 10 km a pixel), searched only in a box
   * round the two ends (margin in pixels): finds the narrow straits the coarse grid cannot see.
   */
  private fineRoute(a: Pt, b: Pt, margin: number): Pt[] | null {
    const pol = this.pol, W = pol.width, H = pol.height;
    if (!W || !H) return null;
    const px = (p: Pt): [number, number] => [Math.floor(((p[0] + 180) / 360) * W) % W, Math.min(H - 1, Math.max(0, Math.floor(((90 - p[1]) / 180) * H)))];
    let [ax, ay] = px(a), [bx, by] = px(b);
    if (Math.abs(ax - bx) > W / 2) { if (ax < bx) ax += W; else bx += W; } // the short way round the date line
    const x0 = Math.min(ax, bx) - margin, y0 = Math.max(0, Math.min(ay, by) - margin);
    const bw = Math.min(W, Math.abs(ax - bx) + 2 * margin + 1), bh = Math.min(H - y0, Math.abs(ay - by) + 2 * margin + 1);
    if (bw * bh > 250_000) return null; // only short hops: a big box takes seconds
    const water = (x: number, y: number) => pol.provinces.get(pol.grid[(y + y0) * W + (((x + x0) % W) + W) % W])?.kind === 'sea';
    const n = bw * bh, cost = new Float32Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1);
    // start and goal: the nearest water to each end, inside the box
    const near = (cx: number, cy: number) => {
      for (let r = 0; r < 40; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        const x = cx - x0 + dx, y = cy - y0 + dy;
        if (x >= 0 && y >= 0 && x < bw && y < bh && water(x, y)) return y * bw + x;
      }
      return -1;
    };
    const start = near(ax, ay), goal = near(bx, by);
    if (start < 0 || goal < 0) return null;
    const gx = goal % bw, gy = (goal / bw) | 0;
    const heap = new Heap();
    cost[start] = 0; heap.push(start, 0);
    let steps = 0;
    while (heap.size && steps++ < 250_000) {
      const i = heap.pop();
      if (i === goal) break;
      const x = i % bw, y = (i / bw) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= bw || ny >= bh || !water(nx, ny)) continue;
        if (dx && dy && !(water(x + dx, y) && water(x, y + dy))) continue; // never slip diagonally between two pieces of land
        const j = ny * bw + nx, c = cost[i] + (dx && dy ? 1.414 : 1);
        if (c < cost[j]) { cost[j] = c; prev[j] = i; heap.push(j, c + Math.hypot(nx - gx, ny - gy)); }
      }
    }
    if (prev[goal] < 0 && goal !== start) return null;
    const cells: number[] = [];
    for (let i = goal; i >= 0; i = prev[i]) { cells.push(i); if (i === start) break; }
    cells.reverse();
    // every few pixels is plenty once smoothed
    const pts: Pt[] = cells.filter((_, k) => k % 4 === 0 || k === cells.length - 1).map((i) => {
      const x = (i % bw) + x0, y = ((i / bw) | 0) + y0;
      return [((x + 0.5) / W) * 360 - 180, 90 - ((y + 0.5) / H) * 180] as Pt;
    });
    for (let k = 1; k < pts.length; k++) { while (pts[k][0] - pts[k - 1][0] > 180) pts[k][0] -= 360; while (pts[k][0] - pts[k - 1][0] < -180) pts[k][0] += 360; }
    return [a, ...pts, b];
  }

  private nearestSea([x, y]: [number, number]): [number, number] {
    if (this.sea[y * GW + x]) return [x, y];
    for (let r = 1; r < 30; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const ny = y + dy;
      if (ny < 0 || ny >= GH) continue;
      const nx = (x + dx + GW) % GW;
      if (this.sea[ny * GW + nx]) return [nx, ny];
    }
    return [x, y];
  }
}

class Heap {
  private items: number[] = [];
  private keys: number[] = [];
  get size() { return this.items.length; }
  push(item: number, key: number) {
    const it = this.items, ks = this.keys;
    it.push(item); ks.push(key);
    let i = it.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (ks[p] <= ks[i]) break;
      [it[p], it[i]] = [it[i], it[p]]; [ks[p], ks[i]] = [ks[i], ks[p]];
      i = p;
    }
  }
  pop() {
    const it = this.items, ks = this.keys, top = it[0];
    const li = it.pop()!, lk = ks.pop()!;
    if (it.length) {
      it[0] = li; ks[0] = lk;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < it.length && ks[l] < ks[m]) m = l;
        if (r < it.length && ks[r] < ks[m]) m = r;
        if (m === i) break;
        [it[m], it[i]] = [it[i], it[m]]; [ks[m], ks[i]] = [ks[i], ks[m]];
        i = m;
      }
    }
    return top;
  }
}

export const dist = (a: Pt, b: Pt) => Math.hypot((b[0] - a[0]) * Math.cos(((a[1] + b[1]) / 2) * (Math.PI / 180)), b[1] - a[1]);

/** Drop grid points that lie nearly on the line between their neighbours. */
export function simplify(pts: Pt[]) {
  if (pts.length < 3) return pts;
  const out: Pt[] = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = out[out.length - 1], b = pts[i], c = pts[i + 1];
    const cross = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
    if (cross > 0.08 || dist(a, b) > 6) out.push(b);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/** Gentle curves through the points (Chaikin), as a ship's track would run. */
export function smooth(pts: Pt[]) {
  let line = pts;
  for (let k = 0; k < 3 && line.length > 2; k++) {
    const next: Pt[] = [line[0]];
    for (let i = 0; i < line.length - 1; i++) {
      const [a, b] = [line[i], line[i + 1]];
      next.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25], [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
    }
    next.push(line[line.length - 1]);
    line = next;
  }
  return line;
}

/** Keep longitudes continuous along a whole line (each leg is, but where two legs meet one may be a full turn of the globe off). */
export function continuous(pts: Pt[]) {
  const out = pts.map((p) => [p[0], p[1]] as Pt);
  for (let k = 1; k < out.length; k++) {
    while (out[k][0] - out[k - 1][0] > 180) out[k][0] -= 360;
    while (out[k][0] - out[k - 1][0] < -180) out[k][0] += 360;
  }
  return out;
}

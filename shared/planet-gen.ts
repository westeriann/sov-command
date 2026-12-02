// A planet of the player's own making: from a painted height map (the
// scenario editor's Planet tab) to everything the game needs. Climate from
// latitude, height and distance from the sea; biomes from climate; land
// provinces, cities and sea zones grown from seeds; names, people and
// resources; starting nations; and the outlines the map draws. The same
// height map and seed always give the same planet, so the world (in its
// worker) and the map (in the page) build identical ones.

import type { RawProvince, RawWorld } from './scenario';
import { randomNation } from './scenario';

/** The painted planet, as a scenario keeps it. */
export interface PlanetSpec {
  v: 1;
  /** Painted grid: 720 × 360 (half a degree a cell). */
  w: number;
  h: number;
  seed: number;
  /** How many nations to start with. */
  nations: number;
  /** The heights, deflated and base64 (see encodeHeights): 0-127 sea (deep to shallow), 128-255 land (low to high). */
  heights: string;
}

export const PAINT_W = 720, PAINT_H = 360;
/** The planet the game plays on: a quarter of a degree a cell. */
export const GEN_W = 1440, GEN_H = 720;
export const BIOMES = ['ocean', 'ice', 'tundra', 'boreal', 'temperate_forest', 'grassland', 'steppe', 'shrubland', 'savanna', 'rainforest', 'desert_sand', 'desert_rock', 'mountain_wet', 'mountain_dry', 'lake'] as const;
const B = Object.fromEntries(BIOMES.map((b, i) => [b, i])) as Record<(typeof BIOMES)[number], number>;

/** Painted height (0-255) to metres. */
export const metres = (v: number) => (v < 128 ? -6000 + (v / 127) * 5950 : (v - 128) * 50);
/** Metres to painted height. */
export const painted = (m: number) => (m < 0 ? Math.max(0, Math.min(127, Math.round(((m + 6000) / 5950) * 127))) : Math.max(128, Math.min(255, 128 + Math.round(m / 50))));

// ---- storing the heights ---------------------------------------------------------------------

async function pump(data: Uint8Array, stream: CompressionStream | DecompressionStream) {
  const out = new Response(new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}
function toB64(u: Uint8Array) { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); }
function fromB64(s: string) { const b = atob(s); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
export async function encodeHeights(h: Uint8Array) { return toB64(await pump(h, new CompressionStream('deflate'))); }
export async function decodeHeights(s: string, n: number) {
  const u = await pump(fromB64(s), new DecompressionStream('deflate'));
  if (u.length !== n) throw new Error('The painted planet is damaged.');
  return u;
}

// ---- randomness and noise --------------------------------------------------------------------

export function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function hash2(x: number, y: number, s: number) { let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(s, 2147483647)) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
/** Smooth value noise on a plane that wraps east-west every `period` units. */
function vnoise(x: number, y: number, s: number, period: number) {
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const w = (i: number) => ((i % period) + period) % period;
  const a = hash2(w(x0), y0, s), b = hash2(w(x0 + 1), y0, s), c = hash2(w(x0), y0 + 1, s), d = hash2(w(x0 + 1), y0 + 1, s);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
/** Fractal noise, 0..1, from lon/lat in degrees; `scale` degrees for the largest features. */
export function fbm(lon: number, lat: number, s: number, scale: number, octaves = 4) {
  let sum = 0, amp = 1, norm = 0, f = 1 / scale;
  for (let o = 0; o < octaves; o++) {
    const period = Math.max(1, Math.round(360 * f));
    sum += amp * vnoise((lon + 180) * f, (lat + 90) * f, s + o * 101, period); norm += amp; amp *= 0.5; f *= 2;
  }
  return sum / norm;
}

// ---- making a painted planet to start from ----------------------------------------------------

/** Continents at random: the land share (0.1 to 0.6) decides where the sea level falls. */
export function randomContinents(seed: number, land = 0.32): Uint8Array {
  const out = new Uint8Array(PAINT_W * PAINT_H), field = new Float32Array(PAINT_W * PAINT_H);
  for (let y = 0; y < PAINT_H; y++) for (let x = 0; x < PAINT_W; x++) {
    const lon = (x + 0.5) / PAINT_W * 360 - 180, lat = 90 - (y + 0.5) / PAINT_H * 180;
    const warp = fbm(lon, lat, seed + 7, 60, 3) * 30;
    let v = fbm(lon + warp, lat + warp * 0.5, seed, 70, 6);
    v -= Math.pow(Math.abs(lat) / 90, 4) * 0.25; // fewer great polar continents
    field[y * PAINT_W + x] = v;
  }
  const sorted = Float32Array.from(field).sort();
  const sea = sorted[Math.floor((1 - Math.max(0.05, Math.min(0.7, land))) * sorted.length)];
  const top = sorted[sorted.length - 1];
  for (let i = 0; i < field.length; i++) {
    const v = field[i];
    out[i] = v < sea ? painted(-4500 * Math.min(1, (sea - v) / 0.12) - 60) : painted(Math.pow((v - sea) / (top - sea), 1.6) * 4200 + 20);
  }
  return out;
}

/** All sea: a blank planet to paint on. */
export const openOcean = () => new Uint8Array(PAINT_W * PAINT_H).fill(painted(-3800));

/** Raise or lower the painted planet round a point: a soft round brush (radius in cells). */
export function brush(h: Uint8Array, cx: number, cy: number, r: number, kind: 'land' | 'sea' | 'mountain' | 'smooth', strength = 1) {
  const r2 = r * r;
  const copy = kind === 'smooth' ? Uint8Array.from(h) : h;
  for (let dy = -Math.ceil(r); dy <= Math.ceil(r); dy++) {
    const y = cy + dy;
    if (y < 0 || y >= PAINT_H) continue;
    // cells get wider apart towards the poles: widen the brush east-west so it stays round on the globe
    const stretch = 1 / Math.max(0.15, Math.cos(((90 - (y + 0.5) / PAINT_H * 180) * Math.PI) / 180));
    for (let dx = -Math.ceil(r * stretch); dx <= Math.ceil(r * stretch); dx++) {
      const d2 = (dx / stretch) ** 2 + dy * dy;
      if (d2 > r2) continue;
      const x = (((cx + dx) % PAINT_W) + PAINT_W) % PAINT_W, i = y * PAINT_W + x;
      const k = (1 - d2 / r2) * strength, m = metres(h[i]);
      let next = m;
      if (kind === 'land') next = m < 50 ? m + (300 - m) * Math.min(1, k * 1.5) : m + 60 * k;
      else if (kind === 'mountain') next = Math.max(m, 0) + 700 * k;
      else if (kind === 'sea') next = m > -100 ? m - (m + 1500) * Math.min(1, k * 1.5) : m - 200 * k;
      else {
        let s = 0, n = 0;
        for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) { const yy = y + oy; if (yy < 0 || yy >= PAINT_H) continue; s += metres(copy[yy * PAINT_W + ((x + ox + PAINT_W) % PAINT_W)]); n++; }
        next = m + (s / n - m) * Math.min(1, k);
      }
      h[i] = painted(next);
    }
  }
}

// ---- the planet itself -----------------------------------------------------------------------

export interface GeneratedPlanet {
  raw: RawWorld;
  width: number;
  height: number;
  /** Province id of each cell. */
  grid: Uint16Array;
  biome: Uint8Array;
  elev: Int16Array;
  temp: Int8Array;
  moist: Uint8Array;
}

const SYL = ['ka', 'ra', 'lo', 'mi', 'ten', 'dor', 'el', 'va', 'sha', 'ri', 'gan', 'tu', 'bel', 'os', 'ar', 'na', 'zel', 'qu', 'ith', 'mar', 'ven', 'ol', 'ys', 'da', 'kor', 'fen', 'lu', 'sa', 'tor', 'ae', 'bri', 'cal', 'dun', 'hel', 'iro', 'jan', 'kel', 'mon', 'nor', 'pel'];
function placeName(rand: () => number) {
  const n = 2 + (rand() < 0.35 ? 1 : 0);
  let s = '';
  for (let i = 0; i < n; i++) s += SYL[Math.floor(rand() * SYL.length)];
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Cell area (km²) at a row. */
function cellArea(y: number, H: number, W: number) {
  const lat = 90 - (y + 0.5) / H * 180;
  return (111.32 * 360 / W) * (111.32 * 180 / H) * Math.cos((lat * Math.PI) / 180);
}

/** Build the whole planet from painted heights. Deterministic: the same heights and seed, the same planet. */
export function generatePlanet(paint: Uint8Array, seed: number, nationCount: number, onStep: (what: string) => void = () => {}): GeneratedPlanet {
  const W = GEN_W, H = GEN_H, N = W * H;
  const rand = mulberry(seed * 7919 + 13);
  const lonOf = (x: number) => (x + 0.5) / W * 360 - 180, latOf = (y: number) => 90 - (y + 0.5) / H * 180;
  onStep('Raising the land');
  // heights: the painting, smoothly enlarged, with a little roughness so coasts are not blocky
  const elev = new Int16Array(N);
  const pv = (x: number, y: number) => metres(paint[Math.max(0, Math.min(PAINT_H - 1, y)) * PAINT_W + (((x % PAINT_W) + PAINT_W) % PAINT_W)]);
  for (let y = 0; y < H; y++) {
    const fy = (y + 0.5) / 2 - 0.5, y0 = Math.floor(fy), ty = fy - y0;
    for (let x = 0; x < W; x++) {
      const fx = (x + 0.5) / 2 - 0.5, x0 = Math.floor(fx), tx = fx - x0;
      const base = (pv(x0, y0) * (1 - tx) + pv(x0 + 1, y0) * tx) * (1 - ty) + (pv(x0, y0 + 1) * (1 - tx) + pv(x0 + 1, y0 + 1) * tx) * ty;
      const lon = lonOf(x), lat = latOf(y);
      const rough = (fbm(lon, lat, seed + 3, 3, 3) - 0.5) * (Math.abs(base) < 400 ? 260 : 500);
      const ridges = base > 600 ? (fbm(lon, lat, seed + 5, 1.5, 3) - 0.5) * base * 0.35 : 0;
      elev[y * W + x] = Math.max(-8000, Math.min(8500, Math.round(base + rough + ridges)));
    }
  }
  const land = (i: number) => elev[i] > 0;
  onStep('Working out the climate');
  // distance from the sea (cells), for rain
  const dist = new Int16Array(N).fill(-1);
  const q = new Int32Array(N);
  let qh = 0, qt = 0;
  for (let i = 0; i < N; i++) if (!land(i)) { dist[i] = 0; q[qt++] = i; }
  while (qh < qt) {
    const i = q[qh++], x = i % W, y = (i / W) | 0, d = dist[i];
    if (d >= 60) continue;
    for (const j of [y * W + ((x + 1) % W), y * W + ((x - 1 + W) % W), y > 0 ? i - W : -1, y < H - 1 ? i + W : -1]) if (j >= 0 && dist[j] < 0) { dist[j] = d + 1; q[qt++] = j; }
  }
  const temp = new Int8Array(N), moist = new Uint8Array(N), biome = new Uint8Array(N);
  for (let y = 0; y < H; y++) {
    const lat = latOf(y), a = Math.abs(lat);
    const tLat = 28 - 0.006 * a * a - 0.12 * a; // about 28 °C at the equator, 13 at 45°, −22 at the poles
    // rain by belt: wet tropics, dry horse latitudes, wet westerlies, dry poles
    const belt = 0.55 + 0.4 * Math.cos((a / 90) * Math.PI * 3) * (a < 70 ? 1 : 0.5) - (a > 65 ? 0.25 : 0);
    for (let x = 0; x < W; x++) {
      const i = y * W + x, lon = lonOf(x), e = Math.max(0, elev[i]);
      const t = tLat - e * 0.0065 + (fbm(lon, lat, seed + 11, 20, 3) - 0.5) * 4;
      temp[i] = Math.max(-60, Math.min(45, Math.round(t)));
      if (!land(i)) { biome[i] = B.ocean; moist[i] = 255; continue; }
      const inland = dist[i] < 0 ? 1 : Math.min(1, dist[i] / 45);
      const m = Math.max(0, Math.min(1, belt - inland * 0.45 + (fbm(lon, lat, seed + 17, 12, 4) - 0.5) * 0.5));
      moist[i] = Math.round(m * 255);
      let b: number;
      if (t < -12) b = B.ice;
      else if (e > 2300) b = m > 0.4 ? B.mountain_wet : B.mountain_dry;
      else if (t < -3) b = B.tundra;
      else if (t < 5) b = m > 0.3 ? B.boreal : B.tundra;
      else if (m < 0.14) b = t > 17 ? B.desert_sand : B.desert_rock;
      else if (m < 0.3) b = t > 19 ? B.shrubland : B.steppe;
      else if (t > 21) b = m > 0.68 ? B.rainforest : B.savanna;
      else if (m > 0.5) b = B.temperate_forest;
      else b = t > 15 ? B.shrubland : B.grassland;
      biome[i] = b;
    }
  }

  onStep('Drawing the provinces');
  const grid = new Uint16Array(N);
  // seeds on a jittered grid, closer together on land than at sea; wider apart east-west near the poles
  const seeds: { i: number; sea: boolean }[] = [];
  const place = (spacing: number, sea: boolean) => {
    for (let gy = spacing / 2; gy < H; gy += spacing) {
      const lat = latOf(Math.floor(gy)), step = spacing / Math.max(0.12, Math.cos((lat * Math.PI) / 180));
      const off = rand() * step;
      for (let gx = off; gx < W; gx += step) {
        const x = Math.floor(gx + (rand() - 0.5) * step * 0.7), y = Math.max(0, Math.min(H - 1, Math.floor(gy + (rand() - 0.5) * spacing * 0.7)));
        const i = y * W + ((x + W) % W);
        if (land(i) !== sea) seeds.push({ i, sea });
      }
    }
  };
  place(7, false); place(30, true);
  // every island and every lake of sea gets at least one seed
  const comp = new Int32Array(N).fill(-1);
  let nComp = 0;
  const seeded = new Set<number>();
  for (const s of seeds) seeded.add(s.i);
  for (let i0 = 0; i0 < N; i0++) {
    if (comp[i0] >= 0) continue;
    const kind = land(i0), c = nComp++;
    let has = false; qh = 0; qt = 0; q[qt++] = i0; comp[i0] = c;
    while (qh < qt) {
      const i = q[qh++], x = i % W, y = (i / W) | 0;
      if (seeded.has(i)) has = true;
      for (const j of [y * W + ((x + 1) % W), y * W + ((x - 1 + W) % W), y > 0 ? i - W : -1, y < H - 1 ? i + W : -1]) if (j >= 0 && comp[j] < 0 && land(j) === kind) { comp[j] = c; q[qt++] = j; }
    }
    if (!has) seeds.push({ i: q[Math.floor(qt / 2)], sea: !kind });
  }
  // grow every seed over its own kind (land or sea) at once: blobby, Voronoi-like provinces
  let nextId = 1;
  qh = 0; qt = 0;
  const order = seeds.map((s, k) => [s, rand() + k * 0] as const).sort((a, b) => a[1] - b[1]).map(([s]) => s);
  for (const s of order) { if (grid[s.i]) continue; grid[s.i] = nextId++; q[qt++] = s.i; }
  while (qh < qt) {
    const i = q[qh++], x = i % W, y = (i / W) | 0, id = grid[i], kind = land(i);
    const nb = [y * W + ((x + 1) % W), y * W + ((x - 1 + W) % W), y > 0 ? i - W : -1, y < H - 1 ? i + W : -1];
    if (rand() < 0.5) nb.reverse();
    for (const j of nb) if (j >= 0 && !grid[j] && land(j) === kind) { grid[j] = id; q[qt++] = j; }
  }
  const provCount = nextId - 1;

  onStep('Counting people and resources');
  // per province: cells, area, centre, terrain, height
  interface Acc { cells: number; area: number; sx: number; sy: number; sz: number; elev: number; peak: number; biomes: Map<number, number>; sea: boolean; first: number }
  const acc: Acc[] = [];
  for (let id = 0; id <= provCount; id++) acc.push({ cells: 0, area: 0, sx: 0, sy: 0, sz: 0, elev: 0, peak: -9999, biomes: new Map(), sea: false, first: -1 });
  const adj = new Map<number, Set<number>>();
  const link = (a: number, b: number) => { if (a === b || !a || !b) return; (adj.get(a) ?? adj.set(a, new Set()).get(a)!).add(b); (adj.get(b) ?? adj.set(b, new Set()).get(b)!).add(a); };
  for (let y = 0; y < H; y++) {
    const ca = cellArea(y, H, W), lat = (latOf(y) * Math.PI) / 180;
    for (let x = 0; x < W; x++) {
      const i = y * W + x, id = grid[i], a = acc[id], lon = (lonOf(x) * Math.PI) / 180;
      a.cells++; a.area += ca; a.sea = !land(i); if (a.first < 0) a.first = i;
      a.sx += Math.cos(lat) * Math.cos(lon) * ca; a.sy += Math.cos(lat) * Math.sin(lon) * ca; a.sz += Math.sin(lat) * ca;
      a.elev += elev[i] * ca; a.peak = Math.max(a.peak, elev[i]);
      a.biomes.set(biome[i], (a.biomes.get(biome[i]) ?? 0) + 1);
      link(id, grid[y * W + ((x + 1) % W)]);
      if (y < H - 1) link(id, grid[i + W]);
    }
  }
  const DENSITY: number[] = [0, 0.1, 1.5, 6, 55, 60, 22, 26, 40, 32, 3, 3, 12, 8, 0];
  const FARM: number[] = [0, 0, 2, 12, 55, 75, 45, 25, 45, 25, 0, 2, 10, 5, 0];
  const TIMBER: number[] = [0, 0, 5, 75, 65, 10, 3, 8, 18, 85, 0, 0, 30, 5, 0];
  const provinces: RawProvince[] = [];
  const raw: RawWorld & { land: number; sea: number } = { seed, land: 0, sea: 0, provinces, nations: [] };
  const labelOf = (a: Acc): [number, number] => {
    const lon = (Math.atan2(a.sy, a.sx) * 180) / Math.PI, lat = (Math.atan2(a.sz, Math.hypot(a.sx, a.sy)) * 180) / Math.PI;
    return [Math.round(lon * 1000) / 1000, Math.round(lat * 1000) / 1000];
  };
  for (let id = 1; id <= provCount; id++) {
    const a = acc[id];
    if (!a.cells) continue;
    let label = labelOf(a);
    // a crescent's centre can fall outside it: then use its first cell
    const li = Math.min(H - 1, Math.max(0, Math.floor((90 - label[1]) / 180 * H))) * W + Math.floor(((label[0] + 180) / 360) * W) % W;
    if (grid[li] !== id) label = [lonOf(a.first % W), latOf((a.first / W) | 0)].map((v) => Math.round(v * 1000) / 1000) as [number, number];
    const terrain = a.sea ? 'ocean' : BIOMES[[...a.biomes.entries()].sort((p, q2) => q2[1] - p[1])[0][0]];
    const bi = BIOMES.indexOf(terrain as never);
    const r = mulberry(seed * 31 + id * 977);
    const p: RawProvince & Record<string, unknown> = {
      id, name: placeName(r), kind: a.sea ? 'sea' : 'land', label, area: Math.round(a.area), terrain, elev: Math.round(a.elev / a.area), peak: a.peak,
      adj: [...(adj.get(id) ?? [])].sort((x, y) => x - y),
    };
    if (!a.sea) {
      const coastal = p.adj.some((q2) => acc[q2]?.sea);
      const [lo, la] = label;
      const res: Record<string, number> = {};
      const put = (k: string, v: number) => { const n = Math.round(Math.max(0, Math.min(100, v))); if (n >= 5) res[k] = n; };
      put('farmland', FARM[bi] * (0.7 + 0.6 * fbm(lo, la, seed + 21, 8)));
      put('timber', TIMBER[bi] * (0.7 + 0.6 * fbm(lo, la, seed + 22, 8)));
      put('oil', (fbm(lo, la, seed + 23, 15) - 0.55) * 260 * (bi === B.desert_sand || bi === B.steppe || bi === B.shrubland ? 1.4 : 1));
      put('gas', (fbm(lo, la, seed + 24, 15) - 0.56) * 250);
      put('coal', (fbm(lo, la, seed + 25, 12) - 0.56) * 240 + (a.elev / a.area > 600 ? 10 : 0));
      put('ore', (fbm(lo, la, seed + 26, 10) - 0.55) * 220 + (a.peak > 1500 ? 25 : 0));
      put('rare_earths', (fbm(lo, la, seed + 27, 18) - 0.66) * 300);
      Object.assign(p, { coastal, pop: Math.round(a.area * DENSITY[bi] * (coastal ? 1.4 : 1) * (0.5 + r())), river: 0, lake: 0, res });
      raw.land++;
    } else raw.sea++;
    provinces.push(p);
  }

  onStep('Founding the cities');
  // cities: a cell of their own, in the most populous provinces (about one in three)
  const byPop = provinces.filter((p) => p.kind === 'land' && (p.pop ?? 0) > 0).sort((a, b) => (b.pop ?? 0) - (a.pop ?? 0));
  let cityId = provCount + 1;
  for (const p of byPop.slice(0, Math.ceil(byPop.length / 3))) {
    const x = Math.floor(((p.label[0] + 180) / 360) * W) % W, y = Math.min(H - 1, Math.floor(((90 - p.label[1]) / 180) * H)), i = y * W + x;
    if (grid[i] !== p.id || acc[p.id].cells < 6) continue;
    grid[i] = cityId;
    const r = mulberry(seed * 53 + cityId);
    const c: RawProvince & Record<string, unknown> = {
      id: cityId, name: p.name, kind: 'land', label: [lonOf(x), latOf(y)].map((v) => Math.round(v * 1000) / 1000) as [number, number], area: Math.round(cellArea(y, H, W) / 8),
      terrain: p.terrain, elev: Math.max(1, elev[i]), peak: Math.max(1, elev[i]), adj: [p.id], coastal: false, pop: Math.round((p.pop ?? 0) * (0.6 + 1.2 * r())), river: 0, lake: 0, res: {}, city: true, parent: p.id,
    };
    (p as unknown as Record<string, unknown>).cityProvince = cityId;
    p.adj = [...p.adj, cityId];
    provinces.push(c);
    cityId++;
  }
  // sea names by size
  for (const p of provinces) if (p.kind === 'sea') p.name = `${p.name} ${p.area > 2e6 ? 'Ocean' : p.area > 6e5 ? 'Sea' : p.adj.length > 6 ? 'Gulf' : 'Bight'}`;

  onStep('Founding the nations');
  raw.nations = foundNations(provinces, Math.max(1, Math.round(nationCount)), seed);
  return { raw, width: W, height: H, grid, biome, elev, temp, moist };
}

/** Group the land into nations: seeds spread over the populous land, grown province by province, the smallest first. */
function foundNations(provinces: RawProvince[], count: number, seed: number) {
  const rand = mulberry(seed * 101 + 5);
  const byId = new Map(provinces.map((p) => [p.id, p]));
  const land = provinces.filter((p) => p.kind === 'land' && !p.city);
  if (!land.length) return [];
  const km = (a: [number, number], b: [number, number]) => { const d = Math.PI / 180, x = Math.sin(((b[1] - a[1]) * d) / 2) ** 2 + Math.cos(a[1] * d) * Math.cos(b[1] * d) * Math.sin(((b[0] - a[0]) * d) / 2) ** 2; return 12742 * Math.asin(Math.sqrt(Math.min(1, x))); };
  // seeds: far from each other, leaning to where people live
  const seeds: RawProvince[] = [land.slice().sort((a, b) => (b.pop ?? 0) - (a.pop ?? 0))[0]];
  const near = new Float64Array(land.length).fill(Infinity);
  while (seeds.length < Math.min(count, land.length)) {
    const last = seeds[seeds.length - 1];
    let best = -1, bestS = -1;
    land.forEach((p, k) => { near[k] = Math.min(near[k], km(p.label, last.label)); const s = near[k] * (0.6 + 0.4 * Math.sqrt((p.pop ?? 0) / 1e6 + 0.01)) * (0.8 + 0.4 * rand()); if (s > bestS) { bestS = s; best = k; } });
    seeds.push(land[best]);
  }
  const owner = new Map<number, number>();
  const size = new Map<number, number>();
  const frontier = new Map<number, number[]>();
  seeds.forEach((p, k) => { owner.set(p.id, k + 1); size.set(k + 1, 1); frontier.set(k + 1, [p.id]); });
  // grow: the smallest nation takes a neighbouring province next, so sizes stay even
  for (let guard = 0; guard < land.length * 4; guard++) {
    let pick = -1, small = Infinity;
    for (const [n, f] of frontier) if (f.length && size.get(n)! < small) { small = size.get(n)!; pick = n; }
    if (pick < 0) break;
    const f = frontier.get(pick)!;
    const from = byId.get(f[Math.floor(rand() * f.length)])!;
    const next = from.adj.map((q) => byId.get(q)).filter((q) => q && q.kind === 'land' && !q.city && !owner.has(q.id));
    if (!next.length) { f.splice(f.indexOf(from.id), 1); continue; }
    const q = next[Math.floor(rand() * next.length)]!;
    owner.set(q.id, pick); size.set(pick, size.get(pick)! + 1); f.push(q.id);
  }
  // islands nobody reached: the nearest nation
  for (const p of land) if (!owner.has(p.id)) {
    let best = 1, d = Infinity;
    for (const [id, n] of owner) { const dd = km(p.label, byId.get(id)!.label); if (dd < d) { d = dd; best = n; } }
    owner.set(p.id, best);
  }
  for (const p of provinces) if (p.kind === 'land') p.nation = p.city ? owner.get(p.parent!) : owner.get(p.id);
  // the nations, as the world file has them
  const out: RawWorld['nations'] = [];
  for (let n = 1; n <= seeds.length; n++) {
    const mine = provinces.filter((p) => p.kind === 'land' && p.nation === n);
    if (!mine.length) continue;
    const capital = (mine.filter((p) => p.city).sort((a, b) => (b.pop ?? 0) - (a.pop ?? 0))[0] ?? mine.slice().sort((a, b) => (b.pop ?? 0) - (a.pop ?? 0))[0]);
    const look = randomNation(n, capital.name, mulberry(seed * 17 + n));
    const nb = new Set<number>();
    for (const p of mine) for (const q of p.adj) { const o = byId.get(q); if (o?.kind === 'land' && o.nation !== undefined && o.nation !== n) nb.add(o.nation); }
    out.push({ id: n, name: look.name, short: look.short, color: look.color, capital: capital.id, label_province: capital.parent ?? capital.id,
      provinces: mine.filter((p) => !p.city).length, area: Math.round(mine.reduce((s, p) => s + p.area, 0)), pop: mine.reduce((s, p) => s + (p.pop ?? 0), 0), neighbours: [...nb].sort((a, b) => a - b) });
  }
  return out;
}

// ---- what the map draws ------------------------------------------------------------------------

type Pt = [number, number];
/** GeoJSON, as far as the map needs it (the server build has no GeoJSON types). */
export interface GeoFeature { type: 'Feature'; id?: number; properties: Record<string, number>; geometry: { type: 'MultiPolygon'; coordinates: Pt[][][] } | { type: 'LineString'; coordinates: Pt[] } }
export interface GeoCollection { type: 'FeatureCollection'; features: GeoFeature[] }
const K_PROVINCE = 0, K_NATION = 1, K_COAST = 2, K_SEA = 3;

/**
 * The outlines the map draws, traced from the province grid: each land province's shape (fills) and
 * every border between two provinces as a line, kind 0 province, 1 nation, 2 coast, 3 between sea zones.
 */
export function tracePlanet(gen: GeneratedPlanet) {
  const { width: W, height: H, grid } = gen;
  const kind = new Map(gen.raw.provinces.map((p) => [p.id, p]));
  const P = (gx: number, gy: number): Pt => [Math.round((gx / W * 360 - 180) * 1000) / 1000, Math.round((90 - gy / H * 180) * 1000) / 1000];
  // ---- fills: per land province, its boundary edges chained into rings (cut at the date line)
  const edges = new Map<number, Map<number, number[]>>(); // province -> start vertex -> end vertices
  const vid = (x: number, y: number) => y * (W + 1) + x;
  const addEdge = (id: number, a: number, b: number) => { let m = edges.get(id); if (!m) edges.set(id, (m = new Map())); const l = m.get(a); if (l) l.push(b); else m.set(a, [b]); };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const id = grid[y * W + x];
    if (kind.get(id)?.kind !== 'land') continue;
    // edges run with the province on their left (y grows southwards)
    if (y === 0 || grid[(y - 1) * W + x] !== id) addEdge(id, vid(x + 1, y), vid(x, y));
    if (y === H - 1 || grid[(y + 1) * W + x] !== id) addEdge(id, vid(x, y + 1), vid(x + 1, y + 1));
    if (x === 0 || grid[y * W + x - 1] !== id) addEdge(id, vid(x, y), vid(x, y + 1));
    if (x === W - 1 || grid[y * W + x + 1] !== id) addEdge(id, vid(x + 1, y + 1), vid(x + 1, y));
  }
  const fills: GeoFeature[] = [];
  for (const [id, m] of edges) {
    const rings: Pt[][] = [];
    for (const [start] of m) {
      while ((m.get(start)?.length ?? 0) > 0) {
        const ring: number[] = [start];
        let cur = m.get(start)!.pop()!;
        while (cur !== start) { ring.push(cur); const l = m.get(cur); if (!l?.length) break; cur = l.pop()!; }
        // drop the points along straight runs
        const pts = ring.map((v) => [v % (W + 1), Math.floor(v / (W + 1))]);
        const keep = pts.filter((p, k) => { const a = pts[(k - 1 + pts.length) % pts.length], c = pts[(k + 1) % pts.length]; return (p[0] - a[0]) * (c[1] - p[1]) - (p[1] - a[1]) * (c[0] - p[0]) !== 0; });
        if (keep.length < 3) continue;
        // corner cutting, twice, as the border lines get it: soft coasts instead of stair steps
        // (rings cut at the date line keep their straight edge there)
        let ring2: number[][] = keep;
        if (!keep.some(([x]) => x === 0 || x === W)) for (let it = 0; it < 2; it++) {
          const n: number[][] = [];
          for (let k = 0; k < ring2.length; k++) { const p = ring2[k], q2 = ring2[(k + 1) % ring2.length]; n.push([p[0] * 0.75 + q2[0] * 0.25, p[1] * 0.75 + q2[1] * 0.25], [p[0] * 0.25 + q2[0] * 0.75, p[1] * 0.25 + q2[1] * 0.75]); }
          ring2 = n;
        }
        rings.push([...ring2.map(([x, y]) => P(x, y)), P(ring2[0][0], ring2[0][1])]);
      }
    }
    if (rings.length) fills.push({ type: 'Feature', id, properties: { p: id }, geometry: { type: 'MultiPolygon', coordinates: rings.map((r) => [r]) } });
  }
  // ---- borders: the shared edges of each pair of provinces, chained into lines and gently smoothed
  const pairs = new Map<string, [number, number][]>(); // "a,b" -> segments (vertex ids)
  const seg = (a: number, b: number, v1: number, v2: number) => { const k = a < b ? `${a},${b}` : `${b},${a}`; const l = pairs.get(k); if (l) l.push([v1, v2]); else pairs.set(k, [[v1, v2]]); };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const id = grid[y * W + x];
    if (x < W - 1) { const r = grid[y * W + x + 1]; if (r !== id) seg(id, r, vid(x + 1, y), vid(x + 1, y + 1)); }
    if (y < H - 1) { const d = grid[(y + 1) * W + x]; if (d !== id) seg(id, d, vid(x, y + 1), vid(x + 1, y + 1)); }
  }
  const borders: GeoFeature[] = [];
  for (const [k, segs] of pairs) {
    const [a, b] = k.split(',').map(Number);
    const pa = kind.get(a), pb = kind.get(b);
    if (!pa || !pb) continue;
    const kd = pa.kind === 'sea' && pb.kind === 'sea' ? K_SEA : pa.kind !== pb.kind ? K_COAST : pa.nation !== pb.nation ? K_NATION : K_PROVINCE;
    const at = new Map<number, number[]>();
    segs.forEach(([v1, v2], s) => { (at.get(v1) ?? at.set(v1, []).get(v1)!).push(s); (at.get(v2) ?? at.set(v2, []).get(v2)!).push(s); });
    const used = new Uint8Array(segs.length);
    for (let s0 = 0; s0 < segs.length; s0++) {
      if (used[s0]) continue;
      used[s0] = 1;
      const line = [segs[s0][0], segs[s0][1]];
      for (const dir of [1, 0]) {
        for (;;) {
          const end = dir ? line[line.length - 1] : line[0];
          const nxt = (at.get(end) ?? []).find((s) => !used[s]);
          if (nxt === undefined) break;
          used[nxt] = 1;
          const v = segs[nxt][0] === end ? segs[nxt][1] : segs[nxt][0];
          if (dir) line.push(v); else line.unshift(v);
        }
      }
      let pts: Pt[] = line.map((v) => [(v % (W + 1)) / W * 360 - 180, 90 - Math.floor(v / (W + 1)) / H * 180]);
      // corner cutting, twice: soft lines rather than stair steps (the ends stay put so lines meet)
      for (let it = 0; it < 2 && pts.length > 2; it++) {
        const n: Pt[] = [pts[0]];
        for (let i = 0; i < pts.length - 1; i++) { const [p, q2] = [pts[i], pts[i + 1]]; if (i > 0) n.push([p[0] * 0.75 + q2[0] * 0.25, p[1] * 0.75 + q2[1] * 0.25]); if (i < pts.length - 2) n.push([p[0] * 0.25 + q2[0] * 0.75, p[1] * 0.25 + q2[1] * 0.75]); }
        n.push(pts[pts.length - 1]);
        pts = n;
      }
      borders.push({ type: 'Feature', properties: { k: kd, a, b }, geometry: { type: 'LineString', coordinates: pts.map(([x, y]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000] as Pt) } });
    }
  }
  return { fills: { type: 'FeatureCollection', features: fills } as GeoCollection, borders: { type: 'FeatureCollection', features: borders } as GeoCollection };
}

/** Painted heights from any planet's elevation (to start editing from the planet the game came with). */
export function paintFrom(elevAt: (lat: number, lon: number) => number) {
  const out = new Uint8Array(PAINT_W * PAINT_H);
  for (let y = 0; y < PAINT_H; y++) for (let x = 0; x < PAINT_W; x++) out[y * PAINT_W + x] = painted(elevAt(90 - (y + 0.5) / PAINT_H * 180, (x + 0.5) / PAINT_W * 360 - 180));
  return out;
}

export const BIOME_KEYS = BIOMES;

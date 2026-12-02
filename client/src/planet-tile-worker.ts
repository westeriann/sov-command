// Map tiles for a planet built in the game (a painted one): the imagery (land
// coloured by biome, shaded by its hills, snow on the peaks, the sea darker as
// it deepens) and the relief the 3D globe is raised from, drawn on request in
// this worker so the map never waits on them.
import { fbm } from '../../shared/planet-gen';

let W = 0, H = 0, seed = 0;
let biome: Uint8Array, elev: Int16Array;
// imagery colours by biome (as the planet list orders them): toned like a photograph, not a map key
const SAT: [number, number, number][] = [
  [16, 40, 66], [232, 238, 242], [142, 139, 116], [47, 74, 46], [63, 101, 52], [125, 140, 74], [165, 154, 102],
  [154, 138, 92], [166, 148, 85], [44, 84, 38], [217, 192, 140], [176, 138, 100], [111, 106, 92], [143, 123, 102], [47, 120, 168],
];

/** Height (m) at a point: the grid, smoothly, with fine relief on the land. Sea comes out below 0. */
function height(lon: number, lat: number) {
  const fx = ((lon + 180) / 360) * W - 0.5, fy = ((90 - lat) / 180) * H - 0.5;
  const x0 = Math.floor(fx), y0 = Math.max(0, Math.min(H - 2, Math.floor(fy))), tx = fx - x0, ty = Math.max(0, Math.min(1, fy - y0));
  const g = (x: number, y: number) => elev[y * W + (((x % W) + W) % W)];
  const e = (g(x0, y0) * (1 - tx) + g(x0 + 1, y0) * tx) * (1 - ty) + (g(x0, y0 + 1) * (1 - tx) + g(x0 + 1, y0 + 1) * tx) * ty;
  if (e <= 0) return e;
  return e + (fbm(lon, lat, seed + 91, 0.6, 3) - 0.5) * Math.min(600, 80 + e * 0.25);
}
function biomeAt(lon: number, lat: number) {
  const x = Math.floor(((lon + 180) / 360) * W) % W, y = Math.min(H - 1, Math.max(0, Math.floor(((90 - lat) / 180) * H)));
  return biome[y * W + ((x + W) % W)];
}

async function tile(kind: 'img' | 'dem', z: number, x: number, y: number) {
  const S = 256, n = 2 ** z;
  const canvas = new OffscreenCanvas(S, S), ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(S, S), px = img.data;
  const lonOf = (i: number) => ((x * S + i + 0.5) / (S * n)) * 360 - 180;
  const latOf = (j: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y * S + j + 0.5)) / (S * n)))) * 180) / Math.PI;
  const mPerPx = (40_075_000 / (S * n));
  for (let j = 0; j < S; j++) {
    const lat = latOf(j), cos = Math.cos((lat * Math.PI) / 180), step = Math.max(0.002, (360 / (S * n)));
    for (let i = 0; i < S; i++) {
      const lon = lonOf(i), o = (j * S + i) * 4;
      const e = height(lon, lat);
      if (kind === 'dem') {
        const v = Math.max(0, e) + 32768;
        px[o] = Math.floor(v / 256); px[o + 1] = Math.floor(v) % 256; px[o + 2] = Math.floor((v - Math.floor(v)) * 256); px[o + 3] = 255;
        continue;
      }
      let r: number, g: number, b: number;
      if (e <= 0) {
        // the sea: light over the shelves, dark over the deep
        const d = Math.min(1, -e / 4500), shelf = Math.max(0, 1 - -e / 300);
        r = 22 - 12 * d + 30 * shelf; g = 58 - 30 * d + 50 * shelf; b = 92 - 40 * d + 40 * shelf;
      } else {
        const c = SAT[biomeAt(lon, lat)] ?? SAT[5];
        // light from the north-west: brighter on slopes facing it
        const ex = height(lon + step / Math.max(0.2, cos), lat) - height(lon - step / Math.max(0.2, cos), lat);
        const ey = height(lon, lat + step) - height(lon, lat - step);
        const k = Math.max(0.55, Math.min(1.35, 1 + (-ex + ey) / (2 * mPerPx * Math.max(0.2, cos)) * 0.9));
        const tex = 0.88 + 0.24 * fbm(lon, lat, seed + 61, 0.35, 2);
        const snow = Math.max(0, Math.min(1, (e - 3200) / 900));
        r = (c[0] * (1 - snow) + 235 * snow) * k * tex; g = (c[1] * (1 - snow) + 238 * snow) * k * tex; b = (c[2] * (1 - snow) + 242 * snow) * k * tex;
      }
      px[o] = r; px[o + 1] = g; px[o + 2] = b; px[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const blob = await canvas.convertToBlob(kind === 'dem' ? { type: 'image/png' } : { type: 'image/jpeg', quality: 0.88 });
  return blob.arrayBuffer();
}

self.onmessage = async (e: MessageEvent) => {
  const d = e.data;
  if (d.t === 'init') { ({ width: W, height: H, biome, elev, seed } = d); return; }
  try {
    const buf = await tile(d.kind, d.z, d.x, d.y);
    (self as unknown as Worker).postMessage({ id: d.id, buf }, [buf]);
  } catch (err) { (self as unknown as Worker).postMessage({ id: d.id, error: String(err) }); }
};

// A small globe for choosing provinces one by one (the peace conference): drawn straight from the
// province map in an orthographic view, each province coloured by what it is to you. Click a
// province to pick it or drop it, drag to turn the globe, scroll to zoom.
import type { Political } from './political';

type RGB = [number, number, number];
const D = Math.PI / 180;

export interface MiniGlobeOptions {
  /** A province's colour, or null to show it as plain land (not pickable). */
  colour(id: number): RGB | null;
  /** Whether clicking this province does anything. */
  pickable(id: number): boolean;
  onPick(id: number): void;
  /** Text under the globe while the pointer is over a province. */
  hover(id: number): string;
}

export function hex(c: string): RGB {
  const m = /^#?([0-9a-f]{6})$/i.exec(c.trim());
  if (!m) return [128, 128, 128];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export class MiniGlobe {
  readonly el: HTMLElement;
  private canvas: HTMLCanvasElement;
  private info: HTMLElement;
  private ctx: CanvasRenderingContext2D;
  private size: number;
  private lon0 = 0;
  private lat0 = 0;
  private zoom = 1;
  private ids: Int32Array;
  private queued = 0;

  constructor(private pol: Political, private opt: MiniGlobeOptions, size = 320) {
    this.size = size;
    this.el = document.createElement('div');
    this.el.className = 'mini-globe';
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvas.height = size;
    this.canvas.style.width = this.canvas.style.height = `${size}px`;
    this.info = document.createElement('div');
    this.info.className = 'mini-globe-info';
    this.info.textContent = 'Click a province to add it or take it out · drag to turn · scroll to zoom';
    this.el.append(this.canvas, this.info);
    this.ctx = this.canvas.getContext('2d')!;
    this.ids = new Int32Array(size * size).fill(-1);
    this.bind();
  }

  /** Point the globe at these provinces, zoomed so they all fit. */
  frame(provinces: number[]) {
    const pts = provinces.map((id) => this.pol.provinces.get(id)?.label).filter((p): p is [number, number] => !!p);
    if (!pts.length) { this.draw(); return; }
    // the middle: the mean direction of all the points
    let x = 0, y = 0, z = 0;
    for (const [lo, la] of pts) { x += Math.cos(la * D) * Math.cos(lo * D); y += Math.cos(la * D) * Math.sin(lo * D); z += Math.sin(la * D); }
    this.lon0 = Math.atan2(y, x) / D;
    this.lat0 = Math.atan2(z, Math.hypot(x, y)) / D;
    // the widest spread from the middle decides the zoom
    let far = 0;
    for (const [lo, la] of pts) far = Math.max(far, this.angle(lo, la));
    this.zoom = Math.max(1, Math.min(14, 0.8 / Math.sin(Math.min(Math.PI / 2, far * 1.25 + 2 * D))));
    this.draw();
  }

  /** Draw again (after the picked set changed). */
  draw() {
    if (this.queued) return;
    this.queued = requestAnimationFrame(() => { this.queued = 0; this.paint(); });
  }

  private angle(lon: number, lat: number) {
    const c = Math.sin(this.lat0 * D) * Math.sin(lat * D) + Math.cos(this.lat0 * D) * Math.cos(lat * D) * Math.cos((lon - this.lon0) * D);
    return Math.acos(Math.max(-1, Math.min(1, c)));
  }

  /** The point on the globe under a canvas pixel, or null off the globe. */
  private invert(px: number, py: number): [number, number] | null {
    const R = (this.size / 2) * this.zoom;
    const x = (px - this.size / 2) / R, y = (this.size / 2 - py) / R;
    const rho = Math.hypot(x, y);
    if (rho > 1) return null;
    if (rho < 1e-9) return [this.lon0, this.lat0];
    const c = Math.asin(rho), sc = Math.sin(c), cc = Math.cos(c), s0 = Math.sin(this.lat0 * D), c0 = Math.cos(this.lat0 * D);
    const lat = Math.asin(cc * s0 + (y * sc * c0) / rho) / D;
    const lon = this.lon0 + Math.atan2(x * sc, rho * c0 * cc - y * s0 * sc) / D;
    return [((lon + 540) % 360) - 180, lat];
  }

  private paint() {
    const S = this.size, img = this.ctx.createImageData(S, S), px = img.data, ids = this.ids;
    const cache = new Map<number, RGB | null>();
    const colourOf = (id: number) => { let c = cache.get(id); if (c === undefined) { c = this.opt.colour(id); cache.set(id, c); } return c; };
    const R = (S / 2) * this.zoom;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const i = y * S + x, ll = this.invert(x + 0.5, y + 0.5);
      if (!ll) { ids[i] = -1; continue; }
      const id = this.pol.idAt(ll[1], ll[0]);
      const p = this.pol.provinces.get(id);
      ids[i] = p ? id : -1;
      // light falls off towards the rim, so it reads as a ball
      const rho = Math.hypot(x + 0.5 - S / 2, y + 0.5 - S / 2) / R, shade = 0.55 + 0.45 * Math.sqrt(Math.max(0, 1 - rho * rho));
      let rgb: RGB;
      if (!p || p.kind === 'sea') rgb = [14, 34, 58];
      else rgb = colourOf(id) ?? [58, 70, 86];
      const o = i * 4;
      px[o] = rgb[0] * shade; px[o + 1] = rgb[1] * shade; px[o + 2] = rgb[2] * shade; px[o + 3] = 255;
    }
    // borders: a darker pixel wherever the province changes (land to land)
    for (let y = 0; y < S - 1; y++) for (let x = 0; x < S - 1; x++) {
      const i = y * S + x, a = ids[i];
      if (a < 0) continue;
      const r = ids[i + 1], d = ids[i + S];
      if ((r >= 0 && r !== a) || (d >= 0 && d !== a)) {
        const sea = this.pol.provinces.get(a)?.kind === 'sea';
        if (sea) continue;
        const o = i * 4;
        px[o] *= 0.45; px[o + 1] *= 0.45; px[o + 2] *= 0.45;
      }
    }
    this.ctx.putImageData(img, 0, 0);
    // a soft rim
    const g = this.ctx;
    g.beginPath(); g.arc(S / 2, S / 2, Math.min(R, S * 2) - 0.5, 0, Math.PI * 2);
    g.strokeStyle = 'rgba(124,196,255,0.55)'; g.lineWidth = 1.2; g.stroke();
  }

  private idAtPointer(e: PointerEvent | MouseEvent) {
    const r = this.canvas.getBoundingClientRect();
    const x = Math.floor(((e.clientX - r.left) / r.width) * this.size), y = Math.floor(((e.clientY - r.top) / r.height) * this.size);
    if (x < 0 || y < 0 || x >= this.size || y >= this.size) return -1;
    return this.ids[y * this.size + x];
  }

  private bind() {
    let drag: { x: number; y: number; lon: number; lat: number; moved: boolean } | null = null;
    this.canvas.addEventListener('pointerdown', (e) => {
      drag = { x: e.clientX, y: e.clientY, lon: this.lon0, lat: this.lat0, moved: false };
      this.canvas.setPointerCapture(e.pointerId);
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (drag) {
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
        if (drag.moved) {
          const k = 90 / ((this.size / 2) * this.zoom); // degrees a pixel near the middle
          this.lon0 = drag.lon - dx * k / Math.max(0.2, Math.cos(this.lat0 * D));
          this.lat0 = Math.max(-85, Math.min(85, drag.lat + dy * k));
          this.draw();
          return;
        }
      }
      const id = this.idAtPointer(e);
      const p = this.pol.provinces.get(id);
      this.canvas.style.cursor = id >= 0 && this.opt.pickable(id) ? 'pointer' : drag ? 'grabbing' : 'grab';
      this.info.innerHTML = p && p.kind === 'land' ? this.opt.hover(id) : 'Click a province to add it or take it out · drag to turn · scroll to zoom';
    });
    this.canvas.addEventListener('pointerup', (e) => {
      const was = drag;
      drag = null;
      if (was && !was.moved) {
        const id = this.idAtPointer(e);
        if (id >= 0 && this.opt.pickable(id)) this.opt.onPick(id);
      }
    });
    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoom = Math.max(1, Math.min(20, this.zoom * (e.deltaY < 0 ? 1.18 : 1 / 1.18)));
      this.draw();
    }, { passive: false });
  }
}

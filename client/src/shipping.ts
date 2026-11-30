// Trade lanes and merchant shipping on the map. The game decides which nations
// trade by sea and which lanes an enemy warship has cut; here each lane is drawn
// the way a ship would sail it: through the water, round headlands and through
// straits (a path found on a coarse sea grid, then smoothed), faint so it sits
// in the ocean rather than on top of it. Merchant ships sail each open lane;
// on a cut lane they are gone and the lane shows red. Where a route crosses
// land it goes by caravan (a dashed, sandy trail with trucks on it; over foreign
// land that costs a fee), or by canal where one has been dug.
import type { GeoJSONSource, Map as MLMap } from 'maplibre-gl';
import type { Game } from './game';
import type { Political } from './political';
import { LaneRouter, dist, type Pt, type RouterMap, type Stretch } from './lane-router';

export class Shipping {
  /** The lanes are worked out in a worker (or, failing that, here) and drawn as they come back. */
  private worker: Worker | null = null;
  private local: LaneRouter | null = null;
  private pending = new Set<string>();
  private redraw = 0;
  private lanes: { key: string; pts: Pt[]; len: number[]; raided: boolean; mine: boolean; land?: boolean }[] = [];
  private start = performance.now();

  constructor(private map: MLMap, private game: Game, pol: Political) {
    const routerMap: RouterMap = {
      width: pol.width, height: pol.height, grid: pol.grid.slice(),
      provinces: [...pol.provinces.values()].map((p) => ({ id: p.id, kind: p.kind === 'sea' ? 'sea' : 'land', adj: p.adj, label: p.label as Pt })),
    };
    try {
      this.worker = new Worker(new URL('./lane-worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (e: MessageEvent<{ t: 'routed'; key: string; st: Stretch[] }>) => {
        this.pending.delete(e.data.key);
        this.stretchCache.set(e.data.key, e.data.st);
        if (!this.redraw) this.redraw = requestAnimationFrame(() => { this.redraw = 0; this.lanesKey = ''; this.update(); });
      };
      this.worker.onerror = () => { this.worker = null; this.local = new LaneRouter(routerMap); this.pending.clear(); this.lanesKey = ''; this.update(); };
      this.worker.postMessage({ t: 'init', map: routerMap }, [routerMap.grid.buffer]);
    } catch {
      this.local = new LaneRouter(routerMap);
    }
    map.addImage('merchant', shipIcon(), { pixelRatio: 2 });
    map.addImage('caravan', caravanIcon(), { pixelRatio: 2 });
    map.addSource('ships', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    if (map.getLayer('lanes')) {
      // the lanes drawn by Presence follow the routed paths now: thin and faint, solid, coloured like water
      map.setPaintProperty('lanes', 'line-color', ['case', ['get', 'raided'], '#ff6b5a', '#9fd6e0'] as never);
      map.setPaintProperty('lanes', 'line-width', ['interpolate', ['linear'], ['zoom'], 1.2, 0.5, 5, 1.1, 7, 1.6] as never);
      map.setPaintProperty('lanes', 'line-opacity', ['case', ['get', 'raided'], 0.75, ['case', ['get', 'mine'], 0.32, 0.14]] as never);
      map.setPaintProperty('lanes', 'line-dasharray', [1, 0] as never);
      map.setPaintProperty('lanes', 'line-blur', 0.6);
      map.setFilter('lanes', ['!=', ['get', 'mode'], 'land']);
      // the stretches over land: a caravan trail
      map.addLayer({
        id: 'caravans', type: 'line', source: 'lanes', minzoom: 1.2, filter: ['==', ['get', 'mode'], 'land'],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': ['case', ['get', 'raided'], '#ff6b5a', '#e0bf7a'] as never,
          'line-width': ['interpolate', ['linear'], ['zoom'], 1.2, 0.8, 5, 1.6, 7, 2.2] as never,
          'line-opacity': ['case', ['get', 'mine'], 0.75, 0.35] as never,
          'line-dasharray': [1.5, 2],
        },
      }, 'lanes');
    }
    map.addLayer({
      id: 'ships', type: 'symbol', source: 'ships', minzoom: 2.6,
      layout: {
        'icon-image': ['get', 'icon'] as never, 'icon-rotate': ['get', 'b'] as never, 'icon-rotation-alignment': 'map', 'icon-pitch-alignment': 'map',
        'icon-size': ['interpolate', ['linear'], ['zoom'], 2.6, 0.35, 5, 0.6, 7.5, 0.9] as never,
        'icon-allow-overlap': true, 'icon-ignore-placement': true,
      },
      paint: { 'icon-opacity': ['interpolate', ['linear'], ['zoom'], 2.6, 0, 3.2, 0.9] as never },
    });
    game.on((c) => { if (c.has('war') || c.has('mine')) this.update(); });
    this.update();
    window.setInterval(() => this.sail(), 200);
  }

  private lanesKey = '';
  private stretchCache = new Map<string, Stretch[]>();
  private update() {
    const me = this.game.mine?.id;
    // only when the lanes changed: re-sending ~20,000 points every game tick made the map stutter at speed
    const key = `${me}|${(this.game.war.lanes ?? []).map((l) => `${l.a}-${l.b}-${l.raided ? 1 : 0}-${l.path.join('.')}-${l.ends?.join('.') ?? ''}`).join(',')}`;
    if (key === this.lanesKey) return;
    this.lanesKey = key;
    // each lane in stretches: by sea (and canal) or over land (by caravan); new ones go to the worker
    const all = this.game.war.lanes ?? [];
    const keyOf = (l: (typeof all)[number]) => `${l.path.join('.')}|${(l.canals ?? []).join('.')}|${l.ends?.join('.') ?? ''}`;
    const live = new Set<string>(), jobs: { key: string; path: number[]; canals: number[]; ends?: [number | null, number | null] }[] = [];
    for (const l of all) {
      const k = keyOf(l);
      live.add(k);
      if (this.stretchCache.has(k) || this.pending.has(k)) continue;
      if (this.local) this.stretchCache.set(k, this.local.stretches(l.path, new Set(l.canals ?? []), l.ends));
      else { this.pending.add(k); jobs.push({ key: k, path: l.path, canals: l.canals ?? [], ends: l.ends }); }
    }
    if (jobs.length) this.worker?.postMessage({ t: 'route', jobs });
    for (const k of this.stretchCache.keys()) if (!live.has(k)) this.stretchCache.delete(k);
    this.lanes = all.flatMap((l) => (this.stretchCache.get(keyOf(l)) ?? []).map((st, i) => {
      const len = [0];
      for (let k = 1; k < st.pts.length; k++) len.push(len[k - 1] + dist(st.pts[k - 1], st.pts[k]));
      return { key: `${l.a}-${l.b}-${i}`, pts: st.pts, len, raided: l.raided, mine: l.a === me || l.b === me, land: st.land };
    })).filter((l) => l.pts.length > 1);
    // the lanes layer (Presence) draws the routed paths; the caravans layer the land stretches
    const src = this.map.getSource('lanes') as GeoJSONSource | undefined;
    src?.setData({ type: 'FeatureCollection', features: this.lanes.map((l) => ({
      type: 'Feature', properties: { raided: l.raided, mine: l.mine, mode: l.land ? 'land' : 'sea' }, geometry: { type: 'LineString', coordinates: l.pts },
    })) });
  }

  /** Move the merchant ships along their lanes (a couple per lane, each way). */
  private sail() {
    if (this.map.getZoom() < 2.6) return;
    const t = (performance.now() - this.start) / 1000;
    const features: GeoJSON.Feature[] = [];
    for (const [k, l] of this.lanes.entries()) {
      if (l.raided) continue; // a cut lane: no merchant dares it
      const total = l.len[l.len.length - 1];
      if (total <= 0) continue;
      const n = total > 40 ? 2 : 1;
      for (let s = 0; s < n * 2; s++) {
        const back = s % 2 === 1;
        // about 2 degrees of arc a minute: slow, steady traffic
        const d = ((t * 0.035 + (s * total) / (n * 2) + k * 7.3) % total + total) % total;
        const at = back ? total - d : d;
        let i = 1;
        while (i < l.len.length - 1 && l.len[i] < at) i++;
        const f = (at - l.len[i - 1]) / Math.max(1e-6, l.len[i] - l.len[i - 1]);
        const a = l.pts[i - 1], b = l.pts[i];
        const p: Pt = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
        let bearing = (Math.atan2((b[0] - a[0]) * Math.cos((p[1] * Math.PI) / 180), b[1] - a[1]) * 180) / Math.PI;
        if (back) bearing += 180;
        features.push({ type: 'Feature', properties: { b: bearing, icon: l.land ? 'caravan' : 'merchant' }, geometry: { type: 'Point', coordinates: p } });
      }
    }
    (this.map.getSource('ships') as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features });
  }


}


/** A merchant ship seen from above: a pale hull with a dark deck line and a small wake. */
function shipIcon(): ImageData {
  const W = 20, H = 44, c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d')!;
  g.fillStyle = 'rgba(255,255,255,0.35)';
  g.beginPath(); g.moveTo(10, 30); g.lineTo(4, 44); g.lineTo(16, 44); g.closePath(); g.fill(); // wake
  g.fillStyle = '#e8e4da'; g.strokeStyle = 'rgba(0,0,0,0.55)'; g.lineWidth = 1;
  g.beginPath(); g.moveTo(10, 2); g.quadraticCurveTo(17, 10, 16, 18); g.lineTo(16, 32); g.lineTo(4, 32); g.lineTo(4, 18); g.quadraticCurveTo(3, 10, 10, 2); g.closePath(); g.fill(); g.stroke();
  g.fillStyle = '#9a4b3a'; g.fillRect(6, 14, 8, 4); g.fillStyle = '#4a6b8a'; g.fillRect(6, 20, 8, 4); g.fillStyle = '#7d8a55'; g.fillRect(6, 26, 8, 3); // containers
  return g.getImageData(0, 0, W, H);
}

/** A caravan seen from above: a sand-coloured truck with a dark cab. */
function caravanIcon(): ImageData {
  const W = 16, H = 30, c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d')!;
  g.fillStyle = 'rgba(224,191,122,0.35)'; g.fillRect(5, 24, 6, 6); // dust
  g.strokeStyle = 'rgba(0,0,0,0.6)'; g.lineWidth = 1;
  g.fillStyle = '#d8b56c'; g.fillRect(3, 9, 10, 15); g.strokeRect(3, 9, 10, 15); // the load
  g.fillStyle = '#5a4a36'; g.fillRect(4, 2, 8, 6); g.strokeRect(4, 2, 8, 6); // the cab
  g.fillStyle = '#9fd6e0'; g.fillRect(5, 3, 6, 2); // windscreen
  return g.getImageData(0, 0, W, H);
}


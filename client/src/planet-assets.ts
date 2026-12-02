// A planet built in the game (a painted one): what the map draws in place of the generated planet's
// files. Its imagery and relief tiles come from a worker on request (gen:// and gendem://); its outlines
// were traced when it was built.
import { addProtocol } from 'maplibre-gl';
import type { GeoCollection } from '../../shared/planet-gen';

export interface CustomPlanet { fills: GeoCollection; borders: GeoCollection; rivers: GeoCollection }
export let customPlanet: CustomPlanet | null = null;

export function useCustomPlanet(p: { width: number; height: number; biome: Uint8Array; elev: Int16Array; seed: number; fills: GeoCollection; borders: GeoCollection }) {
  customPlanet = { fills: p.fills, borders: p.borders, rivers: { type: 'FeatureCollection', features: [] } };
  const worker = new Worker(new URL('./planet-tile-worker.ts', import.meta.url), { type: 'module' });
  worker.postMessage({ t: 'init', width: p.width, height: p.height, biome: p.biome.slice(), elev: p.elev.slice(), seed: p.seed });
  let next = 1;
  const waiting = new Map<number, [(b: ArrayBuffer) => void, (e: Error) => void]>();
  worker.onmessage = (e) => {
    const w = waiting.get(e.data.id);
    waiting.delete(e.data.id);
    if (!w) return;
    if (e.data.error) w[1](new Error(e.data.error)); else w[0](e.data.buf);
  };
  for (const [scheme, kind] of [['gen', 'img'], ['gendem', 'dem']] as const) {
    addProtocol(scheme, (params) => new Promise((resolve, reject) => {
      const [z, x, y] = params.url.replace(`${scheme}://`, '').split('/').map(Number);
      const id = next++;
      waiting.set(id, [(buf) => resolve({ data: buf }), reject]);
      worker.postMessage({ id, kind, z, x, y });
    }));
  }
}

// Works out trade lanes away from the game's own thread (see lane-router.ts): a lane over a long sea
// route can take a good part of a second to find, which used to freeze the map.
import { LaneRouter, type RouterMap } from './lane-router';

type Job = { key: string; path: number[]; canals: number[]; ends?: [number | null, number | null] };
let router: LaneRouter | null = null;

self.onmessage = (e: MessageEvent<{ t: 'init'; map: RouterMap } | { t: 'route'; jobs: Job[] }>) => {
  const d = e.data;
  if (d.t === 'init') { router = new LaneRouter(d.map); return; }
  if (!router) return;
  for (const j of d.jobs) postMessage({ t: 'routed', key: j.key, st: router.stretches(j.path, new Set(j.canals), j.ends) });
};

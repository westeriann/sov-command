// How goods travel between two nations: by sea where they can, overland where
// they must. Ships leave from a nation's main port (or, landlocked, its capital)
// and sail sea zone to sea zone. Where the way runs over land, the two trading
// nations' own land costs nothing extra (their own roads and railways); anyone
// else's land is crossed by caravan, for a fee on the goods' value, unless a canal
// there lets ships through. Land of a nation at war with either trader is closed.
// Distance counts: the cheapest way is worked out in kilometres (land is slower
// than sea, caravans slower still), freight costs more the farther the ships
// sail, and trade agreements are worth more between near partners. So a canal
// through a narrow neck of land, or a caravan across it, can beat a voyage
// round a continent. The server charges the fee on every sale and supply
// contract; the client works out the same route to show it before you trade.

export interface RouteProvince { id: number; kind: 'land' | 'sea'; adj: number[]; owner?: number; label: [number, number] }

/** Share of the goods' value paid for each foreign province crossed by caravan. */
export const CARAVAN_FEE = 0.015;
/** The most a caravan journey can add. */
export const MAX_CARAVAN_FEE = 0.12;
/** Freight by sea: a share of the goods' value per 1,000 km sailed, and the most it can come to. */
export const FREIGHT_PER_1000KM = 0.003;
export const MAX_FREIGHT = 0.06;
/** A canal's owner charges a toll on goods passing through it: a share of their value per canal. */
export const CANAL_TOLL = 0.01;
/** On a trade agreement through a canal, the owner earns this share of the smaller partner's GDP a year (the traders split it). */
export const CANAL_TOLL_AGREEMENT = 0.001;

/** How much a trade agreement is worth by the length of its route: 1.3 between near neighbours, down to 0.5 half a world apart. */
export const routeValue = (km: number) => Math.max(0.5, Math.min(1.3, 1.4 - km / 20_000));

const R_KM = 6371;
/** Great-circle distance between two [lon, lat] points, km. */
export function km(a: [number, number], b: [number, number]) {
  const d = Math.PI / 180, x = Math.sin(((b[1] - a[1]) * d) / 2) ** 2 + Math.cos(a[1] * d) * Math.cos(b[1] * d) * Math.sin(((b[0] - a[0]) * d) / 2) ** 2;
  return 2 * R_KM * Math.asin(Math.min(1, Math.sqrt(x)));
}

export interface TradeRoute {
  /** Province ids from the seller's port (or capital) to the buyer's. */
  path: number[];
  /** Foreign land crossed by caravan (each adds CARAVAN_FEE). */
  caravan: number[];
  /** Foreign land crossed by canal. */
  canals: number[];
  /** The whole fee (caravans and freight), as a share of the goods' value. */
  fee: number;
  /** The caravans' part of it. */
  caravanFee: number;
  /** Freight by sea, as a share. */
  freight: number;
  /** Canal tolls, as a share of the goods' value: each canal's owner and its cut. */
  tolls: { owner: number; canal: number; share: number }[];
  /** All the tolls together, as a share. */
  toll: number;
  /** Length of the route, and of its sea part, km. */
  km: number;
  seaKm: number;
}

export interface RouteWorld {
  get(id: number): RouteProvince | undefined;
  /** Where a nation's goods set out: a sea zone off its main port, or its capital when landlocked. */
  start(nation: number): number | undefined;
  /** A canal is finished in this province. */
  canal(id: number): boolean;
  /** This nation is at war with either trader: its land is closed. */
  closed(owner: number): boolean;
}

// cost per km by way of travel: ships are cheapest; the traders' own railways next; caravans dearest
const COST_SEA = 1, COST_OWN = 1.6, COST_CANAL = 1.1, COST_CARAVAN = 3;

/** The cheapest way between two nations (Dijkstra over provinces and sea zones), or null if there is none. */
export function tradeRoute(w: RouteWorld, a: number, b: number): TradeRoute | null {
  const from = w.start(a), to = w.start(b);
  if (from === undefined || to === undefined) return null;
  const cost = new Map<number, number>([[from, 0]]), prev = new Map<number, number>();
  const heap: [number, number][] = [[0, from]];
  const push = (c: number, id: number) => {
    heap.push([c, id]);
    let i = heap.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; }
  };
  const pop = () => {
    const top = heap[0], last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]]; i = m;
      }
    }
    return top;
  };
  let steps = 0;
  while (heap.length && steps++ < 60_000) {
    const [c, id] = pop();
    if (id === to) break;
    if (c > (cost.get(id) ?? Infinity)) continue;
    const p = w.get(id);
    if (!p) continue;
    for (const q of p.adj) {
      const n = w.get(q);
      if (!n) continue;
      let step: number;
      if (n.kind === 'sea') step = COST_SEA;
      else if (n.owner === a || n.owner === b) step = COST_OWN;
      else if (n.owner !== undefined && w.closed(n.owner)) continue;
      else step = w.canal(q) ? COST_CANAL : COST_CARAVAN;
      const nc = c + step * Math.max(50, km(p.label, n.label));
      if (nc < (cost.get(q) ?? Infinity)) { cost.set(q, nc); prev.set(q, id); push(nc, q); }
    }
  }
  if (!cost.has(to)) return null;
  const path: number[] = [];
  for (let id: number | undefined = to; id !== undefined; id = prev.get(id)) { path.push(id); if (id === from) break; }
  path.reverse();
  const caravan: number[] = [], canals: number[] = [];
  let total = 0, sea = 0;
  for (let i = 0; i < path.length; i++) {
    const p = w.get(path[i]);
    if (!p) continue;
    if (i > 0) {
      const q = w.get(path[i - 1])!, d = km(q.label, p.label);
      total += d;
      if (p.kind === 'sea' || q.kind === 'sea' || w.canal(p.id)) sea += d;
    }
    if (p.kind !== 'land' || p.owner === a || p.owner === b) continue;
    (w.canal(path[i]) ? canals : caravan).push(path[i]);
  }
  const caravanFee = Math.min(MAX_CARAVAN_FEE, caravan.length * CARAVAN_FEE);
  const freight = Math.min(MAX_FREIGHT, (sea / 1000) * FREIGHT_PER_1000KM);
  // each foreign canal's owner takes its toll (the traders' own canals are free to them)
  const tolls = canals.map((id) => ({ owner: w.get(id)!.owner!, canal: id, share: CANAL_TOLL })).filter((t) => t.owner !== undefined);
  const toll = tolls.reduce((s, t) => s + t.share, 0);
  return { path, caravan, canals, caravanFee, freight, tolls, toll, fee: caravanFee + freight + toll, km: Math.round(total), seaKm: Math.round(sea) };
}

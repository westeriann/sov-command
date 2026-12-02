// Scenarios: a world of your own making on the planet's land. A scenario is a
// small set of changes to the map the game was generated with: who owns which
// province, nations renamed, recoloured or newly made, how each nation starts
// (government, character, wealth, people, research), and events of your own
// that happen on set days. The same changes are applied by the world (in the
// worker or on a server) and by the map in the browser, so both agree.
//
// Anything a scenario leaves out keeps the generated planet's value; the editor
// can also randomise names, colours, governments and characters.

import { EVENTS } from './events';
import { MORE_EVENTS, fxLines, type DataEvent, type Fx } from './events-more';
import type { Personality } from './protocol';
import type { Government } from './research';
import type { PlanetSpec } from './planet-gen';

/** A nation as the scenario has it. Fields left out keep the planet's (or the game's usual) value. */
export interface ScenarioNation {
  id: number;
  name?: string;
  short?: string;
  color?: string;
  /** Province id of its capital (must be its own). */
  capital?: number;
  government?: Government;
  personality?: Personality;
  /** Wealth at the start, as a multiple of what its land would give (0.25 to 4). */
  wealth?: number;
  /** People at the start, as a multiple (0.25 to 3). */
  people?: number;
  /** Every technology up to this era is already known (0: none). */
  era?: number;
}

export interface ScenarioOption { text: string; fx: Fx }
/** One of the scenario's own events: it happens on its day to the nations it names. */
export interface ScenarioEvent {
  id: string;
  title: string;
  text: string;
  /** Game days after the start. */
  day: number;
  /** Who it happens to: every nation, the players' nations only, or one nation. */
  to: 'all' | 'players' | number;
  options: ScenarioOption[];
}

export interface Scenario {
  v: 1;
  name: string;
  description?: string;
  /** The year the campaign opens (1 January). */
  year?: number;
  /** Provinces that changed hands from the generated map: province id → nation id. */
  owners: Record<string, number>;
  nations: ScenarioNation[];
  events: ScenarioEvent[];
  /** The nation the player leads (else chosen on the map). */
  play?: number;
  /** A planet of the player's own painting (else the generated one). Province and nation ids above refer to it. */
  planet?: PlanetSpec;
}

export const emptyScenario = (name = 'My scenario'): Scenario => ({ v: 1, name, owners: {}, nations: [], events: [] });

/** The generated world file (provinces.json), as far as a scenario touches it. */
export interface RawProvince { id: number; kind: 'land' | 'sea'; nation?: number; parent?: number; city?: boolean; pop?: number; area: number; adj: number[]; name: string; label: [number, number]; terrain?: string }
export interface RawNation { id: number; name: string; short: string; color: string; capital: number; label_province?: number; provinces: number; area: number; pop: number; neighbours: number[] }
export interface RawWorld { seed: number; provinces: RawProvince[]; nations: RawNation[]; [k: string]: unknown }

export const SCENARIO_WEALTH: [number, number] = [0.25, 4];
export const SCENARIO_PEOPLE: [number, number] = [0.25, 3];
export const SCENARIO_ERA_MAX = 6;
const clamp = (v: number, [lo, hi]: [number, number]) => Math.max(lo, Math.min(hi, v));

/**
 * The world as the scenario has it: provinces handed over, nations renamed and recoloured, new nations
 * added and nations left with no land dropped. Each nation's size, people, neighbours and capital are
 * worked out again from its provinces. The input is left as it was.
 */
export function applyScenario<T extends RawWorld>(raw: T, sc: Scenario | null | undefined): T {
  if (!sc) return raw;
  const provinces = raw.provinces.map((p) => ({ ...p }));
  const byId = new Map(provinces.map((p) => [p.id, p]));
  const edits = new Map(sc.nations.map((n) => [n.id, n]));
  const nations = new Map(raw.nations.map((n) => [n.id, { ...n }]));
  // new nations the scenario made
  for (const e of sc.nations) {
    if (nations.has(e.id)) continue;
    nations.set(e.id, { id: e.id, name: e.name ?? `Nation ${e.id}`, short: e.short ?? e.name ?? `N${e.id}`, color: e.color ?? '#888888', capital: e.capital ?? 0, provinces: 0, area: 0, pop: 0, neighbours: [] });
  }
  // land changing hands (a city goes with the province around it)
  for (const [k, owner] of Object.entries(sc.owners)) {
    const p = byId.get(Number(k));
    if (p && p.kind === 'land' && nations.has(owner)) p.nation = owner;
  }
  for (const p of provinces) if (p.parent !== undefined && byId.get(p.parent)?.kind === 'land') p.nation = byId.get(p.parent)!.nation;
  // more or fewer people
  for (const p of provinces) {
    const m = p.nation !== undefined ? edits.get(p.nation)?.people : undefined;
    if (m !== undefined && p.pop) p.pop = Math.round(p.pop * clamp(m, SCENARIO_PEOPLE));
  }
  // each nation again from its land
  const own = new Map<number, RawProvince[]>();
  for (const p of provinces) if (p.kind === 'land' && p.nation !== undefined) (own.get(p.nation) ?? own.set(p.nation, []).get(p.nation)!).push(p);
  const out: RawNation[] = [];
  for (const n of nations.values()) {
    const land = own.get(n.id) ?? [];
    if (!land.length) continue; // no land left: gone from the map
    const e = edits.get(n.id);
    if (e?.name) n.name = e.name;
    if (e?.short) n.short = e.short;
    if (e?.color) n.color = e.color;
    const mine = new Set(land.map((p) => p.id));
    const capital = [e?.capital, n.capital].find((c) => c !== undefined && mine.has(c))
      ?? (land.filter((p) => p.city).sort((a, b) => (b.pop ?? 0) - (a.pop ?? 0))[0] ?? land.slice().sort((a, b) => (b.pop ?? 0) - (a.pop ?? 0))[0]).id;
    const neighbours = new Set<number>();
    for (const p of land) for (const q of p.adj) { const o = byId.get(q); if (o?.kind === 'land' && o.nation !== undefined && o.nation !== n.id) neighbours.add(o.nation); }
    const cap = byId.get(capital);
    out.push({
      ...n, capital, label_province: cap?.parent ?? capital,
      provinces: land.filter((p) => !p.city).length, area: Math.round(land.reduce((s, p) => s + p.area, 0)),
      pop: land.reduce((s, p) => s + (p.pop ?? 0), 0), neighbours: [...neighbours].filter((x) => own.has(x)).sort((a, b) => a - b),
    });
  }
  return { ...raw, provinces, nations: out };
}

/** The key a scenario event goes by among the game's events. */
export const scenarioKey = (id: string) => `sc_${id.replace(/[^a-z0-9_]/gi, '')}`;

/**
 * Make the scenario's events known to the game (both the world and the interface): they then show,
 * are answered and take effect like any other. They never come up at random, only on their day.
 */
export function registerScenario(sc: Scenario | null | undefined) {
  for (const ev of sc?.events ?? []) {
    const key = scenarioKey(ev.id);
    const options = (ev.options.length ? ev.options : [{ text: 'So be it', fx: {} }]).map((o) => ({ text: o.text || 'So be it', fx: o.fx ?? {} }));
    const def: DataEvent = { title: ev.title || 'An event', text: ev.text || '', when: ['chain'], options };
    MORE_EVENTS[key] = def;
    EVENTS[key] = { title: def.title, text: def.text, options: options.map((o) => ({ text: o.text, effects: fxLines(o.fx) })) };
  }
}

// ---- randomising --------------------------------------------------------------------------

const STYLES = ['Republic of', 'Kingdom of', 'Federation of', 'Commonwealth of', 'Union of', 'Empire of', 'Principality of', 'Free State of', 'Grand Duchy of', 'Confederation of', 'Sultanate of', 'Emirate of'];
const GOVS: Government[] = ['democracy', 'autocracy', 'junta', 'technocracy'];
const CHARS: Personality[] = ['expansionist', 'trader', 'turtle', 'opportunist', 'idealist'];

/** A colour from a hue, saturation and lightness (0-360, 0-100, 0-100), as #rrggbb. */
export function hslHex(h: number, s: number, l: number) {
  s /= 100; l /= 100;
  const k = (n: number) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = (n: number) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1))))).toString(16).padStart(2, '0');
  return `#${f(0)}${f(8)}${f(4)}`;
}

/** A random look and start for a nation, named after the place it is governed from. */
export function randomNation(id: number, place: string, rand: () => number = Math.random): Omit<ScenarioNation, 'capital' | 'wealth' | 'people' | 'era'> & { name: string; short: string; color: string } {
  const clean = place.replace(/[^\p{L}\p{N} '\-]/gu, '').trim() || `Land ${id}`;
  return {
    id, name: `${STYLES[Math.floor(rand() * STYLES.length)]} ${clean}`, short: clean.slice(0, 16),
    color: hslHex(Math.floor(rand() * 360), 40 + Math.floor(rand() * 30), 42 + Math.floor(rand() * 20)),
    government: GOVS[Math.floor(rand() * GOVS.length)], personality: CHARS[Math.floor(rand() * CHARS.length)],
  };
}

/** Check a scenario read from a file: the right shape, or a reason it is not. */
export function parseScenario(text: string): Scenario | string {
  let x: unknown;
  try { x = JSON.parse(text); } catch { return 'That file is not a scenario (it is not JSON).'; }
  const s = x as Partial<Scenario>;
  if (!s || typeof s !== 'object' || s.v !== 1 || typeof s.name !== 'string') return 'That file is not a scenario made by this game.';
  return { v: 1, name: s.name.slice(0, 60), description: typeof s.description === 'string' ? s.description.slice(0, 2000) : undefined, year: typeof s.year === 'number' ? s.year : undefined,
    owners: s.owners && typeof s.owners === 'object' ? s.owners : {}, nations: Array.isArray(s.nations) ? s.nations : [], events: Array.isArray(s.events) ? s.events : [], play: typeof s.play === 'number' ? s.play : undefined,
    planet: s.planet && typeof s.planet === 'object' && s.planet.v === 1 && typeof s.planet.heights === 'string' ? s.planet : undefined };
}

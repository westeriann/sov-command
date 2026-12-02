import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DAY } from '../../shared/clock.ts';
import { applyScenario, emptyScenario, parseScenario, randomNation, registerScenario, scenarioKey, type RawWorld, type Scenario } from '../../shared/scenario.ts';
import { EVENTS } from '../../shared/events.ts';
import { TECHS } from '../../shared/research.ts';
import { openDb } from '../src/db.ts';
import { World, nationDefsFrom } from '../src/world.ts';

// A strip of six land provinces between two seas: nation 1 owns 1-3 (3 is a city in 2), nation 2 owns 4-6.
function raw(): RawWorld {
  const land = (id: number, nation: number, extra = {}) => ({ id, kind: 'land' as const, nation, area: 10_000, pop: 1e6 * id, name: `P${id}`, label: [id, 0] as [number, number], terrain: 'grassland', adj: [id - 1, id + 1].filter((x) => x >= 1 && x <= 6), ...extra });
  return {
    seed: 7,
    provinces: [land(1, 1), land(2, 1), land(3, 1, { city: true, parent: 2 }), land(4, 2), land(5, 2), land(6, 2)],
    nations: [
      { id: 1, name: 'Alpha', short: 'Al', color: '#ff0000', capital: 1, provinces: 2, area: 3e4, pop: 6e6, neighbours: [2] },
      { id: 2, name: 'Beta', short: 'Be', color: '#00ff00', capital: 5, provinces: 3, area: 3e4, pop: 15e6, neighbours: [1] },
    ],
  };
}

test('a scenario hands land over, renames and makes nations, and works out each nation again', () => {
  const sc: Scenario = { ...emptyScenario('Test'), owners: { 2: 3, 5: 1 }, nations: [{ id: 3, name: 'Gamma', short: 'Ga', color: '#0000ff', capital: 3 }, { id: 1, name: 'New Alpha', people: 2 }], events: [] };
  const r = applyScenario(raw(), sc);
  const owner = (id: number) => r.provinces.find((p) => p.id === id)!.nation;
  assert.equal(owner(2), 3, 'province 2 to the new nation');
  assert.equal(owner(3), 3, 'its city goes with it');
  assert.equal(owner(5), 1);
  const n = (id: number) => r.nations.find((x) => x.id === id)!;
  assert.equal(n(1).name, 'New Alpha');
  assert.equal(n(3).name, 'Gamma');
  assert.equal(n(3).capital, 3, 'the capital chosen in the scenario');
  assert.equal(n(2).capital, 6, 'a capital lost to another nation moves to its largest province left');
  assert.deepEqual(n(3).neighbours, [1, 2], 'neighbours from the land');
  assert.equal(r.provinces.find((p) => p.id === 1)!.pop, 2e6, 'twice the people');
  assert.equal(raw().provinces[1].nation, 1, 'the planet itself is untouched');
  // a nation with no land left is gone
  const gone = applyScenario(raw(), { ...emptyScenario(), owners: { 4: 1, 5: 1, 6: 1 } });
  assert.equal(gone.nations.some((x) => x.id === 2), false);
});

test('a scenario world: nations start as the scenario says, and its events come on their day', () => {
  const sc: Scenario = {
    ...emptyScenario('Test'),
    nations: [{ id: 1, government: 'junta', personality: 'turtle', era: 2, wealth: 2 }],
    events: [{ id: 'flood', title: 'The great flood', text: 'Rivers rise.', day: 3, to: 1, options: [{ text: 'Rebuild', fx: { stability: -3 } }] }],
  };
  registerScenario(sc);
  assert.equal(EVENTS[scenarioKey('flood')].title, 'The great flood', 'the interface knows it');
  const { seed, nations, provinces } = nationDefsFrom(applyScenario(raw(), sc));
  const opts = { speed: 8640, startGame: Date.UTC(2030, 0, 1), aiBudgetPerTick: 0, autopilotAfterMs: 1e12, releaseAfterMs: 1e12 };
  const plain = new World(openDb(':memory:'), seed, nations, opts, provinces);
  const w = new World(openDb(':memory:'), seed, nations, { ...opts, scenario: sc }, provinces);
  const a = w.nations.get(1)!;
  assert.equal(a.gov.government, 'junta');
  assert.equal(a.personality, 'turtle');
  assert.ok(TECHS.filter((t) => t.tier <= 2).every((t) => a.tech.done.includes(t.id)), 'the first two eras known');
  assert.ok(Math.abs(a.econ.gdp / plain.nations.get(1)!.econ.gdp - 2) < 1e-6, 'twice as wealthy');
  w.claim({ id: 1, name: 'me', guest: false }, 1);
  let t = Date.now();
  for (let d = 0; d < 5; d++) { t += DAY / 8640; w.tick(t); }
  assert.equal(a.event?.key, scenarioKey('flood'), 'the flood comes to nation 1');
  assert.equal(w.nations.get(2)!.event?.key === scenarioKey('flood'), false, 'and only to it');
});

test('scenario files: read back, refused when not one; random nations look like nations', () => {
  assert.equal(typeof parseScenario('nonsense'), 'string');
  assert.equal(typeof parseScenario('{"v":2}'), 'string');
  const s = parseScenario(JSON.stringify(emptyScenario('Mine')));
  assert.ok(typeof s === 'object' && s.name === 'Mine');
  const n = randomNation(9, 'Port Elm', () => 0.5);
  assert.match(n.name, /Port Elm$/);
  assert.match(n.color, /^#[0-9a-f]{6}$/);
});

test('a painted planet: stored and read back exactly, built the same every time, and a world runs on it', async () => {
  const { PAINT_W, PAINT_H, brush, decodeHeights, encodeHeights, generatePlanet, openOcean, tracePlanet } = await import('../../shared/planet-gen.ts');
  // two islands painted on open sea
  const h = openOcean();
  brush(h, 200, 150, 25, 'land'); brush(h, 210, 150, 8, 'mountain');
  brush(h, 450, 200, 18, 'land');
  const stored = await encodeHeights(h);
  assert.ok(stored.length < 60_000, `small enough to keep (${stored.length} characters)`);
  assert.deepEqual(await decodeHeights(stored, PAINT_W * PAINT_H), h, 'read back exactly');
  const a = generatePlanet(h, 5, 4), b = generatePlanet(h, 5, 4);
  assert.equal(a.raw.provinces.length, b.raw.provinces.length);
  assert.deepEqual(a.grid, b.grid, 'the same painting and seed always give the same planet');
  const land = a.raw.provinces.filter((p) => p.kind === 'land');
  assert.ok(land.length > 20 && land.every((p) => p.nation !== undefined), 'land in provinces, every one in a nation');
  assert.ok(land.some((p) => p.city), 'cities');
  assert.equal(a.raw.nations.length, 4);
  for (const p of a.raw.provinces) for (const q of p.adj) assert.ok(a.raw.provinces.find((x) => x.id === q)!.adj.includes(p.id), 'neighbours both ways');
  const { fills, borders } = tracePlanet(a);
  assert.equal(fills.features.length, land.length, 'an outline for every land province');
  assert.ok(borders.features.some((f) => f.properties.k === 2), 'coasts');
  // a scenario on it: a province changes hands, and the world runs
  const sc: Scenario = { ...emptyScenario('Islands'), owners: { [land.find((p) => !p.city && p.nation === 1)!.id]: 2 } };
  const { seed, nations, provinces } = nationDefsFrom(applyScenario(a.raw, sc));
  const w = new World(openDb(':memory:'), seed, nations, { speed: 8640, startGame: Date.UTC(2026, 0, 1), aiBudgetPerTick: 20, autopilotAfterMs: 1e12, releaseAfterMs: 1e12, scenario: sc }, provinces);
  let t = Date.now();
  for (let d = 0; d < 10; d++) { t += DAY / 8640; w.tick(t); }
  assert.ok([...w.nations.values()].every((n) => n.econ.gdp > 0), 'every nation has an economy');
});

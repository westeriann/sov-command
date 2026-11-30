import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AUTO_QUEUE, MAX_TIER, TECHS, TECH_BY_ID, TIER_COST, autoPlan, pathTo } from '../../shared/research.ts';
import { openDb } from '../src/db.ts';
import type { Province } from '../src/military.ts';
import { World, type NationDef } from '../src/world.ts';

const provinces: Province[] = Array.from({ length: 4 }, (_, i) => ({
  id: i + 1, kind: 'land' as const, label: [i, 0] as [number, number], terrain: 'grassland',
  adj: [i, i + 2].filter((x) => x >= 1 && x <= 4), owner: i < 2 ? 1 : 2, pop: 1e7, name: `P${i + 1}`,
}));
const seed = { pop: 2e7, coastal: 0.5, farm: 50, raw: { food: 2, oil: 1, gas: 1, coal: 1, metals: 1, rare_earths: 0.2, timber: 1 } };
const defs: NationDef[] = [1, 2].map((id) => ({
  id, name: `Nation ${id}`, short: `N${id}`, capital: id * 2 - 1, neighbours: [3 - id], provinces: 2, pop: 2e7, area: 1e5, seed,
}));
const SPEED = 8640;
const opts = { speed: SPEED, startGame: Date.UTC(2026, 0, 1), aiBudgetPerTick: 0, autopilotAfterMs: 1e12, releaseAfterMs: 1e12 };
const realPerDay = 86_400_000 / SPEED;

function setup() {
  const w = new World(openDb(':memory:'), 1, defs, opts, provinces);
  w.claim({ id: 1, name: 'alice', guest: false }, 1);
  return w;
}

test('research follows the tree, takes game days, and its bonus applies', () => {
  const w = setup();
  const n = w.nations.get(1)!;
  assert.equal(w.submit(1, { kind: 'research', tech: 'logistics_ai' }, 'human').ok, false, 'tier 2 needs tier 1 first');
  assert.equal(w.submit(1, { kind: 'research', tech: 'drones' }, 'human').ok, true);
  const rate = w.researchRate(n);
  assert.ok(rate > 15 && rate < 60, `about 30 points a day at the default budget (${rate.toFixed(1)})`);
  const before = w.effects(1).landAttack;
  const days = Math.ceil(TIER_COST[1] / rate) + 2;
  // the world catches up at most 60 days per tick, so step through
  for (let d = 30; d < days + 30; d += 30) w.tick(Date.now() + realPerDay * Math.min(d, days));
  assert.ok(n.tech.done.includes('drones'), `done after ~${days} days`);
  assert.ok(w.effects(1).landAttack > before, 'land attack bonus applies');
  assert.equal(w.privateView(n).research!.done.includes('drones'), true, 'the player sees it');
});

test('changing government takes a month of turmoil and can only happen once a year', () => {
  const w = setup();
  const n = w.nations.get(1)!;
  const target = n.gov.government === 'technocracy' ? 'democracy' : 'technocracy';
  const calm = w.effects(1).stability;
  assert.equal(w.submit(1, { kind: 'government', government: target }, 'human').ok, true);
  assert.equal(n.gov.government, target);
  assert.ok(w.effects(1).stability < calm - 5, 'reform costs stability');
  assert.equal(w.submit(1, { kind: 'government', government: 'junta' }, 'human').ok, false, 'one reform at a time');
  w.tick(Date.now() + realPerDay * 32);
  assert.equal(n.gov.reformUntil, undefined, 'the reform is over');
  assert.equal(w.submit(1, { kind: 'government', government: 'junta' }, 'human').ok, false, 'not again within a year');
});

test('AI nations pick research on their own', () => {
  const w = setup();
  w.tick(Date.now() + realPerDay * 2);
  assert.ok(w.nations.get(2)!.tech.current, 'the AI chose something to research');
  assert.equal(w.nations.get(1)!.tech.current, undefined, 'players choose for themselves');
});

test('a match: scores build up daily and never reset; holding 40% of world power for 60 days wins it once', () => {
  const w = setup();
  w.tick(Date.now() + realPerDay * 10);
  const info = w.seasonInfo();
  assert.equal(info.leaders.length, 2);
  assert.ok(info.leaders[0].score > 0 && info.leaders[0].power > 0);
  const before = info.leaders[0].score;
  w.season.endsAt = 0; // an old world's season clock running out does nothing now
  w.tick(Date.now() + realPerDay * 12);
  assert.ok(w.seasonInfo().leaders[0].score >= before, 'scores carry on');
  assert.equal(w.seasonInfo().winner, undefined);
  w.season.dominance = 60;
  w.tick(Date.now() + realPerDay * 13);
  const won = w.seasonInfo();
  assert.ok(won.winner !== undefined, 'a domination victory is declared');
  assert.ok(won.leaders.length === 2 && won.leaders[0].score >= before, 'and the match goes on');
});

test('private chat: direct lines reach only the two nations; allied lines only allies', () => {
  const w = setup();
  w.claim({ id: 2, name: 'bob', guest: false }, 2);
  w.claim({ id: 3, name: 'eve', guest: false }, 3 as never); // no nation 3 in this world: eve watches
  assert.equal(w.chat({ id: 1, name: 'alice', guest: false }, 'hi bob', 'direct', 2).ok, true);
  const line = w.recent(1).chat.at(-1)!;
  assert.equal(line.channel, 'direct');
  assert.equal(w.canRead(line, 2), true);
  assert.equal(w.canRead(line, 3), false, 'others cannot read it');
  assert.equal(w.chat({ id: 1, name: 'alice', guest: false }, 'friends?', 'allies').ok, false, 'no allies yet');
});

test('players rename and recolour their nation, design a flag; names are unique and change once a day', () => {
  const w = setup();
  const flag = { pattern: 'tricolor_v' as const, colors: ['#112233', '#ffffff', '#cc0000'] as [string, string, string], emblem: 'star' as const };
  assert.equal(w.submit(1, { kind: 'customize', name: 'Nation 2', short: 'N9' }, 'human').ok, false, 'name taken');
  assert.equal(w.submit(1, { kind: 'customize', name: 'Free Republic', short: 'Free', color: '#3366aa', flag }, 'human').ok, true);
  const pub = w.publicView(w.nations.get(1)!);
  assert.equal(pub.name, 'Free Republic');
  assert.equal(pub.flag?.pattern, 'tricolor_v');
  assert.equal(w.defs.get(1)!.name, 'Free Republic', 'news uses the new name');
  assert.equal(w.submit(1, { kind: 'customize', name: 'Another Name' }, 'human').ok, false, 'once a day');
  assert.equal(w.submit(1, { kind: 'customize', flag: { ...flag, pattern: 'nope' } as never }, 'human').ok, false, 'bad flags are refused');
  assert.equal(w.submit(2, { kind: 'customize', name: 'Robot Land' }, 'ai').ok, false, 'the AI keeps the map names');
  w.release(1);
  assert.equal(w.defs.get(1)!.name, 'Nation 1', 'a released nation gets its own name back');
});

test('season missions: three goals per player; completing one pays points and cash; achievements unlock emblems', () => {
  const w = setup();
  const awarded: string[] = [];
  w.achievements = { list: () => awarded, award: (_u, k) => (awarded.includes(k) ? false : (awarded.push(k), true)) };
  w.tick(Date.now() + realPerDay * 2);
  const n = w.nations.get(1)!;
  assert.equal(n.missions?.length, 3);
  const goal = n.missions![0];
  goal.target = 0; // make it already met
  const score = w.season.scores[1] ?? 0, cash = n.econ.treasury;
  w.tick(Date.now() + realPerDay * 4);
  assert.equal(goal.done, true);
  assert.ok((w.season.scores[1] ?? 0) > score + 1, 'points');
  assert.ok(n.econ.treasury > cash, 'cash');
  const eagle = { pattern: 'solid' as const, colors: ['#000000', '#ffffff', '#ffd700'] as [string, string, string], emblem: 'eagle' as const };
  assert.equal(w.submit(1, { kind: 'customize', flag: eagle }, 'human').ok, false, 'the eagle is earned by winning a season');
  awarded.push('champion');
  assert.equal(w.submit(1, { kind: 'customize', flag: eagle }, 'human').ok, true);
});

test('a research queue starts the next technology when one finishes, once its prerequisite is known', async () => {
  const { World } = await import('../src/world.ts');
  const { openDb } = await import('../src/db.ts');
  const { DAY } = await import('../../shared/clock.ts');
  const provinces = [1, 2].map((id) => ({ id, kind: 'land' as const, label: [id, 0] as [number, number], terrain: 'grassland', adj: [3 - id], owner: id, pop: 1e7, name: `P${id}` }));
  const seed = { pop: 4e7, coastal: 0.5, farm: 50, raw: { food: 2, oil: 1, gas: 1, coal: 1, metals: 1, rare_earths: 0.2, timber: 1 } };
  const w = new World(openDb(':memory:'), 1, [
    { id: 1, name: 'A', short: 'A', capital: 1, neighbours: [2], provinces: 1, pop: 4e7, area: 1e5, seed },
    { id: 2, name: 'B', short: 'B', capital: 2, neighbours: [1], provinces: 1, pop: 4e7, area: 1e5, seed },
  ], { speed: 8640, startGame: Date.UTC(2026, 0, 1), aiBudgetPerTick: 0, autopilotAfterMs: 1e12, releaseAfterMs: 1e12 }, provinces);
  w.claim({ id: 1, name: 'alice', guest: false }, 1);
  assert.equal(w.submit(1, { kind: 'research_queue', tech: 'automation' }, 'human').ok, true, 'empty: starts at once');
  assert.equal(w.submit(1, { kind: 'research_queue', tech: 'logistics_ai' }, 'human').ok, true, 'its follow-up can be lined up');
  assert.equal(w.submit(1, { kind: 'research_queue', tech: 'i_cobots' }, 'human').ok, true);
  assert.equal(w.submit(1, { kind: 'research_queue', tech: 'stealth' }, 'human').ok, false, 'not without its prerequisite');
  const n = w.nations.get(1)!;
  assert.equal(n.tech.current, 'automation');
  assert.deepEqual(n.tech.queue, ['logistics_ai', 'i_cobots']);
  w.submit(1, { kind: 'research_queue', tech: 'logistics_ai', remove: true }, 'human');
  assert.deepEqual(n.tech.queue, [], 'removing one drops what depended on it');
  w.submit(1, { kind: 'research_queue', tech: 'logistics_ai' }, 'human');
  for (let d = 1; d <= 400 && !n.tech.done.includes('automation'); d++) w.tick(Date.now() + (DAY / 8640) * d);
  assert.ok(n.tech.done.includes('automation'));
  assert.equal(n.tech.current, 'logistics_ai', 'the queue moved on by itself');
});

test('the technology tree hangs together: every link points back an era, and all of it can be reached', () => {
  assert.ok(TECHS.length >= 200, 'a big tree');
  for (const t of TECHS) {
    if (t.tier > 1) assert.ok(t.needs.length > 0, `${t.id} needs something`);
    for (const id of t.needs) {
      const p = TECH_BY_ID.get(id);
      assert.ok(p, `${t.id} needs unknown ${id}`);
      assert.ok(p!.tier < t.tier, `${t.id} needs ${id} from an earlier era`);
    }
    assert.ok(t.text && t.text !== 'No bonus' || t.unlock, `${t.id} does something`);
  }
  assert.equal(new Set(TECHS.map((t) => t.id)).size, TECHS.length, 'ids are unique');
  const capstones = TECHS.filter((t) => t.capstone);
  assert.ok(capstones.length >= 9 && capstones.every((t) => t.tier === MAX_TIER), 'each branch ends in a capstone in the last era');
  const path = pathTo(TECH_BY_ID.get('x_singularity')!, new Set());
  assert.equal(path.at(-1)!.id, 'x_singularity', 'the path ends at the goal');
  const seen = new Set<string>();
  for (const t of path) { assert.ok(t.needs.every((id) => seen.has(id)), `${t.id} comes after what it needs`); seen.add(t.id); }
});

test('a technology with several prerequisites waits for all of them, and the whole path can be queued', () => {
  const w = setup();
  const n = w.nations.get(1)!;
  n.tech.done.push('e_fintech', 'e_trade_ai');
  // Smart ports needs Algorithmic trading and AI logistics
  assert.equal(w.submit(1, { kind: 'research', tech: 'e_smart_ports' }, 'human').ok, false, 'AI logistics is still missing');
  const path = pathTo(TECH_BY_ID.get('e_smart_ports')!, new Set(n.tech.done));
  assert.deepEqual(path.map((t) => t.id), ['automation', 'logistics_ai', 'e_smart_ports']);
  for (const t of path) assert.equal(w.submit(1, { kind: 'research_queue', tech: t.id }, 'human').ok, true, `queue ${t.id}`);
  assert.equal(n.tech.current, 'automation');
  assert.deepEqual(n.tech.queue, ['logistics_ai', 'e_smart_ports']);
});

test('a Dash world researches at half the cost; a world keeps the mode it was made with', () => {
  const db = openDb(':memory:');
  const w = new World(db, 1, defs, { ...opts, settings: { map: 'earth', mode: 'dash', fast: false } }, provinces);
  assert.equal(w.settings.mode, 'dash');
  assert.equal(w.techCost(1), TIER_COST[1] / 2, 'half the points');
  w.claim({ id: 1, name: 'alice', guest: false }, 1);
  const n = w.nations.get(1)!;
  assert.equal(w.submit(1, { kind: 'research', tech: 'drones' }, 'human').ok, true);
  const days = Math.ceil(TIER_COST[1] / 2 / w.researchRate(n)) + 2;
  for (let d = 30; d < days + 30; d += 30) w.tick(Date.now() + realPerDay * Math.min(d, days));
  assert.ok(n.tech.done.includes('drones'), `done in about half the Marathon time (${days} days)`);
  w.persistAll();
  // reopened with different settings, it stays a Dash world
  const again = new World(db, 1, defs, { ...opts, settings: { map: 'earth', mode: 'marathon', fast: false } }, provinces);
  assert.equal(again.settings.mode, 'dash');
  // a world made before there were settings plays at the full pace
  assert.equal(setup().settings.mode, 'marathon');
  assert.equal(setup().techCost(1), TIER_COST[1]);
});

test('endgame: megaprojects are built day by day; the starship wins the match; a world crisis ends early when enough help', async () => {
  const { MEGAPROJECTS, CRISIS_FROM_DAY } = await import('../../shared/endgame.ts');
  const w = setup();
  const n = w.nations.get(1)!;
  const any = w as unknown as { megaDay(n: unknown, d: number): void; crisisDay(d: number): void; rand: () => number; resolveEvent(n: unknown, i: number): void; market: { day: number } };
  assert.equal(w.submit(1, { kind: 'megaproject', id: 'starship' }, 'human').ok, false, 'needs its technology');
  n.tech.done.push('o_spacefaring');
  n.econ.treasury = 5000;
  assert.equal(w.submit(1, { kind: 'megaproject', id: 'starship' }, 'human').ok, true);
  const t0 = n.econ.treasury;
  any.megaDay(n, 1);
  assert.ok(n.econ.treasury < t0 && n.mega!.days > 0, 'paid for and under way');
  n.mega!.days = MEGAPROJECTS.starship.days;
  any.megaDay(n, 2);
  assert.ok(n.megaDone?.includes('starship'));
  assert.equal(w.season.winner, 1);
  assert.equal(w.season.winKind, 'scientific');
  // a crisis: everyone is asked; enough help ends it early
  any.rand = () => 0;
  any.market.day = CRISIS_FROM_DAY + 1;
  any.crisisDay(any.market.day);
  assert.ok(w.season.crisis && !w.season.crisis.over, 'a crisis strikes');
  for (const x of w.nations.values()) { if (x.event?.key.startsWith('crisis_')) any.resolveEvent(x, 0); else if (!w.season.crisis!.aid.includes(x.id)) w.season.crisis!.aid.push(x.id); }
  any.crisisDay(any.market.day + 1);
  assert.notEqual(w.season.crisis!.over, true, 'help shortens a crisis, but not to nothing');
  const { CRISES } = await import('../../shared/endgame.ts');
  any.crisisDay(w.season.crisis!.since + Math.ceil(CRISES[w.season.crisis!.kind].days * 0.4));
  assert.equal(w.season.crisis!.over, true, 'ended early');
});

test('the research adviser keeps research going by branch priority, never picks an Off branch, and keeps hand-queued picks', () => {
  const w = setup();
  const n = w.nations.get(1)!;
  // everything Off but land: it only picks land technologies
  const weights = Object.fromEntries(['economy', 'industry', 'energy', 'sea', 'air', 'space', 'society', 'science'].map((b) => [b, 0])) as Record<string, 0>;
  assert.equal(w.submit(1, { kind: 'research_auto', on: true, weights: { ...weights, land: 3 } }, 'human').ok, true);
  assert.ok(n.tech.current, 'something is under way at once');
  assert.equal(n.tech.queue!.length, AUTO_QUEUE, 'and a few lined up');
  for (const id of [n.tech.current!, ...n.tech.queue!]) assert.equal(TECH_BY_ID.get(id)!.branch, 'land', `${id} is a land technology`);
  assert.equal(w.privateView(n).research!.auto?.on, true, 'the player sees it on');
  // a hand-queued technology stays in the queue
  const extra = TECHS.find((t) => t.tier === 1 && t.branch === 'economy')!;
  assert.equal(w.submit(1, { kind: 'research_queue', tech: extra.id }, 'human').ok, true);
  for (let d = 30; d <= 400; d += 30) w.tick(Date.now() + realPerDay * d);
  assert.ok(n.tech.done.includes(extra.id) || n.tech.current === extra.id || n.tech.queue!.includes(extra.id), 'the hand-queued pick is kept');
  assert.ok(n.tech.done.length >= 3, `research went on by itself (${n.tech.done.length} done)`);
  assert.ok(n.tech.current, 'and never stops');
  // off: it stops topping up
  assert.equal(w.submit(1, { kind: 'research_auto', on: false }, 'human').ok, true);
  assert.equal(n.tech.auto?.weights.land, 3, 'priorities are remembered');
});

test('the adviser picks cheaper eras first and favours High over Low', () => {
  const plan = autoPlan([], { land: 3, sea: 1 }, 6);
  assert.ok(plan.length === 6);
  assert.ok(TECH_BY_ID.get(plan[0])!.tier === 1, 'starts in the first era');
  const land = plan.filter((id) => TECH_BY_ID.get(id)!.branch === 'land').length, sea = plan.filter((id) => TECH_BY_ID.get(id)!.branch === 'sea').length;
  assert.ok(land >= sea, `High (land ${land}) comes up at least as often as Low (sea ${sea})`);
});

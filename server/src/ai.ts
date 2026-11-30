// AI controllers. Each nation not run by a player, and each player nation on
// autopilot, gets a decision about once a game day. Decisions are spread over
// time and capped per tick by the world, so cost stays flat as worlds grow.
//
// The AI reads only what a player in that nation could read: its own private
// state and other nations' public views. It acts only through World.submit().
// Today it sets national policy; each later stage adds a module here
// (budget, production, army, diplomacy) behind the same think() call.
import { MEGAPROJECTS, MEGA_IDS, type MegaId } from '../../shared/endgame.ts';
import { BUDGET_KEYS, normalizeBudget, type Budget } from '../../shared/economy.ts';
import { FOCI, LIMITS, PERSONALITIES, type Focus, type Order, type Personality, type Policy } from '../../shared/protocol.ts';
import { UNIT_SPECS, distanceKm, domainOf, type UnitType } from '../../shared/military.ts';
import type { NationState, World } from './world.ts';
import { MAX_ALLIANCES, MAX_BLOC, MAX_TRADE_DEALS, SPY_COST, SPY_MISSIONS, type Deal, type Resolution, type SpyMission } from '../../shared/diplomacy.ts';
import { MAX_REPARATIONS, type PeaceTreaty } from '../../shared/peace.ts';
import type { WarGoal } from '../../shared/military.ts';
import { COMMODITIES } from '../../shared/economy.ts';
import { LAWS, type LawId } from '../../shared/politics.ts';

/** The laws each character of government reaches for, most wanted first. */
const LAW_TASTE: Record<Personality, LawId[]> = {
  expansionist: ['conscription', 'strategic_reserves', 'censorship', 'tariffs', 'infrastructure_act'],
  trader: ['free_trade', 'infrastructure_act', 'research_grants', 'press_freedom', 'green_energy'],
  turtle: ['strategic_reserves', 'conscription', 'tariffs', 'infrastructure_act', 'rationing'],
  opportunist: ['infrastructure_act', 'free_trade', 'research_grants', 'strategic_reserves'],
  idealist: ['press_freedom', 'research_grants', 'green_energy', 'free_trade', 'infrastructure_act'],
};
import { TECHS, TIER_COST, ready, type Branch, type TechId } from '../../shared/research.ts';
import { BUILDINGS, MIN_RESOURCE, canalSite, type BuildingType } from '../../shared/buildings.ts';
import type { Commodity } from '../../shared/economy.ts';

/** The building that produces each good. */
const PRODUCER: Record<Commodity, BuildingType> = { food: 'farm', timber: 'logging_camp', oil: 'oil_well', gas: 'gas_well', coal: 'coal_mine', metals: 'mine', rare_earths: 'rare_earth_mine' };
import { ROAD, roadCost } from '../../shared/roads.ts';
import { ideologyGap } from '../../shared/society.ts';
import { MISSILE_COST, STRIKERS, WARHEAD_COST } from '../../shared/military.ts';

const RESEARCH_ORDER: Record<Personality, Branch[]> = {
  expansionist: ['land', 'air', 'industry', 'sea', 'space', 'economy', 'energy', 'science', 'society'],
  trader: ['economy', 'energy', 'industry', 'society', 'science', 'sea', 'space', 'air', 'land'],
  turtle: ['land', 'society', 'industry', 'air', 'economy', 'energy', 'science', 'space', 'sea'],
  opportunist: ['economy', 'industry', 'land', 'science', 'air', 'energy', 'sea', 'space', 'society'],
  idealist: ['society', 'science', 'economy', 'energy', 'industry', 'space', 'air', 'sea', 'land'],
};

const BASE: Record<Personality, Record<Focus, number>> = {
  expansionist: { economy: 0.30, military: 0.50, research: 0.10, diplomacy: 0.10 },
  trader: { economy: 0.55, military: 0.10, research: 0.10, diplomacy: 0.25 },
  turtle: { economy: 0.35, military: 0.35, research: 0.20, diplomacy: 0.10 },
  opportunist: { economy: 0.40, military: 0.25, research: 0.15, diplomacy: 0.20 },
  idealist: { economy: 0.20, military: 0.05, research: 0.40, diplomacy: 0.35 },
};
const TAX: Record<Personality, number> = { expansionist: 32, trader: 21, turtle: 28, opportunist: 26, idealist: 24 };
// how readily each personality signs treaties (0..1; 0.5 or more accepts)
const TRADE_WILL: Record<Personality, number> = { expansionist: 0.35, trader: 0.9, turtle: 0.6, opportunist: 0.55, idealist: 0.75 };
const ALLY_WILL: Record<Personality, number> = { expansionist: 0.2, trader: 0.35, turtle: 0.45, opportunist: 0.3, idealist: 0.45 };
// how strongly a player-run neighbour pushes each personality towards defence
const WARINESS: Record<Personality, number> = { expansionist: 0.05, trader: 0.03, turtle: 0.12, opportunist: 0.15, idealist: 0.02 };
const SWITCH_MARGIN = 0.12; // hysteresis: avoid flip-flopping between foci
const BUDGETS: Record<Personality, Budget> = {
  expansionist: { military: 40, infrastructure: 22, welfare: 22, research: 16 },
  trader: { military: 10, infrastructure: 37, welfare: 32, research: 21 },
  turtle: { military: 30, infrastructure: 22, welfare: 32, research: 16 },
  opportunist: { military: 25, infrastructure: 27, welfare: 27, research: 21 },
  idealist: { military: 8, infrastructure: 22, welfare: 39, research: 31 },
};
const BUDGET_STEP = 4; // only rebalance when a share is this far off

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function personalityFor(seed: number, nationId: number): Personality {
  const r = mulberry32(seed * 1000 + nationId * 7 + 13)();
  return PERSONALITIES[Math.floor(r * PERSONALITIES.length)];
}

/** The great works each character reaches for first (after the starship). */
const PREFERRED_MEGA: Record<string, MegaId[]> = {
  trader: ['world_exchange', 'space_elevator'], expansionist: ['planetary_shield', 'dyson_array'], turtle: ['planetary_shield', 'climate_engine'],
  idealist: ['climate_engine', 'digital_archive', 'orbital_habitats'], opportunist: ['dyson_array', 'space_elevator'],
};

export class AiBrain {
  random: () => number;

  constructor(seed: number, private world: World) {
    this.random = mulberry32(seed + 4242);
  }

  initialPolicy(p: Personality): Policy {
    const w = BASE[p];
    const focus = FOCI.reduce((a, b) => (w[b] > w[a] ? b : a));
    return { focus, tax: TAX[p] };
  }

  initialBudget(p: Personality): Budget {
    return { ...BUDGETS[p] };
  }

  /** What the nation's government decides today. */
  think(n: NationState): Order[] {
    const def = this.world.defs.get(n.id);
    if (!def) return [];
    const p = n.personality;

    // read the neighbourhood through public views only
    let players = 0, armed = 0;
    for (const id of def.neighbours) {
      const other = this.world.nations.get(id);
      if (!other) continue;
      const view = this.world.publicView(other);
      if (view.controller === 'human') players++;
      if (view.focus === 'military') armed++;
    }

    const score = { ...BASE[p] };
    score.military += WARINESS[p] * players + 0.06 * armed;
    if (p === 'idealist') score.diplomacy += 0.08 * players;
    if (p === 'trader' && armed === 0) score.economy += 0.1;
    for (const f of FOCI) score[f] += (this.random() - 0.5) * 0.16;

    const best = FOCI.reduce((a, b) => (score[b] > score[a] ? b : a));
    const policy: Partial<Policy> = {};
    if (best !== n.policy.focus && score[best] - score[n.policy.focus] > SWITCH_MARGIN) policy.focus = best;

    // economy: read our own books (private to us) and steer tax and budget
    const e = n.econ;
    const focusNow = policy.focus ?? n.policy.focus;
    const debt = Math.max(0, -e.treasury / e.gdp);
    let target = TAX[p] + (focusNow === 'military' ? 4 : 0) + Math.round((this.random() - 0.5) * 3);
    if (debt > 0.3) target += 3;
    if (e.stability < 40) target -= 3;
    if ((n.soc?.factions.business ?? 50) < 40) target -= 2; // business hates high taxes
    if (e.treasury > 0.3 * e.gdp) target -= 2;
    // keep the books near balance: spending is about 24% of GDP, plus the upkeep of laws
    const balanced = 24 * (n.pol?.laws.includes('austerity') ? 0.9 : 1) + (n.pol?.laws ?? []).length * 0.15;
    if (e.treasury < 0.1 * e.gdp) target = Math.max(target, Math.round(balanced + 2 + debt * 10));
    const step = Math.max(-2, Math.min(2, target - n.policy.tax));
    const tax = Math.min(LIMITS.taxMax, Math.max(LIMITS.taxMin, n.policy.tax + step));
    if (tax !== n.policy.tax) policy.tax = tax;

    const want = { ...BUDGETS[p] };
    if (focusNow === 'military') { want.military += 8; want.welfare -= 4; want.infrastructure -= 4; }
    want.military += 3 * players;
    if (e.stability < 45) { want.welfare += 10; want.military -= 5; want.infrastructure -= 5; }
    if (e.shortage > 0.05) { want.infrastructure += 8; want.research -= 4; want.military -= 4; }
    // the three pillars: spend on whichever group is turning against us
    const f = n.soc?.factions;
    if (f) {
      if (f.public < 45) { want.welfare += 6; want.research -= 3; want.military -= 3; }
      if (f.military < 45) { want.military += 6; want.welfare -= 3; want.research -= 3; }
      if (f.business < 45) { want.infrastructure += 4; want.welfare -= 2; want.military -= 2; }
    }
    const budget = normalizeBudget(want, e.budget);
    const orders: Order[] = [];
    if (Object.keys(policy).length) orders.push({ kind: 'policy', policy });
    if (BUDGET_KEYS.some((k) => Math.abs(budget[k] - e.budget[k]) >= BUDGET_STEP)) orders.push({ kind: 'budget', budget });
    return [...orders, ...this.militaryOrders(n)];
  }

  /** Recruiting, war and peace, and moving troops. Uses only what fog of war shows us. */
  private militaryOrders(n: NationState): Order[] {
    const w = this.world, m = w.military, me = n.id, p = n.personality;
    const orders: Order[] = [];
    const all = m.unitsOf(me);
    const units = all.filter((u) => domainOf(u.type) === 'land');
    const aggressive = p === 'expansionist' || p === 'opportunist';

    // keep an army sized to the budget
    const desired = Math.max(2, Math.min(60, Math.round(w.defenceIncome(n) / 3.5)));
    if (all.length + n.mil.queue.length < desired && n.mil.funds > 1 && n.mil.queue.length < 3 && w.manpower(n) > 20_000) {
      const r = this.random();
      const unit = this.pickRecruit(n, all, r);
      if (UNIT_SPECS[unit].cost <= n.mil.funds) orders.push({ kind: 'recruit', unit }); // paid from the defence funds, not the treasury
    }

    const enemies = m.enemiesOf(me);
    const control = w.controlOf(me);
    // answer proposals waiting for us (players' offers; other AIs get answers at once)
    for (const prop of w.diplomacy.incoming(me)) {
      orders.push({ kind: 'answer', from: prop.from, deal: prop.deal.kind, accept: this.answer(n, prop.from, prop.deal) });
    }
    for (const foe of enemies) {
      const days = this.warDays(me, foe);
      const gain = 1 - w.controlOf(foe), loss = 1 - control;
      if (w.diplomacy.pending(me, foe, 'peace')) continue;
      const score = w.warScore(me, foe);
      const treaty = score >= 15 && days > 20 ? this.buildTreaty(n, foe, score) : null;
      if (treaty) orders.push({ kind: 'propose', target: foe, deal: { kind: 'peace', terms: 'treaty', treaty } });
      else if ((loss >= gain && days > 30) || days > 150 || control < 0.7 || score < -40) {
        orders.push({ kind: 'peace', target: foe });
        if (score < -25 && !w.diplomacy.pending(me, foe, 'truce')) orders.push({ kind: 'propose', target: foe, deal: { kind: 'truce', days: 90 } });
      }
    }
    if (!enemies.length) orders.push(...this.diplomacyOrders(n));
    orders.push(...this.balanceOfPower(n, enemies, units.length));
    const mega = this.megaOrder(n, enemies.length > 0);
    if (mega) orders.push(mega);
    orders.push(...this.strategicOrders(n, enemies.length > 0));
    orders.push(...this.covertOrders(n, enemies));
    // keep the people on side: campaign at home when restless
    const fit = w.fit(n);
    const want = n.econ.stability < 45 || fit < -4 ? 'home' : 'off';
    if (n.soc && n.soc.propaganda.mode !== want && n.soc.propaganda.mode !== 'abroad') orders.push({ kind: 'propaganda', mode: want });
    const wantOpen = (n.personality === 'idealist' || n.personality === 'trader') ? n.econ.stability > 35 : n.econ.stability > 65 && n.personality !== 'expansionist';
    if ((n.policy.openBorders !== false) !== wantOpen) orders.push({ kind: 'borders', open: wantOpen });
    for (const foe of enemies) if (!w.diplomacy.embargoed(me, foe) && this.random() < 0.3) orders.push({ kind: 'embargo', target: foe, on: true });
    for (const e of w.diplomacy.embargoes) if (e.from === me && !enemies.includes(e.to) && this.random() < 0.1) orders.push({ kind: 'embargo', target: e.to, on: false });

    // rare wars of choice against clearly weaker neighbours (about one somewhere per game year)
    if (!enemies.length && aggressive && this.random() < (p === 'expansionist' ? 0.012 : 0.006)) {
      const targets = (w.defs.get(me)?.neighbours ?? [])
        .map((id) => w.nations.get(id))
        .filter((t): t is NationState => !!t && !t.annexedBy && !w.diplomacy.has('alliance', me, t.id))
        .filter((t) => !w.diplomacy.has('nap', me, t.id) || (p === 'expansionist' && this.random() < 0.2))
        .filter((t) => w.opinion(me, t.id).total < 10 || w.justified(me, t.id))
        .filter((t) => !w.publicView(t).nuclear || (n.mil.warheads ?? 0) > 0) // nuclear deterrence
        // count the target's allies too, if they border us or the target (others can hardly reach the front)
        .filter((t) => {
          const near = new Set([...(w.defs.get(me)?.neighbours ?? []), ...(w.defs.get(t.id)?.neighbours ?? [])]);
          const allies = w.diplomacy.partners('alliance', t.id).filter((id) => near.has(id));
          return [t.id, ...allies].reduce((s, id) => s + (w.publicView(w.nations.get(id)!).army ?? 0), 0) < units.length * 0.7;
        })
        .filter((t) => !(t.controller === 'human' && Date.now() - (t.claimedAt ?? 0) < 2 * 3_600_000));
      const goal: WarGoal = p === 'expansionist' ? (this.random() < 0.5 ? 'conquest' : 'subjugate') : this.random() < 0.5 ? 'reparations' : 'conquest';
      // the best target: weakly defended for its wealth, justified by a claim, and best of all the runaway leader
      const leader = w.frontrunner()?.id;
      const worth = (t: NationState) => (t.econ.gdp / (1 + (w.publicView(t).army ?? 0))) * (w.justified(me, t.id) ? 2 : 1) * (t.id === leader ? 2.5 : 1)
        * (m.enemiesOf(t.id).length ? 1.5 : 1) * (0.8 + 0.4 * this.random());
      const pick = targets.sort((a, b) => worth(b) - worth(a))[0];
      if (pick) orders.push({ kind: 'war', target: pick.id, goal });
    }
    if (!enemies.length) return orders;

    // at war: hold the front and strike where we are clearly stronger
    const seen = m.visibleProvinces(me);
    const enemyPower = new Map<number, number>();
    for (const u of m.units.values()) {
      if (enemies.includes(u.nation) && seen.has(u.province)) {
        enemyPower.set(u.province, (enemyPower.get(u.province) ?? 0) + (u.strength / 100) * UNIT_SPECS[u.type].defense);
      }
    }
    const isEnemyLand = (q: number) => enemies.includes(m.controller(q) ?? -1);
    const front: number[] = [];
    for (const prov of m.provinces.values()) {
      if (prov.kind === 'land' && m.controller(prov.id) === me && prov.adj.some(isEnemyLand)) front.push(prov.id);
    }
    if (!front.length) {
      // no land front: land on the weakest enemy coast if our fleet can cover the crossing
      orders.push(...this.amphibious(n, enemies, units, enemyPower));
      return orders;
    }
    // a big army on a stuck front, with the seas ours: open a second front by sea now and then
    if (units.filter((u) => u.next === undefined && !u.fighting).length >= 10 && this.random() < 0.08) {
      const landing = this.amphibious(n, enemies, units, enemyPower);
      if (landing.length) return [...orders, ...landing];
    }
    const stacks = new Map<number, number[]>();
    for (const u of units) {
      if (u.next !== undefined || u.fighting) continue;
      stacks.set(u.province, [...(stacks.get(u.province) ?? []), u.id]);
    }
    // a planned offensive: pick a valuable, weakly held target, mass on the border facing it, then strike
    const power = (ids: number[]) => ids.reduce((s, id) => { const u = m.units.get(id)!; return s + (u.strength / 100) * UNIT_SPECS[u.type].attack; }, 0);
    let plan = this.plans.get(me);
    if (plan && (!isEnemyLand(plan.target) || !front.includes(plan.staging) || w.market.day - plan.since > 60)) plan = undefined;
    if (!plan) {
      let best: { target: number; staging: number; score: number } | undefined;
      for (const f of front) {
        for (const q of m.provinces.get(f)!.adj) {
          const tp = m.provinces.get(q);
          if (!tp || tp.kind !== 'land' || !isEnemyLand(q)) continue;
          const capital = [...w.defs.values()].some((d) => d.capital === q) ? 2 : 1;
          const score = (tp.pop / 1e6 + 1) * capital / (1 + (enemyPower.get(q) ?? 0));
          if (!best || score > best.score) best = { target: q, staging: f, score };
        }
      }
      if (best) { plan = { target: best.target, staging: best.staging, since: w.market.day }; this.plans.set(me, plan); }
    }
    if (plan) {
      const atStaging = stacks.get(plan.staging) ?? [];
      const defence = enemyPower.get(plan.target) ?? 0;
      if (atStaging.length && power(atStaging) >= 1.6 * defence + 0.5) {
        orders.push({ kind: 'move', units: atStaging.length > 1 ? atStaging.slice(1) : atStaging, to: plan.target });
        this.plans.delete(me);
      } else {
        // gather: everything not guarding another front province heads for the staging area
        for (const [prov, ids] of stacks) {
          if (prov === plan.staging) continue;
          const spare = front.includes(prov) ? ids.slice(1) : ids;
          if (spare.length) orders.push({ kind: 'move', units: spare.slice(0, 12), to: plan.staging });
        }
      }
    }

    // air: fighters cover the front, strike wings back the main thrust (rebasing forward if out of range)
    const battle = [...m.battles].find((b) => front.includes(b) || isEnemyLand(b));
    const hot = battle ?? front[Math.floor(front.length / 2)];
    // generals for the biggest front stacks
    const free = w.maxGenerals(me) - units.filter((u) => u.general).length;
    if (free > 0 && n.mil.funds > 3) {
      const best = [...stacks].filter(([p]) => front.includes(p)).sort((a, b) => b[1].length - a[1].length)[0];
      const pick = best?.[1].map((id) => m.units.get(id)!).find((u) => !u.general);
      if (pick && !best![1].some((id) => m.units.get(id)?.general)) orders.push({ kind: 'general', unit: pick.id });
    }
    // a satellite to watch the enemy, and knock out theirs
    if (n.tech.done.includes('orbital_recon') && !(n.mil.satellites ?? 0) && n.mil.funds > 25) orders.push({ kind: 'satellite' });
    const watcher = enemies.find((e) => (w.publicView(w.nations.get(e)!).satellites ?? 0) > 0);
    if (watcher !== undefined && n.tech.done.includes('hypersonics') && n.mil.funds > 15) orders.push({ kind: 'asat', target: watcher });
    // missiles at the main enemy position
    if (n.tech.done.includes('hypersonics') && n.mil.funds > MISSILE_COST * 6 && isEnemyLand(hot)) orders.push({ kind: 'missile', province: hot });
    for (const wing of all.filter((u) => domainOf(u.type) === 'air' && u.next === undefined)) {
      // with no battle to support, strike wings bomb enemy industry in range
      if (STRIKERS.includes(wing.type) && (!battle || wing.type === 'bombers')) {
        const target = [...m.buildings.keys()].find((q) => isEnemyLand(q) && distanceKm(m.provinces.get(wing.province)!.label, m.provinces.get(q)!.label) <= m.rangeOf(wing));
        if (target !== undefined) { if (wing.mission?.target !== target) orders.push({ kind: 'mission', units: [wing.id], mission: { kind: 'bomb', target } }); continue; }
      }
      const kind = wing.type === 'fighters' ? 'patrol' : 'support';
      if (wing.mission?.target === hot && wing.mission.kind === kind) continue;
      const reach = distanceKm(m.provinces.get(wing.province)!.label, m.provinces.get(hot)!.label) <= UNIT_SPECS[wing.type].range!;
      if (reach) orders.push({ kind: 'mission', units: [wing.id], mission: { kind, target: hot } });
      else orders.push({ kind: 'move', units: [wing.id], to: front[0] }); // rebase toward the front
    }

    // navy: blockade the enemy coast unless their visible fleet is stronger than ours
    const fleet = all.filter((u) => domainOf(u.type) === 'sea' && u.next === undefined && !u.fighting);
    if (fleet.length) {
      const ours = fleet.reduce((s, u) => s + (u.strength / 100) * UNIT_SPECS[u.type].attack, 0);
      const theirs = [...m.units.values()].filter((u) => enemies.includes(u.nation) && domainOf(u.type) === 'sea' && seen.has(u.province))
        .reduce((s, u) => s + (u.strength / 100) * UNIT_SPECS[u.type].defense, 0);
      if (ours > theirs * 1.2) {
        const coast = [...m.provinces.values()].find((prov) => prov.kind === 'land' && enemies.includes(prov.owner ?? -1)
          && prov.adj.some((q) => m.provinces.get(q)?.kind === 'sea'));
        // raid their trade: a warship anywhere on a shipping lane cuts that deal, or blockade the coast
        const lane = w.lanes.find((l) => enemies.includes(l.a) || enemies.includes(l.b));
        const zone = lane && this.random() < 0.5 ? lane.path[Math.floor(lane.path.length / 2)] : coast?.adj.find((q) => m.provinces.get(q)?.kind === 'sea');
        if (zone !== undefined && !fleet.every((u) => u.province === zone)) orders.push({ kind: 'move', units: fleet.map((u) => u.id), to: zone });
      }
    }
    return orders;
  }

  private warDays(a: number, b: number) {
    const m = this.world.military;
    const war = m.wars.find((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a));
    return war ? this.world.market.day - war.since : 0;
  }

  /**
   * Whether this nation accepts a deal from another. Deterministic for the same
   * situation, so asking again does not reroll the answer.
   */
  answer(n: NationState, from: number, deal: Deal): boolean {
    const w = this.world, me = n.id, p = n.personality;
    const them = w.nations.get(from);
    if (!them || w.dealProblem(from, me, deal)) return false;
    const gap = n.soc && them.soc ? ideologyGap(n.soc.ideology, them.soc.ideology) : 0;
    const op = w.opinion(me, from).total;
    const friendly = (them.policy.focus === 'diplomacy' ? 0.2 : 0) + 0.15 - gap * 0.12 + op * 0.004; // like-minded, well-liked nations are trusted
    const dominant = w.powerOf(from) > 0.15 && w.powerOf(from) > w.powerOf(me) * 3 ? 0.35 : 0; // wary of a power that could swallow us
    if (deal.kind === 'gift') return true;
    // nobody wants to help the nation running away with the match: no new treaties with it, except peace
    const leader = w.frontrunner();
    if (leader?.id === from && !['truce', 'peace', 'nap'].includes(deal.kind) && !w.diplomacy.allied(me, from)) return false;
    if (deal.kind === 'truce') return w.warScore(me, from) <= 10 || this.warDays(me, from) > 120; // losing, or tired of it
    if (deal.kind === 'nap') return op >= -15 || w.powerOf(from) > w.powerOf(me) * 1.5;
    if (deal.kind === 'access') return op >= 25 && !w.military.enemiesOf(from).some((x) => w.diplomacy.has('trade', me, x));
    if (deal.kind === 'research') return op >= 5 && (them.tech.done.length >= n.tech.done.length * 0.5);
    if (deal.kind === 'guarantee') return op >= -25 && !(p === 'expansionist' && w.powerOf(me) > w.powerOf(from));
    if (deal.kind === 'sale') {
      const e = n.econ, g = deal.good;
      if (deal.sell) return op >= -40 && (e.short[g] > 0.005 || e.stock[g] < deal.amount * 2); // they sell to us: welcome if we are short
      return op >= -25 && e.short[g] < 0.005 && e.stock[g] > deal.amount * 2; // we sell: only what we can spare
    }
    if (deal.kind === 'contract') {
      const e = n.econ, g = deal.good, yearly = deal.amount;
      const surplus = e.trade[g]; // exported last year: what we can spare
      if (deal.sell) return op >= -30 && (e.short[g] > 0.01 || e.stock[g] < yearly * 0.2); // they sell to us: welcome if we need it
      return op >= -20 && (surplus > yearly * 0.8 || e.stock[g] > yearly); // we sell: only from what we can spare
    }
    if (deal.kind === 'demand') {
      // yield only to overwhelming power, with no strong friend to call on
      const mine = w.powerOf(me) + w.diplomacy.allies(me).reduce((t, x) => t + w.powerOf(x), 0) + w.diplomacy.guarantorsOf(me).reduce((t, x) => t + w.powerOf(x), 0);
      return w.powerOf(from) > mine * 4 && op > -60;
    }
    if (deal.kind === 'trade') return TRADE_WILL[p] + friendly - dominant >= 0.5;
    if (deal.kind === 'alliance' || deal.kind === 'bloc') {
      const m = w.military;
      const myEnemies = m.enemiesOf(me), theirEnemies = m.enemiesOf(from);
      const shared = myEnemies.some((e) => theirEnemies.includes(e)) ? 0.35 : 0;
      const trades = w.diplomacy.has('trade', me, from) ? 0.1 : 0;
      const strong = (w.publicView(them).army ?? 0) >= m.unitsOf(me).length * 0.5 ? 0.1 : 0;
      const neighbour = w.defs.get(me)?.neighbours.includes(from) ? 0.05 : 0;
      // balance of power: nations next to the strongest power band together
      const leader = [...w.nations.values()].reduce((a, b) => (w.powerOf(b.id) > w.powerOf(a.id) ? b : a)).id;
      const nearLeader = (x: number) => !!w.defs.get(leader)?.neighbours.includes(x);
      const balance = w.powerOf(leader) > 0.12 && leader !== from && leader !== me && nearLeader(me) && nearLeader(from) ? 0.3 : 0;
      return ALLY_WILL[p] + friendly + shared + trades + strong + neighbour + balance - dominant + (deal.kind === 'bloc' ? 0.1 : 0) >= 0.5;
    }
    // peace: weigh what each side holds of the other's people
    const days = this.warDays(me, from);
    if (deal.terms === 'treaty' && deal.treaty) {
      // pay what the war score says we owe, more as the war drags on or we collapse
      const cost = w.treatyCostFor(from, me, deal.treaty), score = w.warScore(from, me);
      return cost <= score + 5 + Math.max(0, days - 120) / 10 || (w.controlOf(me) < 0.35 && cost <= score + 40);
    }
    const loss = 1 - w.controlOf(me), gain = 1 - w.controlOf(from);
    if (deal.terms === 'white') return loss >= gain - 0.02 || days > 120 || (days > 40 && gain < 0.1);
    if (deal.terms === 'puppet') return w.controlOf(me) < 0.45 || (loss > gain + 0.25 && days > 60) || days > 300;
    return w.controlOf(me) < 0.6 || (loss > gain + 0.1 && days > 30) || days > 240;
  }

  /** Peace terms worth the war score: the war goal first, then the most populous land we hold, then reparations. */
  private buildTreaty(n: NationState, foe: number, score: number): PeaceTreaty | null {
    const w = this.world, m = w.military, me = n.id;
    const t: PeaceTreaty = { provinces: [], reparations: 0, demilitarize: false };
    const cost = () => w.treatyCostFor(me, foe, t);
    const goal = m.warBetween(me, foe)?.a === me ? m.warBetween(me, foe)?.goal : undefined;
    if (goal === 'subjugate') { t.puppet = true; if (cost() > score) t.puppet = false; }
    if (goal === 'regime' && w.nations.get(foe)?.gov.government !== n.gov.government) { t.regime = n.gov.government; if (cost() > score) t.regime = undefined; }
    if (goal === 'humiliate') { t.demilitarize = true; if (cost() > score) t.demilitarize = false; }
    if (!t.puppet) {
      const held = [...m.occupied].filter(([p, o]) => o === me && m.provinces.get(p)?.owner === foe && p !== w.defs.get(foe)?.capital).map(([p]) => p)
        .sort((a, b) => (m.provinces.get(b)?.pop ?? 0) - (m.provinces.get(a)?.pop ?? 0));
      for (const p of held) { t.provinces.push(p); if (cost() > score) { t.provinces.pop(); break; } }
    }
    while (t.reparations < MAX_REPARATIONS - 1e-9) { t.reparations = Math.round((t.reparations + 0.005) * 1000) / 1000; if (cost() > score) { t.reparations = Math.round((t.reparations - 0.005) * 1000) / 1000; break; } }
    return t.provinces.length || t.reparations > 0 || t.puppet || t.regime || t.demilitarize ? t : null;
  }

  /** Peacetime diplomacy: trade with neighbours, and an ally or two. */
  private diplomacyOrders(n: NationState): Order[] {
    const w = this.world, d = w.diplomacy, me = n.id, p = n.personality;
    const neighbours = w.defs.get(me)?.neighbours ?? [];
    const orders: Order[] = [];
    const tradeGoal = n.personality === 'trader' ? MAX_TRADE_DEALS : n.personality === 'expansionist' ? 1 : 3;
    if (d.partners('trade', me).length < tradeGoal && this.random() < 0.35) {
      const pick = neighbours.filter((x) => !d.has('trade', me, x) && !d.pending(me, x, 'trade') && !w.nations.get(x)?.annexedBy);
      if (pick.length) orders.push({ kind: 'propose', target: pick[Math.floor(this.random() * pick.length)], deal: { kind: 'trade' } });
    }
    const allyGoal = n.personality === 'turtle' || n.personality === 'idealist' ? 2 : 1;
    if (d.partners('alliance', me).length < Math.min(allyGoal, MAX_ALLIANCES) && this.random() < 0.04) {
      // friends of friends: trading partners first, then neighbours
      const pool = [...d.partners('trade', me), ...neighbours]
        .filter((x) => !d.has('alliance', me, x) && !d.pending(me, x, 'alliance') && !w.nations.get(x)?.annexedBy);
      if (pool.length) orders.push({ kind: 'propose', target: pool[Math.floor(this.random() * pool.length)], deal: { kind: 'alliance' } });
    }
    // non-aggression with neighbours we get along with, research with friends, guarantees for small friends
    if (this.random() < 0.03 && p !== 'expansionist') {
      const t = neighbours.find((x) => !d.has('nap', me, x) && !w.nations.get(x)?.annexedBy && w.opinion(me, x).total > -10 && !w.dealProblem(me, x, { kind: 'nap' }));
      if (t !== undefined) orders.push({ kind: 'propose', target: t, deal: { kind: 'nap' } });
    }
    if (this.random() < 0.02) {
      const t = d.partners('trade', me).find((x) => !d.has('research', me, x) && w.opinion(me, x).total > 10 && !w.dealProblem(me, x, { kind: 'research' }));
      if (t !== undefined) orders.push({ kind: 'propose', target: t, deal: { kind: 'research' } });
    }
    if (this.random() < 0.01 && (p === 'idealist' || p === 'turtle') && w.powerOf(me) > 0.03) {
      const t = neighbours.find((x) => w.powerOf(x) < w.powerOf(me) * 0.3 && w.opinion(me, x).total > 20 && !w.dealProblem(me, x, { kind: 'guarantee' }));
      if (t !== undefined) orders.push({ kind: 'propose', target: t, deal: { kind: 'guarantee' } });
    }
    // short of something: a contract with the trade partner (or neighbour) that makes most of it
    const short = COMMODITIES.find((c) => n.econ.short[c] > 0.05 || -n.econ.trade[c] > n.econ.capacity[c] * 0.4); // short, or living on imports
    if (short && this.random() < 0.05 && d.contractsOf(me).length < 3) {
      const pool = [...d.partners('trade', me), ...neighbours].filter((x) => !w.nations.get(x)?.annexedBy && !w.military.atWar(me, x));
      const seller = pool.sort((a, b) => (w.nations.get(b)!.econ.capacity[short] - w.nations.get(a)!.econ.capacity[short]))[0];
      const yearly = Math.round(n.econ.capacity[short] * 0.1 * 100) / 100 || 1;
      if (seller !== undefined) orders.push({ kind: 'propose', target: seller, deal: { kind: 'contract', good: short, amount: yearly, years: 2, sell: false } });
    }
    // envoys to sour neighbours, gifts from rich idealists and traders, demands and denunciations from expansionists
    if (n.policy.focus === 'diplomacy' && this.random() < 0.05) {
      const t = neighbours.find((x) => w.opinion(x, me).total < 0 && !(n.envoys ?? []).some((v) => v.target === x && v.until > w.market.day));
      if (t !== undefined) orders.push({ kind: 'envoy', target: t });
    }
    if ((p === 'idealist' || p === 'trader') && n.econ.treasury > n.econ.gdp * 0.1 && this.random() < 0.01) {
      const t = neighbours.find((x) => w.opinion(x, me).total < 10);
      if (t !== undefined) orders.push({ kind: 'propose', target: t, deal: { kind: 'gift', amount: Math.round(n.econ.gdp * 0.002 * 10) / 10 || 0.5 } });
    }
    if (p === 'expansionist' && this.random() < 0.02) {
      const t = neighbours.find((x) => w.powerOf(x) * 2.5 < w.powerOf(me) && !d.allied(me, x) && !(n.pol?.claims ?? []).includes(x));
      if (t !== undefined) {
        const prov = [...w.military.provinces.values()].find((q) => q.owner === t && q.kind === 'land' && q.adj.some((a) => w.military.provinces.get(a)?.owner === me) && !w.dealProblem(me, t, { kind: 'demand', province: q.id }));
        orders.push(prov ? { kind: 'propose', target: t, deal: { kind: 'demand', province: prov.id } } : { kind: 'denounce', target: t });
      }
    }
    return orders;
  }

  /** Pass a law this government likes, if it has the capital (and the votes). */
  /** What the advisers would do in the areas they may handle (single player). */
  adviserOrders(n: NationState, areas: Set<string>): Order[] {
    const all = this.think(n);
    const keep: Order[] = [];
    for (const o of all) {
      if (o.kind === 'budget' && areas.has('budget')) keep.push(o);
      else if (o.kind === 'policy' && areas.has('budget') && o.policy.tax !== undefined) keep.push({ kind: 'policy', policy: { tax: o.policy.tax } });
      else if (o.kind === 'build' && areas.has('build')) keep.push(o);
      else if (o.kind === 'recruit' && areas.has('recruit')) keep.push(o);
      else if (o.kind === 'propose' && areas.has('trade') && ['trade', 'nap', 'research', 'contract'].includes(o.deal.kind)) keep.push(o);
      else if ((o.kind === 'counter_intel' || o.kind === 'network') && areas.has('espionage')) keep.push(o);
    }
    if (areas.has('research')) {
      if (!n.tech.current) { const t = this.pickResearch(n); if (t) keep.push({ kind: 'research', tech: t }); }
      else if ((n.tech.queue ?? []).length < 2) {
        const taken = new Set<string>([n.tech.current, ...(n.tech.queue ?? []), ...n.tech.done]);
        const next = this.pickResearch(n, taken);
        if (next) keep.push({ kind: 'research_queue', tech: next });
      }
    }
    return keep;
  }

  pickLaw(n: NationState, actor: 'ai' | 'human' = 'ai') {
    const pol = n.pol;
    if (!pol) return;
    const want = LAW_TASTE[n.personality].filter((l) => !pol.laws.includes(l) && !(LAWS[l].excludes ?? []).some((x) => pol.laws.includes(x)));
    if (n.econ.shortage > 0.08 && !pol.laws.includes('rationing')) want.unshift('rationing');
    if (n.econ.treasury < -n.econ.gdp * 0.4 && !pol.laws.includes('austerity')) want.unshift('austerity');
    if (pol.laws.includes('austerity') && n.econ.treasury > 0) return this.world.submit(n.id, { kind: 'law', law: 'austerity', enact: false }, actor).ok ? 'repealed Austerity' : undefined;
    const law = want.find((l) => LAWS[l].cost <= pol.capital);
    if (law && pol.laws.length < 6 && this.world.submit(n.id, { kind: 'law', law, enact: true }, actor).ok) return `passed ${LAWS[law].name}`;
    return undefined;
  }

  private plans = new Map<number, { target: number; staging: number; since: number }>();

  /**
   * When one nation runs away with the match, the rest gang up: friendly nations ally against it, cut its
   * trade, and pile into a war it is already fighting if they border it and can field an army.
   */
  private balanceOfPower(n: NationState, enemies: number[], army: number): Order[] {
    const w = this.world, d = w.diplomacy, m = w.military, me = n.id, p = n.personality;
    const leader = w.frontrunner();
    if (!leader || leader.id === me || d.allied(me, leader.id) || d.blocOf(me)?.members.includes(leader.id)) return [];
    const orders: Order[] = [];
    const nearLeader = new Set(w.defs.get(leader.id)?.neighbours ?? []);
    // a coalition: allies among the other worried nations, neighbours of the leader first
    if (d.partners('alliance', me).length < MAX_ALLIANCES && this.random() < 0.06) {
      const pool = [...w.nations.values()].filter((x) => x.id !== me && x.id !== leader.id && !x.annexedBy && !d.has('alliance', me, x.id) && !d.pending(me, x.id, 'alliance')
        && !d.allied(x.id, leader.id) && !m.atWar(me, x.id) && w.opinion(me, x.id).total > -20)
        .sort((a, b) => (nearLeader.has(b.id) ? 1 : 0) - (nearLeader.has(a.id) ? 1 : 0) || w.powerOf(b.id) - w.powerOf(a.id));
      if (pool[0]) orders.push({ kind: 'propose', target: pool[0].id, deal: { kind: 'alliance' } });
    }
    // squeeze its economy (traders are slow to give up the business)
    if (!d.embargoed(me, leader.id) && this.random() < (p === 'trader' ? 0.01 : 0.03)) orders.push({ kind: 'embargo', target: leader.id, on: true });
    // pile in: it is already at war, we border it, and we can field a real army
    if (!enemies.includes(leader.id) && !enemies.length && nearLeader.has(me) && m.enemiesOf(leader.id).length && !d.has('nap', me, leader.id)
      && army >= (w.publicView(w.nations.get(leader.id)!).army ?? 0) * 0.35 && army >= 6 && this.random() < (p === 'turtle' ? 0.01 : 0.03)
      && !(w.publicView(w.nations.get(leader.id)!).nuclear && !(n.mil.warheads ?? 0))) {
      orders.push({ kind: 'war', target: leader.id, goal: 'reparations' });
    }
    return orders;
  }

  /** A great work, when the technology is there, the books are healthy and the country is at peace. */
  private megaOrder(n: NationState, atWar: boolean): Order | undefined {
    if (n.mega || atWar || n.econ.treasury < n.econ.gdp * 0.05 || this.random() > 0.2) return undefined;
    const have = new Set(n.tech.done), done = new Set(n.megaDone ?? []);
    const order: MegaId[] = ['starship', ...(PREFERRED_MEGA[n.personality] ?? []), ...MEGA_IDS];
    const id = order.find((x) => !done.has(x) && have.has(MEGAPROJECTS[x].needs) && MEGAPROJECTS[x].cost / MEGAPROJECTS[x].days * 365 < n.econ.gdp * 0.08);
    return id ? { kind: 'megaproject', id } : undefined;
  }

  /** Troops by sea, when the enemy cannot be reached by land. */
  private amphibious(n: NationState, enemies: number[], units: { id: number; province: number; next?: number; fighting?: boolean; strength: number; type: UnitType }[], enemyPower: Map<number, number>): Order[] {
    const w = this.world, m = w.military, me = n.id;
    if (this.random() > 0.3) return [];
    const seen = m.visibleProvinces(me);
    const fleet = m.unitsOf(me).filter((u) => domainOf(u.type) === 'sea').reduce((s, u) => s + UNIT_SPECS[u.type].attack * u.strength / 100, 0);
    const theirFleet = [...m.units.values()].filter((u) => enemies.includes(u.nation) && domainOf(u.type) === 'sea' && seen.has(u.province))
      .reduce((s, u) => s + UNIT_SPECS[u.type].defense * u.strength / 100, 0);
    if (fleet < theirFleet * 1.2 + 2) return [];
    // a beach worth taking: lightly held, with a port (supply), near our own coast
    const cap = m.provinces.get(w.defs.get(me)?.capital ?? -1)?.label ?? [0, 0];
    const coasts = [...m.provinces.values()].filter((p) => p.kind === 'land' && enemies.includes(m.controller(p.id) ?? -1) && p.adj.some((q) => m.provinces.get(q)?.kind === 'sea'));
    const value = (p: (typeof coasts)[number]) => (enemyPower.get(p.id) ?? 0) * 3 - (m.built(p.id, 'port') ? 6 : 0) - p.pop / 2e6 + distanceKm(cap as [number, number], p.label) / 800;
    const target = coasts.sort((a, b) => value(a) - value(b))[0];
    const idle = units.filter((u) => u.next === undefined && !u.fighting && m.provinces.get(u.province)?.kind === 'land');
    // marines first, then the rest: a solid landing force, but never the whole home army
    idle.sort((a, b) => (a.type === 'marines' ? 0 : 1) - (b.type === 'marines' ? 0 : 1));
    const force = idle.slice(0, Math.ceil(idle.length * 0.5)).map((u) => u.id);
    if (!target || force.length < 3) return [];
    // the fleet goes ahead to the zone off the beach: it shields the transports, covers the landing and supplies the troops ashore
    const zone = target.adj.find((q) => m.provinces.get(q)?.kind === 'sea');
    const ships = m.unitsOf(me).filter((u) => domainOf(u.type) === 'sea' && u.next === undefined && u.type !== 'submarines').map((u) => u.id);
    const orders: Order[] = [];
    if (zone !== undefined && ships.length) orders.push({ kind: 'move', units: ships.slice(0, Math.max(2, Math.ceil(ships.length * 0.7))), to: zone });
    orders.push({ kind: 'invade', units: force, to: target.id });
    return orders;
  }

  /**
   * Next technology among those whose prerequisites are in hand (known, or lined up when
   * given): cheapest first, weighed by this personality's favourite branches, so a warlike
   * nation reaches a little further along the land and air lines than the rest.
   */
  pickResearch(n: NationState, have: Set<string> = new Set(n.tech.done)): TechId | undefined {
    const order = RESEARCH_ORDER[n.personality];
    let best: TechId | undefined, score = Infinity;
    for (const t of TECHS) {
      if (have.has(t.id) || !ready(t, have)) continue;
      const s = TIER_COST[t.tier] * (1 + order.indexOf(t.branch) * 0.12) + (n.id * 7 + t.id.length * 13) % 50; // a little variety between nations
      if (s < score) { score = s; best = t.id; }
    }
    return best;
  }

  /** How this government votes in the world council (undefined: abstain). */
  vote(n: NationState, r: Resolution): boolean | undefined {
    const w = this.world, d = w.diplomacy, m = w.military, me = n.id;
    if (r.target === me || r.target2 === me) return false;
    const friend = (x: number) => d.allied(me, x) || d.has('trade', me, x);
    if (r.kind === 'ceasefire') {
      if (m.atWar(me, r.target) || (r.target2 !== undefined && m.atWar(me, r.target2))) return false;
      return n.personality === 'expansionist' ? undefined : true;
    }
    if (friend(r.target)) return false;
    if (m.atWar(me, r.target) || d.allied(me, r.by)) return true;
    // aggressors draw condemnation: nations that started a war now under way
    const aggressor = m.wars.some((x) => x.a === r.target);
    if (aggressor) return n.personality !== 'expansionist';
    return n.personality === 'idealist' ? false : undefined;
  }

  /** Blocs, council motions and spies. */
  private covertOrders(n: NationState, enemies: number[]): Order[] {
    const w = this.world, d = w.diplomacy, me = n.id, orders: Order[] = [];
    const bloc = d.blocOf(me);
    // big, outward-looking powers found blocs and invite their friends
    if (!bloc && (n.personality === 'expansionist' || n.personality === 'turtle') && n.econ.gdp > 1500 && this.random() < 0.01) {
      orders.push({ kind: 'bloc_create', name: `${w.defs.get(me)!.short} ${['Pact', 'Union', 'Accord', 'League', 'Compact'][me % 5]}` });
    } else if (bloc?.leader === me && bloc.members.length < MAX_BLOC && this.random() < 0.08) {
      const pick = d.allies(me).concat(d.partners('trade', me)).find((x) => !d.blocOf(x) && !d.pending(me, x, 'bloc'));
      if (pick !== undefined) orders.push({ kind: 'propose', target: pick, deal: { kind: 'bloc' } });
    }
    // sanction a dominant power that keeps expanding
    if (this.random() < 0.02) {
      const leader = [...w.nations.values()].reduce((a, b) => (w.powerOf(b.id) > w.powerOf(a.id) ? b : a));
      if (leader.id !== me && w.powerOf(leader.id) > 0.15 && w.military.enemiesOf(leader.id).length && !d.allied(me, leader.id)) {
        orders.push({ kind: 'resolution', resolution: 'sanction', target: leader.id });
      }
    }
    // condemn those who attacked our friends
    if (this.random() < 0.03) {
      const villain = w.military.wars.find((x) => d.allied(me, x.b) && !d.allied(me, x.a))?.a;
      if (villain !== undefined) orders.push({ kind: 'resolution', resolution: this.random() < 0.5 ? 'condemn' : 'sanction', target: villain });
    }
    // agent networks: in the enemy, or in a rival ahead of us; counter-intelligence by character
    const spy = n.spy ?? { nets: {}, building: [], counter: 0 };
    const wantCounter = n.personality === 'turtle' ? 2 : n.personality === 'idealist' ? 0 : 1;
    if (spy.counter !== wantCounter && this.random() < 0.05) orders.push({ kind: 'counter_intel', level: wantCounter });
    const rival = enemies[0] ?? (w.defs.get(me)?.neighbours ?? []).filter((x) => !w.nations.get(x)?.annexedBy).sort((a, b) => w.opinion(me, a).total - w.opinion(me, b).total)[0];
    if (rival !== undefined && !spy.building.includes(rival) && spy.building.length < 2 && (spy.nets[rival] ?? 0) < 60 && n.mil.funds > 3 && this.random() < 0.05) orders.push({ kind: 'network', target: rival, build: true });
    for (const t of spy.building) if ((spy.nets[t] ?? 0) >= 60 || (t !== rival && this.random() < 0.02)) orders.push({ kind: 'network', target: t, build: false });
    // spies: scout and sabotage enemies; steal from the advanced in peacetime
    if (n.mil.funds > SPY_COST * 4 && (n.spyOps?.length ?? 0) < 2) {
      const r = this.random();
      const can = (t: number, m: SpyMission) => (spy.nets[t] ?? 0) >= SPY_MISSIONS[m].need;
      if (enemies.length && r < 0.3) {
        const mission: SpyMission = r < 0.15 || !can(enemies[0], 'sabotage') ? 'recon' : 'sabotage';
        if (can(enemies[0], mission)) orders.push({ kind: 'spy', target: enemies[0], mission });
      } else if (!enemies.length && r < 0.04) {
        const ahead = [...w.nations.values()].filter((x) => !x.annexedBy && x.id !== me && (w.publicView(x).techs ?? 0) > n.tech.done.length && can(x.id, 'steal'));
        if (ahead.length) orders.push({ kind: 'spy', target: ahead[Math.floor(this.random() * ahead.length)].id, mission: 'steal' });
      }
    }
    return orders;
  }

  /** Construction and the nuclear question. */
  private strategicOrders(n: NationState, atWar: boolean): Order[] {
    const w = this.world, m = w.military, me = n.id, orders: Order[] = [];
    if (n.tech.done.includes('nuclear') && (n.personality === 'expansionist' || n.personality === 'turtle')
      && (n.mil.warheads ?? 0) < 2 && n.mil.funds > WARHEAD_COST * 1.5) orders.push({ kind: 'warhead' });
    // power first: build a station when blackouts loom
    const energy = w.energyStats(n);
    if (energy.supply < energy.demand * 1.03 && n.econ.treasury > -n.econ.gdp * 0.2) {
      const home = [...w.military.provinces.values()].find((p) => p.kind === 'land' && p.owner === me && w.military.controller(p.id) === me
        && !(['coal_plant', 'gas_plant', 'nuclear_plant', 'renewables'] as BuildingType[]).every((t) => w.military.buildings.get(p.id)?.some((b) => b.type === t)));
      if (home) {
        const has = (t: BuildingType) => !!w.military.buildings.get(home.id)?.some((b) => b.type === t);
        const cap = n.econ.capacity;
        const prefer: BuildingType[] = n.econ.gdp > 2000 ? ['nuclear_plant'] : [];
        prefer.push(cap.coal >= cap.gas ? 'coal_plant' : 'gas_plant', cap.coal >= cap.gas ? 'gas_plant' : 'coal_plant', 'renewables', 'nuclear_plant');
        const pick = prefer.find((t) => !has(t));
        if (pick) { orders.push({ kind: 'build', province: home.id, building: pick }); return orders; }
      }
    }
    if (n.econ.treasury < n.econ.gdp * 0.04) return orders; // keep a reserve before building
    const own = [...m.provinces.values()].filter((p) => p.kind === 'land' && p.owner === me && m.controller(p.id) === me);
    if (!own.length) return orders;
    // now and then a road: the capital joined to its largest cities, one project at a time
    if (!atWar && this.random() < 0.12) { const road = this.roadOrder(n, own); if (road) { orders.push(road); return orders; } }
    if (this.random() > 0.3) return orders;
    // a building programme that grows with the economy (and so develops the land), not without limit
    const count = own.reduce((s, p) => s + (m.buildings.get(p.id)?.length ?? 0), 0);
    if (count >= 6 + Math.floor(Math.sqrt(n.econ.gdp / 8))) return orders;
    if (own.filter((p) => m.buildings.get(p.id)?.some((b) => b.progress < 1)).length >= 3) return orders; // three sites at once at most
    const has = (p: number, t: BuildingType) => !!m.buildings.get(p)?.some((b) => b.type === t);
    const cap = w.defs.get(me)!.capital;
    const border = own.filter((p) => p.adj.some((q) => m.provinces.get(q)?.kind === 'land' && m.provinces.get(q)!.owner !== me));
    const coastal = own.filter((p) => p.adj.some((q) => m.provinces.get(q)?.kind === 'sea'));
    const r = this.random();
    let pick: [number, BuildingType] | undefined;
    // a canal where foreign trade already crosses our land by caravan: ships would come through, and pay us tolls
    if (!atWar && n.econ.treasury > BUILDINGS.canal.cost * 1.5 && this.random() < (n.personality === 'trader' ? 0.5 : 0.25)) {
      const crossing = new Map<number, number>();
      for (const l of w.lanes) for (const p of l.caravan ?? []) if (m.provinces.get(p)?.owner === me) crossing.set(p, (crossing.get(p) ?? 0) + 1);
      const best = [...crossing.entries()].filter(([p, k]) => k >= 2 && !has(p, 'canal') && canalSite(m.provinces.get(p)!, (q) => m.provinces.get(q))).sort((a, b) => b[1] - a[1])[0];
      if (best) pick = [best[0], 'canal'];
    }
    if (!pick && (atWar || (r < 0.3 && n.personality !== 'trader'))) {
      const p = border.sort((a, b) => b.pop - a.pop).find((x) => !has(x.id, 'fort'));
      if (p) pick = [p.id, 'fort'];
    }
    // the goods we import most (or are short of): a farm, camp, field or mine where the land is richest in it
    if (!pick && r < 0.75) {
      const e = n.econ;
      const need = (Object.keys(PRODUCER) as Commodity[])
        .map((c) => ({ c, gap: (e.short[c] > 0.005 ? 1e6 : 0) + Math.max(0, -e.trade[c]) * w.market.prices[c] }))
        .filter((x) => x.gap > 0).sort((a, b) => b.gap - a.gap)[0];
      const t = need ? PRODUCER[need.c] : undefined;
      if (t) {
        const res = BUILDINGS[t].needs!;
        const p = own.filter((x) => (x.res?.[res] ?? 0) >= MIN_RESOURCE && !has(x.id, t)).sort((a, b) => (b.res?.[res] ?? 0) - (a.res?.[res] ?? 0))[0];
        if (p) pick = [p.id, t];
      }
    }
    if (!pick && r < 0.45 && !has(cap, 'air_defense') && own.some((p) => p.id === cap)) pick = [cap, 'air_defense'];
    if (!pick && r < 0.55 && coastal.length) { const p = coastal.find((x) => !has(x.id, 'port')); if (p) pick = [p.id, 'port']; }
    if (!pick && r < 0.65) { const p = own.filter((x) => (x.res?.ore ?? 0) >= MIN_RESOURCE).sort((a, b) => (b.res?.ore ?? 0) - (a.res?.ore ?? 0)).find((x) => !has(x.id, 'mine')); if (p) pick = [p.id, 'mine']; }
    if (!pick) { const p = own.sort((a, b) => b.pop - a.pop).find((x) => !has(x.id, 'factory')); if (p) pick = [p.id, 'factory']; }
    if (!pick) { const p = own.sort((a, b) => b.pop - a.pop).find((x) => !has(x.id, 'renewables')); if (p) pick = [p.id, 'renewables']; }
    if (pick && BUILDINGS[pick[1]]) orders.push({ kind: 'build', province: pick[0], building: pick[1] });
    return orders;
  }

  /**
   * A road to build: from the largest of our cities not yet joined to the capital by road
   * (finished or under way), along our own land to the nearest place already joined.
   */
  private roadOrder(n: NationState, own: { id: number; pop: number; adj: number[]; city?: boolean }[]): Order | undefined {
    const m = this.world.military, me = n.id;
    if (m.roads.some((r) => r.owner === me && r.progress < 1)) return; // one road at a time
    if (m.roads.filter((r) => r.owner === me).length >= 4 + Math.floor(own.length / 25)) return; // enough for a country this size
    const cap = this.world.defs.get(me)!.capital;
    const mine = new Set(own.map((p) => p.id));
    if (!mine.has(cap)) return;
    // what the capital reaches by road already
    const legs = new Map<number, number[]>();
    for (const r of m.roads) if (r.owner === me) for (let i = 1; i < r.path.length; i++) {
      const [a, b] = [r.path[i - 1], r.path[i]];
      legs.set(a, [...(legs.get(a) ?? []), b]); legs.set(b, [...(legs.get(b) ?? []), a]);
    }
    const joined = new Set([cap]), stack = [cap];
    while (stack.length) { const q = stack.pop()!; for (const x of legs.get(q) ?? []) if (!joined.has(x)) { joined.add(x); stack.push(x); } }
    const target = own.filter((p) => !joined.has(p.id) && (p.city || p.pop > 2e6)).sort((a, b) => b.pop - a.pop)[0];
    if (!target) return;
    // shortest way over our own land to anywhere joined
    const prev = new Map<number, number>([[target.id, -1]]), queue = [target.id];
    let end: number | undefined;
    while (queue.length && end === undefined) {
      const q = queue.shift()!;
      for (const x of m.provinces.get(q)?.adj ?? []) {
        if (prev.has(x) || !mine.has(x)) continue;
        prev.set(x, q);
        if (joined.has(x)) { end = x; break; }
        queue.push(x);
      }
    }
    if (end === undefined) return;
    const path: number[] = [];
    for (let q: number = end; q !== -1; q = prev.get(q)!) path.push(q);
    if (path.length < 2 || path.length - 1 > ROAD.maxLegs) return;
    if (n.econ.treasury < roadCost(path.length - 1) + n.econ.gdp * 0.02) return;
    const pts = path.map((q) => this.world.roadAnchor(q)).filter((x): x is [number, number] => !!x);
    return { kind: 'road', path, pts };
  }

  /** What to build next: mostly land, a quarter air, some ships if we have a coast. */
  private pickRecruit(n: NationState, all: { type: UnitType }[], r: number): UnitType {
    const count = (d: string) => all.filter((u) => domainOf(u.type) === d).length;
    const coastal = this.world.homeFor(n.id, 'destroyers') !== undefined;
    const aggressive = n.personality === 'expansionist' || n.personality === 'opportunist';
    if (count('air') < all.length * 0.25) {
      if (n.tech.done.includes('drones') && r < 0.3) return 'drones';
      if (n.tech.done.includes('stealth') && r > 0.9 && n.mil.funds > 30) return 'bombers';
      return r < 0.5 ? 'fighters' : 'strike';
    }
    if (coastal && r < 0.06) return 'marines';
    if (r > 0.96) return 'special_forces';
    if (coastal && count('sea') < all.length * 0.15) return r < 0.6 ? 'destroyers' : r < 0.9 ? 'submarines' : 'carrier';
    return r < (aggressive ? 0.2 : 0.1) ? 'armored' : r < (aggressive ? 0.45 : 0.3) ? 'mechanized' : 'infantry';
  }
}

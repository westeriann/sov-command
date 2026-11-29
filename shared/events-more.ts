// More events, written as data: when each can happen and what each answer does.
// The server applies an answer's effects generically (World.applyFx); the
// effect lines a player reads are generated from the same numbers (fxLines), so
// they always agree. Most answers trade one of the three pillars (Business,
// People, Military) against another, or against money and stability; some lead
// to a follow-up event weeks later, depending on the answer.

/** When an event can come up. 'chain': only as the follow-up of an earlier answer. */
export type EventCond =
  | 'any' | 'war' | 'peace' | 'debt' | 'rich' | 'poor' | 'blackout' | 'growing' | 'slumping' | 'coastal'
  | 'democracy' | 'autocracy' | 'junta' | 'election' | 'shortage' | 'lowPublic' | 'lowBusiness' | 'lowMilitary'
  | 'highTax' | 'unstable' | 'stable' | 'trade' | 'nuclear' | 'space' | 'research' | 'big' | 'losing' | 'winning' | 'chain';

export interface Fx {
  /** Share of GDP into (+) or out of (−) the treasury, once. */
  treasury?: number;
  /** GDP changes by this share, once. */
  gdp?: number;
  stability?: number;
  /** Political capital. */
  capital?: number;
  /** Parliament (or council) support. */
  support?: number;
  /** Research points, once. */
  research?: number;
  /** Population changes by this share, once. */
  pop?: number;
  /** A lasting effect for some days: growth (a share a year), stability, research and build speed (shares). */
  mod?: { days: number; growth?: number; stability?: number; research?: number; build?: number; landAttack?: number };
  /** Pillars: Business, People, Military. */
  pillars?: Partial<Record<'business' | 'public' | 'military', number>>;
  /** What neighbours think of us. */
  neighbours?: number;
  /** A follow-up event after so many days (with this chance, default certain). */
  chain?: { key: string; days: number; chance?: number };
  /** A gamble: with this chance, these further effects also happen. */
  risk?: { chance: number; fx: Omit<Fx, 'risk' | 'chain'>; text: string };
}

export interface DataOption { text: string; fx: Fx; note?: string }
export interface DataEvent { title: string; text: string; when: EventCond[]; weight?: number; options: DataOption[] }

const pct = (x: number, d = 1) => `${(Math.abs(x) * 100).toFixed(d).replace(/\.0$/, '')}%`;
const sgn = (x: number) => (x > 0 ? '+' : '−');

/** An answer's effects in words, good in green and bad in red. */
export function fxLines(fx: Fx): [string, 'good' | 'bad' | 'info'][] {
  const out: [string, 'good' | 'bad' | 'info'][] = [];
  const gb = (v: number): 'good' | 'bad' => (v > 0 ? 'good' : 'bad');
  if (fx.treasury) out.push([fx.treasury > 0 ? `+${pct(fx.treasury)} of GDP to the treasury` : `−${pct(fx.treasury)} of GDP from the treasury`, gb(fx.treasury)]);
  if (fx.gdp) out.push([`${sgn(fx.gdp)}${pct(fx.gdp)} GDP at once`, gb(fx.gdp)]);
  if (fx.stability) out.push([`${sgn(fx.stability)}${Math.abs(fx.stability)} stability`, gb(fx.stability)]);
  if (fx.capital) out.push([`${sgn(fx.capital)}${Math.abs(fx.capital)} political capital`, gb(fx.capital)]);
  if (fx.support) out.push([`${sgn(fx.support)}${Math.abs(fx.support)} parliament support`, gb(fx.support)]);
  if (fx.research) out.push([`${sgn(fx.research)}${Math.abs(fx.research)} research points`, gb(fx.research)]);
  if (fx.pop) out.push([`${sgn(fx.pop)}${pct(fx.pop, 2)} population`, fx.pop > 0 ? 'info' : 'bad']);
  if (fx.mod) {
    const m = fx.mod, span = m.days >= 360 ? `${Math.round(m.days / 365)} year${m.days >= 700 ? 's' : ''}` : `${m.days} days`;
    if (m.growth) out.push([`${sgn(m.growth)}${pct(m.growth, 2)} growth for ${span}`, gb(m.growth)]);
    if (m.stability) out.push([`${sgn(m.stability)}${Math.abs(m.stability)} stability for ${span}`, gb(m.stability)]);
    if (m.research) out.push([`${sgn(m.research)}${pct(m.research, 0)} research for ${span}`, gb(m.research)]);
    if (m.build) out.push([`${sgn(m.build)}${pct(m.build, 0)} construction speed for ${span}`, gb(m.build)]);
    if (m.landAttack) out.push([`land forces ${sgn(m.landAttack)}${pct(m.landAttack, 0)} in attack for ${span}`, gb(m.landAttack)]);
  }
  if (fx.neighbours) out.push([fx.neighbours > 0 ? 'our neighbours think better of us' : 'our neighbours think less of us', gb(fx.neighbours)]);
  const NAME = { business: 'Business', public: 'People', military: 'Military' } as const;
  for (const [k, v] of Object.entries(fx.pillars ?? {})) out.push([`${NAME[k as keyof typeof NAME]} ${sgn(v!)}${Math.abs(v!)}`, gb(v!)]);
  if (fx.risk) out.push([`${Math.round(fx.risk.chance * 100)}% risk: ${fx.risk.text}`, 'bad']);
  if (fx.chain) out.push([fx.chain.chance && fx.chain.chance < 1 ? 'this may come back to us' : 'there will be more to this', 'info']);
  return out;
}

export const MORE_EVENTS: Record<string, DataEvent> = {
  // ---- the economy -------------------------------------------------------------
  housing_bubble: {
    title: 'Housing bubble', text: 'House prices have doubled in five years. Banks lend freely and young families are priced out.', when: ['growing', 'rich'],
    options: [
      { text: 'Cool the market', fx: { mod: { days: 365, growth: -0.004 }, pillars: { public: 6, business: -6 } } },
      { text: 'Let it run', fx: { gdp: 0.004, pillars: { business: 5, public: -4 }, chain: { key: 'housing_crash', days: 240, chance: 0.6 } } },
    ],
  },
  housing_crash: {
    title: 'The housing market crashes', text: 'The bubble has burst. Banks are sitting on bad loans and families on houses worth half what they paid.', when: ['chain'],
    options: [
      { text: 'Bail out the banks', fx: { treasury: -0.012, pillars: { business: 8, public: -10 } } },
      { text: 'Help the homeowners', fx: { treasury: -0.008, pillars: { public: 8, business: -6 } } },
      { text: 'Let them fail', fx: { gdp: -0.012, stability: -5, pillars: { business: -10, public: -4 } } },
    ],
  },
  bank_run: {
    title: 'Run on a major bank', text: 'Depositors are queuing round the block to pull their savings from one of the country\'s largest banks.', when: ['debt', 'slumping', 'unstable'],
    options: [
      { text: 'Guarantee every deposit', fx: { treasury: -0.008, stability: 3, pillars: { business: 4, public: 3 } } },
      { text: 'Nationalise the bank', fx: { treasury: -0.004, pillars: { business: -10, public: 5 } } },
      { text: 'Close it and wait', fx: { gdp: -0.008, stability: -6, pillars: { public: -8 } } },
    ],
  },
  tech_hub: {
    title: 'A new technology hub', text: 'Start-ups are clustering round our universities. Investors want tax breaks to make it permanent.', when: ['research', 'stable'],
    options: [
      { text: 'Give them the breaks', fx: { treasury: -0.002, mod: { days: 730, research: 0.08, growth: 0.002 }, pillars: { business: 6 }, chain: { key: 'tech_bubble', days: 400, chance: 0.4 } } },
      { text: 'Fund the universities instead', fx: { treasury: -0.003, mod: { days: 730, research: 0.12 }, pillars: { public: 3, business: -2 } } },
      { text: 'Leave it to the market', fx: { mod: { days: 365, research: 0.03 } } },
    ],
  },
  tech_bubble: {
    title: 'The tech bubble bursts', text: 'Half the start-ups we nurtured have folded overnight; their investors want help.', when: ['chain'],
    options: [
      { text: 'Rescue the best of them', fx: { treasury: -0.004, pillars: { business: 4, public: -3 } } },
      { text: 'Let them go', fx: { gdp: -0.005, pillars: { business: -6 } } },
    ],
  },
  inflation: {
    title: 'Inflation is running hot', text: 'Prices rose by a tenth last year. Wages are not keeping up and savers are angry.', when: ['growing', 'debt'],
    options: [
      { text: 'Raise interest rates', fx: { mod: { days: 365, growth: -0.006 }, stability: 2, pillars: { business: -6, public: 3 } } },
      { text: 'Price controls on essentials', fx: { pillars: { public: 6, business: -8 }, mod: { days: 365, growth: -0.002 } } },
      { text: 'Ride it out', fx: { stability: -4, pillars: { public: -6 } } },
    ],
  },
  recession: {
    title: 'Recession', text: 'The economy has shrunk two quarters running. Factories are laying people off.', when: ['slumping'], weight: 2,
    options: [
      { text: 'A stimulus package', fx: { treasury: -0.01, mod: { days: 365, growth: 0.008 }, pillars: { public: 4, business: 4 } } },
      { text: 'Cut spending and wait', fx: { treasury: 0.004, stability: -4, pillars: { public: -8, business: 3 } } },
      { text: 'Public works programme', fx: { treasury: -0.008, mod: { days: 365, growth: 0.004, build: 0.15 }, pillars: { public: 6 } } },
    ],
  },
  stock_rally: {
    title: 'Record highs on the stock exchange', text: 'Shares are at an all-time high. The treasury could sell its stakes in state companies at a premium.', when: ['growing', 'stable'],
    options: [
      { text: 'Sell the stakes', fx: { treasury: 0.008, pillars: { business: 6, public: -3 } } },
      { text: 'Keep them for the nation', fx: { pillars: { public: 3 }, mod: { days: 365, growth: 0.001 } } },
    ],
  },
  tax_evasion: {
    title: 'Tax evasion exposed', text: 'Leaked papers show the wealthy hiding fortunes abroad while ordinary people pay in full.', when: ['highTax', 'any'],
    options: [
      { text: 'Chase every cent', fx: { treasury: 0.004, pillars: { public: 8, business: -8 } } },
      { text: 'An amnesty if they pay up', fx: { treasury: 0.002, pillars: { business: 3, public: -3 } } },
      { text: 'Quietly drop it', fx: { pillars: { public: -8, business: 4 }, stability: -2 } },
    ],
  },
  monopoly: {
    title: 'A giant swallows its rivals', text: 'Our biggest company wants to buy its two main competitors. Consumers fear higher prices.', when: ['big', 'rich'],
    options: [
      { text: 'Block the merger', fx: { pillars: { business: -8, public: 5 } } },
      { text: 'Approve it', fx: { gdp: 0.003, pillars: { business: 8, public: -5 } } },
      { text: 'Approve, with conditions', fx: { capital: -10, pillars: { business: 3, public: 2 } } },
    ],
  },
  sovereign_debt: {
    title: 'Bond markets lose faith', text: 'Investors are demanding ever higher interest on our debt. Ratings agencies are circling.', when: ['debt'], weight: 2,
    options: [
      { text: 'Austerity budget', fx: { treasury: 0.012, stability: -6, pillars: { public: -10, business: 6 } } },
      { text: 'Raise taxes on the rich', fx: { treasury: 0.008, pillars: { business: -10, public: 4 } } },
      { text: 'Print money', fx: { treasury: 0.006, mod: { days: 365, growth: -0.004 }, stability: -3, pillars: { business: -5 } } },
    ],
  },
  dock_strike: {
    title: 'Dockworkers walk out', text: 'The ports have stopped. Exporters are counting their losses by the hour.', when: ['coastal', 'trade'],
    options: [
      { text: 'Pay what they ask', fx: { treasury: -0.002, pillars: { public: 5, business: -4 } } },
      { text: 'Send in the army to unload ships', fx: { pillars: { military: 4, public: -8 }, stability: -2 } },
      { text: 'Wait them out', fx: { mod: { days: 90, growth: -0.01 }, pillars: { business: -6 } } },
    ],
  },
  // ---- power, food and land ----------------------------------------------------
  grid_failure: {
    title: 'The grid fails', text: 'A cascade of failures has left whole cities without power for days.', when: ['blackout'], weight: 3,
    options: [
      { text: 'Emergency generators, any price', fx: { treasury: -0.005, stability: 3, pillars: { public: 4 } } },
      { text: 'Ration power to industry first', fx: { pillars: { business: 5, public: -8 } } },
      { text: 'Ration power to homes first', fx: { mod: { days: 120, growth: -0.008 }, pillars: { public: 5, business: -6 } } },
    ],
  },
  bumper_harvest: {
    title: 'A bumper harvest', text: 'The granaries are overflowing. Farmers fear prices will collapse.', when: ['peace', 'stable'],
    options: [
      { text: 'Buy the surplus for the state', fx: { treasury: -0.002, pillars: { public: 5 } } },
      { text: 'Export it', fx: { treasury: 0.002, pillars: { business: 4 } } },
    ],
  },
  locusts: {
    title: 'Locust swarms', text: 'Swarms are stripping the fields bare in the farming provinces.', when: ['poor', 'shortage'],
    options: [
      { text: 'Spray from the air', fx: { treasury: -0.003, pillars: { public: 3 } } },
      { text: 'Import food', fx: { treasury: -0.004, stability: 2 } },
      { text: 'The farmers must cope', fx: { stability: -5, pop: -0.001, pillars: { public: -8 } } },
    ],
  },
  dam_project: {
    title: 'The great dam', text: 'Engineers propose a vast dam: power and water for millions, but whole valleys flooded.', when: ['growing', 'poor'],
    options: [
      { text: 'Build it', fx: { treasury: -0.01, mod: { days: 1095, growth: 0.004 }, pillars: { business: 6, public: -4 } } },
      { text: 'A smaller dam', fx: { treasury: -0.004, mod: { days: 730, growth: 0.002 } } },
      { text: 'Protect the valleys', fx: { pillars: { public: 4, business: -3 } } },
    ],
  },
  mining_disaster: {
    title: 'Mining disaster', text: 'A collapse has trapped hundreds of miners underground.', when: ['any'],
    options: [
      { text: 'Every resource to the rescue', fx: { treasury: -0.002, pillars: { public: 6 }, stability: 2 } },
      { text: 'Blame the company', fx: { pillars: { public: 4, business: -6 }, chain: { key: 'mining_inquiry', days: 60 } } },
    ],
  },
  mining_inquiry: {
    title: 'The mining inquiry reports', text: 'The inquiry found safety rules ignored for years, by the company and by our own inspectors.', when: ['chain'],
    options: [
      { text: 'Strict new safety laws', fx: { mod: { days: 365, growth: -0.002 }, pillars: { public: 6, business: -5 } } },
      { text: 'Fine the company and move on', fx: { treasury: 0.002, pillars: { public: -2 } } },
    ],
  },
  wildfires: {
    title: 'Wildfires', text: 'Fires are burning out of control across the forests, towns in their path.', when: ['any'],
    options: [
      { text: 'Send the army to fight them', fx: { pillars: { military: 4, public: 5 }, mod: { days: 60, landAttack: -0.05 } } },
      { text: 'Fund the fire services', fx: { treasury: -0.003, pillars: { public: 3 } } },
      { text: 'Let them burn out', fx: { gdp: -0.003, stability: -4, pillars: { public: -6 } } },
    ],
  },
  earthquake: {
    title: 'Earthquake', text: 'A powerful earthquake has levelled neighbourhoods in one of our cities.', when: ['any'], weight: 0.6,
    options: [
      { text: 'Rebuild better than before', fx: { treasury: -0.01, mod: { days: 365, growth: 0.002 }, pillars: { public: 6 } } },
      { text: 'Accept foreign aid', fx: { treasury: -0.003, neighbours: 5, pillars: { military: -3 } } },
      { text: 'Rebuild on a budget', fx: { treasury: -0.004, stability: -3, pillars: { public: -5 } } },
    ],
  },
  pandemic_scare: {
    title: 'A new disease', text: 'Doctors report clusters of a dangerous new illness in two cities.', when: ['any'], weight: 0.6,
    options: [
      { text: 'Lock the cities down', fx: { mod: { days: 90, growth: -0.015 }, pillars: { business: -8, public: -2 } } },
      { text: 'Test and trace', fx: { treasury: -0.004, pillars: { public: 3 } } },
      { text: 'Keep calm and carry on', fx: { pillars: { business: 5 }, chain: { key: 'pandemic_wave', days: 45, chance: 0.6 } } },
    ],
  },
  pandemic_wave: {
    title: 'The disease spreads', text: 'The illness has spread across the country. Hospitals are overflowing.', when: ['chain'],
    options: [
      { text: 'A national lockdown', fx: { mod: { days: 120, growth: -0.03 }, pop: -0.001, pillars: { business: -12 } } },
      { text: 'Field hospitals and the army', fx: { treasury: -0.008, pop: -0.002, pillars: { military: 4, public: 3 } } },
      { text: 'Herd immunity', fx: { pop: -0.006, stability: -8, pillars: { public: -14 } } },
    ],
  },
  // ---- people and politics ------------------------------------------------------
  pension_reform: {
    title: 'Pensions are running out', text: 'The pension fund will be empty in ten years unless something changes.', when: ['rich', 'debt'],
    options: [
      { text: 'Raise the retirement age', fx: { treasury: 0.004, pillars: { public: -10, business: 5 } } },
      { text: 'Raise contributions', fx: { treasury: 0.003, pillars: { business: -6, public: -2 } } },
      { text: 'Fund it from the budget', fx: { treasury: -0.006, pillars: { public: 6 } } },
    ],
  },
  student_protests: {
    title: 'Students occupy the universities', text: 'Students demand free tuition and an end to what they call a rigged system.', when: ['lowPublic', 'autocracy', 'democracy'],
    options: [
      { text: 'Free tuition', fx: { treasury: -0.003, mod: { days: 730, research: 0.05 }, pillars: { public: 8, business: -3 } } },
      { text: 'Clear the campuses', fx: { pillars: { public: -10, military: 3 }, stability: -2, chain: { key: 'martyr', days: 30, chance: 0.4 } } },
      { text: 'Talk to them', fx: { capital: -10, pillars: { public: 3 } } },
    ],
  },
  martyr: {
    title: 'A student dies in custody', text: 'A protester arrested on the campuses has died in a police cell. The country is in uproar.', when: ['chain'],
    options: [
      { text: 'A public inquiry', fx: { capital: -15, pillars: { public: 4, military: -4 } } },
      { text: 'Deny everything', fx: { stability: -8, pillars: { public: -12 } } },
    ],
  },
  general_election_scandal: {
    title: 'Vote-rigging allegations', text: 'Observers claim ballots were stuffed in several districts at the last election.', when: ['democracy', 'election'],
    options: [
      { text: 'Rerun the vote there', fx: { capital: -20, support: -5, pillars: { public: 6 } } },
      { text: 'Stand by the result', fx: { stability: -5, pillars: { public: -8 } } },
    ],
  },
  separatist_rally: {
    title: 'Separatists rally', text: 'A huge crowd in a far province calls for independence.', when: ['unstable', 'big'],
    options: [
      { text: 'Offer more self-rule', fx: { capital: -15, stability: 3, pillars: { military: -5, public: 4 } } },
      { text: 'Ban the movement', fx: { pillars: { military: 5, public: -6 }, risk: { chance: 0.3, fx: { stability: -8 }, text: 'riots in the provinces' } } },
      { text: 'Invest in the region', fx: { treasury: -0.005, stability: 2, pillars: { public: 3 } } },
    ],
  },
  press_freedom: {
    title: 'A newspaper attacks the government', text: 'The country\'s largest newspaper accuses ministers of lying about the economy.', when: ['autocracy', 'junta', 'democracy'],
    options: [
      { text: 'Shut it down', fx: { pillars: { public: -8, military: 3 }, mod: { days: 365, stability: 2 } } },
      { text: 'Answer the charges openly', fx: { capital: -10, pillars: { public: 4 } } },
      { text: 'Buy the newspaper through friends', fx: { treasury: -0.001, pillars: { business: 3, public: -3 } } },
    ],
  },
  celebrity_endorsement: {
    title: 'A beloved celebrity backs us', text: 'The nation\'s most famous footballer wants to front a government campaign.', when: ['any'], weight: 0.5,
    options: [
      { text: 'A national pride campaign', fx: { treasury: -0.0005, stability: 3, pillars: { public: 5 } } },
      { text: 'A health campaign', fx: { treasury: -0.0005, pop: 0.0005, pillars: { public: 3 } } },
    ],
  },
  religious_tension: {
    title: 'Religious tension', text: 'Clashes between two communities have left people dead and a city on edge.', when: ['unstable', 'lowPublic'],
    options: [
      { text: 'Curfew and troops', fx: { stability: 3, pillars: { military: 4, public: -5 } } },
      { text: 'Bring the leaders together', fx: { capital: -15, stability: 2, pillars: { public: 4 } } },
    ],
  },
  brain_drain: {
    title: 'Brain drain', text: 'Our best engineers and doctors are leaving for better pay abroad.', when: ['poor', 'highTax'],
    options: [
      { text: 'Higher pay for skilled work', fx: { treasury: -0.003, mod: { days: 730, research: 0.05 }, pillars: { public: 2 } } },
      { text: 'Tax breaks to stay', fx: { treasury: -0.002, pillars: { business: 4 } } },
      { text: 'Let them go', fx: { mod: { days: 730, research: -0.06 }, pillars: { business: -4 } } },
    ],
  },
  baby_boom: {
    title: 'A baby boom', text: 'Births are up a fifth. Schools and maternity wards are overwhelmed.', when: ['stable', 'growing'],
    options: [
      { text: 'Build schools and clinics', fx: { treasury: -0.004, pop: 0.002, pillars: { public: 6 } } },
      { text: 'Family allowances', fx: { treasury: -0.003, pop: 0.003, pillars: { public: 4 } } },
      { text: 'Families must manage', fx: { pop: 0.001, pillars: { public: -4 } } },
    ],
  },
  national_games: {
    title: 'Bid to host the world games', text: 'We could bid to host the world games: glory and tourists, at a vast price.', when: ['rich', 'stable'], weight: 0.6,
    options: [
      { text: 'Bid for them', fx: { treasury: -0.012, mod: { days: 365, stability: 4, growth: 0.002 }, pillars: { public: 8, business: 5 } } },
      { text: 'Not this time', fx: {} },
    ],
  },
  // ---- the military ------------------------------------------------------------
  arms_deal: {
    title: 'A lucrative arms deal', text: 'A foreign government wants to buy weapons from our factories, no questions asked.', when: ['any'],
    options: [
      { text: 'Sell them', fx: { treasury: 0.004, pillars: { military: 4, business: 6, public: -3 }, chain: { key: 'arms_scandal', days: 120, chance: 0.4 } } },
      { text: 'Refuse', fx: { pillars: { public: 3, business: -4 } } },
    ],
  },
  arms_scandal: {
    title: 'Our weapons used in atrocities', text: 'Weapons we sold have turned up in a massacre abroad. The world is watching.', when: ['chain'],
    options: [
      { text: 'Apologise and halt arms sales', fx: { capital: -10, neighbours: 4, pillars: { business: -5, public: 4 } } },
      { text: 'It is not our concern', fx: { neighbours: -6, pillars: { public: -6 } } },
    ],
  },
  veterans_march: {
    title: 'Veterans march on the capital', text: 'Thousands of veterans demand the pensions and care they were promised.', when: ['war', 'lowMilitary'],
    options: [
      { text: 'Honour the promise', fx: { treasury: -0.003, pillars: { military: 10, public: 3 } } },
      { text: 'Promise reviews', fx: { capital: -10, pillars: { military: -4 } } },
      { text: 'Disperse them', fx: { pillars: { military: -14, public: -4 }, stability: -3 } },
    ],
  },
  war_bonds: {
    title: 'War bonds', text: 'Patriotic citizens want to lend to the war effort.', when: ['war'], weight: 2,
    options: [
      { text: 'Issue war bonds', fx: { treasury: 0.006, mod: { days: 730, growth: -0.002 }, pillars: { public: 3, military: 4 } } },
      { text: 'Tax war profits instead', fx: { treasury: 0.004, pillars: { business: -8, public: 4 } } },
    ],
  },
  conscription_riots: {
    title: 'Riots against the draft', text: 'Young men are burning their call-up papers in the streets.', when: ['war', 'lowPublic'],
    options: [
      { text: 'Enforce the draft', fx: { pillars: { military: 5, public: -10 }, stability: -3 } },
      { text: 'Exemptions for students and fathers', fx: { pillars: { public: 5, military: -6 }, mod: { days: 180, build: -0.1 } } },
    ],
  },
  victory_parade: {
    title: 'A victory parade?', text: 'Our armies are winning. The generals want a parade through the capital.', when: ['winning'],
    options: [
      { text: 'A grand parade', fx: { treasury: -0.001, stability: 4, pillars: { military: 8, public: 3 } } },
      { text: 'No celebrations until it is over', fx: { pillars: { military: -3, public: 2 } } },
    ],
  },
  defeat_blame: {
    title: 'Who lost the war?', text: 'The front is collapsing. The papers want someone to blame.', when: ['losing'], weight: 2,
    options: [
      { text: 'Sack the generals', fx: { pillars: { military: -10, public: 5 }, mod: { days: 90, landAttack: -0.05 } } },
      { text: 'Blame the politicians', fx: { pillars: { military: 5, public: -4 }, support: -10 } },
      { text: 'Take the blame ourselves', fx: { capital: -20, stability: -3, pillars: { military: 3, public: 3 } } },
    ],
  },
  military_modernise: {
    title: 'The generals want new equipment', text: 'Our weapons are a generation behind, the chiefs of staff say. They want a modernisation programme.', when: ['peace', 'lowMilitary'],
    options: [
      { text: 'Fund modernisation', fx: { treasury: -0.006, pillars: { military: 10 }, mod: { days: 730, landAttack: 0.05 } } },
      { text: 'Partial funding', fx: { treasury: -0.002, pillars: { military: 3 } } },
      { text: 'Not now', fx: { pillars: { military: -6, business: 2 } } },
    ],
  },
  border_incident: {
    title: 'Shots on the border', text: 'Border guards exchanged fire with a neighbour\'s patrol. Both sides blame the other.', when: ['any'],
    options: [
      { text: 'Demand an apology', fx: { neighbours: -4, pillars: { military: 5 } } },
      { text: 'Calm things down', fx: { neighbours: 3, pillars: { military: -4 } } },
    ],
  },
  nuclear_accident: {
    title: 'Accident at a nuclear site', text: 'A cooling failure at a nuclear site has released radiation over the countryside.', when: ['nuclear'],
    options: [
      { text: 'Evacuate the region', fx: { treasury: -0.004, gdp: -0.003, pillars: { public: 3 } } },
      { text: 'Play it down', fx: { pillars: { public: -6 }, risk: { chance: 0.5, fx: { stability: -8, pop: -0.001 }, text: 'the truth comes out' } } },
    ],
  },
  satellite_debris: {
    title: 'Debris threatens our satellites', text: 'A cloud of space junk is drifting toward our satellites\' orbits.', when: ['space'],
    options: [
      { text: 'Move the satellites', fx: { treasury: -0.001, research: 150 } },
      { text: 'Hope for the best', fx: { risk: { chance: 0.4, fx: { research: -400 }, text: 'satellites are lost' } } },
    ],
  },
  // ---- the world -----------------------------------------------------------------
  refugee_ship: {
    title: 'A refugee ship off the coast', text: 'A crowded ship is drifting off our coast with hundreds aboard.', when: ['coastal'],
    options: [
      { text: 'Bring them ashore', fx: { pop: 0.0002, neighbours: 3, pillars: { public: -2 } } },
      { text: 'Turn it away', fx: { neighbours: -3, pillars: { public: 2 } } },
    ],
  },
  foreign_takeover: {
    title: 'A foreign buyer for our flagship company', text: 'A foreign giant wants to buy our best-known company.', when: ['trade', 'rich'],
    options: [
      { text: 'Let them buy it', fx: { treasury: 0.002, gdp: 0.002, pillars: { business: 5, public: -4 } } },
      { text: 'Block it as a national interest', fx: { pillars: { business: -6, public: 4, military: 2 } } },
    ],
  },
  trade_dispute: {
    title: 'Trade dispute', text: 'A partner accuses us of dumping cheap goods on their market.', when: ['trade'],
    options: [
      { text: 'Limit our exports', fx: { mod: { days: 365, growth: -0.002 }, neighbours: 3, pillars: { business: -5 } } },
      { text: 'Stand firm', fx: { neighbours: -4, pillars: { business: 4 } } },
    ],
  },
  climate_summit: {
    title: 'The climate summit', text: 'World leaders gather to cut emissions. Our coal and oil industries are nervous.', when: ['rich', 'big'], weight: 0.6,
    options: [
      { text: 'Pledge deep cuts', fx: { mod: { days: 1095, growth: -0.003 }, neighbours: 6, pillars: { business: -8, public: 6 } } },
      { text: 'Modest pledges', fx: { neighbours: 2 } },
      { text: 'Walk out', fx: { neighbours: -6, pillars: { business: 5, public: -4 } } },
    ],
  },
  famous_defector: {
    title: 'A famous defector', text: 'A rival\'s top scientist has asked us for asylum.', when: ['research'],
    options: [
      { text: 'Grant asylum', fx: { research: 400, neighbours: -3 } },
      { text: 'Send them back', fx: { neighbours: 3, pillars: { public: -3 } } },
    ],
  },
  // ---- world crises (raised for every nation when one strikes; the first answer counts toward ending it) ----
  crisis_pandemic: {
    title: 'Global pandemic', text: 'A new disease is sweeping the world. The international response needs money, doctors and vaccines from every nation.', when: ['chain'],
    options: [
      { text: 'Fund the world response', fx: { treasury: -0.005, neighbours: 5, pillars: { public: 4 } }, note: 'counts toward ending the crisis early; we feel it less' },
      { text: 'Look after our own people', fx: { treasury: -0.003, mod: { days: 240, growth: 0.005 }, pillars: { public: 3 } } },
      { text: 'Carry on as normal', fx: { pillars: { business: 4, public: -6 }, pop: -0.002 } },
    ],
  },
  crisis_financial_crash: {
    title: 'World financial crash', text: 'Markets have collapsed everywhere. The great economies are being asked to pool money to restart credit.', when: ['chain'],
    options: [
      { text: 'Join the world rescue fund', fx: { treasury: -0.008, neighbours: 5, pillars: { business: 5 } }, note: 'counts toward ending the crisis early; we feel it less' },
      { text: 'Bail out our own banks', fx: { treasury: -0.006, mod: { days: 300, growth: 0.008 }, pillars: { business: 4, public: -3 } } },
      { text: 'Let the market clear', fx: { pillars: { business: -8, public: -4 } } },
    ],
  },
  crisis_climate_shock: {
    title: 'Climate shock', text: 'Heatwaves, floods and failed harvests across the world. Poorer nations beg for help.', when: ['chain'],
    options: [
      { text: 'Fund the world relief effort', fx: { treasury: -0.005, neighbours: 6, pillars: { public: 4 } }, note: 'counts toward ending the crisis early; we feel it less' },
      { text: 'Protect our own harvests', fx: { treasury: -0.003, mod: { days: 365, stability: 2 } } },
      { text: 'Every nation for itself', fx: { neighbours: -4, pillars: { military: 3 } } },
    ],
  },
  crisis_solar_storm: {
    title: 'Great solar storm', text: 'Satellites and power grids are burned out around the world. Engineers everywhere are needed to rebuild.', when: ['chain'],
    options: [
      { text: 'Send our engineers abroad', fx: { treasury: -0.003, neighbours: 5, pillars: { public: 2 } }, note: 'counts toward ending the crisis early; we feel it less' },
      { text: 'Rebuild our own grid first', fx: { treasury: -0.004, mod: { days: 120, growth: 0.01 } } },
      { text: 'Make do', fx: { stability: -3, pillars: { business: -4 } } },
    ],
  },
  crisis_volcanic_winter: {
    title: 'Volcanic winter', text: 'A supervolcano has darkened the skies. Summers have failed; the world needs grain.', when: ['chain'],
    options: [
      { text: 'Share our grain with the world', fx: { treasury: -0.005, neighbours: 6, pillars: { public: -2 } }, note: 'counts toward ending the crisis early; we feel it less' },
      { text: 'Hoard for our own people', fx: { treasury: -0.002, mod: { days: 400, stability: 2 }, neighbours: -3, pillars: { public: 4 } } },
      { text: 'Ration and endure', fx: { stability: -3, pillars: { public: -5 } } },
    ],
  },
  world_fair: {
    title: 'The world fair', text: 'Our capital has been chosen to host the world fair. How grand should it be?', when: ['stable'], weight: 0.5,
    options: [
      { text: 'Spare no expense', fx: { treasury: -0.006, mod: { days: 365, growth: 0.003 }, neighbours: 4, pillars: { business: 6, public: 4 } } },
      { text: 'A modest fair', fx: { treasury: -0.002, pillars: { business: 2 } } },
    ],
  },
};

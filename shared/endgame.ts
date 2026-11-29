// The long game's goals. Megaprojects: years-long works unlocked by the last
// eras of research, paid for day by day, each with a lasting bonus; the
// starship wins the match outright. World crises: shocks that strike every
// nation at once in the later game, softened by those who help and ended early
// when enough do. And four ways to win: domination, economic, diplomatic and
// scientific.

export type MegaId = 'space_elevator' | 'orbital_habitats' | 'dyson_array' | 'world_exchange' | 'climate_engine' | 'planetary_shield' | 'digital_archive' | 'starship';

export interface MegaSpec {
  name: string;
  text: string;
  /** The technology that unlocks it. */
  needs: string;
  /** Total cost, $bn, paid evenly over its days. */
  cost: number;
  days: number;
  /** What it gives once finished (added to the nation's effects every day). */
  bonus: { growth?: number; stability?: number; research?: number; build?: number; landDefense?: number; naval?: number; trade?: number };
  /** In words, for its card. */
  gives: string;
}

export const MEGAPROJECTS: Record<MegaId, MegaSpec> = {
  space_elevator: { name: 'Space elevator', text: 'A cable from the equator to orbit: cargo climbs to space for the price of electricity.', needs: 'i_space_elevator', cost: 250, days: 540, bonus: { research: 0.1, growth: 0.004 }, gives: '+10% research, +0.4% growth a year' },
  orbital_habitats: { name: 'Orbital habitats', text: 'Rotating cities in orbit, home to millions.', needs: 'o_orbital_habitats', cost: 300, days: 720, bonus: { stability: 4, growth: 0.004 }, gives: '+4 stability, +0.4% growth a year' },
  dyson_array: { name: 'Dyson array', text: 'A swarm of collectors round the sun beaming power home.', needs: 'n_dyson_swarm', cost: 420, days: 900, bonus: { growth: 0.01, build: 0.15 }, gives: '+1% growth a year, +15% construction speed' },
  world_exchange: { name: 'World exchange', text: 'The planet\'s markets run through our capital.', needs: 'e_orbital_finance', cost: 200, days: 540, bonus: { trade: 1, growth: 0.004 }, gives: 'Trade agreements worth twice as much, +0.4% growth a year' },
  climate_engine: { name: 'Climate engine', text: 'Machines that pull carbon from the sky and steer the weather.', needs: 'n_climate_restoration', cost: 260, days: 720, bonus: { stability: 5 }, gives: '+5 stability; climate shocks and volcanic winters pass us by' },
  planetary_shield: { name: 'Planetary shield', text: 'Orbital interceptors and ground lasers over our whole territory.', needs: 'o_planetary_defense', cost: 350, days: 720, bonus: { landDefense: 0.15, naval: 0.1 }, gives: 'Land forces +15% in defence, navy +10%' },
  digital_archive: { name: 'The digital archive', text: 'Every mind that wishes it, kept and thinking, forever.', needs: 'c_digital_minds', cost: 280, days: 720, bonus: { research: 0.15, stability: 2 }, gives: '+15% research, +2 stability' },
  starship: { name: 'The starship', text: 'A ship for the stars: the greatest work of any nation, and the end of the match.', needs: 'o_spacefaring', cost: 900, days: 1095, bonus: { research: 0.2 }, gives: 'Wins the match (scientific victory)' },
};
export const MEGA_IDS = Object.keys(MEGAPROJECTS) as MegaId[];
/** One megaproject at a time per nation. */
export const MAX_ACTIVE_MEGA = 1;

export type CrisisKind = 'pandemic' | 'financial_crash' | 'climate_shock' | 'solar_storm' | 'volcanic_winter';
export interface CrisisSpec { name: string; text: string; days: number; growth: number; stability: number; research?: number; /** Nations with this megaproject are spared. */ spared?: MegaId }
export const CRISES: Record<CrisisKind, CrisisSpec> = {
  pandemic: { name: 'Global pandemic', text: 'A new disease is spreading across every continent.', days: 240, growth: -0.015, stability: -3 },
  financial_crash: { name: 'World financial crash', text: 'Markets have collapsed worldwide; credit has frozen.', days: 300, growth: -0.02, stability: -2 },
  climate_shock: { name: 'Climate shock', text: 'Heatwaves, floods and failed harvests strike everywhere at once.', days: 365, growth: -0.008, stability: -3, spared: 'climate_engine' },
  solar_storm: { name: 'Great solar storm', text: 'A storm from the sun has burned out satellites and grids around the world.', days: 120, growth: -0.01, stability: -1, research: -0.1 },
  volcanic_winter: { name: 'Volcanic winter', text: 'A supervolcano has darkened the skies; summers have failed.', days: 400, growth: -0.01, stability: -4, spared: 'climate_engine' },
};
export const CRISIS_KINDS = Object.keys(CRISES) as CrisisKind[];
/** Crises begin after this game day, at most one at a time, with at least this long between them. */
export const CRISIS_FROM_DAY = 540;
export const CRISIS_GAP = 300;
/** A daily chance once eligible. */
export const CRISIS_CHANCE = 1 / 400;
/** The crisis ends early once this share of nations has helped the world's response. */
export const CRISIS_AID_SHARE = 0.25;

export type VictoryKind = 'domination' | 'economic' | 'diplomatic' | 'scientific';
export const VICTORIES: Record<VictoryKind, { name: string; how: string; days?: number }> = {
  domination: { name: 'Domination', how: 'Hold 40% of world power for 60 game days', days: 60 },
  economic: { name: 'Economic', how: 'Hold 30% of the world\'s GDP for 120 game days', days: 120 },
  diplomatic: { name: 'Diplomatic', how: 'Lead a bloc holding half the world\'s power for 90 game days', days: 90 },
  scientific: { name: 'Scientific', how: 'Build the starship (needs Spacefaring civilisation)' },
};
export const ECONOMIC_SHARE = 0.3;
export const DIPLOMATIC_SHARE = 0.5;

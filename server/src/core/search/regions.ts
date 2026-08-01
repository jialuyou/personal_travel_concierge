/**
 * Region to airport expansion.
 *
 * A user thinks "Japan" or "the Bay Area"; a provider needs IATA codes. Regions
 * nest, so `east-asia` contains `japan` contains `tokyo`, and a search for the
 * broadest one still resolves to concrete airports.
 *
 * The list is deliberately curated rather than exhaustive: an airport only
 * earns a place here if someone would plausibly accept a redemption into it.
 * Adding a region is a data change, never a code change.
 */

export interface Region {
  key: string;
  name: string;
  /** Airports directly in this region. */
  airports: string[];
  /** Regions wholly contained in this one, expanded transitively. */
  includes?: string[];
}

function region(key: string, name: string, airports: string[], includes?: string[]): Region {
  return includes === undefined ? { key, name, airports } : { key, name, airports, includes };
}

const REGION_LIST: Region[] = [
  // ── North American metros ──────────────────────────────────────────────────
  region('bay-area', 'San Francisco Bay Area', ['SFO', 'SJC', 'OAK']),
  region('los-angeles', 'Los Angeles', ['LAX', 'BUR', 'SNA', 'LGB', 'ONT']),
  region('new-york', 'New York City', ['JFK', 'EWR', 'LGA']),
  region('chicago', 'Chicago', ['ORD', 'MDW']),
  region('washington-dc', 'Washington DC', ['IAD', 'DCA', 'BWI']),
  region('houston', 'Houston', ['IAH', 'HOU']),
  region('dallas', 'Dallas', ['DFW', 'DAL']),
  region('south-florida', 'South Florida', ['MIA', 'FLL', 'PBI']),
  region('seattle', 'Seattle', ['SEA']),
  region('boston', 'Boston', ['BOS']),
  region('toronto', 'Toronto', ['YYZ', 'YTZ']),
  region('vancouver', 'Vancouver', ['YVR']),

  // ── European metros ────────────────────────────────────────────────────────
  region('london', 'London', ['LHR', 'LGW', 'LCY', 'STN', 'LTN']),
  region('paris', 'Paris', ['CDG', 'ORY']),
  region('milan', 'Milan', ['MXP', 'LIN', 'BGY']),
  region('rome', 'Rome', ['FCO', 'CIA']),

  // ── Asian metros ───────────────────────────────────────────────────────────
  region('tokyo', 'Tokyo', ['HND', 'NRT']),
  region('osaka', 'Osaka', ['KIX', 'ITM']),
  region('seoul', 'Seoul', ['ICN', 'GMP']),
  region('taipei', 'Taipei', ['TPE', 'TSA']),
  region('bangkok', 'Bangkok', ['BKK', 'DMK']),
  region('shanghai', 'Shanghai', ['PVG', 'SHA']),
  region('beijing', 'Beijing', ['PEK', 'PKX']),

  // ── Countries ──────────────────────────────────────────────────────────────
  region('japan', 'Japan', ['NGO', 'FUK', 'CTS', 'OKA'], ['tokyo', 'osaka']),
  region('south-korea', 'South Korea', ['PUS'], ['seoul']),
  region('taiwan', 'Taiwan', ['KHH'], ['taipei']),
  region('hong-kong', 'Hong Kong', ['HKG']),
  region('singapore', 'Singapore', ['SIN']),
  region('china', 'China', ['CAN', 'CTU', 'SZX'], ['shanghai', 'beijing']),
  region('thailand', 'Thailand', ['HKT', 'CNX'], ['bangkok']),
  region('vietnam', 'Vietnam', ['SGN', 'HAN', 'DAD']),
  region('philippines', 'Philippines', ['MNL', 'CEB']),
  region('indonesia', 'Indonesia', ['CGK', 'DPS']),
  region('malaysia', 'Malaysia', ['KUL', 'PEN']),
  region('india', 'India', ['DEL', 'BOM', 'BLR', 'MAA', 'HYD']),
  region('united-kingdom', 'United Kingdom', ['MAN', 'EDI', 'GLA', 'BHX'], ['london']),
  region('france', 'France', ['NCE', 'LYS', 'MRS'], ['paris']),
  region('italy', 'Italy', ['VCE', 'NAP', 'BLQ'], ['milan', 'rome']),
  region('spain', 'Spain', ['MAD', 'BCN', 'AGP', 'VLC', 'PMI']),
  region('germany', 'Germany', ['FRA', 'MUC', 'BER', 'DUS', 'HAM']),
  region('switzerland', 'Switzerland', ['ZRH', 'GVA', 'BSL']),
  region('netherlands', 'Netherlands', ['AMS']),
  region('portugal', 'Portugal', ['LIS', 'OPO', 'FNC']),
  region('greece', 'Greece', ['ATH', 'JTR', 'JMK']),
  region('turkey', 'Turkey', ['IST', 'SAW', 'AYT']),
  region('uae', 'United Arab Emirates', ['DXB', 'AUH']),
  region('australia', 'Australia', ['SYD', 'MEL', 'BNE', 'PER', 'ADL']),
  region('new-zealand', 'New Zealand', ['AKL', 'CHC', 'WLG']),
  region('mexico', 'Mexico', ['MEX', 'CUN', 'GDL', 'SJD']),
  region('brazil', 'Brazil', ['GRU', 'GIG', 'BSB']),
  region('argentina', 'Argentina', ['EZE', 'AEP']),

  // ── Multi-country ──────────────────────────────────────────────────────────
  region('east-asia', 'East Asia', [], ['japan', 'south-korea', 'taiwan', 'hong-kong', 'china']),
  region('southeast-asia', 'Southeast Asia', [], [
    'thailand',
    'singapore',
    'vietnam',
    'philippines',
    'indonesia',
    'malaysia',
  ]),
  region('western-europe', 'Western Europe', [], [
    'united-kingdom',
    'france',
    'italy',
    'spain',
    'germany',
    'switzerland',
    'netherlands',
    'portugal',
  ]),
  region('oceania', 'Oceania', [], ['australia', 'new-zealand']),
];

export const REGIONS: Record<string, Region> = Object.fromEntries(
  REGION_LIST.map((entry) => [entry.key, entry]),
);

export const REGION_KEYS: readonly string[] = REGION_LIST.map((entry) => entry.key);

export function isKnownRegion(key: string): boolean {
  return Object.hasOwn(REGIONS, key);
}

/**
 * Resolves region keys to airports, following nesting.
 *
 * Unknown keys are ignored rather than thrown on: regions are validated when
 * they are saved, and a stored job should keep working on its remaining
 * regions if one is later retired from the dataset. The visited set makes the
 * walk safe even if the data ever gains a cycle.
 */
export function expandRegions(keys: readonly string[]): string[] {
  const airports = new Set<string>();
  const visited = new Set<string>();

  const walk = (key: string): void => {
    if (visited.has(key)) return;
    visited.add(key);
    const entry = REGIONS[key];
    if (entry === undefined) return;
    for (const airport of entry.airports) airports.add(airport);
    for (const child of entry.includes ?? []) walk(child);
  };

  for (const key of keys) walk(key);
  return [...airports].sort();
}

/**
 * The concrete airport list for a selection. Sorted and deduplicated so two
 * equivalent selections produce byte-identical provider queries, which keeps
 * caching and call estimation stable.
 */
export function resolveAirports(selection: {
  airports: readonly string[];
  regions: readonly string[];
}): string[] {
  const all = new Set<string>(selection.airports.map((code) => code.toUpperCase()));
  for (const airport of expandRegions(selection.regions)) all.add(airport);
  return [...all].sort();
}

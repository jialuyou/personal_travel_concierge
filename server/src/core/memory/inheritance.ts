/**
 * Preference inheritance, kept pure so the rules can be tested and reasoned
 * about without a database.
 */

import type {
  InheritableField,
  Preferences,
  ResolvedSearchJob,
  SearchJob,
} from './model.js';

/**
 * Applies preferences to a job's unset fields.
 *
 * The rule is uniform: null inherits, any other value wins — including an
 * empty array, which is how a job says "ignore my usual programs and search
 * all of them". Callers get the list of inherited fields back so a client can
 * show where a value came from without re-deriving the rules.
 */
export function resolveSearchJob(job: SearchJob, preferences: Preferences): ResolvedSearchJob {
  const inherited: InheritableField[] = [];

  function pick<T>(field: InheritableField, own: T | null, fallback: T): T {
    if (own !== null) return own;
    inherited.push(field);
    return fallback;
  }

  return {
    id: job.id,
    userId: job.userId,
    name: job.name,
    enabled: job.enabled,
    // Preferences call these "home" while a job calls them "origin": a job may
    // legitimately depart from somewhere that is not home, but absent an
    // override, home is the sensible default.
    origins: {
      airports: pick('originAirports', job.originAirports, preferences.home.airports),
      regions: pick('originRegions', job.originRegions, preferences.home.regions),
    },
    destinations: {
      airports: pick(
        'destinationAirports',
        job.destinationAirports,
        preferences.destinations.airports,
      ),
      regions: pick(
        'destinationRegions',
        job.destinationRegions,
        preferences.destinations.regions,
      ),
    },
    cabins: pick('cabins', job.cabins, preferences.cabins),
    programs: pick('programs', job.programs, preferences.programs),
    dateWindows: pick('dateWindows', job.dateWindows, preferences.dateWindows),
    schedule: pick('schedule', job.schedule, preferences.defaultSchedule),
    minScore: pick('minScore', job.minScore, preferences.minScore),
    cooldownHours: pick('cooldownHours', job.cooldownHours, preferences.cooldownHours),
    directOnly: pick('directOnly', job.directOnly, preferences.directOnly),
    maxStops: pick('maxStops', job.maxStops, preferences.maxStops),
    maxCashCents: pick('maxCashCents', job.maxCashCents, preferences.maxCashCents),
    saverOnly: pick('saverOnly', job.saverOnly, preferences.saverOnly),
    lastRunAt: job.lastRunAt,
    inherited,
  };
}

/**
 * Reasons a resolved job cannot produce a search. Inheritance means a job can
 * be individually valid and still unrunnable once preferences are empty, so
 * this is checked after resolution rather than at write time — and reported
 * rather than thrown, so the API can save a half-configured job and the
 * dashboard can explain what is still missing.
 */
export function searchJobProblems(job: ResolvedSearchJob): string[] {
  const problems: string[] = [];
  if (job.origins.airports.length === 0 && job.origins.regions.length === 0) {
    problems.push('no origin: set origin airports or regions on the job or in your preferences');
  }
  if (job.destinations.airports.length === 0 && job.destinations.regions.length === 0) {
    problems.push(
      'no destination: set destination airports or regions on the job or in your preferences',
    );
  }
  if (job.cabins.length === 0) {
    problems.push('no cabins selected');
  }
  if (job.dateWindows.length === 0) {
    problems.push('no date window: the search has no dates to look at');
  }
  return problems;
}

export function isRunnable(job: ResolvedSearchJob): boolean {
  return job.enabled && searchJobProblems(job).length === 0;
}

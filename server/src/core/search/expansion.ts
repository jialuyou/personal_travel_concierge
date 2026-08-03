/**
 * Turns a resolved search job into concrete provider queries.
 *
 * This is the last point where the platform's vocabulary ("Japan", "around
 * October") still exists. Everything downstream — providers, quota accounting,
 * change detection — works in airports and dates.
 */

import type { ResolvedSearchJob } from '../memory/model.js';
import { expandDateWindows, type DateRange, DEFAULT_HORIZON_DAYS } from './dates.js';
import type { AwardSearchQuery } from './model.js';
import { resolveAirports } from './regions.js';

export interface ExpandedSearch {
  queries: AwardSearchQuery[];
  /** Why the expansion produced fewer queries than the job implies. */
  problems: string[];
}

export interface ExpandOptions {
  now: Date;
  horizonDays?: number;
}

/**
 * One query per date range rather than one per date: providers accept ranges
 * and charge per request, so collapsing a month into a single call is the
 * difference between a job costing 1 call and 30.
 */
export function expandSearchJob(
  job: ResolvedSearchJob,
  { now, horizonDays = DEFAULT_HORIZON_DAYS }: ExpandOptions,
): ExpandedSearch {
  const problems: string[] = [];

  const origins = resolveAirports(job.origins);
  const destinations = resolveAirports(job.destinations);
  const { ranges, problems: dateProblems } = expandDateWindows(job.dateWindows, now, horizonDays);
  problems.push(...dateProblems);

  if (origins.length === 0) {
    problems.push('no origin airports after expansion');
  }
  if (destinations.length === 0) {
    problems.push('no destination airports after expansion');
  }
  if (job.cabins.length === 0) {
    problems.push('no cabins selected');
  }
  if (ranges.length === 0 && dateProblems.length === 0 && job.dateWindows.length === 0) {
    problems.push('no date windows configured');
  }

  if (origins.length === 0 || destinations.length === 0 || job.cabins.length === 0) {
    return { queries: [], problems };
  }

  const queries = ranges.map(
    (range: DateRange): AwardSearchQuery => ({
      origins,
      destinations,
      cabins: job.cabins,
      programs: job.programs,
      startDate: range.start,
      endDate: range.end,
      // Carried so a provider can decline to spend its detail budget on fares
      // this job would discard on arrival. It does not narrow what is searched.
      saverOnly: job.saverOnly,
    }),
  );

  return { queries, problems };
}

/**
 * Rough size of a job, for showing a user what a schedule will cost before
 * they enable it. Providers report their own call cost through
 * `estimateCalls`; this is the shape of the work, not its price.
 */
export function describeExpansion(expanded: ExpandedSearch): {
  queries: number;
  origins: number;
  destinations: number;
  days: number;
} {
  const first = expanded.queries[0];
  const days = expanded.queries.reduce((total, query) => {
    const start = Date.parse(`${query.startDate}T00:00:00Z`);
    const end = Date.parse(`${query.endDate}T00:00:00Z`);
    return total + Math.round((end - start) / 86_400_000) + 1;
  }, 0);

  return {
    queries: expanded.queries.length,
    origins: first?.origins.length ?? 0,
    destinations: first?.destinations.length ?? 0,
    days,
  };
}

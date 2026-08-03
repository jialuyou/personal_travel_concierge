import { describe, expect, it } from 'vitest';
import type { ResolvedSearchJob } from '../memory/model.js';
import { describeExpansion, expandSearchJob } from './expansion.js';

const NOW = new Date('2026-03-01T12:00:00Z');

function job(overrides: Partial<ResolvedSearchJob> = {}): ResolvedSearchJob {
  return {
    id: 'job-1',
    userId: 'user-1',
    name: 'Bay Area to Japan',
    enabled: true,
    origins: { airports: [], regions: ['bay-area'] },
    destinations: { airports: [], regions: ['tokyo'] },
    cabins: ['J'],
    programs: ['united'],
    dateWindows: [{ kind: 'range', start: '2026-10-01', end: '2026-10-07' }],
    schedule: '0 * * * *',
    minScore: 60,
    cooldownHours: 24,
    directOnly: false,
    maxStops: 9,
    maxCashCents: null,
    saverOnly: false,
    lastRunAt: null,
    inherited: [],
    ...overrides,
  };
}

describe('expandSearchJob', () => {
  it('expands regions on both ends into one query per date range', () => {
    const { queries, problems } = expandSearchJob(job(), { now: NOW });

    expect(problems).toEqual([]);
    expect(queries).toEqual([
      {
        origins: ['OAK', 'SFO', 'SJC'],
        destinations: ['HND', 'NRT'],
        cabins: ['J'],
        programs: ['united'],
        startDate: '2026-10-01',
        endDate: '2026-10-07',
        saverOnly: false,
      },
    ]);
  });

  /**
   * Passed through rather than acted on here: expansion decides what to search,
   * and this only tells a provider which dates are worth a second request.
   */
  it('carries the job’s saver-only setting into every query', () => {
    const { queries } = expandSearchJob(job({ saverOnly: true }), { now: NOW });
    expect(queries.map((query) => query.saverOnly)).toEqual([true]);
  });

  it('collapses a month into a single query rather than one per day', () => {
    const { queries } = expandSearchJob(
      job({ dateWindows: [{ kind: 'range', start: '2026-10-01', end: '2026-10-31' }] }),
      { now: NOW },
    );
    expect(queries).toHaveLength(1);
  });

  it('emits one query per disjoint window', () => {
    const { queries } = expandSearchJob(
      job({
        dateWindows: [
          { kind: 'range', start: '2026-10-01', end: '2026-10-05' },
          { kind: 'range', start: '2026-12-20', end: '2026-12-27' },
        ],
      }),
      { now: NOW },
    );
    expect(queries).toHaveLength(2);
    expect(queries.map((query) => query.startDate)).toEqual(['2026-10-01', '2026-12-20']);
  });

  it('mixes explicit airports with regions', () => {
    const { queries } = expandSearchJob(
      job({ origins: { airports: ['LAX'], regions: ['bay-area'] } }),
      { now: NOW },
    );
    expect(queries[0]?.origins).toEqual(['LAX', 'OAK', 'SFO', 'SJC']);
  });

  it('produces nothing and explains why when a side expands to no airports', () => {
    const { queries, problems } = expandSearchJob(
      job({ destinations: { airports: [], regions: [] } }),
      { now: NOW },
    );
    expect(queries).toEqual([]);
    expect(problems).toContain('no destination airports after expansion');
  });

  it('produces nothing when no cabin is selected', () => {
    const { queries, problems } = expandSearchJob(job({ cabins: [] }), { now: NOW });
    expect(queries).toEqual([]);
    expect(problems).toContain('no cabins selected');
  });

  it('flags a job with no date windows at all', () => {
    const { queries, problems } = expandSearchJob(job({ dateWindows: [] }), { now: NOW });
    expect(queries).toEqual([]);
    expect(problems).toContain('no date windows configured');
  });

  it('reports unusable windows while still expanding the usable ones', () => {
    const { queries, problems } = expandSearchJob(
      job({
        dateWindows: [
          { kind: 'range', start: '2020-01-01', end: '2020-01-10' },
          { kind: 'range', start: '2026-10-01', end: '2026-10-05' },
        ],
      }),
      { now: NOW },
    );
    expect(queries).toHaveLength(1);
    expect(problems).toHaveLength(1);
  });

  it('carries an empty program list through as no restriction', () => {
    const { queries } = expandSearchJob(job({ programs: [] }), { now: NOW });
    expect(queries[0]?.programs).toEqual([]);
  });
});

describe('describeExpansion', () => {
  it('counts queries, airports and days inclusively', () => {
    const expanded = expandSearchJob(job(), { now: NOW });
    expect(describeExpansion(expanded)).toEqual({
      queries: 1,
      origins: 3,
      destinations: 2,
      days: 7,
    });
  });

  it('reports zeros for an expansion that produced nothing', () => {
    const expanded = expandSearchJob(job({ cabins: [] }), { now: NOW });
    expect(describeExpansion(expanded)).toEqual({
      queries: 0,
      origins: 0,
      destinations: 0,
      days: 0,
    });
  });
});

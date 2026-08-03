import { describe, expect, it } from 'vitest';
import { isRunnable, resolveSearchJob, searchJobProblems } from './inheritance.js';
import { INHERITABLE_FIELDS, type Preferences, type SearchJob } from './model.js';

const preferences: Preferences = {
  userId: 'user-1',
  home: { airports: ['SFO'], regions: ['bay-area'] },
  destinations: { airports: ['HND'], regions: ['japan'] },
  cabins: ['J', 'F'],
  programs: ['united', 'ana'],
  dateWindows: [{ kind: 'flexible', around: '2026-10-01', plusMinusDays: 3 }],
  defaultSchedule: '0 * * * *',
  minScore: 60,
  cooldownHours: 24,
  directOnly: true,
  maxStops: 9,
  maxCashCents: null,
  saverOnly: true,
  updatedAt: new Date('2026-01-01T00:00:00Z'),
};

/** A job that overrides nothing, so every field is inherited. */
const bareJob: SearchJob = {
  id: 'job-1',
  userId: 'user-1',
  name: 'Japan in business',
  enabled: true,
  originAirports: null,
  originRegions: null,
  destinationAirports: null,
  destinationRegions: null,
  cabins: null,
  programs: null,
  dateWindows: null,
  schedule: null,
  minScore: null,
  cooldownHours: null,
  directOnly: null,
  maxStops: null,
  maxCashCents: null,
  saverOnly: null,
  lastRunAt: null,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
};

describe('resolveSearchJob', () => {
  it('fills every unset field from preferences', () => {
    const resolved = resolveSearchJob(bareJob, preferences);
    expect(resolved.origins).toEqual({ airports: ['SFO'], regions: ['bay-area'] });
    expect(resolved.destinations).toEqual({ airports: ['HND'], regions: ['japan'] });
    expect(resolved.cabins).toEqual(['J', 'F']);
    expect(resolved.programs).toEqual(['united', 'ana']);
    expect(resolved.dateWindows).toEqual(preferences.dateWindows);
    expect(resolved.schedule).toBe('0 * * * *');
    expect(resolved.minScore).toBe(60);
    expect(resolved.cooldownHours).toBe(24);
    expect(resolved.directOnly).toBe(true);
    expect(resolved.saverOnly).toBe(true);
  });

  /**
   * `false` is a real setting, not an absent one. A job that deliberately wants
   * connections reported must be able to say so against preferences that say
   * non-stop only, and a naive `job.directOnly ?? preferences.directOnly` would
   * quietly ignore it.
   */
  it('lets a job override a boolean filter with false', () => {
    const resolved = resolveSearchJob({ ...bareJob, directOnly: false }, preferences);
    expect(resolved.directOnly).toBe(false);
    expect(resolved.inherited).not.toContain('directOnly');
  });

  it('reports every field as inherited when the job overrides nothing', () => {
    expect(resolveSearchJob(bareJob, preferences).inherited).toEqual([...INHERITABLE_FIELDS]);
  });

  it('prefers the job value over preferences', () => {
    const resolved = resolveSearchJob(
      { ...bareJob, originAirports: ['LAX'], cabins: ['Y'], minScore: 90 },
      preferences,
    );
    expect(resolved.origins.airports).toEqual(['LAX']);
    expect(resolved.cabins).toEqual(['Y']);
    expect(resolved.minScore).toBe(90);
    expect(resolved.inherited).not.toContain('originAirports');
    expect(resolved.inherited).not.toContain('cabins');
    expect(resolved.inherited).not.toContain('minScore');
  });

  it('inherits per field rather than all or nothing', () => {
    const resolved = resolveSearchJob({ ...bareJob, originAirports: ['LAX'] }, preferences);
    expect(resolved.origins.airports).toEqual(['LAX']);
    // The unset half of the same selection still falls back.
    expect(resolved.origins.regions).toEqual(['bay-area']);
    expect(resolved.inherited).toContain('originRegions');
  });

  // The distinction the whole nullable-column design exists for.
  it('treats an empty array as a deliberate override, not as unset', () => {
    const resolved = resolveSearchJob({ ...bareJob, programs: [] }, preferences);
    expect(resolved.programs).toEqual([]);
    expect(resolved.inherited).not.toContain('programs');
  });

  it('treats zero as a deliberate override, not as unset', () => {
    const resolved = resolveSearchJob({ ...bareJob, minScore: 0 }, preferences);
    expect(resolved.minScore).toBe(0);
    expect(resolved.inherited).not.toContain('minScore');
  });

  it('carries identity and scheduling state through untouched', () => {
    const lastRunAt = new Date('2026-05-05T12:00:00Z');
    const resolved = resolveSearchJob({ ...bareJob, lastRunAt, enabled: false }, preferences);
    expect(resolved.id).toBe('job-1');
    expect(resolved.userId).toBe('user-1');
    expect(resolved.name).toBe('Japan in business');
    expect(resolved.enabled).toBe(false);
    expect(resolved.lastRunAt).toBe(lastRunAt);
  });

  it('reflects preference edits without touching the job', () => {
    const moved = { ...preferences, home: { airports: ['JFK'], regions: [] } };
    expect(resolveSearchJob(bareJob, moved).origins.airports).toEqual(['JFK']);
  });
});

describe('searchJobProblems', () => {
  it('passes a fully resolved job', () => {
    expect(searchJobProblems(resolveSearchJob(bareJob, preferences))).toEqual([]);
  });

  it('accepts a region-only selection, since regions expand to airports later', () => {
    const regionOnly = { ...preferences, home: { airports: [], regions: ['bay-area'] } };
    expect(searchJobProblems(resolveSearchJob(bareJob, regionOnly))).toEqual([]);
  });

  it.each([
    ['home', 'no origin'],
    ['destinations', 'no destination'],
  ] as const)('reports %s being empty everywhere', (field, expected) => {
    const empty = { ...preferences, [field]: { airports: [], regions: [] } };
    const problems = searchJobProblems(resolveSearchJob(bareJob, empty));
    expect(problems.join(' ')).toContain(expected);
  });

  it('reports missing cabins and date windows', () => {
    const problems = searchJobProblems(
      resolveSearchJob({ ...bareJob, cabins: [], dateWindows: [] }, preferences),
    );
    expect(problems.join(' ')).toContain('cabins');
    expect(problems.join(' ')).toContain('date window');
  });

  // Inheritance means emptying preferences can break a job that was never edited.
  it('catches a job made unrunnable by a preference change alone', () => {
    const emptied = { ...preferences, destinations: { airports: [], regions: [] } };
    expect(isRunnable(resolveSearchJob(bareJob, emptied))).toBe(false);
  });
});

describe('isRunnable', () => {
  it('is true for a valid enabled job', () => {
    expect(isRunnable(resolveSearchJob(bareJob, preferences))).toBe(true);
  });

  it('is false for a disabled job even when it is otherwise valid', () => {
    expect(isRunnable(resolveSearchJob({ ...bareJob, enabled: false }, preferences))).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import type { DateWindow } from '../../db/schema.js';
import { addDays, expandDateWindows, mergeRanges } from './dates.js';

const NOW = new Date('2026-03-01T12:00:00Z');

describe('addDays', () => {
  it('crosses month and year boundaries', () => {
    expect(addDays('2026-01-31', 1)).toBe('2026-02-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('handles a leap day', () => {
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  });
});

describe('expandDateWindows', () => {
  it('passes an explicit range through', () => {
    const windows: DateWindow[] = [{ kind: 'range', start: '2026-10-01', end: '2026-10-07' }];
    expect(expandDateWindows(windows, NOW).ranges).toEqual([
      { start: '2026-10-01', end: '2026-10-07' },
    ]);
  });

  it('widens a flexible window symmetrically', () => {
    const windows: DateWindow[] = [{ kind: 'flexible', around: '2026-10-15', plusMinusDays: 3 }];
    expect(expandDateWindows(windows, NOW).ranges).toEqual([
      { start: '2026-10-12', end: '2026-10-18' },
    ]);
  });

  it('resolves a fixed-rule holiday and pads it', () => {
    const windows: DateWindow[] = [{ kind: 'holiday', name: 'us-thanksgiving', padDays: 2 }];
    // Thanksgiving 2026 is the fourth Thursday of November: 26 November.
    expect(expandDateWindows(windows, NOW).ranges).toEqual([
      { start: '2026-11-24', end: '2026-11-28' },
    ]);
  });

  it('resolves a multi-day holiday span', () => {
    const windows: DateWindow[] = [{ kind: 'holiday', name: 'golden-week', padDays: 0 }];
    expect(expandDateWindows(windows, NOW).ranges).toEqual([
      { start: '2026-04-29', end: '2026-05-05' },
    ]);
  });

  it('rolls a holiday forward once this year has passed', () => {
    const windows: DateWindow[] = [{ kind: 'holiday', name: 'golden-week', padDays: 0 }];
    const afterGoldenWeek = new Date('2026-07-01T00:00:00Z');
    expect(expandDateWindows(windows, afterGoldenWeek).ranges).toEqual([
      { start: '2027-04-29', end: '2027-05-05' },
    ]);
  });

  it('withholds next year\u2019s holiday until it comes inside the booking horizon', () => {
    const windows: DateWindow[] = [{ kind: 'holiday', name: 'golden-week', padDays: 0 }];
    // 1 June 2026: Golden Week 2027 is 332 days out, so no airline has loaded
    // it yet. Searching would spend a call to learn nothing.
    const { ranges, problems } = expandDateWindows(windows, new Date('2026-06-01T00:00:00Z'));
    expect(ranges).toEqual([]);
    expect(problems[0]).toContain('horizon');
  });

  it('reports a holiday it cannot resolve instead of guessing', () => {
    const windows: DateWindow[] = [{ kind: 'holiday', name: 'diwali', padDays: 0 }];
    const { ranges, problems } = expandDateWindows(windows, NOW);
    expect(ranges).toEqual([]);
    expect(problems[0]).toContain('diwali');
  });

  it('clamps a window that starts in the past to today', () => {
    const windows: DateWindow[] = [{ kind: 'range', start: '2026-01-01', end: '2026-03-10' }];
    expect(expandDateWindows(windows, NOW).ranges).toEqual([
      { start: '2026-03-01', end: '2026-03-10' },
    ]);
  });

  it('drops a window entirely in the past, since it can never match', () => {
    const windows: DateWindow[] = [{ kind: 'range', start: '2026-01-01', end: '2026-02-01' }];
    const { ranges, problems } = expandDateWindows(windows, NOW);
    expect(ranges).toEqual([]);
    expect(problems[0]).toContain('past');
  });

  it('clamps a window running past the booking horizon', () => {
    const windows: DateWindow[] = [{ kind: 'range', start: '2026-04-01', end: '2028-04-01' }];
    const { ranges } = expandDateWindows(windows, NOW, 330);
    expect(ranges[0]?.end).toBe(addDays('2026-03-01', 330));
  });

  it('drops a window beyond the horizon', () => {
    const windows: DateWindow[] = [{ kind: 'range', start: '2028-01-01', end: '2028-01-10' }];
    const { ranges, problems } = expandDateWindows(windows, NOW);
    expect(ranges).toEqual([]);
    expect(problems[0]).toContain('horizon');
  });

  it('merges overlapping windows so the same days are not searched twice', () => {
    const windows: DateWindow[] = [
      { kind: 'range', start: '2026-10-01', end: '2026-10-10' },
      { kind: 'range', start: '2026-10-05', end: '2026-10-15' },
    ];
    expect(expandDateWindows(windows, NOW).ranges).toEqual([
      { start: '2026-10-01', end: '2026-10-15' },
    ]);
  });

  it('keeps genuinely separate windows apart', () => {
    const windows: DateWindow[] = [
      { kind: 'range', start: '2026-10-01', end: '2026-10-05' },
      { kind: 'range', start: '2026-12-01', end: '2026-12-05' },
    ];
    expect(expandDateWindows(windows, NOW).ranges).toHaveLength(2);
  });

  it('returns nothing for no windows, without inventing a problem', () => {
    expect(expandDateWindows([], NOW)).toEqual({ ranges: [], problems: [] });
  });
});

describe('mergeRanges', () => {
  it('joins adjacent ranges', () => {
    expect(
      mergeRanges([
        { start: '2026-10-01', end: '2026-10-03' },
        { start: '2026-10-04', end: '2026-10-06' },
      ]),
    ).toEqual([{ start: '2026-10-01', end: '2026-10-06' }]);
  });

  it('leaves a one-day gap unmerged', () => {
    expect(
      mergeRanges([
        { start: '2026-10-01', end: '2026-10-03' },
        { start: '2026-10-05', end: '2026-10-06' },
      ]),
    ).toHaveLength(2);
  });

  it('absorbs a range fully contained in another', () => {
    expect(
      mergeRanges([
        { start: '2026-10-01', end: '2026-10-31' },
        { start: '2026-10-10', end: '2026-10-12' },
      ]),
    ).toEqual([{ start: '2026-10-01', end: '2026-10-31' }]);
  });

  it('does not mutate its input', () => {
    const input = [{ start: '2026-10-01', end: '2026-10-03' }];
    mergeRanges([...input, { start: '2026-10-04', end: '2026-10-09' }]);
    expect(input[0]?.end).toBe('2026-10-03');
  });
});

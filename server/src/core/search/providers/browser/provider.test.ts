import { describe, expect, it } from 'vitest';
import type { AwardCalendarDay } from '../../model.js';
import { cheapestDates, windowsOf } from './provider.js';

const query = {
  origins: ['SFO'],
  destinations: ['PEK'],
  cabins: ['J' as const],
  programs: [],
  startDate: '2026-10-01',
  endDate: '2026-10-31',
};

describe('windowsOf', () => {
  it('covers a month in one window when the airline prices a month at a time', () => {
    const windows = windowsOf(query, 30);
    expect(windows).toHaveLength(2);
    expect(windows[0]).toEqual({
      origin: 'SFO',
      destination: 'PEK',
      startDate: '2026-10-01',
      endDate: '2026-10-30',
    });
  });

  // The reason United is the cheaper provider to run: American's strip is a
  // week, so the same search costs it roughly four times as many page loads.
  it('needs five windows for the same month at a week at a time', () => {
    expect(windowsOf(query, 7)).toHaveLength(5);
  });

  it('never runs past the end of the range asked for', () => {
    const windows = windowsOf(query, 7);
    expect(windows.at(-1)?.endDate).toBe('2026-10-31');
  });

  it('crosses every origin with every destination', () => {
    const windows = windowsOf(
      { ...query, origins: ['SFO', 'OAK'], destinations: ['PEK', 'PVG'], endDate: '2026-10-01' },
      30,
    );
    expect(windows).toHaveLength(4);
  });

  it('skips a route to itself, which an expanded metro area can produce', () => {
    const windows = windowsOf(
      { ...query, origins: ['SFO', 'PEK'], destinations: ['PEK'], endDate: '2026-10-01' },
      30,
    );
    expect(windows).toHaveLength(1);
    expect(windows[0]?.origin).toBe('SFO');
  });
});

describe('cheapestDates', () => {
  const day = (date: string, mileageCost: number, cabin: 'J' | 'F'): AwardCalendarDay => ({
    origin: 'SFO',
    destination: 'PEK',
    date,
    cabin,
    mileageCost,
    taxesCents: 560,
  });

  it('picks the cheapest dates to spend detail fetches on', () => {
    const dates = cheapestDates(
      [day('2026-10-01', 90_000, 'J'), day('2026-10-02', 70_000, 'J'), day('2026-10-03', 80_000, 'J')],
      2,
    );
    expect(dates).toEqual(['2026-10-02', '2026-10-03']);
  });

  it('budgets per cabin, so a rare first-class date is not crowded out by cheap business', () => {
    const dates = cheapestDates(
      [
        day('2026-10-01', 70_000, 'J'),
        day('2026-10-02', 71_000, 'J'),
        day('2026-10-09', 250_000, 'F'),
      ],
      1,
    );
    expect(dates).toContain('2026-10-09');
  });

  it('always details a date the airline itself marks as a low', () => {
    const dates = cheapestDates(
      [
        day('2026-10-01', 70_000, 'J'),
        { ...day('2026-10-20', 99_000, 'J'), flaggedLowest: true },
      ],
      1,
    );
    expect(dates).toEqual(['2026-10-01', '2026-10-20']);
  });

  it('returns nothing when the sweep found nothing', () => {
    expect(cheapestDates([], 3)).toEqual([]);
  });
});

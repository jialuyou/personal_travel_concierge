import { describe, expect, it } from 'vitest';
import type { AwardCalendarDay } from '../../model.js';
import { datesWorthDetailing, monthWindowsOf, windowsOf } from './provider.js';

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

describe('monthWindowsOf', () => {
  it('asks for one month as one window', () => {
    expect(monthWindowsOf(query)).toEqual([
      { origin: 'SFO', destination: 'PEK', startDate: '2026-10-01', endDate: '2026-10-31' },
    ]);
  });

  it('splits a range that straddles a month boundary', () => {
    const windows = monthWindowsOf({ ...query, startDate: '2026-10-20', endDate: '2026-12-05' });
    expect(windows.map((window) => [window.startDate, window.endDate])).toEqual([
      ['2026-10-20', '2026-10-31'],
      ['2026-11-01', '2026-11-30'],
      ['2026-12-01', '2026-12-05'],
    ]);
  });

  /**
   * The clipping is the part that matters. A window is what coverage is
   * recorded from, so one running to the 31st when the query stopped on the
   * 20th claims eleven days nobody asked about — and change detection reads a
   * known award on any of them as withdrawn.
   */
  it('clips to the query rather than to the month it prices', () => {
    const windows = monthWindowsOf({ ...query, startDate: '2026-10-12', endDate: '2026-10-20' });
    expect(windows).toEqual([
      { origin: 'SFO', destination: 'PEK', startDate: '2026-10-12', endDate: '2026-10-20' },
    ]);
  });

  it('handles February without inventing a 31st', () => {
    const windows = monthWindowsOf({ ...query, startDate: '2028-02-01', endDate: '2028-03-01' });
    expect(windows.map((window) => window.endDate)).toEqual(['2028-02-29', '2028-03-01']);
  });

  it('crosses every origin with every destination, skipping a route to itself', () => {
    const windows = monthWindowsOf({
      ...query,
      origins: ['SFO', 'PEK'],
      destinations: ['PEK', 'PVG'],
    });
    expect(windows).toHaveLength(3);
  });
});

describe('datesWorthDetailing', () => {
  const day = (date: string, mileageCost: number, cabin: 'J' | 'F'): AwardCalendarDay => ({
    origin: 'SFO',
    destination: 'PEK',
    date,
    cabin,
    mileageCost,
    taxesCents: 560,
  });

  it('picks the cheapest dates to spend detail fetches on', () => {
    const dates = datesWorthDetailing(
      [day('2026-10-01', 90_000, 'J'), day('2026-10-02', 70_000, 'J'), day('2026-10-03', 80_000, 'J')],
      2,
    );
    expect(dates).toEqual(['2026-10-02', '2026-10-03']);
  });

  it('budgets per cabin, so a rare first-class date is not crowded out by cheap business', () => {
    const dates = datesWorthDetailing(
      [
        day('2026-10-01', 70_000, 'J'),
        day('2026-10-02', 71_000, 'J'),
        day('2026-10-09', 250_000, 'F'),
      ],
      1,
    );
    expect(dates).toContain('2026-10-09');
  });

  /**
   * The real October this was written against: one Saver date at 100,000 miles
   * and the rest of the month at 448,500 and up. Detailing the next-cheapest
   * three cost three page loads to answer "is it nonstop?" about fares that a
   * saver-only reader discards either way.
   */
  it('spends the budget on marked-down dates alone when there are any', () => {
    const dates = datesWorthDetailing(
      [
        { ...day('2026-10-01', 100_000, 'J'), flaggedLowest: true, fareLabel: 'Saver' },
        day('2026-10-07', 448_500, 'J'),
        day('2026-10-13', 448_500, 'J'),
        day('2026-10-14', 448_500, 'J'),
      ],
      4,
    );
    expect(dates).toEqual(['2026-10-01']);
  });

  it('recognises a saver label even without the calendar flag', () => {
    const dates = datesWorthDetailing(
      [
        { ...day('2026-10-08', 120_000, 'J'), fareLabel: 'Business Saver' },
        day('2026-10-09', 90_000, 'J'),
      ],
      2,
    );
    expect(dates).toEqual(['2026-10-08']);
  });

  /**
   * Without a marked-down date the two readers want opposite things, so the
   * caller says which it is: someone watching for any award still wants the
   * cheapest few looked at, while a saver-only reader would throw all of them
   * away and should not pay for the page loads.
   */
  it('falls back to the cheapest when nothing is marked down', () => {
    const days = [day('2026-10-07', 448_500, 'J'), day('2026-10-13', 490_500, 'J')];
    expect(datesWorthDetailing(days, 1)).toEqual(['2026-10-07']);
    expect(datesWorthDetailing(days, 1, { discountedOnly: true })).toEqual([]);
  });

  it('returns nothing when the sweep found nothing', () => {
    expect(datesWorthDetailing([], 3)).toEqual([]);
  });
});

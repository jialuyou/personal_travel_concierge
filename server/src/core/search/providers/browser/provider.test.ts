import { describe, expect, it } from 'vitest';
import type { Page } from 'playwright';
import type { AwardCalendarDay, AwardOffer, AwardSearchQuery } from '../../model.js';
import { createLogger } from '../../../../logger.js';
import type { BrowserSession } from './session.js';
import {
  BrowserAwardProvider,
  datesWorthDetailing,
  monthWindowsOf,
  windowsOf,
  type Leg,
  type RouteWindow,
} from './provider.js';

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

/**
 * Enough of a browser to run `search()` against: a page whose every awaited
 * response is the payload the test handed it, and a session that hands out that
 * page. The parsers are stubs, so what these tests are about is which requests
 * the provider decides to make — the one thing no unit test of a pure helper
 * can reach.
 */
class StubProvider extends BrowserAwardProvider {
  readonly id = 'stub';
  readonly displayName = 'Stub';
  protected readonly program = 'stub';

  readonly swept: RouteWindow[] = [];
  readonly detailed: Leg[] = [];
  calendarDays: AwardCalendarDay[] = [];
  itineraries: AwardOffer[] = [];
  detailFails = false;

  constructor(overrides: { calendarDays?: AwardCalendarDay[]; itineraries?: AwardOffer[] } = {}) {
    const page = {
      waitForResponse: () => Promise.resolve({ json: () => Promise.resolve({}) }),
    } as unknown as Page;
    super({
      session: {
        withPage: <T>(fn: (page: Page) => Promise<T>): Promise<T> => fn(page),
        recycle: (): Promise<void> => Promise.resolve(),
      } as unknown as BrowserSession,
      log: createLogger('silent', false),
      delayMs: 0,
    });
    this.calendarDays = overrides.calendarDays ?? [];
    this.itineraries = overrides.itineraries ?? [];
  }

  protected openCalendar(_page: Page, window: RouteWindow): Promise<void> {
    this.swept.push(window);
    return Promise.resolve();
  }
  protected matchesCalendar(): boolean {
    return true;
  }
  protected parseCalendar(): AwardCalendarDay[] {
    return this.calendarDays;
  }

  protected openDetail(_page: Page, leg: Leg): Promise<void> {
    if (this.detailFails) return Promise.reject(new Error('timeout'));
    this.detailed.push(leg);
    return Promise.resolve();
  }
  protected matchesDetail(): boolean {
    return true;
  }
  protected parseDetail(): AwardOffer[] {
    return this.itineraries;
  }
}

const offer = (flightDate: string): AwardOffer => ({
  provider: 'stub',
  program: 'stub',
  origin: 'SFO',
  destination: 'SHE',
  flightDate,
  cabin: 'J',
  mileageCost: 90_000,
  taxesCents: 560,
  remainingSeats: 2,
  direct: false,
  airlines: ['UA'],
  fidelity: 'itinerary',
  fareLabel: 'Saver',
});

describe('BrowserAwardProvider.search', () => {
  const oneDay: AwardSearchQuery = {
    origins: ['SFO'],
    destinations: ['SHE'],
    cabins: ['J'],
    programs: [],
    startDate: '2026-10-21',
    endDate: '2026-10-21',
  };

  /**
   * The reason this branch exists. United's award calendar prices SFO–PEK and
   * reports nothing whatsoever for SFO–SHE, while asking it about a single date
   * returns real partner space. Since the calendar is what nominates dates to
   * detail, sweeping first on such a route searches a month to learn nothing
   * and then declines to look at the day actually being asked about.
   */
  it('asks about a single-date window directly, without sweeping a calendar', async () => {
    const provider = new StubProvider({ itineraries: [offer('2026-10-21')] });

    const result = await provider.search(oneDay);

    expect(provider.swept).toEqual([]);
    expect(provider.detailed).toEqual([
      { origin: 'SFO', destination: 'SHE', date: '2026-10-21' },
    ]);
    expect(result.offers).toHaveLength(1);
    expect(result.callsUsed).toBe(1);
  });

  it('still sweeps the calendar first when a window spans more than a day', async () => {
    const provider = new StubProvider({
      calendarDays: [
        { origin: 'SFO', destination: 'SHE', date: '2026-10-21', cabin: 'J', mileageCost: 90_000, taxesCents: 560 },
      ],
    });

    await provider.search({ ...oneDay, endDate: '2026-10-31' });

    expect(provider.swept).toHaveLength(1);
    expect(provider.detailed.map((leg) => leg.date)).toEqual(['2026-10-21']);
  });

  /**
   * A date that could not be read is not a date with nothing on it, and on a
   * route reached only by single-date searches there is no calendar price left
   * behind to hint otherwise.
   */
  it('reports a failed single-date search rather than calling the day empty', async () => {
    const provider = new StubProvider();
    provider.detailFails = true;

    await expect(provider.search(oneDay)).rejects.toThrow(/every search failed/);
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

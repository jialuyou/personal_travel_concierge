/**
 * United MileagePlus award availability, read from united.com.
 *
 * United shows partner Star Alliance space — ANA, Singapore, EVA, Lufthansa,
 * Asiana, Air China — so one integration covers far more than United's own
 * metal. That breadth is why it is the first real source.
 */

import type { Page } from 'playwright';
import type { AwardCalendarDay, AwardOffer, Cabin } from '../../model.js';
import { BrowserAwardProvider, type Leg, type RouteWindow } from '../browser/provider.js';
import { addDays } from '../../dates.js';
import { parseUnited, parseUnitedCalendar } from './parse.js';

/** The XHR the results page makes to United's own backend. */
const RESULTS_ENDPOINT = '/api/flight/FetchFlights';

/**
 * Query parameters copied from a working award search rather than guessed.
 * `at=1` is the award-travel switch: without it the page prices in dollars and
 * the payload carries no mileage at all. `clm` is the calendar length in days,
 * which is what makes a whole month cost one page load instead of thirty.
 */
function searchUrl(origin: string, destination: string, date: string, calendarDays: number): string {
  const params = new URLSearchParams({
    f: origin,
    t: destination,
    d: date,
    tt: '1', // one way
    at: '1', // award travel
    sc: '7',
    act: '2',
    px: '1', // one passenger
    taxng: '1',
    newHP: 'True',
    clm: String(calendarDays),
    st: 'bestmatches',
  });
  return `https://www.united.com/en/us/fsr/choose-flights?${params.toString()}`;
}

export class UnitedProvider extends BrowserAwardProvider {
  readonly id = 'united';
  readonly displayName = 'United MileagePlus';
  protected readonly program = 'united';

  /**
   * The calendar spans dates either side of the anchor, so the anchor sits in
   * the middle of the window rather than at its start.
   */
  protected async openCalendar(page: Page, window: RouteWindow): Promise<void> {
    const span = this.#spanOf(window);
    const anchor = addDays(window.startDate, Math.floor(span / 2));
    await page.goto(searchUrl(window.origin, window.destination, anchor, 30), {
      waitUntil: 'commit',
    });
  }

  protected matchesCalendar(url: string): boolean {
    return url.includes(RESULTS_ENDPOINT);
  }

  protected parseCalendar(
    payload: unknown,
    window: RouteWindow,
    cabins: readonly Cabin[],
  ): AwardCalendarDay[] {
    return parseUnitedCalendar(payload, {
      origin: window.origin,
      destination: window.destination,
      cabins,
      // The strip reflects whichever cabin the page is filtered to. Business
      // is the one worth monitoring, and the one a request without an explicit
      // cabin should be read as.
      assumedCabin: cabins.includes('J') || cabins.length === 0 ? 'J' : (cabins[0] ?? 'J'),
      startDate: window.startDate,
      endDate: window.endDate,
    });
  }

  /** Same page, anchored on the one date, which returns that day's itineraries. */
  protected async openDetail(page: Page, leg: Leg): Promise<void> {
    await page.goto(searchUrl(leg.origin, leg.destination, leg.date, 7), { waitUntil: 'commit' });
  }

  protected matchesDetail(url: string): boolean {
    return url.includes(RESULTS_ENDPOINT);
  }

  protected parseDetail(payload: unknown, leg: Leg, cabins: readonly Cabin[]): AwardOffer[] {
    return parseUnited(payload, {
      cabins,
      origin: leg.origin,
      destination: leg.destination,
    });
  }

  #spanOf(window: RouteWindow): number {
    const start = Date.parse(`${window.startDate}T00:00:00Z`);
    const end = Date.parse(`${window.endDate}T00:00:00Z`);
    return Math.round((end - start) / 86_400_000) + 1;
  }
}

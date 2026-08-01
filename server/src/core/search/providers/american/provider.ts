/**
 * American AAdvantage award availability, read from aa.com.
 *
 * American differs from United in two ways that shape everything here.
 *
 * Its search cannot be deep-linked. A results URL looks like
 * `/booking/choose-flights/1?sid=<uuid>`: the origin, destination and date
 * live in a server-side session created by submitting the form, so this
 * provider drives the home page rather than navigating to a constructed URL.
 *
 * And its flexible-date strip covers about a week, not a month. That makes a
 * sweep roughly four times as expensive per day of coverage as United's, which
 * is why calendarSpanDays is set to 7 where United uses 30.
 */

import type { Page } from 'playwright';
import type { AwardCalendarDay, AwardOffer, Cabin } from '../../model.js';
import {
  BrowserAwardProvider,
  type BrowserProviderOptions,
  type Leg,
  type RouteWindow,
} from '../browser/provider.js';
import { parseAmerican, parseAmericanCalendar } from './parse.js';

/** The XHR the results page makes to American's own backend. */
const RESULTS_ENDPOINT = '/booking/api/search/itinerary';

const HOME = 'https://www.aa.com/booking/find-flights';

export class AmericanProvider extends BrowserAwardProvider {
  readonly id = 'american';
  readonly displayName = 'American AAdvantage';
  protected readonly program = 'american';

  constructor(options: BrowserProviderOptions) {
    // A week per sweep, matching what the strip actually returns.
    super({ ...options, calendarSpanDays: options.calendarSpanDays ?? 7 });
  }

  protected async openCalendar(page: Page, window: RouteWindow): Promise<void> {
    await this.#submitSearch(page, window.origin, window.destination, window.startDate);
  }

  protected matchesCalendar(url: string): boolean {
    return url.includes(RESULTS_ENDPOINT);
  }

  protected parseCalendar(
    payload: unknown,
    window: RouteWindow,
    cabins: readonly Cabin[],
  ): AwardCalendarDay[] {
    return parseAmericanCalendar(payload, {
      origin: window.origin,
      destination: window.destination,
      cabins,
      assumedCabin: cabins.includes('J') || cabins.length === 0 ? 'J' : (cabins[0] ?? 'J'),
      startDate: window.startDate,
      endDate: window.endDate,
    });
  }

  protected async openDetail(page: Page, leg: Leg): Promise<void> {
    await this.#submitSearch(page, leg.origin, leg.destination, leg.date);
  }

  protected matchesDetail(url: string): boolean {
    return url.includes(RESULTS_ENDPOINT);
  }

  protected parseDetail(payload: unknown, leg: Leg, cabins: readonly Cabin[]): AwardOffer[] {
    return parseAmerican(payload, {
      cabins,
      origin: leg.origin,
      destination: leg.destination,
    });
  }

  /**
   * Fills and submits the booking form.
   *
   * Selectors are the fragile part and are written as a list of candidates per
   * field, since American ships more than one form layout. `Redeem miles` is
   * the switch that matters most: without it the results are cash fares, which
   * parse to nothing and look identical to a broken search.
   */
  async #submitSearch(
    page: Page,
    origin: string,
    destination: string,
    date: string,
  ): Promise<void> {
    await page.goto(HOME, { waitUntil: 'domcontentloaded' });

    await this.#fill(page, ['#reservationFlightSearchForm\\.originAirport', '#orignAirport', 'input[name="originAirport"]'], origin);
    await this.#fill(page, ['#reservationFlightSearchForm\\.destinationAirport', '#destinationAirport', 'input[name="destinationAirport"]'], destination);

    // One way, so only a departure date is required.
    await this.#click(page, ['#flightSearchForm\\.tripType\\.oneWay', 'input[value="oneWay"]', 'label[for="oneWay"]']);
    await this.#click(page, ['#flightSearchForm\\.tripType\\.redeemMiles', 'input[name="redeemMiles"]', 'label[for="redeemMiles"]']);

    await this.#fill(page, ['#aa-leavingOn', 'input[name="departDate"]', '#departDate'], formatDate(date));

    await this.#click(page, ['#flightSearchForm\\.button\\.reSubmit', 'button[type="submit"]', '#search-flights']);
  }

  async #fill(page: Page, selectors: string[], value: string): Promise<void> {
    for (const selector of selectors) {
      const field = page.locator(selector).first();
      if ((await field.count()) === 0) continue;
      await field.fill(value);
      return;
    }
    throw new Error(`no matching field for ${selectors[0] ?? 'unknown'}`);
  }

  async #click(page: Page, selectors: string[]): Promise<void> {
    for (const selector of selectors) {
      const target = page.locator(selector).first();
      if ((await target.count()) === 0) continue;
      await target.click();
      return;
    }
    // Not fatal on its own: a layout may default to the state we wanted.
    this.log.debug({ selectors }, 'no matching control; continuing');
  }
}

/** American's date field expects MM/DD/YYYY, not ISO. */
function formatDate(iso: string): string {
  const [year, month, day] = iso.split('-');
  return `${month ?? ''}/${day ?? ''}/${year ?? ''}`;
}

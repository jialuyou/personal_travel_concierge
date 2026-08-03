/**
 * Shared machinery for providers that drive an airline's own website.
 *
 * The shape of this class comes from one observation about how airline award
 * search actually works. A flexible-date view prices a whole month in a single
 * page load, but tells you only what each date costs. A single date's results
 * cost another load and add the things that decide whether an award is worth
 * having: seat counts, operating carrier, whether it is a saver fare, whether
 * the premium cabin is only half the journey.
 *
 * So searching happens in two phases. The calendar sweep is the monitoring
 * loop and is cheap enough to run hourly. Itinerary fetches are enrichment,
 * spent only on the handful of dates that look worth acting on. A month-long
 * job costs one load plus a few, rather than thirty.
 */

import type { Page } from 'playwright';
import type { Logger } from '../../../../logger.js';
import type {
  AwardCalendarDay,
  AwardOffer,
  AwardSearchQuery,
  AwardSearchResult,
  Cabin,
} from '../../model.js';
import { ProviderUnavailableError, type SearchProvider } from '../../provider.js';
import { addDays, addMonths, endOfMonth, startOfMonth } from '../../dates.js';
import { captureJson } from './capture.js';
import type { BrowserSession } from './session.js';
import { isSaverFare } from '../../fares.js';

/** A route and a date span an airline can price in one calendar request. */
export interface RouteWindow {
  origin: string;
  destination: string;
  startDate: string;
  endDate: string;
}

/** A route and a single date, the unit of an itinerary request. */
export interface Leg {
  origin: string;
  destination: string;
  date: string;
}

export interface BrowserProviderOptions {
  session: BrowserSession;
  log: Logger;
  /** Calendar span per request. United accepts 30 via its clm parameter. */
  calendarSpanDays?: number;
  /**
   * How many of the cheapest dates per window get an itinerary fetch. This is
   * a spending limit, not a filter on what gets reported: every calendar price
   * is returned either way.
   */
  detailDatesPerWindow?: number;
  /** Ceiling on total page loads per run, across both phases. */
  maxPageLoadsPerRun?: number;
  /** Pause between page loads, to stay in the range of ordinary traffic. */
  delayMs?: number;
  /**
   * How long to wait for the calendar payload.
   *
   * Deliberately generous, and much longer than the itinerary budget below.
   * This one response is a whole month of prices and the thing the run exists
   * to get: losing it costs the month, while waiting longer for it costs only
   * time on a schedule that runs every couple of hours. The two used to share
   * a single default, which meant the cheap request set the price of the
   * expensive one.
   */
  calendarTimeoutMs?: number;
  /**
   * How long to wait for one date's itineraries. Shorter on purpose — it is
   * one date among several, the calendar price for it has already been
   * reported, and a slow one should not eat the budget for the rest.
   */
  detailTimeoutMs?: number;
}

/** Splits a query into route-and-month windows, the unit a calendar answers. */
export function windowsOf(query: AwardSearchQuery, spanDays: number): RouteWindow[] {
  return routesOf(query).flatMap(({ origin, destination }) => {
    const windows: RouteWindow[] = [];
    for (let start = query.startDate; start <= query.endDate; start = addDays(start, spanDays)) {
      const last = addDays(start, spanDays - 1);
      windows.push({
        origin,
        destination,
        startDate: start,
        endDate: last > query.endDate ? query.endDate : last,
      });
    }
    return windows;
  });
}

/**
 * Splits a query into calendar months, clipped to what was actually asked for.
 *
 * For airlines whose flexible-date search takes a month rather than a date.
 * The clipping matters more than it looks: a window is what coverage is
 * recorded from, so a window running to the 31st when the query stopped on the
 * 20th would record eleven days as searched-and-empty that nobody asked about,
 * and change detection would read a known award on one of them as withdrawn.
 */
export function monthWindowsOf(query: AwardSearchQuery): RouteWindow[] {
  return routesOf(query).flatMap(({ origin, destination }) => {
    const windows: RouteWindow[] = [];
    for (
      let month = startOfMonth(query.startDate);
      month <= query.endDate;
      month = addMonths(month, 1)
    ) {
      const last = endOfMonth(month);
      windows.push({
        origin,
        destination,
        startDate: month < query.startDate ? query.startDate : month,
        endDate: last > query.endDate ? query.endDate : last,
      });
    }
    return windows;
  });
}

/** Every route in a query, skipping the pairs that go nowhere. */
function routesOf(query: AwardSearchQuery): Array<{ origin: string; destination: string }> {
  return query.origins.flatMap((origin) =>
    query.destinations
      .filter((destination) => destination !== origin)
      .map((destination) => ({ origin, destination })),
  );
}

/**
 * The cheapest dates in a sweep, one list per cabin so a rare first-class
 * price is never crowded out by cheaper economy dates.
 */
export function datesWorthDetailing(
  days: readonly AwardCalendarDay[],
  perCabin: number,
  { discountedOnly = false }: { discountedOnly?: boolean } = {},
): string[] {
  const byCabin = new Map<Cabin, AwardCalendarDay[]>();
  for (const day of days) {
    const bucket = byCabin.get(day.cabin);
    if (bucket === undefined) byCabin.set(day.cabin, [day]);
    else bucket.push(day);
  }

  const chosen = new Set<string>();
  for (const bucket of byCabin.values()) {
    const discounted = bucket.filter(isDiscounted);

    // Days the airline itself marks down come first, and when there are any,
    // they are the only ones worth the budget. A real October made the case:
    // one Saver date at 100,000 miles and the rest of the month at 448,500 and
    // above, where detailing the "next cheapest" three meant three page loads
    // on fares that could never clear a Saver filter.
    const candidates = discounted.length > 0 ? discounted : discountedOnly ? [] : bucket;

    const ranked = [...candidates].sort((a, b) => a.mileageCost - b.mileageCost);
    for (const day of ranked.slice(0, perCabin)) chosen.add(day.date);
  }
  return [...chosen].sort();
}

/**
 * Whether the calendar itself says this date is priced low — either flagged as
 * the month's cheapest, or labelled with an award level that counts as saver.
 */
function isDiscounted(day: AwardCalendarDay): boolean {
  return day.flaggedLowest === true || isSaverFare(day.fareLabel);
}

/**
 * Read through a call rather than inline, because a run spends most of its
 * time awaiting page loads and the flag is expected to change underneath it.
 * Testing the property directly lets the compiler narrow it once and treat
 * every later check as dead.
 */
const aborted = (signal?: AbortSignal): boolean => signal?.aborted === true;

/**
 * Playwright errors carry a long multi-line trace of what the browser was
 * doing. Only the first line names the failure, and that is what belongs in a
 * run record someone will read.
 */
function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.message.split('\n')[0]?.trim() ?? error.name;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export abstract class BrowserAwardProvider implements SearchProvider {
  abstract readonly id: string;
  abstract readonly displayName: string;
  /** Loyalty program these results are priced in. */
  protected abstract readonly program: string;

  protected readonly session: BrowserSession;
  protected readonly log: Logger;
  readonly #spanDays: number;
  readonly #detailDates: number;
  readonly #maxLoads: number;
  readonly #delayMs: number;
  readonly #calendarTimeoutMs: number;
  readonly #detailTimeoutMs: number;

  constructor({
    session,
    log,
    calendarSpanDays = 30,
    detailDatesPerWindow = 4,
    maxPageLoadsPerRun = 60,
    delayMs = 3_000,
    calendarTimeoutMs = 120_000,
    detailTimeoutMs = 45_000,
  }: BrowserProviderOptions) {
    this.session = session;
    this.log = log;
    this.#spanDays = calendarSpanDays;
    this.#detailDates = detailDatesPerWindow;
    this.#maxLoads = maxPageLoadsPerRun;
    this.#delayMs = delayMs;
    this.#calendarTimeoutMs = calendarTimeoutMs;
    this.#detailTimeoutMs = detailTimeoutMs;
  }

  /**
   * How this airline's calendar carves up a query.
   *
   * A fixed span of days by default, which is what a strip centred on a date
   * gives you. United overrides it, because its flexible-date search asks for a
   * month by name and there is no date to centre anything on. Estimating and
   * searching both come through here so the two can never disagree — an
   * estimate is a spending limit, and one that counts different windows from
   * the search it is meant to bound is worse than none.
   */
  protected windows(query: AwardSearchQuery): RouteWindow[] {
    return windowsOf(query, this.#spanDays);
  }

  /**
   * Gets the page to the flexible-date award results for a window.
   *
   * An action rather than a URL, because the two airlines differ exactly here.
   * United encodes the whole search in query parameters and can be navigated
   * to directly. American puts the search behind a server-side session id and
   * has to be driven through its form. Anything that only returned a string
   * would fit one and not the other.
   */
  protected abstract openCalendar(
    page: Page,
    window: RouteWindow,
    cabins: readonly Cabin[],
  ): Promise<void>;
  protected abstract matchesCalendar(url: string): boolean;
  protected abstract parseCalendar(
    payload: unknown,
    window: RouteWindow,
    cabins: readonly Cabin[],
  ): AwardCalendarDay[];

  /** Gets the page to the results for one date. */
  protected abstract openDetail(page: Page, leg: Leg, cabins: readonly Cabin[]): Promise<void>;
  protected abstract matchesDetail(url: string): boolean;
  protected abstract parseDetail(
    payload: unknown,
    leg: Leg,
    cabins: readonly Cabin[],
  ): AwardOffer[];

  estimateCalls(query: AwardSearchQuery): number {
    if (!this.#appliesTo(query)) return 0;
    const windows = this.windows(query).length;
    return Math.min(windows * (1 + this.#detailDates), this.#maxLoads);
  }

  /** A program-restricted query that excludes this airline is not our work. */
  #appliesTo(query: AwardSearchQuery): boolean {
    return query.programs.length === 0 || query.programs.includes(this.program);
  }

  /**
   * Anything the session needs once before searching — signing in, typically.
   *
   * Its own step rather than part of the first sweep, because a sweep runs
   * inside a response capture with a timeout sized for a search: signing in
   * there spent that budget on the login and failed waiting for a calendar
   * nobody had asked for yet. Doing it once per search also stops each window
   * re-checking a session that has not changed.
   */
  protected prepare(_page: Page): Promise<void> {
    return Promise.resolve();
  }

  async search(query: AwardSearchQuery, signal?: AbortSignal): Promise<AwardSearchResult> {
    if (!this.#appliesTo(query)) return { offers: [], callsUsed: 0 };

    await this.session.withPage(async (page) => this.prepare(page));

    const windows = this.windows(query);
    const offers: AwardOffer[] = [];
    let callsUsed = 0;
    let consecutiveFailures = 0;
    // Tracked so that "found nothing" and "could not look" stay distinguishable
    // at the end. Reporting a blocked scrape as an empty result is how a
    // monitor goes quiet without anyone noticing.
    let attempts = 0;
    let attemptFailures = 0;
    let lastFailure: unknown;
    const problems: string[] = [];

    const guard = async (): Promise<void> => {
      consecutiveFailures += 1;
      // Isolated flakiness is normal; a run of failures means we are blocked
      // or the payload has moved, and continuing is just a slow way of
      // hammering the airline for nothing.
      if (consecutiveFailures >= 3) {
        await this.session.recycle();
        throw new ProviderUnavailableError(
          this.id,
          `${consecutiveFailures} consecutive failures; aborting run`,
        );
      }
    };

    for (const window of windows) {
      if (aborted(signal) || callsUsed >= this.#maxLoads) break;

      // A window covering one day is asked about directly, and this is not
      // merely an optimisation that saves a page load.
      //
      // The calendar is the only thing that nominates dates to detail, so a
      // route the airline's month view does not cover cannot produce a single
      // itinerary fetch however much award space it has. United's award
      // calendar prices SFO–PEK and reports nothing at all for SFO–SHE — no
      // error, thirty-five days, every fare zero — while asking it about one
      // date returns real partner space on the same route. Sweeping first
      // would search a month to learn nothing and then decline to look.
      if (window.startDate === window.endDate) {
        attempts += 1;
        try {
          if (callsUsed > 0) await sleep(this.#delayMs);
          offers.push(
            ...(await this.#detail(
              { origin: window.origin, destination: window.destination, date: window.startDate },
              query.cabins,
            )),
          );
          consecutiveFailures = 0;
        } catch (error: unknown) {
          attemptFailures += 1;
          lastFailure = error;
          this.log.warn({ provider: this.id, window, err: error }, 'single-date search failed');
          problems.push(
            `could not read itineraries for ${window.origin}–${window.destination} on ` +
              `${window.startDate}: ${describe(error)}`,
          );
          await guard();
        } finally {
          callsUsed += 1;
        }
        continue;
      }

      let days: AwardCalendarDay[] = [];
      attempts += 1;
      try {
        if (callsUsed > 0) await sleep(this.#delayMs);
        days = await this.#sweep(window, query.cabins);
        consecutiveFailures = 0;
      } catch (error: unknown) {
        attemptFailures += 1;
        lastFailure = error;
        this.log.warn({ provider: this.id, window, err: error }, 'calendar sweep failed');
        await guard();
      } finally {
        callsUsed += 1;
      }

      // Reported immediately at calendar fidelity. If every itinerary fetch
      // below fails, the run still surfaces the price that moved, which is
      // the part worth waking someone up for.
      offers.push(...days.map((day) => this.#fromCalendar(day)));

      const dates = datesWorthDetailing(days, this.#detailDates, {
        discountedOnly: query.saverOnly === true,
      });
      // Which of them the airline itself marked down, so a lost fetch can say
      // whether what went unread was a bargain or the least bad of a bad month.
      const markedDown = new Set(days.filter(isDiscounted).map((day) => day.date));

      // Said aloud because a run leaves no other trace of it. What survives in
      // the database is which dates were opened, never which were considered,
      // and the difference is the whole of why a month sweep spends its budget
      // where it does — a question that has already had to be answered by
      // inference from residue.
      this.log.info(
        {
          provider: this.id,
          window: `${window.origin}–${window.destination} ${window.startDate}`,
          priced: days.length,
          markedDown: [...markedDown].sort(),
          opening: dates,
          budget: this.#maxLoads - callsUsed,
          saverOnly: query.saverOnly === true,
        },
        'calendar swept; choosing which dates to open',
      );
      for (const date of dates) {
        if (aborted(signal) || callsUsed >= this.#maxLoads) break;
        const leg = { origin: window.origin, destination: window.destination, date };

        try {
          await sleep(this.#delayMs);
          const detailed = await this.#detail(leg, query.cabins);
          consecutiveFailures = 0;
          if (detailed.length > 0) {
            // Replace the calendar placeholders for this date with the real thing.
            for (let index = offers.length - 1; index >= 0; index -= 1) {
              const offer = offers[index];
              if (
                offer !== undefined &&
                offer.fidelity === 'calendar' &&
                offer.flightDate === date &&
                offer.origin === leg.origin &&
                offer.destination === leg.destination
              ) {
                offers.splice(index, 1);
              }
            }
            offers.push(...detailed);
          }
        } catch (error: unknown) {
          this.log.warn({ provider: this.id, leg, err: error }, 'itinerary fetch failed');
          // The calendar knows a price; only an itinerary knows whether it is
          // nonstop. So losing this fetch on a marked-down date leaves the one
          // question the run exists to answer unanswered, and the calendar
          // placeholder that survives cannot satisfy a nonstop filter — the
          // date drops out of the report indistinguishably from a date with
          // nothing on it. Said aloud, because the run still succeeds.
          problems.push(
            `could not read itineraries for ${markedDown.has(date) ? 'the marked-down ' : ''}` +
              `${leg.origin}–${leg.destination} on ${date}, so its nonstop availability is ` +
              `unknown: ${describe(error)}`,
          );
          await guard();
        } finally {
          callsUsed += 1;
        }
      }
    }

    // Every attempt failed and nothing was collected: this provider did not
    // search, and saying so lets the run record why rather than reporting a
    // successful search that happened to find nothing.
    if (offers.length === 0 && attempts > 0 && attemptFailures === attempts) {
      throw new ProviderUnavailableError(this.id, `every search failed: ${describe(lastFailure)}`);
    }

    return { offers, callsUsed, problems };
  }

  /**
   * A calendar price as an offer. Seats, routing and carriers are unknown at
   * this fidelity, so they carry conservative placeholders rather than
   * flattering guesses.
   */
  #fromCalendar(day: AwardCalendarDay): AwardOffer {
    return {
      provider: this.id,
      program: this.program,
      origin: day.origin,
      destination: day.destination,
      flightDate: day.date,
      cabin: day.cabin,
      mileageCost: day.mileageCost,
      taxesCents: day.taxesCents,
      remainingSeats: 1,
      direct: false,
      airlines: [],
      fidelity: 'calendar',
      // Carried when the strip states it, because the award level survives the
      // loss of detail that everything else here suffers: a calendar knows
      // nothing about routing or seats, but it does know Saver from Standard.
      ...(day.fareLabel === undefined ? {} : { fareLabel: day.fareLabel }),
    };
  }

  async #sweep(window: RouteWindow, cabins: readonly Cabin[]): Promise<AwardCalendarDay[]> {
    return this.session.withPage(async (page) => {
      const payload = await captureJson<unknown>({
        page,
        matches: (response) => this.matchesCalendar(response.url()),
        trigger: () => this.openCalendar(page, window, cabins),
        timeoutMs: this.#calendarTimeoutMs,
      });
      return this.parseCalendar(payload, window, cabins);
    });
  }

  async #detail(leg: Leg, cabins: readonly Cabin[]): Promise<AwardOffer[]> {
    return this.session.withPage(async (page) => {
      const payload = await captureJson<unknown>({
        page,
        matches: (response) => this.matchesDetail(response.url()),
        trigger: () => this.openDetail(page, leg, cabins),
        timeoutMs: this.#detailTimeoutMs,
      });
      return this.parseDetail(payload, leg, cabins);
    });
  }
}

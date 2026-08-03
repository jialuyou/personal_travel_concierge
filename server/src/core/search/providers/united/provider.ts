/**
 * United MileagePlus award availability, read from united.com.
 *
 * United shows partner Star Alliance space — ANA, Singapore, EVA, Lufthansa,
 * Asiana, Air China — so one integration covers far more than United's own
 * metal. That breadth is why it is the first real source.
 *
 * The search is driven through the booking form rather than a constructed URL.
 * An earlier version built a `/fsr/choose-flights?...` link with the search in
 * query parameters; a live probe found that every such link redirects to the
 * home page, and captured 28 JSON responses that were all homepage content and
 * no availability. Whatever state that page needs is established by submitting
 * the form, so that is what this does — the same shape as
 * `american/provider.ts`, for the same reason.
 *
 * Every selector below is a guess until a probe confirms it. They are written
 * as candidate lists so that being wrong about one layout is survivable, but
 * `npm --workspace server run probe -- united SFO HND 2026-10-15` is what turns
 * them from guesses into knowledge.
 */

import type { Locator, Page } from 'playwright';
import type {
  AwardCalendarDay,
  AwardOffer,
  AwardSearchQuery,
  Cabin,
  CashFareQuery,
  CashItinerary,
} from '../../model.js';
import {
  BrowserAwardProvider,
  type BrowserProviderOptions,
  type Leg,
  type RouteWindow,
  monthWindowsOf,
} from '../browser/provider.js';
import { startOfMonth } from '../../dates.js';
import {
  clickFirst,
  ensureChecked,
  ensureUnchecked,
  fillFirst,
  findFirst,
  typeAhead,
} from '../browser/form.js';
import { assertSignedIn, type UnitedCredentials } from './signin.js';
import { parseUnited, parseUnitedCalendar } from './parse.js';
import { parseUnitedCashPage } from './cash.js';

/**
 * The two XHRs the results page makes, which are not the same call.
 *
 * Both were originally read as one, and the flexible-date strip was parsed out
 * of the itinerary response — which contains no strip, so the calendar found
 * nothing on a page that was displaying seven priced days at the time. They
 * arrive in this order too: itineraries first, the calendar a moment later.
 */
const ITINERARY_ENDPOINT = '/api/flight/FetchFlights';
const CALENDAR_ENDPOINT = '/api/flight/FetchAwardCalendar';

const HOME = 'https://www.united.com/en/us';

/** How long the cash results grid gets to render before it is read. */
const RESULTS_TIMEOUT_MS = 60_000;

/**
 * Proof that the results grid rendered. Written for screen readers, so it
 * outlives the hashed class names beside it.
 */
const RESULTS_MARKER = 'text=/Departing at /';

/**
 * How long to give the booking widget to render before calling it absent.
 *
 * Generous compared with the per-control timeout because it is doing different
 * work: `domcontentloaded` resolves when the HTML is parsed, which on this
 * page is well before the React app has drawn a form. Everything after this
 * gate can afford to be impatient.
 */
const FORM_TIMEOUT_MS = 20_000;

/**
 * How long to wait for an airport suggestion.
 *
 * Longer than a control needs because the menu is fetched rather than filtered:
 * it opens immediately with a heading and a link to the route map, and the
 * airports themselves land afterwards. Waiting for the menu rather than for the
 * entry is what makes this look instant and pick the wrong row.
 */
const AIRPORT_MENU_TIMEOUT_MS = 15_000;

/**
 * How far ahead United offers a month to search.
 *
 * The flexible-date menu holds a rolling twelve months from the current one,
 * read off the live form. A window past that has no option to select, and the
 * sweep says so rather than searching some other month by accident.
 */
const MONTHS_OFFERED = 12;

/**
 * The Book tab's panel, which every other selector here is resolved inside.
 *
 * Not a tidiness measure. The home page also carries an "Explore destinations"
 * map with its own airport box and its own suggestion list, and a page-wide
 * search reaches that one too: a probe typing into what it believed was the
 * booking form committed a suggestion belonging to the map and landed on
 * United's route map, three windows running, having never seen a date field.
 */
const BOOKING_PANEL = [
  '#bookFlightTab-panel',
  '[aria-labelledby="bookFlightTab"]',
  'form[name="bookFlightForm"]',
];

const ORIGIN_FIELD = [
  '#bookFlightOriginInput',
  'input[name="originAirport"]',
  'input[aria-label*="From" i]',
  '#origin',
];

const DESTINATION_FIELD = [
  '#bookFlightDestinationInput',
  'input[name="destinationAirport"]',
  'input[aria-label*="To" i]',
  '#destination',
];

/**
 * Fallbacks only. United's airport boxes name their own menu through
 * `aria-controls` — `#bookFlightOriginInput-menu` and its destination twin —
 * and `typeAhead` prefers that, because these patterns match the map widget's
 * menu just as happily as the booking form's.
 */
const AIRPORT_SUGGESTIONS = ['.atm-c-typeahead__list li', 'ul[id$="-menu"] li'];

const ONE_WAY_CONTROL = [
  '#radiofield-item-id-flightType-1',
  'input[name="flightType"][value="oneWay" i]',
  'input[value="oneway" i]',
];

/**
 * The award-travel switch. Without it the page prices in dollars and the
 * payload carries no mileage at all, which `parseUnited` turns into zero offers
 * — the exact shape of a quiet market. This is the one control whose absence
 * has to be treated as a failed search rather than a tolerable miss.
 */
const AWARD_TOGGLE = [
  '#award',
  'input[name="AwardTravel" i]',
  'input[aria-label*="Book with miles" i]',
];

/**
 * The flexible-date switch, and it does far more than widen the search.
 *
 * Ticked, United *removes* `#DepartDate_start` from the form altogether and
 * puts a month menu in its place: the search stops being "the 21st, and show me
 * a few days either side" and becomes "October". That is the search this
 * project actually wants — a whole month priced in one page load, which is the
 * calendar the owner was looking at when they described the product — and it
 * is roughly four times the coverage of the seven-day strip an unticked search
 * returns.
 *
 * Because it swaps the date control out, the two are set in step: this is
 * ticked for a sweep and unticked for an itinerary fetch, and either way it is
 * done *before* anything tries to fill in a date.
 */
const FLEXIBLE_DATES = [
  '#flexibleDates',
  'input[name="Flexible" i]',
  'input[aria-label*="Flexible dates" i]',
];

/**
 * "Choose your program", and it is the reason a correctly filled form sits
 * there doing nothing when *Find flights* is pressed.
 *
 * Its options are `0` "Choose your program", `1` "Regular or award travel",
 * `2` "Business travel" and `3` "Break from Business". Option `0` is a
 * placeholder, it is the default, and United refuses to submit while it is
 * selected — the refusal is a red *"Please enter a valid program."* below the
 * control, rendered by United's own script.
 *
 * That last detail is what makes this expensive to find. The select is not
 * marked `required`, so the browser considers the form entirely valid:
 * `checkValidity()` returns true, no field reports `valueMissing`, and the
 * click produces no navigation, no request and no exception. It presents
 * exactly like the typed-date bug and exactly like a bot block, which is where
 * the investigation went first, twice.
 */
const PROGRAM_SELECT = ['#corporateBooking', 'select[id*="corporate" i]'];

/** The option meaning "an ordinary booking", cash or award. */
const PROGRAM_LABEL = 'Regular or award travel';
const PROGRAM_VALUE = '1';

/** The placeholder that blocks the submit, kept apart to be checked against. */
const PROGRAM_UNSET = '0';

/**
 * The month menu, identified by the shape of its options rather than by any
 * attribute of its own — it has no name or label, and its id is a UUID minted
 * on each render. Its option values are first-of-month dates, `2026-10-01`, so
 * the `-01` suffix distinguishes it from `#cabinType`, whose options are `0`,
 * `1` and `2`, and from anything else on the panel.
 */
const MONTH_SELECT = 'select:has(option[value$="-01"])';

/**
 * Which of United's two mutually exclusive date controls a search is using.
 *
 * Modelled as one-or-the-other because on the page it genuinely is: ticking
 * flexible dates removes the date field and adds the month menu. Carrying both
 * a date and a month would invite filling in a control that is not there.
 */
export type SearchDates = { flexible: true; month: string } | { flexible: false; date: string };

/** What to ask the booking form for. */
export interface SearchForm {
  cabins: readonly Cabin[];
  when: SearchDates;
  /**
   * Price in miles. Set false to read cash fares instead, which is a different
   * question about the same flights: a business award is worth having only if
   * the companion seat beside it can be bought.
   */
  award?: boolean;
}

/**
 * The departure date, which is a datepicker rather than a text box.
 *
 * `#DepartDate_start` is one half of a range widget — the return leg is
 * `_end` — so the suffix is load-bearing and a bare `#DepartDate` matches
 * nothing.
 */
const DEPART_DATE_FIELD = [
  '#DepartDate_start',
  'input.atm-c-datepicker_input',
  'input[placeholder="Departure" i]',
];

/**
 * Several controls on this page are `type="submit"`, including ones in the
 * header and the destination map further down, so the label does the work and
 * the bare type is only a last resort.
 */
const SUBMIT_BUTTON = [
  'button[aria-label="Find flights" i]',
  'button:has-text("Find flights")',
  'button[type="submit"]',
];

/**
 * The cabin dropdown, read off the live form: `Economy`, `Premium economy`,
 * `Business or First`, valued `0`, `1`, `2`.
 *
 * Worth setting rather than filtering afterwards. Left alone the form searches
 * Economy, and a business-class monitor that quietly runs an economy search
 * finds no business space — which is indistinguishable from a route with none.
 */
const CABIN_CONTROL = [
  '#cabinType',
  'select[name="bookFlightModel.cabinType"]',
  'select[aria-label*="cabin" i]',
];

/**
 * The dropdown value to ask for, given the cabins being monitored.
 *
 * United offers no "any cabin" option, so a search has to commit to one, and
 * this picks the *best* cabin asked for. That is the right bias for what this
 * tool is: the premium cabins are the scarce ones worth watching, and a job
 * spanning economy and business would want a search each rather than a
 * compromise between them.
 *
 * Business and First share a single option, so a First-only search returns
 * both. `parseUnited` reads the real cabin back off each result and the query
 * filter drops what was not asked for.
 */
/**
 * The value United's month menu uses, which is the first of the month in ISO.
 *
 * Its options read `2026-10-01=Oct`, so the value is directly constructible and
 * the label is not worth matching on. The control carries no id, name or label
 * of its own — the id is a UUID regenerated on every render — so this string is
 * also how the control itself is found, which is a happy accident worth being
 * explicit about: the selector asks for the select that offers the month we
 * want, and a month United does not offer therefore matches nothing at all
 * rather than silently landing on the wrong one.
 */
export function monthValue(iso: string): string {
  return startOfMonth(iso);
}

export function cabinOption(cabins: readonly Cabin[]): string {
  if (cabins.some((cabin) => cabin === 'J' || cabin === 'F')) return '2';
  if (cabins.includes('W')) return '1';
  return '0';
}

/**
 * The option's visible text, preferred over its position because United ships
 * two different versions of this menu.
 *
 * A signed-out page offered three options, with `2` reading "Business or
 * First". A signed-in award search offers four: `2` Business and `3` First,
 * separately. So the numbers mean different cabins depending on the page, and
 * `cabinOption` alone would ask a four-option menu for Business when First was
 * wanted — quietly, since Business is a real cabin and the results look
 * perfectly plausible.
 *
 * Matching the label gets both right, and the number stays as the fallback:
 * "First" finds nothing on the three-option menu, which falls back to `2`,
 * which is the combined "Business or First" and correct there too.
 */
export function cabinLabel(cabins: readonly Cabin[]): string | undefined {
  if (cabins.includes('J')) return 'Business';
  if (cabins.includes('F')) return 'First';
  if (cabins.includes('W')) return 'Premium economy';
  return undefined;
}

export interface UnitedProviderOptions extends BrowserProviderOptions {
  /**
   * Optional. Absent means the provider relies entirely on a session captured
   * by `npm run login`, and says so rather than searching signed out.
   */
  credentials?: UnitedCredentials;
}

export class UnitedProvider extends BrowserAwardProvider {
  readonly id = 'united';
  readonly displayName = 'United MileagePlus';
  protected readonly program = 'united';

  readonly #credentials: UnitedCredentials | undefined;

  constructor(options: UnitedProviderOptions) {
    super(options);
    this.#credentials = options.credentials;
  }

  /**
   * A calendar month at a time, because that is the unit United's flexible-date
   * search accepts: a month menu, not a date. Windows are clipped to the query,
   * so asking about 12–20 October records coverage for those nine days and not
   * for the rest of the month the page happens to price.
   *
   * This replaces a fixed seven-day span whose width was a guess borrowed from
   * American, and it is roughly four times the coverage per page load.
   */
  /**
   * Signs in before the first search rather than in reaction to one.
   *
   * United shows a signed-out visitor a different booking form, not a refusal:
   * the programme menu the search cannot submit without is simply not there.
   * Discovering that from inside the form is how a dead session came to be
   * reported as "programme select not found" — a missing control, blamed two
   * steps downstream of the reason it was missing.
   */
  protected override async prepare(page: Page): Promise<void> {
    await page.goto(HOME, { waitUntil: 'domcontentloaded' });
    await assertSignedIn(page, this.#credentials, this.log);
  }

  protected override windows(query: AwardSearchQuery): RouteWindow[] {
    return monthWindowsOf(query);
  }

  protected async openCalendar(
    page: Page,
    window: RouteWindow,
    cabins: readonly Cabin[],
  ): Promise<void> {
    await this.#submitSearch(page, window.origin, window.destination, {
      cabins,
      when: { flexible: true, month: monthValue(window.startDate) },
    });
  }

  protected matchesCalendar(url: string): boolean {
    return url.includes(CALENDAR_ENDPOINT);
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

  /**
   * The same form with flexible dates off, which is what turns a month of
   * cheapest prices back into the itineraries for one day.
   */
  protected async openDetail(page: Page, leg: Leg, cabins: readonly Cabin[]): Promise<void> {
    await this.#submitSearch(page, leg.origin, leg.destination, {
      cabins,
      when: { flexible: false, date: leg.date },
    });
  }

  protected matchesDetail(url: string): boolean {
    return url.includes(ITINERARY_ENDPOINT);
  }

  protected parseDetail(payload: unknown, leg: Leg, cabins: readonly Cabin[]): AwardOffer[] {
    return parseUnited(payload, {
      cabins,
      origin: leg.origin,
      destination: leg.destination,
    });
  }

  /**
   * Every buyable itinerary for one date, with what each cabin costs.
   *
   * The same form as an award search with the miles toggle off, but the results
   * have to be read off the rendered page rather than intercepted: a cash
   * search makes no call of its own, and the only responses it produces are
   * analytics. `parseUnitedCashPage` explains why that is tolerated here.
   *
   * Kept off the two-phase `search` path deliberately. This is not monitoring;
   * it is a question asked about a date an award has already made interesting,
   * so it costs one page load and only when something earned it.
   */
  async cashItineraries(query: CashFareQuery): Promise<CashItinerary[]> {
    return this.session.withPage(async (page) => {
      await this.#submitSearch(page, query.origin, query.destination, {
        cabins: [query.cabin],
        when: { flexible: false, date: query.date },
        award: false,
      });

      // Wait for the shape of a result rather than a fixed pause, and treat its
      // absence as a failure rather than as an empty market. The two are not
      // the same: a date with no flights and a page that never rendered look
      // identical downstream, and only the first is news. Throwing also earns a
      // snapshot from the session, which is the only way this gets diagnosed
      // once it is running unattended.
      const rendered = await page
        .locator(RESULTS_MARKER)
        .first()
        .waitFor({ state: 'attached', timeout: RESULTS_TIMEOUT_MS })
        .then(() => true)
        .catch(() => false);

      if (!rendered) {
        throw new Error('cash results never rendered; no fares could be read for this date');
      }

      return parseUnitedCashPage(await page.content());
    });
  }

  /**
   * Fills and submits the booking form, signing in if United asks.
   *
   * Order matters more than it looks. The award toggle is set before the
   * airports because on at least some layouts flipping it re-renders the
   * search panel, and a field filled beforehand is a field cleared. The date
   * goes last because committing an airport suggestion can move focus.
   *
   * Sign-in is checked twice, and the first check is the one that took a
   * failure to learn. It used to happen only after submitting, because an
   * earlier detector read a half-loaded header as signed in and the demand was
   * visible only as a modal over the results. That detector now waits for the
   * header to *name* an account, so a slow page reads as signed out and an
   * early check is safe — which matters, because the form itself is not the
   * same form when signed out. The programme menu is simply absent, and the
   * run died on it with "programme select not found", blaming a control for a
   * session problem two steps upstream.
   *
   * The check after submitting stays. A session can be good enough for the home
   * page and refused at the results, and that case still arrives as a modal.
   */
  async #submitSearch(
    page: Page,
    origin: string,
    destination: string,
    request: SearchForm,
    retry = true,
  ): Promise<void> {
    const { cabins, when } = request;
    const award = request.award ?? true;
    await page.goto(HOME, { waitUntil: 'domcontentloaded' });

    // Gate on the panel before judging any individual control. Its absence
    // means we are not looking at the booking page at all — a challenge page,
    // an interstitial, or a layout so different that reporting a missing
    // checkbox would send the next reader after the wrong thing entirely.
    const form = await findFirst(page, BOOKING_PANEL, { timeoutMs: FORM_TIMEOUT_MS });
    if (form === null) {
      throw new Error('booking form never rendered; united.com served something else');
    }

    // One-way first, and not only because the search is one-way: a round trip
    // renders a date *range*, and the single `#DepartDate_start` box does not
    // exist until this is set.
    await clickFirst(form, ONE_WAY_CONTROL, { log: this.log });

    // Louder than the other misses on purpose: a toggle left in the wrong
    // state does not fail, it answers a different question in the same shape.
    // Set to miles, it would parse nothing out of a cash page and report an
    // empty market; set to dollars, it would price an award as if it were one.
    const toggled = award
      ? await ensureChecked(form, AWARD_TOGGLE, { log: this.log })
      : await ensureUnchecked(form, AWARD_TOGGLE, { log: this.log });
    if (!toggled) {
      throw new Error(
        award
          ? 'award-travel toggle not found; refusing to run a cash search'
          : 'award-travel toggle not found; refusing to read cash fares off an award search',
      );
    }

    // Before the airports, because switching this swaps the date control out
    // and re-renders the row it lives in.
    await this.#setFlexible(form, when.flexible);

    // The menus are portaled out of the panel, so they are looked for from the
    // page while the fields themselves stay scoped to the form. Each entry is
    // required to name the code in parentheses — "Beijing (PEK)" — because the
    // menu also carries a heading and a link to United's route map.
    await typeAhead(form, ORIGIN_FIELD, origin, {
      suggestions: AIRPORT_SUGGESTIONS,
      menuRoot: page,
      commitText: `(${origin.toUpperCase()})`,
      menuTimeoutMs: AIRPORT_MENU_TIMEOUT_MS,
      log: this.log,
    });
    await typeAhead(form, DESTINATION_FIELD, destination, {
      suggestions: AIRPORT_SUGGESTIONS,
      menuRoot: page,
      commitText: `(${destination.toUpperCase()})`,
      menuTimeoutMs: AIRPORT_MENU_TIMEOUT_MS,
      log: this.log,
    });

    await this.#selectCabin(form, cabins);
    // Cash searches need this as much as award ones do. It is tempting to read
    // "Choose your program" as an award concept and skip it when buying with
    // money; doing so leaves it on its placeholder, and United then answers the
    // submit by doing nothing at all, on the booking form, with no error.
    await this.#selectProgram(form);
    if (when.flexible) {
      await this.#selectMonth(form, when.month);
    } else {
      await this.#pickDate(page, form, when.date);
    }

    // Last thing before submitting: read back what the form is actually set to
    // rather than what it was told. Every control here has a default that
    // produces a plausible wrong answer instead of an error — cash instead of
    // miles, one day instead of a month — and both have already been searched
    // by accident. A miss is worth a failed run; it is not worth an empty
    // market report that change detection reads as awards being withdrawn.
    await this.#assertFormSet(form, when, award);

    await clickFirst(form, SUBMIT_BUTTON, { log: this.log });

    // Signing in happens over the refused results page, and that page does not
    // then fill itself in, so the search is made again once. Once only: a
    // second refusal means something other than a stale session.
    if (await assertSignedIn(page, this.#credentials, this.log)) {
      if (!retry) throw new Error('united.com asked for a sign-in again after signing in');
      await this.#submitSearch(page, origin, destination, request, false);
    }
  }

  /**
   * Ticks or unticks flexible dates, and waits for the swap to land.
   *
   * The wait is the point. Ticking replaces `#DepartDate_start` with a month
   * menu and unticking puts it back, so whichever control the next step is
   * about to fill in does not exist for a moment after the click. Without the
   * wait the failure is a missing date field, which reads as a layout change
   * and sends the next reader after the wrong thing entirely.
   */
  async #setFlexible(form: Locator, flexible: boolean): Promise<void> {
    const set = flexible
      ? await ensureChecked(form, FLEXIBLE_DATES, { log: this.log })
      : await ensureUnchecked(form, FLEXIBLE_DATES, { log: this.log });

    if (!set) {
      throw new Error(
        flexible
          ? 'flexible-dates toggle not found; refusing to sweep a month as a single day'
          : 'flexible-dates toggle not found; cannot be sure this is a single-date search',
      );
    }

    // A miss here is not reported: the step that needs the control is about to
    // look for it again and can say what it wanted far more precisely.
    await findFirst(form, flexible ? [MONTH_SELECT] : DEPART_DATE_FIELD, {
      timeoutMs: FORM_TIMEOUT_MS,
    });
  }

  /**
   * Moves "Choose your program" off its placeholder, without which United
   * silently declines to search at all.
   *
   * Selected by label first because the values are positions in a list — adding
   * a programme above this one renumbers it, and landing on "Business travel"
   * would search a corporate booking channel while looking entirely normal. The
   * value is the fallback for a wording change, and the result is read back
   * either way, since the one outcome that must not pass is the placeholder.
   */
  async #selectProgram(form: Locator): Promise<void> {
    const control = await findFirst(form, PROGRAM_SELECT, { timeoutMs: FORM_TIMEOUT_MS });
    if (control === null) {
      throw new Error('programme select not found; United will not submit while it is unset');
    }

    try {
      await control.selectOption({ label: PROGRAM_LABEL });
    } catch {
      await control.selectOption(PROGRAM_VALUE);
    }

    const selected = await control.inputValue();
    if (selected === PROGRAM_UNSET) {
      throw new Error(`programme select stayed on its placeholder; "${PROGRAM_LABEL}" not offered`);
    }
    this.log.debug({ selected }, 'set the booking programme');
  }

  /**
   * Picks the month from the menu that replaces the date field.
   *
   * Found by the option it is being asked to select, because the control gives
   * nothing else to hold onto: no name, no label, and an id that is a fresh
   * UUID on every render. That inverts the usual failure — rather than finding
   * the control and discovering it will not take the value, a month United does
   * not offer matches no control at all, and says so.
   */
  async #selectMonth(form: Locator, month: string): Promise<void> {
    const control = form.locator(`select:has(option[value="${month}"])`).first();

    try {
      await control.waitFor({ state: 'visible', timeout: FORM_TIMEOUT_MS });
      await control.selectOption(month);
    } catch {
      throw new Error(
        `no month option for ${month}; United offers ${String(MONTHS_OFFERED)} months ahead`,
      );
    }
    this.log.debug({ month }, 'set the flexible-date month');
  }

  /** What the form says it will search, read back off the controls themselves. */
  async #assertFormSet(form: Locator, when: SearchDates, award: boolean): Promise<void> {
    const read = async (selectors: readonly string[]): Promise<boolean> => {
      const control = await findFirst(form, selectors, { timeoutMs: FORM_TIMEOUT_MS });
      return control !== null && (await control.isChecked());
    };

    if ((await read(AWARD_TOGGLE)) !== award) {
      throw new Error(
        award
          ? 'award-travel toggle did not stay set; refusing to run a cash search'
          : 'award-travel toggle re-checked itself; refusing to read cash off an award search',
      );
    }

    const flexible = await read(FLEXIBLE_DATES);
    if (flexible !== when.flexible) {
      throw new Error(
        `flexible dates reads ${flexible ? 'on' : 'off'} but this search needs it ` +
          `${when.flexible ? 'on' : 'off'}`,
      );
    }

    // A control that cannot be found is a failure, not a pass. It was the other
    // way round once, and that is precisely how an obscured form submitted
    // nothing while reading as correctly filled: the calendar floated over the
    // programme select, `findFirst` wanted something visible, and the check
    // that exists to catch an unset programme skipped itself.
    const program = await findFirst(form, PROGRAM_SELECT, { timeoutMs: FORM_TIMEOUT_MS });
    if (program === null) {
      throw new Error(
        'programme select could not be read back; the form is likely obscured by the date picker',
      );
    }
    if ((await program.inputValue()) === PROGRAM_UNSET) {
      throw new Error('programme select is back on its placeholder; the submit would do nothing');
    }

    if (!when.flexible) return;
    const selected = await form.locator(MONTH_SELECT).first().inputValue();
    if (selected !== when.month) {
      throw new Error(`month reads ${selected} but this search asked for ${when.month}`);
    }
  }

  /**
   * Asks United for the cabin being monitored.
   *
   * Fatal when the control is missing, for the same reason as the award toggle:
   * the form defaults to Economy, so a failure here does not produce an error,
   * it produces a confident economy search whose business-class results are
   * empty because none were ever requested. That is the failure mode this
   * project keeps having to diagnose from scratch, and it is worth refusing.
   */
  async #selectCabin(form: Locator, cabins: readonly Cabin[]): Promise<void> {
    const control = await findFirst(form, CABIN_CONTROL, { timeoutMs: FORM_TIMEOUT_MS });
    if (control === null) {
      throw new Error('cabin control not found; refusing to run an economy search by default');
    }

    const label = cabinLabel(cabins);
    const value = cabinOption(cabins);
    if (label !== undefined) {
      try {
        await control.selectOption({ label });
        this.log.debug({ cabins, label }, 'set cabin on the booking form');
        return;
      } catch {
        // This menu does not carry that exact wording; fall back to position.
      }
    }

    await control.selectOption(value);
    this.log.debug({ cabins, value }, 'set cabin on the booking form by position');
  }

  /**
   * Sets the departure date by clicking the day in the calendar.
   *
   * Typing the date is not enough, and this is the third control on this form
   * to teach the same lesson. `Oct 28` typed into the field displays exactly
   * as `Oct 28` picked from the calendar; the difference is invisible on screen
   * and total in effect. With a typed date *Find flights* does nothing at all —
   * no navigation, no request, no validation message — which reads for all the
   * world like a blocked submit button or a sign-in wall, and cost this project
   * several probe runs chasing both.
   *
   * The text is still typed first, because it scrolls the calendar to the right
   * month and saves walking there a month at a time.
   */
  async #pickDate(page: Page, form: Locator, date: string): Promise<void> {
    await fillFirst(form, DEPART_DATE_FIELD, formatDate(date));

    const field = await findFirst(form, DEPART_DATE_FIELD, { timeoutMs: FORM_TIMEOUT_MS });
    if (field === null) throw new Error('no departure date field');
    await field.click();

    // Matched with the year attached. The cells label themselves in full —
    // "Thursday, October 28, 2026" — and a substring match on "October 2"
    // alone also hits the 20th through the 29th, twelve cells in all.
    const cell = page.locator(`[aria-label*="${dayLabel(date)}" i]`).first();

    for (let attempt = 0; attempt < CALENDAR_MONTH_STEPS; attempt += 1) {
      if (await cell.isVisible().catch(() => false)) {
        await cell.click();
        await this.#closeCalendar(page);
        this.log.debug({ date }, 'picked departure date from the calendar');
        return;
      }
      const next = await findFirst(page, CALENDAR_NEXT_MONTH, { timeoutMs: 2_000 });
      if (next === null) break;
      await next.click();
      await page.waitForTimeout(400);
    }

    throw new Error(`no calendar cell for ${date}; a typed date does not submit`);
  }

  /**
   * Puts the date picker away, because it does not go away on its own.
   *
   * Picking a date leaves the calendar open, floating above the form and over
   * the controls beneath it — including "Choose your program". The damage is
   * not that the click is blocked but that it is blocked *quietly*: the
   * programme select becomes invisible, so the read-back that exists to catch a
   * placeholder finds no control at all and passes, and the submit then does
   * nothing on a form that looks correctly filled. What surfaces, forty-five
   * seconds later, is a timeout waiting for a response to a search that was
   * never made.
   *
   * It cost half the dates in the first cash sweep and both itinerary fetches
   * in an award run before anyone looked at a snapshot.
   */
  async #closeCalendar(page: Page): Promise<void> {
    await page.keyboard.press('Escape').catch(() => undefined);
    await page
      .locator(CALENDAR_PORTAL)
      .first()
      .waitFor({ state: 'hidden', timeout: CALENDAR_CLOSE_MS })
      .catch(() => {
        // Worth knowing about but not worth failing on: the read-back below is
        // now hardened against exactly this, so a stuck calendar produces a
        // named failure rather than a silent one.
        this.log.warn('the date picker did not close; the form may be obscured');
      });
  }
}

/** The floating calendar itself, which react-day-picker marks as a month. */
const CALENDAR_PORTAL = '[data-floating-ui-portal] .rdp-month, [data-floating-ui-portal] [class*="rdp-month"]';
const CALENDAR_CLOSE_MS = 5_000;

/** How far the calendar will be walked forward before giving up. */
const CALENDAR_MONTH_STEPS = 13;

const CALENDAR_NEXT_MONTH = [
  'button[aria-label*="next month" i]',
  'button[aria-label*="Next month" i]',
  '[data-test-id*="next-month" i]',
];

/**
 * A calendar cell's own description of a date: `October 28, 2026`.
 *
 * Long-form month and a four-digit year, matching what the widget renders,
 * which is deliberately different from `formatDate` — the field wants `Oct 28`
 * and the cell says `October 28, 2026`.
 */
export function dayLabel(iso: string): string {
  const at = Date.parse(`${iso}T00:00:00Z`);
  if (Number.isNaN(at)) return iso;

  const date = new Date(at);
  const month = date.toLocaleString('en-US', { month: 'long', timeZone: 'UTC' });
  return `${month} ${String(date.getUTCDate())}, ${String(date.getUTCFullYear())}`;
}

/**
 * The format United's datepicker shows, which is what it accepts back.
 *
 * Observed as `Oct 02` in a captured page: abbreviated month, zero-padded day,
 * and no year at all. The widget infers the year, taking the next occurrence of
 * the date, so a search that crosses a year boundary cannot be expressed here
 * and has to be driven through the calendar instead. That is a real limit
 * rather than a rounding error — a December run looking at January would search
 * eleven months early — but it is not reachable yet: the booking horizon keeps
 * every window inside about a year, and the sweep is anchored on today's side
 * of it.
 */
export function formatDate(iso: string): string {
  const [year, month, day] = iso.split('-');
  const at = Date.parse(`${year ?? ''}-${month ?? ''}-${day ?? ''}T00:00:00Z`);
  if (Number.isNaN(at)) return iso;

  const name = new Date(at).toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  return `${name} ${day ?? ''}`;
}

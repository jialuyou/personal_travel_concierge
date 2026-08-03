/**
 * Filling in an airline's booking form.
 *
 * Every selector here is a list of candidates rather than one string. Airline
 * markup shifts without notice, and both of these sites serve more than one
 * form layout at a time, so a single selector that works today is a provider
 * that breaks silently next month. Trying several and taking the first that
 * exists costs nothing and survives a rename.
 *
 * Candidates are *waited* for, not counted. An earlier version of this module
 * used `locator.count()`, which returns immediately — Playwright's automatic
 * waiting applies to actions like click and fill, never to a query. Against a
 * client-rendered booking widget that check runs before React has mounted
 * anything, so every candidate reports absent and the provider concludes the
 * form has changed. A probe against united.com failed exactly this way: the
 * whole selector phase finished inside the same second the page load returned.
 * Correct selectors would have failed identically, which is what makes this
 * worth a paragraph.
 *
 * The distinction between a text field and an autocomplete is the other reason
 * this is a module rather than two lines inlined per provider. Playwright's
 * `fill` sets a value and dispatches one input event, which is enough for an
 * ordinary input and not enough for an airport box whose real value lives in
 * React state updated from keystrokes. Those fields accept the text visually
 * and submit empty, producing a search for nowhere and a payload that parses
 * to zero offers — indistinguishable from a route with no award space.
 */

import type { Locator } from 'playwright';
import type { Logger } from '../../../../logger.js';

/**
 * Where to look: a whole page, or one region of it.
 *
 * Regions are not a refinement. An airline home page carries several airport
 * boxes — United's booking widget and the "Explore destinations" map both have
 * one, and the map's suggestion list navigates away when clicked. A page-wide
 * search finds whichever the DOM happens to reach first, so a caller with a
 * container should pass it. Both `Page` and `Locator` satisfy this.
 */
export interface Scope {
  locator(selector: string): Locator;
}

/**
 * Default wait for a single control. Short on purpose: callers are expected to
 * gate on the form being present first, after which a control that is still
 * missing is genuinely missing rather than merely late.
 */
export const ELEMENT_TIMEOUT_MS = 5_000;

/** How long to wait for an autocomplete menu before falling back to Enter. */
const SUGGESTION_TIMEOUT_MS = 4_000;

/** Roughly human typing. Fast enough not to matter, slow enough to debounce. */
const KEYSTROKE_DELAY_MS = 80;

export interface FindOptions {
  timeoutMs?: number;
  log?: Logger;
  /**
   * What counts as "there". `attached` is the default and is right for acting
   * on a control, since a checkbox behind a styled label is still the control
   * we want. `visible` is for asking a question about the page — whether a
   * panel is open, whether a form is being shown — where a hidden element in
   * the document is not an answer of yes.
   */
  state?: 'attached' | 'visible';
}

/**
 * The first candidate to appear, or null if none does within the timeout.
 *
 * Races the candidates rather than trying them in sequence, so the cost of a
 * long list is one timeout instead of one per entry. `Promise.any` is what
 * gives first-to-succeed semantics; a plain race would settle on whichever
 * selector timed out first.
 *
 * Waits for `attached` rather than `visible`, because a checkbox hidden behind
 * a styled label is still the control we want. Visibility is the acting
 * method's problem, and it waits for that itself.
 */
export async function findFirst(
  scope: Scope,
  selectors: readonly string[],
  { timeoutMs = ELEMENT_TIMEOUT_MS, state = 'attached' }: FindOptions = {},
): Promise<Locator | null> {
  if (selectors.length === 0) return null;

  const attempts = selectors.map(async (selector) => {
    const candidate = scope.locator(selector).first();
    await candidate.waitFor({ state, timeout: timeoutMs });
    return candidate;
  });

  try {
    return await Promise.any(attempts);
  } catch {
    // Every candidate timed out. AggregateError carries one Playwright trace
    // per selector and none of them says anything the selector list does not.
    return null;
  }
}

/**
 * Sets an ordinary text input. Throws when no candidate matches, because a
 * form field we cannot find is a search we cannot trust the results of.
 */
export async function fillFirst(
  scope: Scope,
  selectors: readonly string[],
  value: string,
  options: FindOptions = {},
): Promise<void> {
  const field = await findFirst(scope, selectors, options);
  if (field === null) throw new Error(`no matching field for ${selectors[0] ?? 'unknown'}`);
  await field.fill(value);
}

/**
 * Clicks the first candidate that exists, reporting whether anything matched.
 *
 * Deliberately not fatal: a control may be absent because the layout already
 * defaults to the state we wanted, and a one-way trip selector that is already
 * one-way is not a failure. Callers that cannot tolerate a miss — an award
 * toggle, say — check the return value and say so themselves.
 *
 * Looks for a *visible* candidate by default, unlike `findFirst`. The selector
 * lists here are deliberately broad, ending in something generic like
 * `button[type="submit"]`, and united.com holds a great deal of hidden markup:
 * a page with a closed drawer on it matched a submit button nobody could see,
 * whereupon this waited the full timeout for it to become clickable. Racing on
 * visibility picks the one actually being offered instead.
 */
export async function clickFirst(
  scope: Scope,
  selectors: readonly string[],
  options: FindOptions = {},
): Promise<boolean> {
  const target = await findFirst(scope, selectors, { state: 'visible', ...options });
  if (target === null) {
    options.log?.debug({ selectors }, 'no matching control; continuing');
    return false;
  }
  await target.click();
  return true;
}

/**
 * Turns a checkbox on and leaves it on.
 *
 * Not the same as clicking it. A click toggles, so a control that is already
 * in the state we want gets turned off — and because the browser context is
 * deliberately kept between searches, a site that remembers the setting from
 * the previous run is the normal case rather than the exotic one. That failure
 * is silent: an award search reverted to cash returns a full page of fares
 * that parse to nothing at all.
 *
 * `check()` is idempotent but only understands real inputs, so a control
 * styled as a div falls back to reading `aria-checked` before clicking.
 */
export async function ensureChecked(
  scope: Scope,
  selectors: readonly string[],
  options: FindOptions = {},
): Promise<boolean> {
  return setChecked(scope, selectors, true, options);
}

/**
 * Turns a checkbox off and leaves it off.
 *
 * The mirror of `ensureChecked`, and needed for the same reason: the browser
 * context is kept between searches, so a box ticked by the previous search is
 * the ordinary case rather than the exotic one. United's flexible-date box is
 * the one that matters — it *replaces* the date field with a month menu, so a
 * leftover tick does not merely widen a search, it removes the control the
 * next one is about to fill in.
 */
export async function ensureUnchecked(
  scope: Scope,
  selectors: readonly string[],
  options: FindOptions = {},
): Promise<boolean> {
  return setChecked(scope, selectors, false, options);
}

async function setChecked(
  scope: Scope,
  selectors: readonly string[],
  desired: boolean,
  options: FindOptions,
): Promise<boolean> {
  const control = await findFirst(scope, selectors, options);
  if (control === null) {
    options.log?.debug({ selectors, desired }, 'no matching checkbox');
    return false;
  }

  try {
    await control.setChecked(desired);
    return true;
  } catch {
    // Not a native input; fall through to the ARIA reading.
  }

  if ((await control.getAttribute('aria-checked')) === String(desired)) return true;
  await control.click();
  return true;
}

export interface TypeAheadOptions extends FindOptions {
  /** Fallback menu selectors, used when the field does not name its own. */
  suggestions?: readonly string[];
  /**
   * Where the menu is rendered, when that is not inside the field's own scope.
   *
   * Overlay menus are commonly portaled to the end of `<body>`, which puts them
   * outside the form a caller scoped to, and a `Locator` cannot search upwards.
   */
  menuRoot?: Scope;
  /**
   * Text the entry to click must contain.
   *
   * Not a nicety. United's airport menu opens with a "Suggested search" heading
   * and, when nothing matches well, closes with "Not sure? You can also use our
   * map" — an entry that navigates to the route map. Clicking whichever entry
   * came first sent three consecutive probe windows there, each then reporting
   * a missing date field on a page that has none.
   */
  commitText?: string;
  /** How long to wait for the entry. Menus that fetch need longer than a list. */
  menuTimeoutMs?: number;
}

/** An id safe to interpolate into a selector without escaping. */
const PLAIN_ID = /^[A-Za-z][\w-]*$/;

/**
 * Types into an autocomplete and commits the result by clicking its menu.
 *
 * The menu is found by asking the field which one it owns — `aria-controls`,
 * which United populates with `<field id>-menu` — rather than by pattern
 * matching the page. A page carrying two airport boxes has two menus that look
 * alike to any selector general enough to match either.
 *
 * Committing matters beyond tidiness: the field accepts a typed code visually
 * while the widget's own state stays empty, and United answers a search in that
 * condition by doing nothing at all. A committed origin reads back as
 * "San Francisco SFO" rather than "SFO", which is the difference worth checking
 * when this appears to work and no search happens.
 *
 * There is deliberately no Enter fallback. It reads as the forgiving choice and
 * is the opposite: Enter in a half-filled United search means "show me where I
 * can fly from here", which navigates away from the form entirely.
 */
export async function typeAhead(
  scope: Scope,
  selectors: readonly string[],
  value: string,
  {
    suggestions = [],
    menuRoot,
    commitText,
    menuTimeoutMs = SUGGESTION_TIMEOUT_MS,
    ...options
  }: TypeAheadOptions = {},
): Promise<void> {
  // Visible, for the reason given on `clickFirst`: this clicks before it types,
  // and a hidden match costs the whole timeout without ever being typeable.
  const field = await findFirst(scope, selectors, { state: 'visible', ...options });
  if (field === null) throw new Error(`no matching field for ${selectors[0] ?? 'unknown'}`);

  await field.click();
  // Clearing through the field's own handlers rather than by assignment, so a
  // stale value cannot survive into the submitted search.
  await field.fill('');
  await field.pressSequentially(value, { delay: KEYSTROKE_DELAY_MS });

  const owned =
    (await field.getAttribute('aria-controls')) ?? (await field.getAttribute('aria-owns'));
  const named =
    owned !== null && PLAIN_ID.test(owned) ? [`#${owned} [role="option"]`, `#${owned} li`] : [];

  const root = menuRoot ?? scope;
  const wanted = [...named, ...suggestions].map((selector) => {
    const entries = root.locator(selector);
    return commitText === undefined ? entries.first() : entries.filter({ hasText: commitText }).first();
  });

  const option = await raceVisible(wanted, menuTimeoutMs);
  if (option === null) {
    throw new Error(
      `no menu entry${commitText === undefined ? '' : ` naming ${commitText}`} after typing ${value}`,
    );
  }

  await option.click();
}

/** The first of several locators to become visible, or null if none does. */
async function raceVisible(candidates: readonly Locator[], timeoutMs: number): Promise<Locator | null> {
  if (candidates.length === 0) return null;

  try {
    return await Promise.any(
      candidates.map(async (candidate) => {
        await candidate.waitFor({ state: 'visible', timeout: timeoutMs });
        return candidate;
      }),
    );
  } catch {
    return null;
  }
}

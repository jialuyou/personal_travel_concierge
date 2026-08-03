/**
 * Signing in to United, and knowing whether it is necessary.
 *
 * United does not price award space for a signed-out visitor: the booking form
 * fills and submits normally and then nothing happens — no navigation, no
 * results call, no error. That silence is the reason this module exists, and
 * the reason `assertSignedIn` runs before a search rather than after it. A
 * search that fails for want of a session should say so, not time out waiting
 * for a response that was never coming.
 *
 * Automated sign-in is the fallback here rather than the primary route. A
 * session captured by hand with `npm run login` copes with two-factor prompts
 * and new-device checks, which nothing in this file can. Credentials are
 * optional throughout for that reason.
 */

import type { Page } from 'playwright';
import type { Logger } from '../../../../logger.js';
import { clickFirst, findFirst } from '../browser/form.js';

/**
 * The sign-in prompt United raises over award results, read off the live page.
 *
 * This is the authoritative signed-out signal, and it is the one that matters:
 * the results grid renders as empty skeletons behind it and no availability
 * request is ever made. A search in this state is not a search.
 *
 * United has no sign-in *page* — `/en/us/account/login` returns "Page not
 * found" — so there is nothing to navigate to and inspect. There is only this
 * modal, and the header button that raises it.
 */
const SIGN_IN_PROMPT = [
  '#MPIDEmailField',
  'input[name="MileagePlusLogin.MPIDEmailField"]',
  'input[autocomplete="username"]',
];

/** The header control that raises the same modal from any page. */
const SIGN_IN_BUTTON = ['#loginButton', 'button[aria-label="Sign in" i]'];

/**
 * The header's account control once it belongs to somebody, read off a live
 * signed-in page: `#loginButton` with
 * `aria-label="Hi, ZL Premier Silver 60,375 miles"`.
 *
 * The id is the same one the signed-out header uses. That is the whole trap —
 * United does not swap the control out on signing in, it relabels it, and
 * clicking it signed in opens an account flyout rather than a login modal. So
 * the presence of `#loginButton` says nothing at all about who is looking, and
 * only the label separates the two.
 */
const ACCOUNT_BUTTON = [
  '#loginButton[aria-label^="Hi," i]',
  '#loginButton[aria-label*="miles" i]',
  '#loginButton[aria-label*="MileagePlus" i]',
];

/**
 * The identifier field, labelled "Email or MileagePlus® number" — either is
 * accepted, so `UNITED_USERNAME` may be an email address.
 */
const USERNAME_FIELD = SIGN_IN_PROMPT;

/**
 * Advances the modal from the identifier to the password.
 *
 * United asks in two steps: the password field does not exist until *Continue*
 * has been pressed, so filling both at once finds nothing to fill.
 */
const CONTINUE_BUTTON = ['button:has-text("Continue")'];

const PASSWORD_FIELD = [
  'input[type="password"]',
  '#Password',
  'input[name*="Password"]',
  'input[autocomplete="current-password"]',
];

const SUBMIT_BUTTON = [
  'button[type="submit"]',
  'button:has-text("Sign in")',
  'button:has-text("Continue")',
];

/**
 * How long to let the header's account area resolve.
 *
 * Measured rather than chosen: the header's account control appeared between
 * eight and fifteen seconds after `domcontentloaded`, well after the rest of
 * the header, and it renders labelled "Loading..." in the meantime. Anything
 * shorter reports "signed out" for a signed-in account and sends the agent to
 * re-authenticate needlessly — which, on an airline, risks locking it.
 */
const SETTLE_MS = 18_000;

export class SignInRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SignInRequiredError';
  }
}

export interface UnitedCredentials {
  username: string;
  password: string;
}

/**
 * Whether United currently regards this browser as signed in.
 *
 * Positive: it waits for the header to name an account. An earlier version
 * inferred it from the *absence* of `#loginButton`, on the belief that a
 * signed-in header stops showing the sign-in control — and that belief was
 * wrong. United keeps the same button and relabels it, so a fully signed-in
 * page read as signed out, and the sign-in that followed clicked the account
 * button, opened the account flyout, and failed looking for an email field that
 * a signed-in visitor is never shown. The account panel was on screen in the
 * failure snapshot, MileagePlus number and all.
 *
 * Waiting for something that should be there also fixes the older hazard the
 * inversion carried, where a page that never finished loading showed no prompt
 * and was therefore read as signed in. A half-loaded page now reads as signed
 * out, which is the safe direction: the caller refuses to search rather than
 * reporting an empty market for a route nobody looked at.
 *
 * Costs the full timeout when signed out, and returns as soon as the header
 * resolves when signed in — which is the common case, and the reverse of the
 * trade the previous version made.
 */
export async function isSignedIn(page: Page, timeoutMs = SETTLE_MS): Promise<boolean> {
  return (await findFirst(page, ACCOUNT_BUTTON, { timeoutMs })) !== null;
}

/**
 * Signs in with a username and password.
 *
 * Returns having verified the result rather than having submitted the form:
 * United answers a wrong password, a locked account and a device challenge
 * with three different pages, and all three leave the caller signed out.
 */
export async function signIn(
  page: Page,
  credentials: UnitedCredentials,
  log: Logger,
): Promise<void> {
  log.info('signing in to united.com');

  // The prompt is usually already on screen, since this is called when a search
  // has just hit it. Only when it is not does the header button raise it.
  if ((await findFirst(page, USERNAME_FIELD, { timeoutMs: 3_000 })) === null) {
    const button = await findFirst(page, SIGN_IN_BUTTON, { timeoutMs: SETTLE_MS });
    if (button === null) throw new SignInRequiredError('no sign-in control on united.com');
    await button.click();
  }

  await type(page, USERNAME_FIELD, credentials.username, 15_000);
  await clickFirst(page, CONTINUE_BUTTON, { log });

  // Only now does the password field exist.
  await type(page, PASSWORD_FIELD, credentials.password, 15_000);
  await clickFirst(page, SUBMIT_BUTTON, { log });

  await page.waitForLoadState('domcontentloaded').catch(() => undefined);
  await page.waitForTimeout(SETTLE_MS);

  if (await isSignedIn(page)) {
    log.info('signed in to united.com');
    return;
  }

  // Deliberately not retried and deliberately not detailed: repeating a failed
  // sign-in is how an account gets locked, and guessing which of the possible
  // causes applied would be a fiction. The saved-session route is the way past
  // every one of them.
  throw new SignInRequiredError(
    'united.com did not accept the sign-in — it may want a verification code or a new device confirmed. ' +
      'Run `npm --workspace server run login -- united` to sign in by hand and save the session.',
  );
}

/**
 * Enters a value a keystroke at a time.
 *
 * `fill()` sets the field's value in one assignment, which united.com's inputs
 * display faithfully and then ignore: pressing *Continue* after filling the
 * identifier returns "Something went wrong" with the address plainly visible in
 * the box. The same gap between what a field shows and what the page believes
 * has now appeared on the airport boxes, the date, and here — assume it holds
 * for every input on this site.
 *
 * The value is never logged. These are credentials.
 */
async function type(
  page: Page,
  selectors: readonly string[],
  value: string,
  timeoutMs: number,
): Promise<void> {
  const field = await findFirst(page, selectors, { timeoutMs });
  if (field === null) throw new Error(`no matching field for ${selectors[0] ?? 'unknown'}`);

  await field.click();
  await field.fill('');
  await field.pressSequentially(value, { delay: 45 });
}

/**
 * Ensures the page is signed in, signing in if credentials allow it.
 *
 * Throws rather than searching anyway. A signed-out award search is not a
 * degraded search, it is a run that reports an empty market for a route that
 * may be wide open.
 *
 * Returns whether it had to sign in, which the caller needs: signing in happens
 * on top of a results page that was refused, and that page does not fill itself
 * in afterwards. The search has to be made again.
 */
export async function assertSignedIn(
  page: Page,
  credentials: UnitedCredentials | undefined,
  log: Logger,
): Promise<boolean> {
  if (await isSignedIn(page)) return false;

  if (credentials === undefined) {
    throw new SignInRequiredError(
      'united.com will not search award space signed out, and no saved session was found. ' +
        'Run `npm --workspace server run login -- united` to sign in once and save the session.',
    );
  }

  await signIn(page, credentials, log);
  return true;
}

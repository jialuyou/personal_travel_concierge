/**
 * Shared browser for providers that have to drive an airline's own site.
 *
 * Neither United nor American publishes an award API, so the only honest way
 * to read their availability is to ask their website the way a person would.
 * One browser is launched lazily and shared: starting Chromium costs a second
 * or two and a few hundred megabytes, which is worth paying once rather than
 * per search.
 */

import { access, mkdir, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Cookie,
  type Page,
  type Response,
} from 'playwright';
import type { Logger } from '../../../../logger.js';

/**
 * A desktop Chrome string built from the version actually running.
 *
 * The version is not decoration. A hard-coded string drifts away from the
 * bundled Chromium — it had reached Chrome/140 against a browser reporting
 * 151 — and `Sec-CH-UA` client hints are emitted by Chromium from its real
 * version regardless of what this says. The result is every request carrying
 * two different identities, which is worse than advertising nothing unusual at
 * all: it is a contradiction no real browser produces, and it is a plausible
 * reason for United declining to remember a device.
 *
 * Only the headless tell is removed, because that one is genuinely worth
 * hiding and does not contradict anything else.
 */
function desktopUserAgent(version: string): string {
  return (
    `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) ` +
    `Chrome/${version} Safari/537.36`
  );
}

export interface BrowserSessionOptions {
  headless?: boolean;
  /** Ceiling for any single navigation or response wait. */
  timeoutMs?: number;
  log: Logger;
  /**
   * Called for every response on every page. The probe script uses this to
   * record what an airline actually sent while a provider runs unmodified, so
   * payloads are captured from the real code path rather than a copy of it.
   */
  onResponse?: (response: Response) => void;
  /**
   * Where to write a screenshot and DOM snapshot when work throws.
   *
   * Set by the probe and left unset in production. A selector that does not
   * match reports only its own name, which cannot distinguish the three things
   * that produce it: the markup moved, the page had not finished rendering, or
   * the airline served a bot challenge instead of the booking form. The
   * difference is obvious in a screenshot and invisible in a log line.
   */
  snapshotDir?: string;
  /**
   * File holding cookies and local storage from a previous run.
   *
   * This is how a signed-in session survives a restart. United will not search
   * award space for a signed-out visitor, and signing in on every run would be
   * both slow and the surest way to attract attention — airlines watch
   * repeated authentication far more closely than repeated browsing.
   *
   * Read when the context is created and written back on close, so cookies
   * that the site refreshes during a run are not thrown away. Treat the file
   * as a credential: anyone holding it is signed in as the account.
   *
   * Ignored when `profileDir` is set, and known to be insufficient for United.
   */
  storageStatePath?: string;
  /**
   * A Chromium profile directory to run in, rather than a clean context.
   *
   * The stronger form of the same idea, and the one that works where a saved
   * `storageState` does not: instead of replaying cookies into a new browser,
   * the agent *is* the browser that signed in. Everything Chromium persists
   * comes with it.
   *
   * One browser at a time per directory — the profile is locked while in use.
   */
  profileDir?: string;
}

/**
 * Chromium otherwise sets `navigator.webdriver` and a handful of other
 * automation tells that airline bot filters check first.
 */
const AUTOMATION_ARGS = ['--disable-blink-features=AutomationControlled', '--no-sandbox'];

export class BrowserSession {
  readonly #headless: boolean;
  readonly #timeoutMs: number;
  readonly #log: Logger;
  readonly #onResponse: ((response: Response) => void) | undefined;
  readonly #snapshotDir: string | undefined;
  readonly #storageStatePath: string | undefined;
  readonly #profileDir: string | undefined;

  #browser: Browser | null = null;
  #context: BrowserContext | null = null;
  #snapshots = 0;

  constructor({
    headless = true,
    timeoutMs = 45_000,
    log,
    onResponse,
    snapshotDir,
    storageStatePath,
    profileDir,
  }: BrowserSessionOptions) {
    this.#headless = headless;
    this.#timeoutMs = timeoutMs;
    this.#log = log;
    this.#onResponse = onResponse;
    this.#snapshotDir = snapshotDir;
    this.#storageStatePath = storageStatePath;
    this.#profileDir = profileDir;
  }

  async #ensureContext(): Promise<BrowserContext> {
    if (this.#context !== null) return this.#context;

    const context = this.#profileDir === undefined
      ? await this.#freshContext()
      : await this.#profileContext(this.#profileDir);

    context.setDefaultTimeout(this.#timeoutMs);

    // Removes the residual automation flag that setting args alone leaves behind.
    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    });

    this.#context = context;
    return context;
  }

  /**
   * A real Chromium profile on disk, shared with whoever signed in.
   *
   * This exists because replaying cookies into a clean context does not keep
   * United signed in. A session captured by hand — two-factor code and all —
   * came back signed out four minutes later with every cookie restored, so
   * whatever identifies the browser that authenticated is not in the cookie
   * jar. A profile directory carries the rest of it: session storage, IndexedDB,
   * and the device state Akamai builds up, all of it written by Chromium itself
   * rather than reconstructed by us.
   *
   * The constraint to know about is that a profile directory takes a lock, so
   * one directory means one browser at a time. Signing in with `npm run login`
   * while the server is running will fail on whichever starts second. That is
   * the cost of them being the same browser, which is the entire point.
   */
  async #profileContext(directory: string): Promise<BrowserContext> {
    await mkdir(directory, { recursive: true });
    this.#log.debug({ directory }, 'opening persistent browser profile');
    await releaseAbandonedLock(directory, this.#log);

    // No user-agent override here. A headed Chromium already reports a genuine
    // desktop string that agrees with the client hints it sends, and the only
    // thing an override can do to that is introduce a disagreement.
    const context = await chromium.launchPersistentContext(directory, {
      headless: this.#headless,
      args: AUTOMATION_ARGS,
      viewport: { width: 1440, height: 900 },
      locale: 'en-US',
      timezoneId: 'America/Los_Angeles',
    });

    await this.#restoreSessionCookies(context);
    return context;
  }

  /**
   * Puts back the cookies Chromium throws away, and only those.
   *
   * United's login is a session cookie — `AuthCookie`, alongside `SID`,
   * `Session` and `PIM-SESSION-ID` — so it dies with the browser however well
   * the profile persists, and every restart lands on a sign-in. That is the
   * whole reason a signed-in profile still gets challenged.
   *
   * The division of labour matters. The profile owns everything durable: the
   * `Device` cookie a "remember this browser" tick sets, the Akamai state, the
   * local storage. Only cookies the profile could not keep are replayed, and
   * only where it has none of its own, so a fresh `_abck` from this launch is
   * never overwritten with a stale one from the export. Replaying the whole
   * file into a clean context was tried and did not restore the login; this is
   * the narrow part of it that Chromium cannot do for itself.
   */
  async #restoreSessionCookies(context: BrowserContext): Promise<void> {
    const path = this.#storageStatePath;
    if (path === undefined) return;

    let saved: { cookies?: Cookie[] };
    try {
      saved = JSON.parse(await readFile(path, 'utf8')) as { cookies?: Cookie[] };
    } catch {
      this.#log.debug({ path }, 'no cookie export to restore alongside the profile');
      return;
    }

    // `expires === -1` is Playwright's spelling of "session cookie", which is
    // exactly the set the profile on disk cannot hold on to.
    const candidates = (saved.cookies ?? []).filter((cookie) => cookie.expires === -1);
    if (candidates.length === 0) return;

    const held = new Set(
      (await context.cookies()).map((cookie) => `${cookie.name}\u0000${cookie.domain}`),
    );
    const missing = candidates.filter(
      (cookie) => !held.has(`${cookie.name}\u0000${cookie.domain}`),
    );
    if (missing.length === 0) return;

    try {
      await context.addCookies(missing);
      this.#log.debug({ count: missing.length }, 'restored session cookies into the profile');
    } catch (error: unknown) {
      // Never fatal: the cost is a sign-in, not a failed search.
      this.#log.warn({ err: error }, 'could not restore session cookies');
    }
  }

  /** A throwaway context, optionally seeded from a saved session file. */
  async #freshContext(): Promise<BrowserContext> {
    this.#browser ??= await chromium.launch({
      headless: this.#headless,
      args: AUTOMATION_ARGS,
    });

    const saved = await this.#savedState();
    return this.#browser.newContext({
      userAgent: desktopUserAgent(this.#browser.version()),
      viewport: { width: 1440, height: 900 },
      locale: 'en-US',
      timezoneId: 'America/Los_Angeles',
      ...(saved === undefined ? {} : { storageState: saved }),
    });
  }

  /**
   * Runs work in a fresh tab on the shared context.
   *
   * The context is deliberately kept between searches: cookies and the
   * consent state an airline sets on a first visit make later requests look
   * like a returning visitor rather than a brand new one every hour.
   */
  async withPage<T>(work: (page: Page) => Promise<T>): Promise<T> {
    const context = await this.#ensureContext();
    const page = await context.newPage();
    if (this.#onResponse !== undefined) page.on('response', this.#onResponse);
    try {
      return await work(page);
    } catch (error: unknown) {
      // Before the finally below closes the page and takes the evidence with it.
      await this.#snapshot(page);
      throw error;
    } finally {
      await page.close().catch(() => undefined);
    }
  }

  /**
   * Records what the page actually was when work failed.
   *
   * Best-effort throughout: this runs while something has already gone wrong,
   * and a screenshot that fails must not replace the real error with its own.
   */
  async #snapshot(page: Page): Promise<void> {
    const directory = this.#snapshotDir;
    if (directory === undefined) return;

    this.#snapshots += 1;
    const stem = join(directory, `failure-${String(this.#snapshots).padStart(2, '0')}`);

    try {
      await mkdir(directory, { recursive: true });
      // The URL alone often settles it: a redirect away from the page we asked
      // for is a different problem from a form that did not render.
      this.#log.warn({ url: page.url(), snapshot: stem }, 'saving failure snapshot');
      await page.screenshot({ path: `${stem}.png`, fullPage: true });
      await writeFile(`${stem}.html`, await page.content());
    } catch (error: unknown) {
      this.#log.debug({ err: error }, 'could not save failure snapshot');
    }
  }

  /** The saved session file, if one has been captured and still exists. */
  async #savedState(): Promise<string | undefined> {
    const path = this.#storageStatePath;
    if (path === undefined) return undefined;

    try {
      await access(path);
    } catch {
      // Ordinary on a first run, and on every run until someone signs in.
      this.#log.debug({ path }, 'no saved browser session; starting signed out');
      return undefined;
    }

    this.#log.debug({ path }, 'restoring saved browser session');
    return path;
  }

  /**
   * Writes the current cookies and local storage back to disk.
   *
   * Explicit, and deliberately *not* called on close. An earlier version saved
   * automatically when the browser shut down, on the reasoning that cookies
   * the site had rotated should be kept. What it actually did the first time a
   * restored session came back signed out was overwrite the captured sign-in
   * with the signed-out state — turning a recoverable session into one that
   * had to be captured by hand again. Only a caller that knows the state is
   * worth keeping should ask for it.
   *
   * Best-effort: failing to save costs a later sign-in, which is not worth
   * failing a completed search over.
   */
  async saveState(): Promise<void> {
    const path = this.#storageStatePath;
    const context = this.#context;
    if (path === undefined || context === null) return;

    try {
      await mkdir(dirname(path), { recursive: true });
      await context.storageState({ path });
      this.#log.debug({ path }, 'saved browser session');
    } catch (error: unknown) {
      this.#log.warn({ err: error, path }, 'could not save browser session');
    }
  }

  /**
   * Drops the context. Worth doing when a site starts challenging the session,
   * since a stale or flagged context stays flagged.
   *
   * Any saved session is deliberately *not* deleted, and the replacement
   * context loads it again: the thing being discarded is whatever state the
   * run accumulated, not the sign-in that made searching possible at all.
   *
   * Means much less when running from a profile directory, where the state is
   * on disk and comes straight back. That is the trade taken knowingly — a
   * session that survives restarts also survives being recycled, so recycling
   * is no longer an escape from a flagged context. Delete the profile for that.
   */
  async recycle(): Promise<void> {
    const context = this.#context;
    this.#context = null;
    if (context !== null) {
      this.#log.debug('recycling browser context');
      await context.close().catch(() => undefined);
    }
  }

  async close(): Promise<void> {
    await this.recycle();
    const browser = this.#browser;
    this.#browser = null;
    if (browser !== null) await browser.close().catch(() => undefined);
  }
}

/**
 * Removes a profile lock left behind by a Chromium that is no longer running.
 *
 * The lock is how a profile directory enforces one browser at a time, and
 * Chromium removes it on a clean exit. It does not get the chance when the
 * process it belongs to is killed — which, for a monitor that runs on a laptop
 * and gets stopped whenever the laptop is needed for something else, is most of
 * the time. What follows is worse than an error: the next launch waits on a
 * holder that will never let go, so the run neither succeeds nor fails. It sits
 * in `running`, and because a job will not start a second run while one is in
 * flight, that job goes quiet permanently, with a healthy-looking process and
 * no failed run to point at.
 *
 * Only ever removed once the holder is known to be gone. The lock names it as
 * `hostname-pid`, so both are checked: a live process, or a profile last opened
 * on some other machine, is left strictly alone.
 */
export async function releaseAbandonedLock(directory: string, log: Logger): Promise<void> {
  const lock = join(directory, 'SingletonLock');

  let holder: string;
  try {
    holder = await readlink(lock);
  } catch {
    // No lock, or not a symlink. Either way there is nothing to reason about.
    return;
  }

  const separator = holder.lastIndexOf('-');
  const host = separator === -1 ? '' : holder.slice(0, separator);
  const pid = Number(holder.slice(separator + 1));

  if (host !== hostname() || !Number.isInteger(pid) || pid <= 0) {
    log.warn({ holder }, 'leaving a profile lock this machine cannot account for');
    return;
  }

  try {
    // Signal 0 checks for the process without touching it. EPERM means it is
    // alive and owned by someone else, which is still alive.
    process.kill(pid, 0);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') return;
  }

  log.info({ pid }, 'clearing a browser profile lock left by a killed process');
  await Promise.all(
    ['SingletonLock', 'SingletonCookie', 'SingletonSocket'].map((name) =>
      rm(join(directory, name), { force: true }),
    ),
  );
}

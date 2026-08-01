/**
 * Shared browser for providers that have to drive an airline's own site.
 *
 * Neither United nor American publishes an award API, so the only honest way
 * to read their availability is to ask their website the way a person would.
 * One browser is launched lazily and shared: starting Chromium costs a second
 * or two and a few hundred megabytes, which is worth paying once rather than
 * per search.
 */

import { chromium, type Browser, type BrowserContext, type Page, type Response } from 'playwright';
import type { Logger } from '../../../../logger.js';

/**
 * A current, ordinary desktop Chrome string. Playwright's default advertises
 * HeadlessChrome, which is the first thing any bot filter looks at.
 */
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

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
}

export class BrowserSession {
  readonly #headless: boolean;
  readonly #timeoutMs: number;
  readonly #log: Logger;
  readonly #onResponse: ((response: Response) => void) | undefined;

  #browser: Browser | null = null;
  #context: BrowserContext | null = null;

  constructor({ headless = true, timeoutMs = 45_000, log, onResponse }: BrowserSessionOptions) {
    this.#headless = headless;
    this.#timeoutMs = timeoutMs;
    this.#log = log;
    this.#onResponse = onResponse;
  }

  async #ensureContext(): Promise<BrowserContext> {
    if (this.#context !== null) return this.#context;

    this.#browser ??= await chromium.launch({
      headless: this.#headless,
      // Chromium otherwise sets navigator.webdriver and a handful of other
      // automation tells that airline bot filters check first.
      args: ['--disable-blink-features=AutomationControlled', '--no-sandbox'],
    });

    const context = await this.#browser.newContext({
      userAgent: USER_AGENT,
      viewport: { width: 1440, height: 900 },
      locale: 'en-US',
      timezoneId: 'America/Los_Angeles',
    });
    context.setDefaultTimeout(this.#timeoutMs);

    // Removes the residual automation flag that setting args alone leaves behind.
    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    });

    this.#context = context;
    return context;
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
    } finally {
      await page.close().catch(() => undefined);
    }
  }

  /**
   * Drops cookies and storage. Worth doing when a site starts challenging the
   * session, since a stale or flagged context stays flagged.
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

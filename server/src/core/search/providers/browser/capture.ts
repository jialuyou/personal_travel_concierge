/**
 * Reads an airline's own JSON response out of a page it is rendering.
 *
 * Parsing the rendered DOM is the obvious approach and the wrong one: markup
 * and class names change constantly, and the visible page hides fields the
 * underlying payload carries anyway, like exact seat counts. Listening for the
 * XHR the page makes to its own backend is both more stable and richer.
 */

import type { Page, Response } from 'playwright';

export class PayloadNotSeenError extends Error {
  constructor(url: string) {
    super(`no matching JSON response while loading ${url}`);
    this.name = 'PayloadNotSeenError';
  }
}

export interface CaptureOptions {
  page: Page;
  /** Recognises the response carrying results, usually by URL path. */
  matches: (response: Response) => boolean;
  /** Triggers the request, typically a navigation or a button click. */
  trigger: () => Promise<unknown>;
  timeoutMs?: number;
}

/**
 * Starts listening before triggering, because a fast response can arrive
 * before an awaited navigation resolves and would otherwise be missed.
 */
export async function captureJson<T>({
  page,
  matches,
  trigger,
  timeoutMs = 45_000,
}: CaptureOptions): Promise<T> {
  const waiting = page.waitForResponse(
    (response) => matches(response) && response.status() < 400,
    { timeout: timeoutMs },
  );

  const [response] = await Promise.all([waiting, trigger()]);
  return (await response.json()) as T;
}

/** Matches a response whose URL contains any of the given path fragments. */
export function urlContains(...fragments: string[]): (response: Response) => boolean {
  return (response) => {
    const url = response.url();
    return fragments.some((fragment) => url.includes(fragment));
  };
}

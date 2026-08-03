/**
 * Where a signed-in browser session is kept on disk.
 *
 * One file per airline rather than one shared file, so that re-authenticating
 * with United cannot invalidate American, and so a session can be deleted
 * individually when a site starts refusing it.
 */

import { join } from 'node:path';

/** Rejects anything that could escape the session directory. */
const SAFE_NAME = /^[a-z0-9-]+$/;

export function sessionFileFor(directory: string, airline: string): string {
  if (!SAFE_NAME.test(airline)) {
    throw new Error(`unusable airline name for a session file: ${airline}`);
  }
  return join(directory, `${airline}.json`);
}

/**
 * The Chromium profile directory for an airline.
 *
 * Deliberately alongside the session file rather than replacing it: both are
 * the signed-in account in a different shape, and both belong under
 * `BROWSER_STATE_DIR`, which is gitignored and kept out of images.
 *
 * A profile is locked while a browser has it open, so `npm run login` and a
 * running server cannot share one at the same moment.
 */
export function profileDirFor(directory: string, airline: string): string {
  if (!SAFE_NAME.test(airline)) {
    throw new Error(`unusable airline name for a profile directory: ${airline}`);
  }
  return join(directory, `${airline}-profile`);
}

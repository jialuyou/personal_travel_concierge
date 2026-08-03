/**
 * What a new launch actually inherits from a saved airline profile.
 *
 * Answers, without touching an airline or spending a sign-in attempt, the
 * question that decides whether the agent can run unattended: is the browser
 * still carrying the account? That question comes up every time an airline
 * changes its behaviour, and re-deriving it by hand costs a real
 * authentication — and repeated failed authentications lock accounts.
 *
 *   npm --workspace server run session -- united
 */

import { resolve } from 'node:path';
import { config as loadEnv } from 'dotenv';
import { createLogger } from '../src/logger.js';
import { BrowserSession } from '../src/core/search/providers/browser/session.js';
import { profileDirFor, sessionFileFor } from '../src/core/search/providers/browser/state.js';

/**
 * The cookies that carry an account, per airline.
 *
 * United's `AuthCookie` is the login itself and is a *session* cookie, so the
 * profile cannot keep it — `BrowserSession` replays it from the export beside
 * the profile. `Device` is the "remember this browser" token that decides
 * whether a fresh sign-in triggers a verification code.
 */
const SIGNALS: Record<string, { url: string; cookies: string[] }> = {
  united: {
    url: 'https://www.united.com',
    cookies: ['AuthCookie', 'SID', 'Session', 'User', 'Device'],
  },
  american: { url: 'https://www.aa.com', cookies: ['aa_auth', 'aadvantageNumber'] },
};

async function main(): Promise<void> {
  const [airline] = process.argv.slice(2);
  const signals = airline === undefined ? undefined : SIGNALS[airline];

  if (airline === undefined || signals === undefined) {
    console.error(`usage: npm --workspace server run session -- <${Object.keys(SIGNALS).join('|')}>`);
    process.exit(2);
  }

  loadEnv({ path: resolve(import.meta.dirname, '../../.env'), quiet: true });
  const stateDir = process.env.BROWSER_STATE_DIR ?? '.sessions';

  // Headless deliberately: this loads cookies off disk and never asks an
  // airline anything, so the headless block United applies is irrelevant here.
  const session = new BrowserSession({
    headless: true,
    log: createLogger('warn', true),
    storageStatePath: sessionFileFor(stateDir, airline),
    profileDir: profileDirFor(stateDir, airline),
  });

  await session.withPage(async (page) => {
    const cookies = await page.context().cookies(signals.url);
    console.log(`\n${String(cookies.length)} cookies restored for ${signals.url}\n`);

    for (const name of signals.cookies) {
      const found = cookies.find((cookie) => cookie.name === name);
      const shape = found === undefined ? 'absent' : `${String(found.value.length)} chars`;
      console.log(`  ${name.padEnd(12)} ${shape}`);
    }
  });

  await session.close();
  console.log('\nNo request was made to the airline; this is only what came off disk.');
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});

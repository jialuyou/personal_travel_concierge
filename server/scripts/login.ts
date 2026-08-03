/**
 * Signs in to an airline by hand once, and saves the session for the agent.
 *
 * This is the intended way to authenticate, not a fallback. An airline sign-in
 * can ask for a verification code, confirm a new device, or present a bot
 * challenge, and a person can answer all three where a script cannot. Doing it
 * once and keeping the result also means the agent is not authenticating on
 * every run, which is the behaviour airlines watch most closely.
 *
 * Nothing is typed for you and no password is read from the environment: the
 * browser opens on the airline's own sign-in page and waits. What it saves is
 * the resulting cookies — which are as good as the password, so the file lands
 * in a gitignored directory.
 *
 *   npm --workspace server run login -- united
 */

import { createInterface } from 'node:readline/promises';
import { resolve } from 'node:path';
import { config as loadEnv } from 'dotenv';
import { createLogger } from '../src/logger.js';
import { BrowserSession } from '../src/core/search/providers/browser/session.js';
import { isSignedIn } from '../src/core/search/providers/united/signin.js';
import { profileDirFor, sessionFileFor } from '../src/core/search/providers/browser/state.js';

/**
 * Where to land the person signing in.
 *
 * United's is the home page rather than anything resembling a login URL,
 * because it has none: `/en/us/account/login` answers "Page not found". Signing
 * in is a modal raised by the *Sign in* button in the header, so the only
 * workable instruction is to open the site and let them click it.
 */
const START_PAGE: Record<string, string> = {
  united: 'https://www.united.com/en/us',
  american: 'https://www.aa.com/loyalty/login',
};

async function main(): Promise<void> {
  const [airline] = process.argv.slice(2);
  const start = airline === undefined ? undefined : START_PAGE[airline];

  if (airline === undefined || start === undefined) {
    console.error(`usage: npm --workspace server run login -- <${Object.keys(START_PAGE).join('|')}>`);
    process.exit(2);
  }

  // Only the session directory is read, rather than the whole configuration:
  // this script opens a browser and needs no database, and failing for want of
  // a DATABASE_URL would be a strange way to refuse to sign someone in.
  loadEnv({ path: resolve(import.meta.dirname, '../../.env'), quiet: true });
  const log = createLogger('info', true);
  const stateDir = process.env.BROWSER_STATE_DIR ?? '.sessions';
  const path = sessionFileFor(stateDir, airline);
  const profileDir = profileDirFor(stateDir, airline);

  // Headed regardless of BROWSER_HEADLESS: the entire point is that a person
  // is here to answer whatever the airline asks.
  //
  // Signing in *into the profile the searches will use*, rather than exporting
  // cookies for them to replay. That replay was tried and does not keep United
  // signed in; being the same browser is what makes the sign-in stick.
  const session = new BrowserSession({
    headless: false,
    log,
    storageStatePath: path,
    profileDir,
  });

  console.log(`\nOpening ${start}`);
  console.log('Sign in in the browser window, including any verification step.');
  console.log('Leave the browser open, come back here, and press Enter when you are done.\n');

  await session.withPage(async (page) => {
    await page.goto(start, { waitUntil: 'domcontentloaded' });

    const input = createInterface({ input: process.stdin, output: process.stdout });
    await input.question('Press Enter once you are signed in... ');
    input.close();

    // Reported rather than enforced. The markers are guesses, and refusing to
    // save a session because a selector moved would throw away the sign-in
    // that just happened.
    const recognised = await isSignedIn(page, 5_000);
    console.log(
      recognised
        ? '\nSigned-in account detected.'
        : '\nCould not detect an account on the page. Saving anyway — if searches still fail,\n' +
            'the markers in united/signin.ts need correcting against this page.',
    );

    await session.saveState();
  });

  await session.close();
  console.log(`\nSigned-in profile kept in ${resolve(profileDir)}`);
  console.log(`A cookie export was also written to ${resolve(path)}`);
  console.log('Treat both as passwords: anyone holding them is signed in as you.');
  console.log('Close this browser before running a search — a profile allows one at a time.');
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});

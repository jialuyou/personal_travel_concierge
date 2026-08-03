/**
 * Runs one live award search and saves everything the airline sent back.
 *
 * The parsers in this repo are written against payloads that are undocumented
 * and change without notice, so they are guesses until a real response says
 * otherwise. This script closes that loop.
 *
 * It runs the real provider rather than a copy of its logic. That matters more
 * than it sounds: American's search cannot be deep-linked and has to be driven
 * through its form, so a probe that built its own URL would be exercising a
 * path the agent never takes and would pass while the provider was broken.
 *
 * Runs headed by default, so a bot challenge can be solved by hand and the
 * page watched rather than guessed at.
 *
 *   npm run probe -- united SFO PEK 2026-10-15
 *   npm run probe -- american SFO PEK 2026-10-21 --headless
 *   npm run probe -- united SFO PEK 2026-10-21 --days=30
 *   npm run probe -- united SFO SHE 2026-10-01 --cash
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { config as loadEnv } from 'dotenv';
import type { Response } from 'playwright';
import { createLogger } from '../src/logger.js';
import { addDays } from '../src/core/search/dates.js';
import type { AwardSearchQuery } from '../src/core/search/model.js';
import type { SearchProvider } from '../src/core/search/provider.js';
import { BrowserSession } from '../src/core/search/providers/browser/session.js';
import { profileDirFor, sessionFileFor } from '../src/core/search/providers/browser/state.js';
import type { BrowserProviderOptions } from '../src/core/search/providers/browser/provider.js';
import { UnitedProvider } from '../src/core/search/providers/united/provider.js';
import { AmericanProvider } from '../src/core/search/providers/american/provider.js';

const PROVIDERS: Record<string, (options: BrowserProviderOptions) => SearchProvider> = {
  united: (options) => {
    const credentials = unitedCredentials();
    return new UnitedProvider({ ...options, ...(credentials === undefined ? {} : { credentials }) });
  },
  american: (options) => new AmericanProvider(options),
};

/**
 * Airline credentials from the environment, if a complete pair is there.
 *
 * Read here rather than through `loadConfig` because that validates a database
 * URL and half a dozen other settings this script has no use for, and refusing
 * to open a browser for want of Postgres would be absurd.
 */
function unitedCredentials(): { username: string; password: string } | undefined {
  const username = process.env.UNITED_USERNAME;
  const password = process.env.UNITED_PASSWORD;
  if (username === undefined || password === undefined) return undefined;
  if (username === '' || password === '') return undefined;
  return { username, password };
}

async function main(): Promise<void> {
  // Same narrow read as `login`: the session directory and airline credentials,
  // without dragging in a database URL this script has no use for.
  loadEnv({ path: resolve(import.meta.dirname, '../../.env'), quiet: true });

  const [name, origin, destination, date, ...flags] = process.argv.slice(2);
  const build = name === undefined ? undefined : PROVIDERS[name];

  if (
    name === undefined ||
    build === undefined ||
    origin === undefined ||
    destination === undefined ||
    date === undefined
  ) {
    console.error(
      'usage: npm run probe -- <united|american> <ORIGIN> <DEST> <YYYY-MM-DD> [--days=N] [--cash] [--headless]',
    );
    process.exit(2);
  }

  const headless = flags.includes('--headless');
  const days = readDays(flags);
  const outputDir = join(process.cwd(), 'probe-output', `${name}-${origin}-${destination}-${date}`);
  await mkdir(outputDir, { recursive: true });

  let saved = 0;
  // Every response, whatever its type, so that a payload arriving somewhere
  // unexpected can be found rather than guessed at. United prices cash fares
  // through a different call than awards, and nothing in the JSON that was
  // being recorded said so.
  const seen: string[] = [];
  const record = (response: Response): void => {
    const type = response.headers()['content-type'] ?? '';
    seen.push(`${response.status()} ${type.split(';')[0] ?? ''} ${response.url()}`);
    if (!type.includes('json')) return;

    void response
      .text()
      .then(async (body) => {
        if (body.trim() === '') return;
        saved += 1;

        const url = response.url();
        const short = new URL(url).pathname.replace(/\W+/g, '_').slice(-80);
        const file = join(outputDir, `${String(saved).padStart(3, '0')}-${short}.json`);
        await writeFile(file, body);
        console.log(`  ${response.status()} ${url.slice(0, 110)}`);
        console.log(`    -> ${file} (${body.length} bytes)`);
      })
      .catch(() => undefined);
  };

  const log = createLogger('debug', true);
  // The same signed-in profile the server would use, so a probe exercises the
  // signed-in path rather than a signed-out one the scheduler never takes.
  const stateDir = process.env.BROWSER_STATE_DIR ?? '.sessions';
  const session = new BrowserSession({
    headless,
    log,
    onResponse: record,
    timeoutMs: 90_000,
    snapshotDir: outputDir,
    storageStatePath: sessionFileFor(stateDir, name),
    profileDir: profileDirFor(stateDir, name),
  });
  const provider = build({
    session,
    log,
    // One window, a couple of detail fetches: enough to see both phases work
    // without a long run while someone watches.
    detailDatesPerWindow: 2,
    maxPageLoadsPerRun: 4,
  });

  const query: AwardSearchQuery = {
    origins: [origin.toUpperCase()],
    destinations: [destination.toUpperCase()],
    startDate: date,
    endDate: addDays(date, days - 1),
    cabins: ['J'],
    programs: [],
  };

  const range = days === 1 ? `on ${date}` : `${date} … ${query.endDate} (${days} days)`;
  console.log(`\nprobing ${name}: ${origin} → ${destination} ${range}\n`);
  if (!headless) console.log('solve any bot challenge in the browser window if one appears\n');

  try {
    // The cash side asks a different question and returns one answer, so it
    // reports on its own rather than being squeezed into the award summary.
    if (flags.includes('--cash')) {
      if (!(provider instanceof UnitedProvider)) {
        console.error('--cash is only implemented for united');
      } else {
        const itineraries = await provider.cashItineraries({
          origin: origin.toUpperCase(),
          destination: destination.toUpperCase(),
          date,
          cabin: 'Y',
        });
        console.log(`\n${itineraries.length} cash itineraries\n`);
        for (const itinerary of itineraries) {
          const path = [itinerary.origin, ...itinerary.connections, itinerary.destination].join('-');
          const economy = itinerary.prices.find((price) => price.cabin === 'Y');
          const fare = economy === undefined ? 'no economy' : `$${(economy.priceCents / 100).toFixed(0)}`;
          console.log(
            `  ${itinerary.stops} stop  departs ${itinerary.departAt}  arrives ${itinerary.arriveAt ?? '?'}  ${path.padEnd(20)} ${fare}`,
          );
        }
        await writeFile(join(outputDir, 'cash.json'), JSON.stringify(itineraries, null, 2));
      }
      console.log(`\ncaptured ${saved} JSON responses into ${outputDir}`);
      await writeFile(join(outputDir, 'responses.txt'), seen.join('\n'));
      await session.close();
      return;
    }

    const result = await provider.search(query);
    console.log(`\nprovider returned ${result.offers.length} offers`);
    const calendar = result.offers.filter((offer) => offer.fidelity === 'calendar');
    console.log(`  ${calendar.length} at calendar fidelity, ${result.offers.length - calendar.length} full itineraries`);
    console.log(`  ${result.callsUsed} page loads`);

    // How wide the strip really is, which is what sets a provider's
    // calendarSpanDays. Reported as observed dates rather than inferred from
    // the count, since one date can appear once per cabin.
    const dates = [...new Set(result.offers.map((offer) => offer.flightDate))].sort();
    const span = dates.length === 0 ? 'none' : `${dates[0] ?? ''} … ${dates.at(-1) ?? ''}`;
    console.log(`  ${dates.length} distinct dates priced: ${span}`);
    for (const offer of result.offers.slice(0, 8)) console.log(`  ${JSON.stringify(offer)}`);
    await writeFile(join(outputDir, 'result.json'), JSON.stringify(result, null, 2));
  } catch (error: unknown) {
    console.error('\nsearch failed:', error);
  }

  console.log(`\ncaptured ${saved} JSON responses into ${outputDir}`);
  await writeFile(join(outputDir, 'responses.txt'), seen.join('\n'));
  await session.close();
}

/**
 * Widens the search window past the single anchor date.
 *
 * A one-day probe cannot answer the question probes are mostly run to answer.
 * The providers filter a calendar strip down to the window they were given, so
 * asking about one date reports one date back however many the airline sent,
 * and the strip width — the number that sets `calendarSpanDays` — stays
 * invisible.
 */
function readDays(flags: readonly string[]): number {
  const flag = flags.find((value) => value.startsWith('--days='));
  if (flag === undefined) return 1;

  const parsed = Number(flag.slice('--days='.length));
  if (!Number.isInteger(parsed) || parsed < 1) {
    console.error(`ignoring ${flag}: expected a whole number of days`);
    return 1;
  }
  return parsed;
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});

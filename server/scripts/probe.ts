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
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Response } from 'playwright';
import { createLogger } from '../src/logger.js';
import type { AwardSearchQuery } from '../src/core/search/model.js';
import type { SearchProvider } from '../src/core/search/provider.js';
import { BrowserSession } from '../src/core/search/providers/browser/session.js';
import type { BrowserProviderOptions } from '../src/core/search/providers/browser/provider.js';
import { UnitedProvider } from '../src/core/search/providers/united/provider.js';
import { AmericanProvider } from '../src/core/search/providers/american/provider.js';

const PROVIDERS: Record<string, (options: BrowserProviderOptions) => SearchProvider> = {
  united: (options) => new UnitedProvider(options),
  american: (options) => new AmericanProvider(options),
};

async function main(): Promise<void> {
  const [name, origin, destination, date, ...flags] = process.argv.slice(2);
  const build = name === undefined ? undefined : PROVIDERS[name];

  if (
    build === undefined ||
    origin === undefined ||
    destination === undefined ||
    date === undefined
  ) {
    console.error(
      'usage: npm run probe -- <united|american> <ORIGIN> <DEST> <YYYY-MM-DD> [--headless]',
    );
    process.exit(2);
  }

  const headless = flags.includes('--headless');
  const outputDir = join(process.cwd(), 'probe-output', `${name}-${origin}-${destination}-${date}`);
  await mkdir(outputDir, { recursive: true });

  let saved = 0;
  const record = (response: Response): void => {
    const type = response.headers()['content-type'] ?? '';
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
  const session = new BrowserSession({ headless, log, onResponse: record, timeoutMs: 90_000 });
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
    endDate: date,
    cabins: ['J'],
    programs: [],
  };

  console.log(`\nprobing ${name}: ${origin} → ${destination} on ${date}\n`);
  if (!headless) console.log('solve any bot challenge in the browser window if one appears\n');

  try {
    const result = await provider.search(query);
    console.log(`\nprovider returned ${result.offers.length} offers`);
    const calendar = result.offers.filter((offer) => offer.fidelity === 'calendar');
    console.log(`  ${calendar.length} at calendar fidelity, ${result.offers.length - calendar.length} full itineraries`);
    console.log(`  ${result.callsUsed} page loads`);
    for (const offer of result.offers.slice(0, 8)) console.log(`  ${JSON.stringify(offer)}`);
    await writeFile(join(outputDir, 'result.json'), JSON.stringify(result, null, 2));
  } catch (error: unknown) {
    console.error('\nsearch failed:', error);
  }

  console.log(`\ncaptured ${saved} JSON responses into ${outputDir}`);
  await session.close();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});

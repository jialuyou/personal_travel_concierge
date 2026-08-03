/**
 * Assembles the award data sources available in this deployment.
 *
 * Sources are declared as factories that either produce a provider or explain
 * why they cannot. Adding Seats.aero, a United scraper, or an Aeroplan client
 * means appending a factory here — the registry, the agent, and the API stay
 * as they are.
 */

import type { Config } from '../../../config.js';
import type { Logger } from '../../../logger.js';
import type { SearchProvider } from '../provider.js';
import { ProviderRegistry } from '../registry.js';
import { AmericanProvider } from './american/provider.js';
import { BrowserSession } from './browser/session.js';
import { profileDirFor, sessionFileFor, snapshotDirFor } from './browser/state.js';
import type { BrowserProviderOptions } from './browser/provider.js';
import { FixtureSearchProvider } from './fixture.js';
import { UnitedProvider } from './united/provider.js';

export interface ProviderFactory {
  id: string;
  displayName: string;
  /** Builds the provider, given a browser and whatever the config supplies. */
  create(options: BrowserProviderOptions, config: Config): SearchProvider;
}

/**
 * Sources that read an airline's own site. In preference order: United prices
 * a month per request where American prices a week, so it answers a given
 * search for a fraction of the page loads.
 */
const BROWSER_SOURCES: ProviderFactory[] = [
  {
    id: 'united',
    displayName: 'United MileagePlus',
    create: (options, config) =>
      new UnitedProvider({
        ...options,
        // Both or neither; the config refuses a half-filled pair. Absent means
        // the provider depends on a session captured by `npm run login`.
        ...(config.UNITED_USERNAME === undefined || config.UNITED_PASSWORD === undefined
          ? {}
          : {
              credentials: {
                username: config.UNITED_USERNAME,
                password: config.UNITED_PASSWORD,
              },
            }),
      }),
  },
  {
    id: 'american',
    displayName: 'American AAdvantage',
    create: (options) => new AmericanProvider(options),
  },
];

export function buildProviderRegistry(config: Config, log: Logger): ProviderRegistry {
  const registry = new ProviderRegistry();

  const requested = new Set(
    (config.BROWSER_PROVIDERS ?? '')
      .split(',')
      .map((id) => id.trim().toLowerCase())
      .filter((id) => id.length > 0),
  );

  // One browser per airline, created only when something wants it, so a
  // deployment with them all off never launches Chromium.
  //
  // Per airline rather than shared because the signed-in session is: each
  // carries its own cookies, and re-authenticating with one airline should not
  // disturb another. The cost is a second Chromium when both are enabled,
  // which is the cheaper side of the trade.
  const sessions = new Map<string, BrowserSession>();
  const sessionFor = (airline: string): BrowserSession => {
    const existing = sessions.get(airline);
    if (existing !== undefined) return existing;

    const created = new BrowserSession({
      headless: config.BROWSER_HEADLESS ?? true,
      log: log.child({ airline }),
      storageStatePath: sessionFileFor(config.BROWSER_STATE_DIR, airline),
      // The profile `npm run login` signed into. Cookies alone were not enough
      // to keep United signed in; the whole browser is.
      profileDir: profileDirFor(config.BROWSER_STATE_DIR, airline),
      // Scheduled runs happen while nobody is watching, and an airline page
      // that changed shape leaves an error message with no page attached to
      // it. `npm run probe` captures these because someone is there to read
      // them; a 2am failure needs them more, not less.
      snapshotDir: snapshotDirFor(config.BROWSER_STATE_DIR, airline),
    });
    sessions.set(airline, created);
    registry.onClose(() => created.close());
    return created;
  };

  for (const source of BROWSER_SOURCES) {
    if (!requested.has(source.id)) {
      registry.registerUnavailable({
        id: source.id,
        displayName: source.displayName,
        reason: 'not listed in BROWSER_PROVIDERS',
      });
      continue;
    }
    registry.register(source.create({ session: sessionFor(source.id), log }, config));
  }

  registry.registerUnavailable({
    id: 'seats-aero',
    displayName: 'Seats.aero Partner API',
    reason: 'not implemented yet',
  });

  // `auto` retires the fixture the moment a real source appears, so fabricated
  // availability can never be emailed as though it were bookable.
  const useFixture =
    config.FIXTURE_PROVIDER === 'on' ||
    (config.FIXTURE_PROVIDER === 'auto' && !registry.canSearch);

  if (useFixture) {
    registry.register(new FixtureSearchProvider({ seed: config.FIXTURE_SEED }));
    log.warn(
      { seed: config.FIXTURE_SEED },
      'using the fixture search provider — award results are generated, not real availability',
    );
  } else {
    registry.registerUnavailable({
      id: 'fixture',
      displayName: 'Fixture (generated sample data)',
      reason:
        config.FIXTURE_PROVIDER === 'off'
          ? 'disabled by FIXTURE_PROVIDER=off'
          : 'a real search provider is configured',
    });
  }

  return registry;
}

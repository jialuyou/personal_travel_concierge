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
import type { BrowserProviderOptions } from './browser/provider.js';
import { FixtureSearchProvider } from './fixture.js';
import { UnitedProvider } from './united/provider.js';

export interface ProviderFactory {
  id: string;
  displayName: string;
  /** Returns the provider, or the reason an operator cannot use it yet. */
  create(options: BrowserProviderOptions): SearchProvider;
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
    create: (options) => new UnitedProvider(options),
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

  // One browser for every airline, created only if something wants it, so a
  // deployment that has turned them all off never launches Chromium.
  let session: BrowserSession | undefined;
  const sessionFor = (): BrowserSession => {
    if (session === undefined) {
      session = new BrowserSession({ headless: config.BROWSER_HEADLESS ?? true, log });
      const owned = session;
      registry.onClose(() => owned.close());
    }
    return session;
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
    registry.register(source.create({ session: sessionFor(), log }));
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

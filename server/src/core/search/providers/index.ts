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
import { FixtureSearchProvider } from './fixture.js';

export interface ProviderFactory {
  id: string;
  displayName: string;
  /** Returns the provider, or the reason an operator cannot use it yet. */
  create(config: Config): SearchProvider | { unavailable: string };
}

/**
 * Real sources, in preference order. Empty until the first one lands; the
 * fixture provider below keeps the platform exercisable until then.
 */
const SOURCES: ProviderFactory[] = [];

export function buildProviderRegistry(config: Config, log: Logger): ProviderRegistry {
  const registry = new ProviderRegistry();

  for (const source of SOURCES) {
    const created = source.create(config);
    if ('unavailable' in created) {
      registry.registerUnavailable({
        id: source.id,
        displayName: source.displayName,
        reason: created.unavailable,
      });
      continue;
    }
    registry.register(created);
  }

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

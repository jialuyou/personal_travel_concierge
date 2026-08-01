import { describe, expect, it } from 'vitest';
import type { AwardSearchResult } from './model.js';
import type { SearchProvider } from './provider.js';
import { ProviderRegistry } from './registry.js';

function stub(id: string): SearchProvider {
  return {
    id,
    displayName: id,
    estimateCalls: () => 1,
    search: (): Promise<AwardSearchResult> => Promise.resolve({ offers: [], callsUsed: 0 }),
  };
}

describe('ProviderRegistry', () => {
  it('reports that it cannot search when empty', () => {
    expect(new ProviderRegistry().canSearch).toBe(false);
  });

  it('can search as soon as any source is registered, whichever it is', () => {
    const registry = new ProviderRegistry();
    registry.register(stub('united'));
    expect(registry.canSearch).toBe(true);
  });

  it('rejects a duplicate id rather than shadowing the first source', () => {
    const registry = new ProviderRegistry();
    registry.register(stub('seats-aero'));
    expect(() => registry.register(stub('seats-aero'))).toThrow(/duplicate/);
  });

  it('selects every source when a job names none', () => {
    const registry = new ProviderRegistry();
    registry.register(stub('a'));
    registry.register(stub('b'));
    expect(registry.select().providers.map((provider) => provider.id)).toEqual(['a', 'b']);
  });

  it('selects only the named sources', () => {
    const registry = new ProviderRegistry();
    registry.register(stub('a'));
    registry.register(stub('b'));
    const { providers, problems } = registry.select(['b']);
    expect(providers.map((provider) => provider.id)).toEqual(['b']);
    expect(problems).toEqual([]);
  });

  it('reports a named source that is unavailable instead of silently substituting another', () => {
    const registry = new ProviderRegistry();
    registry.register(stub('a'));
    const { providers, problems } = registry.select(['a', 'gone']);
    expect(providers.map((provider) => provider.id)).toEqual(['a']);
    expect(problems).toEqual(['search provider "gone" is not available']);
  });

  it('lists unavailable sources with the reason an operator needs', () => {
    const registry = new ProviderRegistry();
    registry.register(stub('fixture'));
    registry.registerUnavailable({
      id: 'seats-aero',
      displayName: 'Seats.aero',
      reason: 'SEATS_API_KEY not set',
    });

    expect(registry.statuses()).toEqual([
      { id: 'fixture', displayName: 'fixture', available: true },
      {
        id: 'seats-aero',
        displayName: 'Seats.aero',
        available: false,
        reason: 'SEATS_API_KEY not set',
      },
    ]);
  });

  it('does not count an unavailable source as a searching capability', () => {
    const registry = new ProviderRegistry();
    registry.registerUnavailable({ id: 'seats-aero', displayName: 'Seats.aero', reason: 'no key' });
    expect(registry.canSearch).toBe(false);
  });
});

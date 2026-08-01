import { describe, expect, it } from 'vitest';
import type { AwardSearchQuery } from '../model.js';
import { FixtureSearchProvider } from './fixture.js';

function query(overrides: Partial<AwardSearchQuery> = {}): AwardSearchQuery {
  return {
    origins: ['SFO', 'SJC'],
    destinations: ['HND', 'NRT'],
    cabins: ['J'],
    programs: ['united', 'aeroplan'],
    startDate: '2026-10-01',
    endDate: '2026-10-14',
    ...overrides,
  };
}

describe('FixtureSearchProvider', () => {
  it('produces offers for a normal query', async () => {
    const result = await new FixtureSearchProvider().search(query());
    expect(result.offers.length).toBeGreaterThan(0);
  });

  it('is deterministic, so a repeated run detects no spurious changes', async () => {
    const provider = new FixtureSearchProvider({ seed: 7 });
    const first = await provider.search(query());
    const second = await provider.search(query());
    expect(second.offers).toEqual(first.offers);
  });

  it('produces a different market for a different seed, so change detection has movement', async () => {
    const first = await new FixtureSearchProvider({ seed: 1 }).search(query());
    const second = await new FixtureSearchProvider({ seed: 2 }).search(query());
    expect(second.offers).not.toEqual(first.offers);
  });

  it('only returns offers matching the query it was given', async () => {
    const asked = query();
    const { offers } = await new FixtureSearchProvider().search(asked);

    for (const offer of offers) {
      expect(asked.origins).toContain(offer.origin);
      expect(asked.destinations).toContain(offer.destination);
      expect(asked.cabins).toContain(offer.cabin);
      expect(asked.programs).toContain(offer.program);
      expect(offer.flightDate >= asked.startDate).toBe(true);
      expect(offer.flightDate <= asked.endDate).toBe(true);
    }
  });

  it('attributes every offer to itself, so generated data is never mistaken for real', async () => {
    const { offers } = await new FixtureSearchProvider().search(query());
    expect(offers.every((offer) => offer.provider === 'fixture')).toBe(true);
  });

  it('produces values in plausible ranges for the cabin', async () => {
    const { offers } = await new FixtureSearchProvider().search(query({ cabins: ['J'] }));

    for (const offer of offers) {
      expect(offer.mileageCost).toBeGreaterThanOrEqual(70_000);
      expect(offer.mileageCost).toBeLessThanOrEqual(145_000);
      expect(offer.taxesCents).toBeGreaterThan(0);
      expect(offer.remainingSeats).toBeGreaterThanOrEqual(1);
      expect(offer.airlines.length).toBeGreaterThan(0);
      // A non-stop is one carrier by construction; a connection may repeat one.
      if (offer.direct) expect(offer.airlines).toHaveLength(1);
    }
  });

  it('makes first class scarcer than economy', async () => {
    const economy = await new FixtureSearchProvider().search(query({ cabins: ['Y'] }));
    const first = await new FixtureSearchProvider().search(query({ cabins: ['F'] }));
    expect(economy.offers.length).toBeGreaterThan(first.offers.length);
  });

  it('never returns a same-airport itinerary', async () => {
    const { offers } = await new FixtureSearchProvider().search(
      query({ origins: ['SFO', 'HND'], destinations: ['SFO', 'HND'] }),
    );
    expect(offers.every((offer) => offer.origin !== offer.destination)).toBe(true);
  });

  it('attributes results even when the query places no program restriction', async () => {
    const { offers } = await new FixtureSearchProvider().search(query({ programs: [] }));
    expect(offers.length).toBeGreaterThan(0);
    expect(offers.every((offer) => offer.program.length > 0)).toBe(true);
  });

  it('caps output so a year-wide job cannot generate an unbounded set', async () => {
    const { offers } = await new FixtureSearchProvider().search(
      query({
        origins: ['SFO', 'SJC', 'OAK', 'LAX'],
        destinations: ['HND', 'NRT', 'KIX', 'ITM'],
        cabins: ['Y', 'W', 'J', 'F'],
        startDate: '2026-01-01',
        endDate: '2026-12-31',
      }),
    );
    expect(offers.length).toBeLessThanOrEqual(400);
  });

  it('charges one call per query, matching an aggregator that batches routes', async () => {
    const provider = new FixtureSearchProvider();
    expect(provider.estimateCalls()).toBe(1);
    expect((await provider.search(query())).callsUsed).toBe(1);
  });
});

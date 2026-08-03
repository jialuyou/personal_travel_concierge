import { describe, expect, it } from 'vitest';
import type { CashItinerary } from '../search/model.js';
import { qualifyingCabins, signatureOf, worthTelling } from './interest.js';

function itinerary(overrides: Partial<CashItinerary> = {}): CashItinerary {
  return {
    origin: 'SFO',
    destination: 'PEK',
    departAt: '10:35',
    arriveAt: '14:20',
    stops: 0,
    connections: [],
    prices: [
      { cabin: 'Y', fareName: 'United Economy', priceCents: 76_900 },
      { cabin: 'W', fareName: 'United Premium Plus', priceCents: 132_000 },
      { cabin: 'J', fareName: 'United Polaris', priceCents: 465_700 },
    ],
    ...overrides,
  };
}

const LIMITS = { W: 145_000, J: 200_000 };

describe('qualifyingCabins', () => {
  it('reports premium economy under its ceiling', () => {
    const matches = qualifyingCabins(itinerary(), LIMITS, 0);
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({ cabin: 'W', priceCents: 132_000 });
  });

  it('ignores economy, which is not being watched', () => {
    const cheap = itinerary({
      prices: [{ cabin: 'Y', fareName: 'United Economy', priceCents: 40_000 }],
    });
    expect(qualifyingCabins(cheap, LIMITS, 0)).toEqual([]);
  });

  it('says nothing about a cabin that costs more than its ceiling', () => {
    const dear = itinerary({
      prices: [{ cabin: 'W', fareName: 'United Premium Plus', priceCents: 145_100 }],
    });
    expect(qualifyingCabins(dear, LIMITS, 0)).toEqual([]);
  });

  it('takes a price exactly at the ceiling', () => {
    const exact = itinerary({
      prices: [{ cabin: 'W', fareName: 'United Premium Plus', priceCents: 145_000 }],
    });
    expect(qualifyingCabins(exact, LIMITS, 0)).toHaveLength(1);
  });

  /**
   * One page load prices every cabin, so an itinerary can be news twice over
   * for two different reasons, and reporting only the best would drop one.
   */
  it('reports both cabins when both are within their ceilings', () => {
    const bargain = itinerary({
      prices: [
        { cabin: 'W', fareName: 'United Premium Plus', priceCents: 132_000 },
        { cabin: 'J', fareName: 'United Polaris', priceCents: 198_000 },
      ],
    });
    expect(qualifyingCabins(bargain, LIMITS, 0).map((match) => match.cabin)).toEqual(['W', 'J']);
  });

  it('drops an itinerary with more stops than the route allows', () => {
    const connecting = itinerary({ stops: 1, connections: ['NRT'] });
    expect(qualifyingCabins(connecting, LIMITS, 0)).toEqual([]);
    expect(qualifyingCabins(connecting, LIMITS, 1)).toHaveLength(1);
  });
});

describe('signatureOf', () => {
  it('names the route and both times', () => {
    expect(signatureOf(itinerary({ stops: 1, connections: ['PVG'] }))).toBe(
      'SFO-PVG-PEK 10:35-14:20',
    );
  });

  /**
   * A real page offered three departures at the same minute through the same
   * connection, differing only in the onward flight. Without the arrival they
   * are one fare, and two of the three are never mentioned.
   */
  it('tells apart two departures at the same minute that land differently', () => {
    expect(signatureOf(itinerary())).not.toBe(signatureOf(itinerary({ arriveAt: '20:15' })));
  });
});

describe('worthTelling', () => {
  it('reports a fare never mentioned', () => {
    expect(worthTelling(132_000, undefined)).toBe(true);
  });

  it('stays quiet about the same fare at the same price', () => {
    expect(worthTelling(132_000, { priceCents: 132_000 })).toBe(false);
  });

  it('speaks up when it gets cheaper', () => {
    expect(worthTelling(119_900, { priceCents: 132_000 })).toBe(true);
  });

  /**
   * Still under the ceiling, so still buyable, and already reported as such.
   * A second email would be saying the same thing less well.
   */
  it('stays quiet when it rises but remains within the ceiling', () => {
    expect(worthTelling(141_000, { priceCents: 132_000 })).toBe(false);
  });
});

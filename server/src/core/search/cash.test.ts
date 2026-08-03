import { describe, expect, it } from 'vitest';
import type { AwardOffer, CashItinerary } from './model.js';
import { judgeCash, matchCashItinerary } from './cash.js';

function award(overrides: Partial<AwardOffer> = {}): AwardOffer {
  return {
    provider: 'united',
    program: 'united',
    origin: 'SFO',
    destination: 'SHE',
    flightDate: '2026-10-01',
    cabin: 'J',
    mileageCost: 110_000,
    taxesCents: 1_300,
    remainingSeats: 1,
    direct: false,
    airlines: ['UA', 'CA'],
    fidelity: 'itinerary',
    legs: [
      {
        origin: 'SFO',
        destination: 'PEK',
        carrier: 'UA',
        flightNumber: '888',
        departAt: '2026-10-01 10:35',
      },
      { origin: 'PEK', destination: 'SHE', carrier: 'CA', flightNumber: '1651' },
    ],
    ...overrides,
  };
}

function itinerary(overrides: Partial<CashItinerary> = {}): CashItinerary {
  return {
    origin: 'SFO',
    destination: 'SHE',
    departAt: '10:35',
    arriveAt: '10:00',
    stops: 1,
    connections: ['PEK'],
    prices: [{ cabin: 'Y', fareName: 'United Economy', priceCents: 198_000 }],
    ...overrides,
  };
}

/**
 * The October search this is drawn from, which is what makes it worth writing
 * down: the cheapest economy on the route was $796 and the economy price on
 * the flights the award was actually on was $1,980. Reading the route minimum
 * declared a $796 companion seat on an aircraft leaving two and a half hours
 * later, from a different airline, through a different country.
 */
const SHANGHAI = itinerary({
  departAt: '13:00',
  arriveAt: '12:25',
  connections: ['PVG'],
  prices: [{ cabin: 'Y', fareName: 'United Economy', priceCents: 79_600 }],
});

describe('matchCashItinerary', () => {
  it('picks the itinerary the award is on, not the cheapest on the route', () => {
    const matched = matchCashItinerary(award(), [SHANGHAI, itinerary()]);
    expect(matched?.connections).toEqual(['PEK']);
    expect(matched?.prices[0]?.priceCents).toBe(198_000);
  });

  it('will not match on the departure time alone', () => {
    const elsewhere = itinerary({ connections: ['ICN'] });
    expect(matchCashItinerary(award(), [elsewhere])).toBeNull();
  });

  it('will not match on the connection alone', () => {
    const later = itinerary({ departAt: '19:49', connections: ['PEK'] });
    expect(matchCashItinerary(award(), [later])).toBeNull();
  });

  /**
   * A real page offered 10:35 AM through Beijing arriving 8:20 PM and 10:00 AM,
   * which are different onward flights at the same price point. Nothing
   * available here says which the award was.
   */
  it('refuses to guess between two itineraries it cannot tell apart', () => {
    const twin = itinerary({ arriveAt: '20:20' });
    expect(matchCashItinerary(award(), [itinerary(), twin])).toBeNull();
  });

  /**
   * The real October page offered three 10:35 AM departures through Beijing at
   * $1,980, $5,461 and $5,619. They are told apart by when they land, which the
   * award states as its last leg's arrival.
   */
  it('separates same-departure routings by when they land', () => {
    const landed = award({
      legs: [
        {
          origin: 'SFO',
          destination: 'PEK',
          carrier: 'UA',
          flightNumber: '888',
          departAt: '2026-10-01 10:35',
        },
        {
          origin: 'PEK',
          destination: 'SHE',
          carrier: 'CA',
          flightNumber: '1651',
          arriveAt: '2026-10-03 10:00',
        },
      ],
    });

    const dearer = itinerary({
      arriveAt: '20:20',
      prices: [{ cabin: 'Y', fareName: 'United Economy', priceCents: 546_100 }],
    });

    const matched = matchCashItinerary(landed, [dearer, itinerary()]);
    expect(matched?.prices[0]?.priceCents).toBe(198_000);
  });

  it('has nothing to match on when the award has no legs', () => {
    const calendarOnly = award({ legs: undefined as never, fidelity: 'calendar' });
    expect(matchCashItinerary(calendarOnly, [itinerary()])).toBeNull();
  });
});

describe('judgeCash', () => {
  const gate = { limitCents: 120_000, cabin: 'Y' as const };

  it('rejects the award whose companion seat costs more than the ceiling', () => {
    expect(judgeCash(award(), [SHANGHAI, itinerary()], gate)).toEqual({
      kind: 'over',
      priceCents: 198_000,
    });
  });

  it('accepts one whose companion seat is within it', () => {
    const affordable = itinerary({
      prices: [{ cabin: 'Y', fareName: 'United Economy', priceCents: 79_600 }],
    });
    expect(judgeCash(award(), [affordable], gate)).toEqual({ kind: 'within', priceCents: 79_600 });
  });

  /**
   * Distinct from "over" on purpose. This reads a rendered page and will break
   * one day; calling that "too expensive" would stop the alerts and look
   * exactly like an empty market.
   */
  it('says it does not know rather than guessing when nothing could be read', () => {
    expect(judgeCash(award(), [], gate).kind).toBe('unknown');
  });

  it('says it does not know when no itinerary matches the award', () => {
    expect(judgeCash(award(), [SHANGHAI], gate).kind).toBe('unknown');
  });

  it('says it does not know when the cabin is not sold on that itinerary', () => {
    const businessOnly = itinerary({
      prices: [{ cabin: 'J', fareName: 'United Polaris business', priceCents: 465_600 }],
    });
    expect(judgeCash(award(), [businessOnly], gate).kind).toBe('unknown');
  });
});

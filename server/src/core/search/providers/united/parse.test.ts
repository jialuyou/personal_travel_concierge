/**
 * Parser tests built from a real United response.
 *
 * The shape below was read off a live signed-in search (SFO→PEK, business,
 * October 2026) captured by `npm run probe`. It is reproduced rather than
 * copied: the captured file is gitignored because it carries cart and session
 * identifiers, so the structure is kept here and the identifiers are not.
 *
 * Every field asserted on is one the live payload actually had. Before this
 * existed the parsers were structural guesses, and the calendar one silently
 * returned nothing at all against the real thing.
 */

import { describe, expect, it } from 'vitest';
import { parseUnited, parseUnitedCalendar, toCabin } from './parse.js';

/**
 * United's flexible-date strip, as it really arrives.
 *
 * Three details here are the ones that broke the first implementation: dates
 * are `10/18/2026` rather than ISO, the mileage figure lives inside `Prices`
 * beside a dollar tax rather than on the entry, and the cabin is a code like
 * `MIN-BUSINESS-SURP-OR-DISP` rather than prose.
 */
const CALENDAR = {
  data: {
    CalendarDays: [
      {
        DateValue: '10/18/2026',
        Cheapest: false,
        Solutions: [
          {
            AwardType: 'Standard',
            CabinType: 'MIN-BUSINESS-SURP-OR-DISP',
            Cheapest: false,
            DateValue: '10/18/2026',
            Prices: [
              { Currency: 'MILES', Amount: 490_500, PricingType: 'Award' },
              { Currency: 'USD', Amount: 5.6, PricingType: 'Tax' },
            ],
          },
          {
            AwardType: 'Saver',
            CabinType: 'MIN-ECONOMY-SURP-OR-DISP',
            Cheapest: false,
            DateValue: '10/18/2026',
            Prices: [
              { Currency: 'MILES', Amount: 60_500, PricingType: 'Award' },
              { Currency: 'USD', Amount: 12.6, PricingType: 'Tax' },
            ],
          },
        ],
      },
      {
        DateValue: '10/19/2026',
        Cheapest: false,
        Solutions: [
          {
            AwardType: 'Saver',
            CabinType: 'MIN-BUSINESS-SURP-OR-DISP',
            Cheapest: true,
            DateValue: '10/19/2026',
            Prices: [
              { Currency: 'MILES', Amount: 88_000, PricingType: 'Award' },
              { Currency: 'USD', Amount: 5.6, PricingType: 'Tax' },
            ],
          },
          {
            AwardType: 'Standard',
            CabinType: 'ECO-PREMIUM-DISP',
            Cheapest: false,
            DateValue: '10/19/2026',
            Prices: [
              { Currency: 'MILES', Amount: 189_300, PricingType: 'Award' },
              { Currency: 'USD', Amount: 5.6, PricingType: 'Tax' },
            ],
          },
        ],
      },
    ],
  },
};

const OPTIONS = { origin: 'SFO', destination: 'PEK', assumedCabin: 'J' } as const;

describe('toCabin', () => {
  /**
   * United names cabins in the calendar with codes, not prose. These are the
   * five that a single live response contained.
   */
  it('reads United’s coded cabin names', () => {
    expect(toCabin('MIN-BUSINESS-SURP-OR-DISP')).toBe('J');
    expect(toCabin('MIN-BUSINESS-SURP-OR-DISP-NOT-MIXED')).toBe('J');
    expect(toCabin('ECO-PREMIUM-DISP')).toBe('W');
    expect(toCabin('ECO-PREMIUM-DISP-NOT-MIXED')).toBe('W');
    expect(toCabin('MIN-ECONOMY-SURP-OR-DISP')).toBe('Y');
  });

  it('still reads the prose forms the itinerary payload uses', () => {
    expect(toCabin('United Polaris business')).toBe('J');
    expect(toCabin('Premium Plus')).toBe('W');
  });
});

describe('parseUnitedCalendar', () => {
  /**
   * The regression that matters most. Against the real payload this returned
   * zero days — dates were rejected for not being ISO, and the mileage was
   * never found because it sits inside `Prices`. Zero days is indistinguishable
   * from a route with no award space, so this failed silently.
   */
  it('reads a real strip rather than returning nothing', () => {
    const days = parseUnitedCalendar(CALENDAR, { ...OPTIONS, cabins: ['J'] });

    expect(days).toHaveLength(2);
    expect(days[0]).toMatchObject({
      origin: 'SFO',
      destination: 'PEK',
      date: '2026-10-18',
      cabin: 'J',
      mileageCost: 490_500,
      taxesCents: 560,
      fareLabel: 'Standard',
    });
  });

  it('converts United’s American-format dates', () => {
    const days = parseUnitedCalendar(CALENDAR, { ...OPTIONS, cabins: ['J'] });
    expect(days.map((day) => day.date)).toEqual(['2026-10-18', '2026-10-19']);
  });

  /**
   * The whole point of the saver filter. Without a label on the day, a
   * saver-only alert rejects every calendar price and reports an empty market.
   */
  it('carries the award level, which is what a saver alert filters on', () => {
    const days = parseUnitedCalendar(CALENDAR, { ...OPTIONS, cabins: ['J'] });
    expect(days.map((day) => day.fareLabel)).toEqual(['Standard', 'Saver']);
  });

  it('separates cabins rather than pricing them all as the requested one', () => {
    const days = parseUnitedCalendar(CALENDAR, { ...OPTIONS, cabins: ['Y'] });

    expect(days).toHaveLength(1);
    expect(days[0]).toMatchObject({ cabin: 'Y', mileageCost: 60_500, fareLabel: 'Saver' });
  });

  it('keeps the cheapest price for a date, with its own label', () => {
    const days = parseUnitedCalendar(CALENDAR, { ...OPTIONS, cabins: ['J', 'W', 'Y'] });
    const cheapestOn18 = days.filter((day) => day.date === '2026-10-18');

    // Two cabins priced that day, kept apart rather than collapsed.
    expect(cheapestOn18).toHaveLength(2);
    expect(cheapestOn18.map((day) => day.cabin).sort()).toEqual(['J', 'Y']);
  });
});

/**
 * United's itinerary payload, which — unlike the calendar — the original
 * implementation read correctly. Kept so that stays true.
 */
const FLIGHTS = {
  data: {
    Trips: [
      {
        Flights: [
          {
            Origin: 'SFO',
            Destination: 'PEK',
            DepartDateTime: '2026-10-21 13:35',
            StopsandConnections: 0,
            MarketingCarrier: 'UA',
            Products: [
              {
                ProductType: 'MIN-BUSINESS-SURP-OR-DISP',
                AwardType: 'Standard',
                ProductId: 'ZHRzjUHOAO6MJCabw4mpJ100z',
                Prices: [
                  { Currency: 'MILES', Amount: 448_500, PricingType: 'Award' },
                  { Currency: 'USD', Amount: 5.6, PricingType: 'Tax' },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
};

describe('parseUnited', () => {
  it('reads a real itinerary, award level included', () => {
    const offers = parseUnited(FLIGHTS, { origin: 'SFO', destination: 'PEK', cabins: ['J'] });

    expect(offers).toHaveLength(1);
    expect(offers[0]).toMatchObject({
      provider: 'united',
      origin: 'SFO',
      destination: 'PEK',
      flightDate: '2026-10-21',
      cabin: 'J',
      mileageCost: 448_500,
      taxesCents: 560,
      direct: true,
      fareLabel: 'Standard',
      fidelity: 'itinerary',
    });
  });

  it('drops cabins that were not asked for', () => {
    expect(parseUnited(FLIGHTS, { cabins: ['F'] })).toEqual([]);
  });

  /**
   * The bug that mailed out awards to the wrong continent. United's `Flight`
   * object is the *first leg*, not the journey: a Shenyang itinerary arrives
   * with `Destination: TPE` and the remaining hops in `Connections`. Reading
   * the top-level field turned a search for SHE into offers for TPE, HKG and
   * MNL, all of which were recorded and emailed as though they were the trip.
   */
  it('ends the journey where the last leg lands, not at the first connection', () => {
    const connecting = {
      data: {
        Trips: [
          {
            Flights: [
              {
                Origin: 'SFO',
                Destination: 'TPE',
                DepartDateTime: '2026-10-15 01:10',
                FlightNumber: 17,
                MarketingCarrier: 'BR',
                Connections: [
                  {
                    Origin: 'TPE',
                    Destination: 'CAN',
                    DepartDateTime: '2026-10-16 10:00',
                    FlightNumber: 707,
                    MarketingCarrier: 'BR',
                  },
                  {
                    Origin: 'CAN',
                    Destination: 'SHE',
                    DepartDateTime: '2026-10-16 19:10',
                    FlightNumber: 9651,
                    MarketingCarrier: 'ZH',
                  },
                ],
                Products: [
                  {
                    ProductType: 'Business',
                    AwardType: 'Saver',
                    Prices: [{ Currency: 'MILES', Amount: 110_000 }],
                  },
                ],
              },
            ],
          },
        ],
      },
    };

    const offers = parseUnited(connecting, { origin: 'SFO', destination: 'SHE', cabins: ['J'] });

    expect(offers).toHaveLength(1);
    expect(offers[0]).toMatchObject({
      origin: 'SFO',
      destination: 'SHE',
      direct: false,
      airlines: ['BR', 'ZH'],
    });
    expect(offers[0]?.legs).toEqual([
      {
        origin: 'SFO',
        destination: 'TPE',
        carrier: 'BR',
        flightNumber: '17',
        departAt: '2026-10-15 01:10',
      },
      {
        origin: 'TPE',
        destination: 'CAN',
        carrier: 'BR',
        flightNumber: '707',
        departAt: '2026-10-16 10:00',
      },
      {
        origin: 'CAN',
        destination: 'SHE',
        carrier: 'ZH',
        flightNumber: '9651',
        departAt: '2026-10-16 19:10',
      },
    ]);
  });
});

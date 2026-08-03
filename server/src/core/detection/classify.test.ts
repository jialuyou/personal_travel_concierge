import { describe, expect, it } from 'vitest';
import type { AwardOffer } from '../search/model.js';
import { classifyChanges, isNotifiable, type KnownOffer } from './classify.js';
import { dedupeOffers, fingerprintOf } from './fingerprint.js';

function offer(overrides: Partial<AwardOffer> = {}): AwardOffer {
  return {
    provider: 'united',
    program: 'united',
    origin: 'SFO',
    destination: 'PEK',
    flightDate: '2026-10-21',
    cabin: 'J',
    mileageCost: 80_000,
    taxesCents: 560,
    remainingSeats: 2,
    direct: true,
    airlines: ['UA'],
    ...overrides,
  };
}

function known(overrides: Partial<KnownOffer> = {}): KnownOffer {
  return {
    id: 'offer-1',
    fingerprint: fingerprintOf(offer()),
    mileageCost: 80_000,
    remainingSeats: 2,
    disappearedAt: null,
    fidelity: 'itinerary',
    ...overrides,
  };
}

function scenario(observedOffers: AwardOffer[], knownOffers: KnownOffer[]) {
  const observed = new Map(observedOffers.map((o) => [fingerprintOf(o), o]));
  const knownMap = new Map(knownOffers.map((k) => [k.fingerprint, k]));
  return classifyChanges({
    observed,
    known: knownMap,
    covered: new Set(knownMap.keys()),
  });
}

describe('fingerprintOf', () => {
  it('is stable across the things that change while the award stays the same', () => {
    const before = offer({ mileageCost: 80_000, remainingSeats: 2 });
    const after = offer({ mileageCost: 60_000, remainingSeats: 7, direct: false });
    expect(fingerprintOf(after)).toBe(fingerprintOf(before));
  });

  it('separates awards that are genuinely different bookings', () => {
    const base = fingerprintOf(offer());
    expect(fingerprintOf(offer({ cabin: 'F' }))).not.toBe(base);
    expect(fingerprintOf(offer({ flightDate: '2026-10-22' }))).not.toBe(base);
    expect(fingerprintOf(offer({ destination: 'PVG' }))).not.toBe(base);
    expect(fingerprintOf(offer({ provider: 'american' }))).not.toBe(base);
  });

  it('ignores airport code casing', () => {
    expect(fingerprintOf(offer({ origin: 'sfo' }))).toBe(fingerprintOf(offer()));
  });
});

describe('dedupeOffers', () => {
  it('keeps the cheapest when one run sees an award twice', () => {
    const kept = dedupeOffers([offer({ mileageCost: 90_000 }), offer({ mileageCost: 70_000 })]);
    expect(kept).toHaveLength(1);
    expect(kept[0]?.mileageCost).toBe(70_000);
  });

  // A calendar sweep and an itinerary fetch routinely both see the same date.
  it('prefers the fuller observation at equal price', () => {
    const kept = dedupeOffers([
      offer({ fidelity: 'calendar', remainingSeats: 1 }),
      offer({ fidelity: 'itinerary', remainingSeats: 4 }),
    ]);
    expect(kept[0]?.fidelity).toBe('itinerary');
  });
});

describe('classifyChanges', () => {
  it('reports an award nobody has seen before', () => {
    const changes = scenario([offer()], []);
    expect(changes).toHaveLength(1);
    expect(changes[0]?.kind).toBe('new');
    expect(changes[0]?.previousMileage).toBeNull();
  });

  it('says nothing about an award that has not moved', () => {
    expect(scenario([offer()], [known()])).toEqual([]);
  });

  it('reports a real price drop', () => {
    const changes = scenario([offer({ mileageCost: 60_000 })], [known({ mileageCost: 80_000 })]);
    expect(changes[0]?.kind).toBe('cheaper');
    expect(changes[0]?.previousMileage).toBe(80_000);
    expect(changes[0]?.newMileage).toBe(60_000);
  });

  // Calendar and itinerary views round differently, so a small delta is a
  // measurement artefact rather than the airline changing its mind.
  it('ignores a price wobble too small to act on', () => {
    expect(scenario([offer({ mileageCost: 79_500 })], [known({ mileageCost: 80_000 })])).toEqual([]);
  });

  it('does not report a price going up', () => {
    expect(scenario([offer({ mileageCost: 95_000 })], [known({ mileageCost: 80_000 })])).toEqual([]);
  });

  it('reports seats opening up when space was scarce', () => {
    const changes = scenario([offer({ remainingSeats: 2 })], [known({ remainingSeats: 1 })]);
    expect(changes[0]?.kind).toBe('more_seats');
  });

  it('stays quiet when seats grow but were never scarce', () => {
    expect(scenario([offer({ remainingSeats: 6 })], [known({ remainingSeats: 4 })])).toEqual([]);
  });

  it('treats a returning award as news again', () => {
    const changes = scenario([offer()], [known({ disappearedAt: new Date('2026-07-01') })]);
    expect(changes[0]?.kind).toBe('new');
  });

  /**
   * The miss this exists to prevent, taken from a real October. The month's
   * only Saver date was recorded from the calendar at 100,000 miles, where
   * routing is unknown and stored as connecting. The drill-down then proved it
   * a nonstop at the same 100,000 — no price move, so nothing was reported,
   * and the one seat worth having went unmentioned.
   */
  it('reports an award whose routing has just been established', () => {
    const changes = scenario(
      [offer({ mileageCost: 100_000, fidelity: 'itinerary', direct: true })],
      [known({ mileageCost: 100_000, fidelity: 'calendar' })],
    );
    expect(changes[0]?.kind).toBe('new');
  });

  describe('when the flights themselves change', () => {
    const viaShanghai = [
      { origin: 'SFO', destination: 'PVG', carrier: 'MU', flightNumber: '858', departAt: '2026-10-22 12:00' },
      { origin: 'PVG', destination: 'SHE', carrier: 'MU', flightNumber: '5615', departAt: '2026-10-23 09:00' },
    ];

    it('reports a saver seat that has moved to a different routing at the same price', () => {
      const changes = scenario(
        [
          offer({
            mileageCost: 110_000,
            legs: [
              { origin: 'SFO', destination: 'TPE', carrier: 'BR', flightNumber: '17' },
              { origin: 'TPE', destination: 'CAN', carrier: 'BR', flightNumber: '707' },
              { origin: 'CAN', destination: 'SHE', carrier: 'ZH', flightNumber: '9651' },
            ],
          }),
        ],
        [known({ mileageCost: 110_000, legs: viaShanghai })],
      );
      expect(changes[0]?.kind).toBe('new');
    });

    it('reports a departure time that has moved, on the same flights', () => {
      const rescheduled = viaShanghai.map((leg, index) =>
        index === 0 ? { ...leg, departAt: '2026-10-22 18:40' } : leg,
      );
      const changes = scenario([offer({ legs: rescheduled })], [known({ legs: viaShanghai })]);
      expect(changes[0]?.kind).toBe('new');
    });

    it('stays quiet when it is the same flights at the same times', () => {
      const changes = scenario([offer({ legs: viaShanghai })], [known({ legs: viaShanghai })]);
      expect(changes).toEqual([]);
    });

    /** A calendar row has no flights, so nothing can be concluded from it. */
    it('does not call it a change when one side has no routing at all', () => {
      const changes = scenario([offer({ legs: viaShanghai })], [known({ legs: null })]);
      expect(changes).toEqual([]);
    });
  });

  it('does not repeat that once the itinerary is what is on record', () => {
    const changes = scenario(
      [offer({ mileageCost: 100_000, fidelity: 'itinerary' })],
      [known({ mileageCost: 100_000, fidelity: 'itinerary' })],
    );
    expect(changes).toEqual([]);
  });

  /** A sweep that only saw the calendar again has learned nothing new. */
  it('says nothing when a calendar row is seen a second time', () => {
    const changes = scenario(
      [offer({ mileageCost: 100_000, fidelity: 'calendar' })],
      [known({ mileageCost: 100_000, fidelity: 'calendar' })],
    );
    expect(changes).toEqual([]);
  });

  it('records an award that has been withdrawn', () => {
    const changes = scenario([], [known()]);
    expect(changes[0]?.kind).toBe('gone');
    expect(changes[0]?.newMileage).toBeNull();
  });

  // The distinction that keeps a narrow search from declaring the rest of the
  // world sold out.
  it('does not call an award gone when the run never looked for it', () => {
    const elsewhere = known({ fingerprint: 'elsewhere', id: 'offer-2' });
    const changes = classifyChanges({
      observed: new Map(),
      known: new Map([[elsewhere.fingerprint, elsewhere]]),
      covered: new Set(),
    });
    expect(changes).toEqual([]);
  });

  it('does not report the same award as gone twice', () => {
    const changes = scenario([], [known({ disappearedAt: new Date('2026-07-01') })]);
    expect(changes).toEqual([]);
  });
});

describe('isNotifiable', () => {
  it('emails on anything newly bookable', () => {
    expect(isNotifiable('new')).toBe(true);
    expect(isNotifiable('cheaper')).toBe(true);
    expect(isNotifiable('more_seats')).toBe(true);
  });

  it('keeps withdrawals out of the inbox', () => {
    expect(isNotifiable('gone')).toBe(false);
  });
});

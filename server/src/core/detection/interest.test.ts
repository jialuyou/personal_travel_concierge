import { describe, expect, it } from 'vitest';
import type { AwardOffer } from '../search/model.js';
import { isOfInterest, isSaverFare, saverFilterIsBlind, worthReporting } from './interest.js';
import type { NotifiedBest } from './store.js';

function offer(overrides: Partial<AwardOffer> = {}): AwardOffer {
  return {
    provider: 'united',
    program: 'united',
    origin: 'SFO',
    destination: 'PEK',
    flightDate: '2026-10-28',
    cabin: 'J',
    mileageCost: 88_000,
    taxesCents: 5_600,
    remainingSeats: 2,
    direct: true,
    airlines: ['UA'],
    fareLabel: 'Saver Award',
    ...overrides,
  };
}

/**
 * An offer whose fare label never parsed — what a provider produces when the
 * field moved, rather than what an expensive award looks like.
 */
function unlabelled(overrides: Partial<AwardOffer> = {}): AwardOffer {
  const rest = offer(overrides);
  delete rest.fareLabel;
  return rest;
}

const OFF = { directOnly: false, saverOnly: false };

describe('isSaverFare', () => {
  it('accepts the airline’s own saver wording, however it is capitalised', () => {
    expect(isSaverFare('Saver Award')).toBe(true);
    expect(isSaverFare('saver award')).toBe(true);
    expect(isSaverFare('Business Saver')).toBe(true);
  });

  it('rejects standard pricing', () => {
    expect(isSaverFare('Everyday Award')).toBe(false);
    expect(isSaverFare('Standard')).toBe(false);
  });

  /**
   * The case that matters most, because it is the one that happens when a
   * parser is wrong rather than when an award is expensive.
   */
  it('treats a missing label as not saver', () => {
    expect(isSaverFare(undefined)).toBe(false);
  });
});

describe('isOfInterest', () => {
  it('passes everything when no filter is set', () => {
    expect(isOfInterest(offer({ direct: false, fareLabel: 'Everyday Award' }), OFF)).toBe(true);
  });

  it('drops connections when only non-stops were asked for', () => {
    const filter = { ...OFF, directOnly: true };
    expect(isOfInterest(offer({ direct: true }), filter)).toBe(true);
    expect(isOfInterest(offer({ direct: false }), filter)).toBe(false);
  });

  /**
   * SFO to Shenyang, where United sells no non-stop at all. The month's saver
   * space came back as one stop through Beijing and as three hops via Manila
   * and Shenzhen at the identical 110,000 miles, and only the first is a trip.
   */
  describe('a cap on connections', () => {
    const leg = (origin: string, destination: string) => ({
      origin,
      destination,
      carrier: 'UA',
      flightNumber: '1',
    });

    it('keeps a single connection and drops the three-hop at the same price', () => {
      const filter = { ...OFF, maxStops: 1 };
      const viaBeijing = offer({ direct: false, legs: [leg('SFO', 'PEK'), leg('PEK', 'SHE')] });
      const viaManila = offer({
        direct: false,
        legs: [leg('SFO', 'MNL'), leg('MNL', 'SZX'), leg('SZX', 'SHE')],
      });

      expect(isOfInterest(viaBeijing, filter)).toBe(true);
      expect(isOfInterest(viaManila, filter)).toBe(false);
    });

    /**
     * A calendar row is a price and nothing else. Rejecting it for a stop count
     * nobody has established would mean silence on a saver date whose
     * drill-down failed — which has already cost one October non-stop.
     */
    it('does not reject a price whose routing was never checked', () => {
      const unchecked = offer({ direct: false, fidelity: 'calendar' });
      expect(isOfInterest(unchecked, { ...OFF, maxStops: 0 })).toBe(true);
    });

    it('still defers to non-stop-only when that is what was asked', () => {
      const filter = { directOnly: true, saverOnly: false, maxStops: 1 };
      expect(isOfInterest(offer({ direct: false, legs: [leg('SFO', 'PEK')] }), filter)).toBe(false);
    });
  });

  it('drops standard pricing when only saver fares were asked for', () => {
    const filter = { ...OFF, saverOnly: true };
    expect(isOfInterest(offer({ fareLabel: 'Saver Award' }), filter)).toBe(true);
    expect(isOfInterest(offer({ fareLabel: 'Everyday Award' }), filter)).toBe(false);
    expect(isOfInterest(unlabelled(), filter)).toBe(false);
  });

  it('requires both when both are set', () => {
    const filter = { directOnly: true, saverOnly: true };
    expect(isOfInterest(offer(), filter)).toBe(true);
    expect(isOfInterest(offer({ direct: false }), filter)).toBe(false);
  });
});

describe('saverFilterIsBlind', () => {
  /**
   * The whole reason this function exists. A saver filter against offers that
   * carry no labels rejects every one of them, and the run then reports no
   * opportunities — which looks exactly like a route with no award space,
   * except that it would say the same thing if the market were wide open.
   */
  it('flags a saver filter that no offer could ever satisfy', () => {
    const offers = [unlabelled(), unlabelled()];
    expect(saverFilterIsBlind(offers, { ...OFF, saverOnly: true })).toBe(true);
  });

  it('stays quiet when at least one label parsed, however few match', () => {
    const offers = [unlabelled(), offer({ fareLabel: 'Everyday Award' })];
    expect(saverFilterIsBlind(offers, { ...OFF, saverOnly: true })).toBe(false);
  });

  it('says nothing about an empty run, which is a different problem', () => {
    expect(saverFilterIsBlind([], { ...OFF, saverOnly: true })).toBe(false);
  });

  it('does not apply when the filter is off', () => {
    expect(saverFilterIsBlind([unlabelled()], OFF)).toBe(false);
  });
});

describe('worthReporting', () => {
  /**
   * What an earlier email already said. Detailed by default, so that a test
   * about price or seats is only about price or seats.
   */
  function emailed(overrides: Partial<NotifiedBest> = {}): NotifiedBest {
    return { mileage: 100_000, seats: 2, detailed: true, routings: [], ...overrides };
  }

  /**
   * The gap this closes: `classify` calls a rerouting news, and this used to
   * throw it away for being the same price. On SFO–SHE, where nothing flies
   * non-stop, the old email would go on describing a one-stop through Beijing
   * long after the seat had become three hops via Manila at the same 110,000.
   */
  describe('when the flights change under an unchanged price', () => {
    const viaBeijing = [
      { origin: 'SFO', destination: 'PEK', carrier: 'UA', flightNumber: '888' },
      { origin: 'PEK', destination: 'SHE', carrier: 'CA', flightNumber: '1651' },
    ];
    const signature = 'SFO-PEK:UA888@|PEK-SHE:CA1651@';

    it('reports a routing no earlier email described', () => {
      const rerouted = offer({
        mileageCost: 100_000,
        legs: [
          { origin: 'SFO', destination: 'MNL', carrier: 'UA', flightNumber: '809' },
          { origin: 'MNL', destination: 'SZX', carrier: 'ZH', flightNumber: '206' },
          { origin: 'SZX', destination: 'SHE', carrier: 'ZH', flightNumber: '9601' },
        ],
      });
      expect(worthReporting(rerouted, emailed({ routings: [signature] }))).toBe(true);
    });

    it('stays quiet about the routing it already sent', () => {
      const same = offer({ mileageCost: 100_000, legs: viaBeijing });
      expect(worthReporting(same, emailed({ routings: [signature] }))).toBe(false);
    });

    /** Nothing to compare against, so the price test decides as it always did. */
    it('does not report on routing when no earlier email named one', () => {
      const priced = offer({ mileageCost: 100_000, legs: viaBeijing });
      expect(worthReporting(priced, emailed({ routings: [] }))).toBe(false);
    });
  });

  it('reports an award never described before', () => {
    expect(worthReporting(offer(), undefined)).toBe(true);
  });

  /**
   * The case this rule exists for. A sweep that fails, or a calendar that
   * omits a date for one load, records the award as withdrawn — so the next
   * run meets it as genuinely new and would email it again. Against the last
   * email it is the same seat at the same price.
   */
  it('stays quiet when the same award reappears at the same price', () => {
    expect(worthReporting(offer({ mileageCost: 100_000 }), emailed())).toBe(
      false,
    );
  });

  it('stays quiet when it comes back more expensive', () => {
    expect(worthReporting(offer({ mileageCost: 120_000 }), emailed())).toBe(
      false,
    );
  });

  it('reports a meaningful price drop below what was last quoted', () => {
    expect(worthReporting(offer({ mileageCost: 80_000 }), emailed())).toBe(
      true,
    );
  });

  /**
   * Award prices round differently between a calendar strip and a full
   * itinerary, so a few hundred miles is which view saw it rather than news.
   */
  it('ignores a drop small enough to be a rounding difference', () => {
    expect(worthReporting(offer({ mileageCost: 99_500 }), emailed())).toBe(
      false,
    );
  });

  it('reports seats opening on a date last described as all but sold out', () => {
    expect(
      worthReporting(offer({ mileageCost: 100_000, remainingSeats: 2 }), emailed({ seats: 1 })),
    ).toBe(true);
  });

  it('stays quiet about extra seats on a date that already had plenty', () => {
    expect(
      worthReporting(offer({ mileageCost: 100_000, remainingSeats: 6 }), emailed({ seats: 4 })),
    ).toBe(false);
  });

  /**
   * The gap this closes, for a job that has not asked for non-stops only and so
   * can be emailed a bare calendar price. That email states a seat count and a
   * routing it invented. When the drill-down finally establishes what the award
   * is, the price has usually not moved — and without this, the one email that
   * could answer the question never goes out.
   */
  it('reports the first real itinerary even at an unchanged price', () => {
    expect(
      worthReporting(
        offer({ mileageCost: 100_000, fidelity: 'itinerary' }),
        emailed({ detailed: false }),
      ),
    ).toBe(true);
  });

  it('says it once, and not again on the next sweep', () => {
    expect(
      worthReporting(
        offer({ mileageCost: 100_000, fidelity: 'itinerary' }),
        emailed({ detailed: true }),
      ),
    ).toBe(false);
  });

  /** A second calendar sighting establishes nothing the first did not. */
  it('does not report another calendar row as a confirmation', () => {
    expect(
      worthReporting(
        offer({ mileageCost: 100_000, fidelity: 'calendar' }),
        emailed({ detailed: false }),
      ),
    ).toBe(false);
  });

  /**
   * Reporting is the safe direction when the record cannot answer the
   * question: the alternative is an award silenced permanently by a row that
   * never stated a price.
   */
  it('reports when an earlier email left no terms to compare against', () => {
    expect(worthReporting(offer(), emailed({ mileage: null, seats: null }))).toBe(true);
  });
});

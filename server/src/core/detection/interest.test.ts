import { describe, expect, it } from 'vitest';
import type { AwardOffer } from '../search/model.js';
import { isOfInterest, isSaverFare, saverFilterIsBlind } from './interest.js';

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

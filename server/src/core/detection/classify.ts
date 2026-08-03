/**
 * Decides what changed between what we knew and what a run just saw.
 *
 * This is the whole notification filter. There is no scoring stage: premium
 * saver space is rare enough that anything newly bookable is worth an email, so
 * the job here is to tell "this award appeared or got better" apart from "this
 * award is still sitting there unchanged", and report only the former.
 *
 * Pure, and separate from persistence, because the interesting cases — a price
 * that ticks up by 500 miles, a seat count that drops, an offer seen twice in
 * one run — are all easier to pin down in a test than against a database.
 */

import type { AwardOffer, FlightLeg, OfferFidelity } from '../search/model.js';

export type ChangeKind = 'new' | 'cheaper' | 'more_seats' | 'better_cabin' | 'gone';

/** What we already had recorded for a fingerprint. */
export interface KnownOffer {
  id: string;
  fingerprint: string;
  mileageCost: number;
  remainingSeats: number;
  disappearedAt: Date | null;
  /** How much was actually known about it, which decides what a repeat means. */
  fidelity: OfferFidelity;
  /** The legs last recorded, used to notice the flights themselves changing. */
  legs?: FlightLeg[] | null;
}

/**
 * The flights an itinerary is made of, as a comparable string:
 * "SFO-TPE:BR17@2026-10-15 01:10|TPE-CAN:BR707@...".
 *
 * Times are included because a rebooked departure is a different proposition to
 * anyone arranging the rest of a trip around it, even at an identical price.
 */
export function signatureOf(legs: readonly FlightLeg[] | null | undefined): string | null {
  if (legs === null || legs === undefined || legs.length === 0) return null;
  return legs
    .map((leg) => `${leg.origin}-${leg.destination}:${leg.carrier}${leg.flightNumber}@${leg.departAt ?? ''}`)
    .join('|');
}

export interface DetectedChange {
  fingerprint: string;
  kind: ChangeKind;
  previousMileage: number | null;
  newMileage: number | null;
  previousSeats: number | null;
  newSeats: number | null;
}

export interface ClassifyInput {
  /** This run's observations, already deduplicated. */
  observed: ReadonlyMap<string, AwardOffer>;
  /** What was on record beforehand, by fingerprint. */
  known: ReadonlyMap<string, KnownOffer>;
  /**
   * Fingerprints this run actually looked for. Anything known but missing from
   * here was simply out of scope, not withdrawn — without this a search for
   * October would report every November award as gone.
   */
  covered: ReadonlySet<string>;
}

/**
 * A price has to move by more than this to count as cheaper.
 *
 * Airlines round award prices differently between a calendar strip and a full
 * itinerary, so the same award can appear to shift by a few hundred miles
 * purely from which view saw it. Notifying on that would be indistinguishable
 * from noise.
 */
export const MILEAGE_NOISE = 1_000;

/**
 * Below this, a date counts as all but sold out, and seats appearing on it are
 * worth reporting. Going from four to six changes nothing anyone would act on;
 * going from none to two does.
 */
export const SCARCE_SEATS = 2;

export function classifyChanges(input: ClassifyInput): DetectedChange[] {
  const changes: DetectedChange[] = [];

  for (const [fingerprint, offer] of input.observed) {
    const known = input.known.get(fingerprint);

    if (known === undefined) {
      changes.push({
        fingerprint,
        kind: 'new',
        previousMileage: null,
        newMileage: offer.mileageCost,
        previousSeats: null,
        newSeats: offer.remainingSeats,
      });
      continue;
    }

    // An award that had vanished and is now back is news again, not a
    // continuation of the old record.
    if (known.disappearedAt !== null) {
      changes.push({
        fingerprint,
        kind: 'new',
        previousMileage: known.mileageCost,
        newMileage: offer.mileageCost,
        previousSeats: known.remainingSeats,
        newSeats: offer.remainingSeats,
      });
      continue;
    }

    const base = {
      fingerprint,
      previousMileage: known.mileageCost,
      newMileage: offer.mileageCost,
      previousSeats: known.remainingSeats,
      newSeats: offer.remainingSeats,
    };

    // Learning what an award actually is counts as news, even at an unchanged
    // price. A calendar row knows a date and a number and nothing else, so it
    // is recorded as connecting with a single seat — placeholders chosen to
    // avoid flattering it, and exactly the fields a reader filters on. The
    // itinerary that follows is the first time anyone can say whether it is
    // nonstop.
    //
    // Without this the award goes quiet at the moment it becomes worth
    // sending: October's one Saver date was swept, drilled into, and found to
    // be a nonstop at the same 100,000 miles the calendar had already
    // recorded — no price move, therefore no change, therefore no email about
    // the only seat the month had. Reported as `new` because that is what it
    // is to anyone reading nonstops: previously there was nothing they could
    // act on. Sending it twice is not the risk it looks like — `worthReporting`
    // measures against what was last emailed, so an award already described at
    // this price stays quiet.
    if (known.fidelity === 'calendar' && offer.fidelity === 'itinerary') {
      changes.push({ ...base, kind: 'new' });
      continue;
    }

    // A different flight is a different award, even at the same price. An
    // offer is identified by route, date and cabin, so a saver seat that moves
    // from a single connection through Shanghai to three hops via Taipei and
    // Guangzhou would otherwise look like the one already reported, and the
    // reader would never learn that what they were told about no longer
    // exists.
    const previous = signatureOf(known.legs);
    const current = signatureOf(offer.legs);
    if (previous !== null && current !== null && previous !== current) {
      changes.push({ ...base, kind: 'new' });
      continue;
    }

    if (known.mileageCost - offer.mileageCost > MILEAGE_NOISE) {
      changes.push({ ...base, kind: 'cheaper' });
      continue;
    }

    // Only reported when space was genuinely scarce.
    if (offer.remainingSeats > known.remainingSeats && known.remainingSeats < SCARCE_SEATS) {
      changes.push({ ...base, kind: 'more_seats' });
    }
  }

  for (const [fingerprint, known] of input.known) {
    if (!input.covered.has(fingerprint)) continue;
    if (input.observed.has(fingerprint)) continue;
    if (known.disappearedAt !== null) continue;

    // Recorded for history and rarity statistics. Never notified on: nobody
    // needs an email about an award they cannot book.
    changes.push({
      fingerprint,
      kind: 'gone',
      previousMileage: known.mileageCost,
      newMileage: null,
      previousSeats: known.remainingSeats,
      newSeats: null,
    });
  }

  return changes;
}

/** The kinds worth waking someone up for. */
export const NOTIFIABLE: ReadonlySet<ChangeKind> = new Set<ChangeKind>([
  'new',
  'cheaper',
  'more_seats',
  'better_cabin',
]);

export function isNotifiable(kind: ChangeKind): boolean {
  return NOTIFIABLE.has(kind);
}

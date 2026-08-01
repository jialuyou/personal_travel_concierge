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

import type { AwardOffer } from '../search/model.js';

export type ChangeKind = 'new' | 'cheaper' | 'more_seats' | 'better_cabin' | 'gone';

/** What we already had recorded for a fingerprint. */
export interface KnownOffer {
  id: string;
  fingerprint: string;
  mileageCost: number;
  remainingSeats: number;
  disappearedAt: Date | null;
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
const MILEAGE_NOISE = 1_000;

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

    if (known.mileageCost - offer.mileageCost > MILEAGE_NOISE) {
      changes.push({ ...base, kind: 'cheaper' });
      continue;
    }

    // Only reported when space was genuinely scarce. Going from four seats to
    // six changes nothing anyone would act on; going from zero to two does.
    if (offer.remainingSeats > known.remainingSeats && known.remainingSeats < 2) {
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

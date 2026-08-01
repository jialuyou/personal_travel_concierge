/**
 * Stable identity for an award opportunity.
 *
 * The fingerprint answers "is this the same opportunity I saw last time?", so
 * it covers what makes an award a distinct thing to book — route, date, cabin,
 * program — and deliberately excludes everything that can change while it stays
 * the same award: price, seat count, routing. Folding price in would make every
 * price move look like a brand new offer and every improvement invisible, which
 * is precisely backwards for a change detector.
 *
 * The provider is included because two sources reporting the same flight are
 * two observations, not one. Reconciling them is a later problem, and merging
 * them here would mean one source's staleness silently overwriting another's.
 */

import { createHash } from 'node:crypto';
import type { AwardOffer, Cabin } from '../search/model.js';

export interface OfferIdentity {
  provider: string;
  program: string;
  origin: string;
  destination: string;
  flightDate: string;
  cabin: Cabin;
}

export function fingerprintOf(offer: OfferIdentity): string {
  const parts = [
    offer.provider,
    offer.program,
    offer.origin.toUpperCase(),
    offer.destination.toUpperCase(),
    offer.flightDate,
    offer.cabin,
  ];
  return createHash('sha256').update(parts.join('|')).digest('hex');
}

/**
 * Collapses duplicates within one run, keeping the cheapest.
 *
 * A single search can legitimately report the same award twice: overlapping
 * date windows, or a calendar price later confirmed by an itinerary fetch. Left
 * alone these race each other into the offers table and produce a change
 * notification for an offer that never actually changed.
 */
export function dedupeOffers(offers: readonly AwardOffer[]): AwardOffer[] {
  const best = new Map<string, AwardOffer>();

  for (const offer of offers) {
    const key = fingerprintOf(offer);
    const existing = best.get(key);
    if (existing === undefined) {
      best.set(key, offer);
      continue;
    }
    // Cheaper wins; at the same price, prefer the observation that knows more.
    const cheaper = offer.mileageCost < existing.mileageCost;
    const richer =
      offer.mileageCost === existing.mileageCost &&
      existing.fidelity === 'calendar' &&
      offer.fidelity !== 'calendar';
    if (cheaper || richer) best.set(key, offer);
  }

  return [...best.values()];
}

/**
 * Pairing an award with the cash fare for the *same* flights.
 *
 * The distinction this module exists to hold: "what does economy cost from SFO
 * to Shenyang on 1 October" and "what does economy cost on the flights this
 * business award is on" are different questions with different answers — $796
 * and $1,980 respectively, one being the Juneyao routing through Shanghai at
 * 1:00 PM and the other the Beijing connection at 10:35 AM. Answering the first
 * when the second was asked describes a trip nobody can book, because the two
 * passengers would be on different aircraft.
 *
 * So an itinerary is matched, never a route.
 */

import type { AwardOffer, CashItinerary } from './model.js';

/** "2026-10-01 10:35" as "10:35", which is how the results page states it. */
function timeOf(stated: string | undefined): string | undefined {
  if (stated === undefined) return undefined;
  const match = /(\d{1,2}):(\d{2})/.exec(stated);
  if (match === null) return undefined;
  return `${(match[1] ?? '').padStart(2, '0')}:${match[2] ?? ''}`;
}

/** Where an award stops along the way, which is what tells routings apart. */
function connectionsOf(offer: AwardOffer): string[] {
  const legs = offer.legs ?? [];
  return legs.slice(0, -1).map((leg) => leg.destination);
}

function sameSequence(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/**
 * The cash itinerary flying the same aircraft as this award, if it is on offer.
 *
 * Matched on departure time and connecting airports together. Either alone is
 * ambiguous on a real results page — one October search returned two 10:35 AM
 * departures through Beijing, and seven separate itineraries connecting in Los
 * Angeles and Beijing — and the pair separates them.
 *
 * Returns null rather than a near-miss on purpose. A wrong pairing is worse
 * than no pairing: it reports a price for a seat that is not beside the award.
 */
export function matchCashItinerary(
  offer: AwardOffer,
  itineraries: readonly CashItinerary[],
): CashItinerary | null {
  const departAt = timeOf(offer.legs?.[0]?.departAt);
  if (departAt === undefined) return null;

  const connections = connectionsOf(offer);

  const sameFlights = itineraries.filter(
    (itinerary) =>
      itinerary.departAt === departAt &&
      itinerary.destination === offer.destination &&
      sameSequence(itinerary.connections, connections),
  );

  // A departure and a connection are not enough on their own. One October
  // search offered three 10:35 AM departures through Beijing, differing only in
  // the onward flight and costing $1,980, $5,461 and $5,619 — picking any of
  // them arbitrarily would be worse than admitting to not knowing. The arrival
  // separates them, and the award carries one.
  if (sameFlights.length > 1) {
    const arriveAt = timeOf(offer.legs?.at(-1)?.arriveAt);
    if (arriveAt === undefined) return null;

    const exact = sameFlights.filter((itinerary) => itinerary.arriveAt === arriveAt);
    return exact.length === 1 ? (exact[0] ?? null) : null;
  }

  return sameFlights[0] ?? null;
}

export interface CashGate {
  /** Ceiling in cents. */
  limitCents: number;
  cabin: 'Y' | 'W' | 'J' | 'F';
}

export type CashVerdict =
  | { kind: 'within'; priceCents: number }
  | { kind: 'over'; priceCents: number }
  | { kind: 'unknown'; reason: string };

/**
 * Whether the companion seat beside this award can be bought for the money.
 *
 * "Unknown" is a distinct answer from "over", and the caller is expected to
 * treat it differently. This reads a rendered page, so it will break one day
 * without warning; folding that into "over budget" would silence the alerts
 * entirely and look exactly like a quiet market.
 */
export function judgeCash(
  offer: AwardOffer,
  itineraries: readonly CashItinerary[],
  gate: CashGate,
): CashVerdict {
  if (itineraries.length === 0) {
    return { kind: 'unknown', reason: 'no cash fares could be read for this date' };
  }

  const matched = matchCashItinerary(offer, itineraries);
  if (matched === null) {
    return { kind: 'unknown', reason: 'no cash itinerary matched these flights' };
  }

  const price = matched.prices.find((candidate) => candidate.cabin === gate.cabin);
  if (price === undefined) {
    return { kind: 'unknown', reason: 'that itinerary is not sold in the cabin being priced' };
  }

  return price.priceCents <= gate.limitCents
    ? { kind: 'within', priceCents: price.priceCents }
    : { kind: 'over', priceCents: price.priceCents };
}

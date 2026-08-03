/**
 * Which fares are worth an email, and which of those have already had one.
 *
 * Pure, and separate from both the browser and the database, because these are
 * the rules a person would state — "premium economy under $1,450, at most one
 * stop, and don't tell me twice" — and they should be readable as such.
 */

import type { Cabin, CashItinerary } from '../search/model.js';

/** Cabin code to the most that cabin may cost, in cents. */
export type CashLimits = Readonly<Record<string, number>>;

export interface CashMatch {
  cabin: Cabin;
  priceCents: number;
  limitCents: number;
  fareName: string;
  itinerary: CashItinerary;
}

/**
 * Departure, arrival and route, which together name the flights closely enough
 * to rebook from and so closely enough to deduplicate on.
 *
 * Arrival earns its place: a real October results page offered three departures
 * at the same minute through the same connection, differing only in the onward
 * flight and in price. Without it they collapse into one, and two of the three
 * silently never get mentioned.
 */
export function signatureOf(itinerary: CashItinerary): string {
  const path = [itinerary.origin, ...itinerary.connections, itinerary.destination].join('-');
  return `${path} ${itinerary.departAt}-${itinerary.arriveAt ?? '?'}`;
}

/**
 * Every cabin on this itinerary that is within its ceiling and within the stop
 * limit.
 *
 * Returns all of them rather than the best. One page load prices every cabin,
 * so an itinerary can be under the premium economy ceiling and under the
 * business one at once, and those are two different pieces of news.
 */
export function qualifyingCabins(
  itinerary: CashItinerary,
  limits: CashLimits,
  maxStops: number,
): CashMatch[] {
  if (itinerary.stops > maxStops) return [];

  return itinerary.prices.flatMap((price) => {
    const limitCents = limits[price.cabin];
    if (limitCents === undefined || price.priceCents > limitCents) return [];
    return [
      {
        cabin: price.cabin,
        priceCents: price.priceCents,
        limitCents,
        fareName: price.fareName,
        itinerary,
      },
    ];
  });
}

/** What was said about this fare last time, if anything was. */
export interface AlreadyTold {
  priceCents: number;
}

/**
 * Whether this fare says anything the last email did not.
 *
 * Only a lower price does. A fare that has merely persisted is not news, and a
 * fare that went *up* while staying under the ceiling is not news either —
 * it was already reported as buyable, and it still is. Anything never mentioned
 * is reported, because silence is the worse failure.
 */
export function worthTelling(priceCents: number, told: AlreadyTold | undefined): boolean {
  if (told === undefined) return true;
  return priceCents < told.priceCents;
}

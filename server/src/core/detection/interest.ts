/**
 * Whether a found award is one this user asked to hear about.
 *
 * Separate from `classify`, which answers a different question: classify says
 * what *changed*, this says whether the change is worth an email. Both filters
 * here are preferences rather than judgements of merit — the deliberate absence
 * of a ranking layer is a decision recorded in CONTEXT.md — and neither affects
 * what is searched or stored. Market data stays complete: a connecting flight
 * recorded today is what makes tomorrow's price drop on it visible.
 */

import type { AwardOffer } from '../search/model.js';
import { isSaverFare } from '../search/fares.js';
import { MILEAGE_NOISE, SCARCE_SEATS, signatureOf } from './classify.js';
import type { NotifiedBest } from './store.js';

/** Stands for "however many"; nobody books nine connections. */
export const NO_STOP_LIMIT = 9;

export interface InterestFilter {
  directOnly: boolean;
  maxStops?: number;
  saverOnly: boolean;
}

export { isSaverFare };

/**
 * How many connections an offer has, or undefined when nobody has established
 * it. A calendar row knows a date and a price; an itinerary from a provider
 * that does not report legs at least knows whether it was non-stop.
 */
export function stopsOf(offer: AwardOffer): number | undefined {
  if (offer.legs !== undefined && offer.legs.length > 0) return offer.legs.length - 1;
  return offer.direct ? 0 : undefined;
}

/** Whether this offer passes the user's reporting filters. */
export function isOfInterest(offer: AwardOffer, filter: InterestFilter): boolean {
  if (filter.directOnly && !offer.direct) return false;
  if (filter.saverOnly && !isSaverFare(offer.fareLabel)) return false;

  // Only rejected on a count someone actually established. An unchecked
  // calendar price is not evidence of too many connections, and suppressing it
  // would mean silence on a saver date whose drill-down failed — the same
  // silent miss that lost October's only non-stop once already. It arrives
  // labelled as unverified, and the itinerary that follows carries the truth.
  const limit = filter.maxStops;
  if (limit !== undefined) {
    const stops = stopsOf(offer);
    if (stops !== undefined && stops > limit) return false;
  }
  return true;
}

/**
 * Whether this offer says anything an earlier email did not.
 *
 * The question is deliberately asked against what has already been *emailed*
 * rather than against the previous observation. Change detection compares a run
 * to the one before it, which is the right basis for a record and the wrong one
 * for an inbox: an award that flickers out of a sweep and back — a failed
 * request, a calendar that omits it for one load — is honestly "new" again each
 * time, and would be reported again each time. Measured against what was
 * actually said, it is the same award at the same price, and stays quiet.
 *
 * "Already emailed" means the best terms ever sent, not the most recent ones,
 * so a price that drops and partly recovers cannot be reported twice on the way
 * back up.
 *
 * Three things count as news. A price meaningfully below the best quoted, and
 * seats appearing on a date last reported as all but sold out, both at the
 * thresholds `classify` uses so that "improved" means one thing throughout. And
 * the first look at a real itinerary, because everything said so far about
 * routing, seats and carriers was a placeholder standing in for an answer.
 */
export function worthReporting(offer: AwardOffer, best: NotifiedBest | undefined): boolean {
  // Never described before, or described without stating terms this can be
  // compared against. Reporting is the safe direction: the alternative is an
  // award silenced forever by a row that said nothing about it.
  if (best === undefined) return true;
  if (best.mileage === null && best.seats === null) return true;

  // Everything said so far was hedged: a calendar row knows a price and invents
  // the rest. Confirming the award is real, and what it actually is, is worth
  // saying once even at an unchanged price — and only once, since the email
  // that says it makes this false from then on.
  if (offer.fidelity === 'itinerary' && !best.detailed) return true;

  // Different flights, even at an identical price. `classify` already calls
  // this news, but the price-and-seats test below would then throw it away and
  // the reader would keep believing in an itinerary that no longer exists —
  // which matters most on a route with no non-stop, where a single connection
  // through Beijing and a three-hop via Manila cost the same 110,000 miles.
  const routing = signatureOf(offer.legs);
  if (routing !== null && best.routings.length > 0 && !best.routings.includes(routing)) {
    return true;
  }

  if (best.mileage !== null && offer.mileageCost < best.mileage - MILEAGE_NOISE) return true;
  if (best.seats !== null && best.seats < SCARCE_SEATS && offer.remainingSeats > best.seats) {
    return true;
  }
  return false;
}

/**
 * Whether a saver-only filter is capable of matching anything in this run.
 *
 * The failure this exists to catch: if no provider populated a fare label, a
 * saver-only filter rejects every offer, the run reports zero opportunities,
 * and that is indistinguishable from an honestly empty market. United's
 * calendar has since been seen to carry the label, so this now guards against
 * a parser regression rather than an unproven guess — which is the same
 * silence, arriving later and with more confidence behind it.
 */
export function saverFilterIsBlind(
  offers: readonly AwardOffer[],
  filter: InterestFilter,
): boolean {
  if (!filter.saverOnly || offers.length === 0) return false;
  return offers.every((offer) => offer.fareLabel === undefined);
}

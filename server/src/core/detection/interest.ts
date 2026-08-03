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

export interface InterestFilter {
  directOnly: boolean;
  saverOnly: boolean;
}

export { isSaverFare };

/** Whether this offer passes the user's reporting filters. */
export function isOfInterest(offer: AwardOffer, filter: InterestFilter): boolean {
  if (filter.directOnly && !offer.direct) return false;
  if (filter.saverOnly && !isSaverFare(offer.fareLabel)) return false;
  return true;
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

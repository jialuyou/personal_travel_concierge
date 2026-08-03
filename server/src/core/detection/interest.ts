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

export interface InterestFilter {
  directOnly: boolean;
  saverOnly: boolean;
}

/**
 * United's names for award space priced at the low end of its chart.
 *
 * Matched loosely, on the substring, because the label is rendered for humans
 * and has appeared as "Saver Award", "Saver award" and "Business Saver" in
 * different places. Anything the airline calls saver counts; everything else,
 * including its standard and "Everyday" pricing, does not.
 *
 * Unvalidated against a real payload — no signed-in search has returned one yet
 * — which is exactly why `saverOnly` failing to match anything is reported as a
 * run problem rather than passing for a quiet market.
 */
const SAVER_LABELS = ['saver', 'lowest'];

export function isSaverFare(label: string | undefined): boolean {
  if (label === undefined) return false;
  const lowered = label.toLowerCase();
  return SAVER_LABELS.some((name) => lowered.includes(name));
}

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
 * and that is indistinguishable from an honestly empty market. Since the
 * parsers are structural guesses against payloads nobody has seen, this is a
 * likely mistake rather than a hypothetical one, and a silent one.
 */
export function saverFilterIsBlind(
  offers: readonly AwardOffer[],
  filter: InterestFilter,
): boolean {
  if (!filter.saverOnly || offers.length === 0) return false;
  return offers.every((offer) => offer.fareLabel === undefined);
}

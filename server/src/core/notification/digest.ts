/**
 * Renders detected changes into an email.
 *
 * Deterministic and pure. An LLM may add a sentence of context on top, but the
 * facts are assembled here so that the email is identical whether or not a
 * model was available, and so a model outage can never quietly change what an
 * alert claims.
 *
 * The guiding rule is not to overstate. A calendar-level find is a real price
 * the airline advertised, but its seat count and operating carrier are
 * placeholders, and saying "2 seats" when nobody checked would make the whole
 * digest untrustworthy.
 */

import type { Cabin } from '../search/model.js';
import type { ChangeDetailRow } from '../detection/store.js';
import type { NotificationMessage } from './channel.js';

const CABIN_NAMES: Record<Cabin, string> = {
  Y: 'Economy',
  W: 'Premium Economy',
  J: 'Business',
  F: 'First',
};

const KIND_LABELS: Record<string, string> = {
  new: 'NEW',
  cheaper: 'CHEAPER',
  more_seats: 'MORE SEATS',
  better_cabin: 'BETTER CABIN',
};

export function formatMiles(miles: number): string {
  return `${Math.round(miles).toLocaleString('en-US')} miles`;
}

export function formatCash(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

/** "Wed 21 Oct 2026" — the weekday matters when you are choosing a flight. */
export function formatFlightDate(iso: string): string {
  const date = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function headline(change: ChangeDetailRow): string {
  const route = `${change.origin} → ${change.destination}`;
  return `${route}  ${formatFlightDate(change.flightDate)}  ${CABIN_NAMES[change.cabin]}`;
}

function detailLine(change: ChangeDetailRow): string {
  const parts = [formatMiles(change.mileageCost)];
  if (change.taxesCents > 0) parts.push(`+ ${formatCash(change.taxesCents)}`);

  if (change.fidelity === 'calendar') {
    // Everything below price is unverified at this fidelity, so the line says
    // so rather than printing a default that looks like an observation.
    parts.push('calendar price — seats and routing not yet checked');
  } else {
    parts.push(change.remainingSeats === 1 ? '1 seat' : `${change.remainingSeats} seats`);
    parts.push(change.direct ? 'nonstop' : 'connecting');
    if (change.airlines.length > 0) parts.push(change.airlines.join('/'));
  }

  if (change.fareLabel !== null && change.fareLabel !== '') parts.push(change.fareLabel);
  return parts.join(' · ');
}

function movementLine(change: ChangeDetailRow): string | null {
  if (change.kind === 'cheaper' && change.previousMileage !== null) {
    // Measured against the price printed above, not against the change row's
    // own snapshot. A later run can refresh the offer, and an email whose
    // subtraction does not add up is worse than one that omits the figure.
    const saved = change.previousMileage - change.mileageCost;
    if (saved <= 0) return `was ${formatMiles(change.previousMileage)}`;
    return `was ${formatMiles(change.previousMileage)} — down ${formatMiles(saved)}`;
  }
  if (change.kind === 'more_seats' && change.newSeats !== null) {
    return `seats opened up to ${change.newSeats}`;
  }
  return null;
}

/** Cheapest first: the reason to open the email should be at the top. */
function ordered(changes: readonly ChangeDetailRow[]): ChangeDetailRow[] {
  return [...changes].sort((a, b) => a.mileageCost - b.mileageCost);
}

export function subjectFor(changes: readonly ChangeDetailRow[]): string {
  const best = ordered(changes)[0];
  if (best === undefined) return 'Award search: nothing new';

  const lead = `${best.origin}–${best.destination} ${CABIN_NAMES[best.cabin]} from ${formatMiles(best.mileageCost)}`;
  const others = changes.length - 1;
  return others > 0 ? `${lead} (+${others} more)` : lead;
}

export interface DigestOptions {
  jobName: string;
  /** Optional model-written opening. The facts below it do not depend on it. */
  intro?: string;
}

export function composeDigest(
  changes: readonly ChangeDetailRow[],
  options: DigestOptions,
): NotificationMessage {
  const sorted = ordered(changes);
  const lines: string[] = [];

  if (options.intro !== undefined && options.intro.trim() !== '') {
    lines.push(options.intro.trim(), '');
  }

  const count = sorted.length === 1 ? '1 award' : `${sorted.length} awards`;
  lines.push(`${count} worth a look, from "${options.jobName}".`, '');

  for (const change of sorted) {
    lines.push(`${KIND_LABELS[change.kind] ?? change.kind.toUpperCase()}  ${headline(change)}`);
    lines.push(`    ${detailLine(change)}`);
    const movement = movementLine(change);
    if (movement !== null) lines.push(`    ${movement}`);
    lines.push(`    seen via ${change.provider} · book with ${change.program}`);
    lines.push('');
  }

  lines.push('Award space moves fast; confirm on the airline site before counting on it.');

  return { subject: subjectFor(sorted), body: lines.join('\n') };
}

/**
 * The email a cash watch sends.
 *
 * Written so the subject alone is usually enough to decide whether to open a
 * laptop: the cheapest fare, its cabin and its date, because that is the whole
 * of the question being asked.
 */

import type { NotificationMessage } from '../notification/channel.js';
import type { CashWatch, FreshFare } from './store.js';

const CABIN_NAMES: Record<string, string> = {
  Y: 'economy',
  W: 'premium economy',
  J: 'business',
  F: 'first',
};

function money(cents: number): string {
  return `$${(cents / 100).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
}

function pathOf(fare: FreshFare): string {
  const { origin, connections, destination } = fare.itinerary;
  return [origin, ...connections, destination].join('–');
}

function cheapestFirst(fares: readonly FreshFare[]): FreshFare[] {
  return [...fares].sort(
    (a, b) => a.priceCents - b.priceCents || a.flightDate.localeCompare(b.flightDate),
  );
}

export function subjectFor(fares: readonly FreshFare[]): string {
  const best = cheapestFirst(fares)[0];
  if (best === undefined) return 'Cash watch: nothing new';

  const lead = `${pathOf(best)} ${CABIN_NAMES[best.cabin] ?? best.cabin} ${money(best.priceCents)} on ${best.flightDate}`;
  const rest = fares.length - 1;
  return rest > 0 ? `${lead} (+${rest} more)` : lead;
}

export function composeCashDigest(watch: CashWatch, fares: readonly FreshFare[]): NotificationMessage {
  const lines: string[] = [
    `${watch.name}`,
    `${fares.length} fare${fares.length === 1 ? '' : 's'} within budget`,
    '',
  ];

  for (const fare of cheapestFirst(fares)) {
    const stops = fare.itinerary.stops === 0 ? 'non-stop' : `${fare.itinerary.stops} stop`;
    lines.push(
      `${money(fare.priceCents)}  ${CABIN_NAMES[fare.cabin] ?? fare.cabin}  ${fare.flightDate}`,
    );
    lines.push(
      `    ${pathOf(fare)}  ${stops}  departs ${fare.itinerary.departAt}` +
        `${fare.itinerary.arriveAt === undefined ? '' : `, arrives ${fare.itinerary.arriveAt}`}`,
    );
    lines.push(
      `    ${fare.fareName}, under your ${money(fare.limitCents)} limit` +
        (fare.previousCents === undefined ? '' : `, was ${money(fare.previousCents)}`),
    );
    lines.push('');
  }

  lines.push(
    'Prices are read off united.com at the moment of the search and are not held.',
  );

  return {
    subject: subjectFor(fares),
    body: lines.join('\n'),
  };
}

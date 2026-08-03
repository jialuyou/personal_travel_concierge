/**
 * Cash fares, read from United's rendered results page.
 *
 * The one place in this codebase that parses markup instead of a JSON payload,
 * and not by preference. An award search on united.com fires `FetchFlights` and
 * answers with a structured payload; the identical page for a cash search fires
 * nothing at all — every response it makes is analytics — and the prices exist
 * only as rendered text. There is no payload to intercept.
 *
 * So this reads the text, and reads the parts written for screen readers rather
 * than the parts written for eyes: "Departing at 10:35 AM" and
 * "Origin San Francisco, CA, US (SFO)" are stable in a way that hashed class
 * names like `app-pod-shopping-nestedFSR-PriceCard-styles__mobViewOnly--hCVR3`
 * are not. It works on the page's HTML rather than a live DOM handle so that it
 * stays a pure function testable against a saved page.
 */

import type { Cabin, CashItinerary, CashPrice } from '../../model.js';

/**
 * Fare families, and the cabin each one actually is.
 *
 * The page names a family twice — "United Polaris®" heads the price card and
 * "United Polaris business" labels it underneath — and it is the first that
 * sits immediately above the amount, so both spellings are listed. Longest
 * first, or "United Polaris business" would be claimed by the shorter entry
 * that prefixes it.
 *
 * Basic Economy is absent deliberately: it cannot be seat-assigned or changed,
 * so pricing a companion on it answers the wrong question rather than failing
 * to answer one.
 */
const FARE_FAMILIES: ReadonlyArray<{ label: string; cabin: Cabin }> = [
  { label: 'United Polaris business', cabin: 'J' },
  { label: 'United Premium Plus', cabin: 'W' },
  { label: 'United Polaris', cabin: 'J' },
  { label: 'United Business', cabin: 'J' },
  { label: 'United First', cabin: 'F' },
  { label: 'United Economy', cabin: 'Y' },
];

const BASIC_ECONOMY = 'basic economy';

/** Each itinerary block opens with its stop count. */
const STOP_HEADING = /^(\d+)\s+STOPS?$|^NONSTOP$/i;

const AIRPORT_CODE = /^[A-Z]{3}$/;
const DEPARTING = /^Departing at (.+)$/;
const ARRIVING = /^Arriving at (.+)$/;
const ORIGIN_LABEL = /^Origin .*\(([A-Z]{3})\)$/;
const DESTINATION_LABEL = /^Destination .*\(([A-Z]{3})\)$/;
const MONEY = /^\$([\d,]+)$/;

/**
 * The page's text, one node per line.
 *
 * Scripts and styles go first — they carry dollar amounts and airport codes of
 * their own — and every remaining tag becomes a line break, which keeps
 * adjacent nodes from running together into "SFOOrigin San Francisco".
 */
function textLines(html: string): string[] {
  const withoutCode = html.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  return withoutCode
    .replace(/<[^>]+>/g, '\n')
    .split('\n')
    .map((line) => line.replace(/&nbsp;/g, ' ').trim())
    .filter((line) => line !== '');
}

/** "1:00 PM" as "13:00", so it can be compared with what a payload states. */
export function to24Hour(display: string): string | undefined {
  const match = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(display.trim());
  if (match === null) return undefined;

  const [, rawHour, minute, meridiem] = match;
  const hour = Number(rawHour);
  if (!Number.isInteger(hour) || hour < 1 || hour > 12) return undefined;

  const shifted =
    meridiem?.toUpperCase() === 'PM' ? (hour === 12 ? 12 : hour + 12) : hour === 12 ? 0 : hour;
  return `${String(shifted).padStart(2, '0')}:${minute ?? '00'}`;
}

function pricesIn(block: readonly string[]): CashPrice[] {
  const prices: CashPrice[] = [];

  for (const [index, line] of block.entries()) {
    // A card reads: the family, the word "From", then the amount. Requiring
    // that shape keeps the parser from picking up the promotional amounts and
    // carbon figures that share the page.
    if (block[index + 1] !== 'From') continue;
    const money = MONEY.exec(block[index + 2] ?? '');
    if (money === null) continue;

    const normalised = line.replace(/[®℠]/g, '').trim();
    if (normalised.toLowerCase().includes(BASIC_ECONOMY)) continue;

    const family = FARE_FAMILIES.find((candidate) => normalised.startsWith(candidate.label));
    if (family === undefined) continue;

    const amount = Number((money[1] ?? '').replace(/,/g, ''));
    if (!Number.isFinite(amount) || amount <= 0) continue;

    const priceCents = Math.round(amount * 100);
    const seen = prices.find((price) => price.cabin === family.cabin);
    if (seen === undefined) {
      prices.push({ cabin: family.cabin, fareName: family.label, priceCents });
    } else if (priceCents < seen.priceCents) {
      seen.priceCents = priceCents;
    }
  }
  return prices;
}

function itineraryFrom(block: readonly string[]): CashItinerary | null {
  const heading = STOP_HEADING.exec(block[0] ?? '');
  if (heading === null) return null;
  const stops = heading[1] === undefined ? 0 : Number(heading[1]);

  const find = (pattern: RegExp): string | undefined => {
    for (const line of block) {
      const match = pattern.exec(line);
      if (match !== null) return match[1];
    }
    return undefined;
  };

  const origin = find(ORIGIN_LABEL);
  const destination = find(DESTINATION_LABEL);
  const departure = find(DEPARTING);
  if (origin === undefined || destination === undefined || departure === undefined) return null;

  const departAt = to24Hour(departure);
  if (departAt === undefined) return null;

  const arrival = find(ARRIVING);
  const arriveAt = arrival === undefined ? undefined : to24Hour(arrival);

  // Bare airport codes that are neither end of the journey. The endpoints are
  // taken from their labelled forms, so what remains is where it stops.
  const connections = [
    ...new Set(
      block.filter((line) => AIRPORT_CODE.test(line) && line !== origin && line !== destination),
    ),
  ];

  const prices = pricesIn(block);
  if (prices.length === 0) return null;

  return {
    origin,
    destination,
    departAt,
    ...(arriveAt === undefined ? {} : { arriveAt }),
    stops,
    connections,
    prices,
  };
}

/** Every itinerary the results page is showing, with what each cabin costs. */
export function parseUnitedCashPage(html: string): CashItinerary[] {
  const lines = textLines(html);

  const starts = lines.flatMap((line, index) => (STOP_HEADING.test(line) ? [index] : []));

  return starts.flatMap((start, position) => {
    const end = starts[position + 1] ?? lines.length;
    const itinerary = itineraryFrom(lines.slice(start, end));
    return itinerary === null ? [] : [itinerary];
  });
}

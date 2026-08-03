/**
 * Turns United's award search payload into prices and offers.
 *
 * Pure functions over already-fetched JSON, kept away from the browser work,
 * because this is the part that breaks. United changes its payload without
 * notice, and when it does the fix belongs somewhere testable in milliseconds
 * against a saved response rather than behind a live Chromium session.
 *
 * The calendar reader deliberately does not depend on a fixed path into the
 * payload. Known locations are tried first, then a structural search for any
 * array whose entries pair a date with a mileage figure. A field being moved
 * or renamed is the most likely way this breaks, and a structural search
 * survives exactly that.
 *
 * `npm run probe -- united SFO PEK 2026-10-15` saves a live payload so all of
 * this can be checked against what the site returns today.
 */

import type { AwardCalendarDay, AwardOffer, Cabin, FlightLeg } from '../../model.js';
import {
  toCalendarDays,
  toDate,
  type CalendarParseOptions,
} from '../browser/calendar.js';
import { asArray, asNumber, asRecord, asString, firstOf, toCents } from '../browser/json.js';

/** United names cabins in prose; matching is by keyword, not equality. */
export function toCabin(description: string | undefined): Cabin | undefined {
  if (description === undefined) return undefined;
  const text = description.toLowerCase();
  // Order matters. "Premium Plus" and "premium economy" must be tested before
  // "economy", and "Polaris business" before "first".
  if (text.includes('premium')) return 'W';
  if (text.includes('polaris') || text.includes('business')) return 'J';
  if (text.includes('first') || text.includes('global first')) return 'F';
  if (text.includes('economy') || text.includes('coach') || text.includes('main')) return 'Y';
  return undefined;
}

export type CalendarOptions = Omit<CalendarParseOptions, 'toCabin'>;

export function parseUnitedCalendar(
  payload: unknown,
  options: CalendarOptions,
): AwardCalendarDay[] {
  return toCalendarDays(payload, { ...options, toCabin });
}

// ── Itinerary level ──────────────────────────────────────────────────────────

/** Miles and cash arrive in one list, distinguished only by currency. */
function priceOf(prices: unknown[]): { miles?: number; taxes?: number } {
  const result: { miles?: number; taxes?: number } = {};

  for (const entry of prices) {
    const price = asRecord(entry);
    if (price === null) continue;

    const currency = asString(firstOf(price, 'Currency', 'currency'))?.toUpperCase();
    const amount = asNumber(firstOf(price, 'Amount', 'amount'));
    if (amount === undefined) continue;

    if (currency === 'MILES' || currency === 'MILE') result.miles ??= amount;
    else result.taxes ??= amount;
  }
  return result;
}

/**
 * The legs of one itinerary, in order.
 *
 * United does not describe a journey as a list of segments. The `Flight` object
 * *is* the first leg — its own `Origin`, `Destination`, carrier and number — and
 * `Connections` holds the rest. Read as though it described the whole journey,
 * `Destination` is the first connecting airport, which is how a search for
 * Shenyang came to record awards to Hong Kong and Manila and mail them out.
 */
function legsOf(flight: Record<string, unknown>): FlightLeg[] {
  const legs: FlightLeg[] = [];

  const add = (record: Record<string, unknown>): void => {
    const origin = asString(firstOf(record, 'Origin', 'origin'));
    const destination = asString(firstOf(record, 'Destination', 'destination'));
    if (origin === undefined || destination === undefined) return;

    const carrier = asString(firstOf(record, 'MarketingCarrier', 'OperatingCarrier'));
    // United sends the number bare (17) on some payloads and quoted ("017") on
    // others.
    const raw = firstOf(record, 'FlightNumber', 'flightNumber');
    const number = asString(raw) ?? asNumber(raw)?.toString();
    const departAt = asString(firstOf(record, 'DepartDateTime', 'departDateTime'));
    // United states a leg's arrival as its destination's local time; the
    // `ArrivalDateTime` beside it is consistently null.
    const arriveAt = asString(firstOf(record, 'DestinationDateTime', 'ArrivalDateTime'));

    legs.push({
      origin: origin.toUpperCase(),
      destination: destination.toUpperCase(),
      carrier: carrier?.toUpperCase() ?? 'UA',
      flightNumber: number ?? '',
      ...(departAt === undefined ? {} : { departAt }),
      ...(arriveAt === undefined ? {} : { arriveAt }),
    });
  };

  add(flight);
  for (const entry of asArray(firstOf(flight, 'Connections', 'connections', 'Segments'))) {
    const record = asRecord(entry);
    if (record !== null) add(record);
  }
  return legs;
}

function carriersOf(legs: readonly FlightLeg[], flight: Record<string, unknown>): string[] {
  const codes = new Set(legs.map((leg) => leg.carrier));
  // Kept as a fallback for a payload whose legs could not be read at all.
  for (const key of ['MarketingCarrier', 'OperatingCarrier', 'MarketingCarrierCode']) {
    const code = asString(flight[key]);
    if (code !== undefined) codes.add(code.toUpperCase());
  }
  return [...codes];
}

function stopsOf(flight: Record<string, unknown>): number {
  const declared = asNumber(firstOf(flight, 'StopsandConnections', 'Stops', 'stops'));
  if (declared !== undefined) return declared;
  // Falling back to the connection list keeps a payload without a stop count
  // usable, rather than defaulting every result to non-stop and so claiming
  // connections are the more valuable thing they are not.
  return asArray(firstOf(flight, 'Connections', 'connections')).length;
}

export interface DetailOptions {
  cabins?: readonly Cabin[];
  origin?: string;
  destination?: string;
}

/**
 * Extracts every bookable award product. One flight yields several offers when
 * more than one cabin has space, since each is separately bookable.
 */
export function parseUnited(payload: unknown, options: DetailOptions = {}): AwardOffer[] {
  const offers: AwardOffer[] = [];
  const wanted = new Set(options.cabins ?? []);

  const root = asRecord(firstOf(asRecord(payload) ?? {}, 'data', 'Data')) ?? asRecord(payload) ?? {};

  for (const tripEntry of asArray(firstOf(root, 'Trips', 'trips'))) {
    const trip = asRecord(tripEntry);
    if (trip === null) continue;

    for (const flightEntry of asArray(firstOf(trip, 'Flights', 'flights'))) {
      const flight = asRecord(flightEntry);
      if (flight === null) continue;

      const legs = legsOf(flight);
      const origin = legs[0]?.origin ?? asString(firstOf(flight, 'Origin', 'origin')) ?? options.origin;
      // Where the journey actually ends, which is the last leg's destination.
      const destination =
        legs.at(-1)?.destination ??
        asString(firstOf(flight, 'Destination', 'destination')) ??
        options.destination;
      const flightDate = toDate(firstOf(flight, 'DepartDateTime', 'departDateTime', 'DepartDate'));
      if (origin === undefined || destination === undefined || flightDate === undefined) continue;

      const stops = stopsOf(flight);
      const airlines = carriersOf(legs, flight);

      for (const productEntry of asArray(firstOf(flight, 'Products', 'products'))) {
        const product = asRecord(productEntry);
        if (product === null) continue;

        const description = asString(
          firstOf(product, 'Description', 'ProductType', 'Cabin', 'cabin'),
        );
        const cabin = toCabin(description);
        if (cabin === undefined) continue;
        if (wanted.size > 0 && !wanted.has(cabin)) continue;

        const { miles, taxes } = priceOf(asArray(firstOf(product, 'Prices', 'prices')));
        // No mileage price means this is a cash fare shown beside the awards.
        if (miles === undefined || miles <= 0) continue;

        const seats = asNumber(firstOf(product, 'AwardQuantity', 'Quantity', 'seatsRemaining'));
        const label = asString(firstOf(product, 'AwardType', 'FareLabel', 'ProductTypeDescription'));
        // "Saver Award" is the distinction that matters: everything else is
        // standard pricing nobody sets an alert for.
        const fareLabel = label ?? (description?.includes('Saver') === true ? 'Saver Award' : undefined);
        const mixedCabin = description?.toLowerCase().includes('mixed cabin') === true;
        const recordId = asString(firstOf(product, 'ProductId', 'BookingCode'));

        offers.push({
          provider: 'united',
          program: 'united',
          origin: origin.toUpperCase(),
          destination: destination.toUpperCase(),
          flightDate,
          cabin,
          mileageCost: Math.round(miles),
          taxesCents: toCents(taxes) ?? 0,
          // A product listed without a count is still one bookable seat.
          remainingSeats: seats !== undefined && seats > 0 ? Math.round(seats) : 1,
          direct: stops === 0,
          airlines: airlines.length > 0 ? airlines : ['UA'],
          ...(legs.length > 0 ? { legs } : {}),
          fidelity: 'itinerary',
          ...(fareLabel === undefined ? {} : { fareLabel }),
          ...(mixedCabin ? { mixedCabin: true } : {}),
          ...(recordId === undefined ? {} : { providerRecordId: recordId }),
        });
      }
    }
  }

  return offers;
}

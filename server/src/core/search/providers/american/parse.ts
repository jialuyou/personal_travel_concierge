/**
 * Turns American's award search payload into provider-neutral offers.
 *
 * Same reasoning as the United parser: pure, separately testable, and the
 * first thing to break when the airline changes its response. American's
 * itinerary search returns slices, each carrying a pricing list with one entry
 * per bookable cabin.
 *
 * `npm run probe -- american ...` saves a live payload so these field names
 * can be checked against what the site returns today.
 */

import type { AwardCalendarDay, AwardOffer, Cabin } from '../../model.js';
import { toCalendarDays, type CalendarParseOptions } from '../browser/calendar.js';
import { asArray, asBoolean, asNumber, asRecord, asString, firstOf, toCents } from '../browser/json.js';

/** American labels products in SCREAMING_SNAKE, e.g. PREMIUM_ECONOMY. */
export function toCabin(productType: string | undefined): Cabin | undefined {
  if (productType === undefined) return undefined;
  const text = productType.toLowerCase();
  if (text.includes('premium')) return 'W';
  if (text.includes('business')) return 'J';
  if (text.includes('first') || text.includes('flagship')) return 'F';
  if (text.includes('coach') || text.includes('economy') || text.includes('main')) return 'Y';
  return undefined;
}

function toFlightDate(value: unknown): string | undefined {
  const raw = asString(value);
  if (raw === undefined) return undefined;
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(raw);
  return match?.[1];
}

function airportCode(value: unknown): string | undefined {
  // Sometimes an object with a code, sometimes the bare string.
  const record = asRecord(value);
  const code = record === null ? asString(value) : asString(firstOf(record, 'code', 'Code'));
  return code?.toUpperCase();
}

function carriersOf(segments: unknown[]): string[] {
  const codes = new Set<string>();
  for (const entry of segments) {
    const segment = asRecord(entry);
    if (segment === null) continue;
    const flight = asRecord(firstOf(segment, 'flight', 'Flight')) ?? segment;
    const code = asString(firstOf(flight, 'carrierCode', 'operatingCarrierCode', 'CarrierCode'));
    if (code !== undefined) codes.add(code.toUpperCase());
  }
  return [...codes];
}

export type CalendarOptions = Omit<CalendarParseOptions, 'toCabin'>;

/**
 * Reads the week-long strip above American's results.
 *
 * Narrower than United's month, which is a property of the site rather than of
 * this code: American only offers a few days either side of the date searched.
 */
export function parseAmericanCalendar(
  payload: unknown,
  options: CalendarOptions,
): AwardCalendarDay[] {
  return toCalendarDays(payload, { ...options, toCabin });
}

export interface ParseOptions {
  cabins?: readonly Cabin[];
  origin?: string;
  destination?: string;
}

export function parseAmerican(payload: unknown, options: ParseOptions = {}): AwardOffer[] {
  const offers: AwardOffer[] = [];
  const wanted = new Set(options.cabins ?? []);

  const root = asRecord(payload);
  if (root === null) return offers;

  for (const sliceEntry of asArray(firstOf(root, 'slices', 'Slices'))) {
    const slice = asRecord(sliceEntry);
    if (slice === null) continue;

    const origin = airportCode(firstOf(slice, 'origin', 'Origin')) ?? options.origin;
    const destination =
      airportCode(firstOf(slice, 'destination', 'Destination')) ?? options.destination;
    const flightDate = toFlightDate(
      firstOf(slice, 'departureDateTime', 'departureDate', 'DepartureDateTime'),
    );
    if (origin === undefined || destination === undefined || flightDate === undefined) continue;

    const segments = asArray(firstOf(slice, 'segments', 'Segments'));
    const airlines = carriersOf(segments);

    for (const pricingEntry of asArray(firstOf(slice, 'pricingDetail', 'pricingDetails'))) {
      const pricing = asRecord(pricingEntry);
      if (pricing === null) continue;

      // American returns sold-out cabins alongside available ones, flagged
      // rather than omitted, so an unflagged entry is not bookable space.
      if (asBoolean(firstOf(pricing, 'productAvailable', 'available')) === false) continue;

      const cabin = toCabin(asString(firstOf(pricing, 'productType', 'ProductType', 'cabin')));
      if (cabin === undefined) continue;
      if (wanted.size > 0 && !wanted.has(cabin)) continue;

      const miles = asNumber(
        firstOf(pricing, 'perPassengerAwardPoints', 'awardPoints', 'perPassengerAwardPointsValue'),
      );
      if (miles === undefined || miles <= 0) continue;

      const taxesRecord = asRecord(
        firstOf(pricing, 'perPassengerTaxesAndFees', 'taxesAndFees', 'perPassengerSaleTotal'),
      );
      const taxes = asNumber(
        taxesRecord === null
          ? firstOf(pricing, 'perPassengerTaxesAndFees', 'taxesAndFees')
          : firstOf(taxesRecord, 'amount', 'Amount', 'value'),
      );

      const seats = asNumber(firstOf(pricing, 'seatsRemaining', 'remainingSeats', 'quantity'));

      offers.push({
        provider: 'american',
        program: 'american',
        origin,
        destination,
        flightDate,
        cabin,
        mileageCost: Math.round(miles),
        taxesCents: toCents(taxes) ?? 0,
        remainingSeats: seats !== undefined && seats > 0 ? Math.round(seats) : 1,
        // One segment is a non-stop; American reports connections as extra
        // segments rather than a stop count.
        direct: segments.length <= 1,
        airlines: airlines.length > 0 ? airlines : ['AA'],
        fidelity: 'itinerary',
      });
    }
  }

  return offers;
}

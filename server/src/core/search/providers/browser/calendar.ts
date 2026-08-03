/**
 * Reads a flexible-date price strip out of an airline payload.
 *
 * Deliberately structural rather than path-based. We do not control these
 * responses and cannot see them from here, so the most likely way this breaks
 * is a field being renamed or moved. Searching for any array whose entries
 * pair a date with a mileage figure survives exactly that, where a hard-coded
 * path into `data.Trips[0].Calendar` would not.
 */

import type { AwardCalendarDay, Cabin } from '../../model.js';
import { asArray, asNumber, asRecord, asString, firstOf, toCents } from './json.js';

export interface CalendarEntry {
  date: string;
  miles: number;
  taxes?: number;
  lowest?: boolean;
  /** The payload's own cabin wording, when it repeats it per entry. */
  cabinHint?: string;
  /**
   * The airline's own name for the award level, e.g. United's `AwardType` of
   * "Saver" or "Standard". The difference between a business seat at 88,000
   * miles and the same seat at 448,500, so it is worth carrying even at this
   * fidelity — it is what a saver-only alert filters on.
   */
  fareLabel?: string;
}

const ISO_DATE = /^(\d{4}-\d{2}-\d{2})/;
/** United's calendar dates the American way: `10/18/2026`. */
const US_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/;

export function toDate(value: unknown): string | undefined {
  const raw = asString(value);
  if (raw === undefined) return undefined;

  const iso = ISO_DATE.exec(raw)?.[1];
  if (iso !== undefined) return iso;

  // Not a nicety. United's award calendar dates every entry as `10/18/2026`,
  // and an ISO-only reader finds no dates, so every entry is rejected and the
  // strip parses to nothing at all — which is indistinguishable from an
  // airline with no award space.
  const us = US_DATE.exec(raw);
  if (us === null) return undefined;
  const [, month, day, year] = us;
  if (month === undefined || day === undefined || year === undefined) return undefined;
  return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
}

/**
 * Reads a mileage figure, tolerating the abbreviated forms these strips use.
 * "110k" and "451.5k" are how the prices render, and a payload carrying the
 * rendered string rather than the number is entirely possible.
 */
export function toMiles(value: unknown): number | undefined {
  const numeric = asNumber(value);
  if (numeric !== undefined) return numeric > 0 ? numeric : undefined;

  const text = asString(value);
  if (text === undefined) return undefined;
  const match = /^([\d.,]+)\s*k$/i.exec(text.trim());
  if (match?.[1] === undefined) return undefined;
  const thousands = Number(match[1].replace(/,/g, ''));
  return Number.isFinite(thousands) ? Math.round(thousands * 1000) : undefined;
}

const DATE_KEYS = [
  'Date',
  'date',
  'DateValue',
  'dateValue',
  'DepartDate',
  'departureDate',
  'FlightDate',
  'day',
];
const MILES_KEYS = [
  'Miles',
  'miles',
  'Amount',
  'amount',
  'Price',
  'price',
  'AwardPrice',
  'awardPoints',
  'LowestPrice',
  'lowestPrice',
  'MilesPrice',
  'Points',
  'points',
];
const TAX_KEYS = ['Taxes', 'taxes', 'TaxAndFees', 'TotalTaxes', 'Tax', 'CashAmount', 'taxesAndFees'];
const LOWEST_KEYS = ['IsLowest', 'isLowest', 'Lowest', 'lowest', 'IsLowestFare', 'Cheapest'];
const CABIN_KEYS = ['Cabin', 'cabin', 'ProductType', 'productType', 'CabinType'];
const FARE_KEYS = ['AwardType', 'awardType', 'FareType', 'FareLabel', 'fareLabel'];

/**
 * A price list that puts miles and cash side by side, told apart by currency.
 *
 * United's calendar entries carry no mileage figure of their own — the number
 * is one element of a `Prices` array, alongside the tax in dollars. Reading
 * only top-level keys finds nothing on a payload shaped this way, and "nothing"
 * from a price parser reads as an empty market rather than as a parser that
 * did not understand the response.
 */
function nestedPrices(record: Record<string, unknown>): { miles?: number; taxes?: number } {
  const result: { miles?: number; taxes?: number } = {};

  for (const entry of asArray(firstOf(record, 'Prices', 'prices'))) {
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

function readEntry(value: unknown): CalendarEntry | null {
  const record = asRecord(value);
  if (record === null) return null;

  const date = toDate(firstOf(record, ...DATE_KEYS));
  if (date === undefined) return null;

  const nested = nestedPrices(record);
  const miles = toMiles(firstOf(record, ...MILES_KEYS)) ?? nested.miles;
  if (miles === undefined || miles <= 0) return null;

  const taxes = asNumber(firstOf(record, ...TAX_KEYS)) ?? nested.taxes;
  const lowest = firstOf(record, ...LOWEST_KEYS);
  const cabinHint = asString(firstOf(record, ...CABIN_KEYS));
  const fareLabel = asString(firstOf(record, ...FARE_KEYS));

  return {
    date,
    miles,
    ...(taxes === undefined ? {} : { taxes }),
    ...(lowest === undefined ? {} : { lowest: lowest === true || lowest === 'true' }),
    ...(cabinHint === undefined ? {} : { cabinHint }),
    ...(fareLabel === undefined ? {} : { fareLabel }),
  };
}

/**
 * Finds the strips wherever they live. Bounded so a large payload cannot turn
 * a parse into a long walk, and requires at least two dated prices per array so
 * a lone unrelated object is not mistaken for a calendar.
 *
 * Every qualifying array contributes, rather than only the largest. An airline
 * that returns one strip per cabin is entirely ordinary, and picking a single
 * winner would drop whole cabins without saying so. Callers reconcile the
 * overlap, which they have to do anyway.
 */
export function readCalendarEntries(payload: unknown, maxNodes = 5_000): CalendarEntry[] {
  const queue: unknown[] = [payload];
  let visited = 0;
  const found: CalendarEntry[] = [];

  while (queue.length > 0 && visited < maxNodes) {
    const current = queue.shift();
    visited += 1;

    if (Array.isArray(current)) {
      const entries: CalendarEntry[] = [];
      for (const item of current) {
        const entry = readEntry(item);
        if (entry !== null) entries.push(entry);
        if (typeof item === 'object' && item !== null) queue.push(item);
      }
      if (entries.length >= 2) found.push(...entries);
      continue;
    }

    const record = asRecord(current);
    if (record === null) continue;
    for (const value of Object.values(record)) {
      if (typeof value === 'object' && value !== null) queue.push(value);
    }
  }

  return found;
}

export interface CalendarParseOptions {
  origin: string;
  destination: string;
  /** Restricts output to requested cabins. Empty means all. */
  cabins?: readonly Cabin[];
  /**
   * Cabin to attribute prices to when the payload does not repeat it. These
   * strips reflect whichever cabin the page is filtered to, so the caller
   * knows this even when the JSON does not say.
   */
  assumedCabin: Cabin;
  /** Drops anything outside the window actually asked for. */
  startDate?: string;
  endDate?: string;
  /** Airline-specific wording, e.g. "Polaris" or "Flagship" meaning business. */
  toCabin: (hint: string | undefined) => Cabin | undefined;
}

/**
 * Shared across airlines because only the cabin vocabulary differs; the
 * structure of "a date, a price, sometimes a lowest flag" does not.
 */
export function toCalendarDays(
  payload: unknown,
  options: CalendarParseOptions,
): AwardCalendarDay[] {
  const wanted = new Set(options.cabins ?? []);
  const days = new Map<string, AwardCalendarDay>();

  for (const entry of readCalendarEntries(payload)) {
    const cabin = options.toCabin(entry.cabinHint) ?? options.assumedCabin;
    if (wanted.size > 0 && !wanted.has(cabin)) continue;
    if (options.startDate !== undefined && entry.date < options.startDate) continue;
    if (options.endDate !== undefined && entry.date > options.endDate) continue;

    const key = `${entry.date}|${cabin}`;
    const existing = days.get(key);
    // The same date can appear in more than one strip on a page; the cheapest
    // is the one worth keeping.
    if (existing !== undefined) {
      if (entry.miles < existing.mileageCost) {
        existing.mileageCost = entry.miles;
        existing.taxesCents = toCents(entry.taxes) ?? existing.taxesCents;
        // The label belongs to the price, so it moves with it. Keeping the
        // dearer entry's label would eventually mark a Saver price "Standard".
        if (entry.fareLabel !== undefined) existing.fareLabel = entry.fareLabel;
      }
      if (entry.lowest === true) existing.flaggedLowest = true;
      continue;
    }

    days.set(key, {
      origin: options.origin,
      destination: options.destination,
      date: entry.date,
      cabin,
      mileageCost: entry.miles,
      taxesCents: toCents(entry.taxes) ?? 0,
      ...(entry.lowest === true ? { flaggedLowest: true } : {}),
      ...(entry.fareLabel === undefined ? {} : { fareLabel: entry.fareLabel }),
    });
  }

  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}

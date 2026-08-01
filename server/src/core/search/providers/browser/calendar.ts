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
import { asNumber, asRecord, asString, firstOf, toCents } from './json.js';

export interface CalendarEntry {
  date: string;
  miles: number;
  taxes?: number;
  lowest?: boolean;
  /** The payload's own cabin wording, when it repeats it per entry. */
  cabinHint?: string;
}

const ISO_DATE = /^(\d{4}-\d{2}-\d{2})/;

export function toDate(value: unknown): string | undefined {
  const raw = asString(value);
  return raw === undefined ? undefined : (ISO_DATE.exec(raw)?.[1] ?? undefined);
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

const DATE_KEYS = ['Date', 'date', 'DepartDate', 'departureDate', 'FlightDate', 'day'];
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
const LOWEST_KEYS = ['IsLowest', 'isLowest', 'Lowest', 'lowest', 'IsLowestFare'];
const CABIN_KEYS = ['Cabin', 'cabin', 'ProductType', 'productType', 'CabinType'];

function readEntry(value: unknown): CalendarEntry | null {
  const record = asRecord(value);
  if (record === null) return null;

  const date = toDate(firstOf(record, ...DATE_KEYS));
  if (date === undefined) return null;

  const miles = toMiles(firstOf(record, ...MILES_KEYS));
  if (miles === undefined) return null;

  const taxes = asNumber(firstOf(record, ...TAX_KEYS));
  const lowest = firstOf(record, ...LOWEST_KEYS);
  const cabinHint = asString(firstOf(record, ...CABIN_KEYS));

  return {
    date,
    miles,
    ...(taxes === undefined ? {} : { taxes }),
    ...(lowest === undefined ? {} : { lowest: lowest === true || lowest === 'true' }),
    ...(cabinHint === undefined ? {} : { cabinHint }),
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
    });
  }

  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}

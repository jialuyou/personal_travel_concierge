/**
 * Date-window expansion.
 *
 * A user says "around October, give or take three days" or "Golden Week"; a
 * provider needs a concrete start and end. Everything here works in UTC on
 * plain YYYY-MM-DD strings, because award calendars are civil dates and
 * dragging local time zones through them causes off-by-one days.
 */

import type { DateWindow } from '../../db/schema.js';

export interface DateRange {
  start: string;
  end: string;
}

/**
 * How far ahead airlines publish award inventory. Searching past this returns
 * nothing while still costing a provider call, so windows are clamped to it.
 */
export const DEFAULT_HORIZON_DAYS = 330;

const MS_PER_DAY = 86_400_000;

export function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function parseIsoDate(iso: string): Date {
  return new Date(`${iso}T00:00:00.000Z`);
}

export function addDays(iso: string, days: number): string {
  return toIsoDate(new Date(parseIsoDate(iso).getTime() + days * MS_PER_DAY));
}

/** Whole days from one civil date to another; negative if `to` is earlier. */
export function daysBetween(from: string, to: string): number {
  return Math.round((parseIsoDate(to).getTime() - parseIsoDate(from).getTime()) / MS_PER_DAY);
}

/** First day of the month a date falls in. */
export function startOfMonth(iso: string): string {
  return `${iso.slice(0, 7)}-01`;
}

/** Last day of the month a date falls in, leap years included. */
export function endOfMonth(iso: string): string {
  const date = parseIsoDate(iso);
  return toIsoDate(new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)));
}

/**
 * The same day-of-month `count` months later, clamped to the end of a shorter
 * month. Only ever called with the 1st here, but clamping keeps it from
 * quietly landing on the 3rd of March when asked for a month after 31 January.
 */
export function addMonths(iso: string, count: number): string {
  const date = parseIsoDate(iso);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + count;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return toIsoDate(new Date(Date.UTC(year, month, Math.min(date.getUTCDate(), lastDay))));
}

/** Nth occurrence of a weekday in a month, e.g. the 4th Thursday of November. */
function nthWeekdayOfMonth(year: number, month: number, weekday: number, nth: number): string {
  const first = new Date(Date.UTC(year, month, 1));
  const offset = (weekday - first.getUTCDay() + 7) % 7;
  return toIsoDate(new Date(Date.UTC(year, month, 1 + offset + (nth - 1) * 7)));
}

function lastWeekdayOfMonth(year: number, month: number, weekday: number): string {
  const last = new Date(Date.UTC(year, month + 1, 0));
  const offset = (last.getUTCDay() - weekday + 7) % 7;
  return toIsoDate(new Date(Date.UTC(year, month + 1, 0 - offset)));
}

const day = (year: number, month: number, date: number): string =>
  toIsoDate(new Date(Date.UTC(year, month, date)));

/**
 * Lunar New Year cannot be computed from a simple rule, so it is tabulated.
 * Years outside the table resolve to null and the window is reported as a
 * problem rather than silently searching the wrong fortnight.
 */
const LUNAR_NEW_YEAR: Record<number, string> = {
  2026: '2026-02-17',
  2027: '2027-02-06',
  2028: '2028-01-26',
  2029: '2029-02-13',
  2030: '2030-02-03',
};

/** Base ranges before padding, resolved per calendar year. */
const HOLIDAYS: Record<string, (year: number) => DateRange | null> = {
  'new-year': (year) => ({ start: day(year, 0, 1), end: day(year, 0, 1) }),
  'us-memorial-day': (year) => {
    const date = lastWeekdayOfMonth(year, 4, 1);
    return { start: date, end: date };
  },
  'us-july-4': (year) => ({ start: day(year, 6, 4), end: day(year, 6, 4) }),
  'us-labor-day': (year) => {
    const date = nthWeekdayOfMonth(year, 8, 1, 1);
    return { start: date, end: date };
  },
  'us-thanksgiving': (year) => {
    const date = nthWeekdayOfMonth(year, 10, 4, 4);
    return { start: date, end: date };
  },
  christmas: (year) => ({ start: day(year, 11, 24), end: day(year, 11, 26) }),
  // Japan's spring holiday cluster; most of the country travels at once.
  'golden-week': (year) => ({ start: day(year, 3, 29), end: day(year, 4, 5) }),
  obon: (year) => ({ start: day(year, 7, 13), end: day(year, 7, 16) }),
  // Bloom dates shift by a week or two each year; this is the usual span.
  'cherry-blossom': (year) => ({ start: day(year, 2, 25), end: day(year, 3, 10) }),
  'lunar-new-year': (year) => {
    const date = LUNAR_NEW_YEAR[year];
    return date === undefined ? null : { start: date, end: addDays(date, 6) };
  },
};

export const HOLIDAY_KEYS: readonly string[] = Object.keys(HOLIDAYS);

export function isKnownHoliday(name: string): boolean {
  return Object.hasOwn(HOLIDAYS, name);
}

/**
 * The next occurrence of a holiday that has not already finished, so a job
 * saying "Thanksgiving" keeps meaning the upcoming one year after year without
 * anyone editing it.
 */
function nextHolidayOccurrence(name: string, today: string): DateRange | null {
  const resolve = HOLIDAYS[name];
  if (resolve === undefined) return null;

  const year = Number(today.slice(0, 4));
  for (const candidate of [year, year + 1, year + 2]) {
    const range = resolve(candidate);
    if (range !== null && range.end >= today) return range;
  }
  return null;
}

export interface ExpandedWindows {
  ranges: DateRange[];
  /** Windows that could not be resolved, for surfacing rather than swallowing. */
  problems: string[];
}

function expandOne(window: DateWindow, today: string): DateRange | string {
  switch (window.kind) {
    case 'range':
      return { start: window.start, end: window.end };
    case 'flexible':
      return {
        start: addDays(window.around, -window.plusMinusDays),
        end: addDays(window.around, window.plusMinusDays),
      };
    case 'holiday': {
      const occurrence = nextHolidayOccurrence(window.name, today);
      if (occurrence === null) {
        return `unknown or unresolvable holiday "${window.name}"`;
      }
      return {
        start: addDays(occurrence.start, -window.padDays),
        end: addDays(occurrence.end, window.padDays),
      };
    }
  }
}

/**
 * Merges overlapping and adjacent ranges. Two windows that both cover a week in
 * October would otherwise be searched twice, paying double for identical
 * results — the single most wasteful thing a naive expansion can do.
 */
export function mergeRanges(ranges: readonly DateRange[]): DateRange[] {
  if (ranges.length === 0) return [];
  const sorted = [...ranges].sort((a, b) => a.start.localeCompare(b.start));
  const merged: DateRange[] = [];

  for (const range of sorted) {
    const previous = merged.at(-1);
    // Adjacent as well as overlapping: Oct 1–3 then Oct 4–6 is one search.
    if (previous !== undefined && range.start <= addDays(previous.end, 1)) {
      if (range.end > previous.end) previous.end = range.end;
      continue;
    }
    merged.push({ ...range });
  }
  return merged;
}

/**
 * Turns stored windows into the concrete ranges a provider can be asked about,
 * clamped to what is actually bookable. A window entirely in the past is
 * dropped with a problem rather than searched, since it can never match.
 */
export function expandDateWindows(
  windows: readonly DateWindow[],
  now: Date,
  horizonDays: number = DEFAULT_HORIZON_DAYS,
): ExpandedWindows {
  const today = toIsoDate(now);
  const horizon = addDays(today, horizonDays);
  const ranges: DateRange[] = [];
  const problems: string[] = [];

  for (const window of windows) {
    const expanded = expandOne(window, today);
    if (typeof expanded === 'string') {
      problems.push(expanded);
      continue;
    }

    const start = expanded.start < today ? today : expanded.start;
    const end = expanded.end > horizon ? horizon : expanded.end;

    if (end < today) {
      problems.push(`window ending ${expanded.end} is in the past`);
      continue;
    }
    if (start > horizon) {
      problems.push(`window starting ${expanded.start} is beyond the ${horizonDays}-day horizon`);
      continue;
    }
    ranges.push({ start, end });
  }

  return { ranges: mergeRanges(ranges), problems };
}

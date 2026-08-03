/**
 * What can be checked without a browser, which is not the interesting part.
 *
 * The selectors and the form sequence are the substance of this provider and
 * neither is testable here — only a live probe says whether they match what
 * united.com serves today. These tests pin the two decisions around them that
 * would otherwise drift unnoticed.
 */

import { describe, expect, it } from 'vitest';
import { createLogger } from '../../../../logger.js';
import { BrowserSession } from '../browser/session.js';
import { UnitedProvider } from './provider.js';
import { cabinLabel, cabinOption, dayLabel, formatDate, monthValue } from './provider.js';

const log = createLogger('silent', false);
// Constructing a session is inert; Chromium launches on first use, not here.
const session = new BrowserSession({ log });

const query = {
  origins: ['SFO'],
  destinations: ['HND'],
  cabins: ['J' as const],
  programs: [],
  startDate: '2026-10-01',
  endDate: '2026-10-31',
};

describe('formatDate', () => {
  /**
   * `Oct 02` is copied from a captured page rather than chosen. An earlier
   * MM/DD/YYYY guess was wrong in both directions: the field carries no year,
   * and it names the month rather than numbering it.
   */
  it('rewrites ISO into the abbreviated form the datepicker displays', () => {
    expect(formatDate('2026-10-15')).toBe('Oct 15');
  });

  it('keeps the leading zero the field shows on single-digit days', () => {
    expect(formatDate('2026-01-05')).toBe('Jan 05');
  });

  it('reads the month in UTC, so a late-day date cannot slip backwards', () => {
    expect(formatDate('2026-03-01')).toBe('Mar 01');
  });
});

describe('dayLabel', () => {
  /**
   * The form and the calendar describe the same date differently — the field
   * shows `Oct 28` and the cell says `October 28, 2026` — so these two
   * formatters exist side by side and neither can be folded into the other.
   */
  it('spells the month out and keeps the year, as the cells do', () => {
    expect(dayLabel('2026-10-28')).toBe('October 28, 2026');
  });

  /**
   * The whole reason the year is included. Cells are matched by a substring of
   * their label, and `October 2` on its own also appears inside `October 20`
   * through `October 29` — twelve cells on a live page, of which Playwright
   * would silently click the first. Following the day with a comma makes the
   * match exact.
   */
  it('cannot be confused with a longer day in the same month', () => {
    const second = dayLabel('2026-10-02');
    expect(second).toBe('October 2, 2026');
    expect(dayLabel('2026-10-28').includes(second)).toBe(false);
    expect(dayLabel('2026-10-20').includes(second)).toBe(false);
  });

  /** Unpadded, matching the cells, where `Oct 05` in the field is `October 5`. */
  it('does not pad single-digit days the way the input does', () => {
    expect(dayLabel('2026-01-05')).toBe('January 5, 2026');
    expect(formatDate('2026-01-05')).toBe('Jan 05');
  });
});

describe('monthValue', () => {
  /** The menu's own option values, `2026-10-01=Oct`, read off the live form. */
  it('names the month by its first day, whatever day the window starts on', () => {
    expect(monthValue('2026-10-21')).toBe('2026-10-01');
    expect(monthValue('2026-10-01')).toBe('2026-10-01');
    expect(monthValue('2026-12-31')).toBe('2026-12-01');
  });
});

describe('cabinOption', () => {
  /** Values read off the live dropdown, not invented. */
  it('maps the premium cabins onto United’s combined Business or First option', () => {
    expect(cabinOption(['J'])).toBe('2');
    expect(cabinOption(['F'])).toBe('2');
    expect(cabinOption(['W'])).toBe('1');
    expect(cabinOption(['Y'])).toBe('0');
  });

  /**
   * United's form takes one cabin and offers no "any". Asking for the best one
   * requested is the right bias for a scarcity monitor — and the alternative,
   * defaulting to economy, is precisely the silent failure this replaced.
   */
  it('asks for the best cabin when a job spans several', () => {
    expect(cabinOption(['Y', 'J'])).toBe('2');
    expect(cabinOption(['Y', 'W'])).toBe('1');
  });

  it('falls back to economy only when nothing was specified', () => {
    expect(cabinOption([])).toBe('0');
  });

  /**
   * United ships two versions of this menu — three options with a combined
   * "Business or First", and four with them split — so the same number means
   * different cabins on different pages. The label is asked for first.
   */
  it('names the cabin, since the numbering differs between United’s two menus', () => {
    expect(cabinLabel(['J'])).toBe('Business');
    expect(cabinLabel(['F'])).toBe('First');
    expect(cabinLabel(['W'])).toBe('Premium economy');
  });

  it('prefers the better cabin when a job spans several, as the value does', () => {
    expect(cabinLabel(['Y', 'J'])).toBe('Business');
    expect(cabinLabel([])).toBeUndefined();
  });
});

describe('calendar span', () => {
  /**
   * United's flexible-date search takes a month from a menu rather than a date,
   * so the month is the unit and there is no span to choose. This replaced a
   * seven-day span borrowed from American, at roughly a quarter of the page
   * loads for the same coverage.
   */
  it('sweeps a calendar month at a time', () => {
    const provider = new UnitedProvider({ session, log });
    // One window over October: one sweep, plus four itinerary fetches.
    expect(provider.estimateCalls(query)).toBe(5);
  });

  /**
   * The span option belongs to the fixed-window sweep United no longer uses.
   * Honouring it would be worse than ignoring it: detection derives coverage
   * from these windows, so a 30-day span over a 31-day month would report the
   * last day as searched while the page never priced it.
   */
  it('ignores a span, having no fixed-width window to apply it to', () => {
    const provider = new UnitedProvider({ session, log, calendarSpanDays: 30 });
    expect(provider.estimateCalls(query)).toBe(5);
  });

  it('does not bill for a query that excludes United', () => {
    const provider = new UnitedProvider({ session, log });
    expect(provider.estimateCalls({ ...query, programs: ['american'] })).toBe(0);
  });
});

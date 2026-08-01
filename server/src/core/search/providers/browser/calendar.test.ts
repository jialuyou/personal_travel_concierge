import { describe, expect, it } from 'vitest';
import type { Cabin } from '../../model.js';
import { readCalendarEntries, toCalendarDays, toMiles } from './calendar.js';

const business = (hint: string | undefined): Cabin | undefined =>
  hint?.toLowerCase().includes('business') === true ? 'J' : undefined;

const route = { origin: 'SFO', destination: 'PEK', assumedCabin: 'J' as Cabin, toCabin: business };

describe('toMiles', () => {
  it('reads plain numbers', () => {
    expect(toMiles(110_000)).toBe(110_000);
  });

  it('expands the abbreviated form the strips render', () => {
    expect(toMiles('110k')).toBe(110_000);
    expect(toMiles('451.5K')).toBe(451_500);
    expect(toMiles('1,102k')).toBe(1_102_000);
  });

  it('rejects prices that are not prices', () => {
    expect(toMiles(0)).toBeUndefined();
    expect(toMiles('sold out')).toBeUndefined();
    expect(toMiles(null)).toBeUndefined();
  });
});

describe('readCalendarEntries', () => {
  it('finds a strip regardless of where it is nested', () => {
    const payload = {
      data: { Trips: [{ Calendar: { Days: [{ Date: '2026-10-18', Miles: 80_000 }, { Date: '2026-10-19', Miles: 75_000 }] } }] },
    };
    expect(readCalendarEntries(payload).map((entry) => entry.date)).toEqual([
      '2026-10-18',
      '2026-10-19',
    ]);
  });

  it('ignores a lone dated object, which is more likely a coincidence than a strip', () => {
    expect(readCalendarEntries({ items: [{ date: '2026-10-18', price: 80_000 }] })).toEqual([]);
  });

  // One strip per cabin is ordinary, so every strip contributes and the caller
  // reconciles the overlap.
  it('collects every strip rather than choosing between them', () => {
    const payload = {
      economy: [
        { date: '2026-10-18', miles: 40_000, cabin: 'Economy' },
        { date: '2026-10-19', miles: 41_000, cabin: 'Economy' },
      ],
      business: [
        { date: '2026-10-18', miles: 80_000, cabin: 'Business' },
        { date: '2026-10-19', miles: 81_000, cabin: 'Business' },
      ],
    };
    expect(readCalendarEntries(payload)).toHaveLength(4);
  });
});

describe('toCalendarDays', () => {
  // American shows about a week either side of the date searched, where United
  // shows a month. Both arrive here as the same shape.
  const week = [
    { Date: '2026-10-18', Miles: 82_000, Taxes: 5.6 },
    { Date: '2026-10-19', Miles: 81_600, Taxes: 5.6 },
    { Date: '2026-10-20', Miles: 81_600, Taxes: 5.6 },
    { Date: '2026-10-21', Miles: 81_600, Taxes: 5.6, IsLowest: true },
    { Date: '2026-10-22', Miles: 92_000, Taxes: 5.6 },
    { Date: '2026-10-23', Miles: 103_100, Taxes: 5.6 },
  ];

  it('reads a week-long strip into days, in date order', () => {
    const days = toCalendarDays({ strip: week }, route);
    expect(days).toHaveLength(6);
    expect(days[0]?.date).toBe('2026-10-18');
    expect(days[0]?.mileageCost).toBe(82_000);
    expect(days[0]?.taxesCents).toBe(560);
    expect(days[0]?.origin).toBe('SFO');
  });

  it('carries the airline’s own lowest-price flag through', () => {
    const days = toCalendarDays({ strip: week }, route);
    expect(days.filter((day) => day.flaggedLowest === true).map((day) => day.date)).toEqual([
      '2026-10-21',
    ]);
  });

  it('attributes prices to the cabin the page was filtered to when the payload is silent', () => {
    expect(toCalendarDays({ strip: week }, route).every((day) => day.cabin === 'J')).toBe(true);
  });

  it('prefers the payload’s own cabin over the assumption', () => {
    const days = toCalendarDays(
      {
        strip: [
          { date: '2026-10-18', miles: 40_000, cabin: 'Business' },
          { date: '2026-10-19', miles: 41_000, cabin: 'Business' },
        ],
      },
      { ...route, assumedCabin: 'Y' },
    );
    expect(days.every((day) => day.cabin === 'J')).toBe(true);
  });

  it('drops dates outside the window actually asked for', () => {
    const days = toCalendarDays({ strip: week }, {
      ...route,
      startDate: '2026-10-20',
      endDate: '2026-10-22',
    });
    expect(days.map((day) => day.date)).toEqual(['2026-10-20', '2026-10-21', '2026-10-22']);
  });

  it('keeps the cheapest when a date appears in more than one strip', () => {
    const days = toCalendarDays(
      {
        a: [
          { date: '2026-10-18', miles: 90_000, taxes: 12 },
          { date: '2026-10-19', miles: 91_000, taxes: 12 },
        ],
        b: [
          { date: '2026-10-18', miles: 70_000, taxes: 5 },
          { date: '2026-10-19', miles: 95_000, taxes: 5 },
        ],
      },
      route,
    );
    const first = days.find((day) => day.date === '2026-10-18');
    expect(first?.mileageCost).toBe(70_000);
    expect(first?.taxesCents).toBe(500);
  });

  it('filters to the requested cabins', () => {
    const days = toCalendarDays({ strip: week }, { ...route, cabins: ['F'] });
    expect(days).toEqual([]);
  });

  it('returns nothing rather than throwing on a payload it does not recognise', () => {
    expect(toCalendarDays({ error: 'session expired' }, route)).toEqual([]);
    expect(toCalendarDays(null, route)).toEqual([]);
  });
});

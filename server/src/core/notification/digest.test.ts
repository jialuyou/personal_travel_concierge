import { describe, expect, it } from 'vitest';
import type { ChangeDetailRow } from '../detection/store.js';
import { composeDigest, subjectFor } from './digest.js';

function change(overrides: Partial<ChangeDetailRow> = {}): ChangeDetailRow {
  return {
    id: 'change-1',
    kind: 'new',
    previousMileage: null,
    newMileage: 80_000,
    newSeats: 2,
    detectedAt: new Date('2026-08-01T12:00:00Z'),
    provider: 'united',
    program: 'united',
    origin: 'SFO',
    destination: 'HND',
    flightDate: '2026-10-15',
    cabin: 'J',
    mileageCost: 80_000,
    taxesCents: 560,
    remainingSeats: 2,
    direct: true,
    airlines: ['NH'],
    legs: null,
    fidelity: 'itinerary',
    fareLabel: null,
    ...overrides,
  };
}

describe('subjectFor', () => {
  it('leads with the cheapest find', () => {
    const subject = subjectFor([change({ mileageCost: 90_000 }), change({ mileageCost: 60_000 })]);
    expect(subject).toContain('60,000 miles');
    expect(subject).toContain('+1 more');
  });

  it('says nothing about extras when there is only one', () => {
    expect(subjectFor([change()])).not.toContain('more');
  });
});

describe('composeDigest', () => {
  it('states the facts of a find', () => {
    const { body } = composeDigest([change()], { jobName: 'Tokyo business' });
    expect(body).toContain('SFO → HND');
    // The weekday is there because it changes which flight you would choose.
    expect(body).toContain('Thu');
    expect(body).toContain('15 Oct 2026');
    expect(body).toContain('80,000 miles');
    expect(body).toContain('$5.60');
    expect(body).toContain('2 seats');
    expect(body).toContain('nonstop');
    expect(body).toContain('Tokyo business');
  });

  it('shows how far a price fell', () => {
    const { body } = composeDigest(
      [change({ kind: 'cheaper', previousMileage: 100_000, newMileage: 70_000, mileageCost: 70_000 })],
      { jobName: 'Tokyo business' },
    );
    expect(body).toContain('was 100,000 miles');
    expect(body).toContain('down 30,000 miles');
  });

  // The change row records the price when it was detected; the offer keeps the
  // latest. A later run can move them apart, and the email must still add up.
  it('measures the drop against the price it prints', () => {
    const { body } = composeDigest(
      [change({ kind: 'cheaper', previousMileage: 100_000, newMileage: 70_000, mileageCost: 90_000 })],
      { jobName: 'Tokyo business' },
    );
    expect(body).toContain('90,000 miles');
    expect(body).toContain('down 10,000 miles');
  });

  // The honesty requirement: a calendar sweep never checked seats or carriers,
  // so printing the defaults would state as fact something nobody observed.
  it('does not claim seats or routing it never checked', () => {
    const { body } = composeDigest([change({ fidelity: 'calendar', remainingSeats: 0 })], {
      jobName: 'Tokyo business',
    });
    expect(body).toContain('seats and routing not yet checked');
    expect(body).not.toContain('0 seats');
    expect(body).not.toContain('nonstop');
  });

  it('puts the cheapest find first', () => {
    const { body } = composeDigest(
      [change({ mileageCost: 120_000 }), change({ mileageCost: 60_000 })],
      { jobName: 'Tokyo business' },
    );
    expect(body.indexOf('60,000')).toBeLessThan(body.indexOf('120,000'));
  });

  it('carries a written opening when there is one', () => {
    const { body } = composeDigest([change()], {
      jobName: 'Tokyo business',
      intro: 'Saver space to Tokyo rarely opens this far out.',
    });
    expect(body.startsWith('Saver space to Tokyo rarely opens this far out.')).toBe(true);
  });

  it('reads the same without one', () => {
    const { body } = composeDigest([change()], { jobName: 'Tokyo business', intro: '  ' });
    expect(body.startsWith('1 award worth a look')).toBe(true);
  });

  it('gathers several finds into one message', () => {
    const message = composeDigest(
      [change({ id: 'a' }), change({ id: 'b', flightDate: '2026-10-16' })],
      { jobName: 'Tokyo business' },
    );
    expect(message.body).toContain('2 awards worth a look');
    expect(message.body).toContain('15 Oct 2026');
    expect(message.body).toContain('16 Oct 2026');
  });
});

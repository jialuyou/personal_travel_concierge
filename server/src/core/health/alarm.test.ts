import { describe, expect, it } from 'vitest';
import {
  composeAlarm,
  composeAllClear,
  signatureOf,
  summarise,
  worthRaising,
  type Trouble,
} from './alarm.js';

const NOW = new Date('2026-08-03T20:00:00Z');

function trouble(overrides: Partial<Trouble> = {}): Trouble {
  return {
    source: 'cash-watch',
    subjectId: 'watch-1',
    label: 'SFO to Beijing, non-stop, premium economy under $1,450',
    problems: ['could not read fares for 2026-10-01: Timeout 45000ms exceeded'],
    fatal: false,
    ...overrides,
  };
}

describe('signatureOf', () => {
  it('treats the same fault on different dates as one fault', () => {
    const october = trouble({ problems: ['could not read fares for 2026-10-01: Timeout 45000ms'] });
    const november = trouble({ problems: ['could not read fares for 2026-11-22: Timeout 30000ms'] });
    expect(signatureOf(october)).toBe(signatureOf(november));
  });

  it('separates genuinely different faults', () => {
    const timeout = trouble({ problems: ['could not read fares for 2026-10-01: Timeout'] });
    const signedOut = trouble({ problems: ['united: sign-in failed, no account on the page'] });
    expect(signatureOf(timeout)).not.toBe(signatureOf(signedOut));
  });

  it('separates one broken watch from another', () => {
    expect(signatureOf(trouble())).not.toBe(signatureOf(trouble({ subjectId: 'watch-2' })));
  });

  it('counts a total failure as different in kind from a partial one', () => {
    expect(signatureOf(trouble())).not.toBe(signatureOf(trouble({ fatal: true })));
  });

  it('ignores the order problems happened to arrive in', () => {
    const one = trouble({ problems: ['alpha failed', 'beta failed'] });
    const other = trouble({ problems: ['beta failed', 'alpha failed'] });
    expect(signatureOf(one)).toBe(signatureOf(other));
  });
});

describe('worthRaising', () => {
  it('says nothing about a healthy run', () => {
    expect(worthRaising(trouble({ problems: [] }), undefined, { now: NOW })).toBe(false);
  });

  it('raises a fault nobody has heard about', () => {
    expect(worthRaising(trouble(), undefined, { now: NOW })).toBe(true);
  });

  it('stays quiet when the same fault repeats an hour later', () => {
    const last = {
      signature: signatureOf(trouble()),
      notifiedAt: new Date('2026-08-03T19:00:00Z'),
    };
    expect(worthRaising(trouble(), last, { now: NOW })).toBe(false);
  });

  it('stays quiet when the same fault spreads to more dates', () => {
    const last = {
      signature: signatureOf(trouble()),
      notifiedAt: new Date('2026-08-03T19:00:00Z'),
    };
    const wider = trouble({
      problems: [
        'could not read fares for 2026-10-01: Timeout 45000ms exceeded',
        'could not read fares for 2026-10-02: Timeout 45000ms exceeded',
      ],
    });
    expect(worthRaising(wider, last, { now: NOW })).toBe(false);
  });

  it('speaks up when a partial failure becomes total', () => {
    const last = {
      signature: signatureOf(trouble()),
      notifiedAt: new Date('2026-08-03T19:00:00Z'),
    };
    expect(worthRaising(trouble({ fatal: true }), last, { now: NOW })).toBe(true);
  });

  it('speaks up when a different fault appears', () => {
    const last = {
      signature: signatureOf(trouble()),
      notifiedAt: new Date('2026-08-03T19:00:00Z'),
    };
    const other = trouble({ problems: ['united: sign-in failed'] });
    expect(worthRaising(other, last, { now: NOW })).toBe(true);
  });

  it('repeats itself once the fault has been ignored for long enough', () => {
    const last = {
      signature: signatureOf(trouble()),
      notifiedAt: new Date('2026-08-03T07:00:00Z'),
    };
    expect(worthRaising(trouble(), last, { now: NOW })).toBe(true);
  });

  it('honours a shorter repeat window when one is set', () => {
    const last = {
      signature: signatureOf(trouble()),
      notifiedAt: new Date('2026-08-03T19:00:00Z'),
    };
    expect(worthRaising(trouble(), last, { now: NOW, repeatAfterMs: 30 * 60 * 1000 })).toBe(true);
  });
});

describe('summarise', () => {
  it('collapses near-identical problems and counts them', () => {
    const groups = summarise([
      'could not read fares for 2026-10-01: Timeout',
      'could not read fares for 2026-10-02: Timeout',
      'united: sign-in failed',
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.count).toBe(2);
    expect(groups[0]?.example).toContain('2026-10-01');
    expect(groups[1]?.count).toBe(1);
  });
});

describe('composeAlarm', () => {
  it('puts the lost coverage in the subject, where it is read', () => {
    const message = composeAlarm(trouble({ attempted: 14, failed: 7 }));
    expect(message.subject).toBe(
      'Monitor degraded: SFO to Beijing, non-stop, premium economy under $1,450 — 7 of 14 dates failed',
    );
  });

  it('distinguishes a monitor that never got an answer', () => {
    const message = composeAlarm(trouble({ fatal: true }));
    expect(message.subject).toContain('Monitor down');
    expect(message.body).toContain('did not complete');
  });

  it('says a partial failure leaves dates unknown rather than empty', () => {
    const message = composeAlarm(trouble({ attempted: 14, failed: 7 }));
    expect(message.body).toContain('unknown for this run rather than empty');
  });

  it('reports repeated problems once, with a count', () => {
    const message = composeAlarm(
      trouble({
        problems: [
          'could not read fares for 2026-10-01: Timeout',
          'could not read fares for 2026-10-02: Timeout',
        ],
      }),
    );
    expect(message.body).toContain('(×2)');
  });

  it('points at the snapshot rather than at the error text', () => {
    expect(composeAlarm(trouble()).body).toContain('united-snapshots');
  });
});

describe('composeAllClear', () => {
  it('says when it broke, so the gap in coverage is knowable', () => {
    const message = composeAllClear(trouble(), new Date('2026-08-02T15:30:00Z'));
    expect(message.subject).toContain('Monitor recovered');
    expect(message.body).toContain('2026-08-02 15:30');
  });
});

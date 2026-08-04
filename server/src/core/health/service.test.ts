import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { createDatabase } from '../../db/client.js';
import { runMigrations } from '../../db/migrate.js';
import { createLogger } from '../../logger.js';
import { healthAlarms, notificationChannels, users } from '../../db/schema.js';
import { InProcessEventBus, type EventStore } from '../events/bus.js';
import type { NotificationChannel, NotificationMessage } from '../notification/channel.js';
import { HealthService } from './service.js';
import type { Trouble } from './alarm.js';

class CapturingChannel implements NotificationChannel {
  readonly type = 'email';
  readonly sent: NotificationMessage[] = [];
  failNext = false;

  send(message: NotificationMessage): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      return Promise.reject(new Error('simulated outage'));
    }
    this.sent.push(message);
    return Promise.resolve();
  }
}

/** The bus is not what is under test here; its durability is tested elsewhere. */
const forgetfulStore: EventStore = {
  append: () => Promise.resolve(),
  markProcessed: () => Promise.resolve(),
};

function trouble(overrides: Partial<Trouble> = {}): Trouble {
  return {
    source: 'cash-watch',
    subjectId: '11111111-1111-4111-8111-111111111111',
    label: 'SFO to Beijing',
    problems: ['could not read fares for 2026-10-01: Timeout 45000ms exceeded'],
    fatal: false,
    ...overrides,
  };
}

const connectionString = process.env.TEST_DATABASE_URL;

describe.skipIf(connectionString === undefined)('monitor health, end to end', () => {
  const handle = createDatabase(connectionString ?? '');
  const log = createLogger('silent', false);
  const channel = new CapturingChannel();
  const bus = new InProcessEventBus({ store: forgetfulStore });

  let now = new Date('2026-08-03T20:00:00Z');
  const service = new HealthService({
    db: handle.db,
    bus,
    channels: [channel],
    log,
    now: () => now,
  });

  let userId: string;

  afterAll(async () => {
    await handle.close();
  });

  beforeEach(async () => {
    await runMigrations(handle.db);
    await handle.db.execute(sql`truncate table users cascade`);

    channel.sent.length = 0;
    channel.failNext = false;
    now = new Date('2026-08-03T20:00:00Z');

    const [owner] = await handle.db
      .insert(users)
      .values({ email: 'owner@example.com' })
      .returning({ id: users.id });
    userId = owner?.id ?? '';

    await handle.db
      .insert(notificationChannels)
      .values({ userId, type: 'email', config: {}, enabled: true });
  });

  it('emails the first time a monitor fails', async () => {
    await service.report(userId, trouble({ attempted: 14, failed: 7 }));

    expect(channel.sent).toHaveLength(1);
    expect(channel.sent[0]?.subject).toContain('7 of 14 dates failed');
  });

  it('says nothing at all about a healthy run', async () => {
    await service.report(userId, trouble({ problems: [] }));

    expect(channel.sent).toHaveLength(0);
    const rows = await handle.db.select().from(healthAlarms);
    expect(rows).toHaveLength(0);
  });

  it('does not email again about the same fault an hour later', async () => {
    await service.report(userId, trouble());
    now = new Date('2026-08-03T22:00:00Z');
    await service.report(userId, trouble());

    expect(channel.sent).toHaveLength(1);
  });

  it('emails again when the fault changes shape', async () => {
    await service.report(userId, trouble());
    now = new Date('2026-08-03T22:00:00Z');
    await service.report(userId, trouble({ problems: ['united: sign-in failed'] }));

    expect(channel.sent).toHaveLength(2);
  });

  it('emails again when a partial failure becomes total', async () => {
    await service.report(userId, trouble());
    now = new Date('2026-08-03T22:00:00Z');
    await service.report(userId, trouble({ fatal: true }));

    expect(channel.sent).toHaveLength(2);
    expect(channel.sent[1]?.subject).toContain('Monitor down');
  });

  it('repeats itself once the fault has been left alone long enough', async () => {
    await service.report(userId, trouble());
    now = new Date('2026-08-04T09:00:00Z');
    await service.report(userId, trouble());

    expect(channel.sent).toHaveLength(2);
  });

  it('sends an all-clear when the monitor recovers, and forgets the fault', async () => {
    await service.report(userId, trouble());
    now = new Date('2026-08-03T22:00:00Z');
    await service.report(userId, trouble({ problems: [] }));

    expect(channel.sent).toHaveLength(2);
    expect(channel.sent[1]?.subject).toContain('Monitor recovered');
    // Dated from the first failure, not the run that noticed the recovery.
    expect(channel.sent[1]?.body).toContain('2026-08-03 20:00');

    const rows = await handle.db.select().from(healthAlarms);
    expect(rows).toHaveLength(0);
  });

  it('stays quiet about a recovery nobody was told to worry about', async () => {
    channel.failNext = true;
    await service.report(userId, trouble());
    expect(channel.sent).toHaveLength(0);

    now = new Date('2026-08-03T22:00:00Z');
    await service.report(userId, trouble({ problems: [] }));
    expect(channel.sent).toHaveLength(0);
  });

  it('retries an alarm whose email bounced rather than going quiet', async () => {
    channel.failNext = true;
    await service.report(userId, trouble());
    expect(channel.sent).toHaveLength(0);

    now = new Date('2026-08-03T22:00:00Z');
    await service.report(userId, trouble());
    expect(channel.sent).toHaveLength(1);
  });

  it('retries an escalation that bounced, rather than resting on the delivered one', async () => {
    // The trap: the first fault was mailed successfully, so a naive dedup reads
    // its timestamp as "recently told" and puts the *undelivered* escalation
    // into a twelve-hour quiet period — the one message nobody received.
    await service.report(userId, trouble());
    expect(channel.sent).toHaveLength(1);

    now = new Date('2026-08-03T22:00:00Z');
    channel.failNext = true;
    await service.report(userId, trouble({ fatal: true }));
    expect(channel.sent).toHaveLength(1);

    now = new Date('2026-08-04T00:00:00Z');
    await service.report(userId, trouble({ fatal: true }));
    expect(channel.sent).toHaveLength(2);
    expect(channel.sent[1]?.subject).toContain('Monitor down');
  });

  it('retries an all-clear that bounced, rather than forgetting it recovered', async () => {
    await service.report(userId, trouble());
    expect(channel.sent).toHaveLength(1);

    now = new Date('2026-08-03T22:00:00Z');
    channel.failNext = true;
    await service.report(userId, trouble({ problems: [] }));
    expect(channel.sent).toHaveLength(1);
    expect(await handle.db.select().from(healthAlarms)).toHaveLength(1);

    now = new Date('2026-08-04T00:00:00Z');
    await service.report(userId, trouble({ problems: [] }));
    expect(channel.sent).toHaveLength(2);
    expect(channel.sent[1]?.subject).toContain('Monitor recovered');
    expect(await handle.db.select().from(healthAlarms)).toHaveLength(0);
  });

  it('keeps one broken watch from silencing another', async () => {
    await service.report(userId, trouble());
    await service.report(userId, trouble({ subjectId: '22222222-2222-4222-8222-222222222222' }));

    expect(channel.sent).toHaveLength(2);
  });

  it('alarms on a published event, without being called directly', async () => {
    const stop = service.start();
    await bus.publish('monitor.health.reported', userId, {
      source: 'award-search',
      subjectId: '33333333-3333-4333-8333-333333333333',
      label: 'SFO to Beijing award space',
      problems: ['united: itinerary fetch failed'],
      fatal: false,
    });
    stop();

    expect(channel.sent).toHaveLength(1);
    expect(channel.sent[0]?.subject).toContain('SFO to Beijing award space');
  });
});

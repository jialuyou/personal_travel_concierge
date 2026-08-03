/**
 * End-to-end through the real pipeline: a saved job is expanded, searched,
 * compared against what was known, and delivered.
 *
 * The parts are unit-tested individually; what this covers is the wiring
 * between them, which is where the failures that matter actually live — a run
 * that finds awards but emails nothing, or one that emails the same award every
 * hour. Only the airline and the mail server are substituted.
 *
 * Skipped when TEST_DATABASE_URL is unset so `npm test` stays runnable without
 * Docker. `npm run test:db` starts the database and sets it.
 */

import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { createDatabase } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { createLogger } from '../logger.js';
import { InProcessEventBus } from '../core/events/bus.js';
import type { EventStore } from '../core/events/bus.js';
import { DetectionStore } from '../core/detection/store.js';
import { MemoryRepository } from '../core/memory/repository.js';
import { RunReader } from '../core/memory/runs.js';
import { seedLocalUser } from '../core/memory/seed.js';
import { ensureEmailChannel } from '../core/notification/channels.js';
import { NotificationService } from '../core/notification/service.js';
import type { NotificationChannel, NotificationMessage } from '../core/notification/channel.js';
import { NotificationDeliveryError } from '../core/notification/channel.js';
import type {
  AwardOffer,
  AwardSearchQuery,
  AwardSearchResult,
} from '../core/search/model.js';
import type { SearchProvider } from '../core/search/provider.js';
import { ProviderRegistry } from '../core/search/registry.js';
import { AwardSearchAgent } from './award-search.js';

const connectionString = process.env.TEST_DATABASE_URL;

/** An airline that returns exactly what a test tells it to. */
class StubProvider implements SearchProvider {
  readonly id = 'united';
  readonly displayName = 'Stub';
  offers: AwardOffer[] = [];
  failure: Error | null = null;
  searches = 0;

  search(_query: AwardSearchQuery): Promise<AwardSearchResult> {
    this.searches += 1;
    if (this.failure !== null) return Promise.reject(this.failure);
    return Promise.resolve({ offers: this.offers, callsUsed: 1 });
  }

  estimateCalls(): number {
    return 1;
  }
}

class CapturingChannel implements NotificationChannel {
  readonly type = 'email';
  readonly sent: NotificationMessage[] = [];
  failNext = false;

  send(message: NotificationMessage): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      return Promise.reject(new NotificationDeliveryError(this.type, 'simulated outage'));
    }
    this.sent.push(message);
    return Promise.resolve();
  }
}

function offer(overrides: Partial<AwardOffer> = {}): AwardOffer {
  return {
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
    fidelity: 'itinerary',
    ...overrides,
  };
}

describe.skipIf(connectionString === undefined)('award search, end to end', () => {
  const handle = createDatabase(connectionString ?? '');
  // Silent because one test simulates a mail outage on purpose, and its stack
  // trace in the middle of a passing run reads like a failure.
  const log = createLogger('silent', false);
  const memory = new MemoryRepository(handle.db);
  const detection = new DetectionStore(handle.db);
  const reader = new RunReader(handle.db);

  const provider = new StubProvider();
  const channel = new CapturingChannel();
  const registry = new ProviderRegistry();
  registry.register(provider);

  // Events are exercised through the real bus; only the durable log is faked,
  // since what is being tested is that publishing reaches the subscriber.
  const store: EventStore = {
    append: () => Promise.resolve(),
    markProcessed: () => Promise.resolve(),
  };
  const bus = new InProcessEventBus({ store });

  let now = new Date('2026-08-01T12:00:00Z');
  const clock = (): Date => now;

  const agent = new AwardSearchAgent({
    db: handle.db,
    bus,
    memory,
    detection,
    providers: registry,
    log,
    now: clock,
  });

  const notifications = new NotificationService({
    db: handle.db,
    bus,
    detection,
    channels: [channel],
    log,
    now: clock,
  });
  const stop = notifications.start();

  let userId: string;
  let jobId: string;

  afterAll(async () => {
    stop();
    await handle.close();
  });

  beforeEach(async () => {
    await runMigrations(handle.db);
    await handle.db.execute(sql`truncate table users, offers cascade`);

    now = new Date('2026-08-01T12:00:00Z');
    provider.offers = [];
    provider.failure = null;
    provider.searches = 0;
    channel.sent.length = 0;
    channel.failNext = false;

    userId = (await seedLocalUser(memory)).id;
    await ensureEmailChannel(handle.db, userId, 'traveller@example.com');
    jobId = (
      await memory.createSearchJob(userId, {
        name: 'Tokyo business',
        originAirports: ['SFO'],
        destinationAirports: ['HND'],
        cabins: ['J'],
        dateWindows: [{ kind: 'range', start: '2026-10-01', end: '2026-10-31' }],
      })
    ).id;
  });

  it('finds an award, records it, and emails it', async () => {
    provider.offers = [offer()];

    const outcome = await agent.run(userId, jobId);

    expect(outcome.offersSeen).toBe(1);
    expect(outcome.changesDetected).toBe(1);
    expect(outcome.surfaced).toBe(1);
    expect(channel.sent).toHaveLength(1);
    expect(channel.sent[0]?.subject).toContain('SFO–HND');
    expect(channel.sent[0]?.body).toContain('80,000 miles');

    const run = await reader.get(userId, outcome.runId);
    expect(run?.status).toBe('succeeded');
    expect(run?.notificationsSent).toBe(1);
  });

  // The property that makes hourly monitoring bearable.
  it('says nothing the second time it sees the same award', async () => {
    provider.offers = [offer()];
    await agent.run(userId, jobId);
    channel.sent.length = 0;

    now = new Date('2026-08-01T13:00:00Z');
    const second = await agent.run(userId, jobId);

    expect(second.offersSeen).toBe(1);
    expect(second.changesDetected).toBe(0);
    expect(channel.sent).toHaveLength(0);
  });

  it('emails again when the price drops', async () => {
    provider.offers = [offer()];
    await agent.run(userId, jobId);
    channel.sent.length = 0;

    // Past the default 24-hour cooldown, so the quiet period is not what is
    // being measured here.
    now = new Date('2026-08-03T12:00:00Z');
    provider.offers = [offer({ mileageCost: 60_000 })];
    const second = await agent.run(userId, jobId);

    expect(second.surfaced).toBe(1);
    expect(channel.sent[0]?.body).toContain('was 80,000 miles');
  });

  it('holds its tongue while the same offer is inside its cooldown', async () => {
    provider.offers = [offer()];
    await agent.run(userId, jobId);
    channel.sent.length = 0;

    // A price move an hour later is real, but the offer was just reported.
    now = new Date('2026-08-01T13:00:00Z');
    provider.offers = [offer({ mileageCost: 60_000 })];
    const second = await agent.run(userId, jobId);

    expect(second.changesDetected).toBe(1);
    expect(second.surfaced).toBe(0);
    expect(channel.sent).toHaveLength(0);
  });

  it('gathers a run into one email rather than one each', async () => {
    provider.offers = [
      offer({ flightDate: '2026-10-15' }),
      offer({ flightDate: '2026-10-16', mileageCost: 75_000 }),
      offer({ flightDate: '2026-10-17', mileageCost: 90_000 }),
    ];

    const outcome = await agent.run(userId, jobId);

    expect(outcome.surfaced).toBe(3);
    expect(channel.sent).toHaveLength(1);
    // Cheapest leads, and the subject says how much else is in there.
    expect(channel.sent[0]?.subject).toContain('75,000 miles');
    expect(channel.sent[0]?.subject).toContain('+2 more');
  });

  describe('reporting filters', () => {
    it('keeps quiet about a connection when only non-stops were asked for', async () => {
      await memory.updateSearchJob(userId, jobId, { directOnly: true });
      provider.offers = [offer({ direct: false })];

      const outcome = await agent.run(userId, jobId);

      // Recorded either way: a connection seen today is what makes a price drop
      // on it visible tomorrow, whether or not anyone is emailed about it.
      expect(outcome.offersSeen).toBe(1);
      expect(outcome.changesDetected).toBe(1);
      expect(outcome.surfaced).toBe(0);
      expect(channel.sent).toHaveLength(0);
    });

    it('still emails the non-stop alongside it', async () => {
      await memory.updateSearchJob(userId, jobId, { directOnly: true });
      provider.offers = [
        offer({ direct: false, flightDate: '2026-10-15' }),
        offer({ direct: true, flightDate: '2026-10-16' }),
      ];

      const outcome = await agent.run(userId, jobId);

      expect(outcome.changesDetected).toBe(2);
      expect(outcome.surfaced).toBe(1);
    });

    it('keeps quiet about standard pricing when only saver fares were asked for', async () => {
      await memory.updateSearchJob(userId, jobId, { saverOnly: true });
      provider.offers = [
        offer({ fareLabel: 'Everyday Award', flightDate: '2026-10-15' }),
        offer({ fareLabel: 'Saver Award', flightDate: '2026-10-16' }),
      ];

      const outcome = await agent.run(userId, jobId);

      expect(outcome.surfaced).toBe(1);
    });

    /**
     * The failure this guard exists for. Without it the run below is
     * indistinguishable from a route with no award space at all, and the
     * fare-label parsing it depends on has never been checked against a real
     * United payload.
     */
    it('reports a saver filter that no offer could satisfy, rather than looking calm', async () => {
      await memory.updateSearchJob(userId, jobId, { saverOnly: true });
      // The fixture carries no fare label, which is what a provider whose
      // parser missed the field produces.
      provider.offers = [offer()];

      const outcome = await agent.run(userId, jobId);

      expect(outcome.surfaced).toBe(0);
      expect(outcome.problems.join(' ')).toMatch(/saver-only/);
    });

    it('says nothing about labels when the saver filter is off', async () => {
      provider.offers = [offer()];

      const outcome = await agent.run(userId, jobId);

      expect(outcome.surfaced).toBe(1);
      expect(outcome.problems).toEqual([]);
    });
  });

  it('records a withdrawal without emailing about it', async () => {
    provider.offers = [offer()];
    await agent.run(userId, jobId);
    channel.sent.length = 0;

    now = new Date('2026-08-03T12:00:00Z');
    provider.offers = [];
    const second = await agent.run(userId, jobId);

    expect(second.changesDetected).toBe(1);
    expect(second.surfaced).toBe(0);
    expect(channel.sent).toHaveLength(0);
  });

  // A failed send must not consume the cooldown, or the find is lost for a day.
  it('retries a find whose email failed to go out', async () => {
    provider.offers = [offer()];
    channel.failNext = true;
    await agent.run(userId, jobId);
    expect(channel.sent).toHaveLength(0);

    now = new Date('2026-08-01T13:00:00Z');
    provider.offers = [offer({ mileageCost: 60_000 })];
    await agent.run(userId, jobId);

    expect(channel.sent).toHaveLength(1);
  });

  /**
   * The failure mode this guards against is silence: a blocked scrape looks
   * exactly like a quiet market unless the run says which one happened.
   */
  it('records a failure rather than an empty success when it could not look', async () => {
    provider.failure = new Error('bot challenge');
    const outcome = await agent.run(userId, jobId);

    expect(outcome.problems.join(' ')).toContain('bot challenge');
    expect(outcome.offersSeen).toBe(0);
    expect(channel.sent).toHaveLength(0);

    const run = await reader.get(userId, outcome.runId);
    expect(run?.status).toBe('failed');
    expect(run?.problems.join(' ')).toContain('bot challenge');
  });

  it('calls a run that searched and found nothing a success', async () => {
    provider.offers = [];
    const outcome = await agent.run(userId, jobId);

    const run = await reader.get(userId, outcome.runId);
    expect(run?.status).toBe('succeeded');
    expect(run?.problems).toEqual([]);
  });

  it('exposes what it found over the read model', async () => {
    provider.offers = [offer()];
    await agent.run(userId, jobId);

    const findings = await reader.recentFindings(userId);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.origin).toBe('SFO');
    expect(findings[0]?.mileageCost).toBe(80_000);

    const sent = await reader.recentNotifications(userId);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.summaryModel).toBeNull();
  });
});

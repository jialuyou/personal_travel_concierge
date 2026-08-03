import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { createDatabase } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { createLogger } from '../logger.js';
import { cashWatches, users } from '../db/schema.js';
import { ProviderRegistry } from '../core/search/registry.js';
import type { SearchProvider } from '../core/search/provider.js';
import type {
  AwardSearchQuery,
  AwardSearchResult,
  CashFareQuery,
  CashItinerary,
} from '../core/search/model.js';
import type { NotificationChannel, NotificationMessage } from '../core/notification/channel.js';
import { CashStore } from '../core/cash/store.js';
import { CashWatchAgent } from './cash-watch.js';

class StubProvider implements SearchProvider {
  readonly id = 'united';
  readonly displayName = 'Stub';
  /** Keyed by date, so a sweep can be given a different answer per day. */
  byDate = new Map<string, CashItinerary[]>();
  failOn = new Set<string>();
  asked: string[] = [];

  search(_query: AwardSearchQuery): Promise<AwardSearchResult> {
    return Promise.resolve({ offers: [], callsUsed: 0, problems: [] });
  }

  estimateCalls(): number {
    return 0;
  }

  cashItineraries(query: CashFareQuery): Promise<CashItinerary[]> {
    this.asked.push(query.date);
    if (this.failOn.has(query.date)) {
      return Promise.reject(new Error('results never rendered'));
    }
    return Promise.resolve(this.byDate.get(query.date) ?? []);
  }
}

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

function itinerary(overrides: Partial<CashItinerary> = {}): CashItinerary {
  return {
    origin: 'SFO',
    destination: 'PEK',
    departAt: '10:35',
    arriveAt: '14:20',
    stops: 0,
    connections: [],
    prices: [
      { cabin: 'Y', fareName: 'United Economy', priceCents: 76_900 },
      { cabin: 'W', fareName: 'United Premium Plus', priceCents: 132_000 },
    ],
    ...overrides,
  };
}

const connectionString = process.env.TEST_DATABASE_URL;

describe.skipIf(connectionString === undefined)('cash watch, end to end', () => {
  const handle = createDatabase(connectionString ?? '');
  // Silent because one test simulates a mail outage on purpose, and its stack
  // trace in the middle of a passing run reads like a failure.
  const log = createLogger('silent', false);
  const store = new CashStore(handle.db);

  const provider = new StubProvider();
  const channel = new CapturingChannel();
  const registry = new ProviderRegistry();
  registry.register(provider);

  const agent = new CashWatchAgent({
    store,
    providers: registry,
    channel,
    log,
    delayMs: 0,
    now: () => new Date('2026-08-03T12:00:00Z'),
  });

  let userId: string;
  let watchId: string;

  afterAll(async () => {
    await handle.close();
  });

  beforeEach(async () => {
    await runMigrations(handle.db);
    await handle.db.execute(sql`truncate table users cascade`);

    provider.byDate.clear();
    provider.failOn.clear();
    provider.asked.length = 0;
    channel.sent.length = 0;
    channel.failNext = false;

    const [owner] = await handle.db
      .insert(users)
      .values({ email: 'owner@example.com' })
      .returning({ id: users.id });
    userId = owner?.id ?? '';

    const [watch] = await handle.db
      .insert(cashWatches)
      .values({
        userId,
        name: 'SFO to Beijing',
        origin: 'SFO',
        destination: 'PEK',
        maxStops: 0,
        dateWindows: [{ kind: 'range', start: '2026-10-01', end: '2026-10-02' }],
        limits: { W: 145_000, J: 200_000 },
        schedule: '0 9 * * *',
      })
      .returning({ id: cashWatches.id });
    watchId = watch?.id ?? '';
  });

  it('opens every date in the window once', async () => {
    const outcome = await agent.run(userId, watchId);

    expect(provider.asked).toEqual(['2026-10-01', '2026-10-02']);
    expect(outcome.datesSwept).toBe(2);
  });

  it('emails a premium economy fare under the ceiling', async () => {
    provider.byDate.set('2026-10-01', [itinerary()]);

    const outcome = await agent.run(userId, watchId);

    expect(outcome.qualifying).toBe(1);
    expect(outcome.emailed).toBe(1);
    expect(channel.sent).toHaveLength(1);
    expect(channel.sent[0]?.subject).toContain('$1,320');
    expect(channel.sent[0]?.body).toContain('premium economy');
  });

  it('says nothing about a fare over the ceiling', async () => {
    provider.byDate.set('2026-10-01', [
      itinerary({ prices: [{ cabin: 'W', fareName: 'United Premium Plus', priceCents: 150_000 }] }),
    ]);

    const outcome = await agent.run(userId, watchId);

    expect(outcome.qualifying).toBe(0);
    expect(channel.sent).toHaveLength(0);
  });

  it('says nothing about a connection when the route is non-stop only', async () => {
    provider.byDate.set('2026-10-01', [itinerary({ stops: 1, connections: ['NRT'] })]);

    await agent.run(userId, watchId);

    expect(channel.sent).toHaveLength(0);
  });

  /** The rarer prize, and free to watch since one load prices every cabin. */
  it('emails a business fare within its own, larger ceiling', async () => {
    provider.byDate.set('2026-10-01', [
      itinerary({ prices: [{ cabin: 'J', fareName: 'United Polaris', priceCents: 198_000 }] }),
    ]);

    await agent.run(userId, watchId);

    expect(channel.sent[0]?.body).toContain('business');
  });

  describe('not telling the same thing twice', () => {
    it('stays quiet on the second sweep when nothing changed', async () => {
      provider.byDate.set('2026-10-01', [itinerary()]);
      await agent.run(userId, watchId);

      const second = await agent.run(userId, watchId);

      expect(second.qualifying).toBe(1);
      expect(second.emailed).toBe(0);
      expect(channel.sent).toHaveLength(1);
    });

    it('speaks up again when the same flights get cheaper', async () => {
      provider.byDate.set('2026-10-01', [itinerary()]);
      await agent.run(userId, watchId);

      provider.byDate.set('2026-10-01', [
        itinerary({
          prices: [{ cabin: 'W', fareName: 'United Premium Plus', priceCents: 119_900 }],
        }),
      ]);
      await agent.run(userId, watchId);

      expect(channel.sent).toHaveLength(2);
      expect(channel.sent[1]?.body).toContain('was $1,320');
    });

    it('stays quiet when it rises but stays within the ceiling', async () => {
      provider.byDate.set('2026-10-01', [itinerary()]);
      await agent.run(userId, watchId);

      provider.byDate.set('2026-10-01', [
        itinerary({
          prices: [{ cabin: 'W', fareName: 'United Premium Plus', priceCents: 141_000 }],
        }),
      ]);
      await agent.run(userId, watchId);

      expect(channel.sent).toHaveLength(1);
    });

    /**
     * Different flights at the same price on the same day are two pieces of
     * news, not one, and a person choosing between them needs both.
     */
    it('treats a different departure as its own fare', async () => {
      provider.byDate.set('2026-10-01', [itinerary()]);
      await agent.run(userId, watchId);

      provider.byDate.set('2026-10-01', [itinerary(), itinerary({ departAt: '19:40' })]);
      await agent.run(userId, watchId);

      expect(channel.sent).toHaveLength(2);
    });
  });

  /**
   * A fare nobody heard about must stay unreported, or the retry is silently
   * cancelled by the record of an email that never arrived.
   */
  it('tries again after a failed send rather than marking it told', async () => {
    provider.byDate.set('2026-10-01', [itinerary()]);
    channel.failNext = true;

    const first = await agent.run(userId, watchId);
    expect(first.emailed).toBe(0);
    expect(first.problems.join(' ')).toContain('could not send');

    const second = await agent.run(userId, watchId);
    expect(second.emailed).toBe(1);
    expect(channel.sent).toHaveLength(1);
  });

  it('keeps sweeping after a date fails, and says which', async () => {
    provider.failOn.add('2026-10-01');
    provider.byDate.set('2026-10-02', [itinerary()]);

    const outcome = await agent.run(userId, watchId);

    expect(provider.asked).toEqual(['2026-10-01', '2026-10-02']);
    expect(outcome.emailed).toBe(1);
    expect(outcome.problems.join(' ')).toContain('2026-10-01');
  });

  it('records the run against the watch', async () => {
    await agent.run(userId, watchId);

    const [row] = await handle.db
      .select({ lastRunAt: cashWatches.lastRunAt })
      .from(cashWatches)
      .where(eq(cashWatches.id, watchId));
    expect(row?.lastRunAt).not.toBeNull();
  });
});

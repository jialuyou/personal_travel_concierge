/**
 * Sends one digest email for an award that does not exist.
 *
 * The point is to answer "would I actually be told?" without waiting for a
 * Saver business seat to appear, which on a monitored route may be months. It
 * drives the real pipeline — detection, the reporting filters, the digest, the
 * channel — rather than calling the mailer directly, because almost everything
 * that can go wrong here goes wrong before the mailer: a filter that matches
 * nothing looks exactly like a quiet market, and both failures arrive as an
 * empty inbox.
 *
 * So the stub provider returns decoys alongside the find. A connecting flight
 * and a Standard fare are both offers this owner does not want, and if either
 * reaches the email the filters are wrong in the expensive direction. They are
 * asserted on rather than assumed.
 *
 * With SMTP configured it sends to `MAIL_TO` for real. Without it, it opens a
 * throwaway Ethereal mailbox and prints a link to the rendered message, so the
 * pipeline is testable before anyone has chosen a mail provider. Ethereal
 * delivers nowhere, which is the point of it.
 *
 *   npm --workspace server run notify
 */

import { resolve } from 'node:path';
import { config as loadEnv } from 'dotenv';
import { eq } from 'drizzle-orm';
import nodemailer from 'nodemailer';
import { loadConfig, type Config } from '../src/config.js';
import { createLogger } from '../src/logger.js';
import { createDatabase } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import { MemoryRepository } from '../src/core/memory/repository.js';
import { seedLocalUser } from '../src/core/memory/seed.js';
import { InProcessEventBus } from '../src/core/events/bus.js';
import { DatabaseEventStore } from '../src/core/events/store.js';
import { DetectionStore } from '../src/core/detection/store.js';
import { ensureEmailChannel } from '../src/core/notification/channels.js';
import { EmailChannel } from '../src/core/notification/email.js';
import { NotificationService } from '../src/core/notification/service.js';
import type { NotificationChannel, NotificationMessage } from '../src/core/notification/channel.js';
import { ProviderRegistry } from '../src/core/search/registry.js';
import type { SearchProvider } from '../src/core/search/provider.js';
import type { AwardOffer, AwardSearchQuery, AwardSearchResult } from '../src/core/search/model.js';
import { AwardSearchAgent } from '../src/agents/award-search.js';
import { offers as offersTable } from '../src/db/schema.js';
import type { Database } from '../src/db/client.js';

/** Far enough out that it cannot collide with a date a real run is watching. */
const FLIGHT_DATE = '2027-04-14';
const ROUTE = { origin: 'SFO', destination: 'PEK' };

/**
 * Labelled so it is unmistakable in the offers table, which is global and
 * shared with real market data. Nothing here is bookable.
 */
const PROVIDER_ID = 'notification-test';

/** The find, and two offers that must not reach the inbox. */
const OFFERS: AwardOffer[] = [
  {
    provider: PROVIDER_ID,
    program: 'united',
    ...ROUTE,
    flightDate: FLIGHT_DATE,
    cabin: 'J',
    mileageCost: 88_000,
    taxesCents: 560,
    remainingSeats: 2,
    direct: true,
    airlines: ['UA'],
    fareLabel: 'Saver',
    fidelity: 'itinerary',
    providerRecordId: 'test-saver-nonstop',
  },
  {
    provider: PROVIDER_ID,
    program: 'united',
    ...ROUTE,
    flightDate: '2027-04-15',
    cabin: 'J',
    mileageCost: 92_000,
    taxesCents: 780,
    remainingSeats: 1,
    direct: false,
    airlines: ['UA', 'NH'],
    fareLabel: 'Saver',
    fidelity: 'itinerary',
    providerRecordId: 'test-saver-connecting',
  },
  {
    provider: PROVIDER_ID,
    program: 'united',
    ...ROUTE,
    flightDate: '2027-04-16',
    cabin: 'J',
    mileageCost: 448_500,
    taxesCents: 560,
    remainingSeats: 1,
    direct: true,
    airlines: ['UA'],
    fareLabel: 'Standard',
    fidelity: 'itinerary',
    providerRecordId: 'test-standard-nonstop',
  },
];

class StubProvider implements SearchProvider {
  readonly id = PROVIDER_ID;
  readonly displayName = 'Notification test';

  estimateCalls(): number {
    return 1;
  }

  search(query: AwardSearchQuery): Promise<AwardSearchResult> {
    void query;
    return Promise.resolve({ offers: OFFERS, callsUsed: 1 });
  }
}

/** Wraps the real channel so the script can report what was actually sent. */
class RecordingChannel implements NotificationChannel {
  readonly type: string;
  readonly sent: NotificationMessage[] = [];
  readonly #inner: NotificationChannel;

  constructor(inner: NotificationChannel) {
    this.#inner = inner;
    this.type = inner.type;
  }

  async send(message: NotificationMessage, config: Record<string, unknown>): Promise<void> {
    this.sent.push(message);
    await this.#inner.send(message, config);
  }
}

interface Mailer {
  channel: NotificationChannel;
  recipient: string;
  describe: string;
  /** Ethereal only: how to go and read the message that was "delivered". */
  inbox?: { url: string; user: string; pass: string };
}

async function mailerFor(config: Config): Promise<Mailer> {
  if (
    config.SMTP_HOST !== undefined &&
    config.SMTP_USER !== undefined &&
    config.SMTP_PASS !== undefined &&
    config.MAIL_FROM !== undefined &&
    config.MAIL_TO !== undefined
  ) {
    return {
      channel: new EmailChannel({
        host: config.SMTP_HOST,
        port: config.SMTP_PORT,
        user: config.SMTP_USER,
        pass: config.SMTP_PASS,
        from: config.MAIL_FROM,
        to: config.MAIL_TO,
      }),
      recipient: config.MAIL_TO,
      describe: `${config.SMTP_HOST} as ${config.SMTP_USER}`,
    };
  }

  // No mail provider chosen yet. Ethereal issues a real SMTP account that
  // accepts the message and delivers it nowhere, so the whole path runs and
  // the result is readable in a browser.
  const account = await nodemailer.createTestAccount();
  return {
    channel: new EmailChannel({
      host: account.smtp.host,
      port: account.smtp.port,
      user: account.user,
      pass: account.pass,
      from: 'Travel Concierge <concierge@example.com>',
      to: account.user,
    }),
    recipient: account.user,
    describe: 'Ethereal (nothing is delivered; SMTP is not configured)',
    inbox: { url: 'https://ethereal.email/login', user: account.user, pass: account.pass },
  };
}

/**
 * Forgets everything this script has ever recorded.
 *
 * Without it the script works exactly once. An offer's identity is its route,
 * date, cabin and provider, so the second run re-observes the same three awards
 * and correctly reports nothing has changed — no changes, nothing surfaced, no
 * email, and a result indistinguishable from the filters being broken. Changes
 * cascade from the offer, so this is the whole cleanup.
 *
 * It runs before the search as well as after it, since a run that dies partway
 * would otherwise poison the next one.
 */
async function forgetTestOffers(db: Database): Promise<void> {
  await db.delete(offersTable).where(eq(offersTable.provider, PROVIDER_ID));
}

async function main(): Promise<void> {
  // The other host scripts do this too: `npm --workspace server` runs with
  // `server/` as the working directory, where there is no `.env`, so the bare
  // `dotenv/config` import silently loads nothing and every credential reads as
  // unset. That presents as "SMTP is not configured" for a fully configured
  // mailbox.
  loadEnv({ path: resolve(import.meta.dirname, '../../.env'), quiet: true });

  // `DATABASE_URL` names the compose network and only resolves inside a
  // container; this script runs on the host, the way the probe does. The root
  // `npm run notify` supplies the host equivalent through the same helper that
  // builds it for the database tests, so the password is percent-encoded in
  // exactly one place.
  process.env.DATABASE_URL ??= process.env.TEST_DATABASE_URL;

  const config = loadConfig();
  const log = createLogger(config.LOG_LEVEL, config.NODE_ENV !== 'production');
  const mailer = await mailerFor(config);
  const channel = new RecordingChannel(mailer.channel);

  const handle = createDatabase(config.DATABASE_URL);
  const jobs = new MemoryRepository(handle.db);
  let jobId: string | undefined;
  let userId: string | undefined;

  try {
    await runMigrations(handle.db);
    await forgetTestOffers(handle.db);
    const owner = await seedLocalUser(jobs);
    userId = owner.id;
    await ensureEmailChannel(handle.db, owner.id, mailer.recipient);

    const bus = new InProcessEventBus({
      store: new DatabaseEventStore(handle.db, log),
      onHandlerError: (event, error) => {
        log.error({ err: error, type: event.type }, 'event handler failed');
      },
    });
    const detection = new DetectionStore(handle.db);
    const notifications = new NotificationService({
      db: handle.db,
      bus,
      detection,
      channels: [channel],
      llm: undefined,
      log,
    });
    const stop = notifications.start();

    const providers = new ProviderRegistry();
    providers.register(new StubProvider());
    const agent = new AwardSearchAgent({ db: handle.db, bus, memory: jobs, detection, providers, log });

    // The job the owner actually wants: business, nonstop, Saver only.
    const job = await jobs.createSearchJob(owner.id, {
      name: 'Notification test — SFO to PEK in business',
      originAirports: [ROUTE.origin],
      destinationAirports: [ROUTE.destination],
      cabins: ['J'],
      programs: ['united'],
      dateWindows: [{ kind: 'range', start: FLIGHT_DATE, end: '2027-04-16' }],
      directOnly: true,
      saverOnly: true,
    });
    jobId = job.id;

    console.log(`\nsending through ${mailer.describe}`);
    console.log(`recipient: ${mailer.recipient}\n`);

    const outcome = await agent.run(owner.id, job.id);

    // The service sends on an event, so the run returning is not the send
    // having finished.
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    stop();

    console.log(`offers seen:      ${String(outcome.offersSeen)}`);
    console.log(`changes detected: ${String(outcome.changesDetected)}`);
    console.log(`surfaced:         ${String(outcome.surfaced)} of ${String(OFFERS.length)}`);
    for (const problem of outcome.problems) console.log(`problem: ${problem}`);

    const message = channel.sent[0];
    if (message === undefined) {
      console.log('\nNo email was sent. The pipeline ran, so the reason is upstream of the');
      console.log('mailer — check "surfaced" above. On a re-run, an award already reported');
      console.log('at these terms is suppressed until it improves on them.');
      process.exitCode = 1;
      return;
    }

    console.log(`\nsubject: ${message.subject}`);
    console.log('---');
    console.log(message.body.trim());
    console.log('---');

    if (mailer.inbox !== undefined) {
      console.log(`\nread the delivered message at ${mailer.inbox.url}`);
      console.log(`  username: ${mailer.inbox.user}`);
      console.log(`  password: ${mailer.inbox.pass}`);
    }
    console.log(
      outcome.surfaced === 1
        ? '\nOne offer surfaced, which is right: the connecting flight and the Standard ' +
            'fare were both filtered out.'
        : `\nExpected exactly 1 surfaced offer, got ${String(outcome.surfaced)} — the ` +
            'nonstop and Saver filters are not doing what they claim.',
    );
  } finally {
    if (jobId !== undefined && userId !== undefined) await jobs.deleteSearchJob(userId, jobId);
    await forgetTestOffers(handle.db);
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});

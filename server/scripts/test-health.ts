/**
 * Proves that a broken monitor reaches the inbox, and that a working one does
 * not fill it.
 *
 * The counterpart to `notify`. That script answers "would I be told about a
 * seat?"; this one answers "would I be told that nobody looked?" — which until
 * now was no, silently, which is the worse of the two failures: a monitor that
 * stops working produces exactly the inbox of a monitor that is working and
 * finding nothing.
 *
 * Four reports, in one sweep of the same fault's life:
 *
 *   1. a sweep that lost half its dates          → email
 *   2. the same fault an hour later              → silence
 *   3. the fault turning total                   → email
 *   4. a clean run                               → all-clear
 *
 * The silence is asserted on as firmly as the emails. A rate limiter that never
 * limits is how eight runs a day become eight identical emails and then a
 * filter rule, after which nothing gets through at all.
 *
 *   npm run health
 */

import { resolve } from 'node:path';
import { config as loadEnv } from 'dotenv';
import { eq } from 'drizzle-orm';
import { loadConfig } from '../src/config.js';
import { createLogger } from '../src/logger.js';
import { createDatabase } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import { MemoryRepository } from '../src/core/memory/repository.js';
import { seedLocalUser } from '../src/core/memory/seed.js';
import { InProcessEventBus } from '../src/core/events/bus.js';
import { DatabaseEventStore } from '../src/core/events/store.js';
import { ensureEmailChannel } from '../src/core/notification/channels.js';
import { HealthService } from '../src/core/health/service.js';
import type { Trouble } from '../src/core/health/alarm.js';
import { healthAlarms } from '../src/db/schema.js';
import { mailerFor, reportInbox, RecordingChannel } from './mailer.js';

/** Recognisable in a subject line as a drill rather than a real outage. */
const LABEL = 'Health check drill — SFO to Beijing';
const SUBJECT_ID = 'health-check-drill';
const SOURCE = 'cash-watch';

const TIMEOUT = 'could not read fares for 2026-10-0';

function drill(overrides: Partial<Trouble> = {}): Trouble {
  return {
    source: SOURCE,
    subjectId: SUBJECT_ID,
    label: LABEL,
    problems: [1, 2, 3, 4, 5, 6, 7].map(
      (day) => `${TIMEOUT}${String(day)}: page.waitForResponse: Timeout 45000ms exceeded`,
    ),
    fatal: false,
    attempted: 14,
    failed: 7,
    ...overrides,
  };
}

interface Step {
  what: string;
  trouble: Trouble;
  at: Date;
  expectEmail: boolean;
}

const START = new Date('2026-08-03T20:00:00Z');
const HOURS = 60 * 60 * 1000;

const STEPS: Step[] = [
  { what: 'half the dates failed', trouble: drill(), at: START, expectEmail: true },
  {
    what: 'the same fault, one run later',
    trouble: drill(),
    at: new Date(START.getTime() + 2 * HOURS),
    expectEmail: false,
  },
  {
    what: 'the fault turned total',
    trouble: drill({ fatal: true, failed: 14, problems: ['united: sign-in failed'] }),
    at: new Date(START.getTime() + 4 * HOURS),
    expectEmail: true,
  },
  {
    what: 'a clean run',
    trouble: drill({ problems: [], failed: 0 }),
    at: new Date(START.getTime() + 6 * HOURS),
    expectEmail: true,
  },
];

async function main(): Promise<void> {
  // `npm --workspace server` runs with `server/` as the working directory,
  // where there is no `.env`, so a bare `dotenv/config` would silently load
  // nothing and a fully configured mailbox would read as unset.
  loadEnv({ path: resolve(import.meta.dirname, '../../.env'), quiet: true });
  process.env.DATABASE_URL ??= process.env.TEST_DATABASE_URL;

  const config = loadConfig();
  const log = createLogger(config.LOG_LEVEL, config.NODE_ENV !== 'production');
  const mailer = await mailerFor(config);
  const channel = new RecordingChannel(mailer.channel);

  const handle = createDatabase(config.DATABASE_URL);
  const memory = new MemoryRepository(handle.db);

  try {
    await runMigrations(handle.db);
    const owner = await seedLocalUser(memory);
    await ensureEmailChannel(handle.db, owner.id, mailer.recipient);
    // A drill left over from a previous run would suppress the first alarm.
    await handle.db.delete(healthAlarms).where(eq(healthAlarms.subjectId, SUBJECT_ID));

    const bus = new InProcessEventBus({ store: new DatabaseEventStore(handle.db, log) });
    let now = START;
    const health = new HealthService({
      db: handle.db,
      bus,
      channels: [channel],
      log,
      now: () => now,
    });

    console.log(`\nsending through ${mailer.describe}`);
    console.log(`recipient: ${mailer.recipient}\n`);

    let failures = 0;
    for (const step of STEPS) {
      now = step.at;
      const before = channel.sent.length;
      await health.report(owner.id, step.trouble);
      const sent = channel.sent.length - before;

      const ok = sent === (step.expectEmail ? 1 : 0);
      if (!ok) failures += 1;
      console.log(
        `${ok ? 'ok  ' : 'FAIL'}  ${step.what.padEnd(32)} ` +
          `${step.expectEmail ? 'expected an email' : 'expected silence'}, ` +
          `${sent === 0 ? 'got silence' : `sent ${String(sent)}`}`,
      );
    }

    for (const message of channel.sent) {
      console.log(`\nsubject: ${message.subject}`);
      console.log('---');
      console.log(message.body.trim());
      console.log('---');
    }

    reportInbox(mailer);

    const outstanding = await handle.db
      .select()
      .from(healthAlarms)
      .where(eq(healthAlarms.subjectId, SUBJECT_ID));
    if (outstanding.length > 0) {
      console.log('\nFAIL  the recovered fault is still on the books');
      failures += 1;
    }

    console.log(
      failures === 0
        ? '\nA failing monitor now says so, repeats itself only when the fault changes, ' +
            'and reports its own recovery.'
        : `\n${String(failures)} step(s) behaved wrongly — see above.`,
    );
    if (failures > 0) process.exitCode = 1;
  } finally {
    await handle.db.delete(healthAlarms).where(eq(healthAlarms.subjectId, SUBJECT_ID));
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});

/**
 * Runs one cash watch now, outside its schedule.
 *
 * For checking a watch against the live site after changing its limits or its
 * dates, without waiting hours for the next sweep. Sends real email if SMTP is
 * configured, because a run that suppresses the email tests everything except
 * the part that matters.
 */

import 'dotenv/config';
import { loadConfig } from '../src/config.js';
import { createLogger } from '../src/logger.js';
import { createDatabase } from '../src/db/client.js';
import { buildProviderRegistry } from '../src/core/search/providers/index.js';
import { emailChannelFrom } from '../src/core/notification/from-config.js';
import { CashStore } from '../src/core/cash/store.js';
import { CashWatchAgent } from '../src/agents/cash-watch.js';

async function main(): Promise<void> {
  const [target] = process.argv.slice(2);
  const config = loadConfig();
  const log = createLogger(config.LOG_LEVEL, true);
  const handle = createDatabase(config.DATABASE_URL);

  const store = new CashStore(handle.db);
  const watches = await store.listEnabled();
  if (watches.length === 0) throw new Error('no enabled cash watches; run seed:cash first');

  const watch =
    target === undefined
      ? watches[0]
      : watches.find(
          (candidate) =>
            candidate.id === target ||
            `${candidate.origin}-${candidate.destination}`.toUpperCase() === target.toUpperCase(),
        );
  if (watch === undefined) {
    throw new Error(
      `no watch matching "${target ?? ''}". Known: ` +
        watches.map((w) => `${w.origin}-${w.destination}`).join(', '),
    );
  }

  const providers = buildProviderRegistry(config, log);

  const channel = emailChannelFrom(config);
  if (channel === null) {
    log.warn('SMTP is not configured; qualifying fares will be logged, not emailed');
  }

  const agent = new CashWatchAgent({ store, providers, channel, log });

  console.log(`\nrunning "${watch.name}"\n`);
  const outcome = await agent.run(watch.userId, watch.id);

  console.log(`\ndates swept:  ${outcome.datesSwept}`);
  console.log(`fares seen:   ${outcome.faresSeen}`);
  console.log(`qualifying:   ${outcome.qualifying}`);
  console.log(`emailed:      ${outcome.emailed}`);
  for (const problem of outcome.problems) console.log(`problem:      ${problem}`);

  await providers.close();
  await handle.close();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});

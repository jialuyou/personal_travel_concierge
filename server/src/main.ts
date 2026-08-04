import 'dotenv/config';
import { capabilitiesOf, disabledCapabilityWarnings, loadConfig, type Config } from './config.js';
import { createLogger, type Logger } from './logger.js';
import { createDatabase } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { MemoryRepository } from './core/memory/repository.js';
import { RunReader } from './core/memory/runs.js';
import { seedLocalUser } from './core/memory/seed.js';
import { singleUserResolver } from './api/context.js';
import { InProcessEventBus } from './core/events/bus.js';
import { DatabaseEventStore } from './core/events/store.js';
import { DetectionStore } from './core/detection/store.js';
import { ensureEmailChannel } from './core/notification/channels.js';
import { emailChannelFrom } from './core/notification/from-config.js';
import { NotificationService } from './core/notification/service.js';
import { HealthService } from './core/health/service.js';
import { AnthropicProvider } from './core/reasoning/anthropic.js';
import type { LlmProvider } from './core/reasoning/llm.js';
import { buildProviderRegistry } from './core/search/providers/index.js';
import { AwardSearchAgent } from './agents/award-search.js';
import { CashWatchAgent } from './agents/cash-watch.js';
import { CashStore } from './core/cash/store.js';
import { Scheduler } from './scheduler/scheduler.js';
import { createApp } from './app.js';

/**
 * The composition root. Every wire between components is made here and nowhere
 * else, which is what keeps the components themselves ignorant of each other:
 * the agent does not construct a notifier, the notifier does not import the
 * agent, and both can be built in a test with fakes instead.
 */
async function main(): Promise<void> {
  const config = loadConfig();
  const log = createLogger(config.LOG_LEVEL, config.NODE_ENV !== 'production');

  const providers = buildProviderRegistry(config, log);
  log.info({ providers: providers.list().map((provider) => provider.id) }, 'search providers ready');

  const capabilities = capabilitiesOf(config, { awardSearch: providers.canSearch });
  for (const warning of disabledCapabilityWarnings(capabilities)) {
    log.warn(warning);
  }

  const handle = createDatabase(config.DATABASE_URL);
  await runMigrations(handle.db);
  log.info('database ready');

  const memory = new MemoryRepository(handle.db);
  const owner = await seedLocalUser(memory);
  log.info({ userId: owner.id }, 'local owner ready');

  if (config.MAIL_TO !== undefined) {
    await ensureEmailChannel(handle.db, owner.id, config.MAIL_TO);
  }

  const bus = new InProcessEventBus({
    store: new DatabaseEventStore(handle.db, log),
    onHandlerError: (event, error) => {
      log.error({ err: error, type: event.type }, 'event handler failed');
    },
  });

  const detection = new DetectionStore(handle.db);
  const runs = new RunReader(handle.db);

  const emailChannel = emailChannelFrom(config);
  const notifications = new NotificationService({
    db: handle.db,
    bus,
    detection,
    channels: emailChannel === null ? [] : [emailChannel],
    llm: llmOf(config, log),
    log,
  });
  const stopNotifying = notifications.start();

  // Finding nothing and being unable to look produce the same empty inbox, and
  // only one of them is the market. This is what tells them apart.
  const health = new HealthService({
    db: handle.db,
    bus,
    channels: emailChannel === null ? [] : [emailChannel],
    log,
  });
  const stopWatchingHealth = health.start();

  const agent = new AwardSearchAgent({ db: handle.db, bus, memory, detection, providers, log });

  // The scheduler owns the overlap guard, so a manual trigger and a scheduled
  // tick contend for the same lock rather than both starting a browser sweep.
  const scheduler = new Scheduler({
    list: () => memory.listEnabledResolvedSearchJobs(),
    log,
    timezone: config.SCHEDULE_TIMEZONE,
    runJob: (userId, searchJobId, hooks) => agent.run(userId, searchJobId, hooks),
  });
  await scheduler.start();

  // Cash watches ask a different question — what a seat costs in money — and so
  // get their own agent and their own timetable. They share the browser and the
  // mailer, which is all they have in common with an award search.
  const cash = new CashStore(handle.db);
  const cashAgent = new CashWatchAgent({
    store: cash,
    providers,
    channel: emailChannel,
    bus,
    log,
  });
  const cashScheduler = new Scheduler({
    list: () => cash.listEnabled(),
    log,
    timezone: config.SCHEDULE_TIMEZONE,
    runJob: (userId, watchId) => cashAgent.run(userId, watchId),
  });
  await cashScheduler.start();

  const app = createApp({
    db: handle.db,
    memory,
    capabilities,
    providers,
    runs,
    triggerRun: (userId, searchJobId, onRunOpened) =>
      scheduler.trigger(userId, searchJobId, { onRunOpened }),
    resolveUser: singleUserResolver(owner.id),
    log,
  });

  const server = app.listen(config.SERVER_PORT, () => {
    log.info({ port: config.SERVER_PORT }, 'server listening');
  });

  const shutdown = (signal: string): void => {
    log.info({ signal }, 'shutting down');
    stopNotifying();
    stopWatchingHealth();
    server.close(() => {
      // Chromium is a child process: leaving it behind on every restart is how
      // a long-lived box ends up out of memory.
      void Promise.allSettled([
        scheduler.stop(),
        cashScheduler.stop(),
        providers.close(),
        handle.close(),
      ]).then(() => {
        process.exit(0);
      });
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

/**
 * Configuration already guarantees these settings arrive together or not at
 * all, so one check answers for the whole block.
 */
function llmOf(config: Config, log: Logger): LlmProvider | undefined {
  if (config.ANTHROPIC_API_KEY === undefined) return undefined;
  log.info({ model: config.ANTHROPIC_MODEL }, 'llm summaries enabled');
  return new AnthropicProvider({
    apiKey: config.ANTHROPIC_API_KEY,
    model: config.ANTHROPIC_MODEL,
  });
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});

import 'dotenv/config';
import { capabilitiesOf, disabledCapabilityWarnings, loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { createDatabase } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { MemoryRepository } from './core/memory/repository.js';
import { seedLocalUser } from './core/memory/seed.js';
import { singleUserResolver } from './api/context.js';
import { buildProviderRegistry } from './core/search/providers/index.js';
import { createApp } from './app.js';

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

  const app = createApp({
    db: handle.db,
    memory,
    capabilities,
    providers,
    resolveUser: singleUserResolver(owner.id),
    log,
  });

  const server = app.listen(config.SERVER_PORT, () => {
    log.info({ port: config.SERVER_PORT }, 'server listening');
  });

  const shutdown = (signal: string): void => {
    log.info({ signal }, 'shutting down');
    server.close(() => {
      void handle.close().then(() => process.exit(0));
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});

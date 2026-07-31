import 'dotenv/config';
import express from 'express';
import { sql } from 'drizzle-orm';
import { loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { createDatabase } from './db/client.js';
import { runMigrations } from './db/migrate.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const log = createLogger(config.LOG_LEVEL, config.NODE_ENV !== 'production');

  const handle = createDatabase(config.DATABASE_URL);
  await runMigrations(handle.db);
  log.info('database ready');

  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (_req, res) => {
    void handle.db
      .execute(sql`select 1`)
      .then(() => res.json({ ok: true }))
      .catch((error: unknown) => {
        log.error({ error }, 'health check failed');
        res.status(503).json({ ok: false });
      });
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

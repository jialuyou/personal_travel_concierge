import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { Database } from './client.js';
import { createDatabase } from './client.js';
import { loadConfig } from '../config.js';
import { createLogger } from '../logger.js';

/** Compiled output lives at dist/db/, so migrations sit two levels up. */
const migrationsFolder = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'drizzle');

export async function runMigrations(db: Database): Promise<void> {
  await migrate(db, { migrationsFolder });
}

/** Allows `npm run db:migrate` to apply migrations without booting the agent. */
async function main(): Promise<void> {
  const config = loadConfig();
  const log = createLogger(config.LOG_LEVEL, config.NODE_ENV !== 'production');
  const handle = createDatabase(config.DATABASE_URL);
  try {
    await runMigrations(handle.db);
    log.info('migrations applied');
  } finally {
    await handle.close();
  }
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}

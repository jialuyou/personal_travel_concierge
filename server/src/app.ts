/**
 * Builds the HTTP surface from injected dependencies rather than from process
 * configuration, so tests can construct the same app the container runs.
 */

import express, { type Express } from 'express';
import { sql } from 'drizzle-orm';
import type { Capabilities } from './config.js';
import type { Database } from './db/client.js';
import type { Logger } from './logger.js';
import type { MemoryRepository } from './core/memory/repository.js';
import type { RunReader } from './core/memory/runs.js';
import type { ProviderRegistry } from './core/search/registry.js';
import { attachUser, type UserResolver } from './api/context.js';
import { errorHandler } from './api/errors.js';
import { createApiRouter, type RunTrigger } from './api/router.js';

export interface AppOptions {
  db: Database;
  memory: MemoryRepository;
  capabilities: Capabilities;
  providers: ProviderRegistry;
  resolveUser: UserResolver;
  log: Logger;
  /** Both absent when serving the API without the agent side of the system. */
  runs?: RunReader;
  triggerRun?: RunTrigger;
  /** Injected so date-dependent responses are testable. */
  now?: () => Date;
}

export function createApp({
  db,
  memory,
  capabilities,
  providers,
  resolveUser,
  log,
  runs,
  triggerRun,
  now,
}: AppOptions): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  // Reports capabilities as well as liveness so a half-configured deploy is
  // diagnosable from the outside rather than only from the startup logs.
  // Deliberately outside /v1 and outside auth: an orchestrator probing health
  // should not need a version or a credential.
  app.get('/health', (_req, res, next) => {
    const sources = providers.statuses();
    void db
      .execute(sql`select 1`)
      .then(() => res.json({ ok: true, capabilities, providers: sources }))
      .catch((error: unknown) => {
        log.error({ error }, 'health check failed');
        if (!res.headersSent) res.status(503).json({ ok: false, capabilities, providers: sources });
        else next(error);
      });
  });

  app.use(
    '/v1',
    attachUser(resolveUser),
    createApiRouter({
      memory,
      capabilities,
      providers,
      ...(runs === undefined ? {} : { runs }),
      ...(triggerRun === undefined ? {} : { triggerRun }),
      ...(now === undefined ? {} : { now }),
    }),
  );

  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'not_found', message: 'no such route' } });
  });
  app.use(errorHandler(log));

  return app;
}

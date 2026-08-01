/**
 * Versioned public API. Every client — the Sarif dashboard now, anything else
 * later — goes through this and nothing else, so the backend stays headless.
 */

import { Router } from 'express';
import { CARRIERS, PROGRAMS } from '../core/domain/programs.js';
import { resolveSearchJob } from '../core/memory/inheritance.js';
import type { MemoryRepository } from '../core/memory/repository.js';
import type { Capabilities } from '../config.js';
import { REGIONS, expandRegions } from '../core/search/regions.js';
import { HOLIDAY_KEYS } from '../core/search/dates.js';
import { describeExpansion, expandSearchJob } from '../core/search/expansion.js';
import type { ProviderRegistry } from '../core/search/registry.js';
import { currentUserId } from './context.js';
import { notFound } from './errors.js';
import { presentPreferences, presentSearchJob } from './presenters.js';
import {
  preferencesUpdateSchema,
  searchJobCreateSchema,
  searchJobUpdateSchema,
  uuidSchema,
} from './schemas.js';

export interface ApiDependencies {
  memory: MemoryRepository;
  capabilities: Capabilities;
  providers: ProviderRegistry;
  /** Injected so the expansion preview is testable without waiting for a date. */
  now?: () => Date;
}

export function createApiRouter({
  memory,
  capabilities,
  providers,
  now = () => new Date(),
}: ApiDependencies): Router {
  const router = Router();

  /**
   * Lets a client discover who it is acting as and what the server can
   * actually do, so the dashboard can explain a missing API key instead of
   * showing search jobs that will never run.
   */
  router.get('/me', async (_req, res) => {
    const userId = currentUserId(res);
    const user = await memory.getUser(userId);
    if (user === null) throw notFound('user');
    res.json({
      user: { id: user.id, email: user.email, displayName: user.displayName },
      capabilities,
    });
  });

  /**
   * Reference data, so a client can populate a programme picker without
   * shipping its own copy of the list and drifting from what the server will
   * actually accept.
   */
  router.get('/programs', (_req, res) => {
    res.json({ programs: Object.values(PROGRAMS), carriers: CARRIERS });
  });

  /**
   * Regions with their resolved airports, so a client can show what "Japan"
   * will actually search rather than asking a user to trust the label.
   */
  router.get('/regions', (_req, res) => {
    res.json({
      regions: Object.values(REGIONS).map((region) => ({
        key: region.key,
        name: region.name,
        airports: expandRegions([region.key]),
      })),
      holidays: HOLIDAY_KEYS,
    });
  });

  /** Which award data sources this deployment can use, and why the rest cannot. */
  router.get('/providers', (_req, res) => {
    res.json({ providers: providers.statuses() });
  });

  router.get('/preferences', async (_req, res) => {
    const preferences = await memory.getPreferences(currentUserId(res));
    res.json(presentPreferences(preferences));
  });

  router.patch('/preferences', async (req, res) => {
    const body = preferencesUpdateSchema.parse(req.body);
    const preferences = await memory.updatePreferences(currentUserId(res), body);
    res.json(presentPreferences(preferences));
  });

  router.get('/search-jobs', async (_req, res) => {
    const userId = currentUserId(res);
    const [jobs, preferences] = await Promise.all([
      memory.listSearchJobs(userId),
      memory.getPreferences(userId),
    ]);
    res.json({
      searchJobs: jobs.map((job) => presentSearchJob(job, resolveSearchJob(job, preferences))),
    });
  });

  router.post('/search-jobs', async (req, res) => {
    const userId = currentUserId(res);
    const body = searchJobCreateSchema.parse(req.body);
    const job = await memory.createSearchJob(userId, body);
    const preferences = await memory.getPreferences(userId);
    res.status(201).json(presentSearchJob(job, resolveSearchJob(job, preferences)));
  });

  router.get('/search-jobs/:id', async (req, res) => {
    const userId = currentUserId(res);
    const id = uuidSchema.parse(req.params.id);
    const job = await memory.getSearchJob(userId, id);
    if (job === null) throw notFound('search job');
    const preferences = await memory.getPreferences(userId);
    res.json(presentSearchJob(job, resolveSearchJob(job, preferences)));
  });

  /**
   * What this job will actually search, expanded to airports and dates.
   *
   * Configuration errors in a monitoring job are otherwise invisible until a
   * scheduled run quietly finds nothing at 3am; this makes the consequences of
   * a job legible at the moment someone sets it up.
   */
  router.get('/search-jobs/:id/preview', async (req, res) => {
    const userId = currentUserId(res);
    const id = uuidSchema.parse(req.params.id);
    const job = await memory.getSearchJob(userId, id);
    if (job === null) throw notFound('search job');

    const preferences = await memory.getPreferences(userId);
    const expanded = expandSearchJob(resolveSearchJob(job, preferences), { now: now() });
    const { providers: selected } = providers.select();

    res.json({
      ...describeExpansion(expanded),
      problems: expanded.problems,
      searches: expanded.queries.map((query) => ({
        origins: query.origins,
        destinations: query.destinations,
        cabins: query.cabins,
        programs: query.programs,
        startDate: query.startDate,
        endDate: query.endDate,
      })),
      estimatedCallsPerRun: selected.reduce(
        (total, provider) =>
          total + expanded.queries.reduce((sum, query) => sum + provider.estimateCalls(query), 0),
        0,
      ),
    });
  });

  router.patch('/search-jobs/:id', async (req, res) => {
    const userId = currentUserId(res);
    const id = uuidSchema.parse(req.params.id);
    const body = searchJobUpdateSchema.parse(req.body);
    const job = await memory.updateSearchJob(userId, id, body);
    if (job === null) throw notFound('search job');
    const preferences = await memory.getPreferences(userId);
    res.json(presentSearchJob(job, resolveSearchJob(job, preferences)));
  });

  router.delete('/search-jobs/:id', async (req, res) => {
    const userId = currentUserId(res);
    const id = uuidSchema.parse(req.params.id);
    const deleted = await memory.deleteSearchJob(userId, id);
    if (!deleted) throw notFound('search job');
    res.status(204).end();
  });

  return router;
}

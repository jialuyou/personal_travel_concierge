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
import { isNotifiable } from '../core/detection/classify.js';
import type { RunReader } from '../core/memory/runs.js';
import { composeDigest } from '../core/notification/digest.js';
import { currentUserId } from './context.js';
import { notFound, unavailable } from './errors.js';
import { presentPreferences, presentSearchJob } from './presenters.js';
import {
  preferencesUpdateSchema,
  searchJobCreateSchema,
  searchJobUpdateSchema,
  uuidSchema,
} from './schemas.js';

/**
 * Starting a run is a capability the API borrows, not one it owns. Passing a
 * function rather than the agent keeps the HTTP layer from growing opinions
 * about how searching works, and lets the scheduler supply its own overlap
 * guard so a manual trigger cannot collide with a scheduled tick.
 */
export type RunTrigger = (
  userId: string,
  searchJobId: string,
  onRunOpened: (runId: string) => void,
) => Promise<unknown>;

export interface ApiDependencies {
  memory: MemoryRepository;
  capabilities: Capabilities;
  providers: ProviderRegistry;
  /** Absent in deployments that serve the API without running agents. */
  runs?: RunReader;
  triggerRun?: RunTrigger;
  /** Injected so the expansion preview is testable without waiting for a date. */
  now?: () => Date;
}

export function createApiRouter({
  memory,
  capabilities,
  providers,
  runs,
  triggerRun,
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

  /**
   * Runs a job now.
   *
   * Returns as soon as the run exists rather than when it finishes: reading an
   * airline site can take minutes, and a request held open that long will be
   * killed by something in the middle long before it has an answer. The run id
   * comes back immediately so the caller can watch it in /runs.
   */
  router.post('/search-jobs/:id/run', async (req, res) => {
    const userId = currentUserId(res);
    const id = uuidSchema.parse(req.params.id);
    if (triggerRun === undefined) throw unavailable('this deployment does not run agents');

    const job = await memory.getSearchJob(userId, id);
    if (job === null) throw notFound('search job');

    const opened = new Promise<string | null>((resolve) => {
      // Resolves either when the run is created or when the attempt ends
      // without creating one, so the request cannot hang on a failure.
      void triggerRun(userId, id, resolve).then(
        () => resolve(null),
        () => resolve(null),
      );
    });

    const runId = await opened;
    res.status(202).json({ accepted: true, runId });
  });

  router.get('/runs', async (_req, res) => {
    if (runs === undefined) throw unavailable('this deployment does not run agents');
    res.json({ runs: await runs.list(currentUserId(res)) });
  });

  router.get('/runs/:id', async (req, res) => {
    if (runs === undefined) throw unavailable('this deployment does not run agents');
    const userId = currentUserId(res);
    const id = uuidSchema.parse(req.params.id);
    const run = await runs.get(userId, id);
    if (run === null) throw notFound('run');
    res.json({ ...run, findings: await runs.findingsOf(userId, id) });
  });

  /**
   * The email a run would send, rendered but not delivered.
   *
   * Makes the digest reviewable before SMTP is set up, and afterwards makes a
   * "why did I get this?" answerable without digging through a mailbox. Shows
   * every finding, including ones a cooldown suppressed, since the question
   * being asked is what the run found rather than what was mailed.
   */
  router.get('/runs/:id/digest', async (req, res) => {
    if (runs === undefined) throw unavailable('this deployment does not run agents');
    const userId = currentUserId(res);
    const id = uuidSchema.parse(req.params.id);

    const run = await runs.get(userId, id);
    if (run === null) throw notFound('run');

    const findings = (await runs.findingsOf(userId, id)).filter((change) =>
      isNotifiable(change.kind),
    );
    if (findings.length === 0) {
      res.json({ empty: true, reason: 'this run found nothing worth sending' });
      return;
    }

    res.json({
      empty: false,
      ...composeDigest(findings, { jobName: run.searchJobName ?? 'award search' }),
    });
  });

  /** The catching-up view: what has been found lately, across all jobs. */
  router.get('/findings', async (_req, res) => {
    if (runs === undefined) throw unavailable('this deployment does not run agents');
    res.json({ findings: await runs.recentFindings(currentUserId(res)) });
  });

  /** What was actually sent, so a delivery problem is visible without a mailbox. */
  router.get('/notifications', async (_req, res) => {
    if (runs === undefined) throw unavailable('this deployment does not run agents');
    res.json({ notifications: await runs.recentNotifications(currentUserId(res)) });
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

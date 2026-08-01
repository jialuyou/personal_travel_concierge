/**
 * Drives the real app over real HTTP against a real database. The API is the
 * contract every client depends on, so these exercise it end to end rather
 * than calling handlers directly — that way routing, JSON parsing, validation
 * and error translation are all covered.
 *
 * Skipped without TEST_DATABASE_URL; `npm run test:db` supplies it.
 */

import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { createDatabase } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { MemoryRepository } from '../core/memory/repository.js';
import { seedLocalUser } from '../core/memory/seed.js';
import { createLogger } from '../logger.js';
import { createApp } from '../app.js';
import { ProviderRegistry, type ProviderStatus } from '../core/search/registry.js';
import { FixtureSearchProvider } from '../core/search/providers/fixture.js';
import { singleUserResolver } from './context.js';
import type { ApiErrorBody } from './errors.js';
import type { PreferencesResource, SearchJobResource } from './presenters.js';
import type { Capabilities } from '../config.js';

interface HealthBody {
  ok: boolean;
  capabilities: Capabilities;
  providers: ProviderStatus[];
}

interface ProvidersBody {
  providers: ProviderStatus[];
}

interface RegionsBody {
  regions: { key: string; name: string; airports: string[] }[];
  holidays: string[];
}

interface PreviewBody {
  queries: number;
  origins: number;
  destinations: number;
  days: number;
  problems: string[];
  estimatedCallsPerRun: number;
  searches: { origins: string[]; destinations: string[]; startDate: string; endDate: string }[];
}

interface MeBody {
  user: { id: string; email: string; displayName: string | null };
  capabilities: Capabilities;
}

interface SearchJobListBody {
  searchJobs: SearchJobResource[];
}

const connectionString = process.env.TEST_DATABASE_URL;

describe.skipIf(connectionString === undefined)('public API', () => {
  const handle = createDatabase(connectionString ?? '');
  const memory = new MemoryRepository(handle.db);
  const log = createLogger('silent', false);

  const providers = new ProviderRegistry();
  providers.register(new FixtureSearchProvider({ seed: 1 }));
  providers.registerUnavailable({
    id: 'seats-aero',
    displayName: 'Seats.aero',
    reason: 'SEATS_API_KEY not set',
  });

  /** Pinned so expansion previews assert dates rather than drift with the clock. */
  const now = (): Date => new Date('2026-03-01T12:00:00Z');

  let server: Server;
  let base: string;
  let userId: string;
  let otherUserId: string;

  /** Rebuilt per test so the acting user can be swapped at the seam. */
  function listenAs(actingUserId: string): void {
    server.close();
    const app = createApp({
      db: handle.db,
      memory,
      capabilities: { awardSearch: true, llmSummaries: false, email: false },
      providers,
      resolveUser: singleUserResolver(actingUserId),
      log,
      now,
    });
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  /**
   * Response bodies are typed with the presenter types the routes actually
   * return, so a change to the wire shape breaks these tests rather than
   * slipping through as untyped JSON.
   */
  async function api<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: T }> {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, body: (text === '' ? null : JSON.parse(text)) as T };
  }

  beforeAll(async () => {
    await runMigrations(handle.db);
    const app = createApp({
      db: handle.db,
      memory,
      capabilities: { awardSearch: true, llmSummaries: false, email: false },
      providers,
      resolveUser: singleUserResolver('placeholder'),
      log,
      now,
    });
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.close();
    await handle.close();
  });

  beforeEach(async () => {
    await handle.db.execute(sql`truncate table users cascade`);
    userId = (await seedLocalUser(memory)).id;
    otherUserId = (await memory.ensureUser('other@localhost')).id;
    listenAs(userId);
  });

  describe('GET /health', () => {
    it('answers without a version prefix or a user', async () => {
      const { status, body } = await api<HealthBody>('GET', '/health');
      expect(status).toBe(200);
      expect(body.ok).toBe(true);
      expect(body.capabilities.awardSearch).toBe(true);
    });
  });

  describe('GET /v1/me', () => {
    it('reports the acting user and what the server can do', async () => {
      const { status, body } = await api<MeBody>('GET', '/v1/me');
      expect(status).toBe(200);
      expect(body.user.id).toBe(userId);
      expect(body.capabilities).toEqual({
        awardSearch: true,
        llmSummaries: false,
        email: false,
      });
    });
  });

  describe('GET /v1/programs', () => {
    it('serves the programme list a client would need to build a picker', async () => {
      const { status, body } = await api<{
        programs: { key: string; name: string; bookUrl: string }[];
        carriers: Record<string, string>;
      }>('GET', '/v1/programs');
      expect(status).toBe(200);
      expect(body.programs.some((program) => program.key === 'united')).toBe(true);
      expect(body.carriers.NH).toBe('ANA');
    });
  });

  describe('GET /v1/regions', () => {
    it('serves regions already resolved to airports', async () => {
      const { status, body } = await api<RegionsBody>('GET', '/v1/regions');
      expect(status).toBe(200);
      const japan = body.regions.find((region) => region.key === 'japan');
      expect(japan?.airports).toContain('HND');
      expect(body.holidays).toContain('golden-week');
    });
  });

  describe('GET /v1/providers', () => {
    it('reports usable sources and why the others are not', async () => {
      const { status, body } = await api<ProvidersBody>('GET', '/v1/providers');
      expect(status).toBe(200);
      expect(body.providers).toContainEqual({
        id: 'fixture',
        displayName: 'Fixture (generated sample data)',
        available: true,
      });
      expect(body.providers).toContainEqual({
        id: 'seats-aero',
        displayName: 'Seats.aero',
        available: false,
        reason: 'SEATS_API_KEY not set',
      });
    });
  });

  describe('GET /v1/search-jobs/:id/preview', () => {
    it('shows the airports and dates a job will really search', async () => {
      const { body: job } = await api<SearchJobResource>('POST', '/v1/search-jobs', {
        name: 'Bay Area to Japan',
        originRegions: ['bay-area'],
        destinationRegions: ['tokyo'],
        cabins: ['J'],
        dateWindows: [{ kind: 'range', start: '2026-10-01', end: '2026-10-07' }],
      });

      const { status, body } = await api<PreviewBody>(
        'GET',
        `/v1/search-jobs/${job.id}/preview`,
      );
      expect(status).toBe(200);
      expect(body.problems).toEqual([]);
      expect(body.queries).toBe(1);
      expect(body.days).toBe(7);
      expect(body.searches[0]?.origins).toEqual(['OAK', 'SFO', 'SJC']);
      expect(body.searches[0]?.destinations).toEqual(['HND', 'NRT']);
      // One provider batching the whole window into a single request.
      expect(body.estimatedCallsPerRun).toBe(1);
    });

    it('explains a job that would search nothing rather than reporting success', async () => {
      const { body: job } = await api<SearchJobResource>('POST', '/v1/search-jobs', {
        name: 'Misconfigured',
        destinationRegions: ['tokyo'],
        dateWindows: [{ kind: 'range', start: '2020-01-01', end: '2020-01-10' }],
      });

      const { body } = await api<PreviewBody>('GET', `/v1/search-jobs/${job.id}/preview`);
      expect(body.queries).toBe(0);
      expect(body.problems).toContain('no origin airports after expansion');
      expect(body.problems.some((problem) => problem.includes('past'))).toBe(true);
    });

    it('404s for another user\u2019s job', async () => {
      const { body: job } = await api<SearchJobResource>('POST', '/v1/search-jobs', {
        name: 'Mine',
      });
      listenAs(otherUserId);
      const { status } = await api<ApiErrorBody>('GET', `/v1/search-jobs/${job.id}/preview`);
      expect(status).toBe(404);
    });
  });

  describe('preferences', () => {
    it('returns schema defaults before anything is set', async () => {
      const { body } = await api<PreferencesResource>('GET', '/v1/preferences');
      expect(body.cabins).toEqual(['J', 'F']);
      expect(body.minScore).toBe(0);
    });

    it('patches only the supplied fields', async () => {
      await api<PreferencesResource>('PATCH', '/v1/preferences', {
        home: { airports: ['sfo'], regions: ['Bay-Area'] },
      });
      const { body } = await api<PreferencesResource>('PATCH', '/v1/preferences', { minScore: 75 });
      // Airport and region keys are normalised on the way in.
      expect(body.home).toEqual({ airports: ['SFO'], regions: ['bay-area'] });
      expect(body.minScore).toBe(75);
      expect(body.cabins).toEqual(['J', 'F']);
    });

    it('rejects an unknown field instead of silently dropping it', async () => {
      const { status, body } = await api<ApiErrorBody>('PATCH', '/v1/preferences', { minSocre: 75 });
      expect(status).toBe(400);
      expect(body.error.code).toBe('validation_failed');
    });

    it.each([
      ['a malformed airport code', { home: { airports: ['SFOO'], regions: [] } }],
      ['an out-of-range score', { minScore: 101 }],
      ['an invalid cron expression', { defaultSchedule: 'every hour please' }],
      ['an unknown loyalty program', { programs: ['untied'] }],
      ['a backwards date range', { dateWindows: [{ kind: 'range', start: '2026-10-05', end: '2026-10-01' }] }],
    ])('rejects %s', async (_label, patch) => {
      const { status, body } = await api<ApiErrorBody>('PATCH', '/v1/preferences', patch);
      expect(status).toBe(400);
      expect(body.error.fields ?? []).not.toHaveLength(0);
    });
  });

  describe('search jobs', () => {
    it('creates a job and reports what it still needs', async () => {
      const { status, body } = await api<SearchJobResource>('POST', '/v1/search-jobs', { name: 'Japan' });
      expect(status).toBe(201);
      expect(body.name).toBe('Japan');
      // Nothing is configured yet, so the job is saved but not runnable.
      expect(body.problems.length).toBeGreaterThan(0);
      expect(body.inherited).toContain('minScore');
    });

    it('presents overrides and effective values separately', async () => {
      await api<PreferencesResource>('PATCH', '/v1/preferences', {
        home: { airports: ['SFO'], regions: [] },
        destinations: { airports: ['HND'], regions: [] },
        dateWindows: [{ kind: 'flexible', around: '2026-10-01', plusMinusDays: 3 }],
      });
      const { body } = await api<SearchJobResource>('POST', '/v1/search-jobs', {
        name: 'Japan',
        originAirports: ['LAX'],
      });

      expect(body.overrides.originAirports).toEqual(['LAX']);
      expect(body.overrides.destinationAirports).toBeNull();
      expect(body.effective.origins.airports).toEqual(['LAX']);
      expect(body.effective.destinations.airports).toEqual(['HND']);
      expect(body.inherited).toContain('destinationAirports');
      expect(body.inherited).not.toContain('originAirports');
      expect(body.problems).toEqual([]);
    });

    it('clears an override back to inheriting when sent null', async () => {
      await api<PreferencesResource>('PATCH', '/v1/preferences', { minScore: 40 });
      const created = await api<SearchJobResource>('POST', '/v1/search-jobs', { name: 'Japan', minScore: 90 });
      expect(created.body.effective.minScore).toBe(90);

      const updated = await api<SearchJobResource>('PATCH', `/v1/search-jobs/${created.body.id}`, {
        minScore: null,
      });
      expect(updated.body.overrides.minScore).toBeNull();
      expect(updated.body.effective.minScore).toBe(40);
      expect(updated.body.inherited).toContain('minScore');
    });

    it('distinguishes an empty override from an absent one', async () => {
      await api<PreferencesResource>('PATCH', '/v1/preferences', { programs: ['United'] });
      const created = await api<SearchJobResource>('POST', '/v1/search-jobs', { name: 'Any', programs: [] });
      expect(created.body.effective.programs).toEqual([]);
      expect(created.body.inherited).not.toContain('programs');
    });

    it('lists, fetches, updates and deletes', async () => {
      const created = await api<SearchJobResource>('POST', '/v1/search-jobs', { name: 'Japan' });
      const id = created.body.id;

      expect((await api<SearchJobListBody>('GET', '/v1/search-jobs')).body.searchJobs).toHaveLength(1);
      expect((await api<SearchJobResource>('GET', `/v1/search-jobs/${id}`)).body.name).toBe('Japan');

      const renamed = await api<SearchJobResource>('PATCH', `/v1/search-jobs/${id}`, { name: 'Japan J/F' });
      expect(renamed.body.name).toBe('Japan J/F');

      expect((await api<null>('DELETE', `/v1/search-jobs/${id}`)).status).toBe(204);
      expect((await api<ApiErrorBody>('GET', `/v1/search-jobs/${id}`)).status).toBe(404);
    });

    it('rejects a job with no name', async () => {
      const { status } = await api<ApiErrorBody>('POST', '/v1/search-jobs', { name: '  ' });
      expect(status).toBe(400);
    });

    it('returns 400 rather than 404 for a malformed id', async () => {
      const { status, body } = await api<ApiErrorBody>('GET', '/v1/search-jobs/not-a-uuid');
      expect(status).toBe(400);
      expect(body.error.code).toBe('validation_failed');
    });
  });

  describe('user scoping', () => {
    it('does not expose a job belonging to another user', async () => {
      const theirs = await memory.createSearchJob(otherUserId, { name: 'Theirs' });

      expect((await api<ApiErrorBody>('GET', `/v1/search-jobs/${theirs.id}`)).status).toBe(404);
      expect((await api<ApiErrorBody>('PATCH', `/v1/search-jobs/${theirs.id}`, { name: 'x' })).status).toBe(404);
      expect((await api<ApiErrorBody>('DELETE', `/v1/search-jobs/${theirs.id}`)).status).toBe(404);
      expect((await api<SearchJobListBody>('GET', '/v1/search-jobs')).body.searchJobs).toEqual([]);
    });

    it('follows the resolver when the acting user changes', async () => {
      await memory.createSearchJob(otherUserId, { name: 'Theirs' });
      listenAs(otherUserId);
      const { body } = await api<SearchJobListBody>('GET', '/v1/search-jobs');
      expect(body.searchJobs.map((job) => job.name)).toEqual(['Theirs']);
    });
  });

  /**
   * This app is built without the agent side wired in, which is a supported
   * deployment: the API can be served by a process that runs no browser. What
   * matters is that it says so rather than pretending to have started a run.
   */
  describe('without agents wired in', () => {
    it.each([
      ['GET', '/v1/runs'],
      ['GET', '/v1/findings'],
      ['GET', '/v1/notifications'],
    ])('refuses %s %s with a reason', async (method, path) => {
      const { status, body } = await api<ApiErrorBody>(method, path);
      expect(status).toBe(503);
      expect(body.error.code).toBe('unavailable');
    });

    it('refuses to start a run', async () => {
      const job = await memory.createSearchJob(userId, { name: 'Tokyo' });
      const { status } = await api<ApiErrorBody>('POST', `/v1/search-jobs/${job.id}/run`);
      expect(status).toBe(503);
    });
  });

  describe('error handling', () => {
    it('returns a structured 404 for an unknown route', async () => {
      const { status, body } = await api<ApiErrorBody>('GET', '/v1/nope');
      expect(status).toBe(404);
      expect(body.error.code).toBe('not_found');
    });

    it('returns a structured 400 for malformed JSON', async () => {
      const response = await fetch(`${base}/v1/preferences`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: '{ not json',
      });
      expect(response.status).toBe(400);
      expect(((await response.json()) as ApiErrorBody).error.code).toBe('malformed_json');
    });

    it('returns 413 rather than 500 for an oversized body', async () => {
      const response = await fetch(`${base}/v1/preferences`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ programs: ['x'.repeat(1024 * 1024 * 2)] }),
      });
      expect(response.status).toBe(413);
      expect(((await response.json()) as ApiErrorBody).error.code).toBe('payload_too_large');
    });
  });
});

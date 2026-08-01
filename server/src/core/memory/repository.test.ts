/**
 * Integration tests against a real Postgres. Inheritance is unit-tested
 * separately; what matters here is that the storage layer preserves the
 * null-versus-absent distinction those rules depend on, and that user scoping
 * actually holds.
 *
 * Skipped when TEST_DATABASE_URL is unset so `npm test` stays runnable without
 * Docker. `npm run test:db` starts the database and sets it.
 */

import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { createDatabase } from '../../db/client.js';
import { runMigrations } from '../../db/migrate.js';
import { MemoryRepository } from './repository.js';
import { seedLocalUser, LOCAL_USER_EMAIL } from './seed.js';

const connectionString = process.env.TEST_DATABASE_URL;

describe.skipIf(connectionString === undefined)('MemoryRepository', () => {
  const handle = createDatabase(connectionString ?? '');
  const repository = new MemoryRepository(handle.db);
  let userId: string;
  let otherUserId: string;

  afterAll(async () => {
    await handle.close();
  });

  beforeEach(async () => {
    await runMigrations(handle.db);
    await handle.db.execute(sql`truncate table users cascade`);
    userId = (await seedLocalUser(repository)).id;
    otherUserId = (await repository.ensureUser('other@localhost')).id;
  });

  describe('ensureUser', () => {
    it('is idempotent', async () => {
      const again = await seedLocalUser(repository);
      expect(again.id).toBe(userId);
      expect(await repository.countUsers()).toBe(2);
    });

    it('gives every new user preferences to inherit from', async () => {
      expect((await repository.getPreferences(userId)).userId).toBe(userId);
    });

    it('seeds a stable identity that does not track mail settings', async () => {
      const user = await repository.getUser(userId);
      expect(user?.email).toBe(LOCAL_USER_EMAIL);
    });
  });

  describe('preferences', () => {
    it('reads schema defaults rather than a duplicated copy in TypeScript', async () => {
      const prefs = await repository.getPreferences(userId);
      expect(prefs.cabins).toEqual(['J', 'F']);
      expect(prefs.defaultSchedule).toBe('0 * * * *');
      expect(prefs.minScore).toBe(60);
      expect(prefs.maxNotificationsPerRun).toBe(5);
      expect(prefs.cooldownHours).toBe(24);
      expect(prefs.home).toEqual({ airports: [], regions: [] });
    });

    it('updates only the supplied fields', async () => {
      await repository.updatePreferences(userId, {
        home: { airports: ['SFO', 'SJC'], regions: ['bay-area'] },
      });
      const prefs = await repository.updatePreferences(userId, { minScore: 80 });
      expect(prefs.home.airports).toEqual(['SFO', 'SJC']);
      expect(prefs.minScore).toBe(80);
      expect(prefs.cabins).toEqual(['J', 'F']);
    });

    it('round-trips structured date windows', async () => {
      const dateWindows = [
        { kind: 'flexible' as const, around: '2026-10-01', plusMinusDays: 3 },
        { kind: 'holiday' as const, name: 'thanksgiving', padDays: 2 },
      ];
      await repository.updatePreferences(userId, { dateWindows });
      expect((await repository.getPreferences(userId)).dateWindows).toEqual(dateWindows);
    });

    it('keeps preferences separate between users', async () => {
      await repository.updatePreferences(userId, { minScore: 10 });
      expect((await repository.getPreferences(otherUserId)).minScore).toBe(60);
    });
  });

  describe('search jobs', () => {
    it('stores unset fields as null so they inherit', async () => {
      const job = await repository.createSearchJob(userId, { name: 'Japan' });
      expect(job.originAirports).toBeNull();
      expect(job.cabins).toBeNull();
      expect(job.minScore).toBeNull();

      const resolved = await repository.resolveSearchJob(userId, job.id);
      expect(resolved?.minScore).toBe(60);
      expect(resolved?.inherited).toContain('minScore');
    });

    // The distinction that survives a database round trip or the design fails.
    it('keeps an explicit empty override distinct from unset', async () => {
      const job = await repository.createSearchJob(userId, { name: 'Anywhere', programs: [] });
      expect(job.programs).toEqual([]);

      await repository.updatePreferences(userId, { programs: ['united'] });
      const resolved = await repository.resolveSearchJob(userId, job.id);
      expect(resolved?.programs).toEqual([]);
      expect(resolved?.inherited).not.toContain('programs');
    });

    it('leaves untouched columns alone on update', async () => {
      const job = await repository.createSearchJob(userId, {
        name: 'Japan',
        originAirports: ['SFO'],
        minScore: 90,
      });
      const updated = await repository.updateSearchJob(userId, job.id, { name: 'Japan J/F' });
      expect(updated?.name).toBe('Japan J/F');
      expect(updated?.originAirports).toEqual(['SFO']);
      expect(updated?.minScore).toBe(90);
    });

    it('clears a field back to inheriting when explicitly set to null', async () => {
      const job = await repository.createSearchJob(userId, { name: 'Japan', minScore: 90 });
      const updated = await repository.updateSearchJob(userId, job.id, { minScore: null });
      expect(updated?.minScore).toBeNull();

      const resolved = await repository.resolveSearchJob(userId, job.id);
      expect(resolved?.minScore).toBe(60);
      expect(resolved?.inherited).toContain('minScore');
    });

    it('propagates a preference change to jobs that never changed', async () => {
      const job = await repository.createSearchJob(userId, { name: 'Japan' });
      await repository.updatePreferences(userId, {
        home: { airports: ['SFO'], regions: [] },
        destinations: { airports: ['HND'], regions: [] },
      });
      const resolved = await repository.resolveSearchJob(userId, job.id);
      expect(resolved?.origins.airports).toEqual(['SFO']);
      expect(resolved?.destinations.airports).toEqual(['HND']);
    });
  });

  describe('user scoping', () => {
    it('hides a job belonging to someone else from read, update and delete', async () => {
      const job = await repository.createSearchJob(otherUserId, { name: 'Not yours' });

      expect(await repository.getSearchJob(userId, job.id)).toBeNull();
      expect(await repository.resolveSearchJob(userId, job.id)).toBeNull();
      expect(await repository.updateSearchJob(userId, job.id, { name: 'hijacked' })).toBeNull();
      expect(await repository.deleteSearchJob(userId, job.id)).toBe(false);

      expect((await repository.getSearchJob(otherUserId, job.id))?.name).toBe('Not yours');
    });

    it('lists only jobs belonging to the requesting user', async () => {
      await repository.createSearchJob(userId, { name: 'Mine' });
      await repository.createSearchJob(otherUserId, { name: 'Theirs' });
      const mine = await repository.listSearchJobs(userId);
      expect(mine.map((job) => job.name)).toEqual(['Mine']);
    });

    it('cascades job deletion when the owning user is removed', async () => {
      await repository.createSearchJob(otherUserId, { name: 'Theirs' });
      await handle.db.execute(sql`delete from users where id = ${otherUserId}`);
      expect(await repository.listSearchJobs(otherUserId)).toEqual([]);
    });
  });

  describe('listEnabledResolvedSearchJobs', () => {
    it('spans users and resolves each against its own owner', async () => {
      await repository.updatePreferences(userId, { minScore: 10 });
      await repository.updatePreferences(otherUserId, { minScore: 90 });
      await repository.createSearchJob(userId, { name: 'Mine' });
      await repository.createSearchJob(otherUserId, { name: 'Theirs' });

      const jobs = await repository.listEnabledResolvedSearchJobs();
      expect(jobs).toHaveLength(2);
      expect(jobs.find((job) => job.name === 'Mine')?.minScore).toBe(10);
      expect(jobs.find((job) => job.name === 'Theirs')?.minScore).toBe(90);
    });

    it('omits disabled jobs', async () => {
      await repository.createSearchJob(userId, { name: 'On' });
      await repository.createSearchJob(userId, { name: 'Off', enabled: false });
      const jobs = await repository.listEnabledResolvedSearchJobs();
      expect(jobs.map((job) => job.name)).toEqual(['On']);
    });

    it('still returns a job whose owner lost their preference row', async () => {
      const job = await repository.createSearchJob(userId, { name: 'Orphan' });
      await handle.db.execute(sql`delete from preferences where user_id = ${userId}`);
      const jobs = await repository.listEnabledResolvedSearchJobs();
      expect(jobs.map((entry) => entry.id)).toContain(job.id);
    });
  });

  describe('markRan', () => {
    it('records the run time for scheduler staleness checks', async () => {
      const job = await repository.createSearchJob(userId, { name: 'Japan' });
      const at = new Date('2026-06-01T12:00:00Z');
      await repository.markRan(job.id, at);
      expect((await repository.getSearchJob(userId, job.id))?.lastRunAt).toEqual(at);
    });
  });
});

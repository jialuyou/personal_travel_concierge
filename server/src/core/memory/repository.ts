/**
 * Persistence for the memory layer.
 *
 * Every read and write is scoped by userId, including the ones that are
 * trivially single-user today. That is the seam real authentication plugs
 * into: swapping the hardcoded local user for a session subject should not
 * require revisiting a single query.
 */

import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { preferences, searchJobs, users } from '../../db/schema.js';
import { resolveSearchJob } from './inheritance.js';
import type {
  Preferences,
  PreferencesInput,
  ResolvedSearchJob,
  SearchJob,
  SearchJobInput,
  SearchJobUpdate,
} from './model.js';

export interface User {
  id: string;
  email: string;
  displayName: string | null;
  createdAt: Date;
}

type PreferenceRow = typeof preferences.$inferSelect;
type SearchJobRow = typeof searchJobs.$inferSelect;

/**
 * Preferences are stored flat but consumed as grouped selections, since
 * "where I fly from" is one idea even though it is two columns.
 */
function toPreferences(row: PreferenceRow): Preferences {
  return {
    userId: row.userId,
    home: { airports: row.homeAirports, regions: row.homeRegions },
    destinations: { airports: row.destinationAirports, regions: row.destinationRegions },
    cabins: row.cabins,
    programs: row.programs,
    dateWindows: row.dateWindows,
    defaultSchedule: row.defaultSchedule,
    minScore: row.minScore,
    cooldownHours: row.cooldownHours,
    directOnly: row.directOnly,
    maxStops: row.maxStops,
    maxCashCents: row.maxCashCents,
    saverOnly: row.saverOnly,
    updatedAt: row.updatedAt,
  };
}

function toSearchJob(row: SearchJobRow): SearchJob {
  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    enabled: row.enabled,
    originAirports: row.originAirports,
    originRegions: row.originRegions,
    destinationAirports: row.destinationAirports,
    destinationRegions: row.destinationRegions,
    cabins: row.cabins,
    programs: row.programs,
    dateWindows: row.dateWindows,
    schedule: row.schedule,
    minScore: row.minScore,
    cooldownHours: row.cooldownHours,
    directOnly: row.directOnly,
    maxStops: row.maxStops,
    maxCashCents: row.maxCashCents,
    saverOnly: row.saverOnly,
    lastRunAt: row.lastRunAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Copies only the keys the caller actually supplied. An absent key leaves the
 * column alone, while an explicit null clears it back to inheriting — a
 * distinction a plain spread would lose.
 */
function definedOnly<T extends object>(input: T): Partial<T> {
  const patch: Partial<T> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined) patch[key as keyof T] = value as T[keyof T];
  }
  return patch;
}

export class MemoryRepository {
  constructor(private readonly db: Database) {}

  // ── Identity ───────────────────────────────────────────────────────────────

  /**
   * Idempotently returns the user for an address, creating them and their
   * preference row together so no code path ever sees a user without
   * preferences to inherit from.
   */
  async ensureUser(email: string, displayName?: string): Promise<User> {
    const existing = await this.db.select().from(users).where(eq(users.email, email)).limit(1);
    const user =
      existing[0] ??
      (
        await this.db
          .insert(users)
          .values(displayName === undefined ? { email } : { email, displayName })
          .returning()
      )[0];

    if (user === undefined) throw new Error(`failed to create user ${email}`);

    await this.db.insert(preferences).values({ userId: user.id }).onConflictDoNothing();
    return user;
  }

  async getUser(userId: string): Promise<User | null> {
    const rows = await this.db.select().from(users).where(eq(users.id, userId)).limit(1);
    return rows[0] ?? null;
  }

  // ── Preferences ────────────────────────────────────────────────────────────

  /**
   * Always returns a row, creating one from the column defaults if absent.
   * Defaults live only in the schema, so there is no second copy in TypeScript
   * to drift away from it.
   */
  async getPreferences(userId: string): Promise<Preferences> {
    await this.db.insert(preferences).values({ userId }).onConflictDoNothing();
    const rows = await this.db
      .select()
      .from(preferences)
      .where(eq(preferences.userId, userId))
      .limit(1);
    const row = rows[0];
    if (row === undefined) throw new Error(`no such user: ${userId}`);
    return toPreferences(row);
  }

  async updatePreferences(userId: string, input: PreferencesInput): Promise<Preferences> {
    await this.getPreferences(userId);

    const patch = definedOnly({
      homeAirports: input.home?.airports,
      homeRegions: input.home?.regions,
      destinationAirports: input.destinations?.airports,
      destinationRegions: input.destinations?.regions,
      cabins: input.cabins,
      programs: input.programs,
      dateWindows: input.dateWindows,
      defaultSchedule: input.defaultSchedule,
      minScore: input.minScore,
      cooldownHours: input.cooldownHours,
      directOnly: input.directOnly,
      maxStops: input.maxStops,
      maxCashCents: input.maxCashCents,
      saverOnly: input.saverOnly,
    });

    const updated = await this.db
      .update(preferences)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(preferences.userId, userId))
      .returning();

    const row = updated[0];
    if (row === undefined) throw new Error(`no such user: ${userId}`);
    return toPreferences(row);
  }

  // ── Search jobs ────────────────────────────────────────────────────────────

  async createSearchJob(userId: string, input: SearchJobInput): Promise<SearchJob> {
    const rows = await this.db
      .insert(searchJobs)
      // `name` is restated because definedOnly widens every key to optional,
      // while the insert requires it.
      .values({ ...definedOnly(input), userId, name: input.name })
      .returning();
    const row = rows[0];
    if (row === undefined) throw new Error('failed to create search job');
    return toSearchJob(row);
  }

  async getSearchJob(userId: string, id: string): Promise<SearchJob | null> {
    const rows = await this.db
      .select()
      .from(searchJobs)
      .where(and(eq(searchJobs.userId, userId), eq(searchJobs.id, id)))
      .limit(1);
    const row = rows[0];
    return row === undefined ? null : toSearchJob(row);
  }

  async listSearchJobs(userId: string): Promise<SearchJob[]> {
    const rows = await this.db
      .select()
      .from(searchJobs)
      .where(eq(searchJobs.userId, userId))
      .orderBy(asc(searchJobs.createdAt));
    return rows.map(toSearchJob);
  }

  async updateSearchJob(
    userId: string,
    id: string,
    input: SearchJobUpdate,
  ): Promise<SearchJob | null> {
    const patch = definedOnly(input);
    if (Object.keys(patch).length === 0) return this.getSearchJob(userId, id);

    const rows = await this.db
      .update(searchJobs)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(searchJobs.userId, userId), eq(searchJobs.id, id)))
      .returning();
    const row = rows[0];
    return row === undefined ? null : toSearchJob(row);
  }

  async deleteSearchJob(userId: string, id: string): Promise<boolean> {
    const rows = await this.db
      .delete(searchJobs)
      .where(and(eq(searchJobs.userId, userId), eq(searchJobs.id, id)))
      .returning({ id: searchJobs.id });
    return rows.length > 0;
  }

  /** Records that a job ran, so the scheduler can reason about staleness. */
  async markRan(id: string, at: Date = new Date()): Promise<void> {
    await this.db.update(searchJobs).set({ lastRunAt: at }).where(eq(searchJobs.id, id));
  }

  // ── Resolved views ─────────────────────────────────────────────────────────

  async resolveSearchJob(userId: string, id: string): Promise<ResolvedSearchJob | null> {
    const job = await this.getSearchJob(userId, id);
    if (job === null) return null;
    return resolveSearchJob(job, await this.getPreferences(userId));
  }

  async listResolvedSearchJobs(userId: string): Promise<ResolvedSearchJob[]> {
    const [jobs, prefs] = await Promise.all([
      this.listSearchJobs(userId),
      this.getPreferences(userId),
    ]);
    return jobs.map((job) => resolveSearchJob(job, prefs));
  }

  /**
   * Every enabled job across all users, resolved. The scheduler works from
   * this rather than per-user queries so adding users never means adding
   * scheduler passes.
   */
  async listEnabledResolvedSearchJobs(): Promise<ResolvedSearchJob[]> {
    const jobs = await this.db
      .select()
      .from(searchJobs)
      .where(eq(searchJobs.enabled, true))
      .orderBy(asc(searchJobs.createdAt));
    if (jobs.length === 0) return [];

    const userIds = [...new Set(jobs.map((job) => job.userId))];
    // Self-healing: a job whose owner somehow lacks a preference row would
    // otherwise vanish from scheduling with no visible cause.
    await this.db
      .insert(preferences)
      .values(userIds.map((userId) => ({ userId })))
      .onConflictDoNothing();

    const prefRows = await this.db
      .select()
      .from(preferences)
      .where(inArray(preferences.userId, userIds));
    const byUser = new Map(prefRows.map((row) => [row.userId, toPreferences(row)]));

    return jobs.flatMap((row) => {
      const prefs = byUser.get(row.userId);
      return prefs === undefined ? [] : [resolveSearchJob(toSearchJob(row), prefs)];
    });
  }

  /** Liveness probe for the repository, used by tests and diagnostics. */
  async countUsers(): Promise<number> {
    const rows = await this.db.select({ count: sql<number>`count(*)::int` }).from(users);
    return rows[0]?.count ?? 0;
  }
}

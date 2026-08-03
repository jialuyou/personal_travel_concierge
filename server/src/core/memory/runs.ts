/**
 * Read model for execution history.
 *
 * Separate from MemoryRepository, which owns configuration. These are the
 * questions asked after the fact — what ran, what did it find — and they are
 * read-only by construction: nothing here can alter a run's record of itself.
 *
 * Scoped by user throughout, for the same reason everything else is: the seam
 * real authentication plugs into should already exist everywhere it is needed.
 */

import { and, desc, eq, inArray } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { notifications, offerChanges, offers, runs, searchJobs } from '../../db/schema.js';
import type { ChangeDetailRow } from '../detection/store.js';

export interface RunSummary {
  id: string;
  searchJobId: string;
  searchJobName: string | null;
  agentId: string;
  status: 'running' | 'succeeded' | 'failed' | 'skipped_quota';
  startedAt: Date;
  finishedAt: Date | null;
  offersSeen: number;
  changesDetected: number;
  notificationsSent: number;
  providerCallsUsed: number;
  /** Non-fatal trouble, e.g. one provider blocked while another worked. */
  problems: string[];
  error: string | null;
}

export class RunReader {
  constructor(private readonly db: Database) {}

  async list(userId: string, limit = 20): Promise<RunSummary[]> {
    return this.#select().where(eq(runs.userId, userId)).orderBy(desc(runs.startedAt)).limit(limit);
  }

  async get(userId: string, id: string): Promise<RunSummary | null> {
    const rows = await this.#select()
      .where(and(eq(runs.userId, userId), eq(runs.id, id)))
      .limit(1);
    return rows[0] ?? null;
  }

  /** What one run found, newest first. */
  async findingsOf(userId: string, runId: string): Promise<ChangeDetailRow[]> {
    return this.#findings().where(and(eq(offerChanges.userId, userId), eq(offerChanges.runId, runId)));
  }

  /**
   * The latest finds across every run, which is the useful view when catching
   * up rather than debugging a particular execution. Withdrawals are left out:
   * they are kept for history, not for reading.
   */
  async recentFindings(userId: string, limit = 50): Promise<ChangeDetailRow[]> {
    return this.#findings()
      .where(
        and(
          eq(offerChanges.userId, userId),
          inArray(offerChanges.kind, ['new', 'cheaper', 'more_seats', 'better_cabin']),
        ),
      )
      .limit(limit);
  }

  async recentNotifications(userId: string, limit = 20): Promise<NotificationSummary[]> {
    return this.db
      .select({
        id: notifications.id,
        runId: notifications.runId,
        channelType: notifications.channelType,
        subject: notifications.subject,
        body: notifications.body,
        summaryModel: notifications.summaryModel,
        sentAt: notifications.sentAt,
      })
      .from(notifications)
      .where(eq(notifications.userId, userId))
      .orderBy(desc(notifications.sentAt))
      .limit(limit);
  }

  #select() {
    return this.db
      .select({
        id: runs.id,
        searchJobId: runs.searchJobId,
        searchJobName: searchJobs.name,
        agentId: runs.agentId,
        status: runs.status,
        startedAt: runs.startedAt,
        finishedAt: runs.finishedAt,
        offersSeen: runs.offersSeen,
        changesDetected: runs.changesDetected,
        notificationsSent: runs.notificationsSent,
        providerCallsUsed: runs.providerCallsUsed,
        problems: runs.problems,
        error: runs.error,
      })
      .from(runs)
      .leftJoin(searchJobs, eq(runs.searchJobId, searchJobs.id))
      .$dynamic();
  }

  #findings() {
    return this.db
      .select({
        id: offerChanges.id,
        kind: offerChanges.kind,
        previousMileage: offerChanges.previousMileage,
        newMileage: offerChanges.newMileage,
        newSeats: offerChanges.newSeats,
        detectedAt: offerChanges.detectedAt,
        provider: offers.provider,
        program: offers.program,
        origin: offers.origin,
        destination: offers.destination,
        flightDate: offers.flightDate,
        cabin: offers.cabin,
        mileageCost: offers.mileageCost,
        taxesCents: offers.taxesCents,
        remainingSeats: offers.remainingSeats,
        direct: offers.direct,
        airlines: offers.airlines,
        legs: offers.legs,
        fidelity: offers.fidelity,
        fareLabel: offers.fareLabel,
      })
      .from(offerChanges)
      .innerJoin(offers, eq(offerChanges.offerId, offers.id))
      .orderBy(desc(offerChanges.detectedAt))
      .$dynamic();
  }
}

export interface NotificationSummary {
  id: string;
  runId: string | null;
  channelType: string;
  subject: string;
  body: string;
  summaryModel: string | null;
  sentAt: Date;
}

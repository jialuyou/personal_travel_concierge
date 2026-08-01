/**
 * The event log, in Postgres.
 *
 * Every published event is written before any subscriber sees it, so a crash
 * between "award found" and "email sent" leaves a row that says so. Nothing
 * replays these yet, but the record has to exist first for replay to ever be
 * possible — an event that was never written cannot be recovered later.
 */

import { eq } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { events } from '../../db/schema.js';
import type { Logger } from '../../logger.js';
import type { EventStore } from './bus.js';
import type { DomainEvent } from './types.js';

export class DatabaseEventStore implements EventStore {
  constructor(
    private readonly db: Database,
    private readonly log: Logger,
  ) {}

  async append(event: DomainEvent): Promise<void> {
    try {
      await this.db.insert(events).values({
        id: event.id,
        type: event.type,
        userId: event.userId,
        payload: event.payload as Record<string, unknown>,
        occurredAt: event.occurredAt,
      });
    } catch (error: unknown) {
      // Losing the audit trail must not lose the work. A search that found
      // something real should still notify even if the log write failed.
      this.log.error({ err: error, type: event.type }, 'failed to append event');
    }
  }

  async markProcessed(eventId: string, error?: string): Promise<void> {
    try {
      await this.db
        .update(events)
        .set({ processedAt: new Date(), error: error ?? null })
        .where(eq(events.id, eventId));
    } catch (failure: unknown) {
      this.log.error({ err: failure, eventId }, 'failed to mark event processed');
    }
  }
}

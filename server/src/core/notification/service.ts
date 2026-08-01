/**
 * Turns surfaced opportunities into delivered messages.
 *
 * A subscriber, never a callee. The search agent publishes what it found and is
 * finished; nothing in the search path knows whether email is configured, which
 * is what lets Telegram or push arrive later as a new channel rather than a
 * change to searching.
 *
 * One message per run rather than one per find. A run that turns up six awards
 * is one thing worth reading, and six emails is how a useful alert becomes an
 * ignored one.
 */

import { and, eq } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { notificationChannels, notifications, runs, searchJobs } from '../../db/schema.js';
import type { Logger } from '../../logger.js';
import type { EventBus } from '../events/bus.js';
import type { DetectionStore } from '../detection/store.js';
import type { LlmProvider } from '../reasoning/llm.js';
import type { NotificationChannel } from './channel.js';
import { composeDigest } from './digest.js';
import { writeIntro } from './intro.js';

export interface NotificationServiceOptions {
  db: Database;
  bus: EventBus;
  detection: DetectionStore;
  channels: readonly NotificationChannel[];
  log: Logger;
  /** Optional: upgrades the opening line from templated to written prose. */
  llm?: LlmProvider | undefined;
  now?: () => Date;
}

export class NotificationService {
  readonly #db: Database;
  readonly #bus: EventBus;
  readonly #detection: DetectionStore;
  readonly #channels: readonly NotificationChannel[];
  readonly #log: Logger;
  readonly #llm: LlmProvider | undefined;
  readonly #now: () => Date;

  constructor(options: NotificationServiceOptions) {
    this.#db = options.db;
    this.#bus = options.bus;
    this.#detection = options.detection;
    this.#channels = options.channels;
    this.#log = options.log;
    this.#llm = options.llm;
    this.#now = options.now ?? ((): Date => new Date());
  }

  /** Returns an unsubscribe function, so tests can tear down cleanly. */
  start(): () => void {
    return this.#bus.subscribe('award.opportunities.surfaced', async (event) => {
      if (event.userId === null) return;
      await this.deliver({
        userId: event.userId,
        runId: event.payload.runId,
        offerChangeIds: event.payload.offerChangeIds,
      });
    });
  }

  async deliver(input: {
    userId: string;
    runId: string;
    offerChangeIds: readonly string[];
  }): Promise<void> {
    if (input.offerChangeIds.length === 0) return;

    const changes = await this.#detection.describe(input.offerChangeIds);
    if (changes.length === 0) return;

    const targets = await this.#db
      .select()
      .from(notificationChannels)
      .where(
        and(
          eq(notificationChannels.userId, input.userId),
          eq(notificationChannels.enabled, true),
        ),
      );

    if (targets.length === 0 || this.#channels.length === 0) {
      // Not an error: the results are still recorded and served over the API.
      // Saying so plainly beats a silent no-op when email is not set up.
      this.#log.info(
        { changes: changes.length },
        'opportunities found but no notification channel is configured',
      );
      return;
    }

    const jobName = await this.#jobNameFor(input.runId);
    const intro = await writeIntro(this.#llm, changes, this.#log);
    const message = composeDigest(changes, {
      jobName,
      ...(intro === null ? {} : { intro }),
    });

    const sentAt = this.#now();
    let delivered = 0;

    for (const target of targets) {
      const channel = this.#channels.find((candidate) => candidate.type === target.type);
      if (channel === undefined) {
        this.#log.warn({ type: target.type }, 'no implementation for configured channel');
        continue;
      }

      try {
        await channel.send(message, target.config);
        delivered += 1;
        const saved = await this.#db
          .insert(notifications)
          .values({
            userId: input.userId,
            runId: input.runId,
            channelType: channel.type,
            subject: message.subject,
            body: message.body,
            summaryModel: intro === null ? null : (this.#llm?.model ?? null),
            offerChangeIds: [...input.offerChangeIds],
            sentAt,
          })
          .returning({ id: notifications.id });
        await this.#bus.publish('notification.sent', input.userId, {
          notificationId: saved[0]?.id ?? input.runId,
          channelType: channel.type,
        });
      } catch (error: unknown) {
        this.#log.error({ err: error, type: channel.type }, 'notification delivery failed');
        await this.#bus.publish('notification.failed', input.userId, {
          channelType: channel.type,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    if (delivered === 0) return;

    // Marked only once something actually went out, so a failed send is retried
    // on the next run rather than silently entering its cooldown.
    await this.#detection.markNotified(input.offerChangeIds, sentAt);
    await this.#db
      .update(runs)
      .set({ notificationsSent: delivered })
      .where(eq(runs.id, input.runId));
  }

  async #jobNameFor(runId: string): Promise<string> {
    const rows = await this.#db
      .select({ name: searchJobs.name })
      .from(runs)
      .innerJoin(searchJobs, eq(runs.searchJobId, searchJobs.id))
      .where(eq(runs.id, runId))
      .limit(1);
    return rows[0]?.name ?? 'award search';
  }
}

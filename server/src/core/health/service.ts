/**
 * Tells someone when the monitor stops working.
 *
 * A subscriber, like the notification service and for the same reason: an agent
 * should not have to know whether email is configured in order to admit it
 * failed. Both agents publish how their run went, healthy or not, and this
 * decides what is worth an inbox.
 *
 * The state it keeps is small and deliberately not a history — one outstanding
 * fault per job or watch, replaced as it changes and deleted when it clears.
 * What is being prevented is a fault that recurs eight times a day arriving
 * eight times a day; what is being preserved is that the first occurrence, and
 * any change in it, arrives immediately.
 */

import { and, eq } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { healthAlarms, notificationChannels } from '../../db/schema.js';
import type { Logger } from '../../logger.js';
import type { EventBus } from '../events/bus.js';
import type { NotificationChannel, NotificationMessage } from '../notification/channel.js';
import {
  composeAlarm,
  composeAllClear,
  signatureOf,
  worthRaising,
  type RaisedAlarm,
  type Trouble,
} from './alarm.js';

export interface HealthServiceOptions {
  db: Database;
  bus: EventBus;
  channels: readonly NotificationChannel[];
  log: Logger;
  /** How long an unchanged fault stays quiet before repeating itself. */
  repeatAfterMs?: number | undefined;
  now?: () => Date;
}

export class HealthService {
  readonly #db: Database;
  readonly #bus: EventBus;
  readonly #channels: readonly NotificationChannel[];
  readonly #log: Logger;
  readonly #repeatAfterMs: number | undefined;
  readonly #now: () => Date;

  constructor(options: HealthServiceOptions) {
    this.#db = options.db;
    this.#bus = options.bus;
    this.#channels = options.channels;
    this.#log = options.log;
    this.#repeatAfterMs = options.repeatAfterMs;
    this.#now = options.now ?? ((): Date => new Date());
  }

  /** Returns an unsubscribe function, so tests can tear down cleanly. */
  start(): () => void {
    return this.#bus.subscribe('monitor.health.reported', async (event) => {
      if (event.userId === null) return;
      await this.report(event.userId, {
        source: event.payload.source,
        subjectId: event.payload.subjectId,
        label: event.payload.label,
        problems: event.payload.problems,
        fatal: event.payload.fatal,
        attempted: event.payload.attempted,
        failed: event.payload.failed,
      });
    });
  }

  async report(userId: string, trouble: Trouble): Promise<void> {
    const existing = await this.#outstanding(userId, trouble);

    if (trouble.problems.length === 0) {
      await this.#clear(userId, trouble, existing);
      return;
    }

    const now = this.#now();
    const signature = signatureOf(trouble);

    // Compared against what was actually delivered, not merely what was last
    // seen. A fault nobody received counts as unheard however many times it has
    // been observed, so a bounced send is retried next run rather than serving
    // out a quiet period on the strength of a different fault's email.
    const last: RaisedAlarm | undefined =
      existing?.notifiedAt == null || existing.notifiedSignature === null
        ? undefined
        : { signature: existing.notifiedSignature, notifiedAt: existing.notifiedAt };

    const raising = worthRaising(trouble, last, { now, repeatAfterMs: this.#repeatAfterMs });
    const sent = raising ? await this.#send(userId, composeAlarm(trouble)) : false;

    await this.#remember(userId, trouble, {
      signature,
      now,
      // The fault is continuous even when its shape changes, so the clock on
      // lost coverage starts at the first failure rather than the latest one.
      brokenSince: existing?.brokenSince ?? now,
      notifiedAt: sent ? now : (existing?.notifiedAt ?? null),
      notifiedSignature: sent ? signature : (existing?.notifiedSignature ?? null),
    });

    if (raising && !sent) {
      this.#log.error(
        { source: trouble.source, label: trouble.label },
        'monitor is failing and the alarm could not be delivered',
      );
    }
  }

  /**
   * Stands down an alarm, and says so.
   *
   * Without the email, a monitor that fixed itself looks exactly like one still
   * broken and now inside its quiet period.
   */
  async #clear(userId: string, trouble: Trouble, existing: Outstanding | null): Promise<void> {
    if (existing === null) return;

    // Only owed to someone who was told there was a problem in the first place.
    if (existing.notifiedAt != null) {
      const sent = await this.#send(userId, composeAllClear(trouble, existing.brokenSince));
      if (!sent) {
        // The fault is over but the news did not get out. Keeping the row means
        // the next clean run tries again, rather than leaving someone believing
        // a monitor is still broken because the retraction was the one message
        // that failed to send.
        this.#log.warn(
          { source: trouble.source, label: trouble.label },
          'monitor recovered but the all-clear could not be delivered; will retry',
        );
        return;
      }
      this.#log.info({ source: trouble.source, label: trouble.label }, 'monitor recovered');
    }

    await this.#db.delete(healthAlarms).where(eq(healthAlarms.id, existing.id));
  }

  async #outstanding(userId: string, trouble: Trouble): Promise<Outstanding | null> {
    const rows = await this.#db
      .select()
      .from(healthAlarms)
      .where(
        and(
          eq(healthAlarms.userId, userId),
          eq(healthAlarms.source, trouble.source),
          eq(healthAlarms.subjectId, trouble.subjectId),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async #remember(
    userId: string,
    trouble: Trouble,
    state: {
      signature: string;
      now: Date;
      brokenSince: Date;
      notifiedAt: Date | null;
      notifiedSignature: string | null;
    },
  ): Promise<void> {
    const current = {
      label: trouble.label,
      signature: state.signature,
      problems: [...trouble.problems],
      fatal: trouble.fatal,
      brokenSince: state.brokenSince,
      lastSeenAt: state.now,
      notifiedAt: state.notifiedAt,
      notifiedSignature: state.notifiedSignature,
    };

    await this.#db
      .insert(healthAlarms)
      .values({ userId, source: trouble.source, subjectId: trouble.subjectId, ...current })
      .onConflictDoUpdate({
        target: [healthAlarms.userId, healthAlarms.source, healthAlarms.subjectId],
        set: current,
      });
  }

  /** True when at least one channel accepted the message. */
  async #send(userId: string, message: NotificationMessage): Promise<boolean> {
    const targets = await this.#db
      .select()
      .from(notificationChannels)
      .where(
        and(eq(notificationChannels.userId, userId), eq(notificationChannels.enabled, true)),
      );

    if (targets.length === 0 || this.#channels.length === 0) {
      this.#log.warn({ subject: message.subject }, 'monitor health alarm has nowhere to go');
      return false;
    }

    let delivered = 0;
    for (const target of targets) {
      const channel = this.#channels.find((candidate) => candidate.type === target.type);
      if (channel === undefined) continue;
      try {
        await channel.send(message, target.config);
        delivered += 1;
        await this.#bus.publish('notification.sent', userId, {
          notificationId: `health:${message.subject}`,
          channelType: channel.type,
        });
      } catch (error: unknown) {
        this.#log.error({ err: error, type: channel.type }, 'health alarm delivery failed');
      }
    }
    return delivered > 0;
  }
}

interface Outstanding {
  id: string;
  signature: string;
  brokenSince: Date;
  notifiedAt: Date | null;
  notifiedSignature: string | null;
}

/**
 * Where a user's messages go.
 *
 * Delivery targets live in the database rather than in configuration because
 * they are per-user and per-channel, and because a second user must not inherit
 * the first one's inbox. MAIL_TO is only the local owner's default, mirrored
 * into a row on startup so every send reads from one place.
 */

import { and, eq } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { notificationChannels } from '../../db/schema.js';

/**
 * Idempotent. Re-running with a new address updates the existing row instead of
 * adding a second one, so changing MAIL_TO does not quietly start sending every
 * digest twice.
 */
export async function ensureEmailChannel(
  db: Database,
  userId: string,
  address: string,
): Promise<void> {
  const existing = await db
    .select({ id: notificationChannels.id })
    .from(notificationChannels)
    .where(and(eq(notificationChannels.userId, userId), eq(notificationChannels.type, 'email')))
    .limit(1);

  const row = existing[0];
  if (row === undefined) {
    await db
      .insert(notificationChannels)
      .values({ userId, type: 'email', config: { to: address }, enabled: true });
    return;
  }

  await db
    .update(notificationChannels)
    .set({ config: { to: address }, enabled: true })
    .where(eq(notificationChannels.id, row.id));
}

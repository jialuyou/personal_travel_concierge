/**
 * The MVP has no login, but it does have an owner. Seeding gives that owner a
 * real row so every downstream table can carry a genuine foreign key instead
 * of a placeholder that a future migration would have to backfill.
 */

import type { MemoryRepository, User } from './repository.js';

/**
 * Identity is deliberately a fixed sentinel rather than the user's real
 * address. Mail settings change; if identity tracked MAIL_TO, editing it would
 * silently orphan every job under a second user. The real address is delivery
 * configuration and lives on a notification channel instead.
 */
export const LOCAL_USER_EMAIL = 'owner@localhost';

export async function seedLocalUser(repository: MemoryRepository): Promise<User> {
  return repository.ensureUser(LOCAL_USER_EMAIL, 'Local owner');
}

/**
 * Builds the mailer from configuration, in one place.
 *
 * Shared between the long-running server and the scripts that run a watch by
 * hand, so that "is email configured" cannot be answered differently by the
 * thing that sends the alerts and the thing used to test them.
 */

import type { Config } from '../../config.js';
import type { NotificationChannel } from './channel.js';
import { EmailChannel } from './email.js';

/** The email channel, or null when SMTP is not fully configured. */
export function emailChannelFrom(config: Config): NotificationChannel | null {
  if (
    config.SMTP_HOST === undefined ||
    config.SMTP_USER === undefined ||
    config.SMTP_PASS === undefined ||
    config.MAIL_FROM === undefined ||
    config.MAIL_TO === undefined
  ) {
    return null;
  }

  return new EmailChannel({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    user: config.SMTP_USER,
    pass: config.SMTP_PASS,
    from: config.MAIL_FROM,
    to: config.MAIL_TO,
  });
}

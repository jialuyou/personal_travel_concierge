/**
 * The mailer the test scripts send through, and a wrapper that remembers what
 * went out.
 *
 * Shared because there are now two things worth proving by post — that a find
 * reaches the inbox, and that a failure does — and they should not disagree
 * about what "SMTP is configured" means.
 *
 * With SMTP configured it sends to `MAIL_TO` for real. Without it, it opens a
 * throwaway Ethereal mailbox and prints a link to the rendered message, so the
 * path is testable before anyone has chosen a mail provider. Ethereal delivers
 * nowhere, which is the point of it.
 */

import nodemailer from 'nodemailer';
import type { Config } from '../src/config.js';
import { EmailChannel } from '../src/core/notification/email.js';
import type { NotificationChannel, NotificationMessage } from '../src/core/notification/channel.js';

export interface Mailer {
  channel: NotificationChannel;
  recipient: string;
  describe: string;
  /** Ethereal only: how to go and read the message that was "delivered". */
  inbox?: { url: string; user: string; pass: string };
}

export async function mailerFor(config: Config): Promise<Mailer> {
  if (
    config.SMTP_HOST !== undefined &&
    config.SMTP_USER !== undefined &&
    config.SMTP_PASS !== undefined &&
    config.MAIL_FROM !== undefined &&
    config.MAIL_TO !== undefined
  ) {
    return {
      channel: new EmailChannel({
        host: config.SMTP_HOST,
        port: config.SMTP_PORT,
        user: config.SMTP_USER,
        pass: config.SMTP_PASS,
        from: config.MAIL_FROM,
        to: config.MAIL_TO,
      }),
      recipient: config.MAIL_TO,
      describe: `${config.SMTP_HOST} as ${config.SMTP_USER}`,
    };
  }

  const account = await nodemailer.createTestAccount();
  return {
    channel: new EmailChannel({
      host: account.smtp.host,
      port: account.smtp.port,
      user: account.user,
      pass: account.pass,
      from: 'Travel Concierge <concierge@example.com>',
      to: account.user,
    }),
    recipient: account.user,
    describe: 'Ethereal (nothing is delivered; SMTP is not configured)',
    inbox: { url: 'https://ethereal.email/login', user: account.user, pass: account.pass },
  };
}

/** Wraps the real channel so a script can report what was actually sent. */
export class RecordingChannel implements NotificationChannel {
  readonly type: string;
  readonly sent: NotificationMessage[] = [];
  readonly #inner: NotificationChannel;

  constructor(inner: NotificationChannel) {
    this.#inner = inner;
    this.type = inner.type;
  }

  async send(message: NotificationMessage, config: Record<string, unknown>): Promise<void> {
    this.sent.push(message);
    await this.#inner.send(message, config);
  }
}

export function reportInbox(mailer: Mailer): void {
  if (mailer.inbox === undefined) return;
  console.log(`\nread the delivered messages at ${mailer.inbox.url}`);
  console.log(`  username: ${mailer.inbox.user}`);
  console.log(`  password: ${mailer.inbox.pass}`);
}

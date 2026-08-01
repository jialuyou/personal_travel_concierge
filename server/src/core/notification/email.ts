/**
 * Email delivery over SMTP.
 *
 * The transport is created once and reused, because opening a TLS connection
 * per message is both slow and a good way to get rate-limited by a provider
 * that expects a long-lived client.
 */

import { createTransport, type Transporter } from 'nodemailer';
import {
  NotificationDeliveryError,
  type NotificationChannel,
  type NotificationMessage,
} from './channel.js';

export interface SmtpSettings {
  host: string;
  port: number;
  user: string;
  pass: string;
  from: string;
  /** Fallback recipient when a channel row does not name one. */
  to: string;
}

export class EmailChannel implements NotificationChannel {
  readonly type = 'email';
  readonly #settings: SmtpSettings;
  #transport: Transporter | null = null;

  constructor(settings: SmtpSettings) {
    this.#settings = settings;
  }

  #transporter(): Transporter {
    this.#transport ??= createTransport({
      host: this.#settings.host,
      port: this.#settings.port,
      // 465 is implicit TLS; 587 and 25 start plaintext and upgrade.
      secure: this.#settings.port === 465,
      auth: { user: this.#settings.user, pass: this.#settings.pass },
    });
    return this.#transport;
  }

  async send(message: NotificationMessage, config: Record<string, unknown>): Promise<void> {
    const to = typeof config.to === 'string' && config.to !== '' ? config.to : this.#settings.to;

    try {
      await this.#transporter().sendMail({
        from: this.#settings.from,
        to,
        subject: message.subject,
        text: message.body,
        ...(message.html === undefined ? {} : { html: message.html }),
      });
    } catch (error: unknown) {
      throw new NotificationDeliveryError(this.type, `smtp delivery failed: ${reason(error)}`, error);
    }
  }
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

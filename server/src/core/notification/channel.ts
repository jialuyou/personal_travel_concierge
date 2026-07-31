/**
 * Notification is a subscriber to events, never a callee of search. Adding
 * Telegram, Slack, Discord, or push means implementing this interface and
 * registering it; no search, ranking, or scheduling code changes.
 */

export interface NotificationMessage {
  subject: string;
  /** Plain text, always present so any channel can render something. */
  body: string;
  /** Optional richer rendering for channels that support it. */
  html?: string;
}

export interface NotificationChannel {
  /** Matches notification_channels.type, e.g. "email". */
  readonly type: string;
  /**
   * Channel-specific settings come from the stored per-user config rather than
   * globals, so one user's Telegram chat id cannot leak into another's.
   */
  send(message: NotificationMessage, config: Record<string, unknown>): Promise<void>;
}

export class NotificationDeliveryError extends Error {
  constructor(
    readonly channelType: string,
    message: string,
    cause?: unknown,
  ) {
    super(message, { cause });
    this.name = 'NotificationDeliveryError';
  }
}

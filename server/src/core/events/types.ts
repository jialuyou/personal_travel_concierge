/**
 * The event vocabulary of the platform. Agents publish these; anything that
 * needs to react subscribes. Nothing in the search path may call a notifier,
 * a ranker, or an analytics sink directly.
 *
 * Adding an entry here is how a new capability joins the system.
 */
export interface EventMap {
  'search.run.started': {
    runId: string;
    searchJobId: string;
    agentId: string;
  };
  'search.run.completed': {
    runId: string;
    searchJobId: string;
    offersSeen: number;
    changesDetected: number;
  };
  'search.run.failed': {
    runId: string;
    searchJobId: string;
    error: string;
  };
  'search.run.skipped': {
    searchJobId: string;
    reason: 'quota' | 'disabled';
  };
  /** Raised after change detection, before any ranking or filtering. */
  'award.changes.detected': {
    runId: string;
    searchJobId: string;
    offerChangeIds: string[];
  };
  /** Raised after scoring, carrying only what survived the notification gate. */
  'award.opportunities.surfaced': {
    runId: string;
    searchJobId: string;
    offerChangeIds: string[];
  };
  'notification.sent': {
    notificationId: string;
    channelType: string;
  };
  'notification.failed': {
    channelType: string;
    error: string;
  };
}

export type EventType = keyof EventMap;

export interface DomainEvent<T extends EventType = EventType> {
  id: string;
  type: T;
  /** Null for system-wide events with no owning user. */
  userId: string | null;
  payload: EventMap[T];
  occurredAt: Date;
}

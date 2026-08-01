/**
 * The event vocabulary of the platform. Agents publish these; anything that
 * needs to react subscribes. Nothing in the search path may call a notifier or
 * an analytics sink directly.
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
  /** Raised for every detected change, including ones already notified. */
  'award.changes.detected': {
    runId: string;
    searchJobId: string;
    offerChangeIds: string[];
  };
  /**
   * What is actually worth telling someone about. Today that is every new or
   * improved offer outside its cooldown: rare space is the point, so detecting
   * the change is the filter and nothing is ranked or dropped.
   */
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

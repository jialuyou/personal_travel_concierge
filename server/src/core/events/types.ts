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
  /**
   * How a run went, published whether or not it went badly.
   *
   * The clean case matters as much as the broken one: it is what lets an alarm
   * be stood down, and without it a monitor that recovers stays permanently
   * "known broken" or, worse, goes back to alarming from scratch.
   *
   * Deliberately not specific to award search. A cash sweep that cannot read
   * half its dates is the same class of event as a sign-in that expired, and
   * anything that watches health should not have to learn a new shape per
   * agent.
   */
  'monitor.health.reported': {
    /** The pipeline, e.g. "award-search" or "cash-watch". */
    source: string;
    /** The job or watch, so alarms are per-thing rather than per-fleet. */
    subjectId: string;
    /** Its name, for a subject line someone can read. */
    label: string;
    /** Empty means healthy. */
    problems: string[];
    /** True when nothing was searched at all, rather than partly searched. */
    fatal: boolean;
    /** Units of work tried and lost, when the agent can count them. */
    attempted?: number;
    failed?: number;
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

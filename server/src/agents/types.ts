import type { Logger } from '../logger.js';
import type { Database } from '../db/client.js';
import type { EventBus } from '../core/events/bus.js';
import type { SearchProvider } from '../core/search/provider.js';

/**
 * Services an agent may use. Injected rather than imported so agents stay
 * testable and so the Hotel, Fare, and Transfer Bonus agents share one
 * infrastructure surface instead of growing their own.
 */
export interface AgentContext {
  db: Database;
  bus: EventBus;
  log: Logger;
  providers: Map<string, SearchProvider>;
  /** Injected so tests can control time rather than wait for it. */
  now: () => Date;
}

export interface AgentRunSummary {
  runId: string;
  offersSeen: number;
  changesDetected: number;
}

/**
 * Every autonomous capability implements this. The scheduler only decides
 * *when* to invoke run(); it holds no business logic and knows nothing about
 * notifications.
 */
export interface Agent {
  /** Stable identifier recorded on runs, e.g. "award-search". */
  readonly id: string;
  readonly displayName: string;
  run(context: AgentContext, searchJobId: string): Promise<AgentRunSummary>;
}

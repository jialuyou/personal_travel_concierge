import { randomUUID } from 'node:crypto';
import type { DomainEvent, EventMap, EventType } from './types.js';

export type EventHandler<T extends EventType> = (event: DomainEvent<T>) => Promise<void> | void;

/** Durable append-only log. Backed by the events table in production. */
export interface EventStore {
  append(event: DomainEvent): Promise<void>;
  markProcessed(eventId: string, error?: string): Promise<void>;
}

export interface EventBus {
  publish<T extends EventType>(
    type: T,
    userId: string | null,
    payload: EventMap[T],
  ): Promise<DomainEvent<T>>;
  /** Returns an unsubscribe function. */
  subscribe<T extends EventType>(type: T, handler: EventHandler<T>): () => void;
}

export interface InProcessEventBusOptions {
  store: EventStore;
  /** Called when a subscriber throws, so one bad handler cannot break others. */
  onHandlerError?: (event: DomainEvent, error: unknown) => void;
}

/**
 * In-process bus with a durable outbox.
 *
 * Events are persisted before dispatch, so a crash mid-handler leaves a record
 * that can be replayed rather than a silently lost opportunity. Swapping this
 * for Redis or NATS later means implementing EventBus again; no publisher or
 * subscriber changes.
 */
export class InProcessEventBus implements EventBus {
  readonly #store: EventStore;
  readonly #onHandlerError: ((event: DomainEvent, error: unknown) => void) | undefined;
  readonly #handlers = new Map<EventType, Set<EventHandler<EventType>>>();

  constructor(options: InProcessEventBusOptions) {
    this.#store = options.store;
    this.#onHandlerError = options.onHandlerError;
  }

  async publish<T extends EventType>(
    type: T,
    userId: string | null,
    payload: EventMap[T],
  ): Promise<DomainEvent<T>> {
    const event: DomainEvent<T> = {
      id: randomUUID(),
      type,
      userId,
      payload,
      occurredAt: new Date(),
    };

    await this.#store.append(event);

    const handlers = this.#handlers.get(type);
    let failure: unknown;

    if (handlers) {
      // Sequential rather than concurrent: handlers may write to the same rows,
      // and ordering is easier to reason about than a race.
      for (const handler of handlers) {
        try {
          await (handler as EventHandler<T>)(event);
        } catch (error) {
          failure ??= error;
          this.#onHandlerError?.(event, error);
        }
      }
    }

    await this.#store.markProcessed(
      event.id,
      failure === undefined ? undefined : errorMessage(failure),
    );

    return event;
  }

  subscribe<T extends EventType>(type: T, handler: EventHandler<T>): () => void {
    let handlers = this.#handlers.get(type);
    if (!handlers) {
      handlers = new Set();
      this.#handlers.set(type, handlers);
    }
    const erased = handler as EventHandler<EventType>;
    handlers.add(erased);
    return () => {
      handlers.delete(erased);
    };
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

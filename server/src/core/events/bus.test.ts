import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InProcessEventBus, type EventStore } from './bus.js';
import type { DomainEvent } from './types.js';

function createMemoryStore(): EventStore & { appended: DomainEvent[]; processed: Map<string, string | undefined> } {
  const appended: DomainEvent[] = [];
  const processed = new Map<string, string | undefined>();
  return {
    appended,
    processed,
    append(event) {
      appended.push(event);
      return Promise.resolve();
    },
    markProcessed(eventId, error) {
      processed.set(eventId, error);
      return Promise.resolve();
    },
  };
}

describe('InProcessEventBus', () => {
  let store: ReturnType<typeof createMemoryStore>;
  let bus: InProcessEventBus;

  beforeEach(() => {
    store = createMemoryStore();
    bus = new InProcessEventBus({ store });
  });

  it('persists the event before dispatching to handlers', async () => {
    const seen: string[] = [];
    bus.subscribe('search.run.started', () => {
      // The store must already know about it by the time a handler runs.
      seen.push(store.appended[0]?.id ?? 'missing');
    });

    const event = await bus.publish('search.run.started', 'user-1', {
      runId: 'run-1',
      searchJobId: 'job-1',
      agentId: 'award-search',
    });

    expect(seen).toEqual([event.id]);
  });

  it('delivers only to handlers of the matching type', async () => {
    const started = vi.fn();
    const completed = vi.fn();
    bus.subscribe('search.run.started', started);
    bus.subscribe('search.run.completed', completed);

    await bus.publish('search.run.started', 'user-1', {
      runId: 'run-1',
      searchJobId: 'job-1',
      agentId: 'award-search',
    });

    expect(started).toHaveBeenCalledOnce();
    expect(completed).not.toHaveBeenCalled();
  });

  it('runs remaining handlers when one throws and records the failure', async () => {
    const onHandlerError = vi.fn();
    bus = new InProcessEventBus({ store, onHandlerError });
    const survivor = vi.fn();

    bus.subscribe('notification.sent', () => {
      throw new Error('channel exploded');
    });
    bus.subscribe('notification.sent', survivor);

    const event = await bus.publish('notification.sent', 'user-1', {
      notificationId: 'n-1',
      channelType: 'email',
    });

    expect(survivor).toHaveBeenCalledOnce();
    expect(onHandlerError).toHaveBeenCalledOnce();
    expect(store.processed.get(event.id)).toBe('channel exploded');
  });

  it('marks an event processed with no error when all handlers succeed', async () => {
    bus.subscribe('notification.sent', () => undefined);
    const event = await bus.publish('notification.sent', null, {
      notificationId: 'n-1',
      channelType: 'email',
    });
    expect(store.processed.get(event.id)).toBeUndefined();
  });

  it('stops delivering after unsubscribe', async () => {
    const handler = vi.fn();
    const unsubscribe = bus.subscribe('search.run.failed', handler);
    unsubscribe();

    await bus.publish('search.run.failed', 'user-1', {
      runId: 'run-1',
      searchJobId: 'job-1',
      error: 'boom',
    });

    expect(handler).not.toHaveBeenCalled();
  });

  it('awaits asynchronous handlers before marking the event processed', async () => {
    let resolved = false;
    bus.subscribe('search.run.completed', async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      resolved = true;
    });

    await bus.publish('search.run.completed', 'user-1', {
      runId: 'run-1',
      searchJobId: 'job-1',
      offersSeen: 10,
      changesDetected: 2,
    });

    expect(resolved).toBe(true);
  });
});

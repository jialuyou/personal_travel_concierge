/**
 * Decides *when* things run, and nothing else.
 *
 * No search logic, no notification logic, no knowledge of what an award is. It
 * holds cron expressions and calls an agent, which is what keeps "run this
 * hourly" from becoming entangled with "here is how to read united.com".
 *
 * Two properties matter more than they might seem:
 *
 * Runs never overlap. A scrape can outlast its own interval — a bot challenge,
 * a slow page — and starting a second browser sweep of the same job on top of
 * the first wastes page loads and makes change detection race itself.
 *
 * Runs are jittered. Every job on `0 * * * *` would otherwise hit the airline
 * at the same instant on the hour, which is both rude and the easiest possible
 * traffic pattern to fingerprint as automation.
 */

import cron, { type ScheduledTask } from 'node-cron';
import type { Logger } from '../logger.js';

/**
 * The whole of what this needs to know about a thing it schedules. Anything
 * with an owner, an identity and a cron expression can be run on a timer;
 * award searches were merely the first.
 */
export interface Scheduled {
  id: string;
  userId: string;
  schedule: string;
}

export interface SchedulerOptions {
  /** What is currently due to be scheduled. Polled, so removals take effect. */
  list: () => Promise<readonly Scheduled[]>;
  log: Logger;
  /** Invoked when a job is due. Errors are logged; the schedule survives them. */
  runJob: (userId: string, searchJobId: string, options: RunHooks) => Promise<unknown>;
  /** Upper bound on the random delay before a due job starts. */
  maxJitterMs?: number;
  /** How often to notice that jobs were added, removed or rescheduled. */
  reconcileMs?: number;
  /**
   * The zone cron expressions are read in. Undefined means the machine's own,
   * which is worth naming rather than accepting: "every two hours from 8am"
   * means waking hours on a laptop in California and the small hours in a UTC
   * container, and the expression looks equally correct in both.
   */
  timezone?: string | undefined;
}

export interface RunHooks {
  onRunOpened?: (runId: string) => void;
}

interface Entry {
  task: ScheduledTask;
  schedule: string;
  userId: string;
}

const DEFAULT_JITTER_MS = 90_000;
const DEFAULT_RECONCILE_MS = 60_000;

export class Scheduler {
  readonly #list: () => Promise<readonly Scheduled[]>;
  readonly #log: Logger;
  readonly #runJob: SchedulerOptions['runJob'];
  readonly #maxJitterMs: number;
  readonly #reconcileMs: number;
  readonly #timezone: string | undefined;

  readonly #entries = new Map<string, Entry>();
  readonly #inFlight = new Set<string>();
  #reconciler: NodeJS.Timeout | null = null;

  constructor(options: SchedulerOptions) {
    this.#list = options.list;
    this.#log = options.log;
    this.#runJob = options.runJob;
    this.#maxJitterMs = options.maxJitterMs ?? DEFAULT_JITTER_MS;
    this.#reconcileMs = options.reconcileMs ?? DEFAULT_RECONCILE_MS;
    this.#timezone = options.timezone;
  }

  async start(): Promise<void> {
    await this.reconcile();
    // Polling rather than an invalidation hook: jobs change rarely, and a
    // missed hook would silently stop scheduling with nothing to point at.
    this.#reconciler = setInterval(() => {
      void this.reconcile().catch((error: unknown) => {
        this.#log.error({ err: error }, 'schedule reconcile failed');
      });
    }, this.#reconcileMs);
    this.#reconciler.unref();
  }

  /** Brings the running schedule in line with what the database says. */
  async reconcile(): Promise<void> {
    const jobs = await this.#list();
    const wanted = new Map(jobs.map((job) => [job.id, job]));

    for (const [id, entry] of this.#entries) {
      const job = wanted.get(id);
      if (job !== undefined && job.schedule === entry.schedule) continue;
      await entry.task.stop();
      this.#entries.delete(id);
    }

    for (const job of jobs) {
      if (this.#entries.has(job.id)) continue;
      if (!cron.validate(job.schedule)) {
        this.#log.warn({ jobId: job.id, schedule: job.schedule }, 'ignoring invalid cron schedule');
        continue;
      }

      const task = cron.schedule(
        job.schedule,
        () => {
          void this.#fire(job.userId, job.id);
        },
        this.#timezone === undefined ? undefined : { timezone: this.#timezone },
      );

      this.#entries.set(job.id, { task, schedule: job.schedule, userId: job.userId });
      this.#log.info(
        {
          jobId: job.id,
          schedule: job.schedule,
          // Logged even when it is the machine's own, so a run at an unexpected
          // hour can be explained from the startup log alone.
          timezone: this.#timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
        },
        'job scheduled',
      );
    }
  }

  /**
   * Runs a job now, bypassing the schedule and its jitter but not the overlap
   * guard: a manual trigger during a scheduled sweep should join the queue, not
   * start a second browser against the same airline.
   */
  async trigger(userId: string, searchJobId: string, hooks: RunHooks = {}): Promise<void> {
    await this.#fire(userId, searchJobId, hooks, 0);
  }

  async #fire(
    userId: string,
    searchJobId: string,
    hooks: RunHooks = {},
    jitterMs?: number,
  ): Promise<void> {
    if (this.#inFlight.has(searchJobId)) {
      this.#log.info({ jobId: searchJobId }, 'previous run still going; skipping this tick');
      return;
    }

    this.#inFlight.add(searchJobId);
    try {
      const delay = jitterMs ?? Math.floor(Math.random() * this.#maxJitterMs);
      if (delay > 0) await sleep(delay);
      await this.#runJob(userId, searchJobId, hooks);
    } catch (error: unknown) {
      this.#log.error({ err: error, jobId: searchJobId }, 'scheduled run failed');
    } finally {
      this.#inFlight.delete(searchJobId);
    }
  }

  async stop(): Promise<void> {
    if (this.#reconciler !== null) clearInterval(this.#reconciler);
    await Promise.allSettled(
      // node-cron's stop() is typed as possibly synchronous, so each call is
      // wrapped rather than passed straight to the aggregator.
      [...this.#entries.values()].map(async (entry) => entry.task.stop()),
    );
    this.#entries.clear();
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms).unref();
  });
}

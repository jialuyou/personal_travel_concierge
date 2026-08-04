/**
 * The Award Search Agent.
 *
 * One run is: turn a saved job into concrete queries, ask every usable provider,
 * work out what changed, and announce it. Each stage is a component that already
 * exists and is tested on its own; this file is the sequence and the bookkeeping,
 * deliberately thin so the interesting logic never ends up only reachable through
 * a full run.
 *
 * Announcing is where it stops. The agent does not know whether email is
 * configured — it publishes what it found and returns. That is what lets
 * notification, the dashboard, and later agents all consume the same run without
 * any of them being wired into search.
 */

import { eq } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { runs } from '../db/schema.js';
import type { Logger } from '../logger.js';
import type { EventBus } from '../core/events/bus.js';
import type { DetectionStore, RecordedChange } from '../core/detection/store.js';
import { isNotifiable } from '../core/detection/classify.js';
import {
  isOfInterest,
  saverFilterIsBlind,
  stopsOf,
  worthReporting,
} from '../core/detection/interest.js';
import type { MemoryRepository } from '../core/memory/repository.js';
import type { ResolvedSearchJob } from '../core/memory/model.js';
import { expandSearchJob } from '../core/search/expansion.js';
import type { AwardOffer, AwardSearchQuery } from '../core/search/model.js';
import type { CashFareSource, SearchProvider } from '../core/search/provider.js';
import { asCashFareSource } from '../core/search/provider.js';
import { judgeCash, type CashVerdict } from '../core/search/cash.js';
import type { ProviderRegistry } from '../core/search/registry.js';

export interface AwardSearchAgentOptions {
  db: Database;
  bus: EventBus;
  memory: MemoryRepository;
  detection: DetectionStore;
  providers: ProviderRegistry;
  log: Logger;
  now?: () => Date;
}

export interface RunOutcome {
  runId: string;
  offersSeen: number;
  changesDetected: number;
  surfaced: number;
  problems: string[];
}

export interface RunOptions {
  signal?: AbortSignal;
  /**
   * Fires as soon as the run has an id, before any searching. A scrape can run
   * for minutes, so a caller that wants to hand back something pollable needs
   * the id long before the outcome.
   */
  onRunOpened?: (runId: string) => void;
}

export class AwardSearchAgent {
  readonly id = 'award-search';
  readonly displayName = 'Award Search';

  readonly #db: Database;
  readonly #bus: EventBus;
  readonly #memory: MemoryRepository;
  readonly #detection: DetectionStore;
  readonly #providers: ProviderRegistry;
  readonly #log: Logger;
  readonly #now: () => Date;

  constructor(options: AwardSearchAgentOptions) {
    this.#db = options.db;
    this.#bus = options.bus;
    this.#memory = options.memory;
    this.#detection = options.detection;
    this.#providers = options.providers;
    this.#log = options.log;
    this.#now = options.now ?? ((): Date => new Date());
  }

  async run(userId: string, searchJobId: string, options: RunOptions = {}): Promise<RunOutcome> {
    const job = await this.#memory.resolveSearchJob(userId, searchJobId);
    if (job === null) throw new Error(`no such search job: ${searchJobId}`);

    const started = this.#now();
    const runId = await this.#openRun(userId, job, started);
    options.onRunOpened?.(runId);
    await this.#bus.publish('search.run.started', userId, {
      runId,
      searchJobId,
      agentId: this.id,
    });

    try {
      const outcome = await this.#execute(userId, job, runId, options.signal);
      await this.#memory.markRan(searchJobId, this.#now());
      return outcome;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      await this.#db
        .update(runs)
        .set({ status: 'failed', finishedAt: this.#now(), error: message })
        .where(eq(runs.id, runId));
      await this.#bus.publish('search.run.failed', userId, {
        runId,
        searchJobId,
        error: message,
      });
      await this.#reportHealth(userId, job, [message], true);
      throw error;
    }
  }

  /**
   * Says how the run went, whether or not it went badly.
   *
   * Published rather than acted on: this agent has no business knowing whether
   * anyone is listening, and the clean report is what allows an outstanding
   * alarm to be stood down. Without it, a monitor that recovers is
   * indistinguishable from one still broken and merely being quiet about it.
   */
  async #reportHealth(
    userId: string,
    job: ResolvedSearchJob,
    problems: readonly string[],
    fatal: boolean,
  ): Promise<void> {
    await this.#bus.publish('monitor.health.reported', userId, {
      source: this.id,
      subjectId: job.id,
      label: job.name,
      problems: [...problems],
      fatal,
    });
  }

  async #execute(
    userId: string,
    job: ResolvedSearchJob,
    runId: string,
    signal?: AbortSignal,
  ): Promise<RunOutcome> {
    const expansion = expandSearchJob(job, { now: this.#now() });
    // Every source is asked. Which loyalty programmes the user cares about is
    // carried on the query and applied to results — a programme is not a
    // provider, and United's site is where Aeroplan space is often visible.
    const { providers, problems: providerProblems } = this.#providers.select();
    const problems = [...expansion.problems, ...providerProblems];

    // A job that expands to nothing is a configuration mistake, not a failure,
    // and reporting it as a clean run with a reason is more useful than an
    // exception that says only "no results".
    if (expansion.queries.length === 0 || providers.length === 0) {
      problems.push(
        expansion.queries.length === 0
          ? 'nothing to search — check origins, destinations and dates'
          : 'no usable search provider',
      );
      await this.#closeRun(runId, {
        offersSeen: 0,
        changesDetected: 0,
        callsUsed: 0,
        problems,
        searched: false,
      });
      await this.#bus.publish('search.run.completed', userId, {
        runId,
        searchJobId: job.id,
        offersSeen: 0,
        changesDetected: 0,
      });
      await this.#reportHealth(userId, job, problems, true);
      return { runId, offersSeen: 0, changesDetected: 0, surfaced: 0, problems };
    }

    const { offers, callsUsed, searchedBy } = await this.#search(
      expansion.queries,
      providers,
      problems,
      signal,
    );
    const searched = searchedBy.length > 0;

    // Before anything downstream reports zero opportunities and looks calm
    // about it. A saver-only filter against offers that carry no fare label
    // rejects all of them, which reads identically to a market with nothing in
    // it — and the parsers producing those labels have never been checked
    // against a real payload.
    if (saverFilterIsBlind(offers, { directOnly: job.directOnly, saverOnly: job.saverOnly })) {
      problems.push(
        `saver-only is set, but none of the ${String(offers.length)} offers found carried a fare ` +
          'label, so nothing can match — check the provider parser rather than assuming no space',
      );
    }

    // A run that never managed to search has observed nothing, which is not the
    // same as having observed an empty market — and recording it as the latter
    // is an active falsehood, not merely a gap. Every award known on the route
    // is absent from an empty observation, so all of them are written down as
    // withdrawn: a sign-in that failed once produced thirty withdrawals for
    // seats nobody had asked the airline about. The record then says the market
    // emptied at the exact moment we stopped being able to look at it.
    const changes = searched
      ? await this.#detection.record({
          userId,
          runId,
          searchJobId: job.id,
          queries: expansion.queries,
          // Only the ones that got an answer. A provider that threw covers
          // nothing, and treating its scope as searched would mark its awards
          // withdrawn on the strength of another provider's results.
          providerIds: searchedBy,
          observed: offers,
          now: this.#now(),
        })
      : [];

    await this.#closeRun(runId, {
      offersSeen: offers.length,
      changesDetected: changes.length,
      callsUsed,
      problems,
      searched,
    });
    await this.#bus.publish('search.run.completed', userId, {
      runId,
      searchJobId: job.id,
      offersSeen: offers.length,
      changesDetected: changes.length,
    });
    if (changes.length > 0) {
      await this.#bus.publish('award.changes.detected', userId, {
        runId,
        searchJobId: job.id,
        offerChangeIds: changes.map((change) => change.id),
      });
    }

    const surfaced = await this.#surface(userId, job, runId, changes);

    // Reported last, so that a run which falls over while surfacing is
    // described by the catch in `run` rather than by an optimistic report
    // issued a moment before it failed.
    await this.#reportHealth(userId, job, problems, !searched);

    return {
      runId,
      offersSeen: offers.length,
      changesDetected: changes.length,
      surfaced: surfaced.length,
      problems,
    };
  }

  /**
   * Runs every provider over every query.
   *
   * One provider failing does not fail the run. These are scraped sites: a
   * bot challenge on American should never cost you United's results.
   */
  async #search(
    queries: readonly AwardSearchQuery[],
    providers: readonly SearchProvider[],
    problems: string[],
    signal?: AbortSignal,
  ): Promise<{ offers: AwardOffer[]; callsUsed: number; searchedBy: string[] }> {
    const offers: AwardOffer[] = [];
    const searchedBy = new Set<string>();
    let callsUsed = 0;

    for (const provider of providers) {
      for (const query of queries) {
        if (signal?.aborted === true) break;
        try {
          const result = await provider.search(query, signal);
          offers.push(...result.offers);
          callsUsed += result.callsUsed;
          searchedBy.add(provider.id);
          for (const problem of result.problems ?? []) problems.push(`${provider.id}: ${problem}`);
        } catch (error: unknown) {
          const message = error instanceof Error ? error.message : String(error);
          this.#log.warn({ provider: provider.id, err: error }, 'provider search failed');
          problems.push(`${provider.id}: ${message}`);
        }
      }
    }

    return { offers, callsUsed, searchedBy: [...searchedBy] };
  }

  /**
   * Decides what is worth telling someone about, and says so.
   *
   * Four filters, none of them a judgement of merit. Withdrawals are recorded
   * but never emailed; an award already described stays quiet unless it has
   * since improved on what was said about it; and the two interest filters are
   * the user's own stated scope — non-stop only, saver fares only — rather than
   * a ranking deciding which finds deserve attention. Nothing is dropped for
   * being insufficiently good, which remains deliberate.
   */
  async #surface(
    userId: string,
    job: ResolvedSearchJob,
    runId: string,
    changes: readonly RecordedChange[],
  ): Promise<string[]> {
    const filter = {
      directOnly: job.directOnly,
      maxStops: job.maxStops,
      saverOnly: job.saverOnly,
    };
    // Carried as a pair rather than filtered in place, so that the offer a
    // change describes is a value the rest of this method has rather than one
    // it has to assert. A notifiable change always has an observed offer; the
    // only kind without one is `gone`, which is not notifiable.
    const candidates = changes.flatMap((change) =>
      isNotifiable(change.kind) && change.offer !== undefined && isOfInterest(change.offer, filter)
        ? [{ change, offer: change.offer }]
        : [],
    );
    if (candidates.length === 0) return [];

    const best = await this.#detection.notifiedBest(
      userId,
      candidates.map(({ change }) => change.offerId),
    );

    const worth = candidates.filter(({ change, offer }) =>
      worthReporting(offer, best.get(change.offerId)),
    );
    if (worth.length === 0) return [];

    const surfaced = await this.#affordable(job, worth, runId);
    if (surfaced.length === 0) return [];

    await this.#bus.publish('award.opportunities.surfaced', userId, {
      runId,
      searchJobId: job.id,
      offerChangeIds: surfaced.map(({ change }) => change.id),
    });
    return surfaced.map(({ change }) => change.id);
  }

  /**
   * Drops connecting awards whose companion seat costs more than the job allows.
   *
   * Non-stop awards are never gated, whatever the ceiling says. The gate exists
   * for the case where a connection is only worth considering if the paid seat
   * beside it is cheap; a non-stop saver is worth hearing about on its own
   * terms, and silencing one because United wants too much for economy that day
   * would withhold the rarest thing this monitor looks for. Awards whose routing
   * nobody has established yet are also left alone — there are no flights to
   * price a cash fare against, so the lookup could only ever answer "unknown".
   *
   * Only runs when a ceiling is set, and only over awards that have already
   * survived every other filter — a cash lookup is a page load against the
   * airline, and spending one per candidate on a job that never asked would be
   * indefensible.
   *
   * An unreadable price is kept, not dropped. This reads a rendered results
   * page because United publishes no payload for cash fares, so it will break
   * one day without notice; treating that as "too expensive" would stop the
   * alerts entirely and be indistinguishable from a quiet market. The email
   * says the price could not be read, which is a complaint someone can act on.
   */
  async #affordable<T extends { offer: AwardOffer }>(
    job: ResolvedSearchJob,
    candidates: readonly T[],
    runId: string,
  ): Promise<T[]> {
    const limitCents = job.maxCashCents;
    if (limitCents === null) return [...candidates];

    const kept: T[] = [];
    for (const candidate of candidates) {
      const { offer } = candidate;

      const stops = stopsOf(offer);
      if (stops === undefined || stops === 0) {
        kept.push(candidate);
        continue;
      }

      const provider = this.#providers.get(offer.provider);
      const source = provider === undefined ? null : asCashFareSource(provider);

      if (source === null) {
        this.#log.warn(
          { provider: offer.provider },
          'cash ceiling set but this provider cannot price in money; reporting anyway',
        );
        kept.push(candidate);
        continue;
      }

      const verdict = await this.#priceCompanion(source, offer, limitCents);
      if (verdict.kind === 'over') {
        this.#log.info(
          { offer: offer.flightDate, priceCents: verdict.priceCents, limitCents },
          'companion seat costs more than the ceiling; not reporting',
        );
        continue;
      }

      if (verdict.kind === 'unknown') {
        this.#log.warn({ runId, reason: verdict.reason }, 'could not price the companion seat');
      }
      kept.push(candidate);
    }
    return kept;
  }

  async #priceCompanion(
    source: CashFareSource,
    offer: AwardOffer,
    limitCents: number,
  ): Promise<CashVerdict> {
    try {
      const itineraries = await source.cashItineraries({
        origin: offer.origin,
        destination: offer.destination,
        date: offer.flightDate,
        cabin: 'Y',
      });
      return judgeCash(offer, itineraries, { limitCents, cabin: 'Y' });
    } catch (error: unknown) {
      return {
        kind: 'unknown',
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async #openRun(userId: string, job: ResolvedSearchJob, at: Date): Promise<string> {
    const rows = await this.#db
      .insert(runs)
      .values({ userId, searchJobId: job.id, agentId: this.id, status: 'running', startedAt: at })
      .returning({ id: runs.id });
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('failed to open run');
    return id;
  }

  /**
   * `searched` is the difference between "looked and found nothing", which is
   * an ordinary result, and "never managed to look", which is a failure however
   * calmly it ends. Only the first deserves to be called a success.
   */
  async #closeRun(
    runId: string,
    totals: {
      offersSeen: number;
      changesDetected: number;
      callsUsed: number;
      problems: readonly string[];
      searched: boolean;
    },
  ): Promise<void> {
    await this.#db
      .update(runs)
      .set({
        status: totals.searched ? 'succeeded' : 'failed',
        finishedAt: this.#now(),
        offersSeen: totals.offersSeen,
        changesDetected: totals.changesDetected,
        providerCallsUsed: totals.callsUsed,
        problems: [...totals.problems],
        error: totals.searched ? null : (totals.problems[0] ?? 'no provider completed a search'),
      })
      .where(eq(runs.id, runId));
  }
}
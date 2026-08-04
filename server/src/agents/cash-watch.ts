/**
 * Watches for a seat that can be *bought* cheaply, rather than one that can be
 * claimed with miles.
 *
 * Deliberately plainer than the award agent. There is no calendar phase to
 * exploit: United's flexible-date cash search prices a bucket it labels
 * "Economy/Premium Economy", which cannot answer what premium economy alone
 * costs and so can only rule a date out when even that bucket is over budget.
 * So this opens each date, which is expensive, which is why it runs three times
 * a day rather than every two hours.
 *
 * The expense buys more than it is asked for: one page load prices every cabin
 * on every itinerary for that date, so watching business alongside premium
 * economy costs nothing extra.
 */

import type { Logger } from '../logger.js';
import type { EventBus } from '../core/events/bus.js';
import type { NotificationChannel } from '../core/notification/channel.js';
import type { ProviderRegistry } from '../core/search/registry.js';
import { asCashFareSource } from '../core/search/provider.js';
import { addDays, expandDateWindows } from '../core/search/dates.js';
import type { CashStore, CashWatch, FreshFare, Sighting } from '../core/cash/store.js';
import { qualifyingCabins, worthTelling } from '../core/cash/interest.js';
import { composeCashDigest } from '../core/cash/digest.js';

export interface CashWatchAgentOptions {
  store: CashStore;
  providers: ProviderRegistry;
  channel: NotificationChannel | null;
  log: Logger;
  /**
   * Where this run reports its own health. Optional so tests that care only
   * about fares need not stand one up, but wired in production: a sweep that
   * cannot read half its dates has to be able to say so.
   */
  bus?: EventBus | undefined;
  /** Which provider prices in money. Only United does, for now. */
  providerId?: string;
  /** Politeness between page loads. Zero in tests, which have no airline. */
  delayMs?: number;
  now?: () => Date;
}

export interface CashRunOutcome {
  datesSwept: number;
  faresSeen: number;
  qualifying: number;
  emailed: number;
  problems: string[];
}

/** Politeness between page loads, and the main brake on looking automated. */
const DEFAULT_DELAY_MS = 4_000;

export class CashWatchAgent {
  readonly #store: CashStore;
  readonly #providers: ProviderRegistry;
  readonly #channel: NotificationChannel | null;
  readonly #log: Logger;
  readonly #bus: EventBus | undefined;
  readonly #providerId: string;
  readonly #delayMs: number;
  readonly #now: () => Date;

  constructor(options: CashWatchAgentOptions) {
    this.#store = options.store;
    this.#providers = options.providers;
    this.#channel = options.channel;
    this.#log = options.log;
    this.#bus = options.bus;
    this.#providerId = options.providerId ?? 'united';
    this.#delayMs = options.delayMs ?? DEFAULT_DELAY_MS;
    this.#now = options.now ?? ((): Date => new Date());
  }

  async run(_userId: string, watchId: string): Promise<CashRunOutcome> {
    const watch = await this.#store.get(watchId);
    if (watch === null) throw new Error(`no cash watch ${watchId}`);

    try {
      return await this.#sweep(watch);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      await this.#reportHealth(watch, { problems: [message], fatal: true });
      throw error;
    }
  }

  async #sweep(watch: CashWatch): Promise<CashRunOutcome> {
    const provider = this.#providers.get(this.#providerId);
    const source = provider === undefined ? null : asCashFareSource(provider);
    if (source === null) {
      throw new Error(`provider ${this.#providerId} cannot price fares in money`);
    }

    const { dates, problems } = this.#dates(watch);
    this.#log.info(
      { watch: watch.name, dates: dates.length, limits: watch.limits },
      'sweeping dates for cash fares',
    );

    const sightings: Sighting[] = [];
    let faresSeen = 0;
    let datesLost = 0;

    for (const [index, flightDate] of dates.entries()) {
      if (index > 0 && this.#delayMs > 0) await sleep(this.#delayMs);
      try {
        // Asked as economy on purpose: the results page then lists every
        // itinerary with a price card per cabin, where filtering to premium
        // economy would narrow the itineraries themselves.
        const itineraries = await source.cashItineraries({
          origin: watch.origin,
          destination: watch.destination,
          date: flightDate,
          cabin: 'Y',
        });
        faresSeen += itineraries.length;

        for (const itinerary of itineraries) {
          for (const match of qualifyingCabins(itinerary, watch.limits, watch.maxStops)) {
            sightings.push({
              cabin: match.cabin,
              priceCents: match.priceCents,
              fareName: match.fareName,
              itinerary: match.itinerary,
              flightDate,
            });
          }
        }
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        this.#log.warn({ watch: watch.name, flightDate, err: error }, 'cash sweep failed for date');
        problems.push(`could not read fares for ${flightDate}: ${message}`);
        datesLost += 1;
      }
    }

    const told = await this.#store.record(watch, sightings);

    const fresh: FreshFare[] = [];
    for (const sighting of sightings) {
      const key = keyOf(sighting);
      const previous = told.get(key);
      if (!worthTelling(sighting.priceCents, previous)) continue;
      fresh.push({
        ...sighting,
        limitCents: watch.limits[sighting.cabin] ?? sighting.priceCents,
        ...(previous === undefined ? {} : { previousCents: previous.priceCents }),
      });
    }

    const emailed = await this.#tell(watch, fresh, problems);
    await this.#store.touch(watch.id);

    this.#log.info(
      {
        watch: watch.name,
        dates: dates.length,
        faresSeen,
        qualifying: sightings.length,
        emailed,
        datesLost,
        problems: problems.length,
      },
      'cash sweep finished',
    );

    // A sweep that lost every date looked at nothing, which is a different
    // thing from a sweep that looked and found nothing within budget.
    await this.#reportHealth(watch, {
      problems,
      fatal: dates.length > 0 && datesLost === dates.length,
      attempted: dates.length,
      failed: datesLost,
    });

    return {
      datesSwept: dates.length,
      faresSeen,
      qualifying: sightings.length,
      emailed,
      problems,
    };
  }

  /**
   * Reports how the sweep went, including when it went fine.
   *
   * Published rather than emailed here: this agent already knows too much about
   * delivery, and health is not its subject. A clean report is what lets an
   * outstanding alarm be stood down.
   */
  async #reportHealth(
    watch: CashWatch,
    outcome: {
      problems: readonly string[];
      fatal: boolean;
      attempted?: number;
      failed?: number;
    },
  ): Promise<void> {
    if (this.#bus === undefined) return;
    await this.#bus.publish('monitor.health.reported', watch.userId, {
      source: 'cash-watch',
      subjectId: watch.id,
      label: watch.name,
      problems: [...outcome.problems],
      fatal: outcome.fatal,
      ...(outcome.attempted === undefined ? {} : { attempted: outcome.attempted }),
      ...(outcome.failed === undefined ? {} : { failed: outcome.failed }),
    });
  }

  async #tell(watch: CashWatch, fares: readonly FreshFare[], problems: string[]): Promise<number> {
    if (fares.length === 0) return 0;
    if (this.#channel === null) {
      this.#log.warn(
        { watch: watch.name, fares: fares.length },
        'fares qualified but no email channel is configured',
      );
      return 0;
    }

    try {
      await this.#channel.send(composeCashDigest(watch, fares), {});
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      problems.push(`could not send the email: ${message}`);
      this.#log.error({ watch: watch.name, err: error }, 'cash notification failed');
      // Not marked as told, so the next sweep tries again rather than
      // swallowing a fare nobody ever heard about.
      return 0;
    }

    await this.#store.markTold(watch, fares);
    return fares.length;
  }

  /**
   * The dates this watch covers.
   *
   * A window reaching into the past is dropped by the expander rather than
   * searched, so a watch written for one October keeps working into the next
   * year by going quiet instead of by asking United about yesterday.
   */
  #dates(watch: CashWatch): { dates: string[]; problems: string[] } {
    const { ranges, problems } = expandDateWindows(watch.dateWindows, this.#now());
    const dates: string[] = [];
    for (const range of ranges) {
      for (let date = range.start; date <= range.end; date = addDays(date, 1)) {
        dates.push(date);
      }
    }
    return { dates: [...new Set(dates)].sort(), problems };
  }
}

function keyOf(sighting: Sighting): string {
  const path = [
    sighting.itinerary.origin,
    ...sighting.itinerary.connections,
    sighting.itinerary.destination,
  ].join('-');
  return `${sighting.flightDate}|${sighting.cabin}|${path} ${sighting.itinerary.departAt}-${sighting.itinerary.arriveAt ?? '?'}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

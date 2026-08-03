/**
 * What has been seen, and what has been said about it.
 *
 * Every qualifying fare is recorded whether or not it is emailed, because a
 * price history is what makes "cheaper than last time" answerable at all. Only
 * the emailing is deduplicated.
 */

import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { cashSightings, cashWatches } from '../../db/schema.js';
import type { Cabin, CashItinerary } from '../search/model.js';
import type { DateWindow } from '../../db/schema.js';
import { signatureOf, type AlreadyTold, type CashLimits } from './interest.js';

export interface CashWatch {
  id: string;
  userId: string;
  name: string;
  origin: string;
  destination: string;
  maxStops: number;
  dateWindows: DateWindow[];
  limits: CashLimits;
  schedule: string;
}

export interface Sighting {
  cabin: Cabin;
  priceCents: number;
  fareName: string;
  itinerary: CashItinerary;
  flightDate: string;
}

/** A fare that qualified and had not been reported at this price before. */
export interface FreshFare extends Sighting {
  limitCents: number;
  /** What it was last emailed at, when it has been emailed before. */
  previousCents?: number;
}

export class CashStore {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async listEnabled(): Promise<CashWatch[]> {
    const rows = await this.#db.select().from(cashWatches).where(eq(cashWatches.enabled, true));
    return rows.map((row) => ({
      id: row.id,
      userId: row.userId,
      name: row.name,
      origin: row.origin,
      destination: row.destination,
      maxStops: row.maxStops,
      dateWindows: row.dateWindows,
      limits: row.limits,
      schedule: row.schedule,
    }));
  }

  async get(watchId: string): Promise<CashWatch | null> {
    const found = await this.#db.select().from(cashWatches).where(eq(cashWatches.id, watchId));
    const row = found[0];
    if (row === undefined) return null;
    return {
      id: row.id,
      userId: row.userId,
      name: row.name,
      origin: row.origin,
      destination: row.destination,
      maxStops: row.maxStops,
      dateWindows: row.dateWindows,
      limits: row.limits,
      schedule: row.schedule,
    };
  }

  /**
   * Records what was seen and answers what has already been said about it.
   *
   * One statement rather than a read followed by a write, so that two runs
   * overlapping cannot both decide a fare is unreported and both email it. The
   * returned price is the one from *before* this upsert, which is exactly the
   * question the caller is asking.
   */
  async record(watch: CashWatch, sightings: readonly Sighting[]): Promise<Map<string, AlreadyTold>> {
    if (sightings.length === 0) return new Map();

    const rows = sightings.map((sighting) => ({
      userId: watch.userId,
      watchId: watch.id,
      origin: sighting.itinerary.origin,
      destination: sighting.itinerary.destination,
      flightDate: sighting.flightDate,
      cabin: sighting.cabin,
      signature: signatureOf(sighting.itinerary),
      priceCents: sighting.priceCents,
      stops: sighting.itinerary.stops,
      connections: sighting.itinerary.connections,
      departAt: sighting.itinerary.departAt,
      arriveAt: sighting.itinerary.arriveAt ?? null,
      fareName: sighting.fareName,
    }));

    const keys = rows.map((row) => `${row.flightDate}|${row.cabin}|${row.signature}`);

    // Read the previous notification state before the upsert overwrites the
    // rest of the row, since that is what "have I said this already" means.
    const existing = await this.#db
      .select({
        flightDate: cashSightings.flightDate,
        cabin: cashSightings.cabin,
        signature: cashSightings.signature,
        notifiedPriceCents: cashSightings.notifiedPriceCents,
      })
      .from(cashSightings)
      .where(
        and(
          eq(cashSightings.userId, watch.userId),
          eq(cashSightings.origin, watch.origin),
          eq(cashSightings.destination, watch.destination),
          inArray(
            cashSightings.flightDate,
            [...new Set(rows.map((row) => row.flightDate))],
          ),
        ),
      );

    const told = new Map<string, AlreadyTold>();
    for (const row of existing) {
      if (row.notifiedPriceCents === null) continue;
      told.set(`${row.flightDate}|${row.cabin}|${row.signature}`, {
        priceCents: row.notifiedPriceCents,
      });
    }

    await this.#db
      .insert(cashSightings)
      .values(rows)
      .onConflictDoUpdate({
        target: [
          cashSightings.userId,
          cashSightings.origin,
          cashSightings.destination,
          cashSightings.flightDate,
          cashSightings.cabin,
          cashSightings.signature,
        ],
        set: {
          priceCents: sql`excluded.price_cents`,
          stops: sql`excluded.stops`,
          connections: sql`excluded.connections`,
          fareName: sql`excluded.fare_name`,
          lastSeenAt: sql`now()`,
        },
      });

    return new Map([...told].filter(([key]) => keys.includes(key)));
  }

  /** Marks fares as emailed, at the price they were emailed at. */
  async markTold(watch: CashWatch, fares: readonly FreshFare[]): Promise<void> {
    for (const fare of fares) {
      await this.#db
        .update(cashSightings)
        .set({ notifiedAt: sql`now()`, notifiedPriceCents: fare.priceCents })
        .where(
          and(
            eq(cashSightings.userId, watch.userId),
            eq(cashSightings.origin, fare.itinerary.origin),
            eq(cashSightings.destination, fare.itinerary.destination),
            eq(cashSightings.flightDate, fare.flightDate),
            eq(cashSightings.cabin, fare.cabin),
            eq(cashSightings.signature, signatureOf(fare.itinerary)),
          ),
        );
    }
  }

  async touch(watchId: string): Promise<void> {
    await this.#db
      .update(cashWatches)
      .set({ lastRunAt: sql`now()` })
      .where(eq(cashWatches.id, watchId));
  }
}

/**
 * Persists what a run saw and records what changed.
 *
 * Kept apart from the classifier so the decision logic stays pure. This half is
 * concerned with the two things only the database can answer: what did we know
 * before, and what did this run actually look at.
 *
 * That second question matters more than it first appears. "Known but not seen"
 * only means an award was withdrawn if the run covered it; a search for October
 * says nothing about November. So coverage is derived from the same query that
 * loads prior state, rather than assumed.
 */

import { and, between, desc, eq, gte, inArray, or, sql, type SQL } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { offerChanges, offers } from '../../db/schema.js';
import type { AwardOffer, AwardSearchQuery, Cabin, OfferFidelity } from '../search/model.js';
import type { ChangeKind } from './classify.js';
import { classifyChanges, type DetectedChange, type KnownOffer } from './classify.js';
import { dedupeOffers, fingerprintOf } from './fingerprint.js';

export interface RecordedChange extends DetectedChange {
  id: string;
  offerId: string;
  /**
   * The offer as observed this run, when there was one.
   *
   * Undefined for a withdrawal, where the whole point is that nothing was seen.
   * Present so that deciding whether a change is worth an email — non-stop,
   * saver-level — does not need a second read of what was just written.
   */
  offer?: AwardOffer;
}

/** A change with the offer it describes, ready to render. */
export interface ChangeDetailRow {
  id: string;
  kind: ChangeKind;
  previousMileage: number | null;
  newMileage: number | null;
  newSeats: number | null;
  detectedAt: Date;
  provider: string;
  program: string;
  origin: string;
  destination: string;
  flightDate: string;
  cabin: Cabin;
  mileageCost: number;
  taxesCents: number;
  remainingSeats: number;
  direct: boolean;
  airlines: string[];
  fidelity: OfferFidelity;
  fareLabel: string | null;
}

export interface RecordObservationsInput {
  userId: string;
  runId: string;
  searchJobId: string;
  queries: readonly AwardSearchQuery[];
  providerIds: readonly string[];
  observed: readonly AwardOffer[];
  now: Date;
}

export class DetectionStore {
  constructor(private readonly db: Database) {}

  /**
   * Everything previously recorded that this run's queries could have found.
   * Doubles as the coverage set: if it is in here and the run did not see it,
   * it is genuinely gone rather than merely unexamined.
   */
  async #knownInScope(
    queries: readonly AwardSearchQuery[],
    providerIds: readonly string[],
  ): Promise<Map<string, KnownOffer>> {
    if (queries.length === 0 || providerIds.length === 0) return new Map();

    const scopes: SQL[] = [];
    for (const query of queries) {
      if (query.origins.length === 0 || query.destinations.length === 0) continue;
      const clause = and(
        inArray(offers.origin, [...query.origins]),
        inArray(offers.destination, [...query.destinations]),
        between(offers.flightDate, query.startDate, query.endDate),
        query.cabins.length > 0 ? inArray(offers.cabin, [...query.cabins]) : undefined,
      );
      if (clause !== undefined) scopes.push(clause);
    }
    if (scopes.length === 0) return new Map();

    const rows = await this.db
      .select({
        id: offers.id,
        fingerprint: offers.fingerprint,
        mileageCost: offers.mileageCost,
        remainingSeats: offers.remainingSeats,
        disappearedAt: offers.disappearedAt,
      })
      .from(offers)
      .where(and(inArray(offers.provider, [...providerIds]), or(...scopes)));

    return new Map(rows.map((row) => [row.fingerprint, row]));
  }

  /**
   * Writes the run's observations and returns the changes worth reacting to.
   *
   * Offers are global rather than per-user — two people watching the same route
   * share one price history — but the changes derived from them are per-user,
   * because they belong to whoever asked for the search.
   */
  async record(input: RecordObservationsInput): Promise<RecordedChange[]> {
    const deduped = dedupeOffers(input.observed);
    const observed = new Map(deduped.map((offer) => [fingerprintOf(offer), offer]));
    const known = await this.#knownInScope(input.queries, input.providerIds);

    const changes = classifyChanges({
      observed,
      known,
      covered: new Set(known.keys()),
    });
    if (changes.length === 0) {
      await this.#touchSeen(observed, input.now);
      return [];
    }

    const offerIds = await this.#upsert(observed, input.now);
    await this.#markGone(changes, known, input.now);

    // Paired up front rather than matched by position afterwards. A change
    // whose offer id cannot be resolved is dropped here, so indexing `changes`
    // against the inserted rows would shift every pairing past the first gap
    // and attribute each change to the wrong award.
    const pending = changes.flatMap((change) => {
      const offerId = offerIds.get(change.fingerprint) ?? known.get(change.fingerprint)?.id;
      if (offerId === undefined) return [];
      return [{ change, offerId }];
    });
    if (pending.length === 0) return [];

    const inserted = await this.db
      .insert(offerChanges)
      .values(
        pending.map(({ change, offerId }) => ({
          userId: input.userId,
          runId: input.runId,
          searchJobId: input.searchJobId,
          offerId,
          kind: change.kind,
          previousMileage: change.previousMileage,
          newMileage: change.newMileage,
          previousSeats: change.previousSeats,
          newSeats: change.newSeats,
          detectedAt: input.now,
        })),
      )
      .returning({ id: offerChanges.id, offerId: offerChanges.offerId });

    return pending.flatMap(({ change, offerId }, index) => {
      const row = inserted[index];
      if (row === undefined) return [];
      // Carried so a caller can decide whether this is worth reporting without
      // reading the offer back. Absent for a withdrawal, which by definition
      // was not observed this run — and which is never notified anyway.
      const offer = observed.get(change.fingerprint);
      return [{ ...change, id: row.id, offerId, ...(offer === undefined ? {} : { offer }) }];
    });
  }

  /** Refreshes last-seen without rewriting rows nothing changed on. */
  async #touchSeen(observed: ReadonlyMap<string, AwardOffer>, now: Date): Promise<void> {
    const fingerprints = [...observed.keys()];
    if (fingerprints.length === 0) return;
    await this.db
      .update(offers)
      .set({ lastSeenAt: now })
      .where(inArray(offers.fingerprint, fingerprints));
  }

  async #upsert(
    observed: ReadonlyMap<string, AwardOffer>,
    now: Date,
  ): Promise<Map<string, string>> {
    const values = [...observed].map(([fingerprint, offer]) => ({
      fingerprint,
      provider: offer.provider,
      providerRecordId: offer.providerRecordId ?? null,
      program: offer.program,
      origin: offer.origin.toUpperCase(),
      destination: offer.destination.toUpperCase(),
      flightDate: offer.flightDate,
      cabin: offer.cabin,
      mileageCost: offer.mileageCost,
      taxesCents: offer.taxesCents,
      remainingSeats: offer.remainingSeats,
      direct: offer.direct,
      airlines: offer.airlines,
      fidelity: offer.fidelity ?? 'itinerary',
      fareLabel: offer.fareLabel ?? null,
      providerLastSeen: offer.providerLastSeen ?? null,
      firstSeenAt: now,
      lastSeenAt: now,
      disappearedAt: null,
    }));
    if (values.length === 0) return new Map();

    const rows = await this.db
      .insert(offers)
      .values(values)
      .onConflictDoUpdate({
        target: offers.fingerprint,
        set: {
          mileageCost: sqlExcluded('mileage_cost'),
          taxesCents: sqlExcluded('taxes_cents'),
          remainingSeats: sqlExcluded('remaining_seats'),
          direct: sqlExcluded('direct'),
          airlines: sqlExcluded('airlines'),
          fidelity: sqlExcluded('fidelity'),
          fareLabel: sqlExcluded('fare_label'),
          providerRecordId: sqlExcluded('provider_record_id'),
          providerLastSeen: sqlExcluded('provider_last_seen'),
          lastSeenAt: now,
          // Clearing this is what lets a returning award be reported as new
          // again rather than staying silently withdrawn.
          disappearedAt: null,
        },
      })
      .returning({ id: offers.id, fingerprint: offers.fingerprint });

    return new Map(rows.map((row) => [row.fingerprint, row.id]));
  }

  async #markGone(
    changes: readonly DetectedChange[],
    known: ReadonlyMap<string, KnownOffer>,
    now: Date,
  ): Promise<void> {
    const ids = changes.flatMap((change) =>
      change.kind === 'gone' ? (known.get(change.fingerprint)?.id ?? []) : [],
    );
    if (ids.length === 0) return;
    await this.db.update(offers).set({ disappearedAt: now }).where(inArray(offers.id, ids));
  }

  /**
   * Offers already notified recently. The only volume control in the system:
   * it suppresses repeats of the same award rather than capping how many
   * awards a run may report, so a busy run never silently drops a find.
   */
  async recentlyNotified(userId: string, offerIds: readonly string[], since: Date): Promise<Set<string>> {
    if (offerIds.length === 0) return new Set();
    const rows = await this.db
      .selectDistinct({ offerId: offerChanges.offerId })
      .from(offerChanges)
      .where(
        and(
          eq(offerChanges.userId, userId),
          inArray(offerChanges.offerId, [...offerIds]),
          gte(offerChanges.notifiedAt, since),
        ),
      );
    return new Set(rows.map((row) => row.offerId));
  }

  async markNotified(changeIds: readonly string[], at: Date): Promise<void> {
    if (changeIds.length === 0) return;
    await this.db
      .update(offerChanges)
      .set({ notifiedAt: at })
      .where(inArray(offerChanges.id, [...changeIds]));
  }

  /** Detail for presenting changes, joined to the offer they describe. */
  async describe(changeIds: readonly string[]): Promise<ChangeDetailRow[]> {
    if (changeIds.length === 0) return [];
    const rows = await this.db
      .select({
        id: offerChanges.id,
        kind: offerChanges.kind,
        previousMileage: offerChanges.previousMileage,
        newMileage: offerChanges.newMileage,
        newSeats: offerChanges.newSeats,
        detectedAt: offerChanges.detectedAt,
        provider: offers.provider,
        program: offers.program,
        origin: offers.origin,
        destination: offers.destination,
        flightDate: offers.flightDate,
        cabin: offers.cabin,
        mileageCost: offers.mileageCost,
        taxesCents: offers.taxesCents,
        remainingSeats: offers.remainingSeats,
        direct: offers.direct,
        airlines: offers.airlines,
        fidelity: offers.fidelity,
        fareLabel: offers.fareLabel,
      })
      .from(offerChanges)
      .innerJoin(offers, eq(offerChanges.offerId, offers.id))
      .where(inArray(offerChanges.id, [...changeIds]))
      .orderBy(desc(offerChanges.detectedAt));
    return rows;
  }
}

/**
 * Drizzle has no helper for EXCLUDED, the pseudo-row Postgres exposes during an
 * upsert holding the values that failed to insert. Column names are literals
 * from the schema above, never user input.
 */
function sqlExcluded(column: string): SQL {
  return sql.raw(`excluded."${column}"`);
}

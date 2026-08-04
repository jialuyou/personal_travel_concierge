import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { FlightLeg, OfferFidelity } from '../core/search/model.js';
import { NO_STOP_LIMIT } from '../core/detection/interest.js';

/** Seats.aero cabin codes: economy, premium economy, business, first. */
export const cabinEnum = pgEnum('cabin', ['Y', 'W', 'J', 'F']);

/**
 * The change types worth acting on. `gone` is recorded for history and rarity
 * statistics but never notified on.
 */
export const changeKindEnum = pgEnum('change_kind', [
  'new',
  'cheaper',
  'more_seats',
  'better_cabin',
  'gone',
]);

export const runStatusEnum = pgEnum('run_status', [
  'running',
  'succeeded',
  'failed',
  'skipped_quota',
]);

/** How a search job or preference set expresses willingness to travel. */
export type DateWindow =
  | { kind: 'range'; start: string; end: string }
  | { kind: 'flexible'; around: string; plusMinusDays: number }
  | { kind: 'holiday'; name: string; padDays: number };

/**
 * One weighted input to an opportunity score, kept for explainability.
 *
 * Nothing computes these yet. Business-class saver space is rare enough that
 * the MVP notifies on every new or improved offer and lets change detection do
 * the filtering, so `score` and `scoreFactors` stay null. The shape is kept
 * because ranking is on the roadmap and adding it back should not be a
 * migration.
 */
export interface ScoreFactor {
  key: string;
  label: string;
  weight: number;
  /** Factor value mapped to 0..1 before weighting. */
  normalized: number;
  /** weight * normalized, so contributions sum to the final score. */
  contribution: number;
  detail?: string;
}

// ── Identity ─────────────────────────────────────────────────────────────────

/**
 * The MVP seeds exactly one row here and there is no login yet, but every
 * user-owned table carries a userId so multi-user support is a feature rather
 * than a migration.
 */
export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull(),
  displayName: text('display_name'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// ── Memory layer: preferences and search jobs ────────────────────────────────

/**
 * Standing travel preferences, deliberately stored apart from search logic.
 * Search jobs inherit from these, so changing home airports once updates every
 * job that has not explicitly overridden them.
 */
export const preferences = pgTable('preferences', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),

  homeAirports: text('home_airports').array().notNull().default([]),
  homeRegions: text('home_regions').array().notNull().default([]),
  destinationAirports: text('destination_airports').array().notNull().default([]),
  destinationRegions: text('destination_regions').array().notNull().default([]),

  cabins: cabinEnum('cabins').array().notNull().default(['J', 'F']),
  /** Loyalty programs as provider-neutral keys. Empty means no restriction. */
  programs: text('programs').array().notNull().default([]),
  dateWindows: jsonb('date_windows').$type<DateWindow[]>().notNull().default([]),

  /**
   * Only tell me about non-stop flights.
   *
   * A filter on what is *reported*, not on what is searched or stored. The
   * market data stays complete either way — a connection recorded today is what
   * makes tomorrow's price drop visible — and this decides whether it reaches
   * an inbox.
   */
  directOnly: boolean('direct_only').notNull().default(false),

  /**
   * The most connections worth an email.
   *
   * The looser sibling of `directOnly`, for routes no airline flies non-stop:
   * SFO to Shenyang exists as one stop through Beijing and as three hops via
   * Manila and Shenzhen, and only the first is a trip anyone wants. Defaults to
   * no limit so that adding it changes nothing for jobs that never asked.
   */
  maxStops: integer('max_stops').notNull().default(NO_STOP_LIMIT),

  /**
   * Only tell me about an award if a seat beside it can be bought for this,
   * in cents. Null asks nothing about cash at all.
   *
   * For travelling as two on one booking that cannot be made as one: a
   * business award on points for one passenger, an economy seat paid for
   * beside it. The price is looked up on the award's own flights rather than
   * the route — the cheapest economy from SFO to Shenyang that day was $796 on
   * a Shanghai routing while the award's Beijing itinerary cost $1,980, and
   * pairing those two numbers describes a trip with the passengers on
   * different aircraft.
   */
  maxCashCents: integer('max_cash_cents'),

  /**
   * Only tell me about awards the airline labels as saver-level.
   *
   * The difference between a business seat at 88,000 miles and the same seat at
   * 240,000, which is the whole reason for watching. Matched against the
   * airline's own fare label rather than a mileage number, so it does not need
   * a per-route threshold maintained by hand.
   *
   * The risk that comes with that: an offer whose label failed to parse matches
   * nothing, and a filter matching nothing looks exactly like a quiet market.
   * The agent raises a run problem when this is on and no offer carried a label
   * at all, so the failure is visible rather than silent.
   */
  saverOnly: boolean('saver_only').notNull().default(false),

  /** Defaults inherited by search jobs that do not override them. */
  defaultSchedule: text('default_schedule').notNull().default('0 * * * *'),
  /** Reserved for ranking; see ScoreFactor. Nothing reads it today. */
  minScore: integer('min_score').notNull().default(0),
  /**
   * Dormant, like `minScore`. Nothing reads it.
   *
   * It used to be the volume control: an offer stayed quiet for this long after
   * being emailed. A clock turned out to be the wrong measure — it lets the
   * identical award return to the inbox a day later, and a sweep that fails or
   * a calendar that flickers reliably produces exactly that, since the award is
   * recorded as withdrawn and meets the next run as new. Suppression is now
   * against what the last email actually said (`worthReporting`), which needs
   * no duration. Kept because a future digest may well want "no more than one
   * mail per hour", which is a real use for a cooldown and a different one.
   */
  cooldownHours: integer('cooldown_hours').notNull().default(24),

  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * An independently addressable monitoring instruction. One user may have many.
 * Nullable columns mean "inherit from preferences" rather than "empty", which
 * keeps preference changes propagating without rewriting every job.
 */
export const searchJobs = pgTable(
  'search_jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    enabled: boolean('enabled').notNull().default(true),

    originAirports: text('origin_airports').array(),
    originRegions: text('origin_regions').array(),
    destinationAirports: text('destination_airports').array(),
    destinationRegions: text('destination_regions').array(),
    cabins: cabinEnum('cabins').array(),
    programs: text('programs').array(),
    dateWindows: jsonb('date_windows').$type<DateWindow[]>(),

    /** Standard five-field cron expression, evaluated in UTC. */
    schedule: text('schedule'),
    minScore: integer('min_score'),
    cooldownHours: integer('cooldown_hours'),
    /** Null inherits from preferences, as the other nullable columns do. */
    directOnly: boolean('direct_only'),
    maxStops: integer('max_stops'),
    maxCashCents: integer('max_cash_cents'),
    saverOnly: boolean('saver_only'),

    lastRunAt: timestamp('last_run_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('search_jobs_user_enabled_idx').on(t.userId, t.enabled)],
);

// ── Execution history ────────────────────────────────────────────────────────

export const runs = pgTable(
  'runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    searchJobId: uuid('search_job_id')
      .notNull()
      .references(() => searchJobs.id, { onDelete: 'cascade' }),
    /** Which agent produced this run, e.g. "award-search". */
    agentId: text('agent_id').notNull(),
    status: runStatusEnum('status').notNull().default('running'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    providerCallsUsed: integer('provider_calls_used').notNull().default(0),
    offersSeen: integer('offers_seen').notNull().default(0),
    changesDetected: integer('changes_detected').notNull().default(0),
    notificationsSent: integer('notifications_sent').notNull().default(0),
    /**
     * Non-fatal trouble: a blocked provider, a job that expanded to nothing.
     * Separate from `error` because a run can complete usefully while one
     * source was unreachable, and a monitor that reports a clean success when
     * it could not actually look is worse than one that fails loudly.
     */
    problems: jsonb('problems').$type<string[]>().notNull().default([]),
    error: text('error'),
  },
  (t) => [index('runs_job_started_idx').on(t.searchJobId, t.startedAt)],
);

// ── Market data (global, intentionally not user-owned) ───────────────────────

/**
 * Current known state of one award opportunity, one row per fingerprint.
 * Global rather than per-user: two people watching SFO-HND should share one
 * price history, which is what makes the rarity signal statistically useful.
 */
export const offers = pgTable(
  'offers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** sha256 of provider|program|origin|destination|flightDate|cabin. */
    fingerprint: text('fingerprint').notNull(),
    /** Which SearchProvider observed this, e.g. "seats-aero". */
    provider: text('provider').notNull(),
    /** Provider-native record id, for later detail lookups. */
    providerRecordId: text('provider_record_id'),

    program: text('program').notNull(),
    origin: text('origin').notNull(),
    destination: text('destination').notNull(),
    flightDate: date('flight_date', { mode: 'string' }).notNull(),
    cabin: cabinEnum('cabin').notNull(),

    mileageCost: integer('mileage_cost').notNull(),
    /** Taxes in cents, avoiding floating point on money. */
    taxesCents: integer('taxes_cents').notNull().default(0),
    remainingSeats: integer('remaining_seats').notNull().default(0),
    direct: boolean('direct').notNull().default(false),
    airlines: text('airlines').array().notNull().default([]),
    /**
     * The legs flown, in order, when the provider reported them. Null at
     * calendar fidelity, where the airline gave a price and nothing else.
     */
    legs: jsonb('legs').$type<FlightLeg[]>(),

    /**
     * Whether this came from a flexible-date calendar or a full itinerary. A
     * calendar price is real but its seat count and carriers are placeholders,
     * so anything presenting the offer needs to know not to state them as fact.
     * Text rather than an enum so a third fidelity never needs a migration.
     */
    fidelity: text('fidelity').$type<OfferFidelity>().notNull().default('itinerary'),
    /** The airline's own fare label, e.g. "Saver Award". */
    fareLabel: text('fare_label'),

    providerLastSeen: timestamp('provider_last_seen', { withTimezone: true }),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    /** Set when a sweep covering this offer stops returning it. */
    disappearedAt: timestamp('disappeared_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('offers_fingerprint_idx').on(t.fingerprint),
    index('offers_route_idx').on(t.origin, t.destination, t.cabin),
    index('offers_flight_date_idx').on(t.flightDate),
  ],
);

/**
 * Rolling price distribution per route and program, recomputed from offers.
 * Answers "is 80k actually good for this route?", which is the difference
 * between a useful alert and noise.
 */
export const routeStats = pgTable(
  'route_stats',
  {
    origin: text('origin').notNull(),
    destination: text('destination').notNull(),
    cabin: cabinEnum('cabin').notNull(),
    program: text('program').notNull(),

    minMileage: integer('min_mileage').notNull(),
    p10Mileage: integer('p10_mileage').notNull(),
    p50Mileage: integer('p50_mileage').notNull(),
    sampleCount: integer('sample_count').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.origin, t.destination, t.cabin, t.program] })],
);

/**
 * Cash fare baseline for cents-per-point. Refreshed weekly rather than per run
 * because the upstream cash APIs sit on small free tiers.
 */
export const cashBaselines = pgTable(
  'cash_baselines',
  {
    origin: text('origin').notNull(),
    destination: text('destination').notNull(),
    cabin: cabinEnum('cabin').notNull(),
    priceUsd: integer('price_usd').notNull(),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.origin, t.destination, t.cabin] })],
);

// ── Detected opportunities ───────────────────────────────────────────────────

/**
 * An observed transition for an offer. This is the unit that notification, the
 * dashboard, and future agents all consume, and in the MVP every row of it is
 * worth telling someone about — detecting the change *is* the filter.
 */
export const offerChanges = pgTable(
  'offer_changes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    searchJobId: uuid('search_job_id')
      .notNull()
      .references(() => searchJobs.id, { onDelete: 'cascade' }),
    offerId: uuid('offer_id')
      .notNull()
      .references(() => offers.id, { onDelete: 'cascade' }),

    kind: changeKindEnum('kind').notNull(),
    previousMileage: integer('previous_mileage'),
    newMileage: integer('new_mileage'),
    previousSeats: integer('previous_seats'),
    newSeats: integer('new_seats'),

    /**
     * How much was known about the offer when this change was detected, which
     * is not always what `offers.fidelity` says now — that row is rewritten in
     * place as the award is learned about, so it cannot answer what an earlier
     * email actually described. Null on rows written before this was recorded.
     */
    fidelity: text('fidelity').$type<OfferFidelity>(),
    /**
     * The flights this change was reported as, so a later email can tell a
     * genuinely different routing from one already described. Null for a
     * withdrawal, and for a calendar row that never named a flight.
     */
    routing: text('routing'),

    /** 0..100. Always null today; reserved for ranking. */
    score: integer('score'),
    scoreFactors: jsonb('score_factors').$type<ScoreFactor[]>(),

    notifiedAt: timestamp('notified_at', { withTimezone: true }),
    detectedAt: timestamp('detected_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('offer_changes_run_idx').on(t.runId),
    index('offer_changes_offer_detected_idx').on(t.offerId, t.detectedAt),
    index('offer_changes_user_score_idx').on(t.userId, t.score),
  ],
);

// ── Notification ─────────────────────────────────────────────────────────────

/**
 * Per-user delivery targets. `type` is text rather than an enum so adding
 * telegram or push is a row, not a migration. `config` holds channel-specific
 * settings such as an address or chat id.
 */
export const notificationChannels = pgTable(
  'notification_channels',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('notification_channels_user_idx').on(t.userId, t.enabled)],
);

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    runId: uuid('run_id').references(() => runs.id, { onDelete: 'set null' }),
    channelType: text('channel_type').notNull(),
    subject: text('subject').notNull(),
    body: text('body').notNull(),
    /** Model that wrote the summary, or null when the template fallback ran. */
    summaryModel: text('summary_model'),
    offerChangeIds: jsonb('offer_change_ids').$type<string[]>().notNull().default([]),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('notifications_user_sent_idx').on(t.userId, t.sentAt)],
);

// ── Event bus (durable outbox) ───────────────────────────────────────────────

/**
 * Append-only event log. Publishing writes here in the same transaction as the
 * state change, so a crash between "award found" and "email sent" is
 * recoverable and future agents can subscribe without touching search code.
 * `type` is text so new event kinds never require a migration.
 */
export const events = pgTable(
  'events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    type: text('type').notNull(),
    /** Null for system-wide events with no owning user. */
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    /** Null until every subscriber has handled it. */
    processedAt: timestamp('processed_at', { withTimezone: true }),
    error: text('error'),
  },
  (t) => [
    index('events_unprocessed_idx').on(t.processedAt, t.occurredAt),
    index('events_type_idx').on(t.type, t.occurredAt),
  ],
);

// ── Provider quota ───────────────────────────────────────────────────────────

/**
 * Daily provider call ledger, keyed by UTC day to match Seats.aero's reset.
 * Persisted rather than in-memory so a container restart cannot blow the budget.
 */
export const providerQuota = pgTable(
  'provider_quota',
  {
    provider: text('provider').notNull(),
    utcDay: date('utc_day', { mode: 'string' }).notNull(),
    callsUsed: integer('calls_used').notNull().default(0),
    /** Last value the provider reported remaining, for reconciliation. */
    remainingReported: integer('remaining_reported'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.provider, t.utcDay] })],
);

/**
 * A standing question about money rather than miles: "tell me if a seat in this
 * cabin, on this route, on any of these dates, can be bought for under X".
 *
 * Kept apart from `search_jobs` rather than folded into them. The two look
 * alike from a distance — a route, some dates, a cron expression — but award
 * monitoring reasons about scarcity in miles, with thresholds meaning "enough
 * of a drop to be worth an email" calibrated to a currency where 12,000 is
 * noise. Teaching that code to also speak dollars, where 12,000 is a year's
 * travel budget, buys shared plumbing at the price of the one component whose
 * subtlety is load-bearing.
 */
export const cashWatches = pgTable(
  'cash_watches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    enabled: boolean('enabled').notNull().default(true),

    origin: text('origin').notNull(),
    destination: text('destination').notNull(),
    /** 0 for non-stop only. Per-watch because it differs by route. */
    maxStops: integer('max_stops').notNull().default(NO_STOP_LIMIT),
    dateWindows: jsonb('date_windows').$type<DateWindow[]>().notNull().default([]),

    /**
     * Cabin code to price ceiling in cents, e.g. `{"W":145000,"J":200000}`.
     * A cabin absent here is not watched. One page load prices every cabin, so
     * watching a second one is free.
     */
    limits: jsonb('limits').$type<Record<string, number>>().notNull().default({}),

    schedule: text('schedule').notNull(),
    lastRunAt: timestamp('last_run_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('cash_watches_user_idx').on(t.userId, t.enabled)],
);

/**
 * A fare seen at a price, on flights specific enough to rebook from.
 *
 * The signature is what makes "do not tell me twice" mean what a person means
 * by it: the same flights at the same times on the same date are the same
 * offer, and a price is the only thing about it worth a second email.
 */
export const cashSightings = pgTable(
  'cash_sightings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    watchId: uuid('watch_id')
      .notNull()
      .references(() => cashWatches.id, { onDelete: 'cascade' }),

    origin: text('origin').notNull(),
    destination: text('destination').notNull(),
    flightDate: date('flight_date', { mode: 'string' }).notNull(),
    cabin: cabinEnum('cabin').notNull(),
    /** Departure, arrival and connections, which together name the flights. */
    signature: text('signature').notNull(),

    priceCents: integer('price_cents').notNull(),
    stops: integer('stops').notNull(),
    connections: text('connections').array().notNull().default([]),
    departAt: text('depart_at').notNull(),
    arriveAt: text('arrive_at'),
    fareName: text('fare_name'),

    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    /** When this was last emailed, and at what price, which is what dedupes. */
    notifiedAt: timestamp('notified_at', { withTimezone: true }),
    notifiedPriceCents: integer('notified_price_cents'),
  },
  (t) => [
    uniqueIndex('cash_sightings_identity_idx').on(
      t.userId,
      t.origin,
      t.destination,
      t.flightDate,
      t.cabin,
      t.signature,
    ),
    index('cash_sightings_watch_idx').on(t.watchId, t.flightDate),
  ],
);

// ── Monitor health ───────────────────────────────────────────────────────────

/**
 * The fault currently outstanding against one job or watch, if any.
 *
 * State rather than history: one row per thing being monitored, replaced as the
 * fault changes and deleted when it clears. What it exists to answer is "have I
 * already said this, and when", because the alternative is eight emails a day
 * about one broken selector.
 *
 * `brokenSince` is kept separately from `notifiedAt` because they answer
 * different questions — when coverage started being lost, versus when someone
 * was last told — and the recovery email needs the first.
 */
export const healthAlarms = pgTable(
  'health_alarms',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** The pipeline, e.g. "award-search". */
    source: text('source').notNull(),
    /** The job or watch id. Not a foreign key: it spans two unrelated tables. */
    subjectId: text('subject_id').notNull(),
    label: text('label').notNull(),

    /** Fingerprint of the fault as it stands, with dates and counts filed off. */
    signature: text('signature').notNull(),
    problems: jsonb('problems').$type<string[]>().notNull().default([]),
    fatal: boolean('fatal').notNull().default(false),

    brokenSince: timestamp('broken_since', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    /** Null while a fault is known but has not been mailed about yet. */
    notifiedAt: timestamp('notified_at', { withTimezone: true }),
    /**
     * Which fault was last successfully mailed about, which is not always the
     * one above. A fault that changes shape while the mailer is down would
     * otherwise inherit the delivered fault's timestamp and serve out its quiet
     * period, so the escalation nobody received would also be the one nobody
     * hears about.
     */
    notifiedSignature: text('notified_signature'),
  },
  (t) => [uniqueIndex('health_alarms_subject_idx').on(t.userId, t.source, t.subjectId)],
);

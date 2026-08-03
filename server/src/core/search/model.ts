/**
 * Provider-neutral search model. Every SearchProvider translates its native
 * response into these types, so ranking, detection, and notification never
 * learn that Seats.aero exists.
 */

export type Cabin = 'Y' | 'W' | 'J' | 'F';

export const CABINS: readonly Cabin[] = ['Y', 'W', 'J', 'F'];

/** Ordered worst to best, so "better cabin" is a numeric comparison. */
export const CABIN_RANK: Record<Cabin, number> = { Y: 0, W: 1, J: 2, F: 3 };

/**
 * How much a provider actually told us about an offer.
 *
 * Airline flexible-date calendars price a whole month in one request but say
 * only "this date costs this much". Fetching a single day's itineraries costs
 * another request and adds seats, carriers and fare type. Recording which we
 * have keeps a notification honest about what it knows.
 */
export type OfferFidelity = 'calendar' | 'itinerary';

/**
 * The cheapest award price on one date, as a flexible-date calendar reports
 * it. Monitoring runs on these because they are cheap to collect; itineraries
 * are fetched only once a price is worth acting on.
 */
export interface AwardCalendarDay {
  origin: string;
  destination: string;
  date: string;
  cabin: Cabin;
  mileageCost: number;
  taxesCents: number;
  /** Set when the airline itself flags the date as a low, e.g. United's "Lowest". */
  flaggedLowest?: boolean;
  /**
   * The airline's own award level, e.g. United's "Saver" or "Standard".
   *
   * Present at this fidelity because United's calendar states it per price, and
   * it is the single most decision-relevant thing about an award — 55,000 miles
   * against 448,500 on the same route and date.
   */
  fareLabel?: string;
}

/** A single award opportunity as observed at a point in time. */
/**
 * One flown segment of an itinerary.
 *
 * Recorded because an award is not identified by its endpoints. Two business
 * saver seats from SFO to Shenyang on the same day at the same price can be
 * entirely different propositions — one connecting once through Shanghai, the
 * other three times through Taipei and Guangzhou — and nothing above this level
 * can tell them apart.
 */
export interface FlightLeg {
  origin: string;
  destination: string;
  /** Marketing carrier code, e.g. "BR". */
  carrier: string;
  flightNumber: string;
  /** Local departure time as the airline stated it, e.g. "2026-10-15 01:10". */
  departAt?: string;
  /** Local arrival time, in the same form. */
  arriveAt?: string;
}

/** A route, a date and a cabin, priced in money rather than miles. */
export interface CashFareQuery {
  origin: string;
  destination: string;
  date: string;
  cabin: Cabin;
}

/**
 * One buyable itinerary and what each cabin costs on it.
 *
 * Deliberately per-itinerary rather than a cheapest-on-the-route figure, which
 * is the mistake this type exists to prevent. Asking "what does economy cost
 * from SFO to Shenyang that day" answers $796 — the Juneyao routing through
 * Shanghai leaving at 1:00 PM. The business award being considered was the
 * 10:35 AM through Beijing, where economy is $1,980. Pairing the two numbers
 * describes a trip that cannot be bought: two people on different aircraft.
 */
export interface CashItinerary {
  origin: string;
  destination: string;
  /** Local departure time as shown, normalised to 24-hour "10:35". */
  departAt: string;
  arriveAt?: string;
  stops: number;
  /** Connecting airports in order, e.g. ["PEK"]. */
  connections: string[];
  prices: CashPrice[];
}

export interface CashPrice {
  cabin: Cabin;
  /** United's own name for the fare family, e.g. "United Economy". */
  fareName: string;
  priceCents: number;
}

export interface AwardOffer {
  /** SearchProvider id that observed this, e.g. "seats-aero". */
  provider: string;
  /** Provider-native record id, for later detail lookups. */
  providerRecordId?: string;
  /** Loyalty program key, e.g. "united". */
  program: string;
  origin: string;
  destination: string;
  /** ISO date, YYYY-MM-DD. */
  flightDate: string;
  cabin: Cabin;
  mileageCost: number;
  /** Cents, to keep money off floating point. */
  taxesCents: number;
  remainingSeats: number;
  direct: boolean;
  airlines: string[];
  /**
   * The legs actually flown, in order, when the provider reported them. Absent
   * at calendar fidelity, where the airline has stated a price and nothing else.
   */
  legs?: FlightLeg[];
  /** When the provider last verified this, if it reports freshness. */
  providerLastSeen?: Date;

  /**
   * Defaults to itinerary-level. A calendar-level offer carries a real price
   * but placeholder seats, routing and carriers, so anything presenting it
   * must not claim more than the airline said.
   */
  fidelity?: OfferFidelity;
  /** The airline's own fare label, e.g. "Saver Award" — the thing worth knowing. */
  fareLabel?: string;
  /** True when a premium price is only partly in that cabin. */
  mixedCabin?: boolean;
}

/** A fully expanded query. Origins and destinations are concrete IATA codes. */
export interface AwardSearchQuery {
  origins: string[];
  destinations: string[];
  cabins: Cabin[];
  /** Empty means no program restriction. */
  programs: string[];
  startDate: string;
  endDate: string;
  /**
   * That the caller will only act on discounted awards.
   *
   * A hint about where to spend, not a filter on what comes back: every
   * calendar price is reported either way. It lets a provider skip the
   * expensive second phase on a month the airline has priced entirely at
   * standard levels, where detailing the cheapest few answers a question —
   * "is it nonstop?" — about fares that are going to be discarded regardless.
   */
  saverOnly?: boolean;
}

export interface AwardSearchResult {
  offers: AwardOffer[];
  /** Provider calls actually consumed, for quota accounting. */
  callsUsed: number;
  /** Provider's own remaining-quota figure when it reports one. */
  quotaRemaining?: number;
  /**
   * Things that went wrong without the search failing.
   *
   * A provider that returns offers has succeeded as far as the run is
   * concerned, and most of what it recovers from is genuinely not worth
   * reporting. What is: a gap that could hide exactly what the run was looking
   * for, where the result and an honestly empty market are the same silence.
   */
  problems?: string[];
}

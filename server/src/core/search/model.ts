/**
 * Provider-neutral search model. Every SearchProvider translates its native
 * response into these types, so ranking, detection, and notification never
 * learn that Seats.aero exists.
 */

export type Cabin = 'Y' | 'W' | 'J' | 'F';

export const CABINS: readonly Cabin[] = ['Y', 'W', 'J', 'F'];

/** Ordered worst to best, so "better cabin" is a numeric comparison. */
export const CABIN_RANK: Record<Cabin, number> = { Y: 0, W: 1, J: 2, F: 3 };

/** A single award opportunity as observed at a point in time. */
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
  /** When the provider last verified this, if it reports freshness. */
  providerLastSeen?: Date;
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
}

export interface AwardSearchResult {
  offers: AwardOffer[];
  /** Provider calls actually consumed, for quota accounting. */
  callsUsed: number;
  /** Provider's own remaining-quota figure when it reports one. */
  quotaRemaining?: number;
}

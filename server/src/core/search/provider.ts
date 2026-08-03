import type { AwardSearchQuery, AwardSearchResult, CashFareQuery, CashItinerary } from './model.js';

/**
 * The seam that keeps the platform independent of any one award data source.
 * Seats.aero is the first implementation; airline APIs, scrapers, or a second
 * aggregator can be added without downstream changes.
 */
export interface SearchProvider {
  readonly id: string;
  readonly displayName: string;

  /**
   * Predicted call cost of a query, used to budget against a daily quota
   * *before* spending any of it. Providers that batch multiple routes into one
   * request report that saving here.
   */
  estimateCalls(query: AwardSearchQuery): number;

  search(query: AwardSearchQuery, signal?: AbortSignal): Promise<AwardSearchResult>;
}

/** Thrown when a provider refuses work because the quota is exhausted. */
export class ProviderQuotaExhaustedError extends Error {
  constructor(
    readonly provider: string,
    message = `Provider ${provider} quota exhausted`,
  ) {
    super(message);
    this.name = 'ProviderQuotaExhaustedError';
  }
}

/** Thrown for provider-side failures that are worth retrying later. */
export class ProviderUnavailableError extends Error {
  constructor(
    readonly provider: string,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ProviderUnavailableError';
  }
}

/**
 * A provider that can also price a date in money.
 *
 * Optional, and asked for by feature rather than by name, because only United
 * implements it and only for a narrow purpose: deciding whether the companion
 * seat beside a business award can be bought.
 */
export interface CashFareSource {
  cashItineraries(query: CashFareQuery): Promise<CashItinerary[]>;
}

export function asCashFareSource(provider: SearchProvider): CashFareSource | null {
  const candidate = provider as Partial<CashFareSource>;
  return typeof candidate.cashItineraries === 'function' ? (candidate as CashFareSource) : null;
}

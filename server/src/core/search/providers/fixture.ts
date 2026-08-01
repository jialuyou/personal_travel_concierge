/**
 * A search provider that fabricates plausible award inventory.
 *
 * Its purpose is to let the rest of the platform — expansion, change
 * detection, scoring, summarisation, notification — be built and exercised
 * end to end without depending on any vendor. It is not a stub that returns
 * empty results: the pipeline is only worth testing against data that has the
 * shape and variety of the real thing.
 *
 * Output is deterministic for a given query and seed, so a run repeated with
 * the same seed produces identical offers and change detection correctly sees
 * nothing new. Advancing the seed simulates the market moving.
 */

import type { AwardOffer, AwardSearchQuery, AwardSearchResult, Cabin } from '../model.js';
import type { SearchProvider } from '../provider.js';
import { addDays } from '../dates.js';

/** Guards against a wide job generating an unreviewably large fixture set. */
const MAX_OFFERS = 400;

/** Typical one-way long-haul redemption ranges, in miles. */
const MILEAGE_BANDS: Record<Cabin, [number, number]> = {
  Y: [25_000, 45_000],
  W: [45_000, 75_000],
  J: [70_000, 140_000],
  F: [110_000, 260_000],
};

/** Rough odds that a given route, date and cabin has any space at all. */
const AVAILABILITY_BY_CABIN: Record<Cabin, number> = { Y: 0.55, W: 0.3, J: 0.22, F: 0.08 };

/** Operating carriers a program plausibly shows, so results look coherent. */
const PROGRAM_CARRIERS: Record<string, string[]> = {
  united: ['UA', 'NH', 'LH', 'OZ', 'SQ'],
  aeroplan: ['AC', 'NH', 'LH', 'BR', 'TG'],
  aircanada: ['AC', 'NH', 'LH', 'BR', 'TG'],
  lifemiles: ['UA', 'AV', 'LH', 'SQ'],
  flyingblue: ['AF', 'KL', 'DL'],
  delta: ['DL', 'KL', 'AF', 'KE'],
  american: ['AA', 'JL', 'CX', 'QR'],
  british: ['BA', 'AA', 'JL', 'QR'],
  alaska: ['AS', 'JL', 'CX', 'AY'],
  virginatlantic: ['VS', 'DL', 'NH'],
  singapore: ['SQ', 'NH', 'LH'],
  cathay: ['CX', 'JL', 'AA'],
  turkish: ['TK', 'UA'],
  emirates: ['EK'],
  lufthansa: ['LH', 'LX', 'OS', 'UA'],
};

const FALLBACK_CARRIERS = ['UA', 'AC', 'NH', 'LH'];

/** FNV-1a: small, dependency-free, and good enough to spread seeds. */
function hash(text: string): number {
  let value = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 0x01000193);
  }
  return value >>> 0;
}

/** mulberry32, so a seed yields a stable stream rather than Math.random noise. */
function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function pick<T>(random: () => number, items: readonly T[]): T {
  // Callers only pass non-empty lists; the assertion keeps that local.
  return items[Math.floor(random() * items.length)] as T;
}

function between(random: () => number, min: number, max: number, step = 1): number {
  const span = Math.floor((max - min) / step) + 1;
  return min + Math.floor(random() * span) * step;
}

function datesInRange(startDate: string, endDate: string): string[] {
  const dates: string[] = [];
  for (let date = startDate; date <= endDate; date = addDays(date, 1)) {
    dates.push(date);
  }
  return dates;
}

export interface FixtureProviderOptions {
  /**
   * Shifts the whole generated market. The scheduler advances this between
   * runs so change detection has genuine movement to classify; tests pin it.
   */
  seed?: number;
  /** Scales how much space exists, for exercising the empty and flooded cases. */
  availabilityScale?: number;
}

export class FixtureSearchProvider implements SearchProvider {
  readonly id = 'fixture';
  readonly displayName = 'Fixture (generated sample data)';

  readonly #seed: number;
  readonly #scale: number;

  constructor({ seed = 0, availabilityScale = 1 }: FixtureProviderOptions = {}) {
    this.#seed = seed;
    this.#scale = availabilityScale;
  }

  /** Mirrors an aggregator that batches a whole query into one request. */
  estimateCalls(): number {
    return 1;
  }

  search(query: AwardSearchQuery): Promise<AwardSearchResult> {
    const offers: AwardOffer[] = [];
    const dates = datesInRange(query.startDate, query.endDate);
    // No program restriction still has to produce something attributable.
    const programs = query.programs.length > 0 ? query.programs : ['united', 'aeroplan'];

    outer: for (const origin of query.origins) {
      for (const destination of query.destinations) {
        if (origin === destination) continue;
        for (const date of dates) {
          for (const cabin of query.cabins) {
            for (const program of programs) {
              const key = `${this.#seed}|${program}|${origin}|${destination}|${date}|${cabin}`;
              const random = rng(hash(key));

              const odds = Math.min(1, AVAILABILITY_BY_CABIN[cabin] * this.#scale);
              if (random() > odds) continue;

              offers.push(this.#offer(random, { program, origin, destination, date, cabin }));
              if (offers.length >= MAX_OFFERS) break outer;
            }
          }
        }
      }
    }

    return Promise.resolve({ offers, callsUsed: 1 });
  }

  #offer(
    random: () => number,
    where: { program: string; origin: string; destination: string; date: string; cabin: Cabin },
  ): AwardOffer {
    const [floor, ceiling] = MILEAGE_BANDS[where.cabin];
    const carriers = PROGRAM_CARRIERS[where.program] ?? FALLBACK_CARRIERS;

    const direct = random() < 0.4;
    // Non-stops command a premium often enough that scoring should see it.
    const mileageCost = between(random, floor, ceiling, 500) + (direct ? 5_000 : 0);
    const marketing = pick(random, carriers);
    const airlines = direct ? [marketing] : [marketing, pick(random, carriers)];

    return {
      provider: this.id,
      providerRecordId: `fixture-${hash(`${where.origin}${where.destination}${where.date}${where.cabin}`)}`,
      program: where.program,
      origin: where.origin,
      destination: where.destination,
      flightDate: where.date,
      cabin: where.cabin,
      mileageCost,
      taxesCents: between(random, 560, 15_000, 10),
      remainingSeats: between(random, 1, 6),
      direct,
      airlines: [...new Set(airlines)],
    };
  }
}

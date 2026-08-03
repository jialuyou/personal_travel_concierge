/**
 * The memory layer: what the platform remembers about a user between runs.
 *
 * Preferences are standing intent ("I fly business out of the Bay Area").
 * Search jobs are individual monitoring instructions that inherit from that
 * intent. Keeping them apart is what lets a user change home airports once and
 * have every job follow, instead of editing each job in turn.
 */

import type { Cabin } from '../search/model.js';
import type { DateWindow } from '../../db/schema.js';

export type { Cabin, DateWindow };

/**
 * Somewhere to fly from or to, before expansion. Regions are resolved to
 * airports later; holding both lets a job say "the Bay Area plus LAX".
 */
export interface PlaceSelection {
  airports: string[];
  regions: string[];
}

/** Standing preferences, fully populated. */
export interface Preferences {
  userId: string;
  home: PlaceSelection;
  destinations: PlaceSelection;
  cabins: Cabin[];
  programs: string[];
  dateWindows: DateWindow[];
  defaultSchedule: string;
  minScore: number;
  cooldownHours: number;
  /** Report only non-stop flights. Filters notifications, not the search. */
  directOnly: boolean;
  /**
   * The most connections worth hearing about. `NO_STOP_LIMIT` means no limit —
   * a sentinel rather than null because preferences are the fallback layer and
   * cannot themselves be unset. Only applied where the stop count is actually
   * known; see `isOfInterest`.
   */
  maxStops: number;
  /**
   * Ceiling in cents on a companion economy seat on the award's own flights.
   * Null asks nothing about cash.
   */
  maxCashCents: number | null;
  /** Report only awards the airline labels saver-level. */
  saverOnly: boolean;
  updatedAt: Date;
}

/**
 * A search job as stored. Null means "inherit from preferences"; an empty
 * array means "deliberately none". Collapsing those two would make it
 * impossible to express a job that overrides a preference with nothing.
 */
export interface SearchJob {
  id: string;
  userId: string;
  name: string;
  enabled: boolean;
  originAirports: string[] | null;
  originRegions: string[] | null;
  destinationAirports: string[] | null;
  destinationRegions: string[] | null;
  cabins: Cabin[] | null;
  programs: string[] | null;
  dateWindows: DateWindow[] | null;
  schedule: string | null;
  minScore: number | null;
  cooldownHours: number | null;
  directOnly: boolean | null;
  maxStops: number | null;
  maxCashCents: number | null;
  saverOnly: boolean | null;
  lastRunAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Every job field that falls back to preferences when left null. */
export const INHERITABLE_FIELDS = [
  'originAirports',
  'originRegions',
  'destinationAirports',
  'destinationRegions',
  'cabins',
  'programs',
  'dateWindows',
  'schedule',
  'minScore',
  'cooldownHours',
  'directOnly',
  'maxStops',
  'maxCashCents',
  'saverOnly',
] as const;

export type InheritableField = (typeof INHERITABLE_FIELDS)[number];

/**
 * A search job with inheritance applied — the only shape the agent, scheduler,
 * and notification gate should ever see, so none of them has to know that
 * inheritance exists.
 */
export interface ResolvedSearchJob {
  id: string;
  userId: string;
  name: string;
  enabled: boolean;
  origins: PlaceSelection;
  destinations: PlaceSelection;
  cabins: Cabin[];
  programs: string[];
  dateWindows: DateWindow[];
  schedule: string;
  minScore: number;
  cooldownHours: number;
  directOnly: boolean;
  maxStops: number;
  maxCashCents: number | null;
  saverOnly: boolean;
  lastRunAt: Date | null;
  /** Fields that came from preferences, so clients can label them as such. */
  inherited: InheritableField[];
}

/**
 * Inputs spell out `| undefined` on every optional property rather than
 * relying on `?` alone. Under exactOptionalPropertyTypes those differ, and
 * request bodies decoded from JSON genuinely carry explicit undefined for
 * fields the client omitted.
 */
export type PreferencesInput = {
  [K in keyof Omit<Preferences, 'userId' | 'updatedAt'>]?: Preferences[K] | undefined;
};

export interface SearchJobInput {
  name: string;
  enabled?: boolean | undefined;
  originAirports?: string[] | null | undefined;
  originRegions?: string[] | null | undefined;
  destinationAirports?: string[] | null | undefined;
  destinationRegions?: string[] | null | undefined;
  cabins?: Cabin[] | null | undefined;
  programs?: string[] | null | undefined;
  dateWindows?: DateWindow[] | null | undefined;
  schedule?: string | null | undefined;
  minScore?: number | null | undefined;
  cooldownHours?: number | null | undefined;
  directOnly?: boolean | null | undefined;
  maxStops?: number | null | undefined;
  maxCashCents?: number | null | undefined;
  saverOnly?: boolean | null | undefined;
}

/** Same fields as creation, but a name change is optional too. */
export type SearchJobUpdate = {
  [K in keyof SearchJobInput]?: SearchJobInput[K] | undefined;
};

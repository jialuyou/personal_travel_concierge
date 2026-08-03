/**
 * Wire representations. Kept apart from the storage types so the database
 * schema can change without silently reshaping the public API.
 */

import { searchJobProblems } from '../core/memory/inheritance.js';
import type {
  InheritableField,
  Preferences,
  ResolvedSearchJob,
  SearchJob,
} from '../core/memory/model.js';

export interface PreferencesResource {
  home: Preferences['home'];
  destinations: Preferences['destinations'];
  cabins: Preferences['cabins'];
  programs: string[];
  dateWindows: Preferences['dateWindows'];
  defaultSchedule: string;
  minScore: number;
  cooldownHours: number;
  directOnly: boolean;
  maxStops: number;
  maxCashCents: number | null;
  saverOnly: boolean;
  updatedAt: string;
}

export function presentPreferences(preferences: Preferences): PreferencesResource {
  return {
    home: preferences.home,
    destinations: preferences.destinations,
    cabins: preferences.cabins,
    programs: preferences.programs,
    dateWindows: preferences.dateWindows,
    defaultSchedule: preferences.defaultSchedule,
    minScore: preferences.minScore,
    cooldownHours: preferences.cooldownHours,
    directOnly: preferences.directOnly,
    maxStops: preferences.maxStops,
    maxCashCents: preferences.maxCashCents,
    saverOnly: preferences.saverOnly,
    updatedAt: preferences.updatedAt.toISOString(),
  };
}

/**
 * A job is presented three ways at once because a client needs all three:
 * `overrides` to render form fields that can be cleared back to inheriting,
 * `effective` to show what will actually be searched, and `inherited` to label
 * which of those values came from preferences.
 */
export interface SearchJobResource {
  id: string;
  name: string;
  enabled: boolean;
  overrides: {
    originAirports: string[] | null;
    originRegions: string[] | null;
    destinationAirports: string[] | null;
    destinationRegions: string[] | null;
    cabins: ResolvedSearchJob['cabins'] | null;
    programs: string[] | null;
    dateWindows: ResolvedSearchJob['dateWindows'] | null;
    schedule: string | null;
    minScore: number | null;
    cooldownHours: number | null;
    directOnly: boolean | null;
    maxStops: number | null;
    maxCashCents: number | null;
    saverOnly: boolean | null;
  };
  effective: {
    origins: ResolvedSearchJob['origins'];
    destinations: ResolvedSearchJob['destinations'];
    cabins: ResolvedSearchJob['cabins'];
    programs: string[];
    dateWindows: ResolvedSearchJob['dateWindows'];
    schedule: string;
    minScore: number;
    cooldownHours: number;
    directOnly: boolean;
    maxStops: number;
    maxCashCents: number | null;
    saverOnly: boolean;
  };
  inherited: InheritableField[];
  /** Empty when the job is ready to run; otherwise what is still missing. */
  problems: string[];
  lastRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export function presentSearchJob(job: SearchJob, resolved: ResolvedSearchJob): SearchJobResource {
  return {
    id: job.id,
    name: job.name,
    enabled: job.enabled,
    overrides: {
      originAirports: job.originAirports,
      originRegions: job.originRegions,
      destinationAirports: job.destinationAirports,
      destinationRegions: job.destinationRegions,
      cabins: job.cabins,
      programs: job.programs,
      dateWindows: job.dateWindows,
      schedule: job.schedule,
      minScore: job.minScore,
      cooldownHours: job.cooldownHours,
      directOnly: job.directOnly,
      maxStops: job.maxStops,
      maxCashCents: job.maxCashCents,
      saverOnly: job.saverOnly,
    },
    effective: {
      origins: resolved.origins,
      destinations: resolved.destinations,
      cabins: resolved.cabins,
      programs: resolved.programs,
      dateWindows: resolved.dateWindows,
      schedule: resolved.schedule,
      minScore: resolved.minScore,
      cooldownHours: resolved.cooldownHours,
      directOnly: resolved.directOnly,
      maxStops: resolved.maxStops,
      maxCashCents: resolved.maxCashCents,
      saverOnly: resolved.saverOnly,
    },
    inherited: resolved.inherited,
    problems: searchJobProblems(resolved),
    lastRunAt: job.lastRunAt?.toISOString() ?? null,
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
  };
}

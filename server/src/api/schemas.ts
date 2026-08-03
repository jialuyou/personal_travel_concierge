/**
 * Request validation for the public API.
 *
 * The three-state fields are the subtle part: absent means "leave alone",
 * null means "go back to inheriting from preferences", and a value means
 * "override". Zod expresses that as `.nullable().optional()`, and collapsing
 * either modifier would make one of the three states unreachable from a client.
 */

import { z } from 'zod';
import cron from 'node-cron';
import { isKnownProgram } from '../core/domain/programs.js';
import { isKnownRegion } from '../core/search/regions.js';
import { isKnownHoliday } from '../core/search/dates.js';

const iataCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, 'must be a three-letter IATA airport code');

/**
 * Checked against the dataset, not just its shape. An unrecognised region
 * expands to no airports, so accepting one would store a job that searches
 * nothing and never says why.
 */
const regionKey = z
  .string()
  .trim()
  .toLowerCase()
  .refine(isKnownRegion, 'unknown region; see GET /v1/regions');

const cabin = z.enum(['Y', 'W', 'J', 'F']);

/**
 * Checked against the known set rather than accepted as free text. A typo in a
 * programme key would otherwise be stored happily and then quietly match
 * nothing on every run, which is far harder to notice than a 400.
 */
const programKey = z
  .string()
  .trim()
  .toLowerCase()
  .refine(isKnownProgram, 'unknown loyalty program; see GET /v1/programs');

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be an ISO date, YYYY-MM-DD');

/**
 * Rejected rather than silently corrected: a job whose window ends before it
 * starts would search nothing and report no error, which is worse than a 400.
 */
const dateWindow = z.discriminatedUnion('kind', [
  z
    .object({ kind: z.literal('range'), start: isoDate, end: isoDate })
    .refine((window) => window.start <= window.end, {
      message: 'end must not be before start',
      path: ['end'],
    }),
  z.object({
    kind: z.literal('flexible'),
    around: isoDate,
    plusMinusDays: z.number().int().min(0).max(30),
  }),
  z.object({
    kind: z.literal('holiday'),
    name: z
      .string()
      .trim()
      .toLowerCase()
      .refine(isKnownHoliday, 'unknown holiday; see holidays in GET /v1/regions'),
    padDays: z.number().int().min(0).max(30),
  }),
]);

/**
 * Validated with the same library that will run it, so an expression can never
 * be accepted by the API and then rejected by the scheduler at midnight.
 */
const cronExpression = z
  .string()
  .trim()
  .refine((value) => cron.validate(value), 'must be a valid cron expression');

const minScore = z.number().int().min(0).max(100);
const cooldownHours = z.number().int().min(0).max(24 * 30);

export const preferencesUpdateSchema = z
  .object({
    home: z.object({ airports: z.array(iataCode), regions: z.array(regionKey) }),
    destinations: z.object({ airports: z.array(iataCode), regions: z.array(regionKey) }),
    cabins: z.array(cabin),
    programs: z.array(programKey),
    dateWindows: z.array(dateWindow),
    defaultSchedule: cronExpression,
    minScore,
    cooldownHours,
    directOnly: z.boolean(),
    maxStops: z.number().int().min(0).max(9),
    maxCashCents: z.number().int().positive().nullable(),
    saverOnly: z.boolean(),
  })
  .partial()
  .strict();

const jobName = z.string().trim().min(1).max(120);

/**
 * Fields a job may override. `.nullable().optional()` is deliberate on every
 * one: absent leaves the column alone, null resumes inheriting, a value
 * overrides.
 */
const jobOverrides = {
  originAirports: z.array(iataCode).nullable().optional(),
  originRegions: z.array(regionKey).nullable().optional(),
  destinationAirports: z.array(iataCode).nullable().optional(),
  destinationRegions: z.array(regionKey).nullable().optional(),
  cabins: z.array(cabin).nullable().optional(),
  programs: z.array(programKey).nullable().optional(),
  dateWindows: z.array(dateWindow).nullable().optional(),
  schedule: cronExpression.nullable().optional(),
  minScore: minScore.nullable().optional(),
  cooldownHours: cooldownHours.nullable().optional(),
  // Nullable because null means "inherit", which is not the same as false.
  directOnly: z.boolean().nullable().optional(),
  maxStops: z.number().int().min(0).max(9).nullable().optional(),
  maxCashCents: z.number().int().positive().nullable().optional(),
  saverOnly: z.boolean().nullable().optional(),
};

export const searchJobCreateSchema = z
  .object({ name: jobName, enabled: z.boolean().optional(), ...jobOverrides })
  .strict();

export const searchJobUpdateSchema = z
  .object({ name: jobName.optional(), enabled: z.boolean().optional(), ...jobOverrides })
  .strict();

export const uuidSchema = z.uuid();

export type SearchJobCreateBody = z.infer<typeof searchJobCreateSchema>;
export type SearchJobUpdateBody = z.infer<typeof searchJobUpdateSchema>;
export type PreferencesUpdateBody = z.infer<typeof preferencesUpdateSchema>;

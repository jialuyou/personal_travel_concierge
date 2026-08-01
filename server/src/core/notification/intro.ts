/**
 * The one part of a digest a model writes.
 *
 * Everything factual is assembled by the deterministic renderer; this adds a
 * sentence or two of context on top — that a route rarely goes this low, that
 * the date lands on a holiday. It is strictly additive, and every failure path
 * returns null so the email goes out unchanged rather than not at all. A
 * language model being slow or down is not a reason to miss award space.
 */

import type { ChangeDetailRow } from '../detection/store.js';
import type { Logger } from '../../logger.js';
import type { LlmProvider } from '../reasoning/llm.js';
import { formatFlightDate, formatMiles } from './digest.js';

const SYSTEM = [
  'You brief an experienced award traveller on flight redemptions their monitor just found.',
  'Write at most two sentences of useful context: how good the price is for the route,',
  'anything about timing worth noticing. Be direct and specific.',
  'Never invent details that are not in the data, never restate the full list,',
  'and never use marketing language or exclamation marks.',
].join(' ');

const TIMEOUT_MS = 15_000;

export async function writeIntro(
  llm: LlmProvider | undefined,
  changes: readonly ChangeDetailRow[],
  log: Logger,
): Promise<string | null> {
  if (llm === undefined || changes.length === 0) return null;

  const lines = changes
    .slice(0, 12)
    .map(
      (change) =>
        `- ${change.kind}: ${change.origin}-${change.destination} ${formatFlightDate(change.flightDate)} ` +
        `${change.cabin} ${formatMiles(change.mileageCost)}` +
        (change.previousMileage === null ? '' : ` (was ${formatMiles(change.previousMileage)})`),
    );

  const timeout = AbortSignal.timeout(TIMEOUT_MS);

  try {
    const text = await llm.complete(
      { system: SYSTEM, prompt: lines.join('\n'), maxTokens: 200, temperature: 0.3 },
      timeout,
    );
    const trimmed = text.trim();
    return trimmed === '' ? null : trimmed;
  } catch (error: unknown) {
    log.warn({ err: error, provider: llm.id }, 'summary unavailable; sending the plain digest');
    return null;
  }
}

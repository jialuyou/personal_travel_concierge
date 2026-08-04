/**
 * Deciding when a broken monitor is worth an email, and what that email says.
 *
 * The problem this exists for: a run that finds nothing and a run that could
 * not look produce the same empty inbox. The second is a fault and the first is
 * the market, and only one of them wants attention.
 *
 * The hard part is not noticing the fault, which the run record already does —
 * it is saying so at a rate a person will keep reading. United breaking a
 * selector breaks every run until someone fixes it, so the naive version mails
 * eight times a day about one fault and gets filtered within a week. Hence a
 * fingerprint of *what* is wrong: the same fault stays quiet until it changes,
 * gets worse, or has been left alone long enough to be worth repeating.
 *
 * Pure on purpose. Rate limiting is exactly the logic you cannot test by
 * waiting, so nothing here reads a clock or a database.
 */

import type { NotificationMessage } from '../notification/channel.js';

export interface Trouble {
  /** The pipeline, e.g. "award-search". */
  source: string;
  /** The job or watch, so one broken route does not silence the others. */
  subjectId: string;
  label: string;
  problems: readonly string[];
  /** Nothing was searched, as opposed to some of it. */
  fatal: boolean;
  /** Units of work tried and lost, when the agent counts them. */
  attempted?: number | undefined;
  failed?: number | undefined;
}

/** What was last said about this subject, so it is not said again verbatim. */
export interface RaisedAlarm {
  signature: string;
  notifiedAt: Date;
}

/** How long an unchanged, unfixed fault stays quiet before repeating itself. */
export const DEFAULT_REPEAT_AFTER_MS = 12 * 60 * 60 * 1000;

/** Problems listed in full before the rest are counted rather than printed. */
const MAX_LISTED = 8;

/**
 * A fingerprint of what is wrong, with the incidentals filed off.
 *
 * "could not read fares for 2026-10-21: Timeout 45000ms exceeded" and the same
 * sentence about 22 October are one fault seen twice, and mailing separately
 * about each is how fourteen dates become fourteen emails. Dates and numbers
 * are therefore blanked before comparing — which deliberately also collapses
 * *counts*, so a fault spreading from seven dates to nine stays quiet. It is
 * the same fault, and the first email already said to go and look.
 *
 * Fatality is part of the fingerprint: a partial failure becoming total is a
 * change of kind, not of degree, and is worth saying again.
 */
export function signatureOf(trouble: Trouble): string {
  const kinds = [...new Set(trouble.problems.map(kindOf))].sort();
  const severity = trouble.fatal ? 'fatal' : 'partial';
  return [trouble.source, trouble.subjectId, severity, kinds.join(';')].join('|');
}

function kindOf(problem: string): string {
  return problem
    .toLowerCase()
    .replaceAll(/\d{4}-\d{2}-\d{2}/g, '<date>')
    .replaceAll(/\d+(?:\.\d+)?/g, '<n>')
    .replaceAll(/\s+/g, ' ')
    .trim();
}

export interface RaiseOptions {
  now: Date;
  repeatAfterMs?: number | undefined;
}

/**
 * Whether this trouble should be mailed about now.
 *
 * Healthy runs never raise. Beyond that: anything unheard of, anything that
 * changed shape, and anything that has been broken quietly for long enough.
 */
export function worthRaising(
  trouble: Trouble,
  last: RaisedAlarm | undefined,
  options: RaiseOptions,
): boolean {
  if (trouble.problems.length === 0) return false;
  if (last === undefined) return true;
  if (signatureOf(trouble) !== last.signature) return true;

  const repeatAfterMs = options.repeatAfterMs ?? DEFAULT_REPEAT_AFTER_MS;
  return options.now.getTime() - last.notifiedAt.getTime() >= repeatAfterMs;
}

/**
 * Groups near-identical problems, so seven timeouts read as seven timeouts
 * rather than as seven paragraphs.
 */
export function summarise(problems: readonly string[]): Array<{ example: string; count: number }> {
  const groups = new Map<string, { example: string; count: number }>();
  for (const problem of problems) {
    const key = kindOf(problem);
    const seen = groups.get(key);
    if (seen === undefined) {
      groups.set(key, { example: problem, count: 1 });
    } else {
      seen.count += 1;
    }
  }
  return [...groups.values()].sort((a, b) => b.count - a.count);
}

export function composeAlarm(trouble: Trouble): NotificationMessage {
  const groups = summarise(trouble.problems);
  const lines: string[] = [trouble.label, '', headline(trouble), ''];

  for (const group of groups.slice(0, MAX_LISTED)) {
    lines.push(group.count === 1 ? `  ${group.example}` : `  ${group.example}  (×${String(group.count)})`);
  }
  if (groups.length > MAX_LISTED) {
    lines.push(`  …and ${String(groups.length - MAX_LISTED)} more kinds of problem`);
  }

  lines.push(
    '',
    trouble.fatal
      ? 'Nothing usable came back, so nothing about this route is known to have changed. Awards ' +
          'already found are left alone rather than recorded as withdrawn.'
      : 'What did get searched was recorded normally. The dates it lost are simply unknown ' +
          'for this run rather than empty — an award could be sitting on any of them.',
    '',
    'A failure snapshot from the run is under the browser state directory ' +
      '(united-snapshots), and shows the page as it actually looked. That is the thing to read ' +
      'first; the message above is only what the failure looked like from outside.',
  );

  return { subject: subjectFor(trouble), body: lines.join('\n') };
}

/**
 * Says the fault is over.
 *
 * Worth the email: without one, a monitor that fixed itself is indistinguishable
 * from a monitor still broken and now within its quiet period.
 */
export function composeAllClear(trouble: Trouble, brokenSince: Date): NotificationMessage {
  return {
    subject: `Monitor recovered: ${trouble.label}`,
    body: [
      trouble.label,
      '',
      `Searching normally again, after failing since ${stamp(brokenSince)}.`,
      '',
      'Whatever the dates missed in between held is now visible, so anything still ' +
        'available on them will be reported as if it were new.',
    ].join('\n'),
  };
}

function subjectFor(trouble: Trouble): string {
  if (trouble.fatal) return `Monitor down: ${trouble.label}`;
  const lost = coverage(trouble);
  return lost === null
    ? `Monitor degraded: ${trouble.label}`
    : `Monitor degraded: ${trouble.label} — ${lost}`;
}

function headline(trouble: Trouble): string {
  // Covers both a run that had nothing to search and one that fell over
  // partway, which from the outside are the same news: no coverage.
  if (trouble.fatal) return 'This run did not complete, so nothing was learned from it.';
  const lost = coverage(trouble);
  return lost === null
    ? `This run finished, but ${count(trouble.problems.length, 'problem')} got in the way.`
    : `This run finished, but ${lost}.`;
}

function coverage(trouble: Trouble): string | null {
  const { attempted, failed } = trouble;
  if (attempted === undefined || failed === undefined || failed === 0) return null;
  return `${String(failed)} of ${String(attempted)} dates failed`;
}

function count(n: number, noun: string): string {
  return `${String(n)} ${noun}${n === 1 ? '' : 's'}`;
}

function stamp(at: Date): string {
  return at.toISOString().replace('T', ' ').slice(0, 16);
}

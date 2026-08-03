/**
 * What an airline's own name for a fare tells us about it.
 *
 * Here rather than beside the notification filters because two unrelated
 * decisions now turn on it: whether an award is worth emailing about, and
 * whether a calendar date is worth spending a page load to detail. Those live
 * in different layers, and duplicating the list of names in both is how the two
 * come to disagree about what a Saver fare is.
 */

/**
 * United's names for award space priced at the low end of its chart.
 *
 * Matched loosely, on the substring, because the label is rendered for humans
 * and has appeared as "Saver Award", "Saver award" and "Business Saver" in
 * different places. Anything the airline calls saver counts; everything else,
 * including its standard and "Everyday" pricing, does not.
 *
 * Confirmed against a live signed-in search: United's month calendar returned
 * "Saver" on the one October date priced at 100,000 miles, against "Standard"
 * on the rest of the month at 448,500 and above.
 */
const SAVER_LABELS = ['saver', 'lowest'];

export function isSaverFare(label: string | undefined): boolean {
  if (label === undefined) return false;
  const lowered = label.toLowerCase();
  return SAVER_LABELS.some((name) => lowered.includes(name));
}

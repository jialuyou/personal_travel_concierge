import { describe, expect, it } from 'vitest';
import { parseUnitedCashPage, to24Hour } from './cash.js';

/**
 * Cut from a real united.com results page for SFO–SHE on 1 October 2026, with
 * the markup between the text nodes reduced to plain divs. The order of the
 * nodes, their wording and the shape of a price card are exactly as served —
 * those are what the parser keys on, and a fixture that tidied them would test
 * the tidying.
 */
function page(...blocks: string[]): string {
  return `<html><body><div>${blocks.join('')}</div></body></html>`;
}

const BEIJING = `
  <div>1 STOP</div><div>&nbsp;</div>
  <div>10:35 AM</div><div>Departing at 10:35 AM</div>
  <div>Arrives Oct 3</div><div>10:00 AM</div><div>Arriving at 10:00 AM</div>
  <div>SFO</div><div>Origin San Francisco, CA, US (SFO)</div>
  <div>32H, 25M</div><div>Duration 32 hours and 25 minutes</div>
  <div>SHE</div><div>Destination Shenyang (SHE)</div>
  <div>PEK</div><div>&mdash;</div><div>to</div><div>16H, 55M</div>
  <div>United Economy&reg;</div><div>From</div><div>$1,980</div>
  <div>United Economy</div><div>Economy</div><div>Select flight</div>
  <div>United Polaris&reg;</div><div>From</div><div>$5,461</div>
  <div>United Polaris business</div><div>Business</div>
`;

const SHANGHAI = `
  <div>1 STOP</div>
  <div>1:00 PM</div><div>Departing at 1:00 PM</div>
  <div>Arrives Oct 3</div><div>12:25 PM</div><div>Arriving at 12:25 PM</div>
  <div>SFO</div><div>Origin San Francisco, CA, US (SFO)</div>
  <div>32H, 25M</div><div>Duration 32 hours and 25 minutes</div>
  <div>SHE</div><div>Destination Shenyang (SHE)</div>
  <div>PVG</div><div>&mdash;</div><div>to</div><div>16H, 35M</div>
  <div>Includes Travel Operated by Juneyao Airlines</div>
  <div>United Economy&reg;</div><div>From</div><div>$796</div>
  <div>United Economy</div><div>Economy</div><div>Select flight</div>
`;

describe('to24Hour', () => {
  it('reads the twelve-hour times the page prints', () => {
    expect(to24Hour('10:35 AM')).toBe('10:35');
    expect(to24Hour('1:00 PM')).toBe('13:00');
    expect(to24Hour('12:25 PM')).toBe('12:25');
    expect(to24Hour('12:05 AM')).toBe('00:05');
  });

  it('returns nothing for something that is not a time', () => {
    expect(to24Hour('Arrives Oct 3')).toBeUndefined();
  });
});

describe('parseUnitedCashPage', () => {
  it('reads each itinerary separately, with its own price', () => {
    const itineraries = parseUnitedCashPage(page(BEIJING, SHANGHAI));
    expect(itineraries).toHaveLength(2);

    expect(itineraries[0]).toMatchObject({
      origin: 'SFO',
      destination: 'SHE',
      departAt: '10:35',
      arriveAt: '10:00',
      stops: 1,
      connections: ['PEK'],
    });
    expect(itineraries[0]?.prices).toEqual([
      { cabin: 'Y', fareName: 'United Economy', priceCents: 198_000 },
      { cabin: 'J', fareName: 'United Polaris', priceCents: 546_100 },
    ]);

    expect(itineraries[1]).toMatchObject({ departAt: '13:00', connections: ['PVG'] });
    expect(itineraries[1]?.prices[0]?.priceCents).toBe(79_600);
  });

  /**
   * The pairing this whole module exists to make possible. Both itineraries fly
   * SFO to Shenyang on the same day; only one of them is the one an award is
   * on, and they differ by $1,184.
   */
  it('keeps the price of each routing apart from the other', () => {
    const itineraries = parseUnitedCashPage(page(BEIJING, SHANGHAI));
    const economy = (index: number) =>
      itineraries[index]?.prices.find((price) => price.cabin === 'Y')?.priceCents;

    expect(economy(0)).toBe(198_000);
    expect(economy(1)).toBe(79_600);
  });

  it('leaves basic economy out, since it cannot seat a companion', () => {
    const basic = `
      <div>1 STOP</div>
      <div>Departing at 10:35 AM</div>
      <div>SFO</div><div>Origin San Francisco, CA, US (SFO)</div>
      <div>SHE</div><div>Destination Shenyang (SHE)</div><div>PEK</div>
      <div>Basic Economy</div><div>From</div><div>$412</div>
      <div>United Economy&reg;</div><div>From</div><div>$1,980</div>
    `;
    const prices = parseUnitedCashPage(page(basic))[0]?.prices ?? [];
    expect(prices).toEqual([{ cabin: 'Y', fareName: 'United Economy', priceCents: 198_000 }]);
  });

  /**
   * Promotional amounts share the page — a "$400 off" banner sat above these
   * results — and are not attached to a fare card.
   */
  it('ignores money that is not a fare', () => {
    const withBanner = `<div>$400 discount and 25K bonus miles</div>${BEIJING}`;
    const prices = parseUnitedCashPage(page(withBanner))[0]?.prices ?? [];
    expect(prices.map((price) => price.priceCents)).toEqual([198_000, 546_100]);
  });

  it('reads a non-stop as no connections', () => {
    const nonstop = `
      <div>NONSTOP</div>
      <div>Departing at 10:35 AM</div>
      <div>SFO</div><div>Origin San Francisco, CA, US (SFO)</div>
      <div>PEK</div><div>Destination Beijing (PEK)</div>
      <div>United Economy&reg;</div><div>From</div><div>$1,200</div>
    `;
    expect(parseUnitedCashPage(page(nonstop))[0]).toMatchObject({
      stops: 0,
      connections: [],
      destination: 'PEK',
    });
  });

  /**
   * A page that rendered something other than results — a challenge, an error,
   * a sign-in wall — must read as nothing found rather than as an empty market,
   * because the caller treats those differently.
   */
  it('finds nothing in a page that is not results', () => {
    expect(parseUnitedCashPage('<html><body><h1>We are sorry</h1></body></html>')).toEqual([]);
  });
});

import { describe, expect, it } from 'vitest';
import {
  CARRIERS,
  PROGRAMS,
  PROGRAM_KEYS,
  carrierName,
  isKnownProgram,
  parseAirlines,
  programName,
} from './programs.js';

describe('programs', () => {
  it('exposes each entry keyed by its own key', () => {
    for (const [key, program] of Object.entries(PROGRAMS)) {
      expect(program.key).toBe(key);
    }
  });

  it('gives every programme a name and a booking link', () => {
    for (const program of Object.values(PROGRAMS)) {
      expect(program.name).not.toBe('');
      expect(program.bookUrl).toMatch(/^https:\/\//);
    }
  });

  it('recognises known keys and rejects unknown ones', () => {
    expect(isKnownProgram('united')).toBe(true);
    expect(isKnownProgram('not-a-program')).toBe(false);
    // Guards against prototype keys being mistaken for data.
    expect(isKnownProgram('constructor')).toBe(false);
  });

  it('maps provider aliases to one programme', () => {
    expect(programName('aeroplan')).toBe(programName('aircanada'));
    expect(programName('virgin')).toBe(programName('virginatlantic'));
  });

  it('falls back to the raw key rather than throwing', () => {
    expect(programName('brand-new-program')).toBe('brand-new-program');
    expect(carrierName('ZZ')).toBe('ZZ');
  });
});

describe('parseAirlines', () => {
  it('resolves codes to names', () => {
    expect(parseAirlines('NH,UA')).toEqual([
      { code: 'NH', name: 'ANA' },
      { code: 'UA', name: 'United' },
    ]);
  });

  it('tolerates spacing, empties and absent input', () => {
    expect(parseAirlines(' NH , , UA ')).toEqual([
      { code: 'NH', name: 'ANA' },
      { code: 'UA', name: 'United' },
    ]);
    expect(parseAirlines('')).toEqual([]);
    expect(parseAirlines(null)).toEqual([]);
    expect(parseAirlines(undefined)).toEqual([]);
  });
});

/**
 * The dashboard keeps its own copy for Sarif's search tab, which the server
 * does not import at build or run time. Nothing else would notice if the two
 * drifted, so this compares them directly.
 */
describe('parity with the dashboard copy', () => {
  it('matches app/src/data/programs.js exactly', async () => {
    // Loaded through a computed URL: the dashboard is plain JavaScript in
    // another workspace, and a static import would drag it into the server's
    // type graph and its build output.
    const specifier = new URL('../../../../app/src/data/programs.js', import.meta.url).href;
    const dashboard = (await import(specifier)) as {
      PROGRAMS: Record<string, { name: string; transferFrom: string[]; bookUrl: string }>;
      CARRIERS: Record<string, string>;
    };

    expect(Object.keys(dashboard.PROGRAMS).sort()).toEqual([...PROGRAM_KEYS].sort());
    for (const [key, program] of Object.entries(dashboard.PROGRAMS)) {
      expect(PROGRAMS[key]).toEqual({ key, ...program });
    }
    expect(dashboard.CARRIERS).toEqual(CARRIERS);
  });
});

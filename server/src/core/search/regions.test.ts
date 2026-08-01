import { describe, expect, it } from 'vitest';
import { expandRegions, isKnownRegion, REGIONS, resolveAirports } from './regions.js';

describe('expandRegions', () => {
  it('resolves a metro to its airports', () => {
    expect(expandRegions(['bay-area'])).toEqual(['OAK', 'SFO', 'SJC']);
  });

  it('follows nesting so a country includes its metros', () => {
    const japan = expandRegions(['japan']);
    expect(japan).toContain('HND');
    expect(japan).toContain('NRT');
    expect(japan).toContain('KIX');
    expect(japan).toContain('FUK');
  });

  it('follows nesting transitively through multi-country regions', () => {
    const eastAsia = expandRegions(['east-asia']);
    // east-asia → japan → tokyo → HND, two levels below where the walk starts.
    expect(eastAsia).toContain('HND');
    expect(eastAsia).toContain('ICN');
    expect(eastAsia).toContain('HKG');
  });

  it('deduplicates airports reachable by more than one path', () => {
    const both = expandRegions(['japan', 'tokyo', 'east-asia']);
    expect(both.filter((code) => code === 'HND')).toHaveLength(1);
  });

  it('ignores unknown keys rather than throwing, so one retired region cannot break a stored job', () => {
    expect(expandRegions(['bay-area', 'atlantis'])).toEqual(['OAK', 'SFO', 'SJC']);
  });

  it('returns sorted output so equivalent selections produce identical queries', () => {
    expect(expandRegions(['tokyo', 'bay-area'])).toEqual(expandRegions(['bay-area', 'tokyo']));
  });
});

describe('resolveAirports', () => {
  it('unions explicit airports with expanded regions', () => {
    expect(resolveAirports({ airports: ['LAX'], regions: ['bay-area'] })).toEqual([
      'LAX',
      'OAK',
      'SFO',
      'SJC',
    ]);
  });

  it('normalises case and drops an airport already covered by a region', () => {
    expect(resolveAirports({ airports: ['sfo'], regions: ['bay-area'] })).toEqual([
      'OAK',
      'SFO',
      'SJC',
    ]);
  });

  it('is empty when nothing is selected', () => {
    expect(resolveAirports({ airports: [], regions: [] })).toEqual([]);
  });
});

describe('region data', () => {
  it('only references regions that exist', () => {
    for (const entry of Object.values(REGIONS)) {
      for (const child of entry.includes ?? []) {
        expect(isKnownRegion(child), `${entry.key} includes unknown region ${child}`).toBe(true);
      }
    }
  });

  it('uses three-letter uppercase IATA codes throughout', () => {
    for (const entry of Object.values(REGIONS)) {
      for (const airport of entry.airports) {
        expect(airport, `${entry.key} has malformed code ${airport}`).toMatch(/^[A-Z]{3}$/);
      }
    }
  });

  it('resolves every region to at least one airport', () => {
    for (const key of Object.keys(REGIONS)) {
      expect(expandRegions([key]).length, `${key} expands to nothing`).toBeGreaterThan(0);
    }
  });

  it('keys itself consistently', () => {
    for (const [key, entry] of Object.entries(REGIONS)) {
      expect(entry.key).toBe(key);
    }
  });
});

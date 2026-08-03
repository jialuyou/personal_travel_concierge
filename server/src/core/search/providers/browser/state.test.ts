import { describe, expect, it } from 'vitest';
import { profileDirFor, sessionFileFor } from './state.js';

describe('sessionFileFor', () => {
  it('keeps one file per airline', () => {
    expect(sessionFileFor('.sessions', 'united')).toBe('.sessions/united.json');
    expect(sessionFileFor('.sessions', 'american')).toBe('.sessions/american.json');
  });

  /**
   * The airline name reaches this from configuration, and the file it names
   * holds a live signed-in session. A name that escapes the directory would
   * let a stray `BROWSER_PROVIDERS` entry overwrite something else entirely.
   */
  it('refuses a name that could escape the directory', () => {
    for (const name of ['../secrets', 'a/b', 'united.json', '']) {
      expect(() => sessionFileFor('.sessions', name)).toThrow(/unusable airline name/);
    }
  });
});

describe('profileDirFor', () => {
  it('keeps one profile per airline', () => {
    expect(profileDirFor('.sessions', 'united')).toBe('.sessions/united-profile');
    expect(profileDirFor('.sessions', 'american')).toBe('.sessions/american-profile');
  });

  /**
   * A profile is a directory and the session an adjacent file, so neither can
   * be created where the other already exists.
   */
  it('does not collide with the session file for the same airline', () => {
    expect(profileDirFor('.sessions', 'united')).not.toBe(sessionFileFor('.sessions', 'united'));
  });

  it('refuses a name that could escape the directory', () => {
    for (const name of ['../secrets', 'a/b', '']) {
      expect(() => profileDirFor('.sessions', name)).toThrow(/unusable airline name/);
    }
  });
});

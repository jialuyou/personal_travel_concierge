import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'dotenv';
import { describe, expect, it } from 'vitest';
import {
  capabilitiesOf,
  disabledCapabilityWarnings,
  loadConfig,
  SEATS_DAILY_LIMIT,
} from './config.js';
import { createLogger } from './logger.js';
import { buildProviderRegistry } from './core/search/providers/index.js';

const valid = {
  DATABASE_URL: 'postgres://user:pass@db:5432/ptc',
  SEATS_API_KEY: 'seats-key',
  SMTP_HOST: 'smtp.example.com',
  SMTP_USER: 'user',
  SMTP_PASS: 'pass',
  MAIL_FROM: 'agent@example.com',
  MAIL_TO: 'me@example.com',
};

const mailSettings = ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'MAIL_FROM', 'MAIL_TO'] as const;

describe('loadConfig', () => {
  it('applies defaults for unset settings', () => {
    const config = loadConfig(valid);
    expect(config.SERVER_PORT).toBe(3002);
    expect(config.SEATS_DAILY_BUDGET).toBe(700);
    expect(config.NODE_ENV).toBe('development');
  });

  /**
   * Airline credentials are optional because `npm run login` captures a session
   * by hand without them. Half a pair is a typo either way round: a username
   * cannot sign in alone, and a lone password is an airline secret sitting in
   * the environment doing nothing.
   */
  it('accepts a complete airline credential pair', () => {
    const config = loadConfig({ ...valid, UNITED_USERNAME: 'MP123', UNITED_PASSWORD: 'secret' });
    expect(config.UNITED_USERNAME).toBe('MP123');
  });

  it('accepts no airline credentials at all', () => {
    expect(loadConfig(valid).UNITED_USERNAME).toBeUndefined();
  });

  it('rejects half an airline credential pair', () => {
    expect(() => loadConfig({ ...valid, UNITED_USERNAME: 'MP123' })).toThrow(/UNITED_PASSWORD/);
    expect(() => loadConfig({ ...valid, UNITED_PASSWORD: 'secret' })).toThrow(/UNITED_USERNAME/);
  });

  it('keeps signed-in sessions out of the working tree by default', () => {
    expect(loadConfig(valid).BROWSER_STATE_DIR).toBe('.sessions');
  });

  it('coerces numeric settings from strings', () => {
    const config = loadConfig({ ...valid, SERVER_PORT: '4000', SMTP_PORT: '465' });
    expect(config.SERVER_PORT).toBe(4000);
    expect(config.SMTP_PORT).toBe(465);
  });

  it('rejects a daily budget above the Seats.aero hard limit', () => {
    expect(() =>
      loadConfig({ ...valid, SEATS_DAILY_BUDGET: String(SEATS_DAILY_LIMIT + 1) }),
    ).toThrow(/SEATS_DAILY_BUDGET/);
  });

  /**
   * A schedule is written in some zone whether anyone says so or not, and the
   * two plausible answers — the laptop's and the container's — are eight hours
   * apart. Naming it is allowed to fail; guessing it wrong is silent.
   */
  describe('schedule timezone', () => {
    it('accepts an IANA zone name', () => {
      expect(loadConfig({ ...valid, SCHEDULE_TIMEZONE: 'America/Los_Angeles' })).toMatchObject({
        SCHEDULE_TIMEZONE: 'America/Los_Angeles',
      });
    });

    it('falls back to the machine’s own zone when unset', () => {
      expect(loadConfig(valid).SCHEDULE_TIMEZONE).toBeUndefined();
    });

    /**
     * The whole point of validating it. "America/San_Francisco" is a reasonable
     * guess at a zone name and is not one, and an unchecked typo runs the
     * monitor at some other hour of the day with nothing to point at.
     */
    it('rejects a name no time zone answers to', () => {
      expect(() => loadConfig({ ...valid, SCHEDULE_TIMEZONE: 'America/San_Francisco' })).toThrow(
        /SCHEDULE_TIMEZONE/,
      );
    });
  });

  it('requires a database, which has no degraded mode', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
  });

  it('reports every problem at once rather than only the first', () => {
    let message = '';
    try {
      loadConfig({ ...valid, SERVER_PORT: '-1', SEATS_DAILY_BUDGET: '0' });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('SERVER_PORT');
    expect(message).toContain('SEATS_DAILY_BUDGET');
  });

  // A blank key in a .env file arrives as "", not as an absent key. Treating
  // the two differently is what made the shipped template unusable.
  describe('blank values', () => {
    it('reads a blank optional credential as not configured', () => {
      const config = loadConfig({ ...valid, ANTHROPIC_API_KEY: '' });
      expect(config.ANTHROPIC_API_KEY).toBeUndefined();
    });

    it('falls back to defaults when a setting is present but blank', () => {
      const config = loadConfig({
        ...valid,
        SERVER_PORT: '',
        SEATS_DAILY_BUDGET: '',
        LOG_LEVEL: '',
        ANTHROPIC_MODEL: '',
      });
      expect(config.SERVER_PORT).toBe(3002);
      expect(config.SEATS_DAILY_BUDGET).toBe(700);
      expect(config.LOG_LEVEL).toBe('info');
      expect(config.ANTHROPIC_MODEL).toBe('claude-sonnet-4-5');
    });

    it('treats whitespace as blank', () => {
      expect(loadConfig({ ...valid, ANTHROPIC_API_KEY: '   ' }).ANTHROPIC_API_KEY).toBeUndefined();
    });

    // The exception to the rule above, and the reason it is worth stating: an
    // empty provider list is how an operator says "launch no browser". Folding
    // it back to a default would start Chromium on the machine least able to
    // run it.
    it('reads an empty browser provider list as none, not as a default', () => {
      expect(loadConfig({ ...valid, BROWSER_PROVIDERS: '' }).BROWSER_PROVIDERS).toBe('');
    });

    it('starts no browser when the setting is absent', () => {
      expect(loadConfig(valid).BROWSER_PROVIDERS).toBe('');
    });
  });

  describe('email settings', () => {
    it('accepts the whole block being absent', () => {
      const withoutMail = { ...valid };
      for (const setting of mailSettings) delete withoutMail[setting];
      expect(() => loadConfig(withoutMail)).not.toThrow();
    });

    it.each(mailSettings)('rejects a block missing only %s', (missing) => {
      let message = '';
      try {
        loadConfig({ ...valid, [missing]: '' });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain(missing);
    });
  });
});

describe('capabilities', () => {
  it('enables everything that has a credential', () => {
    const capabilities = capabilitiesOf(loadConfig({ ...valid, ANTHROPIC_API_KEY: 'llm-key' }), {
      awardSearch: true,
    });
    expect(capabilities).toEqual({ awardSearch: true, llmSummaries: true, email: true });
  });

  it('disables each capability whose credential is blank', () => {
    const capabilities = capabilitiesOf(loadConfig({ DATABASE_URL: valid.DATABASE_URL }));
    expect(capabilities).toEqual({ awardSearch: false, llmSummaries: false, email: false });
  });

  /**
   * Award search is a property of the registered providers, not of any one
   * vendor's key. A deployment with a Seats.aero key and no working provider
   * cannot search; one with a scraper and no key can.
   */
  it('takes award search from the registered providers rather than from any vendor key', () => {
    const withKey = loadConfig({ ...valid, SEATS_API_KEY: 'seats-key' });
    expect(capabilitiesOf(withKey, { awardSearch: false }).awardSearch).toBe(false);

    const withoutKey = loadConfig({ DATABASE_URL: valid.DATABASE_URL, SEATS_API_KEY: '' });
    expect(capabilitiesOf(withoutKey, { awardSearch: true }).awardSearch).toBe(true);
  });

  it('names every disabled capability so startup logs are actionable', () => {
    const warnings = disabledCapabilityWarnings({
      awardSearch: false,
      llmSummaries: false,
      email: false,
    });
    expect(warnings).toHaveLength(3);
    expect(warnings.join('\n')).toContain('search provider');
    expect(warnings.join('\n')).toContain('SMTP');
    expect(warnings.join('\n')).toContain('ANTHROPIC_API_KEY');
  });

  it('warns about nothing when fully configured', () => {
    const capabilities = capabilitiesOf(loadConfig({ ...valid, ANTHROPIC_API_KEY: 'llm-key' }), {
      awardSearch: true,
    });
    expect(disabledCapabilityWarnings(capabilities)).toEqual([]);
  });
});

// The template is the first thing a new user copies, so it has to parse. This
// guards against a required setting being added without a usable default.
describe('.env.example', () => {
  const template = parse(readFileSync(join(import.meta.dirname, '../../.env.example')));

  it('starts the server as shipped, with only compose-injected DATABASE_URL', () => {
    const config = loadConfig({ ...template, DATABASE_URL: valid.DATABASE_URL });
    expect(capabilitiesOf(config)).toEqual({
      awardSearch: false,
      llmSummaries: false,
      email: false,
    });
  });

  /**
   * The point of the fixture provider: someone who has copied the template and
   * subscribed to nothing still gets a system that searches, so they can see it
   * work before deciding what to pay for.
   */
  it('can search out of the box, via the fixture provider', () => {
    const config = loadConfig({ ...template, DATABASE_URL: valid.DATABASE_URL });
    const registry = buildProviderRegistry(config, createLogger('silent', false));
    expect(registry.canSearch).toBe(true);
    expect(capabilitiesOf(config, { awardSearch: registry.canSearch }).awardSearch).toBe(true);
  });

  it('lists every setting the schema knows about', () => {
    for (const key of ['SEATS_API_KEY', 'SMTP_HOST', 'MAIL_TO', 'ANTHROPIC_API_KEY']) {
      expect(template).toHaveProperty(key);
    }
  });
});

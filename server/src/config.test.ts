import { describe, expect, it } from 'vitest';
import { loadConfig, SEATS_DAILY_LIMIT } from './config.js';

const valid = {
  DATABASE_URL: 'postgres://user:pass@db:5432/ptc',
  SEATS_API_KEY: 'seats-key',
  SMTP_HOST: 'smtp.example.com',
  SMTP_USER: 'user',
  SMTP_PASS: 'pass',
  MAIL_FROM: 'agent@example.com',
  MAIL_TO: 'me@example.com',
} satisfies NodeJS.ProcessEnv;

describe('loadConfig', () => {
  it('applies defaults for optional settings', () => {
    const config = loadConfig(valid);
    expect(config.SERVER_PORT).toBe(3002);
    expect(config.SEATS_DAILY_BUDGET).toBe(700);
    expect(config.NODE_ENV).toBe('development');
  });

  it('leaves the LLM key undefined so summaries can fall back to templates', () => {
    expect(loadConfig(valid).ANTHROPIC_API_KEY).toBeUndefined();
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

  it('reports every missing variable at once', () => {
    let message = '';
    try {
      loadConfig({});
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('DATABASE_URL');
    expect(message).toContain('SEATS_API_KEY');
    expect(message).toContain('SMTP_HOST');
  });
});

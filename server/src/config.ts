import { z } from 'zod';

/**
 * Seats.aero Pro API allows 1000 calls per UTC day. Scheduled runs deliberately
 * spend less than that so interactive searches from the dashboard, which hit
 * the same quota, always have headroom.
 */
const SEATS_DAILY_LIMIT = 1000;

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error']).default('info'),
  SERVER_PORT: z.coerce.number().int().positive().default(3002),

  DATABASE_URL: z.string().min(1),

  SEATS_API_KEY: z.string().min(1),
  SEATS_DAILY_BUDGET: z.coerce.number().int().positive().max(SEATS_DAILY_LIMIT).default(700),

  // Base URL of the Sarif server, used for cash-fare baselines.
  APP_BASE_URL: z.string().url().default('http://app:3001'),

  // Optional: absent means summaries fall back to the deterministic template.
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  ANTHROPIC_MODEL: z.string().min(1).default('claude-sonnet-4-5'),

  SMTP_HOST: z.string().min(1),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_USER: z.string().min(1),
  SMTP_PASS: z.string().min(1),
  MAIL_FROM: z.string().min(1),
  MAIL_TO: z.string().min(1),
});

export type Config = z.infer<typeof schema>;

/**
 * Parses and validates configuration. Throws with every problem listed at once
 * rather than failing on the first, so a misconfigured deploy is one fix away.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = schema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid agent configuration:\n${problems}`);
  }
  return result.data;
}

export { SEATS_DAILY_LIMIT };

import { z } from 'zod';

/**
 * Seats.aero Pro API allows 1000 calls per UTC day. Scheduled runs deliberately
 * spend less than that so interactive searches from the dashboard, which hit
 * the same quota, always have headroom.
 */
const SEATS_DAILY_LIMIT = 1000;

/**
 * A blank entry in a .env file produces an empty string, not an absent key, so
 * every optional setting has to read "" as "not configured". Without this,
 * copying .env.example and leaving optional keys blank fails validation.
 */
function blank<T extends z.ZodTypeAny>(inner: T) {
  return z.preprocess((value) => {
    if (typeof value === 'string' && value.trim() === '') return undefined;
    return value;
  }, inner);
}

const optionalText = blank(z.string().min(1).optional());

function isKnownTimeZone(value: string): boolean {
  try {
    // Constructing the formatter is the check: an unknown zone throws.
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/**
 * Only DATABASE_URL is mandatory. Everything else degrades to a disabled
 * capability with a warning, because a container under `restart: unless-stopped`
 * that exits on missing configuration crash-loops instead of telling anyone
 * what is wrong. Booting lets /health answer and the API stay reachable while
 * credentials are still being set up.
 */
const schema = z
  .object({
    NODE_ENV: blank(z.enum(['development', 'production', 'test']).default('development')),
    LOG_LEVEL: blank(z.enum(['trace', 'debug', 'info', 'warn', 'error']).default('info')),
    SERVER_PORT: blank(z.coerce.number().int().positive().default(3002)),

    // The zone a job's cron expression is written in. Blank means the machine's
    // own, which is the trap this exists to close: the same "0 8-22/2 * * *"
    // means business hours on a laptop in California and the middle of the
    // night in a UTC container, and nothing about the schedule looks wrong
    // either way. An IANA name, e.g. America/Los_Angeles, checked against the
    // zones this machine knows: a typo is otherwise indistinguishable from
    // correct configuration until someone notices runs at the wrong hour.
    SCHEDULE_TIMEZONE: blank(
      z
        .string()
        .min(1)
        .refine(isKnownTimeZone, 'not a time zone this machine recognises, e.g. America/Los_Angeles')
        .optional(),
    ),

    DATABASE_URL: z.string().min(1, 'required — the server cannot run without a database'),

    // One possible award data source among several, not the foundation. Absent
    // means the Seats.aero provider is not registered; other sources still run.
    SEATS_API_KEY: optionalText,
    SEATS_DAILY_BUDGET: blank(
      z.coerce.number().int().positive().max(SEATS_DAILY_LIMIT).default(700),
    ),

    // Generated sample availability, so the pipeline is exercisable before any
    // real source is configured. `auto` uses it only while none is.
    FIXTURE_PROVIDER: blank(z.enum(['auto', 'on', 'off']).default('auto')),
    FIXTURE_SEED: blank(z.coerce.number().int().nonnegative().default(0)),

    // Airline sites to read directly, comma-separated. Empty launches no
    // browser at all, which is the default only because neither provider works
    // yet: United rejects headless browsers and its search cannot be reached by
    // URL. Enabling one today produces failed runs rather than availability.
    //
    // Deliberately not wrapped in blank(): an empty value here is a decision
    // rather than an omission, and the one machine that cannot run Chromium is
    // exactly the one that must not have it started by a fallback.
    BROWSER_PROVIDERS: z.string().default(''),
    // Defaults to headed, which is unusual for a server and not a preference.
    // United's edge resets the connection for headless Chromium before serving
    // anything, while the identical request from a headed browser is answered
    // normally. The container supplies a virtual display so it can comply; see
    // the Dockerfile. Set true only to confirm that behaviour has changed.
    BROWSER_HEADLESS: blank(
      z
        .enum(['true', 'false'])
        .default('false')
        .transform((value) => value === 'true'),
    ),

    // Where signed-in browser sessions are kept, one file per airline. United
    // will not search award space for a signed-out visitor, and re-authenticating
    // every run is both slow and conspicuous, so a session is captured once and
    // reused until it expires.
    //
    // The files are credentials in everything but name: each one is a logged-in
    // session for the account. Kept outside the repository and gitignored.
    BROWSER_STATE_DIR: blank(z.string().min(1).default('.sessions')),

    // Optional, and genuinely optional: `npm run login` captures a session by
    // hand without them, which is the route that survives two-factor prompts and
    // device checks. Supplying them only lets the agent re-authenticate on its
    // own when a saved session lapses, at the cost of an airline password
    // sitting in the environment. Both together, or neither.
    UNITED_USERNAME: optionalText,
    UNITED_PASSWORD: optionalText,

    // Base URL of the Sarif server, used for cash-fare baselines.
    APP_BASE_URL: blank(z.string().url().default('http://app:3001')),

    // Absent means summaries fall back to the deterministic template.
    ANTHROPIC_API_KEY: optionalText,
    ANTHROPIC_MODEL: blank(z.string().min(1).default('claude-sonnet-4-5')),

    // Absent means the email channel is not registered. Opportunities are still
    // detected, scored, and stored; they are just not delivered by mail.
    SMTP_HOST: optionalText,
    SMTP_PORT: blank(z.coerce.number().int().positive().default(587)),
    SMTP_USER: optionalText,
    SMTP_PASS: optionalText,
    MAIL_FROM: optionalText,
    MAIL_TO: optionalText,
  })
  .superRefine((config, ctx) => {
    // Email is all-or-nothing: a half-filled mail block is a mistake, not a
    // deliberate choice, and silently disabling it would hide the typo.
    const mailFields = ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'MAIL_FROM', 'MAIL_TO'] as const;
    const provided = mailFields.filter((field) => config[field] !== undefined);
    if (provided.length === 0 || provided.length === mailFields.length) return;

    for (const field of mailFields) {
      if (config[field] === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: [field],
          message: 'required once any other email setting is provided',
        });
      }
    }
  })
  .superRefine((config, ctx) => {
    // A username without a password cannot sign in, and a password without a
    // username is a secret in the environment doing nothing. Either is a typo
    // worth stopping for, where neither is the ordinary case.
    const pairs = [['UNITED_USERNAME', 'UNITED_PASSWORD']] as const;

    for (const [user, secret] of pairs) {
      if ((config[user] === undefined) === (config[secret] === undefined)) continue;
      ctx.addIssue({
        code: 'custom',
        path: [config[user] === undefined ? user : secret],
        message: 'a username and password go together; supply both or neither',
      });
    }
  });

export type Config = z.infer<typeof schema>;

/** What the server can actually do with the configuration it was given. */
export interface Capabilities {
  /**
   * Whether any award data source is registered. Deliberately not derived from
   * a particular vendor's credential: the platform searches if it has *a*
   * provider, whichever one that is.
   */
  awardSearch: boolean;
  /** Natural-language summaries; falls back to a deterministic template. */
  llmSummaries: boolean;
  /** Email delivery of surfaced opportunities. */
  email: boolean;
}

export function capabilitiesOf(
  config: Config,
  sources: { awardSearch: boolean } = { awardSearch: false },
): Capabilities {
  return {
    awardSearch: sources.awardSearch,
    llmSummaries: config.ANTHROPIC_API_KEY !== undefined,
    email: config.SMTP_HOST !== undefined,
  };
}

/** Human-readable reasons for each disabled capability, for startup logging. */
export function disabledCapabilityWarnings(capabilities: Capabilities): string[] {
  const warnings: string[] = [];
  if (!capabilities.awardSearch) {
    warnings.push('no award search provider registered — no searches will run');
  }
  if (!capabilities.email) {
    warnings.push('SMTP not configured — opportunities will be stored but not emailed');
  }
  if (!capabilities.llmSummaries) {
    warnings.push('ANTHROPIC_API_KEY not set — using deterministic template summaries');
  }
  return warnings;
}

/**
 * Parses and validates configuration, reporting every problem at once rather
 * than failing on the first, so a misconfigured deploy is one fix away.
 */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const result = schema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid server configuration:\n${problems}`);
  }
  return result.data;
}

export { SEATS_DAILY_LIMIT };

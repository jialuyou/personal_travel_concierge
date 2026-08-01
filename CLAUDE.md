# Working in this repo

Read [CONTEXT.md](CONTEXT.md) before the first change of a session. It carries the decisions and the
dead ends — the things that will otherwise be rediscovered the expensive way. [README.md](README.md)
covers what the system is and how to run it.

## Commands

| | |
| --- | --- |
| `npm test` | Unit tests. Reports ~61 *skipped* without a database — green here means less than it looks. |
| `npm run test:db` | Starts Postgres and runs everything, including the skipped ones. Use before saying tests pass. |
| `npm run typecheck` / `npm run lint` | Both must be clean. |
| `npm run up` / `npm run logs` | The stack in Docker. |
| `npm --workspace server run probe -- united SFO HND 2026-10-15` | One live airline search, headed, saving every response. |

**Run the probe on the host, never in Docker.** United resets the connection for headless Chromium,
and headed Chromium under `xvfb-run` hangs on Apple Silicon with no output at all. This is the one
part of the project that does not run in Compose.

## Standing rules

**Verify against reality, not against compilation.** Airline payloads are undocumented, so parsers
are guesses until a probe says otherwise. A provider that runs cleanly and returns nothing looks
exactly like a quiet market — that bug already shipped here once. Evidence for provider work means
probe output with plausible miles and dates, not a passing build.

**Keep the offline path working.** `BROWSER_PROVIDERS` ships blank and the fixture provider stands
in, so the whole pipeline is exercisable with no network and no credentials. A test pins the blank
default; it is load-bearing rather than an oversight.

**Blank means "none" only for `BROWSER_PROVIDERS`.** Every other optional setting treats blank as
"use the default". Do not make them consistent — see CONTEXT.md.

**Do not add a ranking or scoring step.** Its absence is a deliberate product decision. The
`score`, `min_score` and `score_factors` columns are dormant on purpose and nothing should start
reading them without being asked.

**Providers are asked for everything.** A loyalty programme is not a provider; filtering by
programme happens on results, not by choosing which source to query.

**Scope everything by `user_id`.** There is one local user today, but every user-owned table and
repository method is scoped, and `singleUserResolver` in `api/context.ts` is where real auth plugs
in. Market data (`offers`, `route_stats`, `cash_baselines`) is deliberately global.

**Selectors as candidate lists.** Airline markup shifts. Follow the pattern in
`american/provider.ts` rather than committing a single brittle selector.

## Style

Comments explain why — a constraint, a trade-off, a rejected alternative. Never what the next line
does. The existing code is the reference; match its density and idiom rather than importing habits
from elsewhere.

New code is TypeScript with no `any` and no non-null assertions. `app/` is inherited JavaScript and
stays close to upstream Sarif, so change it only when there is a reason.

Never commit `.env` or probe output. Never weaken a test to make it pass — if a test is wrong, say
so and explain why before changing it.

## When blocked

If an airline turns out to block an approach outright, report what was observed and stop. Whether to
work around a bot defence is a decision for the owner, not a problem to grind through.

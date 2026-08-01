# Context and handoff

Working notes for whoever picks this up next. [README.md](README.md) describes what the system is
and how to run it; this file covers what is not obvious from the code — why things are the way they
are, what was tried and rejected, and what to do next.

## What this is

An autonomous award-flight monitor, not a search engine. It watches on a schedule, remembers what
the owner cares about, and emails when something appears that was not there before. Phase 1 is the
Award Search Agent; a Hotel Award Agent, Fare Monitoring Agent and others are planned on the same
memory and event layer.

Bootstrapped from [Sarif](https://github.com/jcdentonintheflesh/sarif) (MIT), tracked as `upstream`.
The relationship inverted during development: `server/` is now the platform and Sarif is a client of
it. Sarif's own code is deliberately left close to upstream so its improvements can still be merged.

## State: works, except the airlines

The pipeline runs end to end — expansion, search, change detection, digest, email, scheduling — and
is verified by real runs through the HTTP API plus 229 tests. Note that `npm --workspace server run
test` reports 168 passing and 61 *skipped*: everything touching the database is skipped unless
`TEST_DATABASE_URL` is set, so a green run on its own says less than it appears to. Use
`npm run test:db` to exercise the rest. **Neither airline provider works yet**, so the system
currently runs on generated sample data labelled `fixture` everywhere it appears.

`git status` shows ~50 uncommitted files: everything from the most recent session (detection,
notification, agent, scheduler, run API) is unstaged. The last commit is `6ed5be0`. Commit before
doing anything else, or the handoff loses the work.

## What a live probe established about the airlines

These cost real time to discover and are the main reason the providers are unfinished. Both came
from `npm --workspace server run probe -- united SFO HND 2026-10-15`.

**United rejects headless browsers.** The connection is reset with `ERR_HTTP2_PROTOCOL_ERROR` before
any page loads. A headed browser gets a clean 200 from the identical request. Host `curl` fails the
same way, so this is their edge blocking automation rather than anything local. Everything now runs
headed by default (`BROWSER_HEADLESS=false`), which is why the config default is unusual for a
server.

**United's search cannot be reached by URL.** The deep link in `united/provider.ts` redirects to the
home page. A probe captured 28 real JSON responses and every one was homepage content — no
availability at all. It will have to be driven through the form, the way `american/provider.ts`
already attempts.

**Xvfb hangs on Apple Silicon.** Headed Chromium under `xvfb-run` in the container starts and then
produces no output and never listens. Headless in the same container works fine. So
`server/docker-entrypoint.sh` wraps the process in `xvfb-run` *only* when `BROWSER_PROVIDERS` is
non-empty — an unconditional wrap made the container come up, answer nothing, and log nothing, which
is a miserable thing to debug. Unverified whether this affects x86 hosts too.

## Decisions worth knowing

**No ranking, by explicit request.** Premium saver space is rare enough that anything newly available
is worth an email, so change detection *is* the filter. The scoring columns (`offer_changes.score`,
`min_score`, `score_factors`) exist but nothing reads or writes them, and `min_score` defaults to 0
so it cannot accidentally suppress anything. Ranking can arrive later without a migration.

**Cooldown, not caps.** An earlier `max_notifications_per_run` was removed deliberately: a cap
silently discards the rarest finds in a busy run. The only volume control is a per-offer cooldown
(default 24h) that suppresses repeats of the same award. One digest per run, not one email per find.

**Fingerprints exclude price and seats.** An offer's identity is provider, program, route, date and
cabin — the things that make it a distinct booking. Including price would make every price move look
like a brand new award and make improvements invisible, which is backwards for a change detector.

**Coverage is derived, not assumed.** "Known but not seen" only means withdrawn if the run actually
searched that route and date. `DetectionStore` derives the coverage set from the same query that
loads prior state, so a search for October never declares November sold out.

**A blocked scrape is a failed run, not an empty one.** Learned the hard way: a run that could not
reach any airline was recording itself as `succeeded` with zero offers, indistinguishable from a
quiet market. Runs now carry a `problems` array and fail when no provider completed a search.

**Providers are asked for everything.** A loyalty programme is not a provider — United's site shows
Aeroplan space — so the agent queries every registered source and lets programme filtering happen on
results.

**Multi-user from the start.** Every user-owned table carries `user_id` and every repository method
is scoped by it, even though there is one hardcoded local user. `singleUserResolver` in
`api/context.ts` is the seam real authentication plugs into. Market data (`offers`, `route_stats`,
`cash_baselines`) is deliberately global so price history is shared.

**Blank means none for `BROWSER_PROVIDERS`.** Unlike every other optional setting, an empty value is
a decision rather than an omission. Folding it back to a default would start Chromium on the one
machine that cannot run it. There is a test pinning this.

## Where things live

Read [README.md](README.md) for the pipeline stages. The files that carry the most reasoning:

| Path | Why it matters |
| --- | --- |
| `server/src/core/detection/classify.ts` | The entire notification filter. Pure; read the tests first. |
| `server/src/core/detection/store.ts` | Coverage derivation and the offer upsert. |
| `server/src/core/search/providers/browser/provider.ts` | Two-phase sweep-then-detail machinery shared by both airlines. |
| `server/src/agents/award-search.ts` | The sequence. Thin on purpose. |
| `server/scripts/probe.ts` | Runs a real provider headed and saves every response. The tool for finishing the airlines. |
| `server/src/db/schema.ts` | Comments explain which columns are dormant and why. |

## Next steps

1. **Commit the working tree.** Roughly one session of unstaged work.
2. **Make United work.** Drive its form rather than constructing a URL — mirror
   `american/provider.ts#submitSearch`. Iterate with `probe`, which runs the provider itself so a
   passing probe means the agent's own code path works. Selectors are the fragile part; write them
   as candidate lists as American does.
3. **Validate the parsers against a real payload.** `parseUnitedCalendar`, `parseUnited`,
   `parseAmericanCalendar` and `parseAmerican` are structural guesses. Probe output lands in
   `server/probe-output/` (gitignored — it can contain session identifiers).
4. **Then American**, which additionally faces Akamai and may need a visible browser.
5. **Dashboard tab in Sarif**, as a thin client of the existing API. No new backend work needed.

## Open questions

- Does headed Chromium under Xvfb work on x86, or does the container need a different approach
  (a remote browser, or running the scraper on the host) regardless?
- Will United tolerate hourly form-driven searching, or does that trip a rate limit the one-shot
  probe never saw?
- American's calendar strip is ~7 days against United's ~30. Is covering a month of dates worth 4×
  the page loads, or should American be scheduled less often?

## Environment notes

Nothing secret is committed. `.env` is gitignored; `.env.example` documents every setting and only
`POSTGRES_PASSWORD` is required. The owner's GitHub PAT is stored in the macOS keychain and reached
by a repo-local credential helper — it is not in `.git/config`.

Postgres passwords are interpolated into a connection URL, so `/ ? # %` in them break startup with
an unhelpful "Invalid URL". Integration tests need `TEST_DATABASE_URL`; `npm run test:db` sets it up.

## Suggested skills

- `diagnose` for the United form work — it is a live-system investigation, not a coding task, and
  the loop of hypothesis → probe → evidence is exactly what that skill structures.
- `tdd` if touching detection or the digest. Both are pure and already have dense tests; the
  interesting cases are edge cases.

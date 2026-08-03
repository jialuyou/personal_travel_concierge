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
| `npm --workspace server run probe -- united SFO HND 2026-10-15` | One live airline search, headed, saving every response. Add `--days=N` to see how wide the calendar strip is. |
| `npm --workspace server run login -- united` | Sign in by hand and save the session. Needs a real account, so it is the owner's to run, not yours. |
| `npm --workspace server run session -- united` | What a launch inherits off disk. Answers "are we still signed in" without spending a sign-in attempt. |
| `BROWSER_TESTS=1 npm test` | Adds the tests that launch Chromium. Skipped by default. |
| `npm run notify` | Sends one digest for an invented Saver award, through the real filters and mailer. Falls back to a throwaway Ethereal mailbox when SMTP is unset. |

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

**Nothing on United's booking form is set until it is committed through its own widget.** Both
airport boxes and the date field all accept typed text, display it correctly, and leave United's own
state empty — after which *Find flights* does nothing at all, with no error. Airports are committed
by clicking the suggestion that names the code in parentheses; the date by clicking the day cell.
Never fill any of the three and move on.

**A control whose default silently changes the answer is fatal when missing, not skippable.** The
award toggle and the cabin select both behave this way: left alone the form searches cash, or
searches Economy, and either produces zero business award offers that look exactly like a route with
no space. Both throw rather than carry on. Apply the same test to any control added later — if its
default yields a plausible-looking wrong answer, refuse. `#assertFormSet` then reads the whole form
back off the page before submitting, because being told a control was set is not the same as it
being set.

**When *Find flights* does nothing, read United's own validation text before suspecting the
network.** `#corporateBooking` ("Choose your program") defaults to a placeholder that United refuses
to submit on, and it is *not* marked `required` — so `checkValidity()` says the form is fine, no
request is made, and no exception is thrown. It presents identically to a bot block and to the
typed-date bug, and it cost several probe runs chasing both. The red *"Please enter a valid
program."* under the control is the only signal.

**Flexible dates and the date control are one decision, not two.** Ticking `#flexibleDates` deletes
`#DepartDate_start` and adds a month `<select>`; unticking reverses it. So set it before filling any
date, and set it explicitly either way — the browser context is reused, and a tick left over from
the previous sweep removes the field the next search is about to fill in. A sweep is a month, an
itinerary fetch is a day, and `SearchDates` makes them mutually exclusive so neither can fill in a
control that is not there.

**Do not identify a control by an id that is a UUID.** United's month menu regenerates its id on
every render and carries no name or label. It is found by the shape of its options instead
(`select:has(option[value$="-01"])`), and the month is selected by the option it is asked to accept,
so an unavailable month matches nothing rather than silently holding the wrong one. Prefer option
*labels* over positions generally: `#cabinType` ships as three options on one page and four on
another, so `2` means "Business or First" in one and "Business" in the other.

**Never make a search that could be signed out.** United answers a signed-out award search with
silence — form submits, no results call, no error — so a run without a session reports an empty
market for a route nobody looked at, and change detection then reads every known award on it as
withdrawn. Unknown counts as signed out. Do not soften that into a warning.

**Detect a session by something that is present, never by something that is absent.** `#loginButton`
exists whether or not anyone is signed in; United relabels it rather than removing it, and clicking
it while signed in opens an account flyout instead of a login form. An inverted check therefore read
a signed-in page as signed out and went off to re-authenticate — against a real airline account,
which is how accounts get locked. `isSignedIn` waits for the header to name an account, which also
means a half-loaded page reads as signed out, which is the safe direction.

**Never hard-code a browser version, and never override the user agent on the profile path.** The UA
string is overridable and `Sec-CH-UA` client hints are not, so a hard-coded version drifts away from
the browser sending it and every request ends up carrying two identities. Derive it from
`browser.version()` or leave it alone.

**One browser at a time per airline profile.** Searches and `npm run login` share a Chromium profile
directory under `BROWSER_STATE_DIR`, and the profile is locked while open. If a launch fails with a
lock error, something else already has it — do not work around this by giving them separate
profiles, since sharing one is the entire mechanism by which a sign-in reaches a search.

**Never write an airline password or a saved session anywhere but the environment and
`BROWSER_STATE_DIR`.** The session files are past two-factor and are worth more than the password.
They are gitignored and excluded from images; keep it that way, and do not log their contents or
paths at info level.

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

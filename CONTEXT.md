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

## State: the monitor runs on a schedule

**The MVP is live and has emailed a real opportunity.** A scheduled job watches SFO→PEK in business
for October 2026, every two hours from 8:10am to 12:10am Pacific, and a run has gone the whole way
through by itself: signed in, swept the month, drilled into the one marked-down date, detected the
change, filtered it, and sent

> SFO–PEK Business from 100,000 miles — Thu, 1 Oct 2026 · 100,000 miles · +$5.60 · 1 seat ·
> nonstop · UA · Saver

against a month otherwise priced 448,500 and up. Of 40 changes that run, one passed the nonstop and
Saver filters, which is the system doing its job rather than being quiet.

A second job now watches the return, **PEK→SFO in December 2026**, on the same cadence offset to
:40 so the two never drive the browser at once. Its first successful run read 96 offers in 5 page
loads and emailed nothing, correctly: December's marked-down dates are all connections.

That the October award has since stopped qualifying is worth recording, because it looks like a
regression and is not. The 100,000-mile Saver is still on the calendar, but the only **nonstop** on
that date now prices at 490,500 as Standard — so the cheap seat is a connecting itinerary, and a
nonstop-only reader hears nothing. One seat, gone within a day. That volatility is the argument for
monitoring rather than a fault in it.

It returned, and the second email is the one that proves the pipeline rather than the first. October
1st came back as a nonstop Saver at 100,000 miles and was emailed at 15:52 on 3 Aug — through a
sign-in that had failed three times that morning, a fidelity upgrade that used to be silent, and a
dedup rule that had to decide it was worth saying. Six changes that run, one email, no problems.

It runs on the **host**, not in Docker — `npm run monitor` — for the Apple Silicon reason below, so
the laptop has to be awake and a Chromium window opens every couple of hours. See "Running the
monitor" below for what that setup involved, most of which was not obvious.

The pipeline is verified by real runs through the HTTP API plus the test suite. Note that
`npm --workspace server run test` reports most of its database tests as *skipped* unless
`TEST_DATABASE_URL` is set, so a green run on its own says less than it appears to. Use
`npm run test:db` to exercise the rest.

Live award data does exist, but only in Sarif. `app/` has a working Seats.aero integration and, with
a Pro key in its Setup modal, its Award Search tab returns real availability. The platform cannot:
`SEATS_API_KEY` is validated by `config.ts` and read by nothing, and `buildProviderRegistry` still
hard-codes `seats-aero` as `not implemented yet`. Two separate consumers, one of which works.

The United form-driving work is **in the working tree and uncommitted** as of `f7de7be`. Its
selectors have since been corrected against the live site and verified by screenshot: a probe now
fills United's booking form completely — one-way, *Book with miles* checked, `San Francisco SFO` to
`Beijing PEK`, a date the picker accepted — and submits it.

**Two blockers stood behind that silence, and both are now identified.** The first was a typed date;
it is fixed. The second is the sign-in wall the owner described, and it is real — confirmed by
screenshot rather than inferred. See the two entries below.

**A signed-in search has now gone all the way through, and United returned real award pricing.** The
session-cookie replay described below was the last thing in the way. A probe drove the form, reached
the results page with no sign-in prompt, and captured a 419 KB `/api/flight/FetchFlights` and a
38 KB `/api/flight/FetchAwardCalendar`, alongside a `/xapi/myunited/User/profile` call that only a
signed-in visitor gets. A failure snapshot from the same run shows United's home page rendering a
*MileagePlus Premier Silver* badge, which is the account, not a guess.

So the parsers have finally been checked against the real thing, and the results were uneven — see
the payload section below. `parseUnited` was right. `parseUnitedCalendar` returned **zero days**
against a response listing seven priced ones, for two independent reasons, and the calendar sweep
was being handed the wrong response entirely. All three are fixed and pinned by tests built from the
live shape.

**United now works end to end.** A probe of SFO→PEK in business returned **58 offers in 3 page
loads** — 5 at calendar fidelity, 53 full itineraries — with real pricing: nonstop UA at 448,500
miles, everything on the route labelled `Standard`. Both phases of the sweep-then-detail machinery
ran, which had never happened before.

Three things stood between the filled form and that result, and all three were silent. Two were
controls nobody had set: **"Choose your program"**, whose placeholder makes United refuse to submit
at all, and **"Flexible dates"**, which is what turns a seven-day strip into a priced month. The
third was `isSignedIn`, which read a signed-in page as signed out. Each has its own entry below.

## Running the monitor

Everything here came from putting the working provider on a schedule, and none of it was visible
from a probe. A probe is a person watching one search; a monitor is nobody watching many.

**The server did not read `.env` on the host, and said so in a way nobody would read as a bug.** npm
runs a workspace script with the *workspace* as its working directory, so `dotenv/config` looked in
`server/` and found nothing. Every credential read as unset, and the server booted cheerfully on the
fixture provider with email disabled, announcing both — indistinguishable from a `.env` that was
filled in wrongly. `scripts/with-env.mjs` (formerly `with-test-db.mjs`) now loads the root file and
passes it through, and takes `--var=` to name the database URL it injects, since tests want
`TEST_DATABASE_URL` and the server itself wants `DATABASE_URL`.

**A failed run used to record the market as empty.** Nothing observed is not the same as nothing
there, but `record` was called either way — and every award known on the route is absent from an
empty observation, so all of them were written down as withdrawn. One sign-in failure produced
thirty withdrawals for seats nobody had asked the airline about, and the record then claimed the
market emptied at the exact moment we lost the ability to look at it. The agent now records only
what a provider actually answered, and passes only the providers that returned, so one airline
failing cannot retire another's inventory.

The same hole remains one level down, unfixed because nothing reaches it yet: coverage is tracked
per provider, not per query. A job that expanded to several queries and failed on one would still
have all of them treated as searched, and the unsearched window's awards would be retired on the
strength of the others. Both current jobs expand to a single query, so there is no exposure today —
but a multi-month or multi-airport job would walk straight into it, and closing it means scoping
withdrawals by the provider-and-query pairs that actually returned rather than by provider alone.

The accepted cost of all this is that a long outage leaves the record *overstating* availability:
awards stay marked live because nothing has been able to contradict them. That is the right way to
be wrong. The alternative claims seats vanished on the evidence of a broken sign-in.

**Docker's CLI symlink points into the installer disk image.** `/usr/local/bin/docker` resolves to
`/Volumes/Docker/...`, which is gone once that volume unmounts, so every script fails with
`docker: command not found` while Docker Desktop is installed and running. Repointing it needs
`sudo`; the fix in place instead is a symlink in `~/.local/bin`, which is user-owned and earlier on
`PATH`.

**Cron had no timezone, and the default is whatever machine it lands on.** `0 8-22/2 * * *` means
waking hours on a laptop in California and the middle of the night in a UTC container, and the
expression looks equally correct in both. `SCHEDULE_TIMEZONE` now names it, is validated against the
zones Node knows (a typo is otherwise silent until someone notices the wrong hour), and is logged on
every scheduled job.

**United rebuilt its sign-in, and the old code typed into a field that no longer exists.** There is
no `#MPIDEmailField` and no two-step *Continue*. The header button opens a drawer — `.atm-c-drawer__window`
— and on a browser United recognises, that drawer asks for **a password only**, with the account
already chosen and a "Switch accounts" button to change it. Its fields carry freshly generated UUIDs
for ids, except `#password`, which is stable. `signIn` now treats the identifier step as conditional.

**Sign-in must be driven inside the drawer, and this cost three failed runs to learn.** The booking
form stays in the document behind the open drawer, complete with its own inputs and its own
`button[type="submit"]`. Page-wide selector lists — which these are, ending in something generic on
purpose — reach it. The failures came in order, each looking like a fresh bug and each the same one:
a gate on the drawer existing skipped opening it (a closed drawer is still in the DOM), a gate on the
fields existing skipped it again and then timed out clicking an input nobody could see, and finally
the password went in correctly and *Find flights* was clicked instead of *Sign in* — Playwright
waiting out the full timeout while the drawer's own overlay intercepted the click. Two rules come out
of it. Ask about **visibility**, never presence, whenever the question is what the page is showing;
`findFirst` takes `state: 'visible'` for that and `clickFirst` and `typeAhead` now default to it,
while `setChecked` keeps `attached` because a checkbox behind a styled label is genuinely hidden. And
**scope to the drawer**, because on a modal page the honest question is never "is it on the page".

**The `Device` cookie is what makes that work, and it long outlives the login.** Clicking "remember
this browser" leaves a `Device` cookie good until **August 2027**, while `AuthCookie`, `SID` and
`Session` are all *session* cookies that die with the browser. So a saved session cannot survive a
restart no matter how it is stored — but a remembered device makes an automated password sign-in
cheap and, so far, free of SMS challenges. That answers the "why does a restored `storageState` come
back signed out" question: it was never going to persist.

**Signing in inside a response capture spends the capture's budget.** The sweep waits for the
calendar JSON with a timeout sized for a search; doing the login inside that window failed waiting
for a calendar nobody had asked for yet. `prepare()` on the browser provider now runs once per
search, outside the capture, and United overrides it to sign in.

**A signed-out visitor gets a different form, not a refusal.** The programme menu is simply absent,
which is why a dead session surfaced as `programme select not found` — a missing control, blamed two
steps downstream of the reason it was missing. Signing in before touching the form fixed the symptom
and the message.

**Asking whether the sign-in drawer exists is not the same as asking whether it is open.** `findFirst`
waits for *attached*, and United keeps a closed drawer in the document, so the check that was meant
to skip a redundant click skipped the necessary one — then went looking for a password inside a shut
drawer and reported `no matching field for #password`. The gate is now the credential fields
themselves, which are rendered only once the drawer opens, and failing to raise it says so directly.

**A killed monitor leaves a profile lock, and the next run hangs on it forever.** Chromium removes
`SingletonLock` on a clean exit and cannot when the process is killed — which, for a monitor that
lives on a laptop, is the normal way it stops. The next launch then waits on a holder that will never
let go: the run neither succeeds nor fails, it stays `running`, and since a job will not start a
second run while one is in flight, **that job goes silent permanently** behind a healthy-looking
process with no failed run to point at. `releaseAbandonedLock` now clears the lock when the pid named
in it is gone and the hostname is this machine, and leaves it alone otherwise — removing a live
browser's lock corrupts the profile rather than failing.

**`npm run test:db` used to delete everything the monitor owned.** The database tests begin by
truncating every table, and they were handed the same connection string the monitor runs on. One test
run took both saved jobs, the preferences behind them, and the entire record of sent email. Nothing
warned, because an empty database is the correct starting state as far as the tests are concerned.
`--scratch` now points them at `ptc_scratch`, created on demand; since `with-env.mjs` is the only
thing that sets `TEST_DATABASE_URL`, separating them there separates them everywhere. **The jobs were
recreated afterwards and have new ids** — anything quoting the old ones is stale.

**One timeout was pricing two very different requests.** `captureJson` defaulted to 45 seconds and
nobody overrode it, so the month calendar — one response, thirty prices, the thing the run exists to
get — was held to the same budget as a single date's itineraries. Split into `calendarTimeoutMs`
(120s) and `detailTimeoutMs` (45s).

**Detail fetches were being spent on fares that could never qualify.** The second phase drilled into
the four cheapest dates per cabin; in a real October that meant the one Saver date at 100,000 miles
and three at 448,500 that a Saver-only reader discards on arrival. `datesWorthDetailing` now spends
the budget on dates the calendar itself marks down, and `AwardSearchQuery.saverOnly` lets a provider
skip the phase entirely on a month priced wholly at standard levels. Measured effect on a live run:
**5 page loads to 2**.

**Failure snapshots were a probe-only luxury.** The server passed no `snapshotDir`, so a scheduled
failure left an error message with no page attached. It now writes to `<state>/united-snapshots`,
under the gitignored session directory rather than beside the logs — a snapshot of a signed-in page
contains the account name, the balance, and often a token in the markup.

## What a live probe established about the airlines

These cost real time to discover and are the main reason the providers are unfinished. The first two
came from `npm --workspace server run probe -- united SFO HND 2026-10-15`; the third from trying to
run that same browser inside the container.

**United rejects headless browsers.** The connection is reset with `ERR_HTTP2_PROTOCOL_ERROR` before
any page loads. A headed browser gets a clean 200 from the identical request. Host `curl` fails the
same way, so this is their edge blocking automation rather than anything local. Everything now runs
headed by default (`BROWSER_HEADLESS=false`), which is why the config default is unusual for a
server.

**United's search cannot be reached by URL.** The deep link in `united/provider.ts` redirects to the
home page. A probe captured 28 real JSON responses and every one was homepage content — no
availability at all. It will have to be driven through the form, the way `american/provider.ts`
already attempts.

**United is behind Akamai too.** A form-driven probe captured three 18-byte `{"success": true}`
responses from a randomised path on `www.united.com` — Akamai Bot Manager's sensor endpoint
acknowledging telemetry — plus an mPulse config fetch, and no united.com content JSON whatsoever.
Only American was expected to face Akamai. What this does *not* establish is whether Akamai blocked
anything: the same run was invalidated by the bug below, so the form may simply never have been
touched. Do not conclude United blocks form automation until a run with working selectors says so.

**United's real selectors, read off the live page.** Recorded here because a captured DOM is
expensive to get and cheap to lose. The booking panel is `#bookFlightTab-panel` and everything is
resolved inside it; the home page also carries an "Explore destinations" map with its own airport
box, and page-wide selectors reach that one too. Origin and destination are
`#bookFlightOriginInput` and `#bookFlightDestinationInput`. The award switch is `#award`
(`name="AwardTravel"`, capitalised — an `input[name="awardTravel"]` guess matches nothing, since
CSS compares attribute values case-sensitively unless told otherwise). One-way is
`#radiofield-item-id-flightType-1`. Submit is `button[aria-label="Find flights"]`, and the bare
`button[type="submit"]` matches three things on this page.

**The cabin is a plain `<select>`, and leaving it alone searches Economy.** `#cabinType`,
`name="bookFlightModel.cabinType"`. **United ships two different versions of this menu**, which is
the trap: a signed-out page offered three options with `2` reading "Business or First", while a
signed-in award search offers four — `0` Economy, `1` Premium economy, `2` Business, `3` First. Both
were read off live pages. So the numbers mean different cabins depending on which menu is rendered,
and selecting `2` for a First-only search asks the four-option menu for Business, quietly, with
results that look entirely plausible. `cabinLabel` therefore asks by visible text and falls back to
`cabinOption`'s number: "First" matches nothing on the three-option menu, falls back to `2`, and
`2` is the combined "Business or First" there, which is right. `parseUnited` still reads the real
cabin back off each result, since the combined option genuinely returns both. The reason it is set rather than filtered
afterwards: the form defaults to Economy, so a business-class monitor that never touches this
control runs an economy search, finds no business space, and reports an empty market for a cabin it
never asked about — the same silent-failure shape as the award toggle, and `#selectCabin` treats a
missing control as fatal for the same reason.

**The date field does not exist until one-way is selected.** A round trip renders a date *range*,
and `#DepartDate_start` — the id is one half of that widget, so a bare `#DepartDate` never matches —
appears only once the trip type is set. Ordering the form filling is therefore load-bearing rather
than stylistic. It takes `Oct 28`: abbreviated month, zero-padded day, and no year at all, which the
widget infers.

**The airport menu contains entries that are not airports.** This is what sent three consecutive
probe windows to United's route map while reporting a missing date field. Typing `PEK` opens a menu
whose entries are `Suggested search` (a heading), `Beijing (PEK)`, `Pekanbaru, ID (PKU)`, and
`Not sure? You can also use our map` — and that last one navigates. Clicking the first entry is
therefore wrong in a way that looks like a selector problem two steps later. `typeAhead` now requires
the entry to contain the code in parentheses. Two further traps around the same control: the menu
opens *before* its airports arrive, so waiting for the menu rather than for the entry picks the
escape hatch; and typing a code without committing it leaves the field looking right while United's
own state stays empty, which is silently a search for nowhere. A committed field reads back as
`San Francisco SFO` rather than `SFO`, and that is the thing to check.

**A typed date submits nothing, and this was the real cause of the silent form.** `Oct 28` typed
into `#DepartDate_start` displays *identically* to `Oct 28` chosen from the calendar — same field,
same text, and the screenshot of a fully filled form with a typed date is indistinguishable from one
that works. But *Find flights* then does nothing whatever: no navigation, no request, no validation
message. This is the third control on this form to punish typing over committing, after the two
airport boxes, and it is the one that cost the most, because the symptom — a submit button that
appears dead — reads as a blocked or gated page and sent the investigation to bot detection and then
to sign-in before anyone suspected the date. Clicking the day cell instead produces an immediate
navigation to `/fsr/choose-flights?...`. The rule for this form is now simple: **nothing is set
until it has been committed through its own widget.**

Day cells are matched by their label, which reads `Thursday, October 28, 2026`, and the year is part
of the match rather than decoration: `October 2` as a substring also hits the 20th through the 29th,
twelve cells on a live page, and Playwright would quietly click the first. `dayLabel` builds
`October 28, 2026`; `formatDate` builds the `Oct 28` the *field* wants. Two formatters, deliberately.

**"Choose your program" blocks the submit, and the browser calls the form valid.** `#corporateBooking`
holds `0` "Choose your program", `1` "Regular or award travel", `2` "Business travel", `3` "Break
from Business". Option `0` is a placeholder and the default, and United will not submit while it is
selected — it renders a red *"Please enter a valid program."* under the control from its own script.

Everything about how it fails is designed to mislead. The select is **not marked `required`**, so
`form.checkValidity()` returns true, no field reports `valueMissing`, and the click produces no
navigation, no request, no exception and no console error. It is indistinguishable from the typed-
date bug and from a bot block, which is where the investigation went first — twice, across several
probe runs — before a screenshot of the form happened to catch the red message. When *Find flights*
does nothing again, read the form's own validation text before suspecting the network.

It is selected by label rather than by value, because these values are positions in a list: adding a
programme above this one renumbers the rest, and landing on "Business travel" would search a
corporate channel while looking completely ordinary.

**"Flexible dates" replaces the date field with a month menu.** `#flexibleDates`, `name="Flexible"`.
Ticking it *removes* `#DepartDate_start` from the DOM entirely and puts a `<select>` of months in
its place, so the search stops being "the 21st, with a few days either side" and becomes "October".
This is the search the product actually wants, and it is what the owner was looking at when they
described a month-long calendar of cheapest prices.

The month menu carries **no id, no name and no label** — its id is a UUID regenerated on every
render — so it is found by the shape of its options instead: values are first-of-month ISO dates,
`2026-10-01=Oct`, a rolling twelve months from the current one. `select:has(option[value$="-01"])`
distinguishes it from `#cabinType` (`0`,`1`,`2`) and `#corporateBooking`. Finding it by the very
option it is being asked to accept has a useful property: a month United does not offer matches no
control at all, rather than matching one that then quietly holds the wrong month.

Because it swaps the date control out, flexible must be set **before** anything tries to fill a
date, and it is set in step with which date control the search intends to use — ticked for a sweep,
unticked for an itinerary fetch. `ensureUnchecked` exists for the second half of that: the browser
context is kept between searches, so a tick left over from the previous sweep does not merely widen
the next search, it deletes the field that search is about to fill in.

**United will not price award space for a signed-out visitor. Confirmed.** With the date fixed, the
search reaches `/fsr/choose-flights` and United renders the flight grid as empty grey skeletons
behind a modal reading *"Sign in for the best experience"*, asking for an "Email or MileagePlus®
number". No availability request is ever made. This is what the owner said at the outset and it is
now established rather than assumed.

The demand appears **only on the results page**. A signed-out home page shows no prompt at all — its
account area sits on "Loading..." indefinitely — so an `isSignedIn` check made before submitting
returns a confident yes and then waits ninety seconds for results that were never coming. Check
after submitting, which is what `#submitSearch` now does.

There is no sign-in *page* to check instead: `/en/us/account/login` returns "Page not found". Sign-in
is a modal, raised by `#loginButton` in the header or by United itself over refused results, and it
asks in **two steps** — `#MPIDEmailField` (`name="MileagePlusLogin.MPIDEmailField"`), then
*Continue*, and only then does a password field exist. Filling both at once finds nothing to fill.

**`isSignedIn` was inverted, and it was wrong.** It inferred a session from the *absence* of
`#loginButton`, on the belief that a signed-in header stops showing the sign-in control. United does
not swap that control out — it relabels it. On a signed-in page `#loginButton` is still there,
reading `aria-label="Hi, ZL Premier Silver 60,375 miles"`, and clicking it opens an account flyout
rather than a login modal. So a fully signed-in search reported itself signed out, went to
authenticate, clicked the account button, and failed looking for `#MPIDEmailField` — a field a
signed-in visitor is never shown. The failure snapshot had the account panel open on screen,
MileagePlus number and balance and all, which is how it was caught.

It now waits for the header to *name an account*, which also fixes the hazard the inversion carried
in the other direction: a page that never finished loading showed no sign-in control and therefore
read as signed in. A half-loaded page now reads as signed out, which is the safe way round — the
caller refuses to search rather than reporting an empty market for a route nobody looked at. The
cost moved too: the check used to spend its full timeout whenever it was signed in, and now spends
it only when signed out.

**A saved `storageState` does not restore a United login, on its own.** This is the uncomfortable
one, and the narrow fix described below now works: signed-in searches have since run repeatedly
against a profile plus replayed session cookies, without a sign-in prompt. A session
captured by hand — including an SMS code and *remember this browser* — reads as signed out when
replayed four minutes later, through the same `BrowserSession`, with all 60 cookies restored and
`AuthCookie`, `Session`, `SID` and `User` all present. So the cookies are not sufficient, and the
leading suspicion is `sessionStorage`, which Playwright's `storageState` does not carry and which
dies with the browser context. Unproven: confirming it needs a signed-in capture to compare against,
which nobody has taken yet.

What *does* survive is the `Device` cookie, expiring in roughly a year — the *remember this browser*
token from the manual sign-in.

**Automated sign-in with real credentials fails before United sees them.** Tried twice with a valid
account. The modal fills, *Continue* is pressed, and it answers "Something went wrong. Please try
again." within a second — and the captured traffic shows **no login request at all**: 43 JSON
responses, of which the only auth-related one is `/api/auth/anonymous/token`, issued before the
attempt. The banner is rendered client-side with no credential POST behind it.

Typing the identifier a keystroke at a time rather than assigning it changed nothing, which rules
out the commit-versus-fill trap that explains the rest of this form. The remaining explanation that
fits is the login request being refused at the Akamai edge — the same edge that resets connections
for headless Chromium — since a person signing in through a headed window on this same machine
succeeds every time.

Do not iterate on this blindly. Every attempt is a real authentication against a real account, and
repeated failures lock accounts.

**So the browser is now a persistent profile, and that is the thing to test next.** `BrowserSession`
takes a `profileDir` and runs `chromium.launchPersistentContext` against it, and `npm run login`
signs in *to that same directory* rather than exporting cookies for a search to replay. The agent
stops imitating the browser that authenticated and becomes it, which brings session storage,
IndexedDB and whatever device state Akamai keeps outside the cookie jar — the leading explanation
for a restored `storageState` coming back signed out.

Untested against United: it needs a sign-in, which needs an account. Two consequences to know
about. A profile directory is **locked by whichever browser holds it**, so signing in by hand while
the server runs will fail on whoever starts second. And a profile is platform-specific, so one
created on macOS is not the one a Linux container should use — the bind mount in
`docker-compose.yml` predates this and is now questionable.

**The profile works. What it cannot keep is the login itself.** Measured rather than assumed, with
`npm --workspace server run session -- united`, which reads a launch's cookies off disk without
asking United anything. A relaunched profile restored `Device` (72 chars, a year out — the *remember
this browser* token did survive) and `User` (309 chars, carrying a `RememberID`), with one empty
value in 32, so nothing is failing to decrypt. `AuthCookie` was **absent**, and that is the whole
problem: United's login is a *session* cookie, as are `SID`, `Session` and `PIM-SESSION-ID`.
Chromium discards those on exit no matter how persistent the profile is, so every restart lands
signed out and asks for an account again.

Chromium's own "continue where you left off" preference does not rescue this. Writing
`session.restore_on_startup` into the profile before launch was tried against a throwaway origin and
the session cookie was gone after reopening either way — Playwright's launch overrides it.

So `BrowserSession` now replays session cookies from the export beside the profile, and *only*
those: the profile owns everything durable, and a cookie is only injected where the profile has none
of its own, so a fresh `_abck` is never overwritten with a stale one. Restoring the whole export
into a clean context is the thing that was already shown not to work; this is the narrow part of it
Chromium cannot do for itself. After the change the same check restores 47 cookies instead of 32,
with `AuthCookie`, `SID` and `Session` among them. **Whether United accepts that as a live session is
untested** — it needs a real search — but a signed-out result now means United rejected the session
rather than never being offered one.

**The user agent contradicted the browser sending it.** A hard-coded `Chrome/140.0.0.0` against a
bundled Chromium reporting `151.0.7922.34`. The UA string is overridable and `Sec-CH-UA` client
hints are not — Chromium emits those from its real version — so every request carried two different
identities, which is a contradiction no real browser produces and a plausible reason for United
declining to remember the device across sign-ins. The override is now dropped entirely on the
profile path, where a headed Chromium's own string is genuine and self-consistent, and derived from
`browser.version()` on the fresh-context path, where only the `HeadlessChrome` tell is removed. If a
hard-coded version string ever comes back, this is what it breaks.

## What United's real payload says

All of this is from one signed-in capture, SFO→PEK, business, October 2026. `parse.test.ts`
reproduces the shape rather than the file, because probe output carries cart and session identifiers
and is gitignored.

**The results page makes two different calls, and they were read as one.** `/api/flight/FetchFlights`
carries itineraries; `/api/flight/FetchAwardCalendar` carries the flexible-date strip. Both
`matchesCalendar` and `matchesDetail` pointed at `FetchFlights`, so the calendar parser was fed the
itinerary response — which contains no strip — and found nothing on a page that was displaying seven
priced days at that moment. Itineraries arrive first, the calendar a moment later.

**The strip is seven days and it is *centred* on the date searched — in exact-date mode.** A search
for 21 October priced the 18th to the 24th. This is still what an itinerary fetch sees, but it is no
longer how sweeps work: flexible-date mode prices a whole month instead, so the centring no longer
has to be compensated for and `anchorDate` is gone. Worth keeping on record, because it is the
behaviour any future code that submits a *date* will meet.

**`AwardType` is exactly `Saver` or `Standard`,** on every solution, in both payloads. This is the
field `saverOnly` filters on and `isSaverFare` matches it. It was previously read only at itinerary
level; the calendar carries it too and now keeps it, because a strip that knows Saver from Standard
is worth far more than one that only knows a number.

**Cabins are codes, not prose.** One response contained `MIN-BUSINESS-SURP-OR-DISP`,
`MIN-BUSINESS-SURP-OR-DISP-NOT-MIXED`, `ECO-PREMIUM-DISP`, `ECO-PREMIUM-DISP-NOT-MIXED` and
`MIN-ECONOMY-SURP-OR-DISP`. `toCabin` matches on keywords so these already resolve correctly —
"business" before "first", "premium" before "economy" — but it was written for prose like "United
Polaris business" and the fact that it survives contact with these is luck worth knowing about. The
`-NOT-MIXED` pairs are priced differently from their plain counterparts (204,300 against 250,000 in
premium economy), so the plain form appears to permit a mixed-cabin itinerary. Nothing reads that
distinction yet; `mixedCabin` exists on the model and is not populated from the calendar.

**Two things broke the calendar parser, both silent.** Dates arrive as `10/18/2026` and `toDate`
accepted only ISO, so every entry was rejected for having no date. And the mileage is not on the
entry: it is an element of a `Prices` array beside a dollar tax, told apart by `Currency: "MILES"`.
Either alone produces zero days, which is indistinguishable from an airline with no award space.

**The prices themselves are worth reading before trusting an empty inbox.** Business on this route
ran 448,500 to 518,700 miles, all `Standard`. The only `Saver` space in the whole seven-day strip was
economy at 55,000. So a business + saver-only alert correctly reports nothing here — which is the
system being right, and is also exactly what a broken parser looks like. That ambiguity is why
`saverFilterIsBlind` raises a run problem instead of staying quiet.

**United's typeahead is intermittent under repeated automation.** Across a dozen sessions in twenty
minutes the suggestion menu sometimes never rendered, on the same code that had worked minutes
earlier. Not diagnosed: it may be rate limiting, Akamai, or a race in the widget. Worth knowing
before concluding that a selector is wrong — run it again before believing a failure.

**A candidate selector list has to wait, not count.** The first version of `browser/form.ts` tested
each candidate with `locator.count()`, which returns immediately — Playwright's automatic waiting
covers actions like `click` and `fill` and never a query. Against a client-rendered booking widget
every candidate reports absent, because `domcontentloaded` resolves long before React draws a form.
The probe log is unmistakable once you know to look: the page load, four selector misses and the
abort all carry the same one-second timestamp. Correct selectors would have failed identically. So
`findFirst` now races `waitFor` across the candidates with `Promise.any`, and United gates on its
origin box existing before it judges any other control.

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

**Suppression is measured against the last email, not a clock.** An earlier
`max_notifications_per_run` was removed deliberately — a cap silently discards the rarest finds in a
busy run — and the per-offer cooldown that replaced it turned out to be the wrong instrument too. A
cooldown lets the identical award return to the inbox once it expires, and something reliably makes
it: change detection compares a run against the one before it, so a sweep that fails or a calendar
that omits a date for one load records the award as withdrawn, and the next run meets it as honestly
new. `worthReporting` instead asks whether this offer says anything the last email did not. Two
things count: a price meaningfully below the one quoted, and seats appearing on a date last described
as all but sold out, at the same thresholds `classify` uses. An award never described, or described
without terms to compare, is reported — silence is the worse failure. `cooldown_hours` is now dormant
alongside `min_score`; it is kept because "at most one mail an hour" is a real thing to want and a
different one. One digest per run, not one email per find.

**Cash watches are a separate pipeline, on purpose.** `cash_watches` and `cash_sightings`, with their
own agent (`CashWatchAgent`), their own scheduler instance and their own digest. From a distance they
look like search jobs — a route, some dates, a cron expression — and folding them in was tempting.
The reason not to is that award change detection reasons in miles, with thresholds where 12,000 is
noise; in dollars 12,000 is a year of travel. Teaching the one genuinely subtle component in this
system to speak both currencies would buy shared plumbing at the price of the thing most expensive to
get wrong. The `Scheduler` *was* generalised, because all it ever needed was an id, a user and a cron
expression.

**There is no month-level shortcut for a cash cabin, so a sweep is one page load per date.** United's
flexible-date cash search returns a genuinely nice payload — `FetchFlexibleCalendars`, with `Date`,
`Fare` and a `Cheapest` flag, no markup parsing — but the page labels that bucket
**"Economy/Premium Economy"**, and October SFO–PEK came back at $726–$1,074, which is economy money.
It can only rule a date *out*, when even that bucket exceeds the ceiling, and at a $1,450 premium
economy limit it ruled out nothing. Hence 14 dates × 2 routes = 28 loads per sweep, and hence three
times a day rather than every two hours: the award jobs use about 115 loads a day between them, and
the session those jobs depend on is the thing at risk if united.com decides this looks automated.

**The date picker stays open after you pick a date, and that was breaking searches silently.** Worth
knowing in detail, because the symptom pointed nowhere near the cause. Picking a date leaves
react-day-picker's calendar floating above the form, covering the controls beneath it — including
"Choose your program". The programme select is therefore not *visible*, so `findFirst` returned null,
so the read-back in `#assertFormSet` that exists to catch an unset programme skipped itself, so the
submit ran against a form that looked correctly filled and did nothing at all. What surfaced 45
seconds later was `page.waitForResponse: Timeout` — a timeout waiting for a response to a search that
was never made — with a snapshot showing the home page and a date correctly typed into the field.

It cost half the dates in the first cash sweep and both itinerary fetches in an award run. Two
changes: `#pickDate` now presses Escape and waits for the calendar to go, and a programme control
that cannot be read back is a failure rather than a pass. The second matters as much as the first —
"cannot find the control" must never be a synonym for "the control is fine". Verified on the date
that had just failed: SFO–PEK on 1 October went from a timeout to 31 itineraries, including a
90,000-mile Saver non-stop.

**A monitor that cannot look now says so.** Until this existed, "no Saver space" and "the sign-in
expired six days ago" arrived as the same empty inbox, and only the second wants attention. Both
agents now publish `monitor.health.reported` at the end of every run, healthy or not, and
`HealthService` subscribes to it exactly as notification subscribes to opportunities — an agent
still has no idea whether email is configured.

The whole difficulty is rate, not detection: the run record has carried `problems` all along.
United breaking a selector breaks every run until a person fixes it, so the naive version sends
eight identical emails a day and earns a filter rule, after which nothing gets through. So
`signatureOf` fingerprints *what* is wrong with dates and numbers blanked, which deliberately
collapses counts too — a fault spreading from seven dates to nine is the same fault, and the first
email already said to go and look. An unchanged fault repeats itself once every twelve hours. A
fault that changes shape, or turns from partial into total, is immediate.

Two details are load-bearing. A fault whose email bounced is left as unheard rather than entering a
quiet period nobody was told about. And recovery sends an all-clear, because without one a monitor
that fixed itself is indistinguishable from one still broken and merely inside its quiet window —
which is this project's recurring failure mode wearing a new hat. `npm run health` drills all four
transitions through the real mailer in about ten seconds.

**One cash load prices every cabin, so watching a second one is free.** The results page carries a
price card per cabin for every itinerary, which is why the search is submitted as economy — filtering
the form to premium economy would narrow the *itineraries*, not just the prices shown. It is also why
business at or under $2,000 rides along at no extra cost.

**The cash ceiling gates connections only, never a non-stop.** The ceiling answers "is this
connection worth taking", so a non-stop saver is reported whatever economy costs that day, and no
page load is spent asking. Withholding the rarest thing this monitor looks for because United wanted
$1,900 for a companion seat would be the expensive mistake, and it was briefly the behaviour: the
ceiling attaches to a job, and a job covers both kinds of itinerary. Awards whose routing is still
unknown skip the lookup too — there are no flights to price against, so it could only answer
`unknown`.

**A cash ceiling prices the award's own flights, never the route.** `max_cash_cents` on a job says
"only tell me about this award if an economy seat beside it can be bought for under X" — for
travelling as two on a booking that cannot be made as one, a business seat on points and a paid seat
next to it. The trap is that the obvious lookup is wrong in a way that looks right. Asking what
economy costs from SFO to Shenyang on 1 October answers **$796**, which buys the Juneyao routing
through Shanghai leaving at 1:00 PM; the business award under consideration was the 10:35 AM through
Beijing, where economy is **$1,980**. Pairing those two numbers reports a trip nobody can take, with
the two passengers on different aircraft. So `matchCashItinerary` matches departure, connections
*and* arrival against the award's own legs — the same live page offered three 10:35 AM departures
through Beijing at $1,980, $5,461 and $5,619, which is why arrival is needed — and returns nothing
rather than a near miss. A wrong pairing is worse than no pairing.

**An unreadable cash price is reported, not suppressed.** Cash fares are the one thing here read out
of markup instead of a payload, and not by choice: a cash search on united.com fires no request of
its own and every response it makes is analytics, so the prices exist only as rendered text.
`parseUnitedCashPage` reads the nodes written for screen readers — `Departing at 10:35 AM`,
`Origin San Francisco, CA, US (SFO)` — because those outlive hashed class names like
`app-pod-shopping-nestedFSR-PriceCard-styles__mobViewOnly--hCVR3`. It will still break one day, so
`judgeCash` answers `unknown` distinctly from `over`, and the agent keeps an `unknown`. Folding it
into "too expensive" would stop the alerts and be indistinguishable from a quiet market, which is
the failure this project keeps having to diagnose from scratch.

**"Choose your program" is required for cash searches too.** It reads like an award concept and it is
not: leaving it on its placeholder makes United answer the submit by doing nothing, staying on the
booking form with no error, which downstream reads as a date with no flights. This was skipped once
on the evidence of a results page that had no booking form on it to find, and cost a full debugging
loop. A results grid that never renders now throws rather than returning an empty list.

**United sweeps by calendar month, and the month is measured rather than assumed.** A flexible-date
search for October returned a `FetchAwardCalendar` carrying **35 priced days, 27 September through
31 October** — the whole month and then some. An exact-date search returns seven days centred on the
date. So the two modes differ by more than convenience, and the month is roughly four times the
coverage per page load.

This replaced a fixed seven-day span that had been borrowed from American as a safe floor. Window
generation is now a provider's own decision — `windows()` on `BrowserAwardProvider`, defaulting to
the fixed span, overridden by United with `monthWindowsOf` — because the month is a unit United
names rather than a width anyone chooses. `calendarSpanDays` is consequently ignored by United, and
a test pins that: honouring it would be worse than ignoring it, since a 30-day span across a 31-day
month would report the last day as searched while the page never priced it.

Month windows are **clipped to the query**, which is the part that matters. Coverage is derived from
the window rather than from what the page returned, so a window running to the 31st when the job
asked only about the 12th to the 20th would record eleven days as searched-and-empty that nobody
asked about — and change detection reads a known award on any of them as withdrawn, then
rediscovers it as new next run. A steady drip of alerts about awards that never moved.

**Clicking a checkbox is not the same as setting it.** `ensureChecked` exists because a click
toggles, and the browser context is deliberately kept between searches so that United remembering
"book with miles" from the previous run is the ordinary case. A click would turn the award search
back into a cash search, which parses to zero offers and looks exactly like a quiet market.

**Signing in is captured by hand, not scripted, by default.** `npm run login -- united` opens a
browser, waits while a person signs in, and saves the cookies; `BROWSER_STATE_DIR` says where.
Credentials in the environment are supported but optional, and they are the fallback rather than the
main route, for three reasons. A script cannot answer a verification code or a new-device check,
which is exactly what an airline asks an unfamiliar machine. Authenticating on every run is the
behaviour bot detection watches most closely, where a returning session with month-old cookies is
the least remarkable thing on the site. And a failed automated sign-in, retried on a schedule, locks
accounts — which is why `signIn` does not retry.

The saved file deserves more care than the password does: it is already past two-factor. It is
gitignored, excluded from Docker images, and bind-mounted into the container rather than baked in,
since `npm run login` has to run on the host where there is a screen. One file per airline, so
re-authenticating with United cannot disturb American — which is also why each airline gets its own
`BrowserSession`, at the cost of a second Chromium when both are enabled.

**A signed-out search fails rather than returning nothing.** `isSignedIn` treats "cannot tell" as
signed out, deliberately: United answers a signed-out award search with silence rather than an
error, so without the check a run reports an empty market for a route it never actually searched,
and change detection then records every known award on that route as withdrawn.

`assertSignedIn` runs **after** the form is submitted, which is the opposite of the obvious order
and is also deliberate. United's home page shows no sign-in demand to a session it is about to
refuse; the demand appears as a modal over the results page. Checking early returned a confident yes
and then waited for results that were never coming.

**Reporting filters are the owner's scope, not a ranking.** `directOnly` and `saverOnly` live on
preferences and jobs, resolve through the same inheritance as everything else, and are applied in
`AwardSearchAgent#surface`. They filter what is *emailed*, never what is searched or stored: a
connecting flight recorded today is what makes tomorrow's price drop on it visible, and market data
stays complete for everyone. This is not the ranking layer that was deliberately left out — it is
the owner saying which awards they are monitoring, which is a different thing from the system
deciding which finds deserve attention.

`saverOnly` matches United's own fare label rather than a mileage threshold, so it needs no
per-route number maintained by hand. The cost is that it depends on `parseUnited` populating
`fareLabel`, which a live run has now confirmed it does — every offer in the SFO→PEK sweep carried
one, all reading `Standard`, at both calendar and itinerary fidelity. A filter matching nothing
looks exactly like a quiet market, so `saverFilterIsBlind` raises a run problem when the filter is
on and not one offer carried a label — the failure becomes visible instead of reading as no
availability. If saver-only searches ever go silent, check that problem before believing the market.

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
| `server/src/core/search/providers/browser/form.ts` | Candidate-list form filling, and the reasons each helper is not the one-liner it looks like. |
| `server/src/core/search/providers/united/signin.ts` | Detecting and establishing a signed-in session. Both halves are now verified against a live page. |
| `server/scripts/login.ts` | Interactive sign-in capture. The route that survives two-factor prompts. |
| `server/src/core/health/alarm.ts` | When a broken monitor is worth an email. Pure; the rate limiting is the point. |
| `server/src/db/schema.ts` | Comments explain which columns are dormant and why. |
| `server/src/scheduler/scheduler.ts` | When jobs run, and nothing else. Overlap guard, jitter, timezone. |
| `scripts/with-env.mjs` | Why anything running on the host needs help finding `.env` and the database. |

Running it, once `.env` has `BROWSER_PROVIDERS=united` and a signed-in profile:

| Command | What it does |
| --- | --- |
| `npm run monitor` | The scheduler and API on the host, against the compose database. This is the monitor. |
| `npm run notify` | Pushes a crafted offer through filters and the mailer, without touching an airline. |
| `npm run health` | Drills the failure alarm: alarms, suppresses a repeat, escalates, then stands itself down. |
| `npm --workspace server run login -- united` | Signs in by hand when the password route hits a challenge. Stop the monitor first — a profile is locked while a browser holds it. |
| `npm --workspace server run session -- united` | Inspects the saved profile without contacting United. |

## Next steps

1. **The December job is paused, because its calendar cannot be trusted and its budget is spent on
   the wrong dates.** Both halves matter. United marks eleven December dates as discounted at
   110,000 miles; opening 14 and 16 December reveals the business itinerary actually costs 312,000
   as `Standard`, so the calendar price is not the cabin being searched. And because all eleven
   carry the same calendar price, the tie breaks by date, so the four detail fetches a run allows
   are always spent on the earliest four — 20 to 26 December have never once been opened, remain at
   `calendar` fidelity, and therefore can never satisfy a non-stop filter or reach an email.

   Three plausible fixes, none of them obviously right: rotate which marked dates get opened so all
   eleven are covered across three runs; remember that a date priced `Standard` on opening is not
   worth reopening while its calendar price is unchanged; or raise the budget for this job and
   accept about eleven loads a run. The first two are cheap and complementary. Do not start by
   trusting `flaggedLowest` more.
2. **Nobody has watched it run for a full day.** The unattended questions are still open in elapsed
   time rather than in code: whether United tolerates eight or nine form-driven searches a day from
   one account, whether the password sign-in keeps avoiding an SMS challenge as the `Device` cookie
   ages, and whether the intermittent typeahead costs a sweep now and then. `npm --workspace server
   run session -- united` inspects the profile without spending a sign-in attempt.

   Expect it to be quiet. Most of October priced 448,500 to 650,000 miles as `Standard`, so a
   Saver-only filter correctly reports nothing most of the time — which is the system working and is
   also what a broken parser looks like. `saverFilterIsBlind` exists for exactly that ambiguity;
   trust it over an empty inbox.
3. **Validate American's parsers**, which remain structural guesses of exactly the kind United's
   calendar parser turned out to be. Assume they are wrong until a payload says otherwise: United's
   was broken in two independent ways and reported no error for either.
4. **Consider a Seats.aero provider for the platform.** Deliberately not built: the owner chose to
   use Sarif's existing integration rather than duplicate it server-side. It remains the cheapest
   route to real data for the monitor, and the plumbing is already in place — `SEATS_API_KEY` and
   `SEATS_DAILY_BUDGET` are validated, and `buildProviderRegistry` has the `seats-aero` slot. The
   budget matters: the 1000 calls per UTC day are shared with the dashboard's interactive searches.
5. **Then American**, which faces the same Akamai edge and may need a visible browser.
6. **Dashboard tab in Sarif**, as a thin client of the existing API. No new backend work needed.

## Open questions

- Does headed Chromium under Xvfb work on x86, or does the container need a different approach
  (a remote browser, or running the scraper on the host) regardless?
- Will United tolerate form-driven searching every two hours, or does that trip a rate limit the
  one-shot probe never saw? Each run now costs 2 page loads rather than 5, which buys some room.
- American's calendar strip is ~7 days against United's ~30. Is covering a month of dates worth 4×
  the page loads, or should American be scheduled less often?
- Does United show *more* award space to a business-cabin search than an economy one filtered
  afterwards, or the same rows priced differently? The form is now set to `Business or First`
  regardless, since defaulting to Economy is indefensible, but nobody has compared the two payloads.
- Does the `-NOT-MIXED` suffix on a cabin code mean the plain form permits a mixed-cabin itinerary?
  The prices differ, so something distinguishes them, and `mixedCabin` on the model is unpopulated.
- Is `Cheapest` on a calendar solution the same claim as `Cheapest` on the day? Both appear, they
  disagree, and only the solution-level one is read.
- Once a form submit has established whatever state the results page needs, the old
  `/fsr/choose-flights?...` deep link **does** work: navigating straight to it in a session that had
  already searched landed on the results page and stayed there, rather than bouncing to the home
  page as it did from a cold context. So a sweep could drive the form once and then navigate for
  every window after it, which would replace roughly a dozen widget interactions per window with one
  `goto`. Not built, and the open part is whether the deep link keeps working in a *fresh* context
  once a signed-in session exists, or whether the form submit is what unlocks it.
- Pages under automation throw `__name is not defined` repeatedly, alongside United's own
  "Error serializing unrecognized object" complaints from its autocomplete. `__name` is an esbuild
  artefact, which points at something of ours compiled by `tsx` being injected into the page rather
  than at United. Searches work regardless, so it is noise rather than a blocker — but it means a
  script of ours is failing in the page, and that is worth knowing before trusting any future
  injected script.
- The flexible calendar returned 35 days for October, four of them in September. Nothing reads the
  days outside the month asked for, and clipping to the window means they are discarded rather than
  recorded. Is a sweep of consecutive months therefore repricing the same handful of days twice?
- ~~Why does a restored `storageState` come back signed out?~~ **Answered:** United issues
  `AuthCookie`, `SID` and `Session` as session cookies, which die with the browser by design. No
  storage strategy survives that. The password stays in the environment because a sign-in per server
  start is now the design rather than a workaround — cheap, because the year-long `Device` cookie
  means United asks only for a password.
- How long does a signed-in United session actually last within one running browser? The monitor
  signs in once per server start and reuses the context, so a session that expires after an hour
  would show up as sign-in work at the top of some runs and not others. Nothing measures it.

## Environment notes for agents without a host shell

Worth knowing before planning work, because it shapes what can be verified. The probe cannot run in
a Linux sandbox: `united.com` is unreachable through a proxy allowlist, Chromium is absent, and a
`node_modules` installed on macOS carries a darwin-arm64 esbuild that `tsx` refuses on Linux — so
`npm run probe` and `npm run dev` both fail there while `vitest`, `tsc` and `eslint` run fine. Probe
output does land in the repo, so an agent with file access can read the saved JSON, DOM and
screenshots even when it cannot produce them. `npm run test:db` needs Docker and has not been run
against the uncommitted changes; nothing in them touches the database layer.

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

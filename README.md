# Personal Travel Concierge

An autonomous travel agent that continuously monitors award flight availability across my preferred
airline loyalty programs, understands my travel preferences, proactively surfaces valuable redemption
opportunities, and eventually helps plan and optimize my trips.

Most award tools are search engines: you ask, they answer. This one watches on its own schedule,
remembers what I care about, and emails me when something appears that was not there before.

## Status

Phase 1, the **Award Search Agent**, runs end to end. On a schedule it expands saved preferences into
concrete searches, reads award availability directly from United and American, detects what has
changed since the last run, and emails what it found.

There is deliberately no ranking step. Business and first class saver space is rare enough that
anything newly available is worth knowing about, so change detection is the filter: a given offer is
reported when it appears or improves, then stays quiet for a cooldown period rather than being
re-sent every hour. Withdrawals are recorded for history but never emailed.

**The two airline providers do not work yet**, so the pipeline currently runs on generated sample
availability. Everything either side of them — expansion, detection, digest, delivery, scheduling —
is exercised end to end by tests and by a real run. What a live probe established about the airlines
themselves:

- United **rejects headless Chromium** at the connection level: the request is reset with an HTTP/2
  protocol error before any page loads, while the identical request from a headed browser is
  answered normally. Everything now runs headed, and the container carries a virtual display.
- United's search **cannot be reached by URL**. The constructed deep link redirects to the home
  page, so a run captures homepage JSON and no availability. Like American, it will have to be
  driven through the form.

Neither is a structural problem — the providers sit behind an interface and the rest of the system
does not know which source it is reading. See `probe` under [Setup](#setup), which is the tool for
finishing them.

Still to come: working airline providers, then an agent tab in the Sarif dashboard.

### Reading availability without an API

No airline publishes an award API, and Seats.aero's requires a paid Pro subscription. So providers
drive the airline's own site in a headless browser and read the JSON it returns, which needs no
subscription and no key.

Both airlines are searched in two phases, because a flexible-date view prices many days in one page
load but says little about each, while a single date's results cost another load and add the detail
that decides whether an award is worth having. The sweep is the monitoring loop; detail fetches are
spent only on dates that look promising.

The two differ in ways that shape their cost:

| | United | American |
| --- | --- | --- |
| Flexible view | About a month per page load | About a week per page load |
| Reaching a search | A form (a constructed URL redirects to the home page) | A form, over a server-side session |
| Bot protection | Rejects headless browsers outright | Akamai, which challenges automation |

United covers four times the dates per page load, so it is the cheaper source and is searched first.

### What a run does

Each stage is a component that stands alone and is tested on its own; the agent is the sequence.

1. **Expand.** A saved job becomes concrete queries — regions to airports, holidays to date ranges,
   clamped to the airline booking horizon.
2. **Search.** Every registered provider is asked. One failing is reported and survived, so a bot
   challenge at American never costs you United's results.
3. **Detect.** Each observation is fingerprinted by what makes it a distinct booking — route, date,
   cabin, programme — deliberately excluding price and seats, so a price move reads as a change to a
   known award rather than as a new one.
4. **Surface.** New and improved awards outside their cooldown are published as an event.
5. **Notify.** A subscriber composes one digest per run and sends it. Nothing in the search path
   knows whether email is configured.

## Built on Sarif

This project is bootstrapped from [Sarif](https://github.com/jcdentonintheflesh/sarif) (MIT), a
local-first travel intelligence dashboard, tracked as the `upstream` remote so its improvements can
be pulled in over time.

The relationship has since inverted. `server/` is the platform — it owns the data model, the
providers, the API, and the agents — and Sarif is one client of it, contributing its dashboard UI,
cash-fare comparison, and points tracking. Sarif's own Seats.aero integration is untouched but
unused, since it needs a Pro key this project does not depend on.

```
git remote -v
origin      https://github.com/jialuyou/personal_travel_concierge.git
upstream    https://github.com/jcdentonintheflesh/sarif.git
```

## Layout

| Path      | What it is                                                            |
| --------- | --------------------------------------------------------------------- |
| `app/`    | Sarif — React dashboard and Express API. Kept close to upstream.       |
| `server/` | The headless platform — TypeScript. Core services, public API, agents. |

## Setup

Requires Docker and Node (see `engines` in `package.json`).

```
cp .env.example .env      # set POSTGRES_PASSWORD; everything else is optional
npm install
npm --workspace server run playwright-install   # Chromium, for reading airline sites
npm run up                # Postgres, the server, and the Sarif dashboard
```

`BROWSER_PROVIDERS` ships blank, so the server falls back to generated sample availability and the
whole pipeline can be exercised offline. Those results are labelled `fixture` everywhere they appear
and are not real bookable space. `GET /v1/providers` reports which sources are usable and why the
rest are not.

Airline payloads are undocumented and change without notice, so parsers are guesses until a real
response says otherwise. To check one against reality:

```
npm --workspace server run probe -- united SFO PEK 2026-10-21
```

That opens a visible browser, runs the real provider, saves every JSON response, and prints what the
parser made of them. It runs the provider itself rather than a copy of its logic, so a probe that
passes means the agent's own code path works.

### Trying it

The API is the whole interface for now. With `FIXTURE_PROVIDER=on` this works with no airline access
and no credentials:

```
curl -X POST localhost:3002/v1/search-jobs -H 'content-type: application/json' \
  -d '{"name":"Tokyo business","originAirports":["SFO"],"destinationAirports":["HND","NRT"],
       "cabins":["J"],"dateWindows":[{"kind":"range","start":"2026-10-01","end":"2026-10-14"}]}'

curl localhost:3002/v1/search-jobs/<id>/preview   # what it will actually search
curl -X POST localhost:3002/v1/search-jobs/<id>/run
curl localhost:3002/v1/runs                       # what happened
curl localhost:3002/v1/runs/<runId>/digest        # the email it would send
curl localhost:3002/v1/findings                   # everything found lately
```

`run` returns as soon as the run exists rather than when it finishes, since reading an airline site
can take minutes. `digest` renders the message without sending it, which is how to review the wording
before SMTP is configured — and afterwards, how to answer "why did I get this?" without a mailbox.

## Roadmap

More award sources, in order of expected value: Aeroplan, Alaska, then Flying Blue and Virgin
Atlantic. Seats.aero can be added later as an accelerator rather than a dependency — the provider
registry means adding one is a new module, not a change to the agent.

The Award Search Agent is likewise the first of several. Planned: a Hotel Award Agent, a Fare
Monitoring Agent, a Transfer Bonus Agent, a Points Optimization Agent, and a Trip Planning Agent —
sharing one memory and preference layer.

Ranking is not on the critical path but the schema keeps room for it: `offer_changes.score` and
`min_score` exist and are unused, so scoring can arrive without a migration.

## License

MIT, inherited from Sarif. See [LICENSE](LICENSE).

# Personal Travel Concierge

An autonomous travel agent that continuously monitors award flight availability across my preferred
airline loyalty programs, understands my travel preferences, proactively surfaces valuable redemption
opportunities, and eventually helps plan and optimize my trips.

Most award tools are search engines: you ask, they answer. This one watches on its own schedule,
remembers what I care about, ranks what it finds, and emails me only when something is genuinely
worth knowing about.

## Status

Phase 1, the **Award Search Agent**, is in progress. It monitors Seats.aero award availability
against saved preferences, detects meaningful changes since the last run, scores opportunities, and
sends an email summary.

## Built on Sarif

This project is bootstrapped from [Sarif](https://github.com/jcdentonintheflesh/sarif) (MIT), a
local-first travel intelligence dashboard, which is tracked as the `upstream` remote so its
improvements can be pulled in over time.

Sarif provides the infrastructure layer: the Seats.aero integration, cash-fare comparison, points
tracking, and the dashboard UI. This project adds the agent layer on top: continuous monitoring,
change detection, opportunity ranking, and proactive notification.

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

## Roadmap

The Award Search Agent is the first of several. Planned: a Hotel Award Agent, a Fare Monitoring
Agent, a Transfer Bonus Agent, a Points Optimization Agent, and a Trip Planning Agent — sharing one
memory and preference layer.

## License

MIT, inherited from Sarif. See [LICENSE](LICENSE).

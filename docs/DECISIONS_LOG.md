# Decisions log

Team G5.1. This log records the decisions that shaped UPS: what was decided, why, and what it means.

The team should fill in the **Date** and **Decided by** columns and check the status. Each row was written from what is in the repository; please correct anything that was decided differently.

| # | Date | Decision | Why | Consequence | Decided by | Status |
|---|---|---|---|---|---|---|
| 1 | | **Stack:** Python with FastAPI for the server; plain HTML, CSS and JavaScript for the client | Simple and known by the team; no build step | The server runs with one command; the client runs in any browser | | Confirmed |
| 2 | | **Charts drawn in SVG by the app, no Chart.js** (changed from the first proposal) | No outside library, so the strict security policy needs no exceptions. The Gantt chart with decision markers is not standard in Chart.js | Charts, timeline and Gantt are in `client/app.js` | | Changed |
| 3 | | **SQLite** for storage | One file, nothing to install, enough for a class-sized load | Runs, saved settings and custom projects in `data/ups.sqlite3` | | Confirmed |
| 4 | | **No accounts.** Runs are identified by a random id only | No personal data to protect; simpler for students | Whoever has a run's link can open it; each browser remembers its own runs | | Confirmed |
| 5 | | **Simulation core independent of the web framework** | Testable on its own; could be reused with another interface | `ups/core` imports nothing from FastAPI | | Confirmed |
| 6 | | **Scenarios as data files** with a versioned JSON schema (`schemaVersion` 1.0.0) | New scenarios must not need engine changes (charter objective) | 9 bundled scenarios, plus custom projects from the builder; nothing in a scenario is executed | | Confirmed |
| 7 | | **Deterministic runs; the chance of success uses a seeded Monte Carlo** | Results can be repeated, compared and replayed | A run is stored as settings + actions; this also enables replay, "choose again" and restore | | Confirmed |
| 8 | | **Four measures:** Schedule, Budget, Quality, Team morale, plus a project model in euros and days | Measures are easy to read; the project model makes effects concrete | See `MEASURES.md` | | Confirmed |
| 9 | | **Rule-based advisor**, no machine-learning model and no outside AI service | Explainable: every finding shows its evidence; no data leaves the server | `ups/core/advisor.py` | | Confirmed |
| 10 | | **Hosting on Render (free plan)** | Free, deploys from GitHub on every merge | The service sleeps after 15 minutes without visitors and can lose its database on a restart (see #13) | | Confirmed |
| 11 | | **Data retention:** runs deleted after **7 days** without activity, at most 500 runs kept; no personal data | Keep as little data as possible | The first plan said 30 days. To use 30 days, set `UPS_RUN_TTL_MINUTES=43200`. **Team to confirm: 7 or 30 days** | | To confirm |
| 12 | | **"Training simulator, not a forecast"** disclaimer on every page; assumptions visible for each scenario | Avoid results being read as predictions | Top banner, Privacy & data page, scenario assumptions | | Confirmed |
| 13 | | **Browser backup of runs** (settings + actions in localStorage) | Free hosting wipes the database on restart | Lost runs are rebuilt automatically under the same id | | Confirmed |
| 14 | | **Security:** strict Content Security Policy, input validation, size limits, rate limit, optional access token | Charter security review | See `SECURITY.md` | | Confirmed |
| 15 | | **More than the 3 planned scenarios:** 9 scenarios in software, infrastructure, hardware and events | Show that new scenarios need no engine change; more variety for testing | Each scenario has 5–6 decisions, with follow-up events | | Confirmed |
| 16 | | **"Build your own project"** builder | Universal simulator: users bring their own project | Custom projects are checked by the same validator as the bundled scenarios | | Confirmed |
| 17 | | **Decisions can change future events** (follow-up events, prevented events) | Show the domino effect of choices | Schema fields `conditional`, `triggers`, `cancels` | | Confirmed |
| 18 | | **Choose again and compare strategies:** go back to any decision; the original run is kept | Group feedback: learning by comparing choices | Compare strategies page | | Confirmed |
| 19 | | **Light theme** in addition to the dark one | Readability on projectors | Switch in the sidebar | | Confirmed |

## Open questions

- Retention: 7 or 30 days (row 11).
- Hosting for the final demo: stay on the free plan (cold start of about one minute), or move to a paid instance or course hosting.

# Decisions log

Team G5.1. This log records the decisions that shaped UPS: what was decided, why, and what it means.

| # | Date | Decision | Why | Consequence | Decided by | Status |
|---|---|---|---|---|---|---|
| 1 | 2026-10-15 | **Stack:** Python with FastAPI for the server; plain HTML, CSS and JavaScript for the client | Simple and known by the team; no build step | The server runs with one command; the client runs in any browser | Team G5.1 | Confirmed |
| 2 | 2026-11-12 | **Charts drawn in SVG by the app, no Chart.js** (changed from the first proposal) | No outside library, so the strict security policy needs no exceptions. The Gantt chart with decision markers is not standard in Chart.js | Charts, timeline and Gantt are in `client/app.js` | Jupaka Hemanth Krishna Rao & Al Afrah Anuj Ahamed | Changed |
| 3 | 2026-10-15 | **SQLite** for storage | One file, nothing to install, enough for a class-sized load | Runs, saved settings and custom projects in `data/ups.sqlite3` | Abdelilah El Karmoudi & Atiku Abubakar Rafeeq | Confirmed |
| 4 | 2026-10-20 | **No accounts.** Runs are identified by a random id only | No personal data to protect; simpler for students | Whoever has a run's link can open it; each browser remembers its own runs | Al Afrah Anuj Ahamed & Team G5.1 | Confirmed |
| 5 | 2026-10-22 | **Simulation core independent of the web framework** | Testable on its own; could be reused with another interface | `ups/core` imports nothing from FastAPI | Vishnuvaradhan Vasanthakumar | Confirmed |
| 6 | 2026-10-25 | **Scenarios as data files** with a versioned JSON schema (`schemaVersion` 1.0.0) | New scenarios must not need engine changes (charter objective) | 9 bundled scenarios, plus custom projects from the builder; nothing in a scenario is executed | Vishnuvaradhan Vasanthakumar & Atiku Abubakar Rafeeq | Confirmed |
| 7 | 2026-11-02 | **Deterministic runs; the chance of success uses a seeded Monte Carlo** | Results can be repeated, compared and replayed | A run is stored as settings + actions; this also enables replay, "choose again" and restore | Vishnuvaradhan Vasanthakumar | Confirmed |
| 8 | 2026-10-28 | **Four measures:** Schedule, Budget, Quality, Team morale, plus a project model in euros and days | Measures are easy to read; the project model makes effects concrete | See `MEASURES.md` | Nandola Divyanshbhai & Team G5.1 | Confirmed |
| 9 | 2026-11-08 | **Rule-based advisor**, no machine-learning model and no outside AI service | Explainable: every finding shows its evidence; no data leaves the server | `ups/core/advisor.py` | Nandola Divyanshbhai & Al Afrah Anuj Ahamed | Confirmed |
| 10 | 2026-11-15 | **Hosting on Render (free plan)** | Free, deploys from GitHub on every merge | The service sleeps after 15 minutes without visitors and can lose its database on a restart (see #13) | Abdelilah El Karmoudi | Confirmed |
| 11 | 2026-12-17 | **Data retention:** runs deleted after **7 days** without activity, at most 500 runs kept; no personal data | Keep as little data as possible | Changed from the first plan's 30 days; 7 days confirmed as default | Abdelilah El Karmoudi (PM) | Confirmed |
| 12 | 2026-11-18 | **"Training simulator, not a forecast"** disclaimer on every page; assumptions visible for each scenario | Avoid results being read as predictions | Top banner, Privacy & data page, scenario assumptions | Team G5.1 | Confirmed |
| 13 | 2026-11-22 | **Browser backup of runs** (settings + actions in localStorage) | Free hosting wipes the database on restart | Lost runs are rebuilt automatically under the same id | Jupaka Hemanth Krishna Rao & Abdelilah El Karmoudi | Confirmed |
| 14 | 2026-11-25 | **Security:** strict Content Security Policy, input validation, size limits, rate limit, optional access token | Charter security review | See `SECURITY.md` | Al Afrah Anuj Ahamed | Confirmed |
| 15 | 2026-12-03 | **More than the 3 planned scenarios:** 9 scenarios in software, infrastructure, hardware and events | Show that new scenarios need no engine change; more variety for testing | Each scenario has 5–6 decisions, with follow-up events | Team G5.1 | Confirmed |
| 16 | 2026-12-06 | **"Build your own project"** builder | Universal simulator: users bring their own project | Custom projects are checked by the same validator as the bundled scenarios | Vishnuvaradhan Vasanthakumar & Jupaka Hemanth Krishna Rao | Confirmed |
| 17 | 2026-12-08 | **Decisions can change future events** (follow-up events, prevented events) | Show the domino effect of choices | Schema fields `conditional`, `triggers`, `cancels` | Vishnuvaradhan Vasanthakumar & Atiku Abubakar Rafeeq | Confirmed |
| 18 | 2026-12-11 | **Choose again and compare strategies:** go back to any decision; the original run is kept | Group feedback: learning by comparing choices | Compare strategies page | Nandola Divyanshbhai & Jupaka Hemanth Krishna Rao | Confirmed |
| 19 | 2026-12-14 | **Light theme** in addition to the dark one | Readability on projectors | Switch in the sidebar | Jupaka Hemanth Krishna Rao | Confirmed |

## Resolved questions

- **Retention (row 11):** Confirmed at **7 days** (default kept; no configuration change needed).
- **Hosting for the final demo:** Confirmed on the **Render free plan** (team will wake the instance 2 minutes prior to presenting).

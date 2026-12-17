# Technical design: architecture

UPS has three parts. Each one only talks to the part next to it.

| Part | Folder | What it does | Depends on |
|---|---|---|---|
| **Simulation core** | `ups/core/` | Loads and validates scenarios, runs the simulation, forecasts, advises | Python standard library only |
| **API** | `ups/api/` | HTTP routes, stores runs in SQLite, security headers and limits | FastAPI, the core |
| **Client** | `client/` | The web pages: plain HTML, CSS and JavaScript, charts drawn in SVG | The API (JSON over HTTP) |

Scenarios are data files in `scenarios/`, checked against `schema/scenario.schema.json`.

```mermaid
flowchart LR
  B[Browser<br/>client/app.js, builder.js] -- JSON over HTTPS --> A[FastAPI<br/>ups/api/app.py]
  A --> S[(SQLite<br/>runs, projects,<br/>custom_scenarios)]
  A --> C[Simulation core<br/>ups/core]
  F[scenarios/*.json] --> C
  SC[schema/scenario.schema.json] --> C
  B -. backup of own runs .-> L[(localStorage)]
```

## Simulation core (`ups/core/`)

The core has no web code, so it can be tested and reused on its own.

| File | Role |
|---|---|
| `scenario.py` | Reads a scenario JSON file into read-only objects (measures, milestones, events, decisions, project) |
| `validation.py` | Schema check plus meaning checks: unknown ids, dependency cycles, events that can never happen, and so on. Error messages name the exact field |
| `engine.py` | `Simulation`: one run. Advance days, fire events, wait for decisions, apply effects, keep the history, forecast, snapshot for the client |
| `project.py` | The project model: budget in euros, tasks and dependencies, team, equipment and materials, risks. The day-by-day scheduler, the baseline plan, the critical path and the chance of success (Monte Carlo) |
| `advisor.py` | Rule-based advisor: readable rules that explain what went well or badly and what to do next |
| `builder.py` | Help for "Build your own": a new draft, checks, plan preview and events generated from the risk register |

### Determinism and replay

A run has no randomness. The same scenario, settings and actions always give exactly the same result. The chance of success uses a Monte Carlo with a fixed seed, so it is repeatable too.

This is why a run is stored as only:

```
scenario id + settings + list of actions
actions = [{"type": "advance", "days": 3},
           {"type": "decision", "eventId": "...", "decisionId": "...", "optionId": "..."}, ...]
```

The full state is rebuilt by replaying the actions (`Simulation.replay`). The same idea gives three features for free:

- **Replay:** step through a finished run.
- **Choose again:** replay the actions up to an earlier decision, then let the player choose differently (`POST /api/runs/{id}/rewind`). The original run is kept.
- **Restore:** the browser keeps the actions as a backup. If the server lost the run, it is rebuilt under the same id (`POST /api/runs/restore`).

### One simulated day

```mermaid
sequenceDiagram
  participant E as Engine
  participant P as Project model
  E->>E: day + 1, apply daily drift to the measures
  E->>E: fire the events scheduled for today (and follow-ups triggered by decisions)
  E->>P: apply the event impacts (costs, delays, absences, stock, temporary staff)
  Note over E: if an event needs a decision, time stops until the player chooses
  E->>P: work_day(day, productivity from morale)
  P->>P: pay the team, people work on ready tasks, check equipment and materials
  E->>E: record today's point for the charts
```

## API (`ups/api/`)

| File | Role |
|---|---|
| `app.py` | Routes, request models (pydantic, unknown fields rejected), error format, security headers, rate limit |
| `store.py` | `RunStore`: SQLite tables `runs`, `projects` and `custom_scenarios`, an in-memory cache, deletion after a period without activity |
| `settings.py` | Settings from environment variables (`UPS_DB_PATH`, `UPS_RUN_TTL_MINUTES`, `UPS_MAX_RUNS`, `UPS_RATE_LIMIT_PER_MINUTE`, `UPS_ACCESS_TOKEN`, ...) |
| `main.py` | Starts the app |

### Endpoints

| Method and path | Purpose |
|---|---|
| `GET /api/health`, `GET /api/meta` | Health check; disclaimer and data-retention rules |
| `GET /api/scenarios`, `GET /api/scenarios/{id}` | Scenario list and details (without the events, so there are no spoilers) |
| `GET /api/scenarios/{id}/source` | The scenario JSON (download, "use as template") |
| `POST/PUT/DELETE /api/custom-scenarios[/{id}]` | Projects made with the builder |
| `/api/scenario-tools/new-draft, check, plan, generate-events` | Builder help |
| `GET/POST/DELETE /api/projects[/{id}]` | Saved settings |
| `POST /api/runs` | Start a run |
| `GET /api/runs/{id}` | Current state |
| `POST /api/runs/{id}/advance` | Move time (`days` or `untilNextEvent`) |
| `POST /api/runs/{id}/decisions` | Submit the waiting decision |
| `GET /api/runs/{id}/decisions/preview` | Forecast after each option (compare strategies) |
| `GET /api/runs/{id}/history`, `/summary`, `/advice`, `/replay` | Log, final summary, advisor, replay frames |
| `POST /api/runs/{id}/rewind` | Copy of the run, back at an earlier decision |
| `GET /api/runs/compare?ids=` | Choices and outcome of several runs |
| `POST /api/runs/restore` | Rebuild a lost run from the browser's backup |
| `POST /api/runs/{id}/reset`, `DELETE /api/runs/{id}` | Reset or delete a run |

Errors are always `{"error": {"code", "message", "details"}}` with a fitting HTTP status. For example, `decision_pending` (409) is returned when time is moved while a decision is waiting, and `no_decision_pending` (409) when a decision is submitted twice.

### Security (see also `SECURITY.md`)

- **Strict Content Security Policy:** scripts and styles are loaded only from the app itself. There are no inline scripts and no outside libraries. All text is inserted as text, never as HTML.
- **Limits:** every input is validated and request bodies have a size limit. There is a rate limit per client, and an optional access token.
- **Scenarios are data only:** nothing in a scenario is ever executed.
- **Run ids:** a run id is a random 32-character code that works like a password. There is no endpoint that lists all runs.

## Client (`client/`)

| File | Role |
|---|---|
| `index.html` | Page shell: sidebar, content, footer |
| `theme.js` | Applies the saved light or dark theme before the page is drawn |
| `app.js` | Routing (`#/run/{id}/tasks`, ...), pages, charts (SVG), Gantt, decisions, compare, backups |
| `builder.js` | "Build your own" in 7 steps |
| `style.css` | Dark and light themes, print layout for the PDF report |

The client is a single page with hash routing, so every page has its own address and the browser's back button works. Charts, the timeline and the Gantt chart are drawn in SVG by `app.js`, without a chart library (see `DECISIONS_LOG.md`).

## Hosting

`render.yaml` deploys the app on Render's free plan with `uvicorn ups.api.main:app`. A push to `main` deploys automatically. Known limits of the free plan are listed in `DEMO_SUMMARY.md`.

## Tests

The `tests/` folder holds 206 tests (`pytest`):

- core rules, the project model and validation;
- every bundled scenario played through every path;
- branching decisions, replay, choose again and restore;
- the API.

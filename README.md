# Universal Project Simulator (UPS)

ECE Team G5.1

UPS is a training simulator for project management. You pick a project scenario (or create your own project from one), move time forward, face events, and make decisions. Four measures change as you go: **Schedule, Budget, Quality and Team morale**. Behind them sits a real project model: a budget in euros, tasks with dependencies, a team, equipment and materials, and a risk register. At the end you get a final evaluation and an advisor that explains why the project succeeded or failed.

> It is a training simulator, not a forecast. The numbers are simplified examples, not real data.

## Quick start

You need Python 3.11 or newer.

```bash
# 1. Create and activate a virtual environment (once)
python -m venv .venv
.venv\Scripts\activate            # Windows
source .venv/bin/activate         # Mac / Linux

# 2. Install the packages (once)
pip install -r requirements.txt

# 3. Run the tests (should say "206 passed")
pytest

# 4. Start the app
uvicorn ups.api.main:app --reload
```

Then open **http://127.0.0.1:8000** in your browser. Press `Ctrl+C` in the terminal to stop.

Each time you come back, you only need to activate the environment and run step 4.

## How to use it

1. Open **Scenarios** and click **Play**, or **Adjust settings** to set your own budget, deadline, quality target, team size and complexity.
2. Click **Next event** (or **+1 day**, **+7 days**).
3. When a decision appears, each option shows its forecast and chance of success. Select one, then click **Confirm this choice**.
4. Follow the project in the sidebar: Tasks (Gantt chart), Team, Budget, Risks, Timeline, Log, Compare strategies, Advisor.
5. At the end, the report says whether the project was on time, within budget and at the quality target, and which risks happened. Download it as a PDF.
6. **↶ Choose again** on any past decision tries another strategy; the original run is kept.

The full guide is [docs/USER_GUIDE.md](docs/USER_GUIDE.md).

## How it works

The code has three layers. Think of a restaurant:

| Layer | Restaurant | Folder | Job |
|---|---|---|---|
| Rules engine | The kitchen | `ups/core/` | Holds all the rules and works out every result. No web code in it. |
| Server (API) | The waiter | `ups/api/` | Carries requests between the screen and the engine. No rules in it. |
| Screen | The dining room | `client/` | The web page players see and click. |

Scenarios are the recipes: plain text files in `scenarios/`.

**The most important rule:** `ups/core` must never import from `ups/api` or any web framework. A test checks this.

## What it can do

| Capability | Where |
|---|---|
| Project creation: name, budget, deadline, quality target, team size, complexity; save projects | Setup screen, `ups/core/project.py` (`ProjectSettings`) |
| Task management: tasks, owners, dependencies, progress, critical path | Tasks tab, `ups/core/project.py` |
| Budget: euro budget, daily salaries, unplanned costs, budget cuts, planned vs actual, overruns | Budget & KPIs tab |
| Resources: team, absences, temporary staff, overloaded people, equipment and material shortages | Team & resources tab |
| Risks: register with likelihood x impact, mitigation, which risks materialised | Risks tab |
| Performance: progress vs plan, earned value, SPI, CPI, productivity, utilisation | Budget & KPIs tab |
| Decisions: options with trade-offs, and a forecast for each option before you choose | Decision panel |
| Branching: a choice can trigger a follow-up event later, or prevent a later problem | Scenario files (`triggers`, `cancels`, `conditional`), builder |
| Domino effects: every event and decision shows which tasks moved, the new finish day, cost and quality | Play page and Log |
| Gantt chart: plan vs forecast bars, dependencies, critical path, today, deadline and your decision days | Tasks page |
| PDF report and a privacy page for students | Report page (Download PDF), Privacy & data page |
| Go back to an earlier decision and choose again (the original run is kept) | Play, Log and Timeline pages: ↶ Choose again |
| Compare strategies: every option's forecast and chance of success before you choose, and your runs side by side | Decision panel, Compare strategies page |
| Explained tables: tasks, equipment and materials, and a detailed day-by-day timeline | Tasks, Team and Timeline pages |
| Runs survive a server wipe on free hosting: the browser keeps a backup and restores it | `POST /api/runs/restore` |
| Unexpected events: supplier delays, failures, absences, budget cuts, regulation | Scenario files |
| Forecasts: finish day, final cost, quality, and chance of success | Forecast card, `Simulation.forecast()` |
| Final evaluation and "what could have been done better" | Final report |
| Advisor: strengths, weaknesses, recommendations, predictions, decision review | Advisor tab, `ups/core/advisor.py` |

### How the project model works (in plain words)

- Every day, each person works on one of their ready tasks. A task is ready when the tasks it depends on are done. If someone is busy or away, a free colleague in the same role picks the task up, and idle colleagues pair up on started work.
- Everyone on the team is paid every day until the last task is done, so **delays also cost money**.
- Events and decisions have real **impacts**: extra cost, extra work days on a task (or fewer), someone away, temporary staff, more or less equipment, a budget cut.
- **Morale matters**: when the morale measure falls below 60, the team works more slowly.
- Too little equipment slows a task down; missing material stops it from starting.
- The **plan** is the same project with no events. Comparing today with the plan gives SPI and CPI.
- The **chance of success** replays the rest of the project 400 times with the risks that have not happened yet. It is seeded, so the same situation always gives the same number.
- The **advisor** is rule-based: fixed, readable rules, no AI model and no internet. Each finding says what it is based on.

## Technology

- **Language:** Python (rules and server). JavaScript, HTML and CSS (the web page).
- **Charts:** drawn in SVG by the app itself, no chart library (see the decisions log).
- **Server:** FastAPI, started with uvicorn.
- **Database:** SQLite (built into Python, nothing to install). The file is `data/ups.sqlite3`. A run is stored as its settings and the list of actions taken; because the engine is deterministic, replaying them rebuilds the run exactly.
- **Scenarios:** JSON files.
- **Tests:** pytest.

## What is in each folder

```
ups/core/
  engine.py        The simulation: time, events, decisions, measures, forecasts, history, replay
  project.py       The project model: tasks, team, budget, resources, risks, success probability
  advisor.py       The rule-based advisor (recommendations and explanations)
  builder.py       Tools for user-made scenarios: check, plan preview, event generator
  scenario.py      Loads and reads scenario files
  validation.py    Checks scenario files and reports every problem
  errors.py        The error types the core can raise
ups/api/
  app.py           The web requests the server understands
  store.py         Saves runs and projects in SQLite and expires old runs
  settings.py      Settings read from environment variables
  main.py          Entry point used by uvicorn
client/
  index.html       The page
  app.js           Dashboard, decisions, run log, summary, replay
  style.css        Appearance
scenarios/         One JSON file per scenario
schema/            The rulebook scenario files must follow
tests/             Automated tests
docs/              Extra guides (see the list below)
```

## Scenarios

There are nine ready-made scenarios, each one a plain JSON file, covering software, hardware, infrastructure and event projects. Users can also bring their own (see below).

| Scenario | Type | File | Length | Budget |
|---|---|---|---|---|
| Website redesign | Software | `scenarios/website-redesign.json` | 28 days | EUR 80,000 |
| Customer data migration | Software | `scenarios/data-migration.json` | 24 days | EUR 76,000 |
| Mobile app release | Software | `scenarios/mobile-app-release.json` | 21 days | EUR 84,000 |
| Smart EV battery module | Hardware manufacturing | `scenarios/ev-battery-module.json` | 30 days | EUR 115,000 |
| New university laboratory | Campus infrastructure | `scenarios/campus-lab-build.json` | 35 days | EUR 150,000 |
| Mobile banking app | Software | `scenarios/mobile-banking-app.json` | 30 days | EUR 116,000 |
| Wearable heart monitor | Hardware (medical) | `scenarios/wearable-heart-monitor.json` | 32 days | EUR 102,000 |
| Solar panels on the sports hall | Campus infrastructure | `scenarios/campus-solar-install.json` | 28 days | EUR 97,000 |
| Student tech conference | Event | `scenarios/student-tech-conference.json` | 26 days | EUR 68,000 |

### Bring your own project

On the first screen, **Create your own project** opens the scenario builder:

1. **Basics:** name, type, deadline, budget, currency, quality target, assumptions, milestones.
2. **Team:** people, roles and daily cost.
3. **Tasks:** effort, owner and which tasks each one depends on.
4. **Equipment and materials** (optional), linked to the tasks that need them.
5. **Risks:** likelihood, impact and how to reduce each one.
6. **Events and decisions:** write your own, or click **Generate events from my risks** and UPS creates realistic surprises (with three options each) aimed at the tasks running on that day of your plan. Everything generated can be edited.
7. **Check and save:** shows when the plan would finish and what it would cost if nothing went wrong, warns if the deadline or budget is unrealistic, and lists any mistakes in plain words.

Saved projects are stored in the database and appear next to the ready-made ones with a **custom** badge (Edit, Delete, Download JSON). Any scenario can be used as a template, and a JSON file can be imported.

### Add a new one (no code changes)

1. Copy a file in `scenarios/` and rename it.
2. Edit the id, title, assumptions, events and decisions.
3. Run `pytest`. If something is wrong, the error names the exact problem.
4. Restart the server. The scenario appears in the list.

Rules: exactly four measures; every decision has 2 to 5 options; every option has a different effect. The `project` block (budget, team, tasks, resources, risks) and event `impacts` are optional. Details are in [docs/SCENARIO_AUTHORING.md](docs/SCENARIO_AUTHORING.md).

## The API

Open **http://127.0.0.1:8000/api/docs** while the app is running to try these in the browser.

| Request | What it does |
|---|---|
| `GET /api/scenarios` | List scenarios (`custom: true` for user-made ones) |
| `GET /api/scenarios/{id}/source` | Full scenario JSON, for templates and export |
| `POST /api/custom-scenarios` | Save a user-made scenario |
| `PUT /api/custom-scenarios/{id}` | Update a user-made scenario |
| `DELETE /api/custom-scenarios/{id}` | Delete a user-made scenario |
| `POST /api/scenario-tools/check` | Check a draft scenario for problems |
| `POST /api/scenario-tools/plan` | Planned finish day and cost of a draft |
| `POST /api/scenario-tools/generate-events` | Generate events and decisions from a draft's risks |
| `GET /api/projects` | List saved projects |
| `POST /api/projects` | Save a project (scenario + settings) |
| `DELETE /api/projects/{id}` | Delete a saved project |
| `POST /api/runs` | Start a run from `scenarioId` (+ optional `settings`) or from `projectId` |
| `GET /api/runs?ids=a,b` | Short summaries of runs you already know the ids of |
| `GET /api/runs/{id}` | Get the current state, including the project view |
| `POST /api/runs/{id}/advance` | Move time forward |
| `GET /api/runs/{id}/decisions/preview` | Forecast after each option of the waiting decision |
| `POST /api/runs/{id}/decisions` | Submit a decision |
| `GET /api/runs/{id}/advice` | The advisor's analysis |
| `GET /api/runs/{id}/history` | The run log |
| `GET /api/runs/{id}/summary` | The final health summary |
| `GET /api/runs/{id}/replay` | Replay frames |
| `POST /api/runs/{id}/reset` | Start the run over |
| `DELETE /api/runs/{id}` | Delete a run |

## Settings (optional)

| Variable | Default | Meaning |
|---|---|---|
| `UPS_DB_PATH` | `data/ups.sqlite3` | The SQLite database file |
| `UPS_RUN_TTL_MINUTES` | 10080 (7 days) | Delete a run after this long without activity |
| `UPS_MAX_RUNS` | 500 | Most runs kept; the least recently used are deleted first |
| `UPS_RATE_LIMIT_PER_MINUTE` | 120 | Requests per client address; 0 turns it off |
| `UPS_ACCESS_TOKEN` | not set | If set, requests need an `X-Access-Token` header |
| `UPS_CORS_ORIGINS` | empty | Comma-separated browser origins allowed to call the API from another site (empty = same site only) |
| `UPS_SCENARIOS_DIR` | `scenarios/` | Folder to load scenario files from |
| `UPS_LOG_LEVEL` | INFO | Request and error log detail |
| `UPS_HOST` / `UPS_PORT` | 127.0.0.1 / 8000 | Used by `python -m ups.api.main` |

### Hosting

Run one process only (live runs are cached in its memory): `python -m ups.api.main`, or build the `Dockerfile`. Keep the `data/` folder on a persistent disk or volume, or runs are lost when the host restarts. Set `UPS_HOST=0.0.0.0` and `UPS_ACCESS_TOKEN` before exposing it. Requests are logged as method, path, status and time; tokens are never logged.

## Limits

- Effects are simplified training models, not statistics.
- Built for a single server process (live runs are cached in that process).
- No user accounts. The browser remembers which runs are yours; anyone with a run's id can open it.
- Changing a scenario file can make older saved runs of it impossible to restore; the app says so instead of crashing.

## More guides

- [User guide](docs/USER_GUIDE.md)
- [Technical design: architecture](docs/ARCHITECTURE.md)
- [Measures: units, baselines and formulas](docs/MEASURES.md)
- [Simulation assumptions](docs/ASSUMPTIONS.md)
- [Decisions log](docs/DECISIONS_LOG.md)
- [Demonstration summary](docs/DEMO_SUMMARY.md)
- [Scenario authoring](docs/SCENARIO_AUTHORING.md)
- [Security review](docs/SECURITY.md)
- [Data retention](docs/DATA_RETENTION.md)
- [Demo script](docs/DEMO.md)
- [User walkthrough kit](docs/WALKTHROUGH.md)
- [How the team works with branches and pull requests](CONTRIBUTING.md)

## Project status

Built: simulation core, project model (tasks, budget, team, resources, risks), forecasts and success probability, strategy comparison, rule-based advisor, custom and saved projects, SQLite storage, API, dashboard, run log, final evaluation, replay and reset, nine scenarios (software, hardware, infrastructure and events), a scenario builder so users can bring their own projects, an event generator, validation and security checks, branching decisions, a Gantt chart with domino effects, a PDF report, a privacy page, choose again and compare strategies, a light theme, and 206 automated tests.

Still to do: rehearse the demo, test with outside users (see docs/WALKTHROUGH.md), confirm the data-retention period and the final hosting (see docs/DECISIONS_LOG.md).

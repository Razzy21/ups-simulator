# Demonstration summary

**Universal Project Simulator (UPS), Team G5.1**

- Live link: https://ups-simulator.onrender.com
- Repository: https://github.com/razzy21/ups-simulator

## What UPS is

UPS is a web-based training simulator for project management. A player:

1. runs a project day by day;
2. faces events such as a late supplier, a sick team member or a failed inspection;
3. makes decisions with real trade-offs;
4. sees the effect on schedule, budget, quality and team morale.

Underneath sits a project model in euros and days: tasks with dependencies, a team, equipment, materials and a risk register. At the end, a final evaluation and a rule-based advisor explain why the project succeeded or failed.

## Outcomes against the charter objectives

| # | Charter objective | Result | Evidence |
|---|---|---|---|
| 1 | Three scenarios run and reset | **Met, exceeded:** 9 scenarios, each can be reset, replayed and played again | Scenarios page; `tests/test_bundled_scenarios.py` plays every decision path of every scenario |
| 2 | Decisions with different effects | **Met:** 5–6 decisions per scenario, each with 3 options that change measures, costs, work days, staff or stock. Some choices trigger or prevent later events | Decision panel with forecast per option; `tests/test_branching.py` |
| 3 | Measures update live and in the summary | **Met:** the four measures, forecast and chance of success update after every day, event and decision; the final summary and report show start → end values | Play page, run bar, Report |
| 4 | Run history explains outcomes | **Met:** the log, the day-by-day timeline and the domino effect of each event and decision; the advisor names the causes of delay and cost | Log, Timeline, Advisor pages |
| 5 | New scenarios load without engine changes | **Met:** scenarios are JSON data checked against a versioned schema; scenarios were added later as data files only, with no engine change; users build their own in the app | `schema/`, `scenarios/`, Build your own |

## Delivered beyond the plan

- **Project model:**
  - budget in euros, salaries per day;
  - tasks and dependencies, critical path;
  - equipment and materials;
  - risk register;
  - earned value (SPI, CPI).
- **Analysis tools:**
  - forecast of finish day, cost and quality;
  - chance of success (Monte Carlo);
  - the domino effect of each event and decision.
- **Pages:**
  - a Gantt chart with each task's owner and your decisions;
  - a day-by-day timeline;
  - a final report you can download as a PDF.
- **Choices:**
  - **Compare strategies:** the forecast of every option before choosing, and runs side by side.
  - **Choose again:** go back to any earlier decision while keeping the original run.
- **Bring your own project:** a 7-step builder that can generate events from the user's risks, with import and export as JSON.
- **Rule-based advisor:** recommendations and a review of each decision, with the evidence for each finding.
- **Privacy & data page**, a light theme for projectors, and a layout that works on phones.
- **206 automated tests.**

## Known limitations

- **Free hosting:**
  - the server sleeps after 15 minutes without visitors, so the first page takes about a minute;
  - a restart can wipe the database. Runs come back automatically from the browser's backup, but custom projects and saved settings do not; download them as JSON to keep them.
- **No accounts:** runs belong to a browser, not a person. Custom projects are visible to, and editable by, everyone on the same server.
- **Simplified model:** whole working days, morale as the only driver of productivity, events on fixed days. See `ASSUMPTIONS.md`. Results compare strategies; they do not predict real projects.
- **One player per run:** no team play or teacher view.
- **English only.**
- **Data retention** is 7 days in the app; the first plan said 30 (see `DECISIONS_LOG.md`).

## Recommendations for follow-on work

1. **Hosting:** move to a paid instance or course hosting with a persistent disk, so there is no cold start and no data loss.
2. **Teacher view:** a class code, so a teacher can see the results of every student on one scenario.
3. **Accounts (optional):** only if runs must follow a student across devices. This would need a privacy review.
4. **Richer model:** overtime and fatigue, skills per person, random events (with a seed) in addition to the scripted ones.
5. **Scenario library:** a reviewed set of community scenarios, with ratings and difficulty levels.
6. **Accessibility audit** with a screen reader, and translations (French first).

## User testing

Fill in from the walkthrough sessions (`WALKTHROUGH.md`):

| Person | Finished without help? | Main difficulty | Fix made |
|---|---|---|---|
| | | | |
| | | | |
| | | | |

Target from the plan: 3 of 4 test users finish without help.

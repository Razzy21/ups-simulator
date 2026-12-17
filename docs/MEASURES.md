# Measures: units, baselines and formulas

Every number in UPS is calculated by the rules below, from `ups/core/engine.py` and `ups/core/project.py`. The numbers are simplified teaching values, not real data.

## 1. The four live measures

Every bundled scenario uses the same four measures. A scenario file can change them (see `SCENARIO_AUTHORING.md`).

| Measure | Unit | Range | Start | Daily drift | Higher is better |
|---|---|---|---|---|---|
| Schedule | points | 0–100 | 80 | −0.3 per day | yes |
| Budget | points | 0–100 | 80 | −0.2 per day | yes |
| Quality | points | 0–100 | 70 | 0 | yes |
| Team morale | points | 0–100 | 75 | −0.15 per day | yes |

**Changes.** Each day the drift is added. Events and decisions add their own effects, for example `quality −6`. A value is always kept inside its range, and the log shows when a limit cut an effect short ("modeled −6, limit reached").

**Health of a measure.** Health is a number from 0 to 1:

```
health = (value − min) / (max − min)        (1 − that, if lower is better)
```

| Health | Level |
|---|---|
| at least 0.60 | ok |
| 0.35 to 0.60 | warning |
| below 0.35 | critical (also listed as a bottleneck) |

**Overall health score (0–100)** is the average health of the four measures × 100. It is rated *Healthy* from 75, *At risk* from 50, and *Critical* below 50.

## 2. The project model (euros and days)

The four measures show the mood of the project. The project model underneath holds the hard numbers.

### Baseline (the plan)

The baseline is the same project worked with no events and steady morale. It gives the planned finish day, the planned cost, the planned start and finish of every task, and the planned progress for each day.

### Work

- Each task needs a number of person-days of effort (`effortDays`), multiplied by the **complexity**: low ×0.8, medium ×1.0, high ×1.25.
- A task can start when every task it depends on is done. Work already started carries on even if an earlier task is reopened for rework.
- Each day, every available person works one day on a ready task of theirs, at the team's **productivity**. A free colleague with the same role, or a Generalist, can take a waiting task. Further free colleagues can pair on a started task: the 2nd person adds 70% of a day and the 3rd adds 50%.
- **Productivity** depends on morale health:

| Morale health | Productivity |
|---|---|
| below 0.6 | 0.7 + 0.5 × health (0.7 at zero morale) |
| 0.6 to 0.85 | 1.0 |
| above 0.85 | up to 1.1 at full morale |

### Equipment and materials

- **Equipment** is reused. If a task needs *q* units and only *f* are free today, it runs at speed *f / q*. With none free, it waits.
- **Material** is used up. The quantity is taken from the stock when the task starts. If there is not enough, the task cannot start, and it counts as a shortage day for that resource.

### Money

```
spent = labour + unplanned costs
labour = sum over days of the daily cost of everyone on the payroll (also paid when away)
```

- Event and decision costs are multiplied by the complexity and recorded in the ledger.
- A budget change (for example "Finance cuts the budget") changes the budget, not what has been spent.
- Temporary staff are paid only for the days they are hired.

### Impacts of events and decisions

| Impact | Effect |
|---|---|
| `cost` | Unplanned cost (negative = saving) × complexity |
| `budgetChange` | The budget goes up or down |
| `delays` | A task needs more (or fewer) work days × complexity; a finished task is reopened for rework |
| `absences` | A person is away for N days; a decision's absence starts the next day |
| `resources` | Stock of an equipment item or a material goes up or down |
| `addStaff` | A temporary person joins for N days |

### Key performance indicators

| Indicator | Formula |
|---|---|
| Progress | work done ÷ total work |
| Planned progress | from the baseline, for today |
| Earned value (EV) | budget × progress |
| Planned value (PV) | budget × planned progress |
| Actual cost (AC) | spent so far |
| Schedule performance index | SPI = EV ÷ PV (below 1 = behind) |
| Cost performance index | CPI = EV ÷ AC (below 1 = over cost) |
| Utilisation | days worked ÷ days available, per person and for the team |

The **critical path** is the longest chain of remaining work through the dependencies. A delay on it delays the finish.

## 3. Forecast and domino effect

**Forecast.** The project is worked forward from today with no further events, with morale continuing its drift. This gives:

- the finish day;
- the final cost;
- the expected start and finish of every task;
- the quality at the end (today's value plus the drift to the finish day).

**Domino effect.** For each event or decision, the forecast is taken just before and just after it. The difference is shown as:

- the tasks that moved, and by how many days;
- the change in the finish day;
- the change in the final cost;
- the change in quality at the end.

## 4. Chance of success

A project **succeeds** when it finishes by the deadline, within budget, and with quality at or above the target.

The chance is a Monte Carlo of 400 trials, seeded so it is repeatable. Each trial starts from the forecast. Then:

- **Risks:** every risk not yet happened occurs with probability likelihood × 0.12, where likelihood is 1–5. If it occurs, it adds:
  - impact × 1.5 × complexity days to the finish;
  - impact × 1.2% of the budget to the cost;
  - impact × 1.2 points lost in quality.
- **Uncertainty:**
  - the finish day varies by ±(0.5 + 0.06 × remaining days), as one standard deviation;
  - the cost varies by ±2%;
  - quality varies by ±2 points.

The result is the share of trials that meet each target and all three at once. When the run is finished, the chance becomes simply 100% or 0% for each target.

## 5. Final evaluation and advisor

The final report answers four questions from the final numbers:

1. Did it finish on time?
2. Did it stay within budget?
3. Was the quality target reached?
4. Which risks happened?

The **advisor** (`ups/core/advisor.py`) applies fixed rules: critical measures, SPI and CPI, forecast, critical path, overloaded or absent people, shortages and risks. Every finding points at the evidence it came from.

To review past decisions, each option gets a score:

```
option score = the measure points it gave
               − 1 point for each 1% of the original budget it cost (including temporary staff)
               + 1 point for each 1% added to the budget
               − 1.5 points for each work day of delay   (a speed-up earns points)
               + 0.75 points for each day of temporary help
               − 1 point for each day someone is away
```

The advisor flags a decision when another option scored at least 2 points higher.

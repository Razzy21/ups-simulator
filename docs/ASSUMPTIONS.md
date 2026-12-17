# Simulation assumptions

UPS is a **training simulator, not a forecast**. It shows how decisions trade schedule, money, quality and morale against each other, using simplified rules. This page lists what the model assumes and what it leaves out, so results can be read correctly.

Each scenario also lists its own assumptions on its setup page and under **Scenario assumptions** on the Timeline page.

## Time

- Time moves in whole **working days**. There are no weekends, holidays or hours.
- Events happen at the **start** of a day, before work. A decision is taken after that day's work, so staff changes from a decision start the **next** day.
- When a decision is needed, time stops until the player chooses.
- A project run lasts at least the scenario's length, and goes on past the deadline until every task is done. It is stopped after twice the planned length at most (and never after more than 730 days).

## Work and people

- Effort is measured in **person-days**. One person does at most one day of work per day, multiplied by the team's productivity.
- Productivity depends only on **morale**. It is normal at medium morale, slower when morale is low (down to 70%), and slightly faster when it is high (up to 110%).
- A person works on their own tasks first. A free colleague with the same role, or a Generalist, can take over a waiting task. Extra people on the same task help less: the 2nd adds 70% of a day and the 3rd adds 50%.
- People are paid their daily cost every day they are on the payroll, including days away. Temporary staff are paid only for the days they are hired.
- Changing the **team size** in the settings:
  - **smaller team:** the tasks of the people removed go to the least busy person with the same role;
  - **larger team:** Generalists at the team's average daily cost are added.
- **Complexity** multiplies the work, unplanned costs and delays: low ×0.8, medium ×1.0, high ×1.25.

## Equipment and materials

- **Equipment** (cranes, test rigs, devices) is reused. If two tasks need it on the same day, the second one is slowed in proportion to what is free.
- **Material** (beams, parts, components) is used up when a task starts. If the stock is too low, the task cannot start until a delivery arrives.
- There is no storage cost, no transport and no partial delivery.

## Money

- Cost = salaries + unplanned costs from events and decisions. Material is assumed to be already bought, inside the budget.
- A budget cut or increase changes the budget, not what has been spent.
- There is no inflation, interest, currency risk or payment schedule. All amounts are in euros.

## Measures

- Schedule, Budget, Quality and Team morale are **scores from 0 to 100**, not percentages of anything real. They drift slowly each day: schedule, budget and morale go down a little; quality stays the same.
- The score effects of events and decisions are set by the scenario author. They show the direction and the rough size of a trade-off, not a measured value.

## Events, decisions and risks

- Events happen on fixed days, so every player of a scenario meets the same situations. This keeps runs comparable and repeatable.
- Some events are **follow-ups**. They only happen because of an earlier choice, and some choices prevent a later event.
- Every decision offers several valid options. None is free: each one trades one goal against another.
- Risks in the register are used for the chance of success. A risk that has not happened yet may still happen in the simulated futures, with a likelihood and impact from 1 to 5.

## Forecasts and chance of success

- The **forecast** assumes nothing else goes wrong from today.
- The **chance of success** adds the open risks and a little uncertainty, simulated 400 times with a fixed seed. It is a teaching indicator of how fragile the plan is, not a statistical prediction.

## What the model does not include

- **People:** individual skills, learning, fatigue from overtime, and conflicts between people beyond what events describe.
- **Scope:** changes to the scope other than through events; partial delivery; phased releases.
- **Outside the team:** suppliers, customers or regulators that react on their own. They appear only through the scripted events.
- **Organisation:** several projects sharing the same people.
- **Real data:** all names, costs and durations are invented examples.

## Results should be read as

- **Valid:** comparing strategies inside the same scenario, and seeing which way a trade-off goes and roughly how large it is.
- **Not valid:** predicting the cost or duration of a real project.

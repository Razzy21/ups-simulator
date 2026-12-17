# User guide

UPS lets you run a project before it runs you. You pick a project, move time forward, face surprises, make decisions, and see how they change the schedule, the budget, the quality and the team.

> UPS is a training simulator, not a forecast. The numbers are simplified examples.

Live version: https://ups-simulator.onrender.com. On the free hosting, the first visit after a quiet period can take about a minute while the server wakes up.

## 1. Start a project

1. Click **Scenarios** in the sidebar. Each card shows the project type, the length, the budget and the team size.
2. Choose how to start:
   - **Play** starts with the scenario's own settings.
   - **Adjust settings** lets you change the name, budget, deadline, quality target, team size and complexity. **Save project and start** keeps these settings under *My runs → Saved settings*.
   - **More** lets you use the scenario as a template for your own project, or download it as a JSON file.

## 2. Play

At the top of every run page you see:

- the project name;
- the **day counter**, with the deadline (it turns red after the deadline);
- the **chance of success**: how likely the project is to finish on time, within budget and at the quality target;
- the time buttons: **Next event ▸** runs until something happens, while **+1 day** and **+7 days** move a fixed number of days. **Reset** starts the run again.

The **Play** page shows what to do next, the forecast, the four measures, and the decisions you have made so far.

### Making a decision

When an event needs a decision, time stops and the decision appears, with the day in bold.

1. Read the event and the question.
2. Each option shows its **forecast**: finish day, final cost, quality and chance of success. Tags mark the option with the best chance, the fastest and the cheapest. The table under the options compares them side by side.
3. Click an option to select it, then click **✔ Confirm this choice**.

After the decision, the **domino effect** shows what it changed: the tasks that moved, the new finish day, the cost and the quality. Some choices cause a **follow-up event** later, and some prevent a later problem.

### Going back

Every past decision has a **↶ Choose again** button (on the Play, Log, Timeline and Compare pages). It starts a copy of the run from that day, with that decision waiting again. Your original run is kept.

## 3. The run pages (sidebar)

| Page | What it shows |
|---|---|
| **Play** | Next step, the decision, the forecast, the four measures, your decisions so far |
| **Tasks** | **Gantt chart**: plan (dashed boxes), real and expected bars, dependencies, critical path (amber), today, deadline, and your numbered decisions (⚡). Each row shows who is responsible. Below it, the **tasks table**: progress, status, dependencies, planned and real finish, days late. Open *How to read this table* for help |
| **Team** | Each person: daily cost, status (available, overloaded, away), utilisation. **Equipment and materials**: the starting stock, what is left, which tasks need it, and whether anything is short |
| **Budget** | Budget, spent, remaining, planned against actual spending, SPI and CPI, the ledger of unplanned costs |
| **Risks** | The risk register: likelihood, impact, mitigation, and whether each risk happened |
| **Timeline** | Milestones, today, deadline and decisions on one line; the measures over time; then **Day by day**, everything that happened in order with how each event or decision moved the measures |
| **Log** | The full story of the run, with the domino effect of each event and decision; **Replay the run** |
| **Compare strategies** | All your runs of the same scenario side by side: the option chosen at each decision, finish day, cost, quality, health and result |
| **Advisor** | What is going well or badly, what to do next, and a review of your decisions |
| **Report** | Shown when the project is finished; see below |

## 4. The final report

When the last task is done, the report answers:

- **Did the project finish on time?**
- **Did it stay within budget?**
- **Was the quality target reached?**
- **Which risks happened?**

It also gives the overall score and why it turned out this way.

- **⬇ Download PDF report** opens the print window. Choose *Save as PDF*. The PDF also contains the advisor's review and the day-by-day log.
- **Replay** plays the run step by step.
- **Reset and play again** starts the same run over.

## 5. Bring your own project

Click **Build your own** (or **+ New project**) and follow the 7 steps:

1. **Basics:** name, description, type, length, budget, quality target.
2. **Team:** people, roles and daily costs.
3. **Tasks:** effort in days, owner, dependencies.
4. **Equipment & materials:** what tasks need, and how much is in stock.
5. **Risks:** likelihood and impact from 1 to 5.
6. **Events & decisions:** what happens on which day, and the options with their effects. You can generate events from your risks. An option can lead to a follow-up event, or prevent a later one.
7. **Check & save:** shows the planned finish day, cost and critical path, and lists any problem with where to fix it. Then save, or save and play.

Your project then appears on the Scenarios page. **Import a JSON file** on the home page loads a project file, and **Download JSON** saves one.

## 6. My runs, data and display

- **My runs** lists the runs started in this browser: continue, view the report, or delete.
- **Privacy & data** explains what is stored. In short: no accounts and no personal data, and runs are deleted after a period without activity.
- If the server lost a run (free hosting restarts), the browser restores it automatically from its own backup.
- **☀ Light mode / ☾ Dark mode** at the bottom of the sidebar switches the colours. Light is better on projectors.

## 7. Quick tips

- Use **Next event** to move fast. Use **+1 day** to watch a problem unfold.
- Watch the **critical path** in amber: a day lost there is a day lost for the whole project.
- Low morale slows everyone down. Options that protect the team often pay off later.
- Not sure what to do? Use **Compare strategies**: try another choice with **↶ Choose again** and compare the outcomes.

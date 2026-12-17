# Demo script (about 10 minutes)

Rehearse twice before presenting.

## Before you start

- Open the live link a few minutes early. The free server sleeps after 15 minutes without visitors and needs about a minute to wake up.
- On a projector, switch to **☀ Light mode** at the bottom of the sidebar.
- Keep a second tab ready with a different scenario, in case someone asks about extensibility.

## Script

1. **Home (30 s).**
   - Point out the "Training simulator, not a forecast" banner.
   - Explain the three steps on the home page.
2. **Pick a project (1 min).**
   - Open **Scenarios**: 9 projects in software, infrastructure, hardware and events.
   - On *New university laboratory*, click **Adjust settings** and show the plan: tasks, team and known risks. Click **Start project**.
3. **First decision (2 min).**
   - Click **Next event**. Time stops and the decision appears, with the day in bold.
   - Show that each option has its own forecast and **chance of success** (compare strategies). Select an option and **Confirm**.
   - Show the **domino effect**: the tasks that moved, the finish day and the cost.
4. **Follow the project (2 min).** Use the sidebar:
   - **Tasks:** Gantt chart with owners, dependencies, critical path and the numbered decisions.
   - **Team:** who is overloaded or away, and the equipment and materials.
   - **Timeline:** day by day.
5. **Finish (1 min).**
   - Play to the end with **Next event** and **+7 days**.
   - Show the **report**: on time? within budget? quality? which risks? Then the advisor's explanation.
   - Click **Download PDF report**.
6. **Choose again and compare (1.5 min).**
   - On **Log**, click **↶ Choose again** on decision 2 and pick a different option. Play on.
   - Open **Compare strategies**: both runs side by side.
7. **Bring your own project (2 min).**
   - Click **+ New project**: add three people, four tasks and two risks.
   - In step 6, click **Generate events from my risks**. Step 7 shows the plan and any problems. Click **Save and play**.
   - This is the "universal" part: any project can be simulated, with no change to the engine.
8. **Optional (30 s).**
   - Open `/api/docs` to show the same run through the API.
   - Open **Privacy & data**: no accounts and no personal data.

## If something goes wrong

- **The page is slow on the first load:** the server is waking up. Wait, then reload.
- **"Run not found":** the run is restored automatically from the browser. Reload the page.
- **No internet:** run it locally:

  ```
  python -m uvicorn ups.api.main:app
  ```

  Then open http://127.0.0.1:8000.

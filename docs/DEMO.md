# Internal demo script (step 17)

Goal: show the simulator in about 10 minutes.

1. `uvicorn ups.api.main:app` and open http://127.0.0.1:8000.
2. Point out the disclaimer banner. On **Mobile app release**, click **Adjust settings**. Show the plan (tasks, team, known risks). Name it, keep the budget, click **Save project and start**.
3. Click **Next event**. A decision appears. Click **Compare strategies**: each option shows the expected finish day, final cost, quality and chance of success. This is what makes it a simulator rather than a dashboard.
4. Choose an option. Show the notice (measure changes and real impacts such as cost and work days) and the forecast card moving.
5. Open the tabs: **Tasks** (critical path, tasks that grew), **Team & resources** (who is away or overloaded), **Budget & KPIs** (planned vs actual spend, SPI, CPI), **Risks** (the register), **Advisor**.
6. Keep going (Next event / Advance 7 days) to the end. Show the **Final evaluation** (on time? budget? quality? risks?) and **What could have been done better** (decision review).
7. Bring your own project: click **Create your own project**. Add three people and four tasks, two risks, then in step 6 click **Generate events from my risks**. Step 7 shows the plan and any problems. Click **Save and play**. This is the "universal" part: any project can be simulated.
8. Click **Choose another scenario**: the run is listed under **Continue a run**, and the saved project can be started again. Restart the server to show the run is still there.
9. Optional: open http://127.0.0.1:8000/api/docs and show the same run through the API.

Rehearse once before presenting. Have a second browser tab on a different scenario ready in case someone asks to see extensibility.

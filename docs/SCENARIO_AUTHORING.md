# Adding a scenario (data only)

1. Copy a file in `scenarios/` and edit it. Validate against `schema/scenario.schema.json`.
2. Save it as `scenarios/<id>.json`, where `id` matches the file's `"id"`.
3. Run `pytest`. `tests/test_bundled_scenarios.py` plays every file in the folder on the unchanged engine.
4. Restart the server. The scenario appears in the list.

No engine code should ever need to change. If it does, that is a bug in the engine.

## Rules the validator enforces
- Exactly **four measures**. Each has `initial`, `min`, `max`, and optional `higherIsBetter` and `dailyDrift`.
- Events happen on a day from 1 to `durationDays`. An event can apply `effects`, open a `bottleneck`, and trigger a `decisionId`.
- Every decision needs **2-5 options**, and each option must have a **different** set of effects.
- An option can list event ids in `resolves` to close that event's bottleneck.
- Every decision must be triggered by an event. Every `measure`, `decisionId` and `resolves` reference must exist.
- `assumptions` is required: the UI shows it to players.

Errors list every problem with its path, for example `decisions[1].options[2]: has the same effects as option 'x'`.

## The optional project model

Add a `project` block to give a scenario a real budget, tasks, a team, resources and a risk register. Without it the scenario works exactly as before (measures only).

```json
"project": {
  "type": "software",                 // software | hardware | infrastructure | other
  "currency": "EUR",
  "budget": 84000,
  "qualityTarget": 72,                // compared with the measure whose id is "quality"
  "team": [ { "id": "qa", "name": "Ruth (QA)", "role": "QA", "dailyCost": 350 } ],
  "resources": [ { "id": "devices", "label": "Test devices", "kind": "equipment", "unit": "phones", "quantity": 3 } ],
  "tasks": [ { "id": "qa", "title": "Regression testing", "effortDays": 3, "assignee": "qa",
               "dependsOn": ["ios-ui"], "needs": [ { "resource": "devices", "quantity": 3 } ] } ],
  "risks": [ { "id": "crash", "title": "Critical crash found late", "category": "quality",
               "likelihood": 3, "impact": 4, "mitigation": "Run crash monitoring daily." } ]
}
```

- `role` matters: people in the same role (or the role `Generalist`) can help each other.
- `kind`: `equipment` is held while a task runs (too little slows the task down); `material` is used up when a task starts (too little stops it).
- Risk `category`: supplier, technical, budget, staff, regulatory, scope, quality or other. `likelihood` and `impact` are 1 to 5.

### Impacts on events and options

Events and options can have `impacts` (real consequences) next to their `effects` (measure changes). An event can also name the `risk` it makes happen.

```json
"impacts": {
  "cost": 2400,                                         // unplanned euros (negative = a saving)
  "budgetChange": -8000,                                // budget cut or extension
  "delays": [ { "task": "qa", "days": 2 } ],            // extra work days (negative = faster)
  "absences": [ { "member": "dba", "days": 3 } ],
  "resources": [ { "resource": "devices", "delta": -1 } ],
  "addStaff": [ { "name": "Contract developer", "role": "Developer", "dailyCost": 550, "days": 7 } ]
}
```

A delay on a finished task reopens it as rework. Event impacts start that day; option impacts on people (absences, temporary staff) start the next day.

### Extra rules the validator enforces

- Task owners, dependencies, resource needs, risk ids and every impact reference must exist.
- No dependency loops (the error shows the loop, for example `a -> b -> a`).
- A task cannot need more equipment than exists.
- Using `impacts` or `risk` without a `project` block is an error.

### Balancing tip

After editing numbers, play every combination of choices and count how often the project succeeds. Aim for only the better paths to succeed (roughly 5 to 25% of all paths). `tests/test_bundled_scenarios.py` checks that every file plays to the end and that choices change the result.


## Without writing JSON: the builder

Users can make scenarios in the app instead: **Create your own project** on the first screen. The builder writes the same JSON format, checks it with the same rules, and can download it as a file. A downloaded file can be dropped into `scenarios/` to make it a built-in scenario.

**Generate events from my risks** (`ups/core/builder.py`) picks the highest-scoring risks, places one event per risk across the plan, aims it at a task that is running on that day, and adds a decision with three options. The size of each event's delay and cost grows with the risk's impact. The "Variation" number changes the set; the same number always gives the same events.


## Decisions that change the future

An option can make a later event happen, or stop one from happening.

```json
"events": [
  { "id": "audit-finds-more", "day": 30, "conditional": true,
    "title": "Audit finds more holes in the login", "description": "...",
    "effects": [ { "measure": "quality", "delta": -6 } ],
    "impacts": { "delays": [ { "task": "audit", "days": 3 } ] } }
],
"options": [
  { "id": "quick-patch", "label": "Patch it quickly", "...": "...",
    "triggers": [ { "event": "audit-finds-more", "afterDays": 5 } ] },
  { "id": "rent-env", "label": "Rent a cloud test environment", "...": "...",
    "cancels": [ "bug-wave" ] }
]
```

- `conditional: true` means the event only happens when an option triggers it. Its `day` is used only if `afterDays` is left out.
- `afterDays` counts from the day of the decision.
- `cancels` lists scheduled events that this choice prevents.
- The validator rejects triggers that point at non-conditional events, and conditional events that nothing can trigger.
- In the log, a triggered event is labelled "because of your day N choice".

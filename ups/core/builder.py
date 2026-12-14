"""Tools for user-made scenarios: check a draft, preview its plan, and generate events.

"Bring your own project": a user describes their project (team, tasks, budget, risks) and,
if they like, their own events and decisions. If they do not write events, `generate_events`
creates realistic surprises from their risk register, aimed at the tasks that are actually
running on that day of their plan. Everything is deterministic for a given seed.
"""
from __future__ import annotations

import copy
import math
import random

from .project import ProjectSettings, ProjectState, critical_path
from .scenario import Project
from .validation import validate_scenario_data

STANDARD_MEASURES = [
    {"id": "schedule", "label": "Schedule", "unit": "pts", "initial": 80, "min": 0, "max": 100,
     "higherIsBetter": True, "dailyDrift": -0.3},
    {"id": "budget", "label": "Budget", "unit": "pts", "initial": 80, "min": 0, "max": 100,
     "higherIsBetter": True, "dailyDrift": -0.2},
    {"id": "quality", "label": "Quality", "unit": "pts", "initial": 70, "min": 0, "max": 100,
     "higherIsBetter": True, "dailyDrift": 0},
    {"id": "morale", "label": "Team morale", "unit": "pts", "initial": 75, "min": 0, "max": 100,
     "higherIsBetter": True, "dailyDrift": -0.15},
]
CATEGORIES = ("supplier", "technical", "staff", "budget", "regulatory", "scope", "quality", "other")
GENERIC_RISKS = [  # used when the user lists fewer risks than the events they ask for
    ("supplier", "A supplier delivers late", 3, 3),
    ("technical", "A technical failure", 3, 3),
    ("staff", "A key person is unavailable", 2, 3),
    ("budget", "The budget is cut", 2, 3),
    ("regulatory", "A new rule or approval is needed", 2, 3),
    ("scope", "Stakeholders ask for more", 3, 2),
    ("quality", "Quality problems are found", 3, 3),
]
PLACEHOLDER_EVENT_ID = "placeholder-event"


def _r100(x: float) -> int:
    return int(max(100, round(x / 100.0) * 100))


def _first_measure(d: dict) -> str:
    try:
        return str(d["measures"][0]["id"])
    except (KeyError, IndexError, TypeError):
        return "schedule"


def _project_only_issues(scenario: dict) -> list[dict]:
    """Validate a draft whose events may not exist yet (a placeholder event stands in for them)."""
    d = copy.deepcopy(scenario) if isinstance(scenario, dict) else {}
    if not isinstance(d.get("measures"), list) or not all(isinstance(m, dict) for m in d.get("measures", [])):
        d["measures"] = copy.deepcopy(STANDARD_MEASURES) if "measures" not in d else d["measures"]
    if True:  # the project tools only look at the project, so stand in for the events
        d["events"] = [{"id": PLACEHOLDER_EVENT_ID, "day": 1, "title": "x", "description": "x", "effects": [],
                        "decisionId": "placeholder-decision"}]
        d["decisions"] = [{"id": "placeholder-decision", "prompt": "x", "options": [
            {"id": "a", "label": "a", "tradeoff": "a", "effects": [{"measure": _first_measure(d), "delta": 1}]},
            {"id": "b", "label": "b", "tradeoff": "b", "effects": [{"measure": _first_measure(d), "delta": 2}]}]}]
    return [i for i in validate_scenario_data(d) if not i["path"].startswith(("events", "decisions"))]


def check_draft(scenario: dict) -> dict:
    """Full validation, with a note when the only problem is that there are no events yet."""
    issues = validate_scenario_data(scenario)
    needs_events = not scenario.get("events") or not scenario.get("decisions")
    return {"valid": not issues, "issues": issues, "needsEvents": needs_events}


def _plan(project: Project, duration: int):
    """Work the project with no events. Returns the final state and which tasks ran on each day."""
    st = ProjectState(project, ProjectSettings(), duration)
    active: dict[int, list[str]] = {}
    day = 0
    limit = max(duration * 3, 60)
    while st.finish_day is None and day < limit:
        day += 1
        st.work_day(day, 1.0)
        active[day] = list(dict.fromkeys(st.today["progressed"]))
    return st, active


def plan_preview(scenario: dict) -> dict:
    """The plan for a draft: when it would finish and what it would cost if nothing went wrong."""
    issues = _project_only_issues(scenario)
    if issues:
        return {"ok": False, "issues": issues}
    if not scenario.get("project"):
        return {"ok": False, "issues": [{"path": "project", "message": "add a team and tasks first"}]}
    project = Project.from_dict(scenario["project"])
    duration = scenario["durationDays"]
    st, _ = _plan(project, duration)
    start = ProjectState(project, ProjectSettings(), duration)
    crit = critical_path(start)
    finish = st.finish_day
    cost = st.spent
    warnings = []
    if finish is None:
        warnings.append("Some tasks can never finish: check that every task's owner exists and equipment is enough.")
    else:
        if finish > duration:
            warnings.append(f"Even with no problems the plan finishes on day {finish}, after the deadline (day {duration}). "
                            "Add people, shorten tasks or extend the deadline.")
        elif finish > duration * 0.95:
            warnings.append("The plan has almost no slack before the deadline, so any event will make it late.")
        if cost > project.budget:
            warnings.append(f"Salaries alone cost about {project.currency} {cost:,.0f}, more than the budget.")
        elif cost > project.budget * 0.92:
            warnings.append("The budget has almost no contingency left for surprises.")
        if duration > finish * 1.6:
            warnings.append("The deadline is very generous compared with the plan, so the project will be easy.")
    daily = sum(m.daily_cost for m in project.team)
    return {
        "ok": True, "issues": [], "finishDay": finish, "deadlineDay": duration, "cost": round(cost, 2),
        "budget": project.budget, "currency": project.currency, "dailyBurn": daily,
        "tasks": [{"id": t["id"], "title": t["title"], "start": t["start"], "finish": t["finish"],
                   "critical": t["id"] in crit} for t in st.tasks.values()],
        "warnings": warnings,
    }


# ----- event generation ----------------------------------------------------------------------
def _effects(available: set[str], *pairs) -> list[dict]:
    out = [{"measure": m, "delta": d} for m, d in pairs if m in available and d != 0]
    return out


def generate_events(scenario: dict, count: int = 5, seed: int = 1) -> dict:
    """Create `count` events (each with a decision) from the draft's risks, tasks and team."""
    issues = _project_only_issues(scenario)
    if issues:
        return {"ok": False, "issues": issues}
    if not scenario.get("project"):
        return {"ok": False, "issues": [{"path": "project", "message": "add a team and tasks before generating events"}]}
    measure_ids = {m["id"] for m in scenario["measures"]}
    if not {"schedule", "budget", "quality", "morale"} <= measure_ids:
        return {"ok": False, "issues": [{"path": "measures", "message":
                "event generation needs the standard measures: schedule, budget, quality and morale"}]}
    count = max(1, min(int(count), 12))
    rng = random.Random(f"ups-generate:{seed}")
    project = Project.from_dict(scenario["project"])
    duration = scenario["durationDays"]
    plan, active = _plan(project, duration)
    horizon = min(duration, plan.finish_day or duration)
    members = {m.id: m for m in project.team}
    tasks = {t.id: t for t in project.tasks}
    order = [t.id for t in project.tasks]
    avg_cost = sum(m.daily_cost for m in project.team) / len(project.team)
    budget = project.budget
    final_task = max(order, key=lambda tid: (plan.tasks[tid]["finish"] or 0))
    M = lambda *pairs: _effects(measure_ids, *pairs)

    risks = sorted(project.risks, key=lambda r: -r.score)
    picks = [(r.category, r.title, r.likelihood, r.impact, r.id) for r in risks[:count]]
    fillers = [g for g in GENERIC_RISKS if g[0] not in {p[0] for p in picks}] + GENERIC_RISKS
    while len(picks) < count:
        c, title, l, i = fillers[(len(picks)) % len(fillers)]
        picks.append((c, title, l, i, None))
    rng.shuffle(picks)

    events, decisions = [], []
    for n, (cat, risk_title, likelihood, impact, risk_id) in enumerate(picks):
        # spread events across the plan, with a little seeded jitter
        base = horizon * (0.12 + 0.76 * (n + 0.5) / count)
        day = int(max(1, min(duration, round(base + rng.uniform(-1, 1)))))
        running = active.get(day) or []
        if cat == "quality":
            done = [tid for tid in order if (plan.tasks[tid]["finish"] or 10**6) < day]
            target = done[-1] if done else (running[0] if running else order[0])
        else:
            later = [tid for tid in order if (plan.tasks[tid]["finish"] or 10**6) >= day]
            target = running[0] if running else (later[0] if later else order[-1])
        task = tasks[target]
        member = members[task.assignee]
        s = impact
        delay = max(1, round(s * 0.6 + task.effort_days * 0.15))
        half = max(1, math.ceil(delay / 2))
        c1, c2 = _r100(budget * 0.006 * s), _r100(budget * 0.012 * s)
        eid, did = f"gen-{n + 1}-{cat}", f"gen-{n + 1}-decision"
        ev = {"id": eid, "day": day, "title": risk_title[:120], "effects": [], "decisionId": did}
        if risk_id:
            ev["risk"] = risk_id
        T, W = task.title, member.name
        if cat == "supplier":
            ev.update(description=f"A supplier for '{T}' warns that a delivery will be about {delay} day(s) late.",
                      effects=M(("schedule", -(1 + s))), bottleneck=f"Late delivery for {T}"[:120],
                      impacts={"delays": [{"task": target, "days": delay}]})
            options = [
                ("expedite", "Pay to expedite the delivery", "Recovers most of the time, at a premium price.",
                 M(("schedule", 2), ("budget", -(2 + s))), {"cost": c2, "delays": [{"task": target, "days": -max(1, round(delay * 0.7))}]}, True),
                ("alternative", "Switch to an alternative supplier", "Faster than waiting, but the new supplier is less proven.",
                 M(("schedule", 1), ("quality", -2), ("budget", -1)), {"cost": c1, "delays": [{"task": target, "days": -half}]}, True),
                ("wait", "Wait for the delivery", "No extra cost, but the work waits.",
                 M(("schedule", -2), ("morale", -1)), None, False)]
        elif cat == "technical":
            ev.update(description=f"Something breaks during '{T}'. {W} needs extra time to get it working.",
                      effects=M(("quality", -(1 + s)), ("schedule", -1)), bottleneck=f"Technical problem in {T}"[:120],
                      impacts={"delays": [{"task": target, "days": delay}]})
            options = [
                ("fix-properly", "Fix it properly", "Takes longer, but the problem stays fixed.",
                 M(("quality", 3 + s), ("schedule", -2)), {"delays": [{"task": target, "days": 1}]}, True),
                ("workaround", "Use a quick workaround", "Saves time now, but quality suffers.",
                 M(("quality", -(2 + s)), ("schedule", 2)), {"delays": [{"task": target, "days": -half}]}, True),
                ("expert", f"Bring in an external {member.role.lower()} expert", "Fast and reliable, at a day rate.",
                 M(("budget", -(2 + s)), ("quality", 2), ("schedule", 1)),
                 {"addStaff": [{"name": f"External {member.role.lower()} expert"[:120], "role": member.role,
                                "dailyCost": round(avg_cost * 1.4), "days": max(3, delay + 1)}]}, True)]
        elif cat == "staff":
            away = max(2, s + 1)
            ev.update(description=f"{W} is unavailable for {away} day(s), in the middle of '{T}'.",
                      effects=M(("schedule", -2), ("morale", -2)), bottleneck=f"{W} unavailable"[:120],
                      impacts={"absences": [{"member": member.id, "days": away}]})
            options = [
                ("cover", f"Hire a temporary {member.role.lower()}", "Keeps the work moving, at a cost.",
                 M(("budget", -3), ("schedule", 2)),
                 {"addStaff": [{"name": f"Temporary {member.role.lower()}"[:120], "role": member.role,
                                "dailyCost": round(avg_cost * 1.3), "days": away + 1}]}, True),
                ("share", "Share the work across the team", "No extra cost, but the team is stretched.",
                 M(("morale", -3), ("schedule", 1)), None, True),
                ("replan", "Replan around the absence", "Calm and realistic, but the task slips.",
                 M(("schedule", -3), ("morale", 1)), {"delays": [{"task": target, "days": 1}]}, False)]
        elif cat == "budget":
            cut = _r100(budget * 0.02 * s)
            ev.update(description=f"Management cuts the project budget by {project.currency} {cut:,}.",
                      effects=M(("budget", -(2 + s)), ("morale", -1)), bottleneck="Budget pressure",
                      impacts={"budgetChange": -cut})
            options = [
                ("cut-scope", "Cut some scope to save money", "Saves money, but delivers less.",
                 M(("quality", -3), ("budget", 3)), {"cost": -_r100(budget * 0.01 * s), "delays": [{"task": target, "days": -1}]}, True),
                ("request-funds", "Make the case to restore the money", "May win back most of it, but takes time and goodwill.",
                 M(("budget", 4), ("morale", -1), ("schedule", -1)), {"budgetChange": _r100(cut * 0.75), "delays": [{"task": target, "days": 1}]}, True),
                ("absorb", "Absorb the cut", "No disruption now, but less room for future problems.",
                 M(("budget", -2), ("morale", 1)), None, False)]
        elif cat == "regulatory":
            ev.update(description=f"A new rule or approval affects '{T}'. Extra paperwork and checks are needed.",
                      effects=M(("schedule", -2)), bottleneck="Regulatory change",
                      impacts={"cost": c1, "delays": [{"task": target, "days": delay}]})
            options = [
                ("consultant", "Hire a specialist consultant", "Fast and reliable, at a price.",
                 M(("budget", -(2 + s)), ("schedule", 2)), {"cost": c2, "delays": [{"task": target, "days": -max(1, round(delay * 0.7))}]}, True),
                ("in-house", "Handle it in-house", "Cheaper and you learn a lot, but it takes longer.",
                 M(("schedule", -2), ("quality", 2)), {"delays": [{"task": target, "days": 1}]}, True),
                ("extension", "Ask for a later deadline", "No extra work now, but the finish slips.",
                 M(("schedule", -4), ("morale", -1)), {"delays": [{"task": final_task, "days": delay + 1}]}, False)]
        elif cat == "scope":
            ev.update(description=f"Stakeholders ask for more features in '{T}'.",
                      effects=M(("schedule", -1)), bottleneck="Scope growth")
            options = [
                ("accept", "Accept the extra work", "Stakeholders are happy, but the plan gets tighter.",
                 M(("quality", 2), ("schedule", -4), ("morale", -2)), {"delays": [{"task": target, "days": delay + 1}]}, False),
                ("negotiate", "Agree to part of it", "A compromise that limits the damage.",
                 M(("schedule", -1), ("morale", 1)), {"delays": [{"task": target, "days": half}]}, True),
                ("decline", "Decline: scope is frozen", "Protects the plan, but creates friction.",
                 M(("schedule", 1), ("morale", -1)), None, True)]
        elif cat == "quality":
            ev.update(description=f"Checks find defects in the work done on '{T}'. Some of it must be redone.",
                      effects=M(("quality", -(1 + s))), bottleneck=f"Defects in {T}"[:120],
                      impacts={"delays": [{"task": target, "days": delay}]})
            options = [
                ("root-cause", "Find and fix the root cause", "Takes time now, but stops it happening again.",
                 M(("quality", 3 + s), ("schedule", -2)), {"delays": [{"task": target, "days": 1}]}, True),
                ("rework", "Rework the faulty parts only", "Fixes these defects, but the cause may come back.",
                 M(("quality", 2), ("budget", -2)), {"cost": c1}, False),
                ("accept-defects", "Accept the defects for now", "Saves time, but quality and trust suffer.",
                 M(("quality", -(2 + s)), ("schedule", 2)), {"delays": [{"task": target, "days": -half}]}, True)]
        else:
            ev.update(description=f"An unexpected problem slows down '{T}'.",
                      effects=M(("schedule", -2), ("morale", -1)), bottleneck="Unexpected problem",
                      impacts={"delays": [{"task": target, "days": delay}]})
            options = [
                ("extra-effort", "Ask the team for extra effort", "Recovers time, but tires people out.",
                 M(("morale", -3), ("schedule", 2)), {"delays": [{"task": target, "days": -half}]}, True),
                ("pay-fix", "Pay to fix it quickly", "Recovers time at a cost.",
                 M(("budget", -(2 + s)), ("schedule", 2), ("morale", 1)), {"cost": c2, "delays": [{"task": target, "days": -half}]}, True),
                ("accept-delay", "Accept the delay", "No extra cost or pressure, but the task slips.",
                 M(("schedule", -2)), None, False)]
        if not ev["effects"]:
            ev["effects"] = M(("schedule", -1))
        events.append(ev)
        decisions.append({"id": did, "prompt": f"{risk_title[:100]}. What do you do?"[:600], "options": [
            {k: v for k, v in {"id": oid, "label": label, "tradeoff": trade, "effects": eff,
                               "resolves": [eid] if resolves and ev.get("bottleneck") else None,
                               "impacts": imp}.items() if v}
            for oid, label, trade, eff, imp, resolves in options]})
    events.sort(key=lambda e: e["day"])
    out = {"ok": True, "events": events, "decisions": decisions}
    trial = {**scenario, "events": [e for e in scenario.get("events", []) if not e["id"].startswith("gen-")] + events,
             "decisions": [d for d in scenario.get("decisions", []) if not d["id"].startswith("gen-")] + decisions}
    out["issues"] = validate_scenario_data(trial)
    return out


def new_draft() -> dict:
    """A small starting point for the builder."""
    return {
        "schemaVersion": "1.0.0", "id": "my-project", "title": "My project", "durationDays": 30,
        "description": "Describe your project in one or two sentences.",
        "assumptions": ["Effects of decisions are simplified training models, not statistical forecasts."],
        "project": {"type": "other", "currency": "EUR", "budget": 50000, "qualityTarget": 70,
                    "team": [{"id": "lead", "name": "Project lead", "role": "Management", "dailyCost": 450}],
                    "resources": [], "tasks": [{"id": "plan", "title": "Plan the work", "effortDays": 3, "assignee": "lead"}],
                    "risks": []},
        "measures": copy.deepcopy(STANDARD_MEASURES),
        "milestones": [{"id": "deadline", "label": "Deadline", "day": 30}],
        "events": [], "decisions": [],
    }

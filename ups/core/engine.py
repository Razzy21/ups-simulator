"""The simulation engine. Pure Python, deterministic, no web dependencies.

A run is: load a scenario -> advance virtual time day by day -> events fire and may
pause the run for a decision -> decisions apply modeled effects -> measures update.
There is no randomness in the run itself, so the same actions always give the same result
(see `replay`). The success probability is a seeded Monte Carlo, so it is repeatable too.

If the scenario has a `project` block, the run also tracks a euro budget, tasks with
dependencies, a team, resources and a risk register (see project.py). A project run lasts
at least `durationDays` and continues past the deadline until every task is finished.
"""
from __future__ import annotations

import copy

from .errors import (
    DecisionMismatchError, DecisionPendingError, InvalidAdvanceError, InvalidOptionError,
    NoDecisionPendingError, RunCompleteError,
)
from .project import (
    MAX_HORIZON, ProjectSettings, ProjectState, build_baseline, critical_path, productivity,
    success_probability,
)
from .scenario import Effect, Scenario

MAX_ADVANCE_DAYS = 365
OK_AT = 0.60        # health at or above this is "ok"
WARN_AT = 0.35      # below OK_AT but at or above this is "warning"; below is "critical"
RATING_BANDS = ((75, "Healthy"), (50, "At risk"), (0, "Critical"))


def _level(health: float) -> str:
    return "ok" if health >= OK_AT else "warning" if health >= WARN_AT else "critical"


def _rating(score: int) -> str:
    for threshold, label in RATING_BANDS:
        if score >= threshold:
            return label
    return RATING_BANDS[-1][1]


def _risk_level(score: int) -> str:
    return "high" if score >= 15 else "medium" if score >= 8 else "low"


class Simulation:
    def __init__(self, scenario: Scenario, settings: ProjectSettings | None = None):
        self.scenario = scenario
        self.settings = settings or ProjectSettings()
        self.settings.check()
        self.reset_count = 0
        self.baseline = None
        if scenario.project:
            morale = self._morale_measure()
            start_prod = productivity(self._health(morale, morale.initial) if morale else None)
            self.baseline = build_baseline(scenario.project, self.settings, scenario.duration_days, start_prod)
        self._init_state()

    def __deepcopy__(self, memo):
        """Copies share the read-only scenario and baseline; everything else is copied."""
        memo[id(self.scenario)] = self.scenario
        if self.baseline is not None:
            memo[id(self.baseline)] = self.baseline
        clone = self.__class__.__new__(self.__class__)
        memo[id(self)] = clone
        for k, v in self.__dict__.items():
            setattr(clone, k, copy.deepcopy(v, memo))
        return clone

    # ----- state -----------------------------------------------------------
    def _init_state(self) -> None:
        self.day = 0
        self.values = {m.id: float(m.initial) for m in self.scenario.measures}
        self._start_values = dict(self.values)
        self._pending: list[str] = []                 # event ids waiting for a decision (FIFO)
        self._bottlenecks: dict[str, tuple[str, int]] = {}  # event id -> (label, day opened)
        self._extra: dict[int, list[tuple[str, dict]]] = {}  # day -> follow-up events triggered by decisions
        self._cancelled: set[str] = set()                     # events a decision prevented
        self._fired: set[str] = set()
        self.project = (ProjectState(self.scenario.project, self.settings, self.scenario.duration_days)
                        if self.scenario.project else None)
        self.history: list[dict] = []
        self.series: list[dict] = [self._series_point()]
        self.actions: list[dict] = []
        self.decisions_made = 0
        self.events_fired = 0

    def reset(self) -> None:
        self._init_state()
        self.reset_count += 1

    @property
    def deadline(self) -> int:
        return self.project.deadline if self.project else self.scenario.duration_days

    @property
    def horizon_limit(self) -> int:
        """Hard stop for a project that never finishes."""
        base = max(self.scenario.duration_days, self.deadline, (self.baseline or {}).get("finishDay") or 0)
        return min(MAX_HORIZON, base * 2)

    def _finished(self) -> bool:
        if self.day >= self.horizon_limit:
            return True
        if self.day < self.scenario.duration_days:
            return False
        return self.project is None or self.project.finish_day is not None

    @property
    def status(self) -> str:
        if self._pending:
            return "awaitingDecision"
        if self._finished():
            return "complete"
        return "running"

    # ----- time ------------------------------------------------------------
    def _require_not_blocked(self) -> None:
        if self._pending:
            raise DecisionPendingError("A decision is waiting. Make it before advancing time.")
        if self._finished():
            raise RunCompleteError("This run is complete. Reset it to play again.")

    def advance(self, days: int = 1) -> int:
        """Advance up to `days` days; stops early if an event needs a decision. Returns days advanced."""
        self._require_not_blocked()
        if isinstance(days, bool) or not isinstance(days, int) or not 1 <= days <= MAX_ADVANCE_DAYS:
            raise InvalidAdvanceError(f"days must be a whole number from 1 to {MAX_ADVANCE_DAYS}")
        n = 0
        while n < days and not self._pending and not self._finished():
            self._tick()
            n += 1
        self.actions.append({"type": "advance", "days": n})
        return n

    def advance_to_next_event(self) -> int:
        """Advance until something happens (an event fires) or the scenario ends."""
        self._require_not_blocked()
        start, n = len(self.history), 0
        while not self._pending and not self._finished():
            self._tick()
            n += 1
            if len(self.history) > start:
                break
        self.actions.append({"type": "advance", "days": n})
        return n

    def _tick(self) -> None:
        self.day += 1
        for m in self.scenario.measures:
            if m.daily_drift:
                self._set(m.id, self.values[m.id] + m.daily_drift)
        for ev in self.scenario.events_on(self.day):
            if ev.id not in self._cancelled and ev.id not in self._fired:
                self._fire(ev)
        for eid, cause in self._extra.pop(self.day, []):
            if eid not in self._cancelled and eid not in self._fired:
                self._fire(self.scenario.event(eid), cause)
        if self.project:
            self.project.work_day(self.day, self._productivity())
        self.series.append(self._series_point())

    def _fire(self, ev, cause: dict | None = None) -> None:
        before = dict(self.values)
        self._fired.add(ev.id)
        proj_before = self._projection() if self.project and not ev.impacts.empty else None
        applied = self._apply(ev.effects)
        impacts = self.project.apply(ev.impacts, self.day, ev.title) if self.project else []
        if ev.risk and self.project:
            self.project.risk_materialised(ev.risk, self.day, ev.title)
        if ev.bottleneck:
            self._bottlenecks[ev.id] = (ev.bottleneck, self.day)
        if ev.decision_id:
            self._pending.append(ev.id)
        self.events_fired += 1
        self._log({
            "type": "event", "day": self.day, "eventId": ev.id, "title": ev.title,
            "description": ev.description, "effects": applied, "bottleneck": ev.bottleneck,
            "decisionRequired": ev.decision_id is not None, "impacts": impacts, "risk": ev.risk,
            "causedBy": cause, "domino": self._domino(proj_before),
            "measuresBefore": before, "measuresAfter": dict(self.values),
        })

    # ----- decisions -------------------------------------------------------
    def pending_decision(self) -> dict | None:
        if not self._pending:
            return None
        ev = self.scenario.event(self._pending[0])
        dec = self.scenario.decision(ev.decision_id)
        return {
            "eventId": ev.id, "eventTitle": ev.title, "eventDescription": ev.description,
            "decisionId": dec.id, "prompt": dec.prompt,
            "options": [{"id": o.id, "label": o.label, "tradeoff": o.tradeoff} for o in dec.options],
            "queued": len(self._pending) - 1,
        }

    def submit_decision(self, event_id: str, decision_id: str, option_id: str) -> None:
        if not self._pending:
            raise NoDecisionPendingError("There is no decision to make right now (it may already have been submitted).")
        ev = self.scenario.event(self._pending[0])
        if event_id != ev.id or decision_id != ev.decision_id:
            raise DecisionMismatchError("That decision is not the one currently waiting.")
        dec = self.scenario.decision(ev.decision_id)
        option = next((o for o in dec.options if o.id == option_id), None)
        if option is None:
            raise InvalidOptionError(f"'{option_id}' is not an option for this decision.")
        before = dict(self.values)
        proj_before = self._projection() if self.project and not option.impacts.empty else None
        applied = self._apply(option.effects)
        impacts = (self.project.apply(option.impacts, self.day, f"Decision: {option.label}", from_tomorrow=True)
                   if self.project else [])
        for eid in option.cancels:
            self._cancelled.add(eid)
        cause = {"day": self.day, "optionLabel": option.label, "eventTitle": ev.title}
        for eid, after in option.triggers:
            target = self.scenario.event(eid)
            when = self.day + after if after else max(target.day, self.day + 1)
            self._extra.setdefault(when, []).append((eid, cause))
        resolved = []
        for ref in option.resolves:
            if ref in self._bottlenecks:
                resolved.append(self._bottlenecks.pop(ref)[0])
        self._pending.pop(0)
        self.decisions_made += 1
        self.series[-1] = self._series_point()  # same day as the event: refresh its point
        self.actions.append({"type": "decision", "eventId": event_id, "decisionId": decision_id, "optionId": option_id})
        self._log({
            "type": "decision", "day": self.day, "eventId": ev.id, "eventTitle": ev.title,
            "decisionId": dec.id, "prompt": dec.prompt, "optionId": option.id,
            "optionLabel": option.label, "tradeoff": option.tradeoff, "effects": applied, "impacts": impacts,
            "domino": self._domino(proj_before),
            "resolvedBottlenecks": resolved, "measuresBefore": before, "measuresAfter": dict(self.values),
        })

    def preview_options(self) -> list[dict]:
        """What-if: the forecast after each option of the waiting decision. Nothing is changed."""
        pd = self.pending_decision()
        if pd is None:
            raise NoDecisionPendingError("There is no decision to compare right now.")
        out = []
        for o in pd["options"]:
            trial = copy.deepcopy(self)
            trial.submit_decision(pd["eventId"], pd["decisionId"], o["id"])
            out.append({"optionId": o["id"], "label": o["label"], "measures": trial.measure_views(),
                        "score": trial.health_summary()["overallScore"], "forecast": trial.forecast()})
        return out

    # ----- measures --------------------------------------------------------
    def _set(self, measure_id: str, value: float) -> None:
        m = self.scenario.measure(measure_id)
        self.values[measure_id] = round(min(m.max, max(m.min, value)), 4)

    def _apply(self, effects: tuple[Effect, ...]) -> list[dict]:
        out = []
        for e in effects:
            old = self.values[e.measure]
            self._set(e.measure, old + e.delta)
            out.append({
                "measure": e.measure, "label": self.scenario.measure(e.measure).label,
                "delta": e.delta, "applied": round(self.values[e.measure] - old, 2),
            })
        return out

    @staticmethod
    def _health(m, value: float) -> float:
        frac = (value - m.min) / (m.max - m.min)
        return frac if m.higher_is_better else 1 - frac

    def _morale_measure(self):
        return self.scenario._measures.get("morale")

    def _productivity(self, value: float | None = None) -> float:
        m = self._morale_measure()
        if m is None:
            return 1.0
        v = self.values[m.id] if value is None else value
        return productivity(self._health(m, min(m.max, max(m.min, v))))

    def measure_views(self, values: dict | None = None) -> list[dict]:
        values = values or self.values
        out = []
        for m in self.scenario.measures:
            h = self._health(m, values[m.id])
            out.append({
                "id": m.id, "label": m.label, "unit": m.unit, "value": round(values[m.id], 2),
                "min": m.min, "max": m.max, "higherIsBetter": m.higher_is_better,
                "health": round(h, 3), "level": _level(h),
            })
        return out

    def _series_point(self) -> dict:
        point = {"day": self.day, "values": {k: round(v, 2) for k, v in self.values.items()}}
        if self.project:
            total = self.project.total_effort or 1.0
            point["spent"] = self.project.spent
            point["progress"] = round(100 * self.project.work_done / total, 1)
        return point

    def _log(self, entry: dict) -> None:
        entry["seq"] = len(self.history) + 1
        self.history.append(entry)

    # ----- the project model ------------------------------------------------
    def _projected_measure(self, measure_id: str, day: int) -> float | None:
        m = self.scenario._measures.get(measure_id)
        if m is None:
            return None
        v = self.values[m.id] + m.daily_drift * max(0, day - self.day)
        return round(min(m.max, max(m.min, v)), 2)

    def _future(self):
        """The project worked forward from today with no further events."""
        p = self.project
        if p.finish_day is not None:
            return p
        morale = self._morale_measure()

        def prod_for(d: int) -> float:
            if morale is None:
                return 1.0
            return self._productivity(self.values[morale.id] + morale.daily_drift * (d - self.day))

        return p.run_forward(self.day, prod_for, limit=max(self.horizon_limit, self.day + 1))

    def _projection(self) -> dict:
        fut = self._future()
        finish = fut.finish_day or fut.daily[-1]["day"]
        return {"finish": finish, "cost": round(fut.spent, 2),
                "quality": self._projected_measure("quality", max(self.scenario.duration_days, finish)),
                "tasks": {tid: t["finish"] for tid, t in fut.tasks.items()}}

    def _domino(self, before: dict | None) -> dict | None:
        """How one event or decision rippled through the plan: tasks pushed, finish day, cost."""
        if before is None:
            return None
        after = self._projection()
        p = self.project
        moved = []
        for tid, b in before["tasks"].items():
            a = after["tasks"].get(tid)
            if a is not None and b is not None and a != b:
                moved.append({"task": tid, "title": p.tasks[tid]["title"], "before": b, "after": a, "shift": a - b})
        moved.sort(key=lambda m: (-abs(m["shift"]), m["after"]))
        out = {"finishBefore": before["finish"], "finishAfter": after["finish"],
               "costBefore": before["cost"], "costAfter": after["cost"],
               "qualityBefore": before["quality"], "qualityAfter": self._projected_measure("quality", max(self.scenario.duration_days, after["finish"])),
               "deadline": p.deadline, "tasks": moved[:6], "tasksMoved": len(moved)}
        if not moved and out["finishBefore"] == out["finishAfter"] and abs(out["costAfter"] - out["costBefore"]) < 1:
            return None
        return out

    def forecast(self) -> dict | None:
        """Projected finish, cost, quality and chance of success if nothing else happens."""
        p = self.project
        if p is None:
            return None
        if p.finish_day is not None:
            finish, cost = p.finish_day, p.spent
        else:
            fut = self._future()
            finish, cost = fut.finish_day or fut.daily[-1]["day"], fut.spent
        end_day = max(self.scenario.duration_days, finish)
        quality = self._projected_measure("quality", end_day)
        target = p.quality_target
        done = self.status == "complete"
        if done:
            ok = (finish <= p.deadline, cost <= p.budget, quality is None or quality >= target)
            pct = lambda b: 100 if b else 0
            chances = {"success": pct(all(ok)), "onTime": pct(ok[0]), "withinBudget": pct(ok[1]), "quality": pct(ok[2])}
        else:
            chances = success_probability(
                seed=f"{self.scenario.id}:{self.day}:{len(self.history)}", finish=finish, deadline=p.deadline,
                cost=cost, budget=p.budget, quality=quality if quality is not None else 100.0,
                target=target if quality is not None else 0.0, open_risks=p.open_risks(),
                remaining_days=max(0, finish - self.day), mult=p.mult)
        return {
            "finishDay": finish, "deadlineDay": p.deadline, "daysLate": max(0, finish - p.deadline),
            "daysEarly": max(0, p.deadline - finish), "finalCost": round(cost, 2), "budget": round(p.budget, 2),
            "costOverrun": round(max(0.0, cost - p.budget), 2), "quality": quality, "qualityTarget": target,
            "chances": chances, "final": done,
        }

    def kpis(self) -> dict | None:
        p = self.project
        if p is None:
            return None
        total = p.total_effort or 1.0
        frac = p.work_done / total
        plan = self.baseline["work"]
        planned_frac = plan[min(self.day, len(plan) - 1)]
        planned_spent = self.baseline["spent"][min(self.day, len(self.baseline["spent"]) - 1)]
        ev, pv, ac = p.budget * frac, p.budget * planned_frac, p.spent
        worked = sum(m["worked"] for m in p.members.values())
        available = sum(m["available_days"] for m in p.members.values())
        return {
            "progress": round(100 * frac, 1), "plannedProgress": round(100 * planned_frac, 1),
            "earnedValue": round(ev, 2), "plannedValue": round(pv, 2), "actualCost": round(ac, 2),
            "plannedSpentToDate": round(planned_spent, 2),
            "spi": round(ev / pv, 2) if pv > 0 else None, "cpi": round(ev / ac, 2) if ac > 0 else None,
            "productivity": round(p.today["productivity"], 2),
            "utilisation": round(100 * worked / available, 1) if available else None,
            "tasksDone": sum(1 for t in p.tasks.values() if p._is_done(t)), "tasksTotal": len(p.tasks),
            "plannedFinishDay": self.baseline["finishDay"], "plannedCost": self.baseline["cost"],
        }

    def project_view(self) -> dict | None:
        p = self.project
        if p is None:
            return None
        crit = set(critical_path(p))
        fut = self._future()
        shortage_tasks = {tid for tids in p.today["shortages"].values() for tid in tids}
        plan_finish = self.baseline["taskFinish"]

        def task_status(t):
            if p._is_done(t):
                return "done"
            if t["id"] in p.today["progressed"]:
                return "slowed" if t["id"] in shortage_tasks else "active"
            if t["start"] is None and not all(p._is_done(p.tasks[d]) for d in t["depends_on"]):
                return "pending"
            if t["id"] in shortage_tasks:
                return "blocked"
            return "waiting" if self.day > 0 else "ready"

        open_by_member: dict[str, int] = {}
        for t in p._ready():
            open_by_member[t["assignee"]] = open_by_member.get(t["assignee"], 0) + 1
        in_use: dict[str, int] = {rid: 0 for rid in p.stock}
        for tid in p.today["progressed"]:
            for rid, q in p.tasks[tid]["needs"]:
                if p.resource_info[rid].kind == "equipment":
                    in_use[rid] = min(p.stock[rid], in_use[rid] + q)
        complete = self.status == "complete"
        return {
            "name": self.settings.name or self.scenario.title, "type": p.project.type, "currency": p.project.currency,
            "settings": {"budget": p.original_budget, "deadlineDays": p.deadline, "qualityTarget": p.quality_target,
                         "complexity": self.settings.complexity, "teamSize": sum(1 for m in p.members.values() if not m["temp"])},
            "finishedDay": p.finish_day,
            "finance": {
                "budget": round(p.budget, 2), "originalBudget": round(p.original_budget, 2), "spent": p.spent,
                "labour": round(p.labour_spent, 2), "unplanned": round(p.unplanned_spent, 2),
                "remaining": round(p.budget - p.spent, 2), "overBudget": p.spent > p.budget,
                "dailyBurn": round(p.remaining_burn(self.day), 2), "ledger": list(reversed(p.ledger[-12:])),
            },
            "tasks": [{
                "id": t["id"], "title": t["title"], "assignee": t["assignee"], "assigneeName": p.member_name(t["assignee"]),
                "reassigned": t["id"] in p.reassigned, "effort": t["effort"], "plannedEffort": t["planned_effort"],
                "done": round(min(t["done"], t["effort"]), 2), "progress": round(100 * min(1, t["done"] / t["effort"]), 1),
                "status": task_status(t), "dependsOn": list(t["depends_on"]), "start": t["start"], "finish": t["finish"],
                "plannedFinish": plan_finish.get(t["id"]), "critical": t["id"] in crit,
                "plannedStart": self.baseline["taskStart"].get(t["id"]),
                "forecastStart": fut.tasks[t["id"]]["start"], "forecastFinish": fut.tasks[t["id"]]["finish"],
                "waitingDays": t["waiting_days"], "blockedDays": t["blocked_days"],
            } for t in p.tasks.values()],
            "team": [{
                "id": m["id"], "name": m["name"], "role": m["role"], "dailyCost": m["daily_cost"], "temporary": m["temp"],
                "until": m["until"], "absent": self.day > 0 and m["absent_until"] >= self.day,
                "absentUntil": m["absent_until"] or None, "openTasks": open_by_member.get(m["id"], 0),
                "overloaded": m["id"] in p.today["overloaded"], "overloadDays": m["overload_days"],
                "absentDays": m["absent_days"],
                "utilisation": round(100 * m["worked"] / m["available_days"], 1) if m["available_days"] else None,
                "onPayroll": m["until"] is None or self.day <= m["until"],
            } for m in p.members.values()],
            "resources": [{
                "id": rid, "label": r.label, "kind": r.kind, "unit": r.unit, "available": p.stock[rid],
                "inUse": in_use[rid], "shortage": rid in p.today["shortages"], "initial": r.quantity,
                "usedBy": [{"task": t["title"], "quantity": q,
                            "status": "done" if p._is_done(t) else "started" if t["start"] is not None else "not started"}
                           for t in p.tasks.values() for (res, q) in t["needs"] if res == rid],
                "waitingTasks": p.today["shortages"].get(rid, []), "shortageDays": p.shortage_days[rid],
            } for rid, r in p.resource_info.items()],
            "risks": [{
                "id": r.id, "title": r.title, "category": r.category, "likelihood": r.likelihood, "impact": r.impact,
                "score": r.score, "level": _risk_level(r.score), "mitigation": r.mitigation,
                "status": ("did not occur" if complete and p.risk_status[r.id]["status"] == "open"
                           else p.risk_status[r.id]["status"]),
                "materialisedDay": p.risk_status[r.id]["day"], "event": p.risk_status[r.id]["event"],
            } for r in sorted(p.project.risks, key=lambda r: -r.score)],
            "criticalPath": [t for t in critical_path(p)],
            "plan": {"spent": self.baseline["spent"], "progress": [round(100 * w, 1) for w in self.baseline["work"]]},
            "kpis": self.kpis(),
            "forecast": self.forecast(),
        }

    # ----- views -----------------------------------------------------------
    def bottlenecks(self) -> list[dict]:
        items = [{"source": "event", "eventId": eid, "label": label, "sinceDay": since}
                 for eid, (label, since) in self._bottlenecks.items()]
        for view in self.measure_views():
            if view["level"] == "critical":
                items.append({"source": "measure", "measureId": view["id"],
                              "label": f"{view['label']} is in a critical state", "sinceDay": None})
        if self.project:
            for mid in self.project.today["overloaded"]:
                items.append({"source": "team", "memberId": mid,
                              "label": f"{self.project.member_name(mid)} is overloaded", "sinceDay": None})
            for rid in self.project.today["shortages"]:
                items.append({"source": "resource", "resourceId": rid,
                              "label": f"Shortage: {self.project.resource_info[rid].label}", "sinceDay": None})
        return items

    def evaluation(self) -> dict | None:
        """The final questions: on time? within budget? quality? which risks happened?"""
        p = self.project
        if p is None:
            return None
        f = self.forecast()
        quality = f["quality"]
        return {
            "onTime": f["finishDay"] <= p.deadline, "finishDay": f["finishDay"], "deadlineDay": p.deadline,
            "daysLate": f["daysLate"],
            "withinBudget": f["finalCost"] <= p.budget, "finalCost": f["finalCost"], "budget": round(p.budget, 2),
            "costOverrun": f["costOverrun"],
            "qualityMet": quality is None or quality >= p.quality_target, "quality": quality,
            "qualityTarget": p.quality_target,
            "risksMaterialised": [{"id": r.id, "title": r.title, "day": p.risk_status[r.id]["day"],
                                   "event": p.risk_status[r.id]["event"]}
                                  for r in p.project.risks if p.risk_status[r.id]["status"] == "materialised"],
            "final": f["final"],
        }

    def health_summary(self) -> dict:
        views = self.measure_views()
        score = round(100 * sum(v["health"] for v in views) / len(views))
        best = max(views, key=lambda v: v["health"])
        worst = min(views, key=lambda v: v["health"])
        for v in views:
            v["startValue"] = round(self._start_values[v["id"]], 2)
        out = {
            "final": self.status == "complete", "overallScore": score, "rating": _rating(score),
            "measures": views, "best": best["label"], "worst": worst["label"],
            "daysElapsed": self.day, "decisionsMade": self.decisions_made,
            "eventsFired": self.events_fired,
            "openBottlenecks": len(self._bottlenecks),
        }
        if self.project:
            out["evaluation"] = self.evaluation()
        return out

    def snapshot(self) -> dict:
        summary = self.health_summary()
        proj = self.project_view()
        horizon = self.scenario.duration_days
        if proj:
            horizon = max(horizon, self.deadline, self.day, proj["forecast"]["finishDay"])
        return {
            "scenarioId": self.scenario.id, "title": self.scenario.title, "day": self.day,
            "durationDays": self.scenario.duration_days, "horizonDays": horizon, "status": self.status,
            "resetCount": self.reset_count, "settings": self.settings.to_dict(),
            "projectStatus": {"score": summary["overallScore"], "rating": summary["rating"]},
            "measures": self.measure_views(), "pendingDecision": self.pending_decision(),
            "bottlenecks": self.bottlenecks(),
            "milestones": [{"id": m.id, "label": m.label, "day": m.day, "reached": self.day >= m.day}
                           for m in self.scenario.milestones],
            "series": self.series, "feed": list(reversed(self.history[-8:])),
            "historyLength": len(self.history),
            "decisionDays": [{"number": i, "day": e["day"], "label": e["optionLabel"], "event": e["eventTitle"],
                              "eventId": e["eventId"]}
                             for i, e in enumerate((e for e in self.history if e["type"] == "decision"), 1)],
            "project": proj,
        }

    # ----- going back -------------------------------------------------------
    def actions_before_decision(self, number: int) -> list[dict]:
        """The recorded actions up to (not including) decision `number` (1 = first decision).
        Replaying them stops with that decision waiting again, so it can be made differently."""
        seen = 0
        for i, a in enumerate(self.actions):
            if a["type"] == "decision":
                seen += 1
                if seen == number:
                    return [dict(x) for x in self.actions[:i]]
        raise InvalidOptionError(f"There is no decision number {number} in this run.")

    def strategy(self) -> dict:
        """A short description of this run's choices and outcome, for comparing strategies."""
        f = self.forecast()
        return {
            "scenarioId": self.scenario.id, "title": self.settings.name or self.scenario.title,
            "day": self.day, "status": self.status, "score": self.health_summary()["overallScore"],
            "decisions": [{"day": e["day"], "event": e["eventTitle"], "option": e["optionLabel"]}
                          for e in self.history if e["type"] == "decision"],
            "forecast": f,
        }

    # ----- replay ----------------------------------------------------------
    def replay_frames(self) -> list[dict]:
        frames = [{"step": 0, "day": 0, "label": "Start of project", "measures": dict(self._start_values), "entry": None}]
        for e in self.history:
            label = e["title"] if e["type"] == "event" else f"Decision: {e['optionLabel']}"
            frames.append({"step": e["seq"], "day": e["day"], "label": label,
                           "measures": e["measuresAfter"], "entry": e})
        return frames

    @classmethod
    def replay(cls, scenario: Scenario, actions: list[dict], settings: ProjectSettings | None = None,
               reset_count: int = 0) -> "Simulation":
        """Rebuild a run from its recorded actions. Deterministic: same actions, same result."""
        sim = cls(scenario, settings)
        sim.reset_count = reset_count
        for a in actions:
            if a["type"] == "advance":
                if a["days"] > 0:
                    sim.advance(a["days"])
                else:
                    sim.actions.append(a)
            else:
                sim.submit_decision(a["eventId"], a["decisionId"], a["optionId"])
        return sim

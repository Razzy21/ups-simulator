"""The optional project model: euros, tasks with dependencies, a team, resources and risks.

Pure Python and deterministic, like the rest of the core. The engine owns one ProjectState per
run and calls `work_day` once per simulated day. The same scheduler is reused to build the
baseline plan (no events) and the forecast (no further events from today).
"""
from __future__ import annotations

import copy
import random
from dataclasses import asdict, dataclass

from .errors import InvalidSettingsError
from .scenario import Impacts, Project

COMPLEXITY = {"low": 0.8, "medium": 1.0, "high": 1.25}
HELPER_ROLES = ("Generalist",)          # people in these roles can help on any task
MAX_HORIZON = 730                       # hard stop for a run that never finishes
MC_TRIALS = 400
PAIRING_EFFICIENCY = (0.7, 0.5)         # a 2nd and 3rd person on a task add 70% and 50% of a person-day


def productivity(morale_health: float | None) -> float:
    """Work done per person-day. Normal morale (60-85% health) gives 1.0. Below 60% the team
    slows down, to 0.7 at zero morale; above 85% it speeds up, to 1.1 at full morale."""
    if morale_health is None:
        return 1.0
    h = max(0.0, min(1.0, morale_health))
    if h < 0.6:
        return round(0.7 + 0.5 * h, 4)
    if h > 0.85:
        return round(1.0 + (h - 0.85) * (0.1 / 0.15), 4)
    return 1.0


@dataclass(frozen=True)
class ProjectSettings:
    """What a player can change when creating a project from a scenario template."""
    name: str | None = None
    budget: float | None = None
    deadline_days: int | None = None
    quality_target: float | None = None
    complexity: str = "medium"
    team_size: int | None = None

    def to_dict(self) -> dict:
        return {k: v for k, v in {
            "name": self.name, "budget": self.budget, "deadlineDays": self.deadline_days,
            "qualityTarget": self.quality_target, "complexity": self.complexity, "teamSize": self.team_size,
        }.items() if v is not None}

    @classmethod
    def from_dict(cls, d: dict | None) -> "ProjectSettings":
        d = d or {}
        s = cls(name=d.get("name"), budget=d.get("budget"), deadline_days=d.get("deadlineDays"),
                quality_target=d.get("qualityTarget"), complexity=d.get("complexity") or "medium",
                team_size=d.get("teamSize"))
        s.check()
        return s

    def check(self) -> None:
        problems = []
        if self.name is not None and not (1 <= len(self.name.strip()) <= 80):
            problems.append("name must be 1 to 80 characters")
        if self.budget is not None and not (1_000 <= self.budget <= 100_000_000):
            problems.append("budget must be from 1,000 to 100,000,000")
        if self.deadline_days is not None and not (isinstance(self.deadline_days, int) and 1 <= self.deadline_days <= 365):
            problems.append("deadlineDays must be a whole number from 1 to 365")
        if self.quality_target is not None and not (0 <= self.quality_target <= 100):
            problems.append("qualityTarget must be from 0 to 100")
        if self.complexity not in COMPLEXITY:
            problems.append("complexity must be low, medium or high")
        if self.team_size is not None and not (isinstance(self.team_size, int) and 1 <= self.team_size <= 30):
            problems.append("teamSize must be a whole number from 1 to 30")
        if problems:
            raise InvalidSettingsError("; ".join(problems).capitalize() + ".", {"issues": problems})


def _money(x: float) -> float:
    return round(x, 2)


class ProjectState:
    """Everything that changes about the project during a run."""

    def __init__(self, project: Project, settings: ProjectSettings, deadline_default: int):
        self.project = project
        self.settings = settings
        self.mult = COMPLEXITY[settings.complexity]
        self.budget = float(settings.budget if settings.budget is not None else project.budget)
        self.original_budget = self.budget
        self.deadline = settings.deadline_days or deadline_default
        self.quality_target = settings.quality_target if settings.quality_target is not None else project.quality_target

        # ----- team (resized if the player asked for a different team size) -----
        members = [asdict(m) for m in project.team]
        size = settings.team_size or len(members)
        avg_cost = sum(m["daily_cost"] for m in members) / len(members)
        kept, removed = members[:size], members[size:]
        for i in range(len(members), size):
            kept.append({"id": f"extra-{i - len(members) + 1}", "name": f"Extra team member {i - len(members) + 1}",
                         "role": HELPER_ROLES[0], "daily_cost": round(avg_cost), "capacity": 1})
        self.members: dict[str, dict] = {}
        for m in kept:
            self.members[m["id"]] = {**m, "temp": False, "until": None, "absent_until": 0,
                                     "overload_days": 0, "absent_days": 0, "worked": 0.0, "available_days": 0}
        self._temp_count = 0

        # ----- tasks -----
        removed_ids = {m["id"] for m in removed}
        load: dict[str, float] = {m: 0.0 for m in self.members}
        self.tasks: dict[str, dict] = {}
        for t in project.tasks:
            effort = round(t.effort_days * self.mult, 2)
            assignee = t.assignee
            if assignee in removed_ids:
                role = next(m["role"] for m in removed if m["id"] == assignee)
                same = [mid for mid, m in self.members.items() if m["role"] == role]
                assignee = min(same or list(self.members), key=lambda mid: (load[mid], mid))
            load[assignee] += effort
            self.tasks[t.id] = {"id": t.id, "title": t.title, "effort": effort, "planned_effort": effort,
                                "done": 0.0, "assignee": assignee, "original_assignee": t.assignee,
                                "depends_on": t.depends_on, "needs": t.needs,
                                "start": None, "finish": None, "waiting_days": 0, "blocked_days": 0}
        self.reassigned = {tid: t["assignee"] for tid, t in self.tasks.items() if t["assignee"] != t["original_assignee"]}

        # ----- resources, money, risks -----
        self.stock = {r.id: r.quantity for r in project.resources}
        self.resource_info = {r.id: r for r in project.resources}
        self.shortage_days = {r.id: 0 for r in project.resources}
        self.labour_spent = 0.0
        self.unplanned_spent = 0.0
        self.ledger: list[dict] = []
        self.risk_status = {r.id: {"status": "open", "day": None, "event": None} for r in project.risks}
        self.finish_day: int | None = None
        self.today: dict = {"overloaded": [], "shortages": {}, "progressed": [], "productivity": 1.0}
        self.daily: list[dict] = [{"day": 0, "spent": 0.0, "work": 0.0}]

    # ----- read helpers -----------------------------------------------------
    @property
    def spent(self) -> float:
        return _money(self.labour_spent + self.unplanned_spent)

    @property
    def total_effort(self) -> float:
        return sum(t["effort"] for t in self.tasks.values())

    @property
    def work_done(self) -> float:
        return sum(min(t["done"], t["effort"]) for t in self.tasks.values())

    @property
    def finished(self) -> bool:
        return all(self._is_done(t) for t in self.tasks.values())

    @staticmethod
    def _is_done(t: dict) -> bool:
        return t["done"] >= t["effort"] - 1e-9

    def member_name(self, mid: str) -> str:
        m = self.members.get(mid)
        return m["name"] if m else mid

    def _active(self, m: dict, day: int) -> bool:
        return (m["until"] is None or day <= m["until"]) and m["absent_until"] < day

    def _on_payroll(self, m: dict, day: int) -> bool:
        return m["until"] is None or day <= m["until"]

    # ----- impacts ----------------------------------------------------------
    def apply(self, imp: Impacts, day: int, source: str, from_tomorrow: bool = False) -> list[dict]:
        """Apply real-world impacts from an event or a decision. Returns readable lines for the log.

        Events happen at the start of a day, before work. Decisions are taken after that day's work,
        so their absences and temporary staff start the next day (`from_tomorrow`)."""
        out: list[dict] = []
        start = day + 1 if from_tomorrow else day
        if imp.cost:
            cost = _money(imp.cost * self.mult)
            self.unplanned_spent += cost
            self.ledger.append({"day": day, "amount": cost, "note": source})
            out.append({"kind": "cost", "value": cost,
                        "text": (f"Unplanned cost {self.project.currency} {cost:,.0f}" if cost > 0
                                 else f"Saving {self.project.currency} {-cost:,.0f}")})
        if imp.budget_change:
            self.budget = max(0.0, self.budget + imp.budget_change)
            out.append({"kind": "budget", "value": imp.budget_change,
                        "text": f"Budget {'increased' if imp.budget_change > 0 else 'cut'} by "
                                f"{self.project.currency} {abs(imp.budget_change):,.0f}"})
        for tid, days in imp.delays:
            t = self.tasks[tid]
            days = round(days * self.mult, 2)
            was_done = self._is_done(t)
            t["effort"] = round(max(t["done"] if days < 0 else 0.1, t["effort"] + days, 0.1), 2)
            if days > 0 and was_done:
                t["finish"] = None
                self.finish_day = None
                text = f"{t['title']}: reopened for {days:g} days of rework"
            elif days > 0:
                text = f"{t['title']}: +{days:g} work days"
            else:
                text = f"{t['title']}: {days:g} work days (faster)"
                if self._is_done(t) and t["finish"] is None:
                    t["finish"] = day
            out.append({"kind": "delay", "value": days, "task": tid, "text": text})
        for mid, days in imp.absences:
            m = self.members.get(mid)
            if m is None:          # removed by a smaller team size: nobody to be absent
                continue
            m["absent_until"] = max(m["absent_until"], start + days - 1)
            out.append({"kind": "absence", "value": days, "member": mid, "text": f"{m['name']} away for {days} day(s)"})
        for rid, delta in imp.resources:
            self.stock[rid] = max(0, self.stock[rid] + delta)
            r = self.resource_info[rid]
            out.append({"kind": "resource", "value": delta, "resource": rid,
                        "text": f"{r.label} {'+' if delta > 0 else ''}{delta} {r.unit}".strip()})
        for s in imp.add_staff:
            self._temp_count += 1
            mid = f"temp-{self._temp_count}"
            self.members[mid] = {"id": mid, "name": s["name"], "role": s["role"], "daily_cost": s["dailyCost"],
                                 "capacity": 1, "temp": True, "until": start + s["days"] - 1, "absent_until": 0,
                                 "overload_days": 0, "absent_days": 0, "worked": 0.0, "available_days": 0}
            out.append({"kind": "staff", "value": s["days"], "member": mid,
                        "text": f"{s['name']} ({s['role']}) joins for {s['days']} day(s)"})
        if self.finished and self.finish_day is None and self.tasks:
            self.finish_day = day
        return out

    # ----- the scheduler ----------------------------------------------------
    def _ready(self) -> list[dict]:
        """Tasks that can be worked on today. Work already started carries on even if a task it
        depends on is reopened for rework."""
        return [t for t in self.tasks.values()
                if not self._is_done(t) and (t["start"] is not None or all(self._is_done(self.tasks[d]) for d in t["depends_on"]))]

    def work_day(self, day: int, prod: float) -> None:
        """Simulate one working day: pay the team, then let people progress ready tasks."""
        if self.finish_day is not None or not self.tasks:
            self.today = {"overloaded": [], "shortages": {}, "progressed": [], "productivity": prod}
            self.daily.append({"day": day, "spent": self.spent, "work": self.work_done})
            return
        for m in self.members.values():
            if self._on_payroll(m, day):
                self.labour_spent += m["daily_cost"]
                if m["absent_until"] >= day:
                    m["absent_days"] += 1
                else:
                    m["available_days"] += 1

        free = {mid: m["capacity"] for mid, m in self.members.items() if self._active(m, day)}
        ready = self._ready()
        demand: dict[str, int] = {}
        for t in ready:
            demand[t["assignee"]] = demand.get(t["assignee"], 0) + 1
        in_use = {rid: 0 for rid in self.stock}
        shortages: dict[str, list[str]] = {}
        progressed: list[str] = []

        def resources_rate(t: dict) -> float:
            """1.0 = full speed. Too little equipment slows a task down; none at all (or missing
            material) blocks it. Returns 0 when the task cannot run today."""
            rate = 1.0
            for rid, q in t["needs"]:
                kind = self.resource_info[rid].kind
                if kind == "equipment":
                    free_units = max(0, self.stock[rid] - in_use[rid])
                    if free_units < q:
                        shortages.setdefault(rid, []).append(t["id"])
                        rate = min(rate, free_units / q)
                elif t["start"] is None and self.stock[rid] < q:
                    shortages.setdefault(rid, []).append(t["id"])
                    rate = 0.0
            return rate

        def can_help(mid: str, t: dict) -> bool:
            role = self.members[t["assignee"]]["role"] if t["assignee"] in self.members else None
            return self.members[mid]["role"] == role or self.members[mid]["role"] in HELPER_ROLES

        def work(t: dict, mid: str, rate: float = 1.0) -> None:
            if t["start"] is None:
                t["start"] = day
                for rid, q in t["needs"]:
                    if self.resource_info[rid].kind == "material":
                        self.stock[rid] -= q
            for rid, q in t["needs"]:
                if self.resource_info[rid].kind == "equipment":
                    in_use[rid] += min(q, max(0, self.stock[rid] - in_use[rid]))
            amount = min(prod * rate, t["effort"] - t["done"])
            t["done"] = round(t["done"] + amount, 4)
            self.members[mid]["worked"] += amount
            free[mid] -= 1
            progressed.append(t["id"])
            if self._is_done(t):
                t["finish"] = day

        left = []
        def attempt(t: dict, mid: str) -> None:
            rate = resources_rate(t)
            if rate > 0:
                work(t, mid, rate)
            else:
                t["blocked_days"] += 1

        for t in ready:                              # pass 1: people work on their own tasks
            if free.get(t["assignee"], 0) > 0:
                attempt(t, t["assignee"])
            else:
                left.append(t)
        for t in left:                               # pass 2: free colleagues take waiting tasks
            helper = next((mid for mid, n in free.items() if n > 0 and can_help(mid, t)), None)
            if helper is None:
                t["waiting_days"] += 1
            else:
                attempt(t, helper)
        for eff in PAIRING_EFFICIENCY:                # pass 3: idle colleagues pair up on started work
            for t in [self.tasks[tid] for tid in dict.fromkeys(progressed)]:
                if self._is_done(t):
                    continue
                helper = next((mid for mid, n in free.items() if n > 0 and can_help(mid, t)), None)
                if helper is not None:
                    amount = min(prod * eff, t["effort"] - t["done"])
                    t["done"] = round(t["done"] + amount, 4)
                    self.members[helper]["worked"] += amount
                    free[helper] -= 1
                    if self._is_done(t):
                        t["finish"] = day

        overloaded = []
        for mid, n in demand.items():
            m = self.members.get(mid)
            if m and self._active(m, day) and n > m["capacity"]:
                m["overload_days"] += 1
                overloaded.append(mid)
        for rid in shortages:
            self.shortage_days[rid] += 1
        self.today = {"overloaded": overloaded, "shortages": shortages, "progressed": progressed, "productivity": prod}
        if self.finished:
            self.finish_day = day
        self.daily.append({"day": day, "spent": self.spent, "work": round(self.work_done, 4)})

    # ----- risks ------------------------------------------------------------
    def risk_materialised(self, risk_id: str, day: int, event_title: str) -> None:
        st = self.risk_status.get(risk_id)
        if st and st["status"] == "open":
            st.update(status="materialised", day=day, event=event_title)

    def open_risks(self):
        return [r for r in self.project.risks if self.risk_status[r.id]["status"] == "open"]

    # ----- simulations of the future --------------------------------------
    def run_forward(self, day: int, prod_for, limit: int = MAX_HORIZON) -> "ProjectState":
        """Copy of this state, worked forward with no further events until the tasks are done."""
        sim = copy.deepcopy(self)
        d = day
        while sim.finish_day is None and d < limit:
            d += 1
            sim.work_day(d, prod_for(d))
        return sim

    def remaining_burn(self, day: int) -> float:
        return sum(m["daily_cost"] for m in self.members.values() if m["until"] is None or m["until"] > day)


def build_baseline(project: Project, settings: ProjectSettings, deadline_default: int, prod: float) -> dict:
    """The plan: the same project worked with no events and steady morale."""
    st = ProjectState(project, settings, deadline_default)
    plan = st.run_forward(0, lambda _d: prod)
    total = plan.total_effort or 1.0
    return {
        "finishDay": plan.finish_day, "cost": plan.spent,
        "work": [round(p["work"] / total, 4) for p in plan.daily],     # planned fraction done, by day
        "spent": [p["spent"] for p in plan.daily],
        "taskFinish": {tid: t["finish"] for tid, t in plan.tasks.items()},
        "taskStart": {tid: t["start"] for tid, t in plan.tasks.items()},
    }


def critical_path(state: ProjectState) -> list[str]:
    """Longest chain of remaining work through the dependency graph (task ids, in order)."""
    memo: dict[str, tuple[float, list[str]]] = {}

    def longest(tid: str) -> tuple[float, list[str]]:
        if tid in memo:
            return memo[tid]
        t = state.tasks[tid]
        rem = max(0.0, t["effort"] - t["done"])
        best = (0.0, [])
        for dep in t["depends_on"]:
            cand = longest(dep)
            if cand[0] > best[0]:
                best = cand
        memo[tid] = (best[0] + rem, best[1] + [tid])
        return memo[tid]

    if not state.tasks:
        return []
    length, path = max((longest(t) for t in state.tasks), key=lambda x: x[0])
    return [tid for tid in path if not state._is_done(state.tasks[tid])] if length > 0 else []


def success_probability(*, seed: str, finish: int, deadline: int, cost: float, budget: float,
                        quality: float, target: float, open_risks, remaining_days: int, mult: float) -> dict:
    """Monte Carlo over the risks that have not happened yet. Seeded, so it is repeatable."""
    rng = random.Random(seed)
    on_time = in_budget = good = success = 0
    for _ in range(MC_TRIALS):
        f, c, q = float(finish), cost, quality
        for r in open_risks:
            if rng.random() < r.likelihood * 0.12:
                f += r.impact * 1.5 * mult
                c += r.impact * 0.012 * budget
                q -= r.impact * 1.2
        f += rng.gauss(0, 0.5 + 0.06 * remaining_days)
        c *= 1 + rng.gauss(0, 0.02)
        q += rng.gauss(0, 2)
        a, b, g = f <= deadline + 0.5, c <= budget, q >= target
        on_time += a
        in_budget += b
        good += g
        success += a and b and g
    pct = lambda n: round(100 * n / MC_TRIALS)
    return {"success": pct(success), "onTime": pct(on_time), "withinBudget": pct(in_budget), "quality": pct(good)}

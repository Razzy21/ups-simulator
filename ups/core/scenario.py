"""Scenario model and loading. Scenarios are JSON data only; nothing in them is ever executed."""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path

from .errors import ScenarioValidationError
from .validation import validate_scenario_data

MAX_SCENARIO_BYTES = 256 * 1024


@dataclass(frozen=True)
class Effect:
    measure: str
    delta: float


@dataclass(frozen=True)
class Measure:
    id: str
    label: str
    initial: float
    min: float
    max: float
    unit: str = ""
    higher_is_better: bool = True
    daily_drift: float = 0.0


@dataclass(frozen=True)
class Milestone:
    id: str
    label: str
    day: int


@dataclass(frozen=True)
class Impacts:
    """Real-world consequences in the optional project model (euros, work days, people, stock)."""
    cost: float = 0.0                              # unplanned spend (negative = a saving)
    budget_change: float = 0.0                     # budget cut (negative) or extension
    delays: tuple[tuple[str, float], ...] = ()     # (task id, extra work days; negative = speed-up)
    absences: tuple[tuple[str, int], ...] = ()     # (member id, days away)
    resources: tuple[tuple[str, int], ...] = ()    # (resource id, change in quantity)
    add_staff: tuple[dict, ...] = ()               # temporary helpers: name, role, dailyCost, days

    @property
    def empty(self) -> bool:
        return not (self.cost or self.budget_change or self.delays or self.absences or self.resources or self.add_staff)


NO_IMPACTS = Impacts()


def _impacts(d) -> Impacts:
    if not d:
        return NO_IMPACTS
    return Impacts(
        cost=float(d.get("cost", 0)), budget_change=float(d.get("budgetChange", 0)),
        delays=tuple((x["task"], float(x["days"])) for x in d.get("delays", [])),
        absences=tuple((x["member"], int(x["days"])) for x in d.get("absences", [])),
        resources=tuple((x["resource"], int(x["delta"])) for x in d.get("resources", [])),
        add_staff=tuple({"name": x["name"], "role": x["role"], "dailyCost": float(x["dailyCost"]),
                         "days": int(x["days"])} for x in d.get("addStaff", [])),
    )


@dataclass(frozen=True)
class Option:
    id: str
    label: str
    tradeoff: str
    effects: tuple[Effect, ...]
    resolves: tuple[str, ...] = ()
    impacts: Impacts = NO_IMPACTS
    triggers: tuple[tuple[str, int | None], ...] = ()   # (event id, days from now or None = its own day)
    cancels: tuple[str, ...] = ()                       # future events this choice prevents


@dataclass(frozen=True)
class Decision:
    id: str
    prompt: str
    options: tuple[Option, ...]


@dataclass(frozen=True)
class Event:
    id: str
    day: int
    title: str
    description: str
    effects: tuple[Effect, ...] = ()
    bottleneck: str | None = None
    decision_id: str | None = None
    risk: str | None = None
    impacts: Impacts = NO_IMPACTS
    conditional: bool = False            # only happens when a decision triggers it


@dataclass(frozen=True)
class TeamMember:
    id: str
    name: str
    role: str
    daily_cost: float
    capacity: int = 1


@dataclass(frozen=True)
class Resource:
    id: str
    label: str
    kind: str          # "equipment" (held while a task runs) or "material" (used up when a task starts)
    quantity: int
    unit: str = ""


@dataclass(frozen=True)
class Task:
    id: str
    title: str
    effort_days: float
    assignee: str
    depends_on: tuple[str, ...] = ()
    needs: tuple[tuple[str, int], ...] = ()


@dataclass(frozen=True)
class Risk:
    id: str
    title: str
    category: str
    likelihood: int    # 1 (rare) .. 5 (almost certain)
    impact: int        # 1 (minor) .. 5 (severe)
    mitigation: str

    @property
    def score(self) -> int:
        return self.likelihood * self.impact


@dataclass(frozen=True)
class Project:
    type: str
    currency: str
    budget: float
    quality_target: float
    team: tuple[TeamMember, ...]
    resources: tuple[Resource, ...]
    tasks: tuple[Task, ...]
    risks: tuple[Risk, ...]

    @classmethod
    def from_dict(cls, d: dict) -> "Project":
        return cls(
            type=d["type"], currency=d.get("currency", "EUR"), budget=float(d["budget"]),
            quality_target=float(d["qualityTarget"]),
            team=tuple(TeamMember(m["id"], m["name"], m["role"], float(m["dailyCost"]), m.get("capacity", 1))
                       for m in d["team"]),
            resources=tuple(Resource(r["id"], r["label"], r["kind"], r["quantity"], r.get("unit", ""))
                            for r in d.get("resources", [])),
            tasks=tuple(Task(t["id"], t["title"], float(t["effortDays"]), t["assignee"],
                             tuple(t.get("dependsOn", [])), tuple((n["resource"], n["quantity"]) for n in t.get("needs", [])))
                        for t in d["tasks"]),
            risks=tuple(Risk(r["id"], r["title"], r["category"], r["likelihood"], r["impact"], r["mitigation"])
                        for r in d.get("risks", [])),
        )


def _effects(items) -> tuple[Effect, ...]:
    return tuple(Effect(e["measure"], float(e["delta"])) for e in items)


@dataclass
class Scenario:
    id: str
    title: str
    description: str
    duration_days: int
    assumptions: tuple[str, ...]
    measures: tuple[Measure, ...]
    milestones: tuple[Milestone, ...]
    events: tuple[Event, ...]
    decisions: tuple[Decision, ...]
    project: Project | None = None
    _events: dict = field(init=False, repr=False)
    _decisions: dict = field(init=False, repr=False)
    _measures: dict = field(init=False, repr=False)

    def __post_init__(self):
        self._events = {e.id: e for e in self.events}
        self._decisions = {d.id: d for d in self.decisions}
        self._measures = {m.id: m for m in self.measures}

    def event(self, event_id: str) -> Event:
        return self._events[event_id]

    def decision(self, decision_id: str) -> Decision:
        return self._decisions[decision_id]

    def measure(self, measure_id: str) -> Measure:
        return self._measures[measure_id]

    def events_on(self, day: int) -> list[Event]:
        """Scheduled (non-conditional) events of a day, in file order."""
        return [e for e in self.events if e.day == day and not e.conditional]

    @classmethod
    def from_dict(cls, d: dict) -> "Scenario":
        """Build from data that has ALREADY passed validation."""
        return cls(
            id=d["id"],
            title=d["title"],
            description=d["description"],
            duration_days=d["durationDays"],
            assumptions=tuple(d["assumptions"]),
            measures=tuple(
                Measure(
                    id=m["id"], label=m["label"], initial=float(m["initial"]), min=float(m["min"]),
                    max=float(m["max"]), unit=m.get("unit", ""),
                    higher_is_better=m.get("higherIsBetter", True), daily_drift=float(m.get("dailyDrift", 0)),
                )
                for m in d["measures"]
            ),
            milestones=tuple(Milestone(m["id"], m["label"], m["day"]) for m in d["milestones"]),
            events=tuple(
                Event(
                    id=e["id"], day=e["day"], title=e["title"], description=e["description"],
                    effects=_effects(e.get("effects", [])), bottleneck=e.get("bottleneck"),
                    decision_id=e.get("decisionId"), risk=e.get("risk"), impacts=_impacts(e.get("impacts")),
                    conditional=bool(e.get("conditional", False)),
                )
                for e in d["events"]
            ),
            decisions=tuple(
                Decision(
                    id=dec["id"], prompt=dec["prompt"],
                    options=tuple(
                        Option(
                            id=o["id"], label=o["label"], tradeoff=o["tradeoff"],
                            effects=_effects(o["effects"]), resolves=tuple(o.get("resolves", [])),
                            impacts=_impacts(o.get("impacts")),
                            triggers=tuple((x["event"], x.get("afterDays")) for x in o.get("triggers", [])),
                            cancels=tuple(o.get("cancels", [])),
                        )
                        for o in dec["options"]
                    ),
                )
                for dec in d["decisions"]
            ),
            project=Project.from_dict(d["project"]) if d.get("project") else None,
        )

    def public_info(self) -> dict:
        """What a player may see before starting: no events or decisions (no spoilers)."""
        return {
            "id": self.id,
            "title": self.title,
            "description": self.description,
            "durationDays": self.duration_days,
            "assumptions": list(self.assumptions),
            "measures": [
                {"id": m.id, "label": m.label, "unit": m.unit, "min": m.min, "max": m.max,
                 "initial": m.initial, "higherIsBetter": m.higher_is_better}
                for m in self.measures
            ],
            "milestones": [{"id": m.id, "label": m.label, "day": m.day} for m in self.milestones],
            "project": self._public_project(),
        }

    def _public_project(self) -> dict | None:
        """The plan a project manager would have on day 0: budget, team, tasks, risk register. No events."""
        p = self.project
        if p is None:
            return None
        return {
            "type": p.type, "currency": p.currency, "budget": p.budget, "qualityTarget": p.quality_target,
            "deadlineDays": self.duration_days,
            "team": [{"id": m.id, "name": m.name, "role": m.role, "dailyCost": m.daily_cost} for m in p.team],
            "tasks": [{"id": t.id, "title": t.title, "effortDays": t.effort_days, "assignee": t.assignee,
                       "dependsOn": list(t.depends_on)} for t in p.tasks],
            "resources": [{"id": r.id, "label": r.label, "kind": r.kind, "quantity": r.quantity, "unit": r.unit}
                          for r in p.resources],
            "risks": [{"id": r.id, "title": r.title, "category": r.category, "likelihood": r.likelihood,
                       "impact": r.impact, "mitigation": r.mitigation} for r in p.risks],
        }


def parse_scenario(data) -> Scenario:
    issues = validate_scenario_data(data)
    if issues:
        raise ScenarioValidationError(issues)
    return Scenario.from_dict(data)


def _reject_constant(name):
    raise ValueError(f"{name} is not allowed in JSON")


def _no_duplicate_keys(pairs):
    out = {}
    for k, v in pairs:
        if k in out:
            raise ValueError(f"duplicate key '{k}'")
        out[k] = v
    return out


def load_scenario_file(path) -> Scenario:
    path = Path(path)
    name = path.name
    if path.stat().st_size > MAX_SCENARIO_BYTES:
        raise ScenarioValidationError(
            [{"path": "(file)", "message": f"file is larger than {MAX_SCENARIO_BYTES // 1024} KB"}], source=name)
    try:
        data = json.loads(
            path.read_text(encoding="utf-8"),
            parse_constant=_reject_constant, object_pairs_hook=_no_duplicate_keys,
        )
    except json.JSONDecodeError as e:
        raise ScenarioValidationError(
            [{"path": "(file)", "message": f"not valid JSON: {e.msg} at line {e.lineno}, column {e.colno}"}],
            source=name) from None
    except (ValueError, RecursionError, UnicodeDecodeError) as e:
        raise ScenarioValidationError([{"path": "(file)", "message": f"cannot be read: {e}"}], source=name) from None
    try:
        return parse_scenario(data)
    except ScenarioValidationError as e:
        raise ScenarioValidationError(e.issues, source=name) from None


def load_scenarios_dir(directory) -> dict[str, Scenario]:
    """Load every *.json file in a directory. Reports problems from all files together."""
    directory = Path(directory)
    scenarios: dict[str, Scenario] = {}
    issues: list[dict] = []
    for p in sorted(directory.glob("*.json")):
        try:
            sc = load_scenario_file(p)
        except ScenarioValidationError as e:
            issues += [{"path": f"{p.name}: {i['path']}", "message": i["message"]} for i in e.issues]
            continue
        if sc.id in scenarios:
            issues.append({"path": f"{p.name}: id", "message": f"scenario id '{sc.id}' is already used by another file"})
        else:
            scenarios[sc.id] = sc
    if not scenarios and not issues:
        issues.append({"path": str(directory), "message": "no scenario files (*.json) found"})
    if issues:
        raise ScenarioValidationError(issues)
    return scenarios

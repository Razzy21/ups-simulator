import copy

import pytest

from ups.core import Simulation, parse_scenario

TINY = {
    "schemaVersion": "1.0.0", "id": "tiny", "title": "Tiny", "description": "Small test scenario.",
    "durationDays": 5, "assumptions": ["Test only."],
    "measures": [
        {"id": "schedule", "label": "Schedule", "initial": 50, "min": 0, "max": 100, "dailyDrift": -1},
        {"id": "budget", "label": "Budget", "initial": 50, "min": 0, "max": 100},
        {"id": "quality", "label": "Quality", "initial": 50, "min": 0, "max": 100},
        {"id": "morale", "label": "Morale", "initial": 95, "min": 0, "max": 100},
    ],
    "milestones": [{"id": "mid", "label": "Midpoint", "day": 3}],
    "events": [
        {"id": "e1", "day": 2, "title": "Problem", "description": "Something broke.",
         "effects": [{"measure": "quality", "delta": -10}], "bottleneck": "Broken thing", "decisionId": "d1"},
        {"id": "e2", "day": 4, "title": "Good news", "description": "A win.",
         "effects": [{"measure": "morale", "delta": 20}]},
    ],
    "decisions": [{"id": "d1", "prompt": "What now?", "options": [
        {"id": "fix", "label": "Fix", "tradeoff": "Slow.", "effects": [{"measure": "quality", "delta": 15}, {"measure": "schedule", "delta": -5}], "resolves": ["e1"]},
        {"id": "ignore", "label": "Ignore", "tradeoff": "Fast.", "effects": [{"measure": "schedule", "delta": 2}]},
    ]}],
}


def tiny_data():
    return copy.deepcopy(TINY)


@pytest.fixture
def tiny():
    return parse_scenario(tiny_data())


@pytest.fixture
def sim(tiny):
    return Simulation(tiny)


# A small scenario with the project model: 3 people, 4 tasks, one machine, two risks.
PROJ = {
    "schemaVersion": "1.0.0", "id": "proj", "title": "Proj", "description": "Project model test.",
    "durationDays": 10, "assumptions": ["Test only."],
    "project": {
        "type": "hardware", "currency": "EUR", "budget": 10000, "qualityTarget": 50,
        "team": [
            {"id": "ana", "name": "Ana", "role": "Engineer", "dailyCost": 300},
            {"id": "ben", "name": "Ben", "role": "Engineer", "dailyCost": 300},
            {"id": "cy", "name": "Cy", "role": "QA", "dailyCost": 200},
        ],
        "resources": [{"id": "rig", "label": "Test rig", "kind": "equipment", "quantity": 1},
                      {"id": "steel", "label": "Steel", "kind": "material", "unit": "kg", "quantity": 10}],
        "tasks": [
            {"id": "design", "title": "Design", "effortDays": 2, "assignee": "ana"},
            {"id": "build", "title": "Build", "effortDays": 3, "assignee": "ana", "dependsOn": ["design"],
             "needs": [{"resource": "steel", "quantity": 10}]},
            {"id": "tool", "title": "Tooling", "effortDays": 2, "assignee": "ben"},
            {"id": "test", "title": "Test", "effortDays": 2, "assignee": "cy", "dependsOn": ["build", "tool"],
             "needs": [{"resource": "rig", "quantity": 1}]},
        ],
        "risks": [
            {"id": "late-steel", "title": "Steel delivery late", "category": "supplier", "likelihood": 3, "impact": 3,
             "mitigation": "Order early."},
            {"id": "rig-break", "title": "Rig breaks", "category": "technical", "likelihood": 2, "impact": 4,
             "mitigation": "Keep a spare."},
        ],
    },
    "measures": [
        {"id": "schedule", "label": "Schedule", "initial": 70, "min": 0, "max": 100},
        {"id": "budget", "label": "Budget", "initial": 70, "min": 0, "max": 100},
        {"id": "quality", "label": "Quality", "initial": 60, "min": 0, "max": 100},
        {"id": "morale", "label": "Morale", "initial": 75, "min": 0, "max": 100},
    ],
    "milestones": [{"id": "done", "label": "Done", "day": 10}],
    "events": [
        {"id": "supplier", "day": 2, "title": "Supplier problem", "description": "Steel is short.",
         "risk": "late-steel", "effects": [{"measure": "schedule", "delta": -5}],
         "impacts": {"cost": 500, "delays": [{"task": "design", "days": 1}]}, "decisionId": "d1"},
    ],
    "decisions": [{"id": "d1", "prompt": "What now?", "options": [
        {"id": "rush", "label": "Rush order", "tradeoff": "Costs money.", "effects": [{"measure": "budget", "delta": -5}],
         "impacts": {"cost": 1000, "delays": [{"task": "design", "days": -1}]}},
        {"id": "wait", "label": "Wait", "tradeoff": "Slower.", "effects": [{"measure": "schedule", "delta": -3}],
         "impacts": {"absences": [{"member": "ana", "days": 2}]}},
        {"id": "help", "label": "Hire help", "tradeoff": "A contractor.", "effects": [{"measure": "morale", "delta": 2}],
         "impacts": {"addStaff": [{"name": "Contractor", "role": "Engineer", "dailyCost": 400, "days": 3}]}},
    ]}],
}


def proj_data():
    return copy.deepcopy(PROJ)


@pytest.fixture
def proj():
    return parse_scenario(proj_data())

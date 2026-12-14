"""Bring your own project: the scenario builder tools and user-made scenarios."""
import copy
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ups.api.app import create_app
from ups.api.settings import Settings
from ups.core import Simulation, parse_scenario
from ups.core.builder import check_draft, generate_events, new_draft, plan_preview

ROOT = Path(__file__).resolve().parents[1]


def my_project():
    d = new_draft()
    d["title"] = "Student club website"
    d["durationDays"] = 20
    d["milestones"] = [{"id": "launch", "label": "Launch", "day": 20}]
    p = d["project"]
    p["type"] = "software"
    p["budget"] = 30000
    p["team"] = [{"id": "lead", "name": "Ana", "role": "Management", "dailyCost": 300},
                 {"id": "dev", "name": "Ben", "role": "Developer", "dailyCost": 350},
                 {"id": "dev2", "name": "Cy", "role": "Developer", "dailyCost": 350}]
    p["tasks"] = [{"id": "plan", "title": "Plan", "effortDays": 2, "assignee": "lead"},
                  {"id": "build", "title": "Build pages", "effortDays": 8, "assignee": "dev", "dependsOn": ["plan"]},
                  {"id": "forms", "title": "Sign-up forms", "effortDays": 5, "assignee": "dev2", "dependsOn": ["plan"]},
                  {"id": "test", "title": "Test", "effortDays": 3, "assignee": "lead", "dependsOn": ["build", "forms"]}]
    p["risks"] = [{"id": "host", "title": "Hosting provider is late", "category": "supplier", "likelihood": 3,
                   "impact": 3, "mitigation": "Book hosting early."},
                  {"id": "exams", "title": "Exams take people away", "category": "staff", "likelihood": 4,
                   "impact": 3, "mitigation": "Plan around exam weeks."}]
    return d


# ----- core tools ---------------------------------------------------------------------
def test_new_draft_needs_events_only():
    r = check_draft(new_draft())
    assert not r["valid"] and r["needsEvents"]
    assert {i["path"] for i in r["issues"]} == {"events", "decisions"}


def test_plan_preview():
    p = plan_preview(my_project())
    assert p["ok"] and p["finishDay"] < 20 and p["cost"] > 0
    assert any(t["critical"] for t in p["tasks"])


def test_plan_preview_warns_when_impossible():
    d = my_project()
    d["project"]["tasks"][1]["effortDays"] = 40
    p = plan_preview(d)
    assert p["ok"] and any("after the deadline" in w for w in p["warnings"])


def test_plan_preview_reports_broken_references():
    d = my_project()
    d["project"]["tasks"][1]["assignee"] = "ghost"
    p = plan_preview(d)
    assert not p["ok"] and p["issues"][0]["path"] == "project.tasks[1].assignee"


@pytest.mark.parametrize("seed", [1, 2, 3])
def test_generated_events_make_a_playable_scenario(seed):
    d = my_project()
    g = generate_events(d, count=5, seed=seed)
    assert g["ok"] and g["issues"] == [] and len(g["events"]) == 5
    d["events"], d["decisions"] = g["events"], g["decisions"]
    sim = Simulation(parse_scenario(d))
    while sim.status != "complete":
        if sim.status == "awaitingDecision":
            pd = sim.pending_decision()
            sim.submit_decision(pd["eventId"], pd["decisionId"], pd["options"][1]["id"])
        else:
            sim.advance_to_next_event()
    assert sim.decisions_made == 5


def test_generated_events_use_the_users_risks_and_are_repeatable():
    d = my_project()
    g1, g2 = generate_events(d, 4, 7), generate_events(d, 4, 7)
    assert g1 == g2
    assert {"host", "exams"} <= {e.get("risk") for e in g1["events"]}
    assert generate_events(d, 4, 8)["events"] != g1["events"]


def test_generate_keeps_user_written_events():
    d = my_project()
    d["events"] = [{"id": "kickoff", "day": 1, "title": "Kick-off", "description": "Go.", "effects": [{"measure": "morale", "delta": 2}]}]
    g = generate_events(d, 3, 1)
    assert g["issues"] == []            # validated together with the user's own events


@pytest.mark.parametrize("f", sorted((ROOT / "scenarios").glob("*.json")), ids=lambda f: f.stem)
def test_generator_works_on_every_bundled_project(f):
    d = json.loads(f.read_text())
    d["events"], d["decisions"] = [], []
    g = generate_events(d, 6, 1)
    assert g["ok"] and g["issues"] == []


def test_tools_survive_garbage():
    assert plan_preview({"x": 1})["ok"] is False
    assert generate_events("nope")["ok"] is False


# ----- API ---------------------------------------------------------------------------
@pytest.fixture
def client():
    return TestClient(create_app(Settings(rate_limit_per_minute=0)))


def complete(d):
    g = generate_events(d, 4, 1)
    d["events"], d["decisions"] = g["events"], g["decisions"]
    return d


def test_api_tools(client):
    d = client.get("/api/scenario-tools/new-draft").json()["scenario"]
    assert client.post("/api/scenario-tools/check", json={"scenario": d}).json()["needsEvents"]
    plan = client.post("/api/scenario-tools/plan", json={"scenario": my_project()}).json()
    assert plan["ok"] and plan["finishDay"]
    gen = client.post("/api/scenario-tools/generate-events", json={"scenario": my_project(), "count": 3, "seed": 2}).json()
    assert gen["ok"] and len(gen["events"]) == 3
    assert client.post("/api/scenario-tools/generate-events", json={"scenario": my_project(), "count": 50}).status_code == 422


def test_create_play_edit_delete_custom_scenario(client):
    r = client.post("/api/custom-scenarios", json={"scenario": complete(my_project())})
    assert r.status_code == 201
    sid = r.json()["scenarioId"]
    assert sid.startswith("my-student-club-website-")
    listed = {s["id"]: s for s in client.get("/api/scenarios").json()["scenarios"]}
    assert listed[sid]["custom"] and not listed["website-redesign"]["custom"]

    run = client.post("/api/runs", json={"scenarioId": sid}).json()
    assert run["project"]["name"] == "Student club website"

    src = client.get(f"/api/scenarios/{sid}/source").json()["scenario"]
    src["title"] = "Club website v2"
    assert client.put(f"/api/custom-scenarios/{sid}", json={"scenario": src}).json()["title"] == "Club website v2"
    assert client.get(f"/api/scenarios/{sid}").json()["title"] == "Club website v2"

    assert client.delete(f"/api/custom-scenarios/{sid}").status_code == 204
    assert client.get(f"/api/scenarios/{sid}").status_code == 404


def test_invalid_custom_scenario_lists_problems(client):
    d = my_project()                      # no events yet
    r = client.post("/api/custom-scenarios", json={"scenario": d})
    assert r.status_code == 400 and r.json()["error"]["code"] == "invalid_scenario"
    assert {i["path"] for i in r.json()["error"]["details"]["issues"]} == {"events", "decisions"}


def test_builtins_are_read_only_but_usable_as_templates(client):
    src = client.get("/api/scenarios/website-redesign/source").json()
    assert not src["custom"] and src["scenario"]["events"]
    assert client.put("/api/custom-scenarios/website-redesign", json={"scenario": src["scenario"]}).status_code == 403
    assert client.delete("/api/custom-scenarios/website-redesign").status_code == 403
    copy_ = copy.deepcopy(src["scenario"])
    copy_["title"] = "My take on the website"
    r = client.post("/api/custom-scenarios", json={"scenario": copy_})
    assert r.status_code == 201 and r.json()["scenarioId"] != "website-redesign"


def test_big_scenarios_allowed_only_on_builder_routes(client):
    big = complete(my_project())
    big["assumptions"] = ["x" * 500] * 20                     # about 10 KB+ of text
    assert client.post("/api/custom-scenarios", json={"scenario": big}).status_code == 201
    r = client.post("/api/runs", content=b"{" + b" " * 20_000 + b"}", headers={"Content-Type": "application/json"})
    assert r.status_code == 413


def test_custom_scenarios_survive_restart(tmp_path):
    db = str(tmp_path / "ups.sqlite3")
    c1 = TestClient(create_app(Settings(rate_limit_per_minute=0, db_path=db)))
    sid = c1.post("/api/custom-scenarios", json={"scenario": complete(my_project())}).json()["scenarioId"]
    rid = c1.post("/api/runs", json={"scenarioId": sid}).json()["runId"]
    c1.post(f"/api/runs/{rid}/advance", json={"days": 2})
    c2 = TestClient(create_app(Settings(rate_limit_per_minute=0, db_path=db)))
    assert c2.get(f"/api/scenarios/{sid}").status_code == 200
    assert c2.get(f"/api/runs/{rid}").json()["day"] == 2

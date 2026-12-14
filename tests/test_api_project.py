"""API: project creation, saved projects, the SQLite store, advice and strategy comparison."""
import pytest
from fastapi.testclient import TestClient

from ups.api.app import create_app
from ups.api.settings import Settings


@pytest.fixture
def client():
    return TestClient(create_app(Settings(rate_limit_per_minute=0)))


def first_decision(client, rid):
    return client.post(f"/api/runs/{rid}/advance", json={"untilNextEvent": True}).json()["pendingDecision"]


def test_scenarios_show_project_info(client):
    items = {s["id"]: s for s in client.get("/api/scenarios").json()["scenarios"]}
    assert items["mobile-app-release"]["budget"] == 84000 and items["mobile-app-release"]["teamSize"] == 8
    info = client.get("/api/scenarios/website-redesign").json()
    assert info["project"]["tasks"] and info["project"]["risks"] and "events" not in info


def test_run_has_project_view(client):
    run = client.post("/api/runs", json={"scenarioId": "mobile-app-release"}).json()
    p = run["project"]
    assert p["finance"]["budget"] == 84000 and len(p["tasks"]) == 11 and len(p["team"]) == 8
    assert p["forecast"]["chances"]["success"] >= 0 and p["kpis"]["tasksTotal"] == 11
    assert run["horizonDays"] >= run["durationDays"]


def test_custom_settings(client):
    body = {"scenarioId": "website-redesign",
            "settings": {"name": "Campus site", "budget": 120000, "deadlineDays": 35, "complexity": "high",
                         "teamSize": 9, "qualityTarget": 60}}
    run = client.post("/api/runs", json=body).json()
    p = run["project"]
    assert p["name"] == "Campus site" and p["finance"]["budget"] == 120000
    assert p["settings"]["deadlineDays"] == 35 and p["settings"]["teamSize"] == 9 and p["settings"]["complexity"] == "high"
    assert run["settings"]["budget"] == 120000


@pytest.mark.parametrize("settings", [{"budget": 10}, {"complexity": "huge"}, {"teamSize": 0}, {"deadlineDays": 400},
                                      {"colour": "red"}])
def test_bad_settings_422(client, settings):
    r = client.post("/api/runs", json={"scenarioId": "website-redesign", "settings": settings})
    assert r.status_code == 422


def test_need_scenario_or_project(client):
    assert client.post("/api/runs", json={}).status_code == 400
    r = client.post("/api/runs", json={"scenarioId": "website-redesign", "projectId": "a" * 32})
    assert r.status_code == 400


def test_saved_projects_crud_and_start(client):
    r = client.post("/api/projects", json={"name": "Lab build", "scenarioId": "data-migration",
                                           "settings": {"budget": 90000, "complexity": "low"}})
    assert r.status_code == 201
    pid = r.json()["projectId"]
    assert [p["name"] for p in client.get("/api/projects").json()["projects"]] == ["Lab build"]
    run = client.post("/api/runs", json={"projectId": pid}).json()
    assert run["project"]["name"] == "Lab build" and run["project"]["finance"]["budget"] == 90000
    assert client.delete(f"/api/projects/{pid}").status_code == 204
    assert client.post("/api/runs", json={"projectId": pid}).status_code == 404


def test_preview_and_advice(client):
    rid = client.post("/api/runs", json={"scenarioId": "mobile-app-release"}).json()["runId"]
    assert client.get(f"/api/runs/{rid}/decisions/preview").status_code == 409     # nothing waiting yet
    pd = first_decision(client, rid)
    prev = client.get(f"/api/runs/{rid}/decisions/preview").json()["options"]
    assert [p["optionId"] for p in prev] == [o["id"] for o in pd["options"]]
    assert all("finishDay" in p["forecast"] and "chances" in p["forecast"] for p in prev)
    assert client.get(f"/api/runs/{rid}").json()["pendingDecision"] == pd           # preview changed nothing
    a = client.get(f"/api/runs/{rid}/advice").json()
    assert a["verdict"] == "in progress" and a["predictions"] and a["recommendations"]


def test_list_runs_by_id(client):
    a = client.post("/api/runs", json={"scenarioId": "mobile-app-release"}).json()["runId"]
    b = client.post("/api/runs", json={"scenarioId": "data-migration"}).json()["runId"]
    runs = client.get(f"/api/runs?ids={a},{b},{'0' * 32}").json()["runs"]
    assert {r["runId"] for r in runs} == {a, b}
    assert client.get("/api/runs?ids=../etc").status_code == 400
    assert client.get("/api/runs").json()["runs"] == []          # no way to list everyone's runs


def test_runs_survive_a_restart(tmp_path):
    db = str(tmp_path / "ups.sqlite3")
    c1 = TestClient(create_app(Settings(rate_limit_per_minute=0, db_path=db)))
    rid = c1.post("/api/runs", json={"scenarioId": "website-redesign", "settings": {"budget": 95000}}).json()["runId"]
    pd = first_decision(c1, rid)
    c1.post(f"/api/runs/{rid}/decisions", json={"eventId": pd["eventId"], "decisionId": pd["decisionId"],
                                                "optionId": pd["options"][1]["id"]})
    state1 = c1.post(f"/api/runs/{rid}/advance", json={"days": 2}).json()
    pid = c1.post("/api/projects", json={"name": "Kept", "scenarioId": "data-migration"}).json()["projectId"]

    c2 = TestClient(create_app(Settings(rate_limit_per_minute=0, db_path=db)))   # a "restarted" server
    state2 = c2.get(f"/api/runs/{rid}").json()
    assert state2 == state1
    assert c2.get("/api/projects").json()["projects"][0]["projectId"] == pid
    assert c2.get("/api/meta").json()["retention"]["persistent"] is True


def test_run_whose_scenario_vanished_is_reported(tmp_path):
    import shutil
    from pathlib import Path
    sdir = tmp_path / "sc"
    shutil.copytree(Path(__file__).resolve().parents[1] / "scenarios", sdir)
    db = str(tmp_path / "ups.sqlite3")
    c1 = TestClient(create_app(Settings(rate_limit_per_minute=0, db_path=db, scenarios_dir=sdir)))
    rid = c1.post("/api/runs", json={"scenarioId": "data-migration"}).json()["runId"]
    (sdir / "data-migration.json").unlink()
    c2 = TestClient(create_app(Settings(rate_limit_per_minute=0, db_path=db, scenarios_dir=sdir)))
    r = c2.get(f"/api/runs/{rid}")
    assert r.status_code == 404 and "can no longer be restored" in r.json()["error"]["message"]

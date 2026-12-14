"""The project model: euros, tasks, team, resources, risks, forecasts and the advisor."""
import copy

import pytest

from conftest import proj_data, tiny_data
from ups.core import InvalidSettingsError, ProjectSettings, Simulation, advise, parse_scenario, validate_scenario_data
from ups.core.project import productivity


def play(sim, pick):
    while sim.status != "complete":
        if sim.status == "awaitingDecision":
            pd = sim.pending_decision()
            sim.submit_decision(pd["eventId"], pd["decisionId"], pick)
        else:
            sim.advance_to_next_event()
    return sim


# ----- plan and scheduling ------------------------------------------------------
def test_baseline_plan(proj):
    sim = Simulation(proj)
    # design 2d -> build 3d (Ben pairs in at 70%) -> test 2d; tooling runs in parallel
    assert sim.baseline["finishDay"] == 6
    assert sim.baseline["cost"] == 6 * 800
    assert sim.baseline["taskFinish"] == {"design": 2, "tool": 2, "build": 4, "test": 6}


def test_dependencies_and_daily_costs(proj):
    sim = Simulation(proj)
    sim.advance(1)
    tasks = {t["id"]: t for t in sim.project_view()["tasks"]}
    assert tasks["design"]["status"] == "active" and tasks["build"]["status"] == "pending"
    assert sim.project.spent == 800


def test_event_impacts_cost_delay_and_risk(proj):
    sim = Simulation(proj)
    sim.advance(5)                                    # stops on day 2 at the supplier event
    view = sim.project_view()
    assert view["finance"]["unplanned"] == 500
    assert next(t for t in view["tasks"] if t["id"] == "design")["effort"] == 3
    risk = next(r for r in view["risks"] if r["id"] == "late-steel")
    assert risk["status"] == "materialised" and risk["materialisedDay"] == 2
    assert sim.history[-1]["impacts"][0]["kind"] == "cost"


def test_decision_impacts_change_the_outcome(proj):
    results = {o: play(Simulation(proj), o).evaluation() for o in ("rush", "wait", "help")}
    assert results["rush"]["finishDay"] < results["wait"]["finishDay"]          # rush is faster...
    assert results["rush"]["finalCost"] > 6 * 800                               # ...but costs extra
    assert results["help"]["finishDay"] <= results["wait"]["finishDay"]


def test_absence_stops_work_and_is_counted(proj):
    sim = play(Simulation(proj), "wait")
    ana = next(m for m in sim.project_view()["team"] if m["id"] == "ana")
    assert ana["absentDays"] == 2


def test_temporary_staff_join_and_leave(proj):
    sim = Simulation(proj)
    sim.advance(5)
    sim.submit_decision("supplier", "d1", "help")
    team = {m["id"]: m for m in sim.project_view()["team"]}
    assert team["temp-1"]["temporary"] and team["temp-1"]["until"] == 5    # starts the day after the decision
    play(sim, "help")
    assert sim.project.members["temp-1"]["worked"] > 0


def test_material_is_used_up_and_shortage_blocks(proj):
    d = proj_data()
    d["project"]["resources"][1]["quantity"] = 5           # not enough steel to start the build
    sim = Simulation(parse_scenario(d))
    sim.advance(5); sim.submit_decision("supplier", "d1", "rush"); sim.advance(3)
    view = sim.project_view()
    build = next(t for t in view["tasks"] if t["id"] == "build")
    assert build["status"] == "blocked" and build["blockedDays"] > 0
    assert any(b["source"] == "resource" for b in sim.bottlenecks())


def test_equipment_shortage_slows_rather_than_blocks(proj):
    d = proj_data()
    d["project"]["tasks"][3]["needs"][0]["quantity"] = 2
    d["project"]["resources"][0]["quantity"] = 2
    d["events"][0]["impacts"]["resources"] = [{"resource": "rig", "delta": -1}]
    sim = play(Simulation(parse_scenario(d)), "rush")
    assert sim.project.shortage_days["rig"] > 0 and sim.project.finished


def test_overload_detected():
    d = proj_data()
    for t in d["project"]["tasks"]:
        t["assignee"] = "ana"
        t.pop("dependsOn", None)
    sim = Simulation(parse_scenario(d))
    sim.advance(1)
    assert next(m for m in sim.project_view()["team"] if m["id"] == "ana")["overloaded"]
    assert any(b["source"] == "team" for b in sim.bottlenecks())


def test_rework_reopens_a_finished_task(proj):
    d = proj_data()
    d["events"].append({"id": "bug", "day": 5, "title": "Bug", "description": "Rework.",
                        "impacts": {"delays": [{"task": "design", "days": 2}]}})
    sim = Simulation(parse_scenario(d))
    sim.advance(5); sim.submit_decision("supplier", "d1", "rush"); sim.advance(3)
    assert any(i["text"].startswith("Design: reopened") for e in sim.history for i in e.get("impacts", []))


def test_late_project_runs_past_deadline(proj):
    d = proj_data()
    d["durationDays"] = 4
    d["milestones"][0]["day"] = 4
    sim = play(Simulation(parse_scenario(d)), "wait")
    ev = sim.evaluation()
    assert sim.day > 4 and not ev["onTime"] and ev["daysLate"] == sim.day - 4


# ----- settings (project creation) -------------------------------------------------
def test_settings_change_budget_deadline_and_target(proj):
    sim = Simulation(proj, ProjectSettings(name="Mine", budget=50_000, deadline_days=20, quality_target=10))
    v = sim.project_view()
    assert v["name"] == "Mine" and v["finance"]["budget"] == 50_000 and v["settings"]["deadlineDays"] == 20
    assert play(sim, "rush").evaluation()["onTime"]


def test_complexity_scales_work_and_costs(proj):
    low = Simulation(proj, ProjectSettings(complexity="low"))
    high = Simulation(proj, ProjectSettings(complexity="high"))
    assert low.baseline["finishDay"] < high.baseline["finishDay"]
    assert play(high, "rush").project.unplanned_spent == pytest.approx(1.25 * 1500)


def test_team_size_shrinks_and_grows(proj):
    small = Simulation(proj, ProjectSettings(team_size=2))
    assert "cy" not in small.project.members
    assert small.project.tasks["test"]["assignee"] in ("ana", "ben")      # reassigned
    big = Simulation(proj, ProjectSettings(team_size=5))
    assert big.project.members["extra-2"]["role"] == "Generalist"
    assert big.baseline["finishDay"] <= Simulation(proj).baseline["finishDay"]


@pytest.mark.parametrize("bad", [{"budget": 5}, {"deadlineDays": 0}, {"complexity": "extreme"},
                                 {"teamSize": 99}, {"qualityTarget": 101}, {"name": ""}])
def test_bad_settings_rejected(bad):
    with pytest.raises(InvalidSettingsError):
        ProjectSettings.from_dict(bad)


# ----- forecasts, KPIs, evaluation --------------------------------------------------
def test_forecast_and_success_probability(proj):
    sim = Simulation(proj)
    f = sim.forecast()
    assert f["finishDay"] == 6 and f["finalCost"] == 4800 and 0 <= f["chances"]["success"] <= 100
    assert sim.forecast() == f                       # seeded, so repeatable


def test_kpis(proj):
    sim = Simulation(proj)
    sim.advance(1)
    k = sim.kpis()
    assert k["tasksTotal"] == 4 and k["spi"] is not None and k["cpi"] is not None
    assert 0 < k["progress"] <= 100 and k["plannedFinishDay"] == 6


def test_preview_compares_options_without_changing_the_run(proj):
    sim = Simulation(proj)
    sim.advance(5)
    before = copy.deepcopy(sim.snapshot())
    previews = {p["optionId"]: p for p in sim.preview_options()}
    assert set(previews) == {"rush", "wait", "help"}
    assert previews["rush"]["forecast"]["finishDay"] < previews["wait"]["forecast"]["finishDay"]
    assert sim.snapshot() == before


def test_final_evaluation(proj):
    sim = play(Simulation(proj), "rush")
    ev = sim.health_summary()["evaluation"]
    assert ev["final"] and ev["onTime"] and ev["withinBudget"] and ev["qualityMet"]
    assert [r["id"] for r in ev["risksMaterialised"]] == ["late-steel"]
    statuses = {r["id"]: r["status"] for r in sim.project_view()["risks"]}
    assert statuses == {"late-steel": "materialised", "rig-break": "did not occur"}
    assert sim.forecast()["chances"]["success"] == 100


def test_replay_is_deterministic_with_settings(proj):
    s = ProjectSettings(budget=20_000, complexity="high", team_size=4)
    sim = Simulation(proj, s)
    sim.advance(5); sim.submit_decision("supplier", "d1", "help"); sim.advance(20)
    again = Simulation.replay(proj, sim.actions, s)
    assert again.snapshot() == sim.snapshot()


def test_scenarios_without_project_still_work():
    sim = Simulation(parse_scenario(tiny_data()))
    assert sim.project is None and sim.forecast() is None and sim.snapshot()["project"] is None


def test_productivity_curve():
    assert productivity(None) == 1.0 and productivity(0.75) == 1.0
    assert productivity(0.0) == 0.7 and productivity(1.0) == 1.1 and productivity(0.4) < 1.0


# ----- validation of the project block ---------------------------------------------------
def _issues(mutate):
    d = proj_data()
    mutate(d)
    return validate_scenario_data(d)


def test_valid_project_has_no_issues():
    assert validate_scenario_data(proj_data()) == []


@pytest.mark.parametrize("mutate,path,msg", [
    (lambda d: d["project"]["tasks"][0].update(assignee="zed"), "tasks[0].assignee", "unknown team member"),
    (lambda d: d["project"]["tasks"][0].update(dependsOn=["test"]), "project.tasks", "dependency loop"),
    (lambda d: d["project"]["tasks"][1].update(dependsOn=["ghost"]), "tasks[1].dependsOn[0]", "unknown task"),
    (lambda d: d["project"]["tasks"][3]["needs"][0].update(quantity=5), "needs[0].quantity", "could never start"),
    (lambda d: d["events"][0].update(risk="nope"), "events[0].risk", "unknown risk"),
    (lambda d: d["events"][0]["impacts"]["delays"][0].update(task="nope"), "impacts.delays[0].task", "unknown task"),
    (lambda d: d["decisions"][0]["options"][1]["impacts"]["absences"][0].update(member="x"), "absences[0].member", "unknown team member"),
    (lambda d: d.pop("project"), "project", "needs a 'project' block"),
    (lambda d: d["project"]["team"].append(dict(d["project"]["team"][0])), "team[3].id", "duplicate id"),
])
def test_project_validation(mutate, path, msg):
    issues = _issues(mutate)
    assert any(path in i["path"] and msg in i["message"] for i in issues), issues


# ----- advisor -------------------------------------------------------------------
def test_advisor_in_progress(proj):
    sim = Simulation(proj)
    sim.advance(5)
    a = advise(sim)
    assert a["verdict"] == "in progress" and a["predictions"] and "Rule-based" in a["method"]


def test_advisor_explains_a_finished_project(proj):
    sim = play(Simulation(proj), "wait")
    a = advise(sim)
    assert a["verdict"] in ("success", "partial", "failure")
    assert a["headline"].startswith("The project finished on day")
    assert a["decisionReview"][0]["chosen"] == "Wait"
    assert any("delay" in line.lower() for line in a["explanation"])


def test_advisor_flags_a_better_option(proj):
    sim = play(Simulation(proj), "rush")
    review = advise(sim)["decisionReview"][0]
    assert review["better"] is not None and review["bestScore"] > review["chosenScore"]


def test_advisor_works_without_project():
    sim = Simulation(parse_scenario(tiny_data()))
    play(sim, "ignore")
    a = advise(sim)
    assert a["verdict"] in ("success", "partial", "failure") and a["decisionReview"]

"""Decisions that change the future, the domino record, and decision days."""
import pytest

from conftest import proj_data
from ups.core import Simulation, parse_scenario, validate_scenario_data


def branching():
    d = proj_data()
    d["events"] += [
        {"id": "complaint", "day": 1, "title": "Client complains", "description": "They noticed the wait.",
         "conditional": True, "effects": [{"measure": "morale", "delta": -5}],
         "impacts": {"delays": [{"task": "build", "days": 1}]}},
        {"id": "inspection", "day": 8, "title": "Surprise inspection", "description": "An inspector visits.",
         "effects": [{"measure": "quality", "delta": -4}]},
    ]
    opts = {o["id"]: o for o in d["decisions"][0]["options"]}
    opts["wait"]["triggers"] = [{"event": "complaint", "afterDays": 2}]
    opts["rush"]["cancels"] = ["inspection"]
    return d


def play(sim, pick):
    while sim.status != "complete":
        if sim.status == "awaitingDecision":
            pd = sim.pending_decision()
            sim.submit_decision(pd["eventId"], pd["decisionId"], pick)
        else:
            sim.advance_to_next_event()
    return sim


def titles(sim):
    return [e["title"] for e in sim.history if e["type"] == "event"]


def test_scenario_is_valid():
    assert validate_scenario_data(branching()) == []


def test_conditional_event_only_happens_when_triggered():
    sc = parse_scenario(branching())
    waited = play(Simulation(sc), "wait")
    helped = play(Simulation(sc), "help")
    assert "Client complains" in titles(waited) and "Client complains" not in titles(helped)
    ev = next(e for e in waited.history if e.get("title") == "Client complains")
    assert ev["day"] == 4 and ev["causedBy"]["optionLabel"] == "Wait"      # decision on day 2, +2 days


def test_decision_can_cancel_a_future_event():
    sc = parse_scenario(branching())
    assert "Surprise inspection" in titles(play(Simulation(sc), "help"))
    assert "Surprise inspection" not in titles(play(Simulation(sc), "rush"))


def test_branching_replays_exactly():
    sc = parse_scenario(branching())
    sim = play(Simulation(sc), "wait")
    assert Simulation.replay(sc, sim.actions).snapshot() == sim.snapshot()


def test_domino_records_the_chain(proj):
    sim = Simulation(proj)
    sim.advance(5)                                      # supplier event: design +1 day
    dom = sim.history[-1]["domino"]
    assert dom["finishAfter"] > dom["finishBefore"]
    assert dom["costAfter"] > dom["costBefore"]
    moved = {m["task"] for m in dom["tasks"]}
    assert {"design", "build", "test"} <= moved          # one delay pushes everything after it
    sim.submit_decision("supplier", "d1", "rush")
    assert sim.history[-1]["domino"]["finishAfter"] < dom["finishAfter"]


def test_no_domino_for_measure_only_events():
    sim = Simulation(parse_scenario(branching()))
    play(sim, "help")
    inspection = next(e for e in sim.history if e.get("title") == "Surprise inspection")
    assert inspection["domino"] is None


def test_decision_days_and_forecast_dates(proj):
    sim = Simulation(proj)
    sim.advance(5)
    sim.submit_decision("supplier", "d1", "wait")
    snap = sim.snapshot()
    dd = snap["decisionDays"]
    assert [{k: d[k] for k in ("number", "day", "label", "event")} for d in dd] == [
        {"number": 1, "day": 2, "label": "Wait", "event": "Supplier problem"}]
    t = next(x for x in snap["project"]["tasks"] if x["id"] == "test")
    assert t["plannedStart"] and t["forecastStart"] and t["forecastFinish"] >= t["forecastStart"]


@pytest.mark.parametrize("mutate,msg", [
    (lambda d: d["decisions"][0]["options"][0].update(triggers=[{"event": "ghost"}]), "unknown event"),
    (lambda d: d["decisions"][0]["options"][0].update(triggers=[{"event": "inspection"}]), "must be marked conditional"),
    (lambda d: d["decisions"][0]["options"][1].pop("triggers"), "can never happen"),
    (lambda d: d["decisions"][0]["options"][0].update(cancels=["ghost"]), "unknown event"),
])
def test_branching_validation(mutate, msg):
    d = branching()
    mutate(d)
    assert any(msg in i["message"] for i in validate_scenario_data(d))

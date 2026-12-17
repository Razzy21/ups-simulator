"""Going back to an earlier decision, and comparing the strategies of several runs."""
from tests.test_api import client, new_run, play_to_end  # noqa: F401  (fixture re-used)


def test_rewind_reopens_the_decision_and_keeps_the_original(client):
    run = new_run(client)
    done = play_to_end(client, run["runId"])
    first = done["decisionDays"][0]
    assert first["number"] == 1 and first["eventId"]

    r = client.post(f"/api/runs/{run['runId']}/rewind", json={"decision": 1})
    assert r.status_code == 201
    new = r.json()
    assert new["runId"] != run["runId"]
    assert new["status"] == "awaitingDecision" and new["day"] == first["day"]
    assert new["pendingDecision"]["eventId"] == first["eventId"]
    assert new["decisionDays"] == []

    # choose a different option this time
    pd = new["pendingDecision"]
    other = pd["options"][1]["id"]
    s = client.post(f"/api/runs/{new['runId']}/decisions",
                    json={"eventId": pd["eventId"], "decisionId": pd["decisionId"], "optionId": other}).json()
    assert s["decisionDays"][0]["label"] == pd["options"][1]["label"]

    # the original run is untouched
    orig = client.get(f"/api/runs/{run['runId']}").json()
    assert orig["status"] == "complete" and orig["decisionDays"] == done["decisionDays"]


def test_rewind_to_a_later_decision_keeps_earlier_choices(client):
    run = new_run(client)
    done = play_to_end(client, run["runId"])
    n = len(done["decisionDays"])
    assert n >= 2
    new = client.post(f"/api/runs/{run['runId']}/rewind", json={"decision": n}).json()
    assert [d["label"] for d in new["decisionDays"]] == [d["label"] for d in done["decisionDays"][:n - 1]]
    assert new["pendingDecision"]["eventId"] == done["decisionDays"][n - 1]["eventId"]


def test_rewind_rejects_unknown_decision(client):
    run = new_run(client)
    assert client.post(f"/api/runs/{run['runId']}/rewind", json={"decision": 1}).status_code == 400
    assert client.post(f"/api/runs/{run['runId']}/rewind", json={"decision": 0}).status_code == 422


def test_compare_strategies(client):
    a = new_run(client)
    play_to_end(client, a["runId"])
    b = client.post(f"/api/runs/{a['runId']}/rewind", json={"decision": 1}).json()
    res = client.get(f"/api/runs/compare?ids={a['runId']},{b['runId']},{'0' * 32}").json()["runs"]
    assert [x["runId"] for x in res] == [a["runId"], b["runId"]]       # unknown id skipped
    full = res[0]
    assert full["decisions"] and full["forecast"]["finishDay"] and "success" in full["forecast"]["chances"]
    assert full["scenarioId"] == res[1]["scenarioId"]
    assert client.get("/api/runs/compare?ids=").status_code == 400


def test_resources_explain_who_uses_them(client):
    run = new_run(client, "campus-lab-build")
    res = run["project"]["resources"]
    assert res and all("initial" in r and "usedBy" in r for r in res)
    assert any(r["usedBy"] for r in res)
    assert all(u["status"] == "not started" for r in res for u in r["usedBy"])


def test_restore_rebuilds_a_lost_run_from_the_browser_backup(client):
    run = new_run(client)
    done = play_to_end(client, run["runId"])
    backup = {"runId": run["runId"], "scenarioId": done["scenarioId"], "settings": done["settings"],
              "actions": done["actions"], "resetCount": done["resetCount"]}
    # still on the server: restore just returns it
    assert client.post("/api/runs/restore", json=backup).json()["runId"] == run["runId"]
    # the server loses it (restart on free hosting)...
    assert client.delete(f"/api/runs/{run['runId']}").status_code == 204
    assert client.get(f"/api/runs/{run['runId']}/history").status_code == 404
    # ...and the browser's backup brings back exactly the same run, under the same id
    r = client.post("/api/runs/restore", json=backup)
    assert r.status_code == 200
    back = r.json()
    assert back["runId"] == run["runId"] and back["status"] == "complete" and back["day"] == done["day"]
    assert back["decisionDays"] == done["decisionDays"] and back["measures"] == done["measures"]
    assert client.get(f"/api/runs/{run['runId']}/history").json()["entries"]


def test_restore_rejects_a_damaged_backup(client):
    rid = "a" * 32
    bad = {"runId": rid, "scenarioId": "website-redesign",
           "actions": [{"type": "decision", "eventId": "nope", "decisionId": "nope", "optionId": "nope"}]}
    assert client.post("/api/runs/restore", json=bad).status_code == 400
    assert client.post("/api/runs/restore", json={**bad, "actions": [{"type": "advance"}]}).status_code == 400
    assert client.post("/api/runs/restore", json={**bad, "actions": [{"type": "jump"}]}).status_code == 422
    assert client.get(f"/api/runs/{rid}").status_code == 404

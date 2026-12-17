"""Run and project storage in SQLite.

A run is saved as its scenario id, its settings and the list of actions the player took.
Because the engine is deterministic, replaying those actions rebuilds the exact same run, so
runs survive a server restart. Live runs are also cached in memory for speed.

`db_path=":memory:"` keeps everything in memory (used by the tests).
"""
from __future__ import annotations

import json
import sqlite3
import threading
import time
import uuid
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterator

from ups.core import ProjectSettings, Scenario, Simulation, UPSError

SCHEMA = """
CREATE TABLE IF NOT EXISTS runs (
    run_id       TEXT PRIMARY KEY,
    scenario_id  TEXT NOT NULL,
    project_id   TEXT,
    settings     TEXT NOT NULL,
    actions      TEXT NOT NULL,
    reset_count  INTEGER NOT NULL DEFAULT 0,
    status       TEXT NOT NULL,
    day          INTEGER NOT NULL,
    score        INTEGER NOT NULL,
    created      REAL NOT NULL,
    last_active  REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS runs_last_active ON runs(last_active);
CREATE TABLE IF NOT EXISTS custom_scenarios (
    scenario_id  TEXT PRIMARY KEY,
    data         TEXT NOT NULL,
    created      REAL NOT NULL,
    updated      REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS projects (
    project_id   TEXT PRIMARY KEY,
    name         TEXT NOT NULL,
    scenario_id  TEXT NOT NULL,
    settings     TEXT NOT NULL,
    created      REAL NOT NULL
);
"""
MAX_PROJECTS = 200
MAX_CUSTOM_SCENARIOS = 100


class RunNotFoundError(UPSError):
    code = "run_not_found"


class ProjectNotFoundError(UPSError):
    code = "project_not_found"


class TooManyProjectsError(UPSError):
    code = "too_many_projects"


class TooManyScenariosError(UPSError):
    code = "too_many_scenarios"


@dataclass
class RunRecord:
    run_id: str
    sim: Simulation
    project_id: str | None = None
    lock: threading.Lock = field(default_factory=threading.Lock)


class RunStore:
    def __init__(self, db_path: str, ttl_seconds: float, max_runs: int, scenarios: dict[str, Scenario],
                 clock=time.time):
        self._ttl = ttl_seconds
        self._max = max_runs
        self._clock = clock
        self._scenarios = scenarios
        self._cache: dict[str, RunRecord] = {}
        self._lock = threading.RLock()
        if db_path != ":memory:":
            Path(db_path).parent.mkdir(parents=True, exist_ok=True)
        self._db = sqlite3.connect(db_path, check_same_thread=False, isolation_level=None)
        self._db.row_factory = sqlite3.Row
        if db_path != ":memory:":
            self._db.execute("PRAGMA journal_mode=WAL")
        self._db.executescript(SCHEMA)

    # ----- runs -------------------------------------------------------------
    def _purge(self) -> None:
        cutoff = self._clock() - self._ttl
        gone = [r["run_id"] for r in self._db.execute("SELECT run_id FROM runs WHERE last_active < ?", (cutoff,))]
        if gone:
            self._db.execute("DELETE FROM runs WHERE last_active < ?", (cutoff,))
            for rid in gone:
                self._cache.pop(rid, None)

    def create(self, sim: Simulation, project_id: str | None = None, run_id: str | None = None) -> str:
        with self._lock:
            self._purge()
            while self._db.execute("SELECT COUNT(*) FROM runs").fetchone()[0] >= self._max:
                oldest = self._db.execute("SELECT run_id FROM runs ORDER BY last_active LIMIT 1").fetchone()[0]
                self._db.execute("DELETE FROM runs WHERE run_id = ?", (oldest,))
                self._cache.pop(oldest, None)
            run_id = run_id or uuid.uuid4().hex
            now = self._clock()
            self._db.execute(
                "INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                (run_id, sim.scenario.id, project_id, json.dumps(sim.settings.to_dict()), json.dumps(sim.actions),
                 sim.reset_count, sim.status, sim.day, sim.health_summary()["overallScore"], now, now))
            self._cache[run_id] = RunRecord(run_id, sim, project_id)
            return run_id

    def _load(self, run_id: str) -> RunRecord:
        row = self._db.execute("SELECT * FROM runs WHERE run_id = ?", (run_id,)).fetchone()
        if row is None:
            raise RunNotFoundError("Run not found. It may have expired or been deleted.")
        rec = self._cache.get(run_id)
        if rec is None:
            sc = self._scenarios.get(row["scenario_id"])
            try:
                if sc is None:
                    raise KeyError(row["scenario_id"])
                sim = Simulation.replay(sc, json.loads(row["actions"]),
                                        ProjectSettings.from_dict(json.loads(row["settings"])), row["reset_count"])
            except (UPSError, KeyError, ValueError) as e:
                raise RunNotFoundError("This run can no longer be restored because its scenario has changed.",
                                       {"reason": str(e)}) from None
            rec = RunRecord(run_id, sim, row["project_id"])
            self._cache[run_id] = rec
        self._db.execute("UPDATE runs SET last_active = ? WHERE run_id = ?", (self._clock(), run_id))
        return rec

    def get(self, run_id: str) -> RunRecord:
        with self._lock:
            self._purge()
            return self._load(run_id)

    @contextmanager
    def session(self, run_id: str, write: bool = False) -> Iterator[Simulation]:
        """Use a run under its lock. With write=True the run is saved afterwards, even if the
        action failed half-way (the core leaves a run unchanged when it rejects an action)."""
        rec = self.get(run_id)
        with rec.lock:
            try:
                yield rec.sim
            finally:
                if write:
                    self._save(rec)

    def _save(self, rec: RunRecord) -> None:
        sim = rec.sim
        with self._lock:
            self._db.execute(
                "UPDATE runs SET actions = ?, reset_count = ?, status = ?, day = ?, score = ?, last_active = ? "
                "WHERE run_id = ?",
                (json.dumps(sim.actions), sim.reset_count, sim.status, sim.day,
                 sim.health_summary()["overallScore"], self._clock(), rec.run_id))

    def summaries(self, run_ids: list[str]) -> list[dict]:
        """Short descriptions of the given runs that still exist (unknown ids are skipped)."""
        with self._lock:
            self._purge()
            if not run_ids:
                return []
            marks = ",".join("?" * len(run_ids))
            rows = self._db.execute(
                f"SELECT r.*, p.name AS project_name FROM runs r LEFT JOIN projects p ON p.project_id = r.project_id "
                f"WHERE run_id IN ({marks}) ORDER BY last_active DESC", run_ids).fetchall()
        out = []
        for r in rows:
            sc = self._scenarios.get(r["scenario_id"])
            settings = json.loads(r["settings"])
            out.append({"runId": r["run_id"], "scenarioId": r["scenario_id"],
                        "title": settings.get("name") or r["project_name"] or (sc.title if sc else r["scenario_id"]),
                        "status": r["status"], "day": r["day"], "score": r["score"],
                        "lastActive": r["last_active"]})
        return out

    def delete(self, run_id: str) -> None:
        with self._lock:
            cur = self._db.execute("DELETE FROM runs WHERE run_id = ?", (run_id,))
            self._cache.pop(run_id, None)
            if cur.rowcount == 0:
                raise RunNotFoundError("Run not found. It may have expired or been deleted.")

    def count(self) -> int:
        with self._lock:
            self._purge()
            return self._db.execute("SELECT COUNT(*) FROM runs").fetchone()[0]

    # ----- saved projects ------------------------------------------------------
    def create_project(self, name: str, scenario_id: str, settings: ProjectSettings) -> dict:
        with self._lock:
            if self._db.execute("SELECT COUNT(*) FROM projects").fetchone()[0] >= MAX_PROJECTS:
                raise TooManyProjectsError(f"There are already {MAX_PROJECTS} saved projects. Delete one first.")
            pid = uuid.uuid4().hex
            self._db.execute("INSERT INTO projects VALUES (?,?,?,?,?)",
                             (pid, name, scenario_id, json.dumps(settings.to_dict()), self._clock()))
            return self.get_project(pid)

    def get_project(self, project_id: str) -> dict:
        with self._lock:
            row = self._db.execute("SELECT * FROM projects WHERE project_id = ?", (project_id,)).fetchone()
        if row is None:
            raise ProjectNotFoundError("Project not found.")
        return self._project_dict(row)

    def list_projects(self) -> list[dict]:
        with self._lock:
            rows = self._db.execute("SELECT * FROM projects ORDER BY created DESC").fetchall()
        return [self._project_dict(r) for r in rows]

    def delete_project(self, project_id: str) -> None:
        with self._lock:
            if self._db.execute("DELETE FROM projects WHERE project_id = ?", (project_id,)).rowcount == 0:
                raise ProjectNotFoundError("Project not found.")

    def _project_dict(self, row) -> dict:
        sc = self._scenarios.get(row["scenario_id"])
        return {"projectId": row["project_id"], "name": row["name"], "scenarioId": row["scenario_id"],
                "scenarioTitle": sc.title if sc else None, "settings": json.loads(row["settings"]),
                "created": row["created"]}

    # ----- user-made scenarios ----------------------------------------------------
    def list_custom_scenarios(self) -> list[tuple[str, dict]]:
        with self._lock:
            rows = self._db.execute("SELECT scenario_id, data FROM custom_scenarios ORDER BY created").fetchall()
        return [(r["scenario_id"], json.loads(r["data"])) for r in rows]

    def save_custom_scenario(self, scenario_id: str, data: dict, new: bool) -> None:
        with self._lock:
            now = self._clock()
            if new:
                if self._db.execute("SELECT COUNT(*) FROM custom_scenarios").fetchone()[0] >= MAX_CUSTOM_SCENARIOS:
                    raise TooManyScenariosError(f"There are already {MAX_CUSTOM_SCENARIOS} custom scenarios. Delete one first.")
                self._db.execute("INSERT INTO custom_scenarios VALUES (?,?,?,?)", (scenario_id, json.dumps(data), now, now))
            else:
                self._db.execute("UPDATE custom_scenarios SET data = ?, updated = ? WHERE scenario_id = ?",
                                 (json.dumps(data), now, scenario_id))
            # live runs of this scenario now replay against the new version
            for rid in [rid for rid, rec in self._cache.items() if rec.sim.scenario.id == scenario_id]:
                self._cache.pop(rid, None)

    def delete_custom_scenario(self, scenario_id: str) -> None:
        with self._lock:
            self._db.execute("DELETE FROM custom_scenarios WHERE scenario_id = ?", (scenario_id,))
            for rid in [rid for rid, rec in self._cache.items() if rec.sim.scenario.id == scenario_id]:
                self._cache.pop(rid, None)

    def close(self) -> None:
        with self._lock:
            self._db.close()

"""HTTP API: a thin layer over ups.core. All simulation rules live in the core."""
from __future__ import annotations

import hmac
import json
import logging
import re
import secrets
import threading
import time
from collections import defaultdict, deque
from pathlib import Path as FilePath
from typing import Literal, Optional

from fastapi import FastAPI, Path, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field
from starlette.exceptions import HTTPException as StarletteHTTPException

from ups.core import ProjectSettings, Simulation, UPSError, advise, load_scenarios_dir, validate_scenario_data
from ups.core.builder import check_draft, generate_events, new_draft, plan_preview
from ups.core.scenario import Scenario

from .settings import Settings
from .store import RunNotFoundError, RunStore

log = logging.getLogger("ups.api")

SLUG = r"^[a-z][a-z0-9-]{0,47}$"
RUN_ID = r"^[0-9a-f]{32}$"
MAX_BODY_BYTES = 10_000
MAX_SCENARIO_BODY_BYTES = 400_000   # whole scenarios are sent to the builder endpoints
SCENARIO_PATHS = ("/api/custom-scenarios", "/api/scenario-tools")
DISCLAIMER = ("Training simulator, not a forecast. Outcomes illustrate trade-offs under each "
              "scenario's stated assumptions; they do not predict real projects.")

STATUS_FOR_CODE = {
    "run_not_found": 404, "scenario_not_found": 404, "project_not_found": 404,
    "decision_pending": 409, "no_decision_pending": 409, "decision_mismatch": 409, "run_complete": 409,
    "too_many_projects": 409, "too_many_scenarios": 409, "invalid_scenario": 400, "read_only_scenario": 403,
    "invalid_option": 400, "invalid_advance": 400, "invalid_settings": 400, "invalid_request": 400,
}

SECURITY_HEADERS = {
    "Content-Security-Policy": ("default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
                                "base-uri 'none'; form-action 'self'; frame-ancestors 'none'"),
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
}


class SettingsIn(BaseModel):
    """What a player may change when creating a project. Every field is optional."""
    model_config = ConfigDict(extra="forbid")
    name: Optional[str] = Field(default=None, min_length=1, max_length=80)
    budget: Optional[float] = Field(default=None, ge=1_000, le=100_000_000)
    deadlineDays: Optional[int] = Field(default=None, ge=1, le=365)
    qualityTarget: Optional[float] = Field(default=None, ge=0, le=100)
    complexity: Literal["low", "medium", "high"] = "medium"
    teamSize: Optional[int] = Field(default=None, ge=1, le=30)

    def to_core(self) -> ProjectSettings:
        return ProjectSettings.from_dict(self.model_dump(exclude_none=True))


class CreateRunIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scenarioId: Optional[str] = Field(default=None, pattern=SLUG)
    projectId: Optional[str] = Field(default=None, pattern=r"^[0-9a-f]{32}$")
    settings: Optional[SettingsIn] = None


class ScenarioIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scenario: dict


class GenerateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scenario: dict
    count: int = Field(default=5, ge=1, le=12)
    seed: int = Field(default=1, ge=0, le=1_000_000)


class CreateProjectIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=80)
    scenarioId: str = Field(pattern=SLUG)
    settings: SettingsIn = Field(default_factory=SettingsIn)


class AdvanceIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    days: int = Field(default=1, ge=1, le=365)
    untilNextEvent: bool = False


class ActionIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["advance", "decision"]
    days: Optional[int] = Field(default=None, ge=0, le=365)
    eventId: Optional[str] = Field(default=None, pattern=SLUG)
    decisionId: Optional[str] = Field(default=None, pattern=SLUG)
    optionId: Optional[str] = Field(default=None, pattern=SLUG)


class RestoreIn(BaseModel):
    """A run rebuilt from the browser's own backup, after the server lost it (e.g. a restart on
    free hosting). Runs are deterministic, so settings + actions give back exactly the same run."""
    model_config = ConfigDict(extra="forbid")
    runId: str = Field(pattern=r"^[0-9a-f]{32}$")
    scenarioId: str = Field(pattern=SLUG)
    settings: Optional[SettingsIn] = None
    actions: list[ActionIn] = Field(default_factory=list, max_length=1000)
    resetCount: int = Field(default=0, ge=0, le=100000)


class RewindIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    decision: int = Field(ge=1, le=200)


class DecisionIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    eventId: str = Field(pattern=SLUG)
    decisionId: str = Field(pattern=SLUG)
    optionId: str = Field(pattern=SLUG)


class RateLimiter:
    """Sliding one-minute window per client address. In memory only."""

    def __init__(self, per_minute: int, clock=time.monotonic):
        self._max = per_minute
        self._clock = clock
        self._hits: dict[str, deque] = defaultdict(deque)
        self._lock = threading.Lock()

    def allow(self, key: str) -> bool:
        now = self._clock()
        with self._lock:
            q = self._hits[key]
            while q and now - q[0] > 60:
                q.popleft()
            if len(q) >= self._max:
                return False
            q.append(now)
            if len(self._hits) > 10_000:  # keep memory bounded
                for k in [k for k, v in self._hits.items() if not v or now - v[-1] > 60]:
                    del self._hits[k]
            return True


def _error(status: int, code: str, message: str, details: Optional[dict] = None, headers=None) -> JSONResponse:
    return JSONResponse({"error": {"code": code, "message": message, "details": details or {}}},
                        status_code=status, headers=headers)


def create_app(settings: Optional[Settings] = None, clock=None) -> FastAPI:
    settings = settings or Settings.from_env()
    scenarios = load_scenarios_dir(settings.scenarios_dir)  # fails fast with clear errors
    builtin_ids = set(scenarios)
    sources: dict[str, dict] = {}                           # raw JSON of every scenario, for templates and export
    for f in sorted(FilePath(settings.scenarios_dir).glob("*.json")):
        data = json.loads(f.read_text(encoding="utf-8"))
        sources[data["id"]] = data
    store = RunStore(settings.db_path, settings.run_ttl_minutes * 60, settings.max_runs, scenarios, clock or time.time)
    for sid, data in store.list_custom_scenarios():         # user-made scenarios saved in the database
        if sid in scenarios or validate_scenario_data(data):
            log.warning("Skipping stored custom scenario %s: invalid or clashing id", sid)
            continue
        scenarios[sid] = Scenario.from_dict(data)
        sources[sid] = data
    limiter = (RateLimiter(settings.rate_limit_per_minute, clock or time.monotonic)
               if settings.rate_limit_per_minute > 0 else None)

    app = FastAPI(title="Universal Project Simulator", docs_url="/api/docs", redoc_url=None, openapi_url="/api/openapi.json")
    app.state.store = store
    logging.basicConfig(level=getattr(logging, settings.log_level, logging.INFO),
                        format="%(asctime)s %(levelname)s %(name)s %(message)s")

    if settings.cors_origins:
        app.add_middleware(CORSMiddleware, allow_origins=list(settings.cors_origins),
                           allow_methods=["GET", "POST", "PUT", "DELETE"],
                           allow_headers=["Content-Type", "X-Access-Token"], max_age=600)

    # ----- guards ----------------------------------------------------------
    @app.middleware("http")
    async def guard(request: Request, call_next):
        path = request.url.path
        started = time.perf_counter()
        response: Optional[Response] = None
        if path.startswith("/api/") and path != "/api/health":
            length = request.headers.get("content-length", "")
            if limiter and not limiter.allow(request.client.host if request.client else "unknown"):
                response = _error(429, "rate_limited", "Too many requests. Please slow down.", headers={"Retry-After": "60"})
            elif length.isdigit() and int(length) > (MAX_SCENARIO_BODY_BYTES if path.startswith(SCENARIO_PATHS)
                                                     else MAX_BODY_BYTES):
                response = _error(413, "payload_too_large", "Request body is too large.")
            elif settings.access_token and not hmac.compare_digest(
                    request.headers.get("x-access-token", "").encode(), settings.access_token.encode()):
                response = _error(401, "unauthorized", "A valid access token is required.")
        if response is None:
            response = await call_next(request)
        for k, v in SECURITY_HEADERS.items():
            response.headers.setdefault(k, v)
        if path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
            # Method, path, status and time only. Never tokens, headers or bodies.
            log.info("%s %s -> %s (%.0f ms)", request.method, path, response.status_code,
                     (time.perf_counter() - started) * 1000)
        else:
            # Pages and static files: browsers must check for a newer version after each deploy.
            response.headers["Cache-Control"] = "no-cache"
        return response

    # ----- errors ----------------------------------------------------------
    @app.exception_handler(UPSError)
    async def ups_error(_: Request, exc: UPSError):
        return _error(STATUS_FOR_CODE.get(exc.code, 400), exc.code, exc.message, exc.details)

    @app.exception_handler(RequestValidationError)
    async def bad_request(_: Request, exc: RequestValidationError):
        issues = [{"path": ".".join(str(p) for p in e["loc"] if p != "body"), "message": e["msg"]} for e in exc.errors()]
        return _error(422, "invalid_request", "The request was not valid.", {"issues": issues})

    @app.exception_handler(StarletteHTTPException)
    async def http_error(_: Request, exc: StarletteHTTPException):
        code = "not_found" if exc.status_code == 404 else "http_error"
        return _error(exc.status_code, code, str(exc.detail))

    @app.exception_handler(Exception)
    async def unexpected(request: Request, exc: Exception):
        log.exception("Unhandled error on %s %s", request.method, request.url.path)
        return _error(500, "internal_error", "Something went wrong on the server.")

    # ----- helpers ---------------------------------------------------------
    def state(run_id: str, sim: Simulation) -> dict:
        # actions let the browser keep a backup of the run (see /api/runs/restore)
        return {"runId": run_id, **sim.snapshot(), "actions": sim.actions}

    def scenario_or_404(scenario_id: str):
        sc = scenarios.get(scenario_id)
        if sc is None:
            raise UPSErrorNotFound("Scenario not found.")
        return sc

    class UPSErrorNotFound(UPSError):
        code = "scenario_not_found"

    class InvalidRequest(UPSError):
        code = "invalid_request"

    class InvalidScenario(UPSError):
        code = "invalid_scenario"

    class ReadOnlyScenario(UPSError):
        code = "read_only_scenario"

    def custom_or_error(scenario_id: str) -> None:
        if scenario_id in builtin_ids:
            raise ReadOnlyScenario("Built-in scenarios cannot be changed. Use one as a template instead.")
        scenario_or_404(scenario_id)

    def checked(data: dict, scenario_id: str) -> dict:
        data = {**data, "id": scenario_id}
        issues = validate_scenario_data(data)
        if issues:
            raise InvalidScenario(f"The scenario has {len(issues)} problem(s). Fix them and try again.", {"issues": issues})
        return data

    def new_id(title: str) -> str:
        slug = re.sub(r"[^a-z0-9]+", "-", str(title).lower()).strip("-")[:34] or "project"
        if not slug[0].isalpha():
            slug = "p-" + slug
        while True:
            sid = f"my-{slug}-{secrets.token_hex(2)}"
            if sid not in scenarios:
                return sid

    def tool(fn, *args):
        try:
            return fn(*args)
        except (KeyError, TypeError, ValueError, AttributeError, IndexError):
            raise InvalidScenario("The scenario is not complete enough to do this yet. Check it for problems first.") from None

    # ----- routes ----------------------------------------------------------
    @app.get("/api/health")
    def health():
        return {"status": "ok"}

    @app.get("/api/meta")
    def meta():
        return {
            "disclaimer": DISCLAIMER,
            "retention": {
                "storage": ("server memory only; nothing is written to disk" if settings.db_path == ":memory:"
                            else "a SQLite database file on the server"),
                "persistent": settings.db_path != ":memory:",
                "runExpiresAfterMinutes": settings.run_ttl_minutes,
                "maxStoredRuns": settings.max_runs,
                "personalData": "none collected; runs are anonymous",
                "deletion": ("a run is deleted on request, after it expires, or when the server restarts"
                             if settings.db_path == ":memory:" else "a run is deleted on request or after it expires"),
            },
            "accessTokenRequired": bool(settings.access_token),
        }

    @app.get("/api/scenarios")
    def list_scenarios():
        return {"scenarios": [{"id": s.id, "title": s.title, "description": s.description,
                               "durationDays": s.duration_days, "custom": s.id not in builtin_ids,
                               "projectType": s.project.type if s.project else None,
                               "budget": s.project.budget if s.project else None,
                               "teamSize": len(s.project.team) if s.project else None}
                              for s in scenarios.values()]}

    @app.get("/api/scenarios/{scenario_id}")
    def get_scenario(scenario_id: str = Path(pattern=SLUG)):
        return scenario_or_404(scenario_id).public_info()

    # ----- bring your own project: user-made scenarios -------------------------------
    @app.get("/api/scenarios/{scenario_id}/source")
    def scenario_source(scenario_id: str = Path(pattern=SLUG)):
        """The full scenario JSON, including events: for export, editing or use as a template."""
        scenario_or_404(scenario_id)
        return {"scenarioId": scenario_id, "custom": scenario_id not in builtin_ids, "scenario": sources[scenario_id]}

    @app.post("/api/custom-scenarios", status_code=201)
    def create_custom_scenario(body: ScenarioIn):
        sid = new_id(body.scenario.get("title", "project"))
        data = checked(body.scenario, sid)
        store.save_custom_scenario(sid, data, new=True)
        scenarios[sid] = Scenario.from_dict(data)
        sources[sid] = data
        return {"scenarioId": sid, "title": data["title"]}

    @app.put("/api/custom-scenarios/{scenario_id}")
    def update_custom_scenario(body: ScenarioIn, scenario_id: str = Path(pattern=SLUG)):
        custom_or_error(scenario_id)
        data = checked(body.scenario, scenario_id)
        store.save_custom_scenario(scenario_id, data, new=False)
        scenarios[scenario_id] = Scenario.from_dict(data)
        sources[scenario_id] = data
        return {"scenarioId": scenario_id, "title": data["title"]}

    @app.delete("/api/custom-scenarios/{scenario_id}", status_code=204)
    def delete_custom_scenario(scenario_id: str = Path(pattern=SLUG)):
        custom_or_error(scenario_id)
        store.delete_custom_scenario(scenario_id)
        scenarios.pop(scenario_id, None)
        sources.pop(scenario_id, None)
        return Response(status_code=204)

    @app.get("/api/scenario-tools/new-draft")
    def scenario_new_draft():
        return {"scenario": new_draft()}

    @app.post("/api/scenario-tools/check")
    def scenario_check(body: ScenarioIn):
        return tool(check_draft, body.scenario)

    @app.post("/api/scenario-tools/plan")
    def scenario_plan(body: ScenarioIn):
        return tool(plan_preview, body.scenario)

    @app.post("/api/scenario-tools/generate-events")
    def scenario_generate(body: GenerateIn):
        return tool(generate_events, body.scenario, body.count, body.seed)

    @app.get("/api/projects")
    def list_projects():
        return {"projects": store.list_projects()}

    @app.post("/api/projects", status_code=201)
    def create_project(body: CreateProjectIn):
        sc = scenario_or_404(body.scenarioId)
        if sc.project is None:
            raise InvalidRequest("This scenario has no project model, so it cannot be saved as a project.")
        core = body.settings.to_core()
        return store.create_project(body.name.strip(), sc.id, core)

    @app.delete("/api/projects/{project_id}", status_code=204)
    def delete_project(project_id: str = Path(pattern=RUN_ID)):
        store.delete_project(project_id)
        return Response(status_code=204)

    @app.get("/api/runs")
    def list_runs(ids: str = Query(default="", max_length=33 * 20)):
        """Summaries of runs the browser already knows about. Run ids act as secrets, so there is
        deliberately no way to list every run on the server."""
        run_ids = [x for x in ids.split(",") if x]
        if len(run_ids) > 20 or any(len(x) != 32 or any(c not in "0123456789abcdef" for c in x) for x in run_ids):
            raise InvalidRequest("ids must be up to 20 comma-separated run ids.")
        return {"runs": store.summaries(run_ids)}

    @app.get("/api/runs/compare")
    def compare_runs(ids: str = Query(default="", max_length=33 * 20)):
        """Compare strategies: the choices and outcome of up to 20 runs the browser knows about."""
        run_ids = [x for x in ids.split(",") if x]
        if not 1 <= len(run_ids) <= 20 or any(len(x) != 32 or any(c not in "0123456789abcdef" for c in x) for x in run_ids):
            raise InvalidRequest("ids must be 1 to 20 comma-separated run ids.")
        out = []
        for rid in run_ids:
            try:
                with store.session(rid) as sim:
                    out.append({"runId": rid, **sim.strategy()})
            except UPSError:
                continue                                  # expired or deleted: skip it
        return {"runs": out}

    @app.post("/api/runs", status_code=201)
    def create_run(body: CreateRunIn):
        if (body.scenarioId is None) == (body.projectId is None):
            raise InvalidRequest("Give either scenarioId or projectId.")
        project_id = None
        if body.projectId:
            proj = store.get_project(body.projectId)
            sc, core, project_id = scenario_or_404(proj["scenarioId"]), ProjectSettings.from_dict(proj["settings"]), proj["projectId"]
            if not core.name:
                core = ProjectSettings.from_dict({**proj["settings"], "name": proj["name"]})
        else:
            sc = scenario_or_404(body.scenarioId)
            core = body.settings.to_core() if body.settings else ProjectSettings()
        sim = Simulation(sc, core)
        run_id = store.create(sim, project_id)
        return state(run_id, sim)

    @app.get("/api/runs/{run_id}")
    def get_run(run_id: str = Path(pattern=RUN_ID)):
        with store.session(run_id) as sim:
            return state(run_id, sim)

    @app.post("/api/runs/{run_id}/advance")
    def advance(body: AdvanceIn, run_id: str = Path(pattern=RUN_ID)):
        with store.session(run_id, write=True) as sim:
            if body.untilNextEvent:
                sim.advance_to_next_event()
            else:
                sim.advance(body.days)
            return state(run_id, sim)

    @app.post("/api/runs/{run_id}/decisions")
    def submit_decision(body: DecisionIn, run_id: str = Path(pattern=RUN_ID)):
        with store.session(run_id, write=True) as sim:
            sim.submit_decision(body.eventId, body.decisionId, body.optionId)
            return state(run_id, sim)

    @app.get("/api/runs/{run_id}/decisions/preview")
    def preview_decision(run_id: str = Path(pattern=RUN_ID)):
        """Compare strategies: the forecast after each option of the waiting decision."""
        with store.session(run_id) as sim:
            return {"runId": run_id, "options": sim.preview_options()}

    @app.get("/api/runs/{run_id}/advice")
    def advice(run_id: str = Path(pattern=RUN_ID)):
        with store.session(run_id) as sim:
            return {"runId": run_id, **advise(sim)}

    @app.get("/api/runs/{run_id}/history")
    def history(run_id: str = Path(pattern=RUN_ID)):
        with store.session(run_id) as sim:
            return {"runId": run_id, "entries": sim.history}

    @app.get("/api/runs/{run_id}/summary")
    def summary(run_id: str = Path(pattern=RUN_ID)):
        with store.session(run_id) as sim:
            return {"runId": run_id, **sim.health_summary()}

    @app.get("/api/runs/{run_id}/replay")
    def replay(run_id: str = Path(pattern=RUN_ID)):
        with store.session(run_id) as sim:
            return {"runId": run_id, "frames": sim.replay_frames()}

    @app.post("/api/runs/restore")
    def restore_run(body: RestoreIn):
        try:
            with store.session(body.runId) as sim:          # still on the server: nothing to do
                return state(body.runId, sim)
        except RunNotFoundError:
            pass
        sc = scenario_or_404(body.scenarioId)
        core = body.settings.to_core() if body.settings else ProjectSettings()
        actions = [a.model_dump(exclude_none=True) for a in body.actions]
        for a in actions:
            if a["type"] == "advance" and "days" not in a or a["type"] == "decision" and len(a) != 4:
                raise InvalidRequest("The run backup is damaged and cannot be restored.")
        try:
            sim = Simulation.replay(sc, actions, core, body.resetCount)
        except UPSError as e:
            raise InvalidRequest("The run backup no longer matches this scenario, so it cannot be restored.",
                                 {"reason": str(e)}) from None
        store.create(sim, None, run_id=body.runId)
        return state(body.runId, sim)

    @app.post("/api/runs/{run_id}/rewind", status_code=201)
    def rewind(body: RewindIn, run_id: str = Path(pattern=RUN_ID)):
        """Go back to an earlier decision and choose again. The original run is kept, so the two
        strategies can be compared; the new run starts with that decision waiting."""
        rec = store.get(run_id)
        with rec.lock:
            sim = rec.sim
            actions = sim.actions_before_decision(body.decision)
            new = Simulation.replay(sim.scenario, actions, sim.settings)
        new_id = store.create(new, rec.project_id)
        return state(new_id, new)

    @app.post("/api/runs/{run_id}/reset")
    def reset(run_id: str = Path(pattern=RUN_ID)):
        with store.session(run_id, write=True) as sim:
            sim.reset()
            return state(run_id, sim)

    @app.delete("/api/runs/{run_id}", status_code=204)
    def delete_run(run_id: str = Path(pattern=RUN_ID)):
        store.delete(run_id)
        return Response(status_code=204)

    # ----- client ----------------------------------------------------------
    @app.get("/", include_in_schema=False)
    def index():
        return FileResponse(settings.client_dir / "index.html")

    app.mount("/static", StaticFiles(directory=settings.client_dir), name="static")
    return app

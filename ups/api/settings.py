"""API settings, read from environment variables (all optional)."""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Optional, Tuple

ROOT = Path(__file__).resolve().parents[2]


def _int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, default))
    except ValueError:
        return default


def _list(name: str) -> Tuple[str, ...]:
    return tuple(x.strip() for x in os.environ.get(name, "").split(",") if x.strip())


@dataclass
class Settings:
    scenarios_dir: Path = ROOT / "scenarios"
    client_dir: Path = ROOT / "client"
    db_path: str = ":memory:"           # SQLite file; ":memory:" keeps nothing after a restart
    run_ttl_minutes: int = 10080        # a run is deleted after this long without activity (7 days)
    max_runs: int = 500                 # oldest-idle runs are evicted beyond this
    rate_limit_per_minute: int = 120    # per client address; 0 disables
    access_token: Optional[str] = None  # if set, /api/* requires header X-Access-Token
    cors_origins: Tuple[str, ...] = ()  # allowed browser origins; empty = same-origin only
    log_level: str = "INFO"
    host: str = "127.0.0.1"             # used by `python -m ups.api.main`
    port: int = 8000

    @classmethod
    def from_env(cls) -> "Settings":
        return cls(
            scenarios_dir=Path(os.environ.get("UPS_SCENARIOS_DIR") or ROOT / "scenarios"),
            cors_origins=_list("UPS_CORS_ORIGINS"),
            log_level=(os.environ.get("UPS_LOG_LEVEL") or "INFO").upper(),
            host=os.environ.get("UPS_HOST") or "127.0.0.1",
            port=_int("UPS_PORT", 8000),
            db_path=os.environ.get("UPS_DB_PATH") or str(ROOT / "data" / "ups.sqlite3"),
            run_ttl_minutes=_int("UPS_RUN_TTL_MINUTES", 10080),
            max_runs=_int("UPS_MAX_RUNS", 500),
            rate_limit_per_minute=_int("UPS_RATE_LIMIT_PER_MINUTE", 120),
            access_token=os.environ.get("UPS_ACCESS_TOKEN") or None,
        )

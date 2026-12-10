"""Entry point: `uvicorn ups.api.main:app`"""
from .app import create_app

app = create_app()


if __name__ == "__main__":  # production-style start: python -m ups.api.main
    import uvicorn
    from .settings import Settings
    cfg = Settings.from_env()
    uvicorn.run(app, host=cfg.host, port=cfg.port, log_level=cfg.log_level.lower())

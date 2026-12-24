"""Whether the app can read its database, for the operator's commands and the sign-in page."""
from functools import cache

from fastapi import HTTPException, Response
from sqlalchemy.exc import DBAPIError

from platform_app import build
from platform_app.database import is_busy, read_transaction


def install(app, engine, registration_code):
    @cache
    def name():  # At the first request, because it can ask Git.
        try:
            return build.current()
        except build.UnknownBuild:
            return None

    @app.get("/api/health")
    def health(response: Response):
        response.headers["Cache-Control"] = "no-store"
        try:
            with read_transaction(engine) as connection:
                connection.exec_driver_sql("SELECT count(*) FROM platform_version").fetchone()
        except DBAPIError as exc:
            if is_busy(exc):
                raise
            raise HTTPException(503, "The database cannot be read") from exc
        return {"status": "ok", "build": name(), "registration_open": bool(registration_code)}

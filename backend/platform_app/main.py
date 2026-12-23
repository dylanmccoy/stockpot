"""Private platform application. Run with an explicit, new database path."""

import hashlib
import os
import secrets
import time
from pathlib import Path

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pwdlib import PasswordHash
from pydantic import Field
from sqlalchemy.exc import IntegrityError

from platform_app import (
    catalog_routes,
    challenges,
    conversion_routes,
    cook_routes,
    cook_sessions_routes,
    evaluation_bundle,
    evaluation_import,
    evaluation_runs,
    food_resolution,
    groceries,
    image_source,
    import_routes,
    interchange_routes,
    learning,
    meal_completion_routes,
    meals_routes,
    measurement_routes,
    preference_routes,
    promotion,
    prompt_exchange_routes,
    qualification,
    queue_client,
    recipe_routes,
    recognition_routes,
    refusals,
    regeneration,
    stock_routes,
    training_export,
)
from platform_app.database import one, open_database, read_transaction, write_transaction
from platform_app.recipes import StrictModel, execute, uid
from platform_app.refusals import refuse
from platform_app.worker import worker_status

passwords = PasswordHash.recommended()


class Credentials(StrictModel):
    username: str = Field(pattern=r"^[A-Za-z0-9_.-]{3,50}$")
    password: str = Field(min_length=8, max_length=128)












def token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


def create_app(path: Path, registration_code: str | None = None, frontend_dist: Path | None = None, *,
               inference: queue_client.Provider | None = None, clock=time.time):
    path = path.resolve()
    engine = open_database(path)
    app = FastAPI(title="Stockpot platform")
    app.state.engine = engine
    refusals.install(app)

    def authenticate(authorization: str | None = Header(default=None)):
        if not authorization or not authorization.startswith("Bearer "):
            raise HTTPException(401, "Sign in required")
        with read_transaction(engine) as connection:
            actor = one(connection, """SELECT u.id, u.household_id, u.username FROM sessions s
                JOIN users u ON u.id = s.user_id
                WHERE s.token_hash = :token AND s.expires_at > :now""",
                token=token_hash(authorization[7:]), now=int(time.time()))
        if not actor:
            raise HTTPException(401, "Sign in required")
        return actor

    def session(connection, user_id):
        token = secrets.token_urlsafe(32)
        execute(connection, "INSERT INTO sessions VALUES (:hash, :user, :expires)",
                hash=token_hash(token), user=user_id, expires=int(time.time()) + 86400 * 30)
        return {"token": token}

    @app.post("/api/register", status_code=201)
    def register(payload: Credentials, x_registration_code: str | None = Header(default=None)):
        if not registration_code or not secrets.compare_digest(x_registration_code or "", registration_code):
            raise HTTPException(403, "Registration disabled or invalid code")
        hashed = passwords.hash(payload.password)
        try:
            with write_transaction(engine) as connection:
                household, user = uid(), uid()
                execute(connection, "INSERT INTO households VALUES (:id)", id=household)
                execute(connection, "INSERT INTO users VALUES (:id, :household, :username, :hash)",
                        id=user, household=household, username=payload.username, hash=hashed)
                return session(connection, user)
        except IntegrityError as exc:
            raise refuse(409, "already_exists", "Username already exists") from exc

    @app.post("/api/login")
    def login(payload: Credentials):
        with read_transaction(engine) as connection:
            user = one(connection, "SELECT id, password_hash FROM users WHERE username = :username",
                       username=payload.username)
        if not user or not passwords.verify(payload.password, user["password_hash"]):
            raise refuse(401, "invalid_credentials", "Invalid credentials")
        with write_transaction(engine) as connection:
            return session(connection, user["id"])

    @app.post("/api/logout")
    def logout(authorization: str | None = Header(default=None), actor=Depends(authenticate)):
        with write_transaction(engine) as connection:
            execute(connection, "DELETE FROM sessions WHERE token_hash = :token AND user_id = :user",
                    token=token_hash(authorization[7:]), user=actor["id"])
        return {"ok": True}

    # Each feature module registers its own routes. Add a feature with one line here.
    recipe_routes.install(app, authenticate, engine)
    preference_routes.install(app, authenticate, engine)
    measurement_routes.install(app, authenticate, engine)
    promotion.install(app, authenticate, engine)
    food_resolution.install(app, authenticate, engine, inference, lambda: worker_status(path))
    cook_routes.install(app, authenticate, engine)
    meals_routes.install(app, authenticate, engine)
    cook_sessions_routes.install(app, authenticate, engine, clock)
    meal_completion_routes.install(app, authenticate, engine, clock)
    conversion_routes.install(app, authenticate, engine, inference, lambda: worker_status(path))
    import_routes.install(app, authenticate, engine, path, inference)
    regeneration.install(app, authenticate, engine, inference)
    interchange_routes.install(app, authenticate, engine)
    prompt_exchange_routes.install(app, authenticate, engine)
    catalog_routes.install(app, authenticate, engine)
    image_source.install(app, authenticate, engine, inference, lambda: worker_status(path))
    recognition_routes.install(app, authenticate, engine, inference)
    stock_routes.install(app, authenticate, engine)
    groceries.install(app, authenticate, engine)
    learning.install(app, authenticate, engine)
    evaluation_runs.install(app, authenticate, engine, inference, lambda: worker_status(path))
    evaluation_bundle.install(app, authenticate, engine)
    evaluation_import.install(app, authenticate, engine)
    qualification.install(app, authenticate, engine)
    training_export.install(app, authenticate, engine)
    challenges.install(app, authenticate, engine)

    if frontend_dist is not None:
        if not (frontend_dist / "platform.html").is_file():
            raise RuntimeError("Build the platform frontend before serving it")
        app.mount("/assets", StaticFiles(directory=frontend_dist / "assets"), name="platform-assets")

        @app.get("/", include_in_schema=False)
        def frontend():
            return FileResponse(frontend_dist / "platform.html")

    return app


def from_environment():
    path = os.environ.get("STOCKPOT_PLATFORM_DB")
    if not path:
        raise RuntimeError("Set STOCKPOT_PLATFORM_DB to a separate platform database path")
    dist = os.environ.get("STOCKPOT_PLATFORM_FRONTEND")
    return create_app(Path(path), os.environ.get("STOCKPOT_PLATFORM_REGISTRATION_CODE"), Path(dist) if dist else None,
                      inference=queue_client.from_environment())

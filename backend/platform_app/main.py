"""Private platform application. Run with an explicit, new database path."""

import hashlib
import os
import secrets
import time
from pathlib import Path
from typing import Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request, Response
from starlette.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pwdlib import PasswordHash
from pydantic import Field
from sqlalchemy.exc import IntegrityError

from platform_app.capture import MAX_BYTES
from platform_app.imports import (Approval, Candidate, Correction, Review, capture, delete_import, list_imports, read_import, review, select_candidate, source_bytes)
from platform_app.public_url import FetchError, destination, fetch_public
from platform_app.imports import existing_url_matches, record_url_failure, url_receipt
from platform_app.database import one, open_database, write_transaction
from platform_app.interchange import (
    InterchangeError,
    export_document,
    parse_interchange,
    remap_for_import,
    summarize_import,
    validate_for_edit,
)
from platform_app.prompt_exchange import (
    ExchangeActionRequest,
    ExchangeExportRequest,
    ExchangePreviewRequest,
    ExchangeValidateRequest,
    approve_exchange,
    build_prompt_preview,
    cancel_exchange,
    ensure_exchange_table,
    export_exchange,
    get_exchange,
    reject_exchange,
    validate_exchange,
)
from platform_app.recipes import Save, StrictModel, encode, execute, lookup_operation, persist_document, read_recipe, save_recipe, uid

passwords = PasswordHash.recommended()


class Credentials(StrictModel):
    username: str = Field(pattern=r"^[A-Za-z0-9_.-]{3,50}$")
    password: str = Field(min_length=8, max_length=128)


class InterchangePreview(StrictModel):
    format: Literal["yaml", "json"]
    content: str
    mode: Literal["import", "edit"] = "import"
    recipe_id: str | None = Field(default=None, max_length=128)
    base_revision: str | None = Field(default=None, max_length=128)


class InterchangeImport(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    format: Literal["yaml", "json"]
    content: str


class InterchangeEdit(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    format: Literal["yaml", "json"]
    content: str
    base_revision: str = Field(min_length=1, max_length=128)


class URLImport(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    url: str = Field(min_length=1, max_length=2048)
    decision: Literal["recheck", "copy"] | None = None


def token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


def create_app(path: Path, registration_code: str | None = None, frontend_dist: Path | None = None):
    engine = open_database(path)
    ensure_exchange_table(engine)
    app = FastAPI(title="Stockpot platform")
    app.state.engine = engine

    def authenticate(authorization: str | None = Header(default=None)):
        if not authorization or not authorization.startswith("Bearer "):
            raise HTTPException(401, "Sign in required")
        with engine.connect() as connection:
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
            raise HTTPException(409, "Username already exists") from exc

    @app.post("/api/login")
    def login(payload: Credentials):
        with engine.connect() as connection:
            user = one(connection, "SELECT id, password_hash FROM users WHERE username = :username",
                       username=payload.username)
        if not user or not passwords.verify(payload.password, user["password_hash"]):
            raise HTTPException(401, "Invalid credentials")
        with write_transaction(engine) as connection:
            return session(connection, user["id"])

    @app.post("/api/logout")
    def logout(authorization: str | None = Header(default=None), actor=Depends(authenticate)):
        with write_transaction(engine) as connection:
            execute(connection, "DELETE FROM sessions WHERE token_hash = :token AND user_id = :user",
                    token=token_hash(authorization[7:]), user=actor["id"])
        return {"ok": True}

    @app.get("/api/recipes")
    def list_recipes(actor=Depends(authenticate)):
        with engine.connect() as connection:
            rows = execute(connection, """SELECT r.id FROM recipes r
                WHERE household_id = :household ORDER BY r.id""", household=actor["household_id"]).all()
            return [read_recipe(connection, actor, row[0]) for row in rows]

    @app.get("/api/recipes/{recipe_id}")
    def get_recipe(recipe_id: str, actor=Depends(authenticate)):
        with engine.connect() as connection:
            return read_recipe(connection, actor, recipe_id)

    @app.post("/api/recipes", status_code=201)
    def create_recipe(payload: Save, actor=Depends(authenticate)):
        return save_recipe(engine, actor, payload)

    @app.put("/api/recipes/{recipe_id}")
    def edit_recipe(recipe_id: str, payload: Save, actor=Depends(authenticate)):
        return save_recipe(engine, actor, payload, recipe_id)

    @app.post("/api/imports", status_code=201)
    async def start_import(request: Request, x_import_key: str = Header(),
                           x_source_origin: str | None = Header(default=None),
                           x_source_method: str = Header(default="paste"), actor=Depends(authenticate)):
        if x_source_method not in ("paste", "upload"):
            raise HTTPException(422, "Invalid acquisition method")
        media_type = request.headers.get("content-type", "").split(";")[0].strip().lower()
        data = bytearray()
        async for chunk in request.stream():
            if len(data) + len(chunk) > MAX_BYTES:
                raise HTTPException(413, "Source exceeds 20 MB")
            data.extend(chunk)
        return await run_in_threadpool(capture, engine, actor, x_import_key, bytes(data),
                                       media_type, x_source_method, x_source_origin)

    @app.post("/api/imports/url", status_code=201)
    def import_url(payload: URLImport, actor=Depends(authenticate)):
        url = None
        try:
            url, _, _ = destination(payload.url)
            identity = ["url", url, payload.decision]
            prior = url_receipt(engine, actor, payload.operation_id, identity)
            if prior:
                return prior
            if payload.decision is None:
                matches = existing_url_matches(engine, actor, url)
                if matches:
                    raise HTTPException(409, {"message": "This source was imported before.", "matches": matches})
            raw, media, final_url = fetch_public(url)
            return capture(engine, actor, payload.operation_id, raw, media, "url", final_url,
                           identity=identity, decision=payload.decision)
        except FetchError as exc:
            record_url_failure(engine, actor, payload.operation_id, url, str(exc))
            raise HTTPException(422, {"message": str(exc), "fallback": "paste"}) from exc
        except HTTPException as exc:
            if exc.status_code == 422:
                record_url_failure(engine, actor, payload.operation_id, url, "Source could not be reviewed.")
                raise HTTPException(422, {"message": str(exc.detail), "fallback": "paste"}) from exc
            raise

    @app.get("/api/imports")
    def imports_list(actor=Depends(authenticate)):
        with engine.connect() as connection:
            return list_imports(connection, actor)

    @app.get("/api/imports/{import_id}")
    def import_detail(import_id: str, actor=Depends(authenticate)):
        with engine.connect() as connection:
            return read_import(connection, actor, import_id)

    @app.get("/api/imports/{import_id}/source")
    def import_source(import_id: str, actor=Depends(authenticate)):
        with engine.connect() as connection:
            data = source_bytes(connection, actor, import_id)
        return Response(data, media_type="application/octet-stream", headers={
            "Content-Disposition": 'attachment; filename="source.bin"',
            "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store"})

    @app.post("/api/imports/{import_id}/candidate")
    def choose_candidate(import_id: str, payload: Candidate, actor=Depends(authenticate)):
        return select_candidate(engine, actor, import_id, payload)

    @app.put("/api/imports/{import_id}")
    def correct_import(import_id: str, payload: Correction, actor=Depends(authenticate)):
        return review(engine, actor, import_id, payload, "edit")

    @app.post("/api/imports/{import_id}/approve")
    def approve_import(import_id: str, payload: Approval, actor=Depends(authenticate)):
        return review(engine, actor, import_id, payload, "approve")

    @app.post("/api/imports/{import_id}/reject")
    def reject_import(import_id: str, payload: Review, actor=Depends(authenticate)):
        return review(engine, actor, import_id, payload, "reject")

    @app.delete("/api/imports/{import_id}")
    def remove_import(import_id: str, x_operation_key: str = Header(), actor=Depends(authenticate)):
        return delete_import(engine, actor, import_id, x_operation_key)

    @app.get("/api/recipes/{recipe_id}/export")
    def export_recipe(
        recipe_id: str,
        fmt: Literal["yaml", "json"] = Query(default="yaml", alias="format"),
        actor=Depends(authenticate),
    ):
        with engine.connect() as connection:
            current = read_recipe(connection, actor, recipe_id)
        return {
            "format": fmt,
            "recipe_id": current["id"],
            "revision_id": current["revision_id"],
            "number": current["number"],
            "content": export_document(current["document"], fmt),
        }

    @app.post("/api/interchange/preview")
    def preview_interchange(payload: InterchangePreview, actor=Depends(authenticate)):
        try:
            doc = parse_interchange(payload.format, payload.content)
        except InterchangeError as exc:
            return {"valid": False, "errors": exc.errors}
        if payload.mode == "import":
            normalized, id_map = remap_for_import(doc)
            return {
                "valid": True,
                "errors": [],
                "mode": "import",
                "summary": summarize_import(normalized, id_map),
                "conflict": False,
            }
        if not payload.recipe_id:
            return {
                "valid": False,
                "errors": [{"path": "recipe_id", "message": "Recipe id is required for edit preview.", "hint": "Open an existing recipe to edit it in place."}],
            }
        with engine.connect() as connection:
            current = read_recipe(connection, actor, payload.recipe_id)
        conflict = payload.base_revision is not None and payload.base_revision != current["revision_id"]
        try:
            _, summary = validate_for_edit(doc, current["document"])
        except InterchangeError as exc:
            return {
                "valid": False,
                "errors": exc.errors,
                "mode": "edit",
                "conflict": conflict,
                "current_revision": current["revision_id"],
            }
        return {
            "valid": True,
            "errors": [],
            "mode": "edit",
            "summary": summary,
            "conflict": conflict,
            "current_revision": current["revision_id"],
        }

    @app.post("/api/interchange/import", status_code=201)
    def import_interchange(payload: InterchangeImport, actor=Depends(authenticate)):
        fingerprint = hashlib.sha256(encode({"action": "import", **payload.model_dump()}).encode()).hexdigest()
        with write_transaction(engine) as connection:
            cached = lookup_operation(connection, actor, payload.operation_id, fingerprint)
            if cached is not None:
                return cached
            try:
                doc = parse_interchange(payload.format, payload.content)
            except InterchangeError as exc:
                raise HTTPException(422, {"message": exc.errors[0]["message"], "errors": exc.errors}) from exc
            normalized, _ = remap_for_import(doc)
            return persist_document(
                connection, actor, uid(), None, normalized,
                payload.operation_id, fingerprint, action="recipe.imported",
            )

    @app.put("/api/recipes/{recipe_id}/interchange")
    def edit_recipe_interchange(recipe_id: str, payload: InterchangeEdit, actor=Depends(authenticate)):
        fingerprint = hashlib.sha256(encode({"action": "edit_interchange", "recipe_id": recipe_id, **payload.model_dump()}).encode()).hexdigest()
        with write_transaction(engine) as connection:
            cached = lookup_operation(connection, actor, payload.operation_id, fingerprint)
            if cached is not None:
                return cached
            current = read_recipe(connection, actor, recipe_id)
            if payload.base_revision != current["revision_id"]:
                raise HTTPException(409, {"message": "Recipe changed", "current_revision": current["revision_id"]})
            try:
                doc = parse_interchange(payload.format, payload.content)
                normalized, _ = validate_for_edit(doc, current["document"])
            except InterchangeError as exc:
                raise HTTPException(422, {"message": exc.errors[0]["message"], "errors": exc.errors}) from exc
            return persist_document(
                connection, actor, recipe_id, current, normalized,
                payload.operation_id, fingerprint, action="recipe.interchange_saved",
            )

    @app.post("/api/recipes/{recipe_id}/prompt-exchanges/preview")
    def preview_prompt_exchange(
        recipe_id: str,
        payload: ExchangePreviewRequest,
        actor=Depends(authenticate),
    ):
        with engine.connect() as connection:
            current = read_recipe(connection, actor, recipe_id)
        return build_prompt_preview(current["document"], current["revision_id"], payload.instructions)

    @app.post("/api/recipes/{recipe_id}/prompt-exchanges", status_code=201)
    def create_prompt_exchange(
        recipe_id: str,
        payload: ExchangeExportRequest,
        actor=Depends(authenticate),
    ):
        return export_exchange(engine, actor, recipe_id, payload)

    @app.get("/api/prompt-exchanges/{exchange_id}")
    def read_prompt_exchange(exchange_id: str, actor=Depends(authenticate)):
        return get_exchange(engine, actor, exchange_id)

    @app.post("/api/prompt-exchanges/{exchange_id}/validate")
    def validate_prompt_exchange(
        exchange_id: str,
        payload: ExchangeValidateRequest,
        actor=Depends(authenticate),
    ):
        return validate_exchange(engine, actor, exchange_id, payload)

    @app.post("/api/prompt-exchanges/{exchange_id}/approve")
    def approve_prompt_exchange(
        exchange_id: str,
        payload: ExchangeActionRequest,
        actor=Depends(authenticate),
    ):
        return approve_exchange(engine, actor, exchange_id, payload)

    @app.post("/api/prompt-exchanges/{exchange_id}/reject")
    def reject_prompt_exchange(
        exchange_id: str,
        payload: ExchangeActionRequest,
        actor=Depends(authenticate),
    ):
        return reject_exchange(engine, actor, exchange_id, payload)

    @app.post("/api/prompt-exchanges/{exchange_id}/cancel")
    def cancel_prompt_exchange(
        exchange_id: str,
        payload: ExchangeActionRequest,
        actor=Depends(authenticate),
    ):
        return cancel_exchange(engine, actor, exchange_id, payload)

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
    return create_app(Path(path), os.environ.get("STOCKPOT_PLATFORM_REGISTRATION_CODE"), Path(dist) if dist else None)

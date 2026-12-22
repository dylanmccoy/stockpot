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
from platform_app.database import one, open_database, read_transaction, write_transaction
from platform_app import queue_client, stages
from platform_app.worker import worker_status
from platform_app import history as lifecycle
from platform_app import components, promotion, refresh
from platform_app import cook_plan, cook_records
from platform_app import view_preferences
from platform_app import conversion, food_resolution
from platform_app.interchange import (
    InterchangeError, broken_links, export_document, parse_interchange, remap_for_import,
    summarize_import, validate_for_edit,
)
from platform_app.prompt_exchange import (
    ExchangeActionRequest,
    ExchangeApproveRequest,
    ExchangeExportRequest,
    ExchangePreviewRequest,
    ExchangeValidateRequest,
    approve_exchange,
    build_prompt_preview,
    cancel_exchange,
    export_exchange,
    get_exchange,
    list_exchanges,
    reject_exchange,
    validate_exchange,
)
from platform_app.ingredient_parser import interpret
from platform_app.measurement_evidence import list_evidence, read_accounting, recipe_candidates
from platform_app.measurements import (Presentation, Temperature, SumRequest, PersonalUnits, present, present_temperature, sum_amounts, read_personal_units, remember_personal_units, TrustedEstimates, trusted_estimates, save_trusted_estimates, scoped_display_preferences)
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


class IngredientPreview(StrictModel):
    text: str = Field(min_length=1, max_length=4000)


class URLImport(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    url: str = Field(min_length=1, max_length=2048)
    decision: Literal["recheck", "copy"] | None = None


def token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


def create_app(path: Path, registration_code: str | None = None, frontend_dist: Path | None = None, *,
               inference: queue_client.Provider | None = None):
    path = path.resolve()
    engine = open_database(path)
    app = FastAPI(title="Stockpot platform")
    app.state.engine = engine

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
            raise HTTPException(409, "Username already exists") from exc

    @app.post("/api/login")
    def login(payload: Credentials):
        with read_transaction(engine) as connection:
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

    @app.post("/api/ingredients/interpret")
    def ingredient_preview(payload: IngredientPreview, actor=Depends(authenticate)):
        return interpret(payload.text).model_copy(update={"source_text": payload.text}).model_dump()

    @app.get("/api/recipes")
    def list_recipes(include_archived: bool = False, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            rows = execute(connection, """SELECT r.id FROM recipes r
                WHERE household_id = :household AND (r.archived = 0 OR :include)
                ORDER BY r.id""", household=actor["household_id"], include=int(include_archived)).all()
            families = execute(connection, """WITH RECURSIVE family(id, root) AS (
                SELECT id, id FROM recipes WHERE household_id = :household AND source_revision_id IS NULL
                UNION ALL SELECT r.id, f.root FROM family f JOIN revisions v ON v.recipe_id = f.id
                JOIN recipes r ON r.source_revision_id = v.id WHERE r.household_id = :household
            ) SELECT id, root FROM family""", household=actor["household_id"]).mappings().all()
            roots = {row["id"]: row["root"] for row in families}
            result = []
            for row in rows:
                recipe = read_recipe(connection, actor, row[0])
                root = roots[row[0]]
                recipe["family_id"] = root
                recipe["family_title"] = read_recipe(connection, actor, root)["document"]["title"]
                result.append(recipe)
            return result

    @app.get("/api/recipes/{recipe_id}")
    def get_recipe(recipe_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return read_recipe(connection, actor, recipe_id)

    @app.post("/api/recipes", status_code=201)
    def create_recipe(payload: Save, actor=Depends(authenticate)):
        if payload.operation_id.startswith("internal:"):
            raise HTTPException(422, "Reserved operation key")
        return save_recipe(engine, actor, payload)

    @app.put("/api/recipes/{recipe_id}")
    def edit_recipe(recipe_id: str, payload: Save, actor=Depends(authenticate)):
        if payload.operation_id.startswith("internal:"):
            raise HTTPException(422, "Reserved operation key")
        return save_recipe(engine, actor, payload, recipe_id)

    @app.get("/api/preferences/recipe-view")
    def recipe_view_preference(recipe_id: str | None = Query(default=None, max_length=128), actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return view_preferences.read_view(connection, actor, recipe_id)

    @app.put("/api/preferences/recipe-view")
    def save_recipe_view_preference(payload: view_preferences.RecipeViewWrite, actor=Depends(authenticate)):
        return view_preferences.save_view(engine, actor, payload)

    @app.get("/api/preferences/kitchen-view")
    def kitchen_view_preference(actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return view_preferences.read_kitchen_view(connection, actor)

    @app.put("/api/preferences/kitchen-view")
    def save_kitchen_view_preference(payload: view_preferences.KitchenViewWrite, actor=Depends(authenticate)):
        return view_preferences.save_kitchen_view(engine, actor, payload)

    @app.get("/api/preferences/display")
    def personal_display(actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return read_personal_units(connection, actor)

    @app.post("/api/preferences/display")
    def save_personal_display(payload: PersonalUnits, actor=Depends(authenticate)):
        return remember_personal_units(engine, actor, payload)

    @app.get("/api/preferences/trusted-estimates")
    def get_trusted_estimates(actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return trusted_estimates(connection, actor["household_id"])

    @app.post("/api/preferences/trusted-estimates")
    def set_trusted_estimates(payload: TrustedEstimates, actor=Depends(authenticate)):
        return save_trusted_estimates(engine, actor, payload)

    from platform_app.measurement_routes import install as install_measurements
    install_measurements(app, authenticate, engine)
    promotion.install(app, authenticate, engine)
    food_resolution.install(app, authenticate, engine, inference, lambda: worker_status(path))

    @app.get("/api/measurements/candidates")
    def measurement_candidates(actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return recipe_candidates(connection, actor)

    @app.post("/api/measurements/temperature")
    def convert_temperature(payload: Temperature, actor=Depends(authenticate)):
        try:
            return present_temperature(payload)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc

    @app.post("/api/measurements/sum")
    def sum_measurements(payload: SumRequest, actor=Depends(authenticate)):
        try:
            return sum_amounts(payload.amounts, payload.convention, payload.target)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc

    @app.post("/api/recipes/{recipe_id}/measurements")
    def recipe_measurements(recipe_id: str, payload: Presentation, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            recipe = read_recipe(connection, actor, recipe_id)
            if payload.revision_id is not None and payload.revision_id != recipe["revision_id"]:
                raise HTTPException(409, {"message": "Recipe changed", "current_revision": recipe["revision_id"]})
            records = list_evidence(connection, actor)
            accounting = read_accounting(connection, actor) if payload.accounting else []
            display, categories = scoped_display_preferences(connection, actor)
            if payload.mode == "personal" and payload.personal is None:
                payload = payload.model_copy(update={"personal": read_personal_units(connection, actor)["mode"]})
        try:
            return present(recipe["document"], payload, records, accounting, display, categories)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc

    @app.get("/api/recipes/{recipe_id}/cook-plan")
    def get_cook_plan(recipe_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return cook_plan.read_plan(connection, actor, recipe_id)

    @app.post("/api/recipes/{recipe_id}/cook-plan/preview")
    def preview_cook_plan(recipe_id: str, payload: cook_plan.PlanPreview, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return cook_plan.preview_plan(connection, actor, recipe_id, payload)

    @app.put("/api/recipes/{recipe_id}/cook-plan")
    def put_cook_plan(recipe_id: str, payload: cook_plan.PlanSave, actor=Depends(authenticate)):
        return cook_plan.save_plan(engine, actor, recipe_id, payload)

    @app.delete("/api/recipes/{recipe_id}/cook-plan")
    def remove_cook_plan(recipe_id: str, payload: cook_plan.PlanDelete, actor=Depends(authenticate)):
        return cook_plan.delete_plan(engine, actor, recipe_id, payload)

    @app.post("/api/recipes/{recipe_id}/cook-reviews", status_code=201)
    def review_cook(recipe_id: str, payload: cook_records.Review, actor=Depends(authenticate)):
        return cook_records.review(engine, actor, recipe_id, payload)

    @app.get("/api/recipes/{recipe_id}/cook-reviews")
    def pending_cook_reviews(recipe_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return cook_records.pending(connection, actor, recipe_id)

    @app.delete("/api/cook-reviews/{review_id}")
    def cancel_cook_review(review_id: str, actor=Depends(authenticate)):
        return cook_records.cancel(engine, actor, review_id)

    @app.post("/api/cooks", status_code=201)
    def complete_cook(payload: cook_records.Complete, actor=Depends(authenticate)):
        return cook_records.complete(engine, actor, payload)

    @app.get("/api/cooks/{cook_id}/proposal")
    def propose_cook(cook_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return cook_records.proposal(connection, actor, cook_id)

    @app.get("/api/recipes/{recipe_id}/cooks")
    def cook_history(recipe_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return cook_records.history(connection, actor, recipe_id)

    @app.get("/api/recipes/{recipe_id}/conversions")
    def list_conversions(recipe_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return conversion.listing(connection, actor, recipe_id)

    @app.post("/api/recipes/{recipe_id}/conversions", status_code=201)
    def open_conversion(recipe_id: str, payload: conversion.Create, actor=Depends(authenticate)):
        return conversion.create(engine, actor, recipe_id, payload)

    @app.get("/api/conversions/{conversion_id}")
    def read_conversion(conversion_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return conversion.read(connection, actor, conversion_id)

    @app.patch("/api/conversions/{conversion_id}")
    def change_conversion(conversion_id: str, payload: conversion.Change, actor=Depends(authenticate)):
        return conversion.change(engine, actor, conversion_id, payload)

    @app.post("/api/conversions/{conversion_id}/transfer/preview")
    def preview_conversion_transfer(
            conversion_id: str, payload: conversion.TransferPreview, actor=Depends(authenticate)):
        return conversion.preview_transfer(engine, actor, conversion_id, payload)

    @app.post("/api/conversions/{conversion_id}/transfer", status_code=201)
    def transfer_conversion(conversion_id: str, payload: conversion.Transfer, actor=Depends(authenticate)):
        return conversion.transfer(engine, actor, conversion_id, payload)

    @app.post("/api/conversions/{conversion_id}/decision")
    def decide_conversion(conversion_id: str, payload: conversion.Decision, actor=Depends(authenticate)):
        return conversion.decide(engine, actor, conversion_id, payload)

    @app.get("/api/recipes/{recipe_id}/history")
    def recipe_history(recipe_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return lifecycle.history(connection, actor, recipe_id)

    @app.get("/api/recipes/{recipe_id}/compare")
    def compare_revisions(recipe_id: str, before: str, after: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            read_recipe(connection, actor, recipe_id)
            a = lifecycle.revision(connection, recipe_id, before)
            b = lifecycle.revision(connection, recipe_id, after)
            return lifecycle.compare(a["document"], b["document"])

    @app.get("/api/recipes/{recipe_id}/dependencies")
    def recipe_dependencies(recipe_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return lifecycle.dependencies(connection, actor, recipe_id)

    @app.post("/api/recipes/{recipe_id}/archive")
    def archive_recipe(recipe_id: str, payload: lifecycle.Action, actor=Depends(authenticate)):
        return lifecycle.operation(engine, actor, recipe_id, "archive", payload)

    @app.post("/api/recipes/{recipe_id}/unarchive")
    def unarchive_recipe(recipe_id: str, payload: lifecycle.Action, actor=Depends(authenticate)):
        return lifecycle.operation(engine, actor, recipe_id, "unarchive", payload)

    @app.post("/api/recipes/{recipe_id}/restore")
    def restore_revision(recipe_id: str, payload: lifecycle.Restore, actor=Depends(authenticate)):
        return lifecycle.operation(engine, actor, recipe_id, "restore", payload)

    @app.post("/api/recipes/{recipe_id}/refresh")
    def refresh_recipe(recipe_id: str, payload: refresh.Request, actor=Depends(authenticate)):
        return refresh.refresh(engine, actor, recipe_id, payload, fetch=fetch_public, inference=inference)

    @app.get("/api/recipes/{recipe_id}/refresh")
    def read_refresh(recipe_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return refresh.read_proposal(connection, actor, recipe_id)

    @app.post("/api/imports/{import_id}/merge")
    def merge_refresh(import_id: str, payload: refresh.Merge, actor=Depends(authenticate)):
        return refresh.merge(engine, actor, import_id, payload)

    @app.post("/api/recipes/{recipe_id}/fork", status_code=201)
    def fork_revision(recipe_id: str, payload: lifecycle.Fork, actor=Depends(authenticate)):
        return lifecycle.operation(engine, actor, recipe_id, "fork", payload)

    @app.post("/api/recipes/{recipe_id}/purge")
    def purge_recipe(recipe_id: str, payload: lifecycle.Purge, actor=Depends(authenticate)):
        return lifecycle.operation(engine, actor, recipe_id, "purge", payload)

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
                                       media_type, x_source_method, x_source_origin, inference=inference)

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
                           identity=identity, decision=payload.decision, inference=inference)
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
        with read_transaction(engine) as connection:
            return list_imports(connection, actor)

    @app.get("/api/imports/{import_id}")
    def import_detail(import_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return read_import(connection, actor, import_id)

    @app.get("/api/imports/{import_id}/source")
    def import_source(import_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            data = source_bytes(connection, actor, import_id)
        return Response(data, media_type="application/octet-stream", headers={
            "Content-Disposition": 'attachment; filename="source.bin"',
            "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store"})

    @app.post("/api/imports/{import_id}/candidate")
    def choose_candidate(import_id: str, payload: Candidate, actor=Depends(authenticate)):
        return select_candidate(engine, actor, import_id, payload, inference=inference)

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

    def check_view(actor, import_id):
        with read_transaction(engine) as connection:
            view = stages.read_check(connection, actor, import_id)
        return {**view, "configured": inference is not None and inference.verification != "disabled",
                "verification": inference.verification if inference else None, "worker": worker_status(path)}

    @app.get("/api/imports/{import_id}/check")
    def read_import_check(import_id: str, actor=Depends(authenticate)):
        return check_view(actor, import_id)

    @app.post("/api/imports/{import_id}/check")
    def request_import_check(import_id: str, payload: stages.Request, actor=Depends(authenticate)):
        stages.request_check(engine, actor, import_id, payload, inference)
        return check_view(actor, import_id)

    @app.post("/api/imports/{import_id}/check/cancel")
    def cancel_import_check(import_id: str, payload: stages.Cancel, actor=Depends(authenticate)):
        stages.cancel_check(engine, actor, import_id, payload)
        return check_view(actor, import_id)

    @app.post("/api/components/review")
    def review_components(payload: components.Review, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return components.review(connection, actor["household_id"], payload.components)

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
        with read_transaction(engine) as connection:
            current = read_recipe(connection, actor, payload.recipe_id)
        if current.get("archived"):
            return {"valid": False, "mode": "edit", "errors": [{
                "path": "recipe_id", "message": "Restore the archived recipe before editing.",
                "hint": "Restore it to the library and reopen the editor."
            }]}
        conflict = payload.base_revision is not None and payload.base_revision != current["revision_id"]
        broken = broken_links(doc, current["document"])
        try:
            normalized, summary = validate_for_edit(doc, current["document"])
            with read_transaction(engine) as connection:
                components.validate_links(connection, actor, payload.recipe_id, normalized)
        except (InterchangeError, HTTPException) as exc:
            return {
                "valid": False,
                "errors": exc.errors if isinstance(exc, InterchangeError) else [components.preview_error(exc)],
                "broken_links": broken,
                "mode": "edit",
                "conflict": conflict,
                "current_revision": current["revision_id"],
            }
        return {
            "valid": True,
            "errors": [],
            "mode": "edit",
            "summary": summary,
            "broken_links": broken,
            "conflict": conflict,
            "current_revision": current["revision_id"],
        }

    @app.post("/api/interchange/import", status_code=201)
    def import_interchange(payload: InterchangeImport, actor=Depends(authenticate)):
        if payload.operation_id.startswith("internal:"):
            raise HTTPException(422, "Reserved operation key")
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
        if payload.operation_id.startswith("internal:"):
            raise HTTPException(422, "Reserved operation key")
        fingerprint = hashlib.sha256(encode({"action": "edit_interchange", "recipe_id": recipe_id, **payload.model_dump()}).encode()).hexdigest()
        with write_transaction(engine) as connection:
            cached = lookup_operation(connection, actor, payload.operation_id, fingerprint)
            if cached is not None:
                return cached
            current = read_recipe(connection, actor, recipe_id)
            if current.get("archived"):
                raise HTTPException(409, "Restore the archived recipe before editing")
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
            if current.get("archived"):
                raise HTTPException(409, "Restore the archived recipe before previewing an edit prompt")
        return build_prompt_preview(
            current["document"], current["revision_id"], payload.instructions, payload.purpose)

    @app.get("/api/recipes/{recipe_id}/prompt-exchanges")
    def list_prompt_exchanges(recipe_id: str, actor=Depends(authenticate)):
        return list_exchanges(engine, actor, recipe_id)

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
        payload: ExchangeApproveRequest,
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

    from platform_app.catalog_routes import install as install_catalog
    install_catalog(app, authenticate, engine)
    from platform_app.image_source import install as install_images
    install_images(app, authenticate, engine)
    from platform_app.stock_routes import install as install_stock
    install_stock(app, authenticate, engine)
    from platform_app import groceries
    from platform_app.groceries import install as install_groceries
    install_groceries(app, authenticate, engine)

    @app.post("/api/recipes/{recipe_id}/cook-plan/groceries", status_code=201)
    def create_groceries(recipe_id: str, payload: groceries.Create, actor=Depends(authenticate)):
        return groceries.create(engine, actor, recipe_id, payload)

    from platform_app.learning import install as install_learning
    install_learning(app, authenticate, engine)
    from platform_app.evaluation_runs import install as install_evaluation_runs
    install_evaluation_runs(app, authenticate, engine)

    return app


def from_environment():
    path = os.environ.get("STOCKPOT_PLATFORM_DB")
    if not path:
        raise RuntimeError("Set STOCKPOT_PLATFORM_DB to a separate platform database path")
    dist = os.environ.get("STOCKPOT_PLATFORM_FRONTEND")
    return create_app(Path(path), os.environ.get("STOCKPOT_PLATFORM_REGISTRATION_CODE"), Path(dist) if dist else None,
                      inference=queue_client.from_environment())

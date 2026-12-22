"""YAML and JSON recipe export, preview, import and edit routes."""
import hashlib
from typing import Literal

from fastapi import Depends, HTTPException, Query
from pydantic import Field

from platform_app import components
from platform_app.database import read_transaction, write_transaction
from platform_app.interchange import (
    InterchangeError, broken_links, export_document, parse_interchange, remap_for_import,
    summarize_import, validate_for_edit,
)
from platform_app.recipes import StrictModel, encode, lookup_operation, persist_document, read_recipe, uid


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


def install(app, authenticate, engine):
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

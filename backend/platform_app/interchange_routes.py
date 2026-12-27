"""YAML and JSON recipe export, preview, import and edit routes."""
from typing import Literal

from fastapi import Depends, HTTPException, Query
from pydantic import Field

from platform_app import automatic_foods, operations
from platform_app.contracts import StrictModel
from platform_app.database import read_transaction
from platform_app.interchange import (
    InterchangeError, broken_links, export_document, parse_interchange, remap_for_import,
    summarize_import, validate_for_edit,
)
from platform_app.recipes import persist_document, read_recipe, save_errors, uid
from platform_app.refusals import refuse
from platform_app.stale import recipe_changed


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
            try:
                normalized, id_map = remap_for_import(doc)
                with read_transaction(engine) as connection:
                    errors = save_errors(connection, actor, None, normalized)
                if errors:
                    raise InterchangeError(errors)
            except InterchangeError as exc:
                return {"valid": False, "mode": "import", "errors": exc.errors, "conflict": False}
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
                "path": "recipe_id", "message": "Unarchive the recipe before editing.",
                "hint": "Return it to the library and reopen the editor."
            }]}
        conflict = payload.base_revision is not None and payload.base_revision != current["revision_id"]
        broken = broken_links(doc, current["document"])
        try:
            normalized, summary = validate_for_edit(doc, current["document"])
            with read_transaction(engine) as connection:
                errors = save_errors(connection, actor, payload.recipe_id, normalized)
            if errors:
                raise InterchangeError(errors)
        except InterchangeError as exc:
            return {
                "valid": False,
                "errors": exc.errors,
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
        def parsed(_connection):
            try:
                return remap_for_import(parse_interchange(payload.format, payload.content))[0], None
            except InterchangeError as exc:
                raise HTTPException(422, {"message": exc.errors[0]["message"], "errors": exc.errors}) from exc

        data = operations.sent(payload)
        read = automatic_foods.read_first(engine, actor, payload.operation_id, "interchange.import", data, parsed)

        def change(connection):
            normalized, _ = parsed(connection)
            return persist_document(connection, actor, uid(), None, normalized, payload.operation_id,
                                    action="recipe.imported", read=read)

        return operations.run(engine, actor, payload.operation_id, "interchange.import", data, change,
                              about=lambda reply: [reply["id"]])

    @app.put("/api/recipes/{recipe_id}/interchange")
    def edit_recipe_interchange(recipe_id: str, payload: InterchangeEdit, actor=Depends(authenticate)):
        def edited(connection):
            current = read_recipe(connection, actor, recipe_id)
            if current.get("archived"):
                raise refuse(409, "recipe_archived", "Unarchive the recipe before editing")
            if payload.base_revision != current["revision_id"]:
                raise recipe_changed(current)
            try:
                doc = parse_interchange(payload.format, payload.content)
                return validate_for_edit(doc, current["document"])[0], current
            except InterchangeError as exc:
                raise HTTPException(422, {"message": exc.errors[0]["message"], "errors": exc.errors}) from exc

        def documents(connection):
            normalized, current = edited(connection)
            return normalized, current["document"]

        data = operations.sent(payload, recipe_id=recipe_id)
        read = automatic_foods.read_first(engine, actor, payload.operation_id, "interchange.edit", data, documents)

        def change(connection):
            normalized, current = edited(connection)
            return persist_document(connection, actor, recipe_id, current, normalized, payload.operation_id,
                                    action="recipe.interchange_saved", read=read)

        return operations.run(engine, actor, payload.operation_id, "interchange.edit", data, change,
                              about=lambda reply: [reply["id"]])

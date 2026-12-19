"""Immutable traditional recipe documents and atomic revision updates."""

from contextlib import nullcontext
import hashlib
import json
from datetime import datetime, timezone
from uuid import uuid4

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text

from platform_app.database import one, write_transaction
from platform_app.observations import Observation, record


def uid():
    return str(uuid4())


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Group(StrictModel):
    id: str | None = Field(default=None, min_length=1, max_length=128)
    title: str = Field(min_length=1, max_length=300)


class Line(StrictModel):
    id: str | None = Field(default=None, min_length=1, max_length=128)
    text: str = Field(min_length=1, max_length=4000)
    group: str | None = Field(default=None, min_length=1, max_length=128)
    unresolved: bool = False
    optional: bool = False


class Document(StrictModel):
    version: int = Field(default=1, strict=True, ge=1, le=1)
    title: str = Field(min_length=1, max_length=300)
    ingredient_groups: list[Group] = Field(default_factory=list, max_length=100)
    ingredients: list[Line] = Field(default_factory=list, max_length=500)
    instruction_groups: list[Group] = Field(default_factory=list, max_length=100)
    steps: list[Line] = Field(default_factory=list, max_length=500)


class Save(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    document: Document
    base_revision: str | None = None


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def execute(connection, sql, **params):
    return connection.execute(text(sql), params)


def canonical_document(document):
    """Canonical representation for no-op comparison across P01 and Interchange v1."""
    return {
        "version": document.get("version", 1),
        "title": document["title"],
        "ingredient_groups": [
            {"id": g["id"], "title": g["title"]}
            for g in document.get("ingredient_groups", [])
        ],
        "ingredients": [
            {
                "id": line["id"],
                "text": line["text"],
                "group": line.get("group"),
                "unresolved": bool(line.get("unresolved", False)),
            }
            for line in document.get("ingredients", [])
        ],
        "instruction_groups": [
            {"id": g["id"], "title": g["title"]}
            for g in document.get("instruction_groups", [])
        ],
        "steps": [
            {
                "id": line["id"],
                "text": line["text"],
                "group": line.get("group"),
                "optional": bool(line.get("optional", False)),
            }
            for line in document.get("steps", [])
        ],
    }


def normalize(document, previous):
    result = document.model_dump()
    result["title"] = result["title"].strip()
    if not result["title"]:
        raise HTTPException(422, "Title is required")
    seen = set()
    group_ids = {}
    for field in ("ingredient_groups", "instruction_groups"):
        allowed = {g["id"] for g in previous.get(field, [])} if previous else set()
        for group in result[field]:
            group["title"] = group["title"].strip()
            if not group["title"]:
                raise HTTPException(422, "Empty group titles are not allowed")
            identity = group["id"]
            if identity is not None and (identity not in allowed or identity in seen):
                raise HTTPException(422, "Duplicate or foreign group identity")
            group["id"] = identity or uid()
            seen.add(group["id"])
        group_ids[field] = {g["id"] for g in result[field]}
    for field, group_field, extra_key in (
        ("ingredients", "ingredient_groups", "unresolved"),
        ("steps", "instruction_groups", "optional"),
    ):
        allowed = {line["id"] for line in previous.get(field, [])} if previous else set()
        cleaned = []
        for line in result[field]:
            if not line["text"].strip():
                raise HTTPException(422, "Empty lines are not allowed")
            identity = line["id"]
            if identity is not None and (identity not in allowed or identity in seen):
                raise HTTPException(422, "Duplicate or foreign line identity")
            if line["group"] is not None and line["group"] not in group_ids[group_field]:
                raise HTTPException(422, "Unknown group reference")
            final_id = identity or uid()
            seen.add(final_id)
            cleaned.append({
                "id": final_id,
                "text": line["text"],
                "group": line["group"],
                extra_key: bool(line[extra_key]),
            })
        result[field] = cleaned
    return result


def read_recipe(connection, actor, recipe_id):
    row = one(connection, """SELECT r.id, v.id AS revision_id, v.number, v.document
        FROM recipes r JOIN revisions v ON v.id = r.head_id
        WHERE r.id = :id AND r.household_id = :household""",
        id=recipe_id, household=actor["household_id"])
    if not row:
        raise HTTPException(404, "Recipe not found")
    result = {"id": row["id"], "revision_id": row["revision_id"],
              "number": row["number"], "document": json.loads(row["document"])}
    origin = one(connection, """SELECT id FROM imports WHERE recipe_id = :id
        AND household_id = :household""", id=recipe_id, household=actor["household_id"])
    if origin:
        result["source_import_id"] = origin["id"]
    return result


def persist_document(connection, actor, recipe_id, current, document, operation_id, fingerprint, action="recipe.saved"):
    """Write a normalized document as an immutable revision unless unchanged."""
    previous = current["document"] if current else None
    if previous is not None and canonical_document(previous) == canonical_document(document):
        result = current
    else:
        if current is None:
            execute(connection, "INSERT INTO recipes (id, household_id) VALUES (:id, :household)",
                    id=recipe_id, household=actor["household_id"])
            number, parent = 1, None
        else:
            number, parent = current["number"] + 1, current["revision_id"]
        revision = uid()
        timestamp = datetime.now(timezone.utc).isoformat()
        execute(connection, """INSERT INTO revisions
            (id, recipe_id, number, parent_id, actor_id, created_at, document)
            VALUES (:id, :recipe, :number, :parent, :actor, :time, :document)""",
            id=revision, recipe=recipe_id, number=number, parent=parent,
            actor=actor["id"], time=timestamp, document=encode(document))
        execute(connection, "UPDATE recipes SET head_id = :head WHERE id = :id",
                head=revision, id=recipe_id)
        result = read_recipe(connection, actor, recipe_id)
        if action == "recipe.imported":
            outcome = "imported"
        else:
            outcome = "created" if parent is None else "edited"
        record(connection, operation_id, action, Observation(
            actor_id=actor["id"], household_id=actor["household_id"],
            time=datetime.fromisoformat(timestamp), action=action,
            source=recipe_id, revision=revision,
            result=outcome, choice="deliberate",
        ))
    execute(connection, """INSERT INTO operations (actor_id, operation_id, payload_hash, response)
        VALUES (:actor, :operation, :hash, :response)""",
        actor=actor["id"], operation=operation_id, hash=fingerprint, response=encode(result))
    return result


def lookup_operation(connection, actor, operation_id, fingerprint):
    """Return the cached response for an idempotent retry, or raise 409 on payload mismatch."""
    prior = one(connection, """SELECT payload_hash, response FROM operations
        WHERE actor_id = :actor AND operation_id = :operation""",
        actor=actor["id"], operation=operation_id)
    if not prior:
        return None
    if prior["payload_hash"] != fingerprint:
        raise HTTPException(409, "Operation key was used for different input")
    return json.loads(prior["response"])


def save_recipe(engine, actor, payload, recipe_id=None, *, connection=None):
    fingerprint = hashlib.sha256(encode({
        "recipe_id": recipe_id, **payload.model_dump()
    }).encode()).hexdigest()
    with (write_transaction(engine) if connection is None else nullcontext(connection)) as connection:
        cached = lookup_operation(connection, actor, payload.operation_id, fingerprint)
        if cached is not None:
            return cached

        current = None
        if recipe_id:
            current = read_recipe(connection, actor, recipe_id)
            if payload.base_revision != current["revision_id"]:
                raise HTTPException(409, {"message": "Recipe changed", "current_revision": current["revision_id"]})
        else:
            if payload.base_revision is not None:
                raise HTTPException(422, "A new recipe cannot have a base revision")
            recipe_id = uid()
        document = normalize(payload.document, current["document"] if current else None)
        return persist_document(connection, actor, recipe_id, current, document, payload.operation_id, fingerprint)

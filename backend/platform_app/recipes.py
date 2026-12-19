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


class Line(StrictModel):
    id: str | None = None
    text: str = Field(min_length=1, max_length=4000)
    group: str | None = Field(default=None, max_length=300)


class Document(StrictModel):
    version: int = Field(default=1, strict=True, ge=1, le=1)
    title: str = Field(min_length=1, max_length=300)
    ingredients: list[Line] = Field(default_factory=list, max_length=500)
    steps: list[Line] = Field(default_factory=list, max_length=500)


class Save(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    document: Document
    base_revision: str | None = None


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def execute(connection, sql, **params):
    return connection.execute(text(sql), params)


def normalize(document, previous):
    result = document.model_dump()
    result["title"] = result["title"].strip()
    if not result["title"]:
        raise HTTPException(422, "Title is required")
    seen = set()
    for field in ("ingredients", "steps"):
        allowed = {line["id"] for line in previous[field]} if previous else set()
        for line in result[field]:
            if line.get("group") is None:
                line.pop("group", None)
            if not line["text"].strip():
                raise HTTPException(422, "Empty lines are not allowed")
            identity = line["id"]
            if identity is not None and (identity not in allowed or identity in seen):
                raise HTTPException(422, "Duplicate or foreign line identity")
            line["id"] = identity or uid()
            seen.add(line["id"])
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


def save_recipe(engine, actor, payload, recipe_id=None, *, connection=None):
    fingerprint = hashlib.sha256(encode({
        "recipe_id": recipe_id, **payload.model_dump()
    }).encode()).hexdigest()
    with (write_transaction(engine) if connection is None else nullcontext(connection)) as connection:
        prior = one(connection, """SELECT payload_hash, response FROM operations
            WHERE actor_id = :actor AND operation_id = :operation""",
            actor=actor["id"], operation=payload.operation_id)
        if prior:
            if prior["payload_hash"] != fingerprint:
                raise HTTPException(409, "Operation key was used for different input")
            return json.loads(prior["response"])

        previous = None
        if recipe_id:
            current = read_recipe(connection, actor, recipe_id)
            if payload.base_revision != current["revision_id"]:
                raise HTTPException(409, {"message": "Recipe changed", "current_revision": current["revision_id"]})
            previous = current["document"]
            number = current["number"] + 1
            parent = current["revision_id"]
        else:
            if payload.base_revision is not None:
                raise HTTPException(422, "A new recipe cannot have a base revision")
            recipe_id = uid()
            number, parent = 1, None
        document = normalize(payload.document, previous)
        if previous == document:
            result = current
        else:
            if parent is None:
                execute(connection, "INSERT INTO recipes (id, household_id) VALUES (:id, :household)",
                        id=recipe_id, household=actor["household_id"])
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
            record(connection, payload.operation_id, "recipe.saved", Observation(
                actor_id=actor["id"], household_id=actor["household_id"],
                time=datetime.fromisoformat(timestamp), action="recipe.saved",
                source=recipe_id, revision=revision,
                result="created" if parent is None else "edited", choice="deliberate",
            ))
        execute(connection, """INSERT INTO operations (actor_id, operation_id, payload_hash, response)
            VALUES (:actor, :operation, :hash, :response)""",
            actor=actor["id"], operation=payload.operation_id, hash=fingerprint, response=encode(result))
        return result

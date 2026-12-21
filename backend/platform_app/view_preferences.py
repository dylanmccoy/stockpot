"""Personal recipe view format: a per-user default with optional per-recipe overrides.

Reads are side-effect free. Writes use the shared operation receipt, so an identical
retry replays the first response and a changed payload under the same key conflicts.
"""
import hashlib
from datetime import datetime, timezone
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from platform_app.database import one, write_transaction
from platform_app.observations import Observation, record
from platform_app.persistence import encode, execute
from platform_app.recipes import lookup_operation, read_recipe

ViewFormat = Literal["traditional", "engineering"]


class RecipeViewWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: str = Field(min_length=1, max_length=128)
    version: int = Field(ge=0)
    format: ViewFormat | None = None
    recipe_id: str | None = Field(default=None, min_length=1, max_length=128)
    recipe_format: ViewFormat | None = None


def read_view(connection, actor, recipe_id=None):
    row = one(connection, "SELECT version, format FROM recipe_view_preferences WHERE user_id = :actor",
              actor=actor["id"])
    default = row["format"] if row else "traditional"
    result = {"version": row["version"] if row else 0, "format": default}
    if recipe_id is not None:
        read_recipe(connection, actor, recipe_id)
        override = one(connection, """SELECT format FROM recipe_view_overrides
            WHERE user_id = :actor AND recipe_id = :recipe""", actor=actor["id"], recipe=recipe_id)
        result["recipe_id"] = recipe_id
        result["recipe_override"] = override["format"] if override else None
        result["effective"] = result["recipe_override"] or default
    return result


def save_view(engine, actor, payload: RecipeViewWrite):
    # Only a field the caller sent can change an override; null clears it.
    overriding = "recipe_format" in payload.model_fields_set
    if payload.format is None and (payload.recipe_id is None or not overriding):
        raise HTTPException(422, "Choose a default format or a recipe override")
    if payload.recipe_id is None and payload.recipe_format is not None:
        raise HTTPException(422, "A recipe format requires a recipe_id")
    fingerprint = hashlib.sha256(encode(["recipe_view", payload.model_dump(exclude={"operation_id"}, exclude_unset=True)]).encode()).hexdigest()
    with write_transaction(engine) as connection:
        prior = lookup_operation(connection, actor, payload.operation_id, fingerprint)
        if prior is not None:
            return prior
        recipe = read_recipe(connection, actor, payload.recipe_id) if payload.recipe_id is not None else None
        row = one(connection, "SELECT version, format FROM recipe_view_preferences WHERE user_id = :actor",
                  actor=actor["id"])
        if (row["version"] if row else 0) != payload.version:
            raise HTTPException(409, "View preferences changed. Reload before saving.")
        previous = row["format"] if row else "traditional"

        def observe(source, revision, suggestion, result, alternatives):
            record(connection, payload.operation_id, "display.recipe_view:" + source, Observation(
                actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
                action="display.recipe_view", source=source, revision=revision, suggestion=suggestion,
                alternatives=alternatives, result=result, choice="deliberate"))

        if recipe is not None and overriding:
            prior_row = one(connection, """SELECT format FROM recipe_view_overrides
                WHERE user_id = :actor AND recipe_id = :recipe""", actor=actor["id"], recipe=payload.recipe_id)
            prior_override = prior_row["format"] if prior_row else None
            if payload.recipe_format is None:
                execute(connection, "DELETE FROM recipe_view_overrides WHERE user_id = :actor AND recipe_id = :recipe",
                        actor=actor["id"], recipe=payload.recipe_id)
            else:
                execute(connection, """INSERT INTO recipe_view_overrides (user_id, recipe_id, format)
                    VALUES (:actor, :recipe, :format)
                    ON CONFLICT(user_id, recipe_id) DO UPDATE SET format = excluded.format""",
                    actor=actor["id"], recipe=payload.recipe_id, format=payload.recipe_format)
            if payload.recipe_format != prior_override:
                alternatives = ["traditional", "engineering"]
                if prior_override is not None:
                    alternatives.append("default")
                observe(payload.recipe_id, recipe["revision_id"], prior_override or previous,
                        payload.recipe_format or "default", alternatives)
        if payload.format is not None and payload.format != previous:
            observe("recipe.view.default", None, previous, payload.format, ["traditional", "engineering"])
        default = payload.format or previous
        execute(connection, """INSERT INTO recipe_view_preferences (user_id, version, format)
            VALUES (:actor, :version, :format)
            ON CONFLICT(user_id) DO UPDATE SET version = excluded.version, format = excluded.format""",
            actor=actor["id"], version=payload.version + 1, format=default)
        result = read_view(connection, actor, payload.recipe_id)
        execute(connection, """INSERT INTO operations (actor_id, operation_id, payload_hash, response)
            VALUES (:actor, :operation, :hash, :response)""", actor=actor["id"], operation=payload.operation_id,
            hash=fingerprint, response=encode(result))
        return result

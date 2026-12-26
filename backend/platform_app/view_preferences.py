"""Personal display choices: recipe view format, kitchen settings, diagram layouts, and chef or dev mode.
The household's own settings are here too.

The format has a per-user default with optional per-recipe overrides. A diagram
layout is a sparse override of one recipe's rows and stage widths. The mode only says what a screen shows
and gives no permission, so nothing else reads it.

Reads are side-effect free. Each write keeps a saved reply, so an identical
retry replays the first response and a changed payload under the same key conflicts.
"""
import json
from datetime import datetime, timezone
from typing import Annotated, Literal, NotRequired, TypedDict

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, StringConstraints, field_validator

from platform_app import operations
from platform_app.database import one
from platform_app.observations import Observation, record
from platform_app.persistence import encode, execute
from platform_app.recipes import read_recipe
from platform_app.stale import recipe_changed, stale_edit

ViewFormat = Literal["traditional", "engineering"]


class RecipeViewWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: str = Field(min_length=1, max_length=128)
    version: int = Field(ge=0)
    format: ViewFormat | None = None
    recipe_id: str | None = Field(default=None, min_length=1, max_length=128)
    recipe_format: ViewFormat | None = None

    @field_validator("format")
    @classmethod
    def never_empty(cls, value):
        if value is None:
            raise ValueError("Leave the default format out to keep it")
        return value


# Documents the reply, as in measurement_evidence.py. The last three are there for a recipe.
class RecipeView(TypedDict):
    version: int
    format: ViewFormat
    recipe_id: NotRequired[str]
    recipe_override: NotRequired[ViewFormat | None]
    effective: NotRequired[ViewFormat]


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

    def change(connection):
        recipe = read_recipe(connection, actor, payload.recipe_id) if payload.recipe_id is not None else None
        row = one(connection, "SELECT version, format FROM recipe_view_preferences WHERE user_id = :actor",
                  actor=actor["id"])
        if (row["version"] if row else 0) != payload.version:
            raise stale_edit("view_preferences_changed", "View preferences changed. Reload before saving.",
                             version=row["version"] if row else 0)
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
        return read_view(connection, actor, payload.recipe_id)

    return operations.run(engine, actor, payload.operation_id, "recipe_view", operations.sent(payload), change,
                          about=[payload.recipe_id] if payload.recipe_id else [])


# Allowed values of each kitchen setting, the default first.
KITCHEN_CHOICES = {
    "density": ("comfortable", "compact"),
    "text_size": (100, 125, 150, 200),
    "theme": ("device", "light", "dark"),
    "monochrome": (False, True),
}


class KitchenViewWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: str = Field(min_length=1, max_length=128)
    version: int = Field(ge=0)
    density: Literal["comfortable", "compact"]
    text_size: StrictInt
    theme: Literal["device", "light", "dark"]
    monochrome: StrictBool

    @field_validator("text_size")
    @classmethod
    def offered_size(cls, value):
        if value not in KITCHEN_CHOICES["text_size"]:
            raise ValueError("Choose a text size of 100, 125, 150 or 200")
        return value


def read_kitchen_view(connection, actor):
    row = one(connection, """SELECT version, density, text_size, theme, monochrome
        FROM kitchen_view_preferences WHERE user_id = :actor""", actor=actor["id"])
    if not row:
        return {"version": 0, **{name: choices[0] for name, choices in KITCHEN_CHOICES.items()}}
    return {**row, "monochrome": bool(row["monochrome"])}


def save_kitchen_view(engine, actor, payload: KitchenViewWrite):
    data = payload.model_dump(exclude={"operation_id"})

    def mutate(connection):
        previous = read_kitchen_view(connection, actor)
        if previous["version"] != payload.version:
            raise stale_edit("kitchen_settings_changed", "Kitchen settings changed. Reload before saving.",
                             version=previous["version"])
        execute(connection, """INSERT INTO kitchen_view_preferences
            (user_id, version, density, text_size, theme, monochrome)
            VALUES (:actor, :version, :density, :text_size, :theme, :monochrome)
            ON CONFLICT(user_id) DO UPDATE SET version = excluded.version, density = excluded.density,
                text_size = excluded.text_size, theme = excluded.theme, monochrome = excluded.monochrome""",
            actor=actor["id"], **{**data, "version": payload.version + 1})
        for name, choices in KITCHEN_CHOICES.items():
            if data[name] == previous[name]:
                continue
            record(connection, payload.operation_id, "display.kitchen_view:" + name, Observation(
                actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
                action="display.kitchen_view", source="kitchen." + name, revision=None,
                suggestion=_text(previous[name]), alternatives=[_text(value) for value in choices],
                result=_text(data[name]), choice="deliberate"))
        return read_kitchen_view(connection, actor)

    return operations.run(engine, actor, payload.operation_id, "kitchen_view", operations.sent(payload), mutate,
                          about=[])


def _text(value):
    return str(value).lower() if isinstance(value, bool) else str(value)


class DiagramLayoutWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: str = Field(min_length=1, max_length=128)
    recipe_id: str = Field(min_length=1, max_length=128)
    version: int = Field(ge=0)
    base_revision: str = Field(min_length=1, max_length=128)
    rows: list[str] = Field(max_length=1000)
    widths: dict[str, Annotated[StrictInt, Field(ge=12, le=40)]] = Field(max_length=500)

    @field_validator("rows")
    @classmethod
    def no_repeated_rows(cls, value):
        if len(set(value)) != len(value):
            raise ValueError("A row is listed twice")
        return value


def _document(connection, revision_id):
    return json.loads(one(connection, "SELECT document FROM revisions WHERE id = :id", id=revision_id)["document"])


def _names(document):
    """What each ingredient line and action of a document is called."""
    graph = document.get("engineering") or {}
    return {**{line["id"]: line["text"] for line in document["ingredients"]},
            **{action["id"]: action["label"] for action in graph.get("actions", [])}}


# Documents the reply, as in measurement_evidence.py.
class DiagramLayout(TypedDict):
    """One person's arrangement. `labels` has the names of its lines and actions at `source_revision`."""
    recipe_id: str
    version: int
    source_revision: str | None
    rows: list[str]
    widths: dict[str, int]
    labels: dict[str, str]


def read_diagram_layout(connection, actor, recipe_id):
    """The stored entries, unfiltered. The browser decides which still apply."""
    read_recipe(connection, actor, recipe_id)
    row = one(connection, """SELECT version, source_revision, rows, widths FROM recipe_diagram_layouts
        WHERE user_id = :actor AND recipe_id = :recipe""", actor=actor["id"], recipe=recipe_id)
    if not row:
        return {"recipe_id": recipe_id, "version": 0, "source_revision": None, "rows": [], "widths": {},
                "labels": {}}
    rows, widths = json.loads(row["rows"]), json.loads(row["widths"])
    saved = {*rows, *widths}
    names = _names(_document(connection, row["source_revision"])) if saved else {}
    return {"recipe_id": recipe_id, "version": row["version"], "source_revision": row["source_revision"],
            "rows": rows, "widths": widths,
            "labels": {key: name for key, name in names.items() if key in saved}}


def save_diagram_layout(engine, actor, payload: DiagramLayoutWrite):
    data = payload.model_dump(exclude={"operation_id"})

    def mutate(connection):
        recipe = read_recipe(connection, actor, payload.recipe_id)
        previous = read_diagram_layout(connection, actor, payload.recipe_id)
        if previous["version"] != payload.version:
            raise stale_edit("layout_changed", "Layout changed", version=previous["version"])
        if recipe["revision_id"] != payload.base_revision:
            raise recipe_changed(recipe)
        if not {*payload.rows, *payload.widths} <= set(_names(recipe["document"])):
            raise HTTPException(422, "This layout names an item that is not in the recipe")
        execute(connection, """INSERT INTO recipe_diagram_layouts
            (user_id, recipe_id, version, source_revision, rows, widths)
            VALUES (:actor, :recipe, :version, :revision, :rows, :widths)
            ON CONFLICT(user_id, recipe_id) DO UPDATE SET version = excluded.version,
                source_revision = excluded.source_revision, rows = excluded.rows, widths = excluded.widths""",
            actor=actor["id"], recipe=payload.recipe_id, version=payload.version + 1,
            revision=payload.base_revision, rows=encode(payload.rows), widths=encode(payload.widths))
        for part in ("rows", "widths"):
            if data[part] == previous[part]:
                continue
            record(connection, payload.operation_id, "display.diagram_layout:" + part, Observation(
                actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
                action="display.diagram_layout", source=payload.recipe_id, revision=payload.base_revision,
                suggestion="custom" if previous[part] else "automatic", alternatives=["automatic", "custom"],
                result="custom" if data[part] else "automatic", choice="deliberate"))
        return read_diagram_layout(connection, actor, payload.recipe_id)

    return operations.run(engine, actor, payload.operation_id, "diagram_layout", operations.sent(payload), mutate,
                          about=[payload.recipe_id])


MODES = ("chef", "dev")
DINNER_AT = "18:30"


class InterfaceWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: str = Field(min_length=1, max_length=128)
    version: int = Field(ge=0)
    mode: Literal["chef", "dev"]


def read_interface(connection, actor):
    row = one(connection, "SELECT version, mode FROM interface_preferences WHERE user_id = :actor", actor=actor["id"])
    return dict(row) if row else {"version": 0, "mode": MODES[0]}


def save_interface(engine, actor, payload: InterfaceWrite):
    def change(connection):
        previous = read_interface(connection, actor)
        if previous["version"] != payload.version:
            raise stale_edit("interface_preferences_changed", "Your mode changed. Reload before saving.",
                             version=previous["version"])
        execute(connection, """INSERT INTO interface_preferences (user_id, version, mode)
            VALUES (:actor, :version, :mode)
            ON CONFLICT(user_id) DO UPDATE SET version = excluded.version, mode = excluded.mode""",
            actor=actor["id"], version=payload.version + 1, mode=payload.mode)
        if payload.mode != previous["mode"]:
            record(connection, payload.operation_id, "display.interface:mode", Observation(
                actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
                action="display.interface", source="interface.mode", revision=None, suggestion=previous["mode"],
                alternatives=list(MODES), result=payload.mode, choice="deliberate"))
        return read_interface(connection, actor)

    return operations.run(engine, actor, payload.operation_id, "interface_preferences", operations.sent(payload),
                          change, about=[])


class HouseholdWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: str = Field(min_length=1, max_length=128)
    version: int = Field(ge=0)
    dinner_at: Annotated[str, StringConstraints(pattern=r"^([01][0-9]|2[0-3]):[0-5][0-9]$")]


class HouseholdSettings(TypedDict):
    version: int
    dinner_at: Annotated[str, Field(description="Hours and minutes, such as 18:30.")]


def read_household(connection, actor):
    row = one(connection, "SELECT version, dinner_at FROM household_settings WHERE household_id = :household",
              household=actor["household_id"])
    return dict(row) if row else {"version": 0, "dinner_at": DINNER_AT}


def save_household(engine, actor, payload: HouseholdWrite):
    def change(connection):
        previous = read_household(connection, actor)
        if previous["version"] != payload.version:
            raise stale_edit("household_settings_changed", "The household settings changed. Reload before saving.",
                             version=previous["version"])
        execute(connection, """INSERT INTO household_settings (household_id, version, dinner_at)
            VALUES (:household, :version, :dinner_at)
            ON CONFLICT(household_id) DO UPDATE SET version = excluded.version, dinner_at = excluded.dinner_at""",
            household=actor["household_id"], version=payload.version + 1, dinner_at=payload.dinner_at)
        if payload.dinner_at != previous["dinner_at"]:
            record(connection, payload.operation_id, "household.settings:dinner_at", Observation(
                actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
                action="household.settings", source="household.dinner_at", revision=None,
                suggestion=previous["dinner_at"], alternatives=None, result=payload.dinner_at, choice="deliberate"))
        return read_household(connection, actor)

    return operations.run(engine, actor, payload.operation_id, "household_settings", operations.sent(payload), change,
                          about=[])

"""Named and one-off meals. A dish pins the recipe revision the user reviewed and never rewrites it."""
from datetime import datetime, timezone
import json
from typing import Annotated

from fastapi import HTTPException
from pydantic import Field, StringConstraints

from platform_app import operations
from platform_app.catalog import visible
from platform_app.components import identify
from platform_app.database import one
from platform_app.ingredient_models import requirements
from platform_app.observations import Observation, record
from platform_app.persistence import encode, execute, uid
from platform_app.plan_lines import Selection, choice_label, factor, resolve_plan
from platform_app.recipes import StrictModel, Whole
from platform_app.stale import stale_edit

Identity = Annotated[str, Field(min_length=1, max_length=128)]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]


class Dish(StrictModel):
    id: Identity | None = None
    recipe_id: Identity
    revision_id: Identity
    included: bool = True
    factor: str = Field(default="1", max_length=20)
    selections: dict[str, Selection] = Field(default_factory=dict, max_length=15000)


class Plan(StrictModel):
    multiplier: str = Field(default="1", max_length=20)
    dishes: list[Dish] = Field(max_length=50)


class Create(Plan):
    operation_id: str = Field(min_length=1, max_length=128)
    name: Name


class WholeDish(Whole, Dish):
    """A dish in a meal that replaces a saved one. A null `id` adds a dish."""


class Replace(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    version: int = Field(strict=True, ge=1)
    name: Name
    multiplier: str = Field(max_length=20)
    dishes: list[WholeDish] = Field(max_length=50)


def effective(multiplier, dish):
    product = factor(dish.factor) * factor(multiplier)
    if product > 1000:
        raise HTTPException(422, "A dish factor times the meal multiplier cannot exceed 1000")
    return product


def check_shape(payload):
    factor(payload.multiplier)
    for dish in payload.dishes:
        effective(payload.multiplier, dish)
    if not any(dish.included for dish in payload.dishes):
        raise HTTPException(422, "Include at least one dish")


def linked(connection, actor, dish):
    """The dish's recipe and reviewed revision, or None when this household has no such link."""
    return one(connection, """SELECT r.head_id, r.archived, v.number, v.document, h.number AS head_number,
            h.document AS head_document
        FROM recipes r JOIN revisions v ON v.recipe_id = r.id AND v.id = :revision
        JOIN revisions h ON h.id = r.head_id
        WHERE r.id = :recipe AND r.household_id = :household""",
        recipe=dish.recipe_id, revision=dish.revision_id, household=actor["household_id"])


def fits(document, identity, selection):
    # The graph only moves amounts. Selections are valid or not without it.
    try:
        resolve_plan({**document, "engineering": None}, "1", {identity: selection})
    except HTTPException:
        return False
    return True


def stock_foods(connection, actor, dish):
    for selection in dish.selections.values():
        if selection.stock_food_id:
            visible(connection, "foods", selection.stock_food_id, actor["household_id"])


def check_links(connection, actor, payload):
    for dish in payload.dishes:
        link = linked(connection, actor, dish)
        if not link:
            raise HTTPException(404, "Recipe or revision not found")
        stock_foods(connection, actor, dish)
        if dish.selections:
            document = json.loads(link["document"])
            resolve_plan({**document, "engineering": None}, "1", dish.selections)


def title_of(revision_id, number, document):
    return {"revision_id": revision_id, "number": number, "title": document["title"]}


def review_dish(connection, actor, multiplier, dish):
    stock_foods(connection, actor, dish)
    link = linked(connection, actor, dish)
    result = {**dish.model_dump(), "effective_factor": str(effective(multiplier, dish)),
              "flags": [], "reviewed": None, "current": None, "requirements": [], "incompatible": []}
    if not link:
        return {**result, "flags": ["missing"]}
    document = json.loads(link["document"])
    if link["head_id"] != dish.revision_id:
        result["flags"].append("changed")
    if link["archived"]:
        result["flags"].append("archived")
    result["reviewed"] = title_of(dish.revision_id, link["number"], document)
    result["current"] = title_of(link["head_id"], link["head_number"], json.loads(link["head_document"]))
    result["requirements"] = [{"id": requirement["id"], "original": line["text"],
        "optional": bool(requirement.get("optional") or line.get("optional")),
        "choices": [{"id": c["id"], "food": choice_label(c)} for c in requirement["choices"]]}
        for line, requirement in requirements(document)]
    result["incompatible"] = [identity for identity, selection in dish.selections.items()
                              if not fits(document, identity, selection)]
    return result


def review(connection, actor, plan):
    """Link state for a saved or unsaved plan. Writes nothing."""
    factor(plan.multiplier)
    dishes = [review_dish(connection, actor, plan.multiplier, dish) for dish in plan.dishes]
    included = [dish for dish in dishes if dish["included"]]
    return {"multiplier": plan.multiplier, "dishes": dishes,
            "ready": bool(included) and not any(d["flags"] or d["incompatible"] for d in included)}


def stored(connection, actor, identity):
    meal = one(connection, "SELECT id, version, name, multiplier FROM meals WHERE id=:id AND household_id=:household",
               id=identity, household=actor["household_id"])
    if not meal:
        raise HTTPException(404, "Meal not found")
    rows = execute(connection, """SELECT id, recipe_id, revision_id, included, factor, selections FROM meal_dishes
        WHERE meal_id=:id ORDER BY position""", id=identity).mappings()
    return {**meal, "dishes": [{**row, "included": bool(row["included"]), "selections": json.loads(row["selections"])}
                               for row in rows]}


def list_meals(connection, actor):
    return [dict(row) for row in execute(connection, """SELECT m.id, m.version, m.name, COUNT(d.id) AS dish_count
        FROM meals m LEFT JOIN meal_dishes d ON d.meal_id = m.id WHERE m.household_id = :household
        GROUP BY m.id ORDER BY m.name, m.id""", household=actor["household_id"]).mappings()]


def read_meal(connection, actor, identity):
    meal = stored(connection, actor, identity)
    plan = Plan(multiplier=meal["multiplier"], dishes=meal["dishes"])
    return {"id": meal["id"], "version": meal["version"], "name": meal["name"],
            **review(connection, actor, plan)}


def uses(connection, household, recipe_id):
    """The meals that link a recipe, including from omitted dishes."""
    return [dict(row) for row in execute(connection, """SELECT m.id, m.name FROM meals m
        WHERE m.household_id = :household AND EXISTS (
            SELECT 1 FROM meal_dishes d WHERE d.meal_id = m.id AND d.recipe_id = :recipe)
        ORDER BY m.name, m.id""", household=household, recipe=recipe_id).mappings()]


def _write(connection, actor, operation_id, meal, previous):
    """Store a new meal, or replace `previous` when the plan differs from it."""
    if meal == previous:
        return previous
    meal = {**meal, "version": previous["version"] + 1 if previous else 1}
    execute(connection, """INSERT INTO meals VALUES (:id, :household, :name, :multiplier, :version)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name, multiplier=excluded.multiplier, version=excluded.version""",
        id=meal["id"], household=actor["household_id"], name=meal["name"], multiplier=meal["multiplier"],
        version=meal["version"])
    execute(connection, "DELETE FROM meal_dishes WHERE meal_id=:id", id=meal["id"])
    for position, dish in enumerate(meal["dishes"]):
        execute(connection, """INSERT INTO meal_dishes VALUES
            (:meal, :id, :position, :recipe, :revision, :included, :factor, :selections)""",
            meal=meal["id"], id=dish["id"], position=position, recipe=dish["recipe_id"],
            revision=dish["revision_id"], included=int(dish["included"]), factor=dish["factor"],
            selections=encode(dish["selections"]))
    record(connection, operation_id, "meal.saved", Observation(
        actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
        action="meal.saved", source=meal["id"], revision=None, result="edited" if previous else "created",
        choice="deliberate"))
    return meal


def _planned(payload, identity, previous):
    return {"id": identity, "name": payload.name, "multiplier": payload.multiplier,
            "dishes": identify([dish.model_dump() for dish in payload.dishes], previous)}


def create(engine, actor, payload):
    def mutate(connection):
        check_shape(payload)
        meal = _planned(payload, uid(), [])
        check_links(connection, actor, payload)
        return _write(connection, actor, payload.operation_id, meal, None)
    return operations.run(engine, actor, payload.operation_id, "meal.create", operations.sent(payload), mutate,
                          about=[])


def replace(engine, actor, identity, payload):
    def mutate(connection):
        previous = stored(connection, actor, identity)
        if previous["version"] != payload.version:
            raise stale_edit("meal_changed", "This meal changed. Review the saved version.", version=previous["version"])
        check_shape(payload)
        meal = _planned(payload, identity, previous["dishes"])
        check_links(connection, actor, payload)
        return _write(connection, actor, payload.operation_id, {**meal, "version": previous["version"]}, previous)
    return operations.run(engine, actor, payload.operation_id, "meal.save",
                          operations.sent(payload, meal_id=identity), mutate, about=[])

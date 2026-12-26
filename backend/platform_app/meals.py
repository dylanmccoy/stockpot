"""Named and one-off meals. A dish pins the recipe revision the user reviewed and never rewrites it."""
import dataclasses
from datetime import datetime, timezone
import json
from typing import Annotated

from fastapi import HTTPException
from pydantic import Field, StringConstraints, model_validator

from platform_app import component_batches, food_redirects, operations, preferences
from platform_app.catalog import visible
from platform_app.components import identify
from platform_app.contracts import StrictModel, Whole
from platform_app.cook_plan import ComponentChoice, optional_default, optional_lines
from platform_app.database import one
from platform_app.food_uses import EDITABLE, Use, reading, repicked, selected
from platform_app.ingredient_models import requirements
from platform_app.observations import Observation, record
from platform_app.persistence import encode, execute, uid
from platform_app.plan_lines import Selection, choice_label, factor, resolve_plan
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
    component_choices: list[ComponentChoice] = Field(default_factory=list, max_length=component_batches.MAX_PATHS)

    @model_validator(mode="after")
    def one_choice_per_path(self):
        if len({tuple(choice.path) for choice in self.component_choices}) != len(self.component_choices):
            raise ValueError("Choose each component path once")
        return self

    def linked_choices(self):
        """The choices for linked recipes, as stored and returned."""
        return sorted((choice.data() for choice in self.component_choices), key=lambda choice: choice["path"])

    def data(self):
        return {**self.model_dump(exclude={"component_choices"}), "component_choices": self.linked_choices()}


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


class Delete(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    version: int = Field(strict=True, ge=1)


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
        document = json.loads(link["document"])
        if dish.selections:
            resolve_plan({**document, "engineering": None}, "1", dish.selections)
        component_batches.check_choices(connection, actor, document, dish.linked_choices())


def title_of(revision_id, number, document):
    return {"revision_id": revision_id, "number": number, "title": document["title"]}


def included_now(inclusion, dish, identity):
    """Whether an optional requirement counts: this meal's choice, then what the reader usually does."""
    selection = dish.selections.get(identity)
    if selection and selection.inclusion_explicit:
        return selection.included
    return optional_default(inclusion, dish.recipe_id, identity)["value"] == "include"


def review_dish(connection, actor, multiplier, dish, inclusion):
    stock_foods(connection, actor, dish)
    choices = dish.linked_choices()
    component_batches.check_foods(connection, actor, choices)
    link = linked(connection, actor, dish)
    result = {**dish.data(), "effective_factor": str(effective(multiplier, dish)), "flags": [], "reviewed": None,
              "current": None, "requirements": [], "incompatible": [], "incompatible_components": []}
    if not link:
        return {**result, "flags": ["missing"]}
    document = json.loads(link["document"])
    if link["head_id"] != dish.revision_id:
        result["flags"].append("changed")
    if link["archived"]:
        result["flags"].append("archived")
    result["reviewed"] = title_of(dish.revision_id, link["number"], document)
    result["current"] = title_of(link["head_id"], link["head_number"], json.loads(link["head_document"]))
    optional = optional_lines(document)
    result["requirements"] = [{"id": requirement["id"], "original": line["text"],
        "optional": requirement["id"] in optional,
        "included": requirement["id"] not in optional or included_now(inclusion, dish, requirement["id"]),
        "choices": [{"id": c["id"], "food": choice_label(c)} for c in requirement["choices"]]}
        for line, requirement in requirements(document)]
    result["incompatible"] = [identity for identity, selection in dish.selections.items()
                              if not fits(document, identity, selection)]
    result["incompatible_components"] = component_batches.misfits(
        component_batches.Household(connection, actor), document, choices)
    return result


def review(connection, actor, plan):
    """Link state for a saved or unsaved plan. Writes nothing."""
    factor(plan.multiplier)
    inclusion = preferences.read(connection, actor, "cook.optional")
    redirects = food_redirects.saved(connection, actor["household_id"])
    dishes = [review_dish(connection, actor, plan.multiplier, dish, inclusion) for dish in plan.dishes]
    included = [dish for dish in dishes if dish["included"]]
    return {"multiplier": plan.multiplier, "dishes": food_redirects.live_picks(redirects, dishes),
            "ready": bool(included) and not any(
                d["flags"] or d["incompatible"] or d["incompatible_components"] for d in included)}


def stored(connection, actor, identity):
    """The meal as it was saved. A cook's pick can name a food that was merged into another since."""
    meal = every(connection, actor, [identity]).get(identity)
    if not meal:
        raise HTTPException(404, "Meal not found")
    return meal


def every(connection, actor, identities):
    """These meals of the household as they were saved, by ID, in two queries."""
    asked = {"ids": encode([*identities]), "household": actor["household_id"]}
    found = {row["id"]: {**row, "dishes": []} for row in execute(connection, """SELECT id, version, name, multiplier FROM meals
        WHERE household_id=:household AND id IN (SELECT value FROM json_each(:ids))""", **asked).mappings()}
    for row in execute(connection, """SELECT d.meal_id, d.id, d.recipe_id, d.revision_id, d.included, d.factor, d.selections,
            d.component_choices FROM meal_dishes d JOIN meals m ON m.id=d.meal_id WHERE m.household_id=:household
            AND d.meal_id IN (SELECT value FROM json_each(:ids)) ORDER BY d.meal_id, d.position""", **asked).mappings():
        dish = {**row, "included": bool(row["included"]), "selections": json.loads(row["selections"]),
                "component_choices": json.loads(row["component_choices"])}
        found[dish.pop("meal_id")]["dishes"].append(dish)
    return found


def check_version(meal, version):
    if meal["version"] != version:
        raise stale_edit("meal_changed", "This meal changed. Review the saved version.", version=meal["version"])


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
    """The meals that use a recipe as a dish, or pin its revision for a dish's linked recipe. Omitted dishes count."""
    return [dict(row) for row in execute(connection, """SELECT m.id, m.name FROM meals m
        WHERE m.household_id = :household AND EXISTS (
            SELECT 1 FROM meal_dishes d WHERE d.meal_id = m.id AND (d.recipe_id = :recipe OR EXISTS (
                SELECT 1 FROM json_each(d.component_choices) choice
                JOIN revisions v ON v.id = json_extract(choice.value, '$.revision_id')
                WHERE v.recipe_id = :recipe)))
        ORDER BY m.name, m.id""", household=household, recipe=recipe_id).mappings()]


def _write(connection, actor, operation_id, meal, previous):
    """Store a new meal, or replace `previous` when the plan differs from it. Answers with the foods in use.

    A new pick names the food in use. One that stays keeps its ID as saved, and so do the batches hashed from it.
    """
    redirects = food_redirects.saved(connection, actor["household_id"])
    shown = food_redirects.live_picks(redirects, meal)
    if previous and shown == food_redirects.live_picks(redirects, previous):
        return shown
    shown = {**shown, "version": previous["version"] + 1 if previous else 1}
    meal = food_redirects.picks_as_saved(redirects, shown, previous)
    execute(connection, """INSERT INTO meals VALUES (:id, :household, :name, :multiplier, :version)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name, multiplier=excluded.multiplier, version=excluded.version""",
        id=meal["id"], household=actor["household_id"], name=meal["name"], multiplier=meal["multiplier"],
        version=meal["version"])
    execute(connection, "DELETE FROM meal_dishes WHERE meal_id=:id", id=meal["id"])
    for position, dish in enumerate(meal["dishes"]):
        execute(connection, """INSERT INTO meal_dishes VALUES
            (:meal, :id, :position, :recipe, :revision, :included, :factor, :selections, :components)""",
            meal=meal["id"], id=dish["id"], position=position, recipe=dish["recipe_id"],
            revision=dish["revision_id"], included=int(dish["included"]), factor=dish["factor"],
            selections=encode(dish["selections"]), components=encode(dish["component_choices"]))
    record(connection, operation_id, "meal.saved", Observation(
        actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
        action="meal.saved", source=meal["id"], revision=None, result="edited" if previous else "created",
        choice="deliberate"))
    return shown


def _planned(payload, identity, previous):
    return {"id": identity, "name": payload.name, "multiplier": payload.multiplier,
            "dishes": identify([dish.data() for dish in payload.dishes], previous)}


def _itself(meal):
    """A saved reply is about its meal, so deleting the meal erases it."""
    return [meal["id"]]


def create(engine, actor, payload):
    def mutate(connection):
        check_shape(payload)
        meal = _planned(payload, uid(), [])
        check_links(connection, actor, payload)
        return _write(connection, actor, payload.operation_id, meal, None)
    return operations.run(engine, actor, payload.operation_id, "meal.create", operations.sent(payload), mutate,
                          about=_itself)


def replace(engine, actor, identity, payload):
    def mutate(connection):
        previous = stored(connection, actor, identity)
        check_version(previous, payload.version)
        check_shape(payload)
        meal = _planned(payload, identity, previous["dishes"])
        check_links(connection, actor, payload)
        return _write(connection, actor, payload.operation_id, {**meal, "version": previous["version"]}, previous)
    return operations.run(engine, actor, payload.operation_id, "meal.save",
                          operations.sent(payload, meal_id=identity), mutate, about=_itself)


def _check_not_cooking(connection, actor, identity):
    """Refuse while the meal is being cooked, naming each cook session as the list of them does."""
    cooking = execute(connection, """SELECT json_extract(s.snapshot, '$.meal.name') AS name, u.username
        FROM cook_sessions s JOIN users u ON u.id = s.actor_id
        WHERE s.household_id = :household AND s.state = 'active' AND json_extract(s.snapshot, '$.meal.id') = :id
        ORDER BY s.started_at, s.id""", household=actor["household_id"], id=identity).mappings().all()
    if cooking:
        raise HTTPException(409, "Finish or abandon cooking before you delete this meal: " + ", ".join(
            f"“{row['name']}” started by {row['username']}" for row in cooking) + ".")


def delete(engine, actor, identity, payload):
    """Delete a saved meal with its dishes and its planned meals. Grocery lists and cook sessions hold their own copy
    of it and stay."""
    def change(connection):
        check_version(stored(connection, actor, identity), payload.version)
        _check_not_cooking(connection, actor, identity)
        planned = one(connection, "SELECT COUNT(*) AS count FROM planned_meals WHERE meal_id = :id", id=identity)["count"]
        # Its dishes and planned meals go with it. The replies about a plan name its meal too.
        execute(connection, "DELETE FROM meals WHERE id = :id", id=identity)
        operations.forget(connection, identity, "This meal was deleted")
        record(connection, payload.operation_id, "meal.deleted", Observation(
            actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
            action="meal.deleted", source=identity, revision=None, result="deleted", choice="deliberate"))
        return {"id": identity, "deleted": True, "planned_meal_count": planned}
    return operations.run(engine, actor, payload.operation_id, "meal.delete",
                          operations.sent(payload, meal_id=identity), change, about=[])


def assign(connection, identity, foods):
    """Pick another food in some places of a meal. `foods` maps the `at` of a pick, which starts with its dish, to its food."""
    for dish in execute(connection, "SELECT id, selections, component_choices FROM meal_dishes WHERE meal_id=:meal",
                        meal=identity).mappings().all():
        own = {tuple(at): food for (dish_id, *at), food in foods.items() if dish_id == dish["id"]}
        if own:
            selections, choices = repicked(json.loads(dish["selections"]), json.loads(dish["component_choices"]), own)
            execute(connection, """UPDATE meal_dishes SET selections=:selections, component_choices=:choices
                WHERE meal_id=:meal AND id=:id""", selections=encode(selections), choices=encode(choices), meal=identity, id=dish["id"])
    execute(connection, "UPDATE meals SET version=version+1 WHERE id=:id", id=identity)


def naming(connection, household, wanted):
    """Every saved meal with a dish that names a wanted food."""
    rows = execute(connection, """SELECT m.id, m.name, m.version, d.id AS dish_id, d.revision_id, d.selections, d.component_choices FROM meals m
        JOIN meal_dishes d ON d.meal_id = m.id WHERE m.household_id = :household
        ORDER BY m.name, m.id, d.position""", household=household).mappings()
    saved = {}
    for row, uses in reading(rows, wanted, "selections", "component_choices"):
        _, found, picks = saved.setdefault(row["id"], (row, [], []))
        found.extend(use for use in uses if use not in found)
        picks += [dataclasses.replace(pick, at=(row["dish_id"], *pick.at)) for pick in
                  selected(row["revision_id"], json.loads(row["selections"]), json.loads(row["component_choices"]))]
    for row, uses, picks in saved.values():
        yield Use("meal", EDITABLE, row["id"], row["name"], version=row["version"], uses=uses, picks=picks)

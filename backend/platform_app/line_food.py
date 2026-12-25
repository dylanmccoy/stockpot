"""The foods of one recipe line: what the ingredient sheet shows of them, and the one press that saves another.

A comparison (`food_resolution`) freezes a list for the local AI to rank. This reads the same list without saving
anything, also for a choice that has its food already.
"""
from copy import deepcopy
from typing import Any, Literal, NotRequired, TypedDict

from fastapi import Depends, HTTPException, Query
from pydantic import Field

from platform_app import food_resolution, operations, stock
from platform_app.database import read_transaction
from platform_app.food_resolution import ELIGIBLE, Foods, Write, choices_of, shortlist
from platform_app.ingredient_backup import read_line
from platform_app.line_foods import asks_for
from platform_app.recipes import Document, execute, normalize, persist_document, promote_group_labels, read_recipe
from platform_app.refusals import refuse
from platform_app.stale import recipe_changed

# What is true of a food only, so another one does not take it over. `withFood` of the client clears the same.
OF_THE_FOOD = ("package", "per_item", "equivalents", "yield", "additional", "state", "size", "preparation",
               "form_constraint", "unit_kind", "substitution", "satisfaction", "selection_evidence")

MOST_ALTERNATIVES = 20  # `SelectionEvidence.alternatives`


class SaveFood(Write):
    base_revision: str = Field(min_length=1, max_length=128)
    ingredient_id: str = Field(min_length=1, max_length=128)
    requirement: int = Field(ge=0)
    choice: int = Field(ge=0)
    food_id: str = Field(min_length=1, max_length=128)
    # The answers to what the sheet asks first.
    reviewed_line: bool = False
    reviewed_amount: bool = False


# What the two routes reply. It only documents, as in measurement_evidence.py.
class SourceConflict(TypedDict):
    visible: str
    structured: list[str]


class OfferedFood(TypedDict):
    food_id: str
    name: str
    form: str | None
    state: str
    match: Literal["exact", "satisfies", "similar"]
    relation_id: str | None


class UnsuitableFood(TypedDict):
    food_id: str
    name: str
    form: str | None
    reason: Literal["form", "broader", "different"]
    message: str


class SubstituteFood(TypedDict):
    food_id: str
    name: str
    form: str | None
    relation_id: str
    quantity_factor: str | None
    requested_unit: str | None
    substitute_unit: str | None


class HeldStock(TypedDict):
    unit: str
    state: str
    basis: str
    value: str
    version: int
    estimated: bool
    stale: bool


class FoodStock(TypedDict):
    mode: stock.Mode
    stock: list[HeldStock]


class ChosenFood(TypedDict):
    id: str
    name: str


class LineChoice(TypedDict):
    requirement: int
    choice: int
    wanted: str
    food: ChosenFood | None
    stock: FoodStock | None
    candidates: list[OfferedFood]
    excluded: list[UnsuitableFood]
    substitutes: list[SubstituteFood]
    unread_amount: str | None
    can_rank: bool
    ranking_blocked: str | None
    proposal_id: str | None


class AiWorker(TypedDict):
    alive: bool


class LineFoods(TypedDict):
    revision_id: str
    ingredient_id: str
    problem: str | None
    unsure: bool
    conflict: SourceConflict | None
    reading: dict[str, Any] | None
    configured: bool
    worker: AiWorker
    choices: list[LineChoice]


class SavedRecipe(TypedDict):
    id: str
    revision_id: str
    number: int
    document: dict[str, Any]
    source_revision_id: NotRequired[str]
    source_import_id: NotRequired[str]
    source_image_id: NotRequired[str]


# --- What a choice asks for --------------------------------------------------

def _taken(choice):
    return bool(choice.get("food_id") or choice.get("substitution") or choice.get("satisfaction"))


def _asked(line, reading, place, read):
    """What the line asks for at this place, also when the choice there holds the name of a food by now."""
    requirement, position = place
    choice = reading["requirements"][requirement]["choices"][position]
    if not _taken(choice):
        return asks_for(reading, requirement, position)
    words = read(line["text"]).model_dump()
    if _shape(words) == _shape(reading):
        return asks_for(words, requirement, position)
    # A person divided the line in another way than its words read.
    reading = deepcopy(reading)
    instead = choice.get("substitution") or choice.get("satisfaction") or {}
    reading["requirements"][requirement]["choices"][position].update(
        food=instead.get("requested_food") or choice["food"], amount=instead.get("requested_amount") or choice["amount"])
    return asks_for(reading, requirement, position)


def _shape(reading):
    return [len(need["choices"]) for need in reading["requirements"]]


def _questions(connection, household, recipe_id, line):
    """Whether nobody was sure about this line, and a disagreement about it that nobody answered.

    Saving an import asks about each disagreement and marks a line whose question was left open. Checking the page
    again asks about none.
    """
    unsure = bool(line.get("unresolved"))
    conflict, checked_again = food_resolution.source_conflict(connection, household, recipe_id, line["text"])
    return unsure, conflict if unsure or checked_again else None


# --- Reading -----------------------------------------------------------------

def _comparisons(connection, household, recipe, line):
    """The open food comparisons of a line, by their place in it."""
    rows = execute(connection, """SELECT * FROM food_proposals WHERE household_id = :h AND recipe_id = :recipe
        AND occurrence_id = :line AND task = :task AND state = 'open'""", h=household, recipe=recipe["id"],
        line=line["id"], task=food_resolution.TASK).mappings()
    return {(row["requirement"], row["choice"]): row for row in rows}


def shown(connection, actor, recipe_id, ingredient_id, provider):
    household = actor["household_id"]
    recipe = read_recipe(connection, actor, recipe_id)
    line = food_resolution.line_of(recipe, ingredient_id)
    unsure, conflict = _questions(connection, household, recipe_id, line)
    view = {"revision_id": recipe["revision_id"], "ingredient_id": line["id"], "problem": None, "unsure": unsure,
            "conflict": conflict, "reading": None, "choices": [],
            "configured": provider is not None and provider.verification != "disabled"}
    try:
        reading, unsaved, choices = choices_of(line)
    except HTTPException as unreadable:
        return {**view, "problem": unreadable.detail}
    foods, tracking = Foods(connection, household), stock.tracking_preferences(connection, household)
    open_ones = _comparisons(connection, household, recipe, line)
    listed = []
    for place, choice in choices.items():
        asked = _asked(line, reading, place, read_line)
        offered = shortlist(connection, household, asked, foods)
        listed.append({
            "requirement": place[0], "choice": place[1], "wanted": asked.wanted,
            **_held(connection, household, foods, tracking, choice), **offered,
            "unread_amount": None if _taken(choice) else food_resolution.unread_amount(foods, reading, place),
            **_ranking(connection, recipe, choice, offered, open_ones.get(place), provider)})
    return {**view, "reading": reading if unsaved else None, "choices": listed}


def _held(connection, household, foods, tracking, choice):
    """The food that a choice has, as the food it is now, and what there is of it."""
    identity = foods.live(choice["food_id"]) if choice.get("food_id") else None
    if identity not in foods.foods:
        return {"food": None, "stock": None}
    return {"food": {"id": identity, "name": foods.foods[identity]["name"]},
            "stock": stock.as_tracked(connection, household, identity, tracking)}


def _ranking(connection, recipe, choice, offered, row, provider):
    """Whether the local AI can be asked to rank these foods, and the comparison that it was asked in."""
    if _taken(choice) or recipe.get("archived"):
        return {"can_rank": False, "ranking_blocked": None, "proposal_id": None}
    if row and row["revision_id"] == recipe["revision_id"]:
        asked = food_resolution.ranking_of(connection, row, offered, provider, True)
        return {"can_rank": asked["can_rank"], "ranking_blocked": asked["ranking_blocked"], "proposal_id": row["id"]}
    blocked = food_resolution.no_ranking(provider, offered)
    return {"can_rank": blocked is None, "ranking_blocked": blocked, "proposal_id": None}


# --- Saving ------------------------------------------------------------------

def _read_first(engine, actor, recipe_id, payload, data):
    """Read the line before the save holds the lock that every other save waits for, as `automatic_foods.read_first`."""
    try:
        with read_transaction(engine) as connection:
            if operations.prior(connection, actor, payload.operation_id, "recipe.line_food", data) is not None:
                return read_line
            line = food_resolution.line_of(read_recipe(connection, actor, recipe_id), payload.ingredient_id)
    except HTTPException:
        return read_line
    known = {line["text"]: read_line(line["text"])}
    return lambda text: known.get(text) or read_line(text)


def _put(foods, choice, food_id, kind, relation, offered, ranked):
    """Give a choice this food. What was true only of its old one goes, and the amount stays what the recipe asks for."""
    if _taken(choice):
        if foods.live(choice.get("food_id")) == food_id and not choice.get("substitution"):
            return
        choice["amount"] = (choice.get("substitution") or {}).get("requested_amount") or choice["amount"]
        for name in OF_THE_FOOD:
            choice.pop(name, None)
    food_resolution.put_food(foods, choice, food_id)
    if kind == "satisfies":
        choice["satisfaction"] = {"relation_id": relation["id"], "requested_food": foods.foods[relation["target_id"]]["name"]}
    others = [food["food_id"] for food in offered["candidates"] if food["food_id"] != food_id]
    choice["selection_evidence"] = {"suggestion": ranked[0] if ranked and ranked[0] in foods.foods else None,
                                    "alternatives": others[:MOST_ALTERNATIVES]}


def save(engine, actor, recipe_id, payload):
    data = operations.sent(payload, recipe_id=recipe_id)
    read = _read_first(engine, actor, recipe_id, payload, data)
    place = payload.requirement, payload.choice

    def change(connection):
        household = actor["household_id"]
        recipe = read_recipe(connection, actor, recipe_id)
        food_resolution.editable(recipe)
        if payload.base_revision != recipe["revision_id"]:
            raise recipe_changed(recipe)
        before = food_resolution.line_of(recipe, payload.ingredient_id)
        reading, _, choices = choices_of(before, read)
        if place not in choices:
            raise HTTPException(422, "That choice is not part of this ingredient")
        foods = Foods(connection, household)
        food_id = foods.live(payload.food_id)
        if food_id not in foods.foods:
            raise HTTPException(404, "Catalog item not found")
        asked = _asked(before, reading, place, read)
        kind, relation = foods.classify(asked, food_id)
        if kind not in ELIGIBLE:
            raise HTTPException(422, foods.refusal(kind, asked, food_id))
        taken = _taken(choices[place])
        unread = None if taken else food_resolution.unread_amount(foods, reading, place)
        unsure, conflict = _questions(connection, household, recipe_id, before)
        if (unsure or conflict) and not payload.reviewed_line or unread and not payload.reviewed_amount:
            raise refuse(422, "review_required", "Look at this line before its food is saved.", conflict=conflict,
                         unsure=unsure, unread_amount=unread)

        document = promote_group_labels(recipe["document"])
        line = food_resolution.line_of({"document": document}, payload.ingredient_id)
        saved = line["interpretation"] = deepcopy(reading)
        saved.pop("automatic", None)
        line["unresolved"] = False
        row = _comparisons(connection, household, recipe, before).get(place)
        current = row is not None and row["revision_id"] == recipe["revision_id"]
        ranked = food_resolution.ranked_foods(connection, foods, row) if current else []
        _put(foods, saved["requirements"][place[0]]["choices"][place[1]], food_id, kind, relation,
             shortlist(connection, household, asked, foods), ranked)
        if unread:
            food_resolution.leave_unread_amount(foods, reading, place, saved)
        result = persist_document(connection, actor, recipe_id, recipe,
                                  normalize(Document.model_validate(document), recipe["document"]), payload.operation_id,
                                  reason=food_resolution.chosen_reason(foods, food_id, ranked))
        if current:
            food_resolution.close_chosen(connection, row, result["revision_id"], foods, food_id, kind, relation, ranked)
        elif row:
            food_resolution.close(connection, row, "superseded")
        return result

    return operations.run(engine, actor, payload.operation_id, "recipe.line_food", data, change,
                          about=lambda reply: [reply["id"]])


# --- Routes ------------------------------------------------------------------

def install(app, authenticate, engine, provider, worker_status):
    @app.get("/api/recipes/{recipe_id}/line-food", responses={200: {"model": LineFoods}})
    def read_line_food(recipe_id: str, ingredient_id: str = Query(max_length=128), actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return {**shown(connection, actor, recipe_id, ingredient_id, provider), "worker": worker_status()}

    @app.post("/api/recipes/{recipe_id}/line-food", responses={200: {"model": SavedRecipe}})
    def save_line_food(recipe_id: str, payload: SaveFood, actor=Depends(authenticate)):
        return save(engine, actor, recipe_id, payload)

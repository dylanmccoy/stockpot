"""What the recipe list shows of each recipe: its facts, its cooks, its drawing and what it lacks.

Every recipe is worked out alone at its own scale, against stock that is loaded once, so recipes never compete
and 300 of them take as many queries as three. `shortages` judges each line as shopping does. Reads only.
"""
from dataclasses import dataclass, field
from fractions import Fraction as F
import json
from typing import Annotated, Literal, TypedDict

from fastapi import HTTPException
from pydantic import Field

from platform_app import (component_batches, cook_plan, food_redirects, line_remarks, meal_plan, meals, preferences,
                          recipe_drawings, recipe_facts, recipe_pictures, saved_choices)
from platform_app.food_matching import Foods
from platform_app.ingredient_models import needs_in
from platform_app.persistence import execute
from platform_app.plan_lines import factor
from platform_app.shortages import HAD, LOW, MISSING, needs

READY, UNSURE = "ready", "unsure"
CLEAN_PLATES = 5  # The rating a cook gives when everything was eaten.
NEVER = {"cooked_count": 0, "last_cooked_at": None, "last_rating": None, "clean_plates_count": 0, "last_note": None}


# What the routes reply. These only document, as in measurement_evidence.py.
class LinePlace(TypedDict):
    path: list[str]
    ingredient_id: str | None


class MissingFood(TypedDict):
    food_id: str
    name: str
    lines: list[LinePlace]


class UnsureLine(TypedDict):
    text: str
    lines: list[LinePlace]
    remarks: Annotated[list[str], Field(description="Words of the line that nobody could read. Adding leaves them off the list.")]


class SummarizedRecipe(TypedDict):
    id: str
    revision_id: str
    title: str
    servings: int | None
    total_minutes: int | None
    picture: recipe_pictures.RecipePicture
    drawing: recipe_pictures.DrawnDish | None
    cooked_count: int
    last_cooked_at: str | None
    last_rating: int | None
    clean_plates_count: int
    status: Literal["ready", "missing", "unsure"]
    food_count: int
    missing_count: int
    unsure_count: int
    missing: list[MissingFood]
    unsure: list[UnsureLine]


class ScaledSummary(SummarizedRecipe):
    scale: str
    plan_version: Annotated[int | None, Field(description="The saved plan of this cook that it was judged with, if one was.")]


class JudgedLine(TypedDict):
    batch_id: str | None
    requirement_id: str
    # The food it takes now, or the substitute that the cook typed.
    food: str
    display: Annotated[str | None, Field(description="Null for a line that waits for its amount.")]
    status: Literal["had", "low", "missing", "unsure", "left_out"]


class JudgedPlan(TypedDict):
    """What a cooking plan has, lacks and cannot tell, with the foods that a cook started from it would take."""
    status: Literal["ready", "missing", "unsure"]
    food_count: int
    missing_count: int
    unsure_count: int
    missing: list[MissingFood]
    unsure: list[UnsureLine]
    lines: list[JudgedLine]


class SummaryList(TypedDict):
    recipes: list[SummarizedRecipe]


def read_all(connection, actor):
    """A summary of every recipe that is not archived, in the order of the recipe list."""
    household = component_batches.Household(connection, actor)
    household.read_all()
    return [summary for summary, _ in with_taken(household)]


def with_taken(household):
    """Each summary of `read_all`, with the foods that the recipe would take from stock. The household has run `read_all`."""
    return _summaries(household, _recipes(household.connection, household.actor, archived=False), "1")


def read_one(connection, actor, recipe_id, scale, *, plan=False, cook_session_id=None):
    """The summary of one recipe at a cooking scale, also when it is archived.

    It is judged as written, with the saved `plan` of this cook, or with the foods of a cook that is on.
    """
    scale = str(factor(scale))
    if plan and cook_session_id is not None:
        raise HTTPException(422, "Ask for a plan or a cook, not both")
    rows = _recipes(connection, actor, archived=True, recipe_id=recipe_id)
    if not rows:
        raise HTTPException(404, "Recipe not found")
    household, version, chosen = component_batches.Household(connection, actor), None, None
    if plan and (saved := saved_choices.saved(connection, actor, recipe_id)):
        version, chosen = saved.version, food_redirects.live_picks(saved.redirects, saved.saved)
    elif cook_session_id is not None:
        used = saved_choices.of_cook(connection, actor, cook_session_id, recipe_id)
        chosen = used if used and used["revision_id"] == rows[0]["revision_id"] else None
    [(summary, _)] = _summaries(household, rows, scale, chosen)
    return {**summary, "plan_version": version}


def with_summary(connection, actor, recipe_id, plan):
    """The reply about a plan, saved or not, with what its choices have, lack and cannot tell. Cook takes the same foods."""
    household = component_batches.Household(connection, actor)
    row = {"id": recipe_id, "revision_id": plan["revision_id"]}
    document = household.document(recipe_id, plan["revision_id"])
    if not document:  # The recipe was removed since this reply was saved.
        return plan
    inclusion, remarks = to_judge_with(household)
    found, worked_out = _check(household, inclusion, remarks, row, document, plan["scale"], plan)
    names = {food_id: food["name"] for food_id, food in household.stocked.foods.items()}
    return {**plan, "summary": {**found.shown(names), "lines": _lines(worked_out) if worked_out else []}}


def _lines(plan):
    """Every line of a plan of one dish and of its batches, with the food it takes and how that stands."""
    [dish] = plan["dishes"]
    status = {need.checked_as: need.sort for need in needs(plan) if need.checked_as}
    waiting = {(warning["batch_id"], warning["requirement_id"]) for warning in plan["warnings"] if warning["code"] == "pending_scale"}
    return [{"batch_id": batch_id, "requirement_id": line["id"], "food": line["selection"]["substitute"] or line["food"],
             "display": None if (batch_id, line["id"]) in waiting else line["display"],
             "status": status.get((dish["dish_id"], batch_id, line["id"]), UNSURE) if line["included"] else "left_out"}
            for batch_id, source in ((None, dish), *((batch["batch_id"], batch) for batch in dish["batches"]))
            for line in source.get("requirements") or []]


def _recipes(connection, actor, *, archived, recipe_id=None):
    return execute(connection, """SELECT r.id, v.id AS revision_id, v.document FROM recipes r JOIN revisions v ON v.id = r.head_id
        WHERE r.household_id = :household AND (:recipe IS NULL OR r.id = :recipe) AND (:archived OR NOT r.archived) ORDER BY r.id""",
        household=actor["household_id"], recipe=recipe_id, archived=archived).mappings().all()


def _summaries(household, rows, scale, chosen=None):
    connection, actor = household.connection, household.actor
    only = rows[0]["id"] if len(rows) == 1 else None
    pictures = recipe_pictures.pictures(connection, actor["household_id"], [row["id"] for row in rows])
    cooks = _cooks(connection, actor["household_id"], only)
    inclusion, remarks = to_judge_with(household)
    names = {food_id: food["name"] for food_id, food in household.stocked.foods.items()}
    summaries = []
    for row in rows:
        document = food_redirects.live_document(household.redirects, json.loads(row["document"]))
        picture = pictures[row["id"]]
        checked = check(household, inclusion, remarks, row, document, scale, chosen)
        summaries.append(({
            "id": row["id"], "revision_id": row["revision_id"], "title": document["title"],
            **{name: document.get(name) for name in recipe_facts.FIELDS}, "picture": picture,
            "drawing": picture["drawing"] or recipe_drawings.draw(document, names),
            **{name: value for name, value in cooks.get(row["id"], NEVER).items() if name != "last_note"},
            **checked.shown(names)}, checked.taken()))
    return summaries


# How often it was cooked


def _cooks(connection, household, recipe_id=None):
    """How often each recipe was cooked and what cooks last said of it.

    A cook session counts once for a recipe, also with several dishes of it, by the rating given last. That is the one
    of its latest record, or in one record the one of the later dish. A rating has the time of the record that holds it.
    """
    found = {}
    for row in execute(connection, """
            SELECT recipe_id, id AS cook, created_at, json_extract(result, '$.rating') AS rating,
                json_extract(result, '$.feedback') AS note, rowid AS place, 0 AS dish FROM cook_records
            WHERE household_id = :household AND (:recipe IS NULL OR recipe_id = :recipe)
        UNION ALL
            SELECT json_extract(scope.value, '$.recipe_id'), s.id, r.created_at, json_extract(scope.value, '$.rating'),
                json_extract(scope.value, '$.note'), r.rowid, scope.key
            FROM meal_cook_records r JOIN cook_sessions s ON s.id = r.cook_session_id, json_each(r.result, '$.scopes') scope
            WHERE s.household_id = :household AND json_extract(scope.value, '$.batch_id') IS NULL
                AND (:recipe IS NULL OR json_extract(scope.value, '$.recipe_id') = :recipe)
                AND r.id NOT IN (SELECT record_id FROM meal_cook_undos)
            ORDER BY created_at, place, dish""", household=household, recipe=recipe_id).mappings():
        said = found.setdefault(row["recipe_id"], {"ratings": {}, "last": {}})
        said["ratings"].setdefault(row["cook"], None)
        said["last"]["last_cooked_at"] = row["created_at"]
        if row["rating"] is not None:
            said["ratings"][row["cook"]] = said["last"]["last_rating"] = row["rating"]
        if (row["note"] or "").strip():
            said["last"]["last_note"] = row["note"].strip()
    return {recipe: {**NEVER, **said["last"], "cooked_count": len(said["ratings"]),
                     "clean_plates_count": [*said["ratings"].values()].count(CLEAN_PLATES)} for recipe, said in found.items()}


def last_said(connection, household, recipe_id):
    """The newest rating and the newest note that a cook gave this recipe. One without a note hides no older one."""
    cooks = _cooks(connection, household, recipe_id).get(recipe_id, NEVER)
    return {name: cooks[name] for name in ("last_rating", "last_note")}


def to_judge_with(household):
    """What this cook usually includes and a reader of remarks. `check` and `judge` take both, for any number of recipes."""
    inclusion = preferences.read(household.connection, household.actor, "cook.optional")
    inclusion.known()  # Reads its tables now, whether or not a recipe has an optional line.
    return inclusion, line_remarks.Remarks(Foods(household.connection, household.actor["household_id"]))


def missing_one_food(household, inclusion, remarks):
    """Each food that is all a recipe lacks, with those recipes. The household has run `read_all`."""
    found = {}
    for row in _recipes(household.connection, household.actor, archived=False):
        document = food_redirects.live_document(household.redirects, json.loads(row["document"]))
        checked = check(household, inclusion, remarks, row, document, "1")
        if len(checked.missing) == 1 and not checked.unsure:
            [food_id] = checked.missing
            found.setdefault(food_id, []).append({"id": row["id"], "title": document["title"]})
    return found


# What it lacks


@dataclass(eq=False)
class Checked:
    """What one recipe, or the dishes of one meal, have, lack and cannot tell.

    A place is a path of linked uses and an ingredient, or no ingredient for a whole linked recipe.
    """

    had: set = field(default_factory=set)
    missing: dict = field(default_factory=dict)  # The places of each food.
    # The foods that lines with a missing one asked for. Another line can have some of the same food.
    asked: set = field(default_factory=set)
    # The text and places of each line or link, with the words of it that nobody could read.
    unsure: dict = field(default_factory=dict)
    # Of each line that is had: the line, the food it asks for and the one on hand it relies on, as Heavy cream for cream.
    takes: list = field(default_factory=list)

    def lack(self, food_id, asked, places):
        self.missing.setdefault(food_id, []).extend(place for place in places if place not in self.missing.get(food_id, ()))
        self.asked |= {food_id, asked}

    def doubt(self, thing, text, places, remarks=()):
        entry = self.unsure.setdefault(thing, {"text": text, "lines": [], "remarks": []})
        entry["remarks"] += [words for words in remarks if words not in entry["remarks"]]
        entry["lines"] += [place for place in places if place not in entry["lines"]]

    def __bool__(self):
        return bool(self.had or self.missing or self.unsure)

    def join(self, other):
        """Count what another dish of the same meal has, lacks and cannot tell as well."""
        self.had |= other.had
        for food_id, places in other.missing.items():
            self.lack(food_id, food_id, places)
        self.asked |= other.asked
        self.takes += other.takes
        for thing, entry in other.unsure.items():
            self.doubt(thing, entry["text"], entry["lines"], entry["remarks"])

    def taken(self):
        """The foods on hand behind what `shown` counts as had, without those of an unsure line and those of which some is missing."""
        return {food_id for line, asked, food_id in self.takes
                if food_id and line not in self.unsure and asked not in self.asked} - self.missing.keys()

    def shown(self, names):
        had = self.had - self.asked
        # Nothing asked for is not the same as everything on hand.
        status = MISSING if self.missing else UNSURE if self.unsure or not had else READY
        return {"status": status, "food_count": len(had) + len(self.missing), "missing_count": len(self.missing),
                "unsure_count": len(self.unsure),
                "missing": [{"food_id": food_id, "name": names[food_id], "lines": places} for food_id, places in self.missing.items()],
                "unsure": [*self.unsure.values()]}


def _place(path, ingredient_id=None) -> dict:
    return {"path": [*path], "ingredient_id": ingredient_id}


def check(household, inclusion, remarks, row, document, scale, chosen=None):
    """What one recipe has, lacks and cannot tell at a scale, against the stock of this household.

    `chosen` has the `selections` and `component_choices` of a plan for this revision. Without it the recipe counts as written.
    """
    return _check(household, inclusion, remarks, row, document, scale, chosen)[0]


def _check(household, inclusion, remarks, row, document, scale, chosen=None):
    """The answer of `check`, and the plan behind it unless that could not be worked out."""
    place = {"identity": row["id"], "recipe_id": row["id"], "revision_id": row["revision_id"]}
    try:
        dish = (saved_choices.dish(household, **place, document=document, scale=scale, chosen=chosen) if chosen
                else meals.Dish(id=row["id"], recipe_id=row["id"], revision_id=row["revision_id"]))
        initial, explanations = cook_plan.plan_lines_for(inclusion, document, scale, dish.selections, recipe_id=row["id"])
        opened = meal_plan.OpenDish(dish, document, scale, initial, explanations)
        plan = meal_plan.work_out(household, [opened])
    except HTTPException:
        # Its amounts cannot be worked out at this scale. That is one recipe's problem and never the list's.
        found = Checked()
        for line in document["ingredients"]:
            found.doubt((row["id"], line["id"]), line["text"], [_place((), line["id"])])
        _doubt_links(found, document)
        return found, None
    return judge(plan, remarks, opened.relied), plan


def _doubt_links(found, document):
    for link in document.get("components") or []:
        found.doubt(link["id"], link["label"], [_place((link["id"],))])


def judge(plan, remarks, relied=None):
    """Sort a plan of one dish into what is had, missing and unsure. An optional line counts only without a food.

    `relied` is that of its `OpenDish`, for who asks what is `taken`.
    """
    [dish] = plan["dishes"]
    found = Checked()
    sources = {None: dish, **{batch["batch_id"]: batch for batch in dish["batches"]}}
    batch_at = {tuple(path): batch["batch_id"] for batch in dish["batches"] for path in batch["paths"]}
    lines = {name: {line["id"]: line for line in source["document"]["ingredients"]} for name, source in sources.items()}

    def planned(batch_id, requirement_id):
        return next(each for each in sources[batch_id]["requirements"] if each["id"] == requirement_id)

    def doubt_line(batch_id, ingredient_id, unread=()):
        source = sources[batch_id]
        found.doubt((source["recipe_id"], ingredient_id), lines[batch_id][ingredient_id]["text"],
                    [_place(path, ingredient_id) for path in source.get("paths", [[]])], unread)

    if plan["expansion"]["problem"]:
        _doubt_links(found, dish["document"])
    for need in needs(plan):
        path = tuple(need.covers[0]["path"])
        if not need.ingredient_id and need.sort == MISSING and need.food_id:
            # A linked recipe that the cook buys instead of making it.
            found.lack(need.food_id, need.food_id, [_place(path)])
        elif not need.ingredient_id:
            found.doubt(path[-1], need.name, [_place(path)])
        elif need.optional and need.accepts:
            continue
        elif need.checked_as and need.sort in (HAD, LOW, MISSING):
            _, batch_id, requirement_id = need.checked_as
            line = planned(batch_id, requirement_id)
            asked = line["source_choice"].get("food_id") or need.food_id
            if need.sort == MISSING:
                found.lack(need.food_id, asked, [_place(cover["path"], need.ingredient_id) for cover in need.covers])
            else:
                found.had.add(asked)
                found.takes.append(((sources[batch_id]["recipe_id"], need.ingredient_id), asked, (relied or {}).get(need.checked_as)))
        else:
            typed = need.checked_as and planned(*need.checked_as[1:])["selection"]["substitute"]
            if typed:
                # The words of the line are about another food.
                source = sources[batch_at.get(path)]
                found.doubt((source["recipe_id"], need.ingredient_id, typed), typed,
                            [_place(cover["path"], need.ingredient_id) for cover in need.covers])
            else:
                doubt_line(batch_at.get(path), need.ingredient_id)
    for line in plan["rows"]:
        # This cook usually leaves it out, so nothing above judged it. Someone who said so for this plan needs no answer.
        if not line["included"] and not any(option["food_id"] for option in line["options"]) and not planned(
                line["batch_id"], line["requirement_id"])["selection"]["inclusion_explicit"]:
            doubt_line(line["batch_id"], line["ingredient_id"])
    for warning in plan["warnings"]:
        if warning["code"] == "unread_part" and not warning["optional"]:
            # With butter on hand, "olive oil or butter, plus more olive oil" still needs the oil.
            own = {row["food_id"]: row["mode"] for row in plan["rows"] if row["food_id"] and row["batch_id"] == warning["batch_id"]
                   and row["ingredient_id"] == warning["ingredient_id"]}
            line = lines[warning["batch_id"]][warning["ingredient_id"]]
            wanted = remarks.read(warning["fragments"], own.keys(), _amount(line, own))
            if wanted == line_remarks.UNKNOWN or wanted == line_remarks.FURTHER and "quantity" in own.values():
                doubt_line(warning["batch_id"], warning["ingredient_id"], warning["fragments"])
    for use in dish["uses"]:
        if F(use["supply"]["stored"]):
            found.had.add(use["supply"]["food"]["id"])
        if use["batch_id"] and F(use["supply"]["made"]) and _says_nothing(sources[use["batch_id"]]):
            found.doubt(use["path"][-1], use["label"], [_place(use["path"])])
    _in_order(found, dish["document"])
    return found


def _amount(line, own):
    """The one number and unit that a line asks of the food on hand, or None."""
    needs = needs_in(line["interpretation"])
    choices = [choice for need in needs for choice in need["choices"]]
    if len(choices) > 1:
        choices = [choice for choice in choices if choice.get("food_id") in own]
    if len(needs) != 1 or len(choices) != 1:
        return None
    amount = choices[0]["amount"]
    value = amount.get("value") or amount.get("max")
    return (value, amount.get("unit")) if value and not amount.get("sum") else None


def _in_order(found, document):
    """Put what is missing or unsure in the order of the recipe, with linked recipes after its own lines."""
    lines: list[dict] = [*document["ingredients"], *(document.get("components") or [])]
    order = {line["id"]: place for place, line in enumerate(lines)}

    def first(places):
        return min(order[place["path"][0] if place["path"] else place["ingredient_id"]] for place in places)
    found.missing = dict(sorted(found.missing.items(), key=lambda entry: first(entry[1])))
    found.unsure = dict(sorted(found.unsure.items(), key=lambda entry: first(entry[1]["lines"])))


def _says_nothing(batch):
    """Whether a linked recipe asks for nothing at all, so nobody knows what making it takes."""
    return not batch["document"].get("components") and all(
        line.get("optional") or all(need.get("optional") for need in (line.get("interpretation") or {}).get("requirements") or [{}])
        for line in batch["document"]["ingredients"])

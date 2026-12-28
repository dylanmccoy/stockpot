"""Add what recipes lack to the household's shopping list, and take it off again.

One request works out its recipes together, so they share what is in stock once. Each recipe keeps items
of its own. Adding again finds them and sets them to what is short now, but never one that somebody
edited by hand. `shortages` says what is short, and `shopping` owns the items.
"""
from fractions import Fraction as F
import json
from typing import Annotated, Literal, NotRequired, TypedDict

from fastapi import Depends, HTTPException
from pydantic import Field, model_validator

from platform_app import component_batches, food_redirects, meal_plan, meals, operations, shopping, shopping_words, stocked_food
from platform_app.catalog_values import key
from platform_app.cook_plan import ComponentChoice
from platform_app.persistence import encode, execute
from platform_app.plan_lines import Selection
from platform_app.refusals import refuse
from platform_app.shortages import HAD, LOW, MISSING, UNSURE, needs
from platform_app.stale import stale_edit

# Marks the saved reply of an add, so that nothing else can be undone as one.
ADDED = "shopping.add_recipes"


class Recipe(shopping.Model):
    """A recipe at its current revision, with the choices that a dish of a meal can hold."""

    recipe_id: meals.Identity
    scale: str = Field(max_length=20)
    selections: dict[str, Selection] = Field(default_factory=dict, max_length=15000)
    component_choices: list[ComponentChoice] = Field(default_factory=list, max_length=component_batches.MAX_PATHS)

    @model_validator(mode="after")
    def one_choice_per_path(self):
        if len({tuple(choice.path) for choice in self.component_choices}) != len(self.component_choices):
            raise ValueError("Choose each component path once")
        return self


class AddRecipes(shopping.Operation):
    recipes: list[Recipe] = Field(min_length=1, max_length=50)


class Undo(shopping.Operation):
    add_operation_id: str = Field(min_length=1, max_length=128)


# What the recipes need


def _current(c, actor, asked):
    """The current revision of every recipe asked for, by recipe. Refuses one that is archived or not theirs."""
    found = {row["id"]: row for row in execute(c, """SELECT id,head_id,archived FROM recipes WHERE household_id=:h
        AND id IN (SELECT value FROM json_each(:ids))""", h=actor["household_id"], ids=encode([each.recipe_id for each in asked])).mappings()}
    for each in asked:
        if each.recipe_id not in found:
            raise HTTPException(404, "Recipe not found")
        if found[each.recipe_id]["archived"]:
            raise refuse(409, "recipe_archived", "Unarchive the recipe before adding it to the shopping list", recipe_id=each.recipe_id)
    return {identity: row["head_id"] for identity, row in found.items()}


def _plan(c, actor, asked, heads, keeping):
    """The recipes worked out together, each as a dish named by its place in the request."""
    try:
        shown = meal_plan.preview(c, actor, meal_plan.Preview(dishes=[
            meals.Dish(id=str(place), recipe_id=each.recipe_id, revision_id=heads[each.recipe_id], factor=each.scale,
                       selections=each.selections, component_choices=each.component_choices) for place, each in enumerate(asked)]), keeping)
    except HTTPException as exc:
        if isinstance(exc.detail, dict) and "dish_id" in exc.detail:
            place = exc.detail.pop("dish_id")
            exc.detail["recipe_id"] = asked[int(place)].recipe_id
        raise
    for dish in shown["dishes"]:
        if dish["incompatible"] or dish["incompatible_components"]:
            raise HTTPException(422, {"message": "Some choices do not fit the current recipe. Open it and choose again.",
                                      **{name: dish[name] for name in ("recipe_id", "incompatible", "incompatible_components")}})
    assert shown["plan"], "Current recipes with choices that fit are ready"
    if shown["plan"]["expansion"]["problem"]:
        raise HTTPException(422, "These recipes link too many others to work out together")
    return shown["plan"]


# Which item each need belongs to


def _kind(food, unit, state, basis):
    place = stocked_food.place(unit, state, basis)
    return food, unit, key(place.state), key(place.basis)


def _things(food, unit, state, basis, covers):
    """What to buy, so that needs of one recipe with one of these in common share an item. One without a food or a unit stands alone."""
    if food and unit:
        return {_kind(food, unit, state, basis)}
    return {(_what(each), food or each.get("substitute"), unit) for each in covers}


def _what(cover):
    """The ingredient, unread line or linked use at the end of a path."""
    return cover.get("ingredient_id") or cover.get("requirement_id") or cover["path"][-1]


def _spots(covers, ingredient_id=None):
    """Where in the recipe these are. A need is also found by its line, which outlives it."""
    return {(*each["path"], identity) for each in covers
            for identity in (each.get("ingredient_id"), each.get("requirement_id"), ingredient_id) if identity} | {
            (*each["path"],) for each in covers if "ingredient_id" not in each and "requirement_id" not in each}


def _substitutes(covers):
    return {each.get("substitute") for each in covers}


def _kind_of(need):
    return _kind(need.food_id, need.unit, need.state, need.basis)


def _things_of(need):
    return _things(need.food_id, need.unit, need.state, need.basis, need.covers)


class _Item:
    """One item of the list and the needs that count on it now. `row` is empty for a new one."""

    def __init__(self, recipe_id, food=None, row=None):
        self.recipe_id, self.food, self.row, self.needs = recipe_id, food, row or {}, []
        # Lines of the same thing that stock covers. They count towards nothing, but an edit speaks for them too.
        self.covered = []
        # How much of its needs this item asks for. Another open item for the same need asks for the rest.
        self.share = F(1)
        self.covers = json.loads(row["requirement_ids"]) if row else []
        self.spots = _spots(self.covers)
        self.edited = bool(row and (row["amount_edited"] or row["food_edited"]))

    @property
    def things(self):
        """What it is for: its needs, or what the row says until it has any."""
        if self.needs:
            return set().union(*map(_things_of, self.needs))
        return _things(self.food, self.row["unit"], self.row["state"], self.row["basis"], self.covers)

    def holds(self, need):
        return bool(self.spots & _spots(need.covers, need.ingredient_id))

    def stands_for(self, need):
        """Whether this item, edited by hand, already says what to buy for a need.

        It does for what it covers, unless the cook has since chosen another food and nobody chose this one by hand.
        """
        if not self.holds(need):
            return False
        if self.row["food_edited"]:
            return True
        return _substitutes(self.covers) == _substitutes(need.covers) and (
            not self.food or not need.food_id or self.food in need.accepts)

    def may_hold(self, need):
        """Whether this item is about a need, with the food and substitute that it has now."""
        return self.holds(need) and _substitutes(self.covers) == _substitutes(need.covers) and self.food in (None, need.food_id)

    def take_over(self, need):
        """Count a need that this item covered before in another unit, or before it had a food. Returns whether it does."""
        if not self.may_hold(need):
            return False
        if self.needs and (not need.food_id or any(_kind_of(each) != _kind_of(need) for each in self.needs)):
            return False
        self.needs.append(need)
        return True

    @property
    def deciding(self):
        """The strongest need, which says how the whole item stands."""
        return min(self.needs, key=lambda need: (need.optional or need.sort == LOW, (MISSING, UNSURE, LOW).index(need.sort)))

    def worked_out(self, revision_id, names):
        """The columns that these needs come to."""
        first, amounts, row = self.needs[0], [need.amount for need in self.needs if need.amount is not None], self.row
        # An estimate is one of the item's amount, so what stock covers brings none.
        estimated = {"estimated": True} if any(need.estimated and need.amount is not None for need in self.needs) else {}
        covers = list({encode([*sorted(_spots([each]))]): {**each, **estimated}
                       for need in (*self.needs, *self.covered) for each in need.covers}.values())
        # An item that got its food, or was renamed, keeps its name.
        named = row and (row["food_id"] or row["name"] != self.covers[0].get("words"))
        name = row["name"] if named else names[first.food_id] if first.food_id else first.name
        return {"name": name, "food_id": row and row["food_id"] or first.food_id,
                "amount": str(sum(amounts, F()) * self.share) if amounts else None, "unit": first.unit,
                **{column: row[column] if row and key(row[column]) == key(value) else value
                   for column, value in (("state", first.state), ("basis", first.basis))},
                "uncertain": int(self.deciding.sort == UNSURE), "optional": int(self.deciding.optional or self.deciding.sort == LOW),
                "revision_id": revision_id, "requirement_ids": encode(covers)}


def _staying(items, wanted):
    """The lines whose item is about another food than stock picked now, with that food if it would still do.

    The cook chose neither, so the line keeps the food that is on the list.
    """
    found = {}
    for recipe_id, need in wanted:
        if need.sort == HAD or not need.checked_as:
            continue
        holding = [item for item in items if item.recipe_id == recipe_id and item.holds(need)
                   and _substitutes(item.covers) == _substitutes(need.covers)]
        if any(item.edited or item.food in (None, need.food_id) for item in holding):
            continue
        food = next((item.food for item in holding if item.food in need.accepts), None)
        if food:
            found[need.checked_as] = food
    return found


def _shared_out(items, wanted):
    """Each need on one item: what is on the list already where it fits, else a new item for each thing to buy.

    `items` are the open ones of these recipes, oldest first, and `wanted` pairs each need with its recipe, also
    what stock covers.
    """
    items = [*items]

    def own(recipe_id):
        return [item for item in items if item.recipe_id == recipe_id]

    left = []
    for recipe_id, need in wanted:
        if need.sort == HAD:
            continue
        chosen = next((item for item in own(recipe_id) if item.edited and item.stands_for(need)), None) or next(
            (item for item in own(recipe_id) if not item.edited and item.holds(need) and item.things & _things_of(need)), None)
        if chosen:
            chosen.needs.append(need)
        else:
            left.append((recipe_id, need))
    for recipe_id, need in left:
        # Its item may be in another unit, or without a food, as tracking or the recipe changed.
        if any(item.take_over(need) for item in own(recipe_id) if item.row and not item.edited):
            continue
        chosen = next((item for item in own(recipe_id) if not item.edited and item.things & _things_of(need)), None)
        if not chosen:
            chosen = _Item(recipe_id)
            items.append(chosen)
        chosen.needs.append(need)
    for recipe_id, need in wanted:
        if need.sort == HAD and need.food_id and need.unit:
            alike = [item for item in own(recipe_id) if item.needs and not item.edited and item.things & _things_of(need)]
            holding = [item for item in own(recipe_id) if item.holds(need)]
            for item in (holding or alike)[:1]:
                if item in alike:
                    item.covered.append(need)
    for item in [each for each in items if each.row and each.needs and not each.edited]:
        _split(item, [each for each in own(item.recipe_id) if not each.needs and not each.edited and any(map(each.may_hold, item.needs))])
    return [item for item in items if item.needs]


def _split(item, others):
    """Let open items for the same needs ask for them together, each for as large a part as it has of the list now.

    A purchase that was taken back leaves two: the one that came back, and what was added for the rest meanwhile.
    """
    alike = [item, *others]
    amounts = [F(each.row["amount"]) for each in alike if each.row["amount"] is not None and each.row["unit"] == item.row["unit"]]
    if len(amounts) < len(alike):
        amounts = [F(1)] * len(alike)  # Nothing to compare, so each asks for the same.
    for each, amount in zip(alike, amounts):
        each.needs, each.share = item.needs, amount / sum(amounts)


# Adding


def _same(before, after):
    """Whether two lists of covers say the same, apart from the revision they were read in.

    An item from before U27 has no weight of `one`. That alone is no change either.
    """
    old, new = json.loads(before), json.loads(after)
    apart = {"revision_id"} if any("one" in each for each in old) else {"revision_id", "one"}

    def bare(covers):
        return sorted(encode({name: value for name, value in each.items() if name not in apart}) for each in covers)
    return bare(old) == bare(new)


def _changes(item, after):
    """What is different on an item that was on the list, or None. A higher amount has to be bought again, so it takes the tick."""
    row = item.row
    same = all(row[name] == value for name, value in after.items() if name not in ("revision_id", "requirement_ids"))
    if item.edited or same and _same(row["requirement_ids"], after["requirement_ids"]):
        return None
    more = after["amount"] is not None and (
        row["amount"] is None or row["unit"] != after["unit"] or F(after["amount"]) > F(row["amount"]))
    return {**after, **({"ticked_by": None, "ticked_at": None} if more else {})}


def add(engine, actor, payload):
    def change(c):
        household = actor["household_id"]
        heads = _current(c, actor, payload.recipes)
        redirects = food_redirects.saved(c, household)
        listed = [_Item(row["recipe_id"], row["food_id"] and food_redirects.resolve(redirects, row["food_id"]), row)
                  for row in shopping.still_to_buy(c, household, [*heads])]
        keeping = {}
        while True:
            # Keeping one food can move stock between the other lines, so work them all out again.
            plan = _plan(c, actor, payload.recipes, heads, keeping)
            wanted = [(payload.recipes[int(need.dish_id)].recipe_id, need) for need in needs(plan)]
            staying = _staying(listed, wanted)
            if staying.keys() <= keeping.keys():
                break
            keeping = {**staying, **keeping}
        found = _shared_out(listed, wanted)
        names = dict(execute(c, "SELECT id,name FROM foods WHERE id IN (SELECT value FROM json_each(:ids))",
                             ids=encode(sorted({need.food_id for _, need in wanted if need.food_id}))).all())
        new, told, before, roughly = [], {}, {}, {}
        rows = [item.worked_out(heads[item.recipe_id], names) for item in found]
        words = shopping_words.Recipes(c, household, [{**row, "id": place} for place, row in enumerate(rows)], redirects)
        for item, row in zip(found, rows):
            after = {**row, "requirement_ids": words.weighed(row)}
            if not item.row:
                new.append((item, {**after, "recipe_id": item.recipe_id}))
            elif changes := _changes(item, after):
                shopping.rework(c, actor, item.row, changes, payload.operation_id)
                before[item.row["id"]] = {name: item.row[name] for name in shopping.WORKED_OUT}
                if shopping.is_estimated(item.row):
                    roughly[item.row["id"]] = {"earlier_estimated": True}
        added = shopping.add_worked_out(c, actor, [columns for _, columns in new], payload.operation_id)
        for identity, (item, _) in zip(added, new):
            told[identity] = item
        told.update({item.row["id"]: item for item in found if item.row})
        shown = [{**each, "result": "added" if each["id"] in added else "changed" if each["id"] in before else "kept",
                  "status": told[each["id"]].deciding.sort, **{"earlier_" + name: before.get(each["id"], {}).get(name) for name in ("amount", "unit")},
                  **roughly.get(each["id"], {})}
                 for each in shopping.items(c, actor, [*told])]
        return {"kind": ADDED, "items": shown, "before": before}

    # The earlier columns are for an undo. No client needs them.
    return operations.run(engine, actor, payload.operation_id, ADDED, operations.sent(payload), change,
                          about=[*dict.fromkeys(each.recipe_id for each in payload.recipes)],
                          rebuild=lambda c, reply: {"items": reply["items"]})


def undo(engine, actor, payload):
    """Put the list back as it was before one add, unless somebody has touched one of its items since.

    A purchase that was taken back does not count. It gave the item two versions and changed nothing else.
    """
    def change(c):
        reply = operations.replied(c, actor, payload.add_operation_id)
        if not reply or reply.get("kind") != ADDED:
            raise HTTPException(404, "You added nothing from a recipe with this operation_id")
        touched = {each["id"]: each["version"] for each in reply["items"] if each["result"] != "kept"}
        rows = shopping.as_stored(c, actor["household_id"], [*touched])
        returned = shopping.returned_since(c, actor, payload.add_operation_id)
        moved = [identity for identity, version in touched.items() if identity not in rows
                 or rows[identity]["received_at"] is not None or rows[identity]["version"] != version + 2 * returned.get(identity, 0)]
        if moved:
            raise stale_edit("shopping_item_changed", "Someone changed what this added, so it cannot be undone. Change the items themselves.",
                             item_ids=moved)
        for identity in touched:
            if identity in reply["before"]:
                shopping.rework(c, actor, rows[identity], reply["before"][identity], payload.operation_id)
            else:
                shopping.take_off(c, actor, rows[identity], payload.operation_id)
        return {"items": shopping.items(c, actor, [*reply["before"]]),
                "removed_item_ids": [identity for identity in touched if identity not in reply["before"]]}

    return operations.run(engine, actor, payload.operation_id, "shopping.undo_recipes", operations.sent(payload), change,
                          about=lambda reply: shopping.recipes_of(reply["items"]))


# What the routes reply. These only document, as in measurement_evidence.py.
class AddedItem(shopping.ListedItem):
    result: Literal["added", "changed", "kept"]
    status: Literal["missing", "low", "unsure"]
    earlier_amount: Annotated[str | None, Field(description="What the item said before, where `result` is `changed`.")]
    earlier_unit: NotRequired[str | None]  # A reply saved before U05A lacks it, and is sent again as it was.
    earlier_estimated: NotRequired[Annotated[Literal[True], Field(description="That amount was an estimate.")]]


class AddedToList(TypedDict):
    items: list[AddedItem]


class TakenOffList(TypedDict):
    items: list[shopping.ListedItem]
    removed_item_ids: list[str]


def install(app, authenticate, engine):
    @app.post("/api/shopping-list/recipes", responses={200: {"model": AddedToList}})
    def add_recipes(payload: AddRecipes, actor=Depends(authenticate)):
        return add(engine, actor, payload)

    @app.post("/api/shopping-list/recipes/undo", responses={200: {"model": TakenOffList}})
    def undo_recipes(payload: Undo, actor=Depends(authenticate)):
        return undo(engine, actor, payload)

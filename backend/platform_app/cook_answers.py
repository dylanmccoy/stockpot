"""What a cook answers after cooking: how each dish was, what ran out and what is left over.

`meal_completion` checks these with the rest of its request and saves them in its transaction. A review lists the
foods that can have run out with their stock, so that a purchase since then is never emptied. Leftovers that cannot
be planned stop nothing: the record says why.
"""
from typing import Annotated, Literal

from fastapi import HTTPException
from pydantic import BeforeValidator, Field

from platform_app import catalog, food_redirects, meals, planned_meals, shopping, stock
from platform_app.recipes import StrictModel
from platform_app.stale import stale_edit


def _no_flag(value):
    """JSON `true` would pass as 1."""
    if isinstance(value, bool):
        raise ValueError("Rate with 5, 3 or 1")
    return value


# Clean plates, it was fine and not again, on the scale of `cook_records`.
Rating = Annotated[Literal[5, 3, 1], BeforeValidator(_no_flag)]


class DishAnswer(StrictModel):
    scope_id: meals.Identity
    rating: Rating | None = None
    note: str | None = Field(default=None, max_length=4000)


class Leftovers(StrictModel):
    """Portions of one dish, or of the whole saved meal when `scope_id` is null."""

    scope_id: meals.Identity | None
    portions: planned_meals.Portions
    planned_on: planned_meals.Day
    slot: planned_meals.Slot


class Answers(StrictModel):
    """Every answer is optional, so a cook can press Done at once."""

    dishes: list[DishAnswer] = Field(default_factory=list, max_length=1000)
    ran_out: list[meals.Identity] = Field(default_factory=list, max_length=15000)
    leftovers: list[Leftovers] = Field(default_factory=list, max_length=1000)


def foods(connection, household, used):
    """These foods, once each and in this order, with how they are tracked and what there is of them now."""
    tracking = stock.tracking_preferences(connection, household)
    live = dict.fromkeys(food_redirects.resolve(tracking.redirects, food) for food in used)
    return [{"id": food, "name": catalog.visible(connection, "foods", food, household)["name"],
             **stock.as_tracked(connection, household, food, tracking)} for food in live]


def check(answers, reviewed, *, whole, kept):
    """Refuse answers that do not fit this cook review, before anything is saved.

    `whole` says whether leftovers can be of the saved meal, and `kept` has the foods that batch output is kept as.
    """
    dishes = {scope["scope_id"] for scope in reviewed["scopes"] if not scope["batch_id"]}
    _each_once([answer.scope_id for answer in answers.dishes], dishes, "Answer once for each dish of this cook review")
    _each_once(answers.ran_out, {food["id"] for food in reviewed["foods"]}, "Name each food of this cook review once")
    if kept & set(answers.ran_out):
        raise HTTPException(422, "A food that you keep some of did not run out")
    planned = [each.scope_id for each in answers.leftovers]
    if None in planned and (not whole or len(planned) > 1):
        raise HTTPException(422, "Plan leftovers of the whole only when this finishes a saved meal, and then not of a dish too")
    _each_once(planned, dishes | {None}, "Plan leftovers once for each dish of this cook review")


def _each_once(named, known, message):
    if len(set(named)) != len(named) or set(named) - known:
        raise HTTPException(422, message)


def check_stock(connection, household, ran_out, reviewed):
    """Refuse to empty a food whose stock is not as the cook saw it. Someone may have bought it since."""
    shown = {food["id"]: food for food in reviewed["foods"]}
    tracking = stock.tracking_preferences(connection, household)
    for food in ran_out:
        now = stock.as_tracked(connection, household, food, tracking)
        # A food merged into another since then is that other one.
        if food in tracking.redirects or any(shown[food][name] != value for name, value in now.items()):
            raise stale_edit("stock_changed", f"The stock of {shown[food]['name']} changed since this review. Review the meal again.")


def run_out(connection, actor, ran_out, reviewed, *, operation_id, reason):
    """Set these foods to out, and return each with the changes that this took. Call it after every deduction."""
    shown = {food["id"]: food for food in reviewed["foods"]}
    tracking = stock.tracking_preferences(connection, actor["household_id"])
    return [{"food_id": food, "food": shown[food]["name"], "mode": shown[food]["mode"],
             "stock_changes": stock.run_out(connection, actor, food, tracking, operation_id=operation_id, reason=reason)}
            for food in ran_out]


def shop(connection, actor, emptied, operation_id):
    """The foods of `run_out` with the shopping item that each one got, or None if the list already had it."""
    added = shopping.add_ran_out(connection, actor, [(each["food_id"], each["food"]) for each in emptied], operation_id)
    return [{**each, "shopping_item_id": item} for each, item in zip(emptied, added)]


def plan_leftovers(connection, actor, leftovers, snapshot, *, cook_session_id, operation_id):
    """Put leftovers on their day, and return each as asked with its plan or why there is none."""
    recipes = {scope["scope_id"]: scope["recipe_id"] for scope in snapshot["scopes"]}
    return [{**each.model_dump(), **planned_meals.add_leftovers(
        connection, actor, operation_id, cook_session_id=cook_session_id, planned_on=each.planned_on, slot=each.slot,
        portions=each.portions, recipe_id=recipes[each.scope_id] if each.scope_id else None,
        meal_id=None if each.scope_id else snapshot["meal"]["id"])} for each in leftovers]


def of_scopes(answers):
    """The rating and note of each answered dish. A blank note is none."""
    return {answer.scope_id: {"rating": answer.rating, "note": (answer.note or "").strip() or None} for answer in answers.dishes}

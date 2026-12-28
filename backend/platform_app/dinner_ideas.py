"""Up to five recipes for a dinner, each with its reasons. Rules only, and reads only.

Each kind of idea takes its best recipe in turn, so none comes twice. A recipe is judged alone against all stock, as in
the recipe list. What a purchase is and on which day it was come from `buy_soon`.
"""
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Literal, NamedTuple, TypedDict
from zoneinfo import ZoneInfo

from fastapi import Depends

from platform_app import buy_soon, meals, planned_meals, recipe_cards, recipe_list, recipe_summaries, stock
from platform_app.shortages import MISSING
from platform_app.turns import read_every_recipe

LIMIT = 5
# Food of these categories does not keep. A category that the household made says nothing about that.
FRESH = {"category:produce", "category:dairy", "category:protein"}
BOUGHT_DAYS = range(3, 15)
QUICK_MINUTES = 30
LIKED_RATING, REJECTED_RATING = 4, 2
A_WHILE = 28  # days
PLANNED_DAYS = 6
RECENT_DAYS = 6
WEEKDAY_DAYS = 6  # So long is a weekday enough to name the day.
USE_IT_UP, EVERYTHING_HERE, QUICK, LIKED, NEVER_COOKED, NOT_LATELY, ONE_MISSING = (
    "use_it_up", "everything_here", "quick", "liked", "never_cooked", "not_lately", "one_missing")
LABELS = {USE_IT_UP: "Use it up", EVERYTHING_HERE: "Everything is here", QUICK: "Quick", LIKED: "House favourite",
          NEVER_COOKED: "Something new", NOT_LATELY: "Not had for a while", ONE_MISSING: "One item away"}
COMPLETE = "You have everything"


# What the route replies. These only document, as in measurement_evidence.py.
class DinnerIdea(TypedDict):
    kind: Literal["use_it_up", "everything_here", "quick", "liked", "never_cooked", "not_lately", "one_missing"]
    label: str
    reasons: list[str]
    recipe: recipe_summaries.SummarizedRecipe


class DinnerIdeas(TypedDict):
    ideas: list[DinnerIdea]


def begin(connection, actor, planned_on, time_zone, kept):
    """The ideas for one day, for `turns.read_every_recipe`."""
    calendar = buy_soon.Calendar(date.fromisoformat(planned_on), ZoneInfo(time_zone))
    library = recipe_list.Library(connection, actor, kept)
    return _work_out(library, calendar, _bought(library.household, calendar), _planned(connection, actor, calendar.today))


def _work_out(library, calendar, bought, planned):
    found = []
    for recipe, taken in (yield from library.judged()):
        if recipe["id"] in planned or recipe["last_rating"] is not None and recipe["last_rating"] <= REJECTED_RATING:
            continue
        cooked = None if recipe["last_cooked_at"] is None else calendar.days_since(recipe["last_cooked_at"])
        if cooked is not None and cooked <= RECENT_DAYS:
            continue
        oldest = min((bought[food_id] for food_id in taken & bought.keys()), key=_Bought.order, default=None)
        found.append(_Candidate(recipe, calendar.today, cooked, oldest))
    return {"ideas": [candidate.idea(kind) for candidate, kind in _chosen(sorted(found, key=_Candidate.order))]}


class _Bought(NamedTuple):
    """A fresh food and how many days before the day it was last bought."""

    days: int
    name: str
    food_id: str

    def order(self):
        return -self.days, self.name.casefold(), self.food_id


def _bought(household, calendar):
    """Each fresh food that is old enough to use up and not too old."""
    changes = stock.standing_changes(household.connection, household.actor["household_id"])
    purchases, _ = buy_soon.purchases(household.connection, household.actor, household.redirects, changes)
    foods, found = household.stocked.foods, {}
    for food_id, moments in purchases.items():
        days = min(calendar.days_since(moment) for moment in moments)
        if days in BOUGHT_DAYS and foods[food_id]["category_id"] in FRESH:
            found[food_id] = _Bought(days, foods[food_id]["name"], food_id)
    return found


def _planned(connection, actor, day):
    """The recipes that are planned around a day, by themselves or in a saved meal, whatever became of the plan."""
    plans = planned_meals.between(connection, actor, *(
        (day + timedelta(days)).isoformat() for days in (-PLANNED_DAYS, PLANNED_DAYS)))
    saved = meals.every(connection, actor, {plan["meal_id"] for plan in plans} - {None})
    return ({plan["recipe_id"] for plan in plans}
            | {dish["recipe_id"] for meal in saved.values() for dish in meal["dishes"] if dish["included"]})


@dataclass(frozen=True)
class _Candidate:
    """A recipe that can be an idea, and what the rules ask of it."""

    recipe: dict  # Its summary.
    day: date
    cooked: int | None  # How many days before the day it was last cooked.
    oldest: _Bought | None  # Of the foods to use up that it takes, the one bought first.

    def order(self):
        """What lacks least comes first, then what was cooked longest ago. A recipe that asks for nothing lacks nothing, so it is last."""
        recipe = self.recipe
        lacking = recipe["missing_count"] + recipe["unsure_count"]
        return (not lacking and not recipe["food_count"], lacking, self.cooked is not None, -(self.cooked or 0),
                recipe["title"].casefold(), recipe["id"])

    def is_quick(self):
        return self.recipe["total_minutes"] is not None and self.recipe["total_minutes"] <= QUICK_MINUTES

    def is_liked(self):
        return self.recipe["last_rating"] is not None and self.recipe["last_rating"] >= LIKED_RATING

    def kind_by_last_cook(self):
        """Never cooked, not for a while, or None."""
        return NEVER_COOKED if self.cooked is None else NOT_LATELY if self.cooked >= A_WHILE else None

    def is_ready(self):
        return self.recipe["status"] == recipe_summaries.READY

    def lacks_one(self):
        return self.recipe["missing_count"] == 1 and not self.recipe["unsure_count"]

    def idea(self, kind):
        first, stocked = self._first(kind), self._stock()
        if first == stocked:
            stocked = self._first(LIKED) if self.is_liked() else self._first(QUICK) if self.is_quick() else None
        return {"kind": kind, "label": LABELS[kind], "reasons": [first, *([stocked] if stocked else [])], "recipe": self.recipe}

    def _first(self, kind):
        """Why it is this kind of idea."""
        if kind == USE_IT_UP:
            assert self.oldest
            bought_on = self.day - timedelta(self.oldest.days)
            return f"{self.oldest.name} bought on {f'{bought_on:%A}' if self.oldest.days <= WEEKDAY_DAYS else _date(bought_on)}"
        if kind == QUICK:
            minutes = self.recipe["total_minutes"]
            return f"Ready in {minutes} minute{'' if minutes == 1 else 's'}"
        if kind == LIKED:
            if self.recipe["last_rating"] < recipe_cards.CLEAN_PLATES:
                return f"Last rated {self.recipe['last_rating']} out of {recipe_cards.CLEAN_PLATES}"
            times = self.recipe["clean_plates_count"]
            return f"Clean plates {({1: 'once', 2: 'twice'}).get(times, f'{times} times')}"
        if kind == NEVER_COOKED:
            return "Not cooked yet"
        if kind == NOT_LATELY:
            assert self.cooked is not None
            last = self.day - timedelta(self.cooked)
            return f"Last cooked on {_date(last)}{'' if last.year == self.day.year else f', {last.year}'}"
        return self._stock()

    def _stock(self):
        """What is known of its foods, and never more than that."""
        recipe = self.recipe
        if self.is_ready():
            return COMPLETE
        if self.lacks_one():
            return f"Only missing: {recipe['missing'][0]['name']}"
        if recipe["status"] != MISSING:
            return "Check your stock first"
        return "Not everything is here" if recipe["unsure_count"] else f"Missing {recipe['missing_count']} of {recipe['food_count']}"


def _date(day):
    return f"{day:%B} {day.day}"


def _chosen(candidates):
    """Up to five of these, each with its kind. They come in the order that holds within every kind."""
    oldest = max((each.oldest.days for each in candidates if each.oldest), default=None)
    kinds = [(USE_IT_UP, lambda each: each.oldest and each.oldest.days == oldest), (EVERYTHING_HERE, _Candidate.is_ready),
             (QUICK, _Candidate.is_quick), (LIKED, _Candidate.is_liked), (None, _Candidate.kind_by_last_cook),
             (ONE_MISSING, _Candidate.lacks_one), *[(None, _Candidate.kind_by_last_cook)] * LIMIT]
    left, chosen = [*candidates], []
    for kind, fits in kinds:
        best = next((each for each in left if fits(each)), None)
        if best and len(chosen) < LIMIT:
            left.remove(best)
            chosen.append((best, kind or best.kind_by_last_cook()))
    return chosen


def install(app, authenticate, engine, kept):
    @app.get("/api/dinner-ideas", responses={200: {"model": DinnerIdeas}})
    async def dinner_ideas(planned_on: planned_meals.Day, time_zone: buy_soon.Zone, actor=Depends(authenticate)):
        return await read_every_recipe(engine, lambda connection: begin(connection, actor, planned_on, time_zone, kept))

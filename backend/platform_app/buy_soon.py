"""What to buy and why: what the week needs, what ran out, what is usually bought and what one food would open up.

One read loads the household once and works out every plan and recipe alone, so it takes as many queries for a full
week as for an empty one. A plan that cannot be worked out is named and takes nothing.

Each plan is judged twice. `week` holds it against all stock, as if it were the only one. For `buy_soon` the plans
take stock in their order, and each gets what the earlier ones leave.
"""
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from fractions import Fraction as F
from functools import partial
from itertools import filterfalse
from statistics import median
from typing import Annotated, Literal, TypedDict
from zoneinfo import ZoneInfo

from fastapi import Depends, HTTPException
from pydantic import AfterValidator, Field

from platform_app import (cook_plan, cook_remainder, cook_start, draw_down, food_redirects, meal_plan, meals,
                          planned_meals, recipe_list, recipe_summaries, session_schedule, shopping, stock, stock_check)
from platform_app.lists import capped
from platform_app.persistence import execute
from platform_app.plan_lines import factor
from platform_app.shortages import HAD, MISSING, UNSURE, needs
from platform_app.turns import read_every_recipe

WEEK_DAYS, USUAL_DAYS = 7, 90
# On how many days a food has to be bought before that says anything.
HABIT = 3
# How long a food that ran out is still missed.
OUT_DAYS = 60
LITTLE, PLENTY = F(1, 4), F(1, 2)
TOO_LIMIT = 3
WEEKDAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")
# Why a food is in `buy_soon`, in the order it is listed. What the week needs comes first, by day.
SHORT, USED_UP, OUT, LOW, DUE = "short", "used_up", "out", "low", "due"
NOTHING_NEEDED, NOT_WORKED_OUT = "nothing_needed", "not_worked_out"
PROBLEMS = {"recipe_archived": "A recipe of this plan is archived. Unarchive it first.",
            "recipe_changed": "A recipe of this meal changed, and the choices saved for it no longer fit. Open the meal and choose again.",
            "cannot_calculate": "The amounts cannot be worked out at this scale."}


def _zone(value):
    if value not in session_schedule.zone_names():
        raise ValueError("Use a time zone such as America/New_York")
    return value


Zone = Annotated[str, AfterValidator(_zone)]


def begin(connection, actor, today, time_zone, kept):
    """What to buy from one day on, for `turns.read_every_recipe`."""
    calendar = Calendar(date.fromisoformat(today), ZoneInfo(time_zone))
    plans = planned_meals.between(connection, actor, today, (calendar.today + timedelta(WEEK_DAYS - 1)).isoformat())
    saved = meals.every(connection, actor, {plan["meal_id"] for plan in plans} - {None})
    library = recipe_list.Library(connection, actor, kept, chosen=_revisions(saved.values()))
    household = library.household
    under_way = cook_remainder.under_way(household, {plan["cook_session_id"] for plan in plans if plan["status"] == "cooking"})
    foods, listed = _Foods(connection, household, calendar), shopping.listed(connection, actor, household.redirects)
    return _work_out(library, plans, saved, under_way, foods, listed)


def _work_out(library, plans, saved, under_way, foods, listed):
    one_short = recipe_list.missing_one_food(summary for summary, _ in (yield from library.judged()))
    household = library.household
    week, needed, counted = [], _Needed(household), {}
    for plan in plans:
        yield
        shown = {"planned_meal_id": plan["id"], **{name: plan[name] for name in ("planned_on", "title")}}
        if plan["kind"] != "cook" or plan["status"] == "cooked":
            week.append({**shown, **_nothing(NOTHING_NEEDED)})
            continue
        try:
            session, begun = plan["cook_session_id"], False
            if session in under_way:
                snapshot, recorded = under_way[session]
                rest = cook_remainder.Remainder(household, snapshot, recorded, plan["recipe_id"])
                alone, begun = _Needed(household).add(plan, rest.steps(), rest.portions), rest.begun
                # Two plans can share a cook. It takes each part once, for the first of them.
                before = counted.setdefault(session, set())
                further = cook_remainder.Remainder(household, snapshot, recorded | before, plan["recipe_id"])
                needed.add(plan, further.steps(), further.portions)
                before |= rest.scopes
            else:
                steps = [partial(meal_plan.work_out, dishes=_to_cook(household, library.inclusion, plan, saved.get(plan["meal_id"])))]
                alone = _Needed(household).add(plan, steps)
                needed.add(plan, steps)
        except HTTPException as exc:
            code = exc.detail.get("code") if isinstance(exc.detail, dict) else None
            problem = code if code in PROBLEMS else "cannot_calculate"
            week.append({**shown, **_nothing(NOT_WORKED_OUT), "problem": problem, "reason": PROBLEMS[problem]})
            continue
        week.append({**shown, **_lacks(*alone, library.remarks, foods.names, begun=begun, single=plan["recipe_id"] is not None)})
    offered = partial(filterfalse, listed)
    return {"buy_soon": [foods.entry(food_id, needed, *why) for food_id, why in _soon(foods, needed, offered)],
            "usual": [{"food": foods.shown(food_id), "purchase_day_count": len(foods.lately(food_id))} for food_id in sorted(
                offered(filter(foods.usual, foods.bought)), key=lambda food_id: (-len(foods.lately(food_id)), *foods.by_name(food_id)))],
            **capped("buy_too", [{"food": foods.shown(food_id), "recipes": sorted(one_short[food_id], key=lambda each: (each["title"].casefold(), each["id"]))}
                        for food_id in sorted(offered(each for each, recipes in one_short.items() if len(recipes) > 1),
                                              key=lambda food_id: (-len(one_short[food_id]), *foods.by_name(food_id)))], TOO_LIMIT),
            "week": week}


@dataclass(frozen=True)
class Calendar:
    """The days as the cook sees them. Stored times are in UTC."""

    today: date
    zone: ZoneInfo

    def days_since(self, moment):
        """How many days ago a stored time was. The clocks can differ, so one after today counts as today."""
        return max((self.today - datetime.fromisoformat(moment).astimezone(self.zone).date()).days, 0)


# The plans


def _revisions(saved):
    """Every revision that these meals name: those of their dishes and those chosen for linked recipes."""
    for meal in saved:
        for dish in meal["dishes"]:
            yield dish["revision_id"]
            yield from (choice["revision_id"] for choice in dish["component_choices"])


def _to_cook(household, inclusion, plan, meal):
    """The dishes of a plan as Cook would start them."""
    if meal:
        multiplier = str(factor(plan["scale"]) * factor(meal["multiplier"]))
        asked = [cook_start.as_it_is(household, meals.Dish.model_validate(dish)) for dish in meal["dishes"] if dish["included"]]
    else:
        multiplier, recipe = plan["scale"], household.recipe(plan["recipe_id"])
        if recipe["archived"]:
            raise HTTPException(409, {"code": "recipe_archived"})
        asked = [meals.Dish(id=plan["id"], recipe_id=plan["recipe_id"], revision_id=recipe["head_id"])]
    dishes = []
    for dish in asked:
        document, scale = household.document(dish.recipe_id, dish.revision_id), str(meals.effective(multiplier, dish))
        dishes.append(meal_plan.OpenDish(dish, document, scale, *cook_plan.plan_lines_for(
            inclusion, document, scale, dish.selections, recipe_id=dish.recipe_id)))
    return dishes


def _nothing(status):
    counted = 0 if status == NOTHING_NEEDED else None
    return {"status": status, "food_count": counted, "missing_count": counted, "unsure_count": counted, "missing": [], "unsure": [],
            "problem": None, "reason": None}


def _lacks(plans, portions, remarks, names, begun, single):
    """What one plan lacks. The dishes of a meal count each food once."""
    found = recipe_summaries.Checked()
    for plan, dish in ((plan, dish) for plan in plans for dish in plan["dishes"]):
        own = {name: [each for each in plan[name] if each["dish_id"] == dish["dish_id"]] for name in ("rows", "warnings")}
        checked = recipe_summaries.judge({**plan, **own, "dishes": [dish]}, remarks)
        if not checked and not single and not dish.get("asks_more"):
            checked.doubt((dish["dish_id"],), dish["title"], [])
        found.join(checked)
    for portion, sort in portions:
        if sort == UNSURE:
            found.doubt((portion.food_id, portion.name), portion.name, [])
        elif sort == MISSING:
            found.lack(portion.food_id, portion.food_id, [])
        else:
            found.had.add(portion.food_id)
    if begun and not found:
        return _nothing(NOTHING_NEEDED)
    shown = found.shown(names)
    return {**shown, "missing": [{name: each[name] for name in ("food_id", "name")} for each in shown["missing"]],
            "unsure": [{"text": each["text"]} for each in shown["unsure"]], "problem": None, "reason": None}


# What the week needs


@dataclass(eq=False)
class _Need:
    """What the plans of the week ask of one food, in their order."""

    plans: list = field(default_factory=list)
    # By unit, how much and whether that is an estimate.
    amounts: dict = field(default_factory=dict)
    # The first plan that misses it, and the last one that takes some.
    missed_by: dict | None = None
    taken_by: dict | None = None
    unsure: bool = False

    def ask(self, plan, unit=None, amount=None, estimated=False):
        if plan not in self.plans:
            self.plans.append(plan)
        if amount is not None:
            before, roughly = self.amounts.get(unit, (F(), False))
            self.amounts[unit] = before + amount, roughly or estimated


def _is_missing(need):
    return need.sort == MISSING and bool(need.food_id) and not need.optional


def _either_way(lacking, least):
    """Which of the needs that a plan lacks it lacks too if typical weights are too high, as `least` has them then.

    Another line can go without there, and its food can have another name. So after the same lines, each of the others in `least`
    stands for one that shares a food with it.
    """
    found, rest = [], []
    for need in lacking:
        same = next((each for each in least if need.checked_as and each.checked_as == need.checked_as), None)
        (found if same else rest).append(need)
        least = [each for each in least if each is not same]
    for need in rest:
        shared = [each for each in least if (each.accepts | {each.food_id}) & (need.accepts | {need.food_id})]
        other = min(shared, key=lambda each: need.food_id not in each.accepts, default=None)  # One that the named food would do for.
        if other:
            found.append(need)
            least = [each for each in least if each is not other]
    return found


class _Needed:
    """The plans of the week, each taking what it needs from what the earlier ones leave.

    A typical weight can be too high, so `least` has what they take if it is. A food runs out only if it does either way.
    """

    def __init__(self, household):
        self.household, self.taken, self.least, self.foods = household, {}, {}, {}

    def add(self, plan, steps, portions=()):
        """Take what a plan needs: first the portions that were set aside, then one step after the other.

        Returns each step as it was worked out, and each portion with how it stands once the whole plan has taken its share.
        """
        given = [(portion, self._set_aside(plan, portion)) for portion in portions]
        worked_out = [self._add(plan, step) for step in steps]
        return worked_out, [(portion, self._standing(plan, portion, amount)) for portion, amount in given]

    def _add(self, plan, step):
        worked_out = step(self.household.without(self.taken))
        asked = needs(worked_out)
        lacking = [*filter(_is_missing, asked)]
        if lacking and self.least != self.taken:
            lacking = _either_way(lacking, [*filter(_is_missing, needs(step(self.household.without(self.least))))])
        self._prepared(plan, worked_out)
        for row in sorted(worked_out["rows"], key=lambda row: row["deduction_priority"]):
            if row["included"] and not row["optional"] and row["food_id"]:
                self._line(plan, row)
        for need in asked:
            if need.food_id and not need.optional:
                found = self._of(need.food_id)
                if need.sort == MISSING:
                    found.ask(plan)
                if any(need is each for each in lacking):
                    found.missed_by = found.missed_by or plan
                elif need.sort in (UNSURE, MISSING):
                    found.unsure = True
        return worked_out

    def _of(self, food_id):
        return self.foods.setdefault(food_id, _Need())

    def _take(self, plan, place, amount, least=None):
        """Take up to this much of a balance, and `least` where typical weights are too high. Returns what each gave."""
        given = self._draw(self.taken, place, amount)
        if given > 0:
            self._of(place.food_id).taken_by = plan
        return given, self._draw(self.least, place, amount if least is None else least)

    def _draw(self, taken, place, amount):
        held = next((F(row["value"]) for row in self.household.stocked.balances_of(place.food_id)
                     if stock_check.balance_key(row) == place), F())
        amount = min(amount, held - taken.get(place, F()))
        if amount > 0:
            taken[place] = taken.get(place, F()) + amount
        return amount

    def _set_aside(self, plan, portion):
        """Take a portion from its own balance, as recording does. Returns what that gave."""
        if not portion.place:
            return F()
        self._of(portion.food_id).ask(plan, portion.place.unit, portion.amount)
        return self._take(plan, portion.place, portion.amount)[0]

    def _standing(self, plan, portion, given):
        """Whether there was enough of a portion."""
        if not portion.food_id:
            return UNSURE
        found = self._of(portion.food_id)
        rows = {stock_check.balance_key(row): row for row in self.household.stocked.balances_of(portion.food_id) if row["unit"] != "presence"}
        if not portion.place:
            found.ask(plan)
        elif given >= portion.amount:
            if not rows[portion.place]["stale"]:
                return HAD
        elif not any(row["stale"] or F(row["value"]) > self.taken.get(place, F()) for place, row in rows.items()):
            found.missed_by = found.missed_by or plan
            return MISSING
        # Nobody can tell its amount, or there is some in a balance that needs a count or in another size or form.
        found.unsure = True
        return UNSURE

    def _line(self, plan, row):
        """A range takes its low end, which is all that a cook needs."""
        if not row["needed"]:
            self._of(row["food_id"]).ask(plan)
            return
        wanted = F(row["needed"][0])
        self._of(row["food_id"]).ask(plan, row["unit"], wanted, row["approximate"])
        least = stock_check.at_least(row)
        for source in row["deduction_resources"]:
            covers = F(source["factor"])
            given, least_given = self._take(plan, draw_down.balance_of(source), wanted / covers, least / covers)
            wanted, least = wanted - given * covers, least - least_given * covers

    def _prepared(self, plan, worked_out):
        """What linked uses take from prepared stock."""
        for dish in worked_out["dishes"]:
            for use in dish["uses"]:
                supply = use["supply"]
                if not supply["food"]:
                    continue
                for share in supply["shares"]:
                    place = draw_down.BalanceKey(supply["food"]["id"], *(share[name] for name in ("unit", "state", "basis")))
                    self._of(place.food_id).ask(plan, place.unit, self._take(plan, place, F(share["amount"]))[0])
                if F(supply["bought"]):
                    self._of(supply["food"]["id"]).ask(plan, supply["unit"], F(supply["bought"]))


# What the household has and buys


def purchases(connection, actor, redirects, changes):
    """When each food in use was bought, oldest first, and the foods that only a finished cook ever put in stock.

    A purchase is an `add` that still stands. `changes` comes from `stock.standing_changes`.
    """
    kept = set(execute(connection, """SELECT s.credit_change_id FROM meal_cook_scopes s JOIN cook_sessions c ON c.id = s.cook_session_id
        WHERE c.household_id = :h AND s.credit_change_id IS NOT NULL""", h=actor["household_id"]).scalars())
    bought, home_made = {}, set()
    for entry in (entry for change in changes for entry in change if entry["action"] == "add"):
        food_id = food_redirects.resolve(redirects, entry["food_id"])
        if entry["id"] in kept:
            home_made.add(food_id)
        else:
            bought.setdefault(food_id, []).append(entry["created_at"])
    return bought, home_made - bought.keys()


class _Foods:
    """What there is of each food, how many days ago it was bought, once for a day, and since when there is none."""

    def __init__(self, connection, household, calendar):
        self.calendar, self.stocked, self.redirects = calendar, household.stocked, household.redirects
        self.names = {food_id: food["name"] for food_id, food in self.stocked.foods.items()}
        self.categories = {row["id"]: {"id": row["id"], "name": row["name"]} for row in execute(
            connection, "SELECT id, name FROM food_categories WHERE household_id IS NULL OR household_id = :h",
            h=household.actor["household_id"]).mappings()}
        self.held = {food_id: rows for food_id in self.stocked.balances if (rows := self._counting(food_id))}
        self.levels = stock.fullness(connection, household.actor["household_id"], [
            row for rows in self.held.values() for row in rows if row["unit"] != "presence"], self.redirects)
        changes = stock.standing_changes(connection, household.actor["household_id"])
        bought, self.home_made = purchases(connection, household.actor, self.redirects, changes)
        self.bought = {food_id: sorted({calendar.days_since(moment) for moment in moments}) for food_id, moments in bought.items()}
        self.nothing_since = self._nothing_since(changes)

    def _counting(self, food_id):
        """The balances that count for how a food is tracked now."""
        mode = self.stocked.mode(food_id)
        return [row for row in self.stocked.balances_of(food_id)
                if mode in ("quantity", "presence") and (row["unit"] == "presence") == (mode == "presence")]

    def _nothing_since(self, changes):
        """How many days ago the last of each food was gone, by food and whether it is tracked by level.

        A food that changed since, or that never had a change that still counts, says nothing.
        """
        state, since, last = {}, {}, {}
        for change in changes:
            touched = set()
            for entry in change:
                food_id = food_redirects.resolve(self.redirects, entry["food_id"])
                if entry["unit"] == "mode":
                    # Whoever says Out after that says it anew.
                    for by_level in (True, False):
                        since.pop((food_id, by_level), None)
                    continue
                by_level = entry["unit"] == "presence"
                own = state.setdefault((food_id, by_level), {})
                place = stock_check.balance_key(entry)
                if not by_level:
                    own[place] = own.get(place, F()) + F(entry["after_value"]) - F(entry["before_value"])
                elif entry["action"] == "transfer" and entry["id"] == change[0]["id"]:
                    own.pop(place, None)  # A word that a merge took along.
                else:
                    own[place] = entry["after_value"]
                touched.add((food_id, by_level))
            for each in touched:
                last[each] = change[-1]["created_at"]
                gone = all(value == "out" if each[1] else value <= 0 for value in state[each].values())
                if not gone:
                    since.pop(each, None)
                elif state[each]:
                    since.setdefault(each, last[each])
        return {each: self.calendar.days_since(since.get(each, moment)) for each, moment in last.items()}

    def shown(self, food_id):
        return {"id": food_id, "name": self.names[food_id], "category": self.categories.get(self.stocked.foods[food_id]["category_id"])}

    def by_name(self, food_id):
        return self.names[food_id].casefold(), food_id

    def followed(self, food_id):
        return self.stocked.mode(food_id) in ("quantity", "presence")

    def level(self, food_id):
        """The word of a food tracked by level, or how full its fullest balance is. None when nobody knows."""
        rows = self.held.get(food_id, [])
        if rows and rows[0]["unit"] == "presence":
            return None if rows[0]["stale"] else rows[0]["value"]
        return max((level for row in rows if (level := self._level(row)) is not None), default=None)

    def _level(self, row):
        return self.levels.get(stock_check.balance_key(row))

    def certain(self, food_id):
        """Whether every balance of the food is known."""
        return bool(self.held.get(food_id)) and not any(row["stale"] for row in self.held[food_id])

    def is_out(self, food_id):
        rows = self.held.get(food_id, [])
        return self.certain(food_id) and all(row["value"] == "out" if row["unit"] == "presence" else not F(row["value"]) for row in rows)

    def gone_for(self, food_id):
        """For how many days there has been none of a food, or None when nobody ever really had it."""
        return self.nothing_since.get((food_id, self.stocked.mode(food_id) == "presence"))

    def is_low(self, food_id):
        level = self.level(food_id)
        if not self.certain(food_id) or level is None:
            return False
        return level == "low" if isinstance(level, str) else 0 < level < LITTLE

    def plentiful(self, food_id):
        level = self.level(food_id)
        return level in ("available", "full") if isinstance(level, str) else level is not None and level >= PLENTY

    def lately(self, food_id):
        return [days for days in self.bought.get(food_id, ()) if days < USUAL_DAYS]

    def usual(self, food_id):
        return self.followed(food_id) and len(self.lately(food_id)) >= HABIT and not self.plentiful(food_id)

    def rhythm(self, food_id):
        """The usual number of days between two purchases, or None without a habit."""
        days = [F(each) for each in self.bought.get(food_id, ())]
        return median(later - earlier for earlier, later in zip(days, days[1:])) if len(days) >= HABIT else None

    def is_due(self, food_id):
        gap = self.rhythm(food_id)
        return gap is not None and self.bought[food_id][0] >= gap

    def entry(self, food_id, needed, status, plan):
        """One food of `buy_soon` with what is left and what the week needs of it."""
        need, rows = needed.foods.get(food_id) or _Need(), self.held.get(food_id, [])
        by_level = self.stocked.mode(food_id) == "presence"
        counted = [] if by_level else sorted(((row, self._level(row)) for row in rows), key=lambda each: (
            each[0]["stale"], -(each[1] or 0), *(each[0][name] for name in ("unit", "state", "basis"))))
        return {"food": self.shown(food_id), "status": status, "reason": self._reason(food_id, status, plan),
                "runs_out_on": plan and plan["planned_on"], "presence": (self.level(food_id) or "unknown") if by_level else None,
                "left": [{"amount": None if row["stale"] else row["value"], **{name: row[name] for name in ("unit", "state", "basis")},
                          "estimated": bool(row["estimated"]), "level": None if level is None else float(level)}
                         for row, level in counted],
                "needed": [{"amount": str(amount), "unit": unit, "estimated": bool(roughly)} for unit, (amount, roughly) in need.amounts.items()],
                "planned_meals": [{name: each[name] for name in ("id", "title", "planned_on")} for each in need.plans]}

    def _reason(self, food_id, status, plan):
        if status in (SHORT, USED_UP):
            day = WEEKDAYS[date.fromisoformat(plan["planned_on"]).weekday()]
            return f"Not enough for {plan['title']} on {day}" if status == SHORT else f"Enough for {day}, then out"
        if status == DUE:
            every, last = int((self.rhythm(food_id) or 0) + F(1, 2)), self.bought[food_id][0]
            return (f"You buy it about every {'day' if every == 1 else f'{every} days'}. "
                    f"Last bought {last} day{'' if last == 1 else 's'} ago")
        return "None left" if status == OUT else "Running low"


def _soon(foods, needed, offered):
    """Every food to buy soon with its status and the plan it runs out with, each food once by its first reason."""
    found = {}
    for food_id, need in needed.foods.items():
        if need.missed_by:
            found[food_id] = SHORT, need.missed_by
        elif need.taken_by and not need.unsure and food_id not in foods.home_made and foods.certain(food_id) and all(
                taken.get(stock_check.balance_key(row), 0) == F(row["value"]) for row in foods.held[food_id] for taken in (needed.taken, needed.least)):
            found[food_id] = USED_UP, need.taken_by
    for food_id in {*foods.held, *foods.bought} - found.keys():
        gone_for = foods.gone_for(food_id) if foods.is_out(food_id) else None
        if not foods.followed(food_id) or gone_for is not None and gone_for > OUT_DAYS:
            continue
        if gone_for is not None and food_id not in foods.home_made:
            found[food_id] = OUT, None
        elif foods.is_low(food_id) and food_id not in foods.home_made:
            found[food_id] = LOW, None
        elif foods.is_due(food_id):
            found[food_id] = DUE, None

    def place(food_id):
        status, plan = found[food_id]
        return (OUT, LOW, DUE).index(status) + 1 if not plan else 0, plan["planned_on"] if plan else "", *foods.by_name(food_id)
    return [(food_id, found[food_id]) for food_id in sorted(offered(found), key=place)]


# What the route replies. These only document, as in measurement_evidence.py.
class Left(TypedDict):
    amount: Annotated[str | None, Field(description="Null when it has to be counted first.")]
    unit: str
    state: str
    basis: str
    estimated: bool
    level: Annotated[float | None, Field(description="How full it is, from 0 to 1. Null when nobody can tell.")]


class Needed(TypedDict):
    amount: str
    unit: str
    estimated: bool


class NamedPlan(TypedDict):
    id: str
    title: str
    planned_on: str


class BuySoon(TypedDict):
    food: shopping.ListedFood
    status: Literal["short", "used_up", "out", "low", "due"]
    reason: str
    runs_out_on: str | None
    # Python takes `stock.Presence | None` for the same type and may give this one its order. The note keeps them apart.
    presence: Annotated[Annotated[Literal["available", "full", "half", "low", "out", "unknown"], "in this order"] | None, Field(
        description="For a food that is tracked by level. It then has no `left`.")]
    left: list[Left]
    needed: list[Needed]
    planned_meals: list[NamedPlan]


class Usual(TypedDict):
    food: shopping.ListedFood
    purchase_day_count: int


class Opened(TypedDict):
    id: str
    title: str


class BuyToo(TypedDict):
    food: shopping.ListedFood
    recipes: Annotated[list[Opened], Field(description="What the household could cook if it had this food.")]


class LackedFood(TypedDict):
    food_id: str | None
    name: str


class UnsureLine(TypedDict):
    text: str


class PlanLacks(TypedDict):
    planned_meal_id: str
    planned_on: str
    title: str
    status: Literal["ready", "missing", "unsure", "nothing_needed", "not_worked_out"]
    food_count: int | None
    missing_count: int | None
    unsure_count: int | None
    missing: list[LackedFood]
    unsure: list[UnsureLine]
    problem: str | None
    reason: str | None


class ShoppingOffers(TypedDict):
    """An item on the list, ticked or not, is in none but `week`."""
    buy_soon: list[BuySoon]
    usual: list[Usual]
    buy_too: list[BuyToo]
    buy_too_truncated: bool
    week: list[PlanLacks]


def install(app, authenticate, engine, kept):
    @app.get("/api/shopping-offers", responses={200: {"model": ShoppingOffers}})
    async def shopping_offers(today: planned_meals.Day, time_zone: Zone, actor=Depends(authenticate)):
        return await read_every_recipe(engine, lambda connection: begin(connection, actor, today, time_zone, kept))

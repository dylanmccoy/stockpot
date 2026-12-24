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
from statistics import median
from typing import Annotated
from zoneinfo import ZoneInfo

from fastapi import Depends, HTTPException
from pydantic import AfterValidator

from platform_app import (component_batches, cook_plan, cook_sessions, cook_start, draw_down, food_redirects, meal_plan, meals,
                          planned_meals, recipe_summaries, session_schedule, shopping, stock, stock_check)
from platform_app.database import read_transaction
from platform_app.lists import capped
from platform_app.persistence import execute
from platform_app.plan_lines import factor
from platform_app.shortages import MISSING, UNSURE, needs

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


def read(connection, actor, today, time_zone):
    calendar = _Calendar(date.fromisoformat(today), ZoneInfo(time_zone))
    plans = planned_meals.between(connection, actor, today, (calendar.today + timedelta(WEEK_DAYS - 1)).isoformat())
    saved = meals.every(connection, actor, {plan["meal_id"] for plan in plans} - {None})
    sessions = {plan["cook_session_id"] for plan in plans if plan["status"] == "cooking"}
    cooking, recorded = cook_sessions.progress_of(connection, actor, sessions), cook_sessions.recorded_parts(connection, actor, sessions)
    household = component_batches.Household(connection, actor)
    household.read_all(chosen=_revisions(saved.values()))
    inclusion, remarks = recipe_summaries.to_judge_with(household)
    foods, listed = _Foods(connection, household, calendar), shopping.listed(connection, actor, household.redirects)

    week, needed = [], _Needed(household)
    for plan in plans:
        shown = {"planned_meal_id": plan["id"], **{name: plan[name] for name in ("planned_on", "title")}}
        if plan["kind"] != "cook" or plan["status"] == "cooked":
            week.append({**shown, **_nothing(NOTHING_NEEDED)})
            continue
        done = recorded.get(plan["cook_session_id"], cook_sessions.Recorded())
        try:
            dishes = _to_cook(household, inclusion, plan, saved.get(plan["meal_id"]), cooking.get(plan["cook_session_id"]), done)
            alone = _Needed(household).add(plan, dishes)
            needed.add(plan, dishes)
        except HTTPException as exc:
            code = exc.detail.get("code") if isinstance(exc.detail, dict) else None
            problem = code if code in PROBLEMS else "cannot_calculate"
            week.append({**shown, **_nothing(NOT_WORKED_OUT), "problem": problem, "reason": PROBLEMS[problem]})
            continue
        week.append({**shown, **_lacks(alone, remarks, foods.names, done, single=plan["recipe_id"] is not None)})
    offered = partial(filter, lambda food_id: not listed(foods.names[food_id], food_id))
    one_short = recipe_summaries.missing_one_food(household, inclusion, remarks)
    return {"buy_soon": [foods.entry(food_id, needed, *why) for food_id, why in _soon(foods, needed, offered)],
            "usual": [{"food": foods.shown(food_id), "purchase_day_count": len(foods.lately(food_id))} for food_id in sorted(
                offered(filter(foods.usual, foods.bought)), key=lambda food_id: (-len(foods.lately(food_id)), *foods.by_name(food_id)))],
            **capped("buy_too", [{"food": foods.shown(food_id), "recipes": sorted(one_short[food_id], key=lambda each: (each["title"].casefold(), each["id"]))}
                        for food_id in sorted(offered(each for each, recipes in one_short.items() if len(recipes) > 1),
                                              key=lambda food_id: (-len(one_short[food_id]), *foods.by_name(food_id)))], TOO_LIMIT),
            "week": week}


@dataclass(frozen=True)
class _Calendar:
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


def _to_cook(household, inclusion, plan, meal, cooking, done):
    """The dishes of a plan as Cook would start them, without what `done` says is recorded already.

    They come in two groups. The first has what a cook set aside for the rest, so it takes its stock first.
    """
    if meal:
        multiplier = str(factor(plan["scale"]) * factor(meal["multiplier"]))
        # A recorded dish must not take stock from the others. It stays while something it links is still to be made.
        open_dishes = {scope["dish_id"] for scope in cooking["scopes"] if scope["scope_id"] not in done.scopes} if cooking else ()
        asked = [cook_start.as_it_is(household, meals.Dish.model_validate(dish)) for dish in meal["dishes"]
                 if dish["included"] and (dish["id"] not in done.scopes or dish["id"] in open_dishes)]
    else:
        multiplier, recipe = plan["scale"], household.recipe(plan["recipe_id"])
        if recipe["archived"]:
            raise HTTPException(409, {"code": "recipe_archived"})
        # Its batches are named after the dish that the cook has.
        dish_id = next((scope["scope_id"] for scope in cooking["scopes"] if not scope["batch_id"]
                        and scope["recipe_id"] == plan["recipe_id"] and scope["scope_id"] not in done.scopes), None) if cooking else None
        asked = [meals.Dish(id=dish_id or plan["id"], recipe_id=plan["recipe_id"], revision_id=recipe["head_id"])]
    dishes = []
    for dish in asked:
        made = done.made.get(dish.id, component_batches.Made())
        document, scale = household.document(dish.recipe_id, dish.revision_id), str(meals.effective(multiplier, dish))
        if dish.id in done.scopes:
            dish = dish.model_copy(update={"selections": {}, "component_choices": []})
            document = {"title": document["title"], "ingredients": [], "components": []}
        dishes.append(_open(household, inclusion, *_with_left(household, dish, document, scale, done), scale, made))
    return [group for group in ([_portions(household, dish, done) for dish in asked if done.waiting.get(dish.id)], dishes) if group]


def _with_left(household, asked, document, scale, done):
    """A dish and its recipe with a link for each part that is left to make. It takes no stock, as the cook planned."""
    links, choices = [], []
    for left in done.left.get(asked.id, ()):
        recipe = household.recipe(left.use["recipe_id"])
        # Like every link of a plan, at the current recipe. What was chosen for another revision need not fit it.
        revision = recipe["head_id"] if recipe else left.use["revision_id"]
        chosen = {**left.choices} if revision == left.use["revision_id"] else {}
        own = {name: value for name, value in chosen.pop((), {}).items() if name not in ("stock_amount", "retained_food_id")}
        pin = {"revision_id": revision, "output_id": left.use["output_id"]}
        links.append({"id": left.id, "label": left.use["label"], "recipe_id": left.use["recipe_id"], **pin,
                      "amount": str(left.amount / F(scale)), "unit": left.unit})
        choices += [{**own, **pin, "path": [left.id], "sourcing": "make_all", "extra_amount": left.extra},
                    *({**choice, "path": [left.id, *path]} for path, choice in chosen.items())]
    if not links:
        return asked, document
    choices = [cook_plan.ComponentChoice.model_validate(choice) for choice in choices]
    return (asked.model_copy(update={"component_choices": [*asked.component_choices, *choices]}),
            {**document, "components": [*(document.get("components") or []), *links]})


def _portions(household, asked, done):
    """What the recorded linked recipes of a dish still take from stock or a shop, as a dish of plain ingredients."""
    amounts = {}
    for (food_id, unit), amount in done.waiting.get(asked.id, {}).items():
        place = food_redirects.resolve(household.redirects, food_id), unit
        amounts[place] = amounts.get(place, F()) + amount
    lines = []
    for number, ((food_id, unit), amount) in enumerate(amounts.items()):
        identity, name = f"{asked.id} {number}", household.stocked.foods[food_id]["name"]
        choice = {"id": identity, "food": name, "food_id": food_id, "amount": {"kind": "measured", "value": str(amount), "unit": unit}}
        lines.append({"id": identity, "text": name, "interpretation": {"requirements": [{"id": identity, "choices": [choice]}]}})
    return _open(household, None, asked.model_copy(update={"selections": {}, "component_choices": []}), {"title": "Set aside", "ingredients": lines}, "1")


def _open(household, inclusion, asked, document, scale, made=component_batches.Made()):
    return meal_plan.OpenDish(asked, document, scale, *cook_plan.plan_lines_for(
        inclusion, document, scale, asked.selections, recipe_id=asked.recipe_id), made=made)


def _nothing(status):
    counted = 0 if status == NOTHING_NEEDED else None
    return {"status": status, "food_count": counted, "missing_count": counted, "unsure_count": counted, "missing": [], "unsure": [],
            "problem": None, "reason": None}


def _lacks(plans, remarks, names, done, single):
    """What one plan lacks. The dishes of a meal count each food once."""
    found = recipe_summaries.Checked()
    for plan, dish in ((plan, dish) for plan in plans for dish in plan["dishes"]):
        own = {name: [each for each in plan[name] if each["dish_id"] == dish["dish_id"]] for name in ("rows", "warnings")}
        checked = recipe_summaries.judge({**plan, **own, "dishes": [dish]}, remarks)
        begun = dish["dish_id"] in done.scopes or dish["dish_id"] in done.made and done.made[dish["dish_id"]].recorded
        if not checked and not single and not begun:
            checked.doubt((dish["dish_id"],), dish["title"], [])
        found.join(checked)
    if done.scopes and not found:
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


class _Needed:
    """The plans of the week, each taking what it needs from what the earlier ones leave."""

    def __init__(self, household):
        self.household, self.taken, self.foods = household, {}, {}

    def add(self, plan, groups):
        """Take what a plan needs, one group of dishes after the other, and return each group as it was worked out."""
        return [self._add(plan, dishes) for dishes in groups]

    def _add(self, plan, dishes):
        left = self.household.stocked.less(self.taken)
        worked_out = meal_plan.work_out(self.household.with_stock(left), dishes)
        self._prepared(plan, worked_out)
        for row in sorted(worked_out["rows"], key=lambda row: row["deduction_priority"]):
            if row["included"] and not row["optional"] and row["food_id"]:
                self._line(plan, row)
        for need in needs(worked_out):
            if need.food_id and not need.optional:
                found = self._of(need.food_id)
                if need.sort == MISSING:
                    found.missed_by = found.missed_by or plan
                    found.ask(plan)
                found.unsure |= need.sort == UNSURE
        return worked_out

    def _of(self, food_id):
        return self.foods.setdefault(food_id, _Need())

    def _take(self, plan, place, amount):
        """Take up to this much of a balance. Returns what it gave."""
        held = next((F(row["value"]) for row in self.household.stocked.balances.get(place.food_id, ())
                     if stock_check.balance_key(row) == place), F())
        amount = min(amount, held - self.taken.get(place, F()))
        if amount > 0:
            self.taken[place] = self.taken.get(place, F()) + amount
            self._of(place.food_id).taken_by = plan
        return amount

    def _line(self, plan, row):
        """A range takes its low end, which is all that a cook needs."""
        if not row["needed"]:
            self._of(row["food_id"]).ask(plan)
            return
        wanted = F(row["needed"][0])
        self._of(row["food_id"]).ask(plan, row["unit"], wanted, row["approximate"])
        for source in row["deduction_resources"]:
            covers = F(source["factor"])
            wanted -= self._take(plan, draw_down.BalanceKey(*source["key"]), wanted / covers) * covers

    def _prepared(self, plan, worked_out):
        """What linked uses take from prepared stock."""
        for dish in worked_out["dishes"]:
            for use in dish["uses"]:
                supply = use["supply"]
                if not supply["food"]:
                    continue
                for share in supply["shares"]:
                    place = draw_down.BalanceKey(supply["food"]["id"], *(share[name] for name in ("unit", "state", "basis")))
                    self._of(place.food_id).ask(plan, place.unit, self._take(plan, place, F(share["amount"])))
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
        return [row for row in self.stocked.balances[food_id]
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
                needed.taken.get(stock_check.balance_key(row), 0) == F(row["value"]) for row in foods.held[food_id]):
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


def install(app, authenticate, engine):
    @app.get("/api/shopping-offers")
    def shopping_offers(today: planned_meals.Day, time_zone: Zone, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return read(connection, actor, today, time_zone)

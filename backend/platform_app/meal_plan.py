"""Work out one dinner: every included dish at its scale, against one pool of household stock.

Linked uses of every dish take prepared stock first. Then the dishes' own lines and the
ingredients of each batch compete together for what is left. Reads only: nothing here saves a
choice, reserves stock or starts a grocery list. `groceries.create_for_meal` shops for the result.
"""
from contextlib import contextmanager
from dataclasses import dataclass, field
from fractions import Fraction
import hashlib
import json
import math

from fastapi import HTTPException
from pydantic import Field, model_validator

from platform_app import component_batches, cook_plan, food_redirects, meals, preferences, stock, stock_check, stocked_food, typical_weights
from platform_app.catalog_values import key
from platform_app.ingredient_models import every_requirement
from platform_app.measurement_evidence import choice_conversion, food_scope
from platform_app.persistence import encode
from platform_app.plan_lines import resolve_plan
from platform_app.units import unit_info


class Preview(meals.Plan):
    """A plan as `/meals/review` takes it. A saved meal also names the version it started from."""

    meal_id: meals.Identity | None = None
    version: int | None = Field(default=None, strict=True, ge=1)

    @model_validator(mode="after")
    def coherent(self):
        if (self.meal_id is None) != (self.version is None):
            raise ValueError("Send meal_id and version together")
        identities = [dish.id for dish in self.dishes]
        if None in identities or len(set(identities)) != len(identities):
            raise ValueError("Give every dish its own ID")
        return self


@dataclass(eq=False)
class OpenDish:
    """One included dish while the meal is worked out."""

    asked: meals.Dish
    document: dict
    scale: str
    initial: dict
    explanations: dict
    expansion: component_batches.Expansion | None = None
    # The food on hand that each line relies on, by the dish, batch and requirement of its row. No reply has it.
    relied: dict = field(default_factory=dict)
    # Why each line is in doubt if it is, in the same way. Each is worked out when it is called.
    doubts: dict = field(default_factory=dict)


@dataclass(eq=False)
class _Lines:
    """The planned lines of one dish or one of its batches, and where they come from."""

    dish: OpenDish
    batch: component_batches.Batch | None
    plan: dict
    # A food to stay with, by requirement.
    keeping: dict = field(default_factory=dict)
    rows: list = field(default_factory=list)
    # What each line takes, as shown and where the estimates are off.
    takes: dict = field(default_factory=dict)

    @property
    def scope(self):
        return {"dish_id": self.dish.asked.id, "batch_id": self.batch.view["batch_id"] if self.batch else None}

    @property
    def document(self):
        return self.batch.document if self.batch else self.dish.document

    @property
    def part(self):
        """What the stock check allocates. A line still waiting for its amount asks for nothing yet."""
        waiting = self.batch.pending if self.batch else ()
        lines = [line for line in self.plan["requirements"] if line["id"] not in waiting]
        return stock_check.Part(self.document, {**self.plan, "requirements": lines}, self.scope, keeping=self.keeping)

    @property
    def source(self):
        """What a contribution says about its recipe."""
        origin = self.batch.view if self.batch else self.dish.asked.model_dump()
        return {**self.scope, "paths": self.batch.view["paths"] if self.batch else [],
                "recipe_id": origin["recipe_id"], "revision_id": origin["revision_id"]}


@contextmanager
def _naming(dish_id):
    """Say which dish a refusal is about."""
    try:
        yield
    except HTTPException as exc:
        detail = exc.detail if isinstance(exc.detail, dict) else {"message": exc.detail}
        raise HTTPException(exc.status_code, {**detail, "dish_id": dish_id}) from exc


def preview(connection, actor, payload, keeping=None):
    """The review state of every dish and, once the plan is ready, what the dinner needs.

    Stock picks the food of a line that the cook left open. `keeping` names one it stays with instead, by the
    dish, batch and requirement of its row.
    """
    redirects = food_redirects.saved(connection, actor["household_id"])
    if payload.meal_id is not None:
        saved = meals.stored(connection, actor, payload.meal_id)
        meals.check_version(saved, payload.version)
        if redirects:
            dishes = food_redirects.picks_as_saved(redirects, [dish.data() for dish in payload.dishes], saved["dishes"])
            payload = payload.model_copy(update={"dishes": [meals.Dish.model_validate(dish) for dish in dishes]})
    state = meals.review(connection, actor, payload)
    plan = food_redirects.live_picks(redirects, resolve(connection, actor, payload, keeping or {})) if state["ready"] else None
    return {**state, "plan": plan, "preview_digest": _digest(connection, actor, plan) if plan else None}


def as_it_is(connection, actor, payload):
    """The plan of dishes that nobody reviewed, with its digest. Stock and open questions never refuse it."""
    redirects = food_redirects.saved(connection, actor["household_id"])
    plan = food_redirects.live_picks(redirects, resolve(connection, actor, payload))
    return plan, _digest(connection, actor, plan)


def resolve(connection, actor, payload, keeping=None):
    """Every included dish of a ready plan, resolved together."""
    return work_out(component_batches.Household(connection, actor), _open(connection, actor, payload), keeping)


def work_out(household, dishes, keeping=None):
    """The plan for these dishes. It queries nothing for a household whose `read_all` has run."""
    expansions, shelf = component_batches.expand_together(household, [
        component_batches.Root(dish.asked.recipe_id, dish.document, Fraction(dish.scale), dish.asked.linked_choices(),
                               dish.asked.id) for dish in dishes])
    groups, purchases = [], []
    for dish, expansion in zip(dishes, expansions):
        dish.expansion = expansion
        groups.append(_Lines(dish, None, dish.initial))
        groups += [_Lines(dish, batch, batch.planned) for batch in expansion.batches if batch.planned]
        purchases += [{"dish_id": dish.asked.id, "batch_id": None, **row} for row in expansion.purchases]
    for (dish_id, batch_id, requirement_id), food in (keeping or {}).items():
        for group in groups:
            if group.scope == {"dish_id": dish_id, "batch_id": batch_id}:
                group.keeping[requirement_id] = food
    _check_precision(groups)
    choices, checked, relied, takes, doubts = stock_check.allocate_parts(household.stocked, [group.part for group in groups],
                                                          shelf.reserved() if shelf else {}, purchases)
    for group, foods, group.takes, why in zip(groups, relied, takes, doubts):
        group.dish.relied.update({(*group.scope.values(), requirement_id): food_id for requirement_id, food_id in foods.items()})
        group.dish.doubts.update({(*group.scope.values(), requirement_id): tell for requirement_id, tell in why.items()})
    by_scope = {tuple(group.scope.values()): group for group in groups}
    for row in checked["rows"]:
        by_scope[row["dish_id"], row["batch_id"]].rows.append(row)
    for group, chosen in zip(groups, choices):
        with _naming(group.dish.asked.id):
            group.plan = _with_stock(group, chosen)
    counted = _Counted(household)
    for group in groups:
        counted.add_lines(group)
    for dish in dishes:
        counted.add_bought(dish, purchases)
    warnings = [warning for dish in dishes for warning in _warnings(dish, groups)]
    problem = next((e.result["expansion"]["problem"] for e in expansions if e.result["expansion"]["problem"]), None)
    doubts = [bool(warning.get("optional")) for warning in warnings]
    return {"required": _doubted(checked["required"], problem or False in doubts),
            "optional": _doubted(checked["optional"], True in doubts),
            "search_limited": checked["search_limited"],
            "expansion": {"complete": all(e.result["expansion"]["complete"] for e in expansions), "problem": problem},
            "dishes": [_dish_view(dish, groups) for dish in dishes],
            "rows": checked["rows"], "needs": counted.needs(),
            "suggestions": [{**entry, "contributions": counted.behind(entry, by_scope)}
                            for entry in checked["suggestions"]],
            "prepared_stock": shelf.balances() if shelf else [], "warnings": warnings}


def _open(connection, actor, payload):
    """Each included dish with the lines its cook chose, before stock decides anything."""
    inclusion = preferences.read(connection, actor, "cook.optional")
    redirects = food_redirects.saved(connection, actor["household_id"])
    dishes = []
    for asked in payload.dishes:
        if not asked.included:
            continue
        link = meals.linked(connection, actor, asked)
        assert link, "A ready plan has no missing recipe"
        document = food_redirects.live_document(redirects, json.loads(link["document"]))
        scale = str(meals.effective(payload.multiplier, asked))
        with _naming(asked.id):
            initial, explanations = cook_plan.plan_lines_for(inclusion, document, scale, asked.selections,
                                                             recipe_id=asked.recipe_id)
        dishes.append(OpenDish(asked, document, scale, initial, explanations))
    return dishes


def _check_precision(groups):
    """Refuse a meal whose exact total would be too long to write out."""
    common = 1
    for group in groups:
        for line in group.plan["requirements"]:
            common = math.lcm(common, Fraction(line["scale_factor"]).denominator)
        if common.bit_length() > component_batches.MAX_BITS:
            raise HTTPException(422, {"message": "The amounts of this dish are too precise to add to the meal",
                                      "dish_id": group.dish.asked.id})


def _with_stock(group, chosen):
    """The lines again with the alternatives stock can cover."""
    dish, batch = group.dish, group.batch
    if batch:
        return cook_plan.with_stock(group.plan, chosen, group.rows, {}, batch.plan_again)
    return cook_plan.with_stock(
        group.plan, chosen, group.rows, dish.explanations,
        lambda selections: cook_plan.copied(group.plan) if selections == group.plan["selections"] else
        resolve_plan(dish.document, dish.scale, selections, allow_inherited=True))


def _shown(plan):
    """The planned lines and method of a dish or batch. Stock is told by the meal's own rows."""
    return {name: plan[name] for name in ("requirements", "selections", "steps", "adjustments", "engineering_inputs",
                                         "changed_results", "yield_scale") if name in plan}


def _dish_view(dish, groups):
    own, *_ = (group for group in groups if group.dish is dish)
    planned = {group.batch: group.plan for group in groups if group.dish is dish and group.batch}
    return {"dish_id": dish.asked.id, "recipe_id": dish.asked.recipe_id, "revision_id": dish.asked.revision_id,
            "title": dish.document["title"], "document": dish.document, "scale": dish.scale, **_shown(own.plan),
            "unresolved": own.plan["unresolved"], **dish.expansion.result,
            "batches": [_batch_view(batch, planned.get(batch)) for batch in dish.expansion.batches]}


def _batch_view(batch, plan):
    if not plan:
        return {**batch.view, "document": batch.document}
    # What the cook chose stays as sent, so editing a line does not turn stock's pick into theirs.
    inputs = [{**line, "selection": batch.planned["selections"][line["requirement_id"]]}
              for line in component_batches.batch_inputs(batch, plan)]
    return {**batch.view, "document": batch.document, **_shown(plan), "inputs": inputs}


def _doubted(status, doubt):
    return "uncertain" if doubt and status == "ready" else status


def _warnings(dish, groups):
    """What nobody has settled yet in one dish and its batches."""
    found = []
    for group in groups:
        if group.dish is not dish:
            continue
        read = {line["ingredient_id"] for line in group.plan["requirements"]}
        # A line can be read and counted, apart from a remark such as "crushed".
        found += [{"code": "unread_part" if line["ingredient_id"] in read else "unresolved_line", **group.scope, **line}
                  for line in stock_check.unsettled(group.plan)]
        for line in group.plan["requirements"]:
            about = {**group.scope, "requirement_id": line["id"], "optional": line["optional"]}
            if line["included"] and line["selection"]["substitute"]:
                found.append({"code": "unverified_substitute", **about,
                              "text": f"{line['food']} instead of {line['source_choice']['food']}"})
            if group.batch and line["included"] and line["id"] in group.batch.pending:
                found.append({"code": "pending_scale", **about, "text": line["original"]})
    problems = {batch.view["batch_id"]: batch.view["problem"] for batch in dish.expansion.batches}
    # Stock can cover all that a use needs, while the extra it plans to make cannot be worked out.
    extra = [choice["path"] for choice in dish.expansion.result["component_choices"] if choice.get("extra_amount")]
    found += [{"code": "not_expanded", "dish_id": dish.asked.id, "batch_id": use["batch_id"], "path": use["path"],
               "flags": use["flags"], "problem": problems.get(use["batch_id"])}
              for use in dish.expansion.result["uses"]
              if use["supply"]["unresolved"] != "0" or problems.get(use["batch_id"]) and use["path"] in extra]
    return found


def _convention(document):
    return document.get("convention") or "us_customary"


@dataclass(eq=False)
class _Share:
    """What one line, or one bought portion, adds to the dinner."""

    view: dict
    food_id: str | None  # The food the line asks for.
    food: str
    unit: str | None
    state: str
    basis: str
    usable: bool
    asked_state: str  # As the line says it, which conversions need.
    needed: tuple | None
    allocated: Fraction | None
    # The part that is certainly missing, and all that might be. None when nobody can tell.
    least: Fraction
    most: Fraction | None
    status: str
    estimated: bool
    # The stock row's own identity, which shopping groups by.
    row: dict
    convention: str
    # Whether the line has words that nobody read, so that no weight of its food is right for it.
    unread: bool = False
    # What it takes, as `allocate_parts` says it.
    takes: list | None = None


class _Counted:
    """The dinner's needs, added up by food in canonical units before any household unit is shown."""

    def __init__(self, household):
        self.evidence, self.units, self.foods = household.stocked.evidence, household.counted_in, household.stocked.foods
        self.shares = []

    def add_lines(self, group):
        lines = {line["id"]: line for line in group.plan["requirements"]}
        convention = _convention(group.document)
        unread = {need["id"] for source, need in every_requirement(group.document) if typical_weights.unread(source)}
        for row in group.rows:
            line = lines[row["requirement_id"]]
            if not line["included"]:
                continue
            substitute = line["selection"]["substitute"]
            asked = {"food": substitute} if substitute else line["source_choice"]
            unit, needed, estimated = row["unit"], row["needed"], row["approximate"]
            if needed:
                needed = tuple(Fraction(value) for value in needed)
            else:
                unit, needed, estimated = stock_check.planned_amount(line["choice"], convention, self.evidence,
                                                                     line["selection"]["measurement_context"])
            least, most = _missing(row, needed)
            usable = asked.get("basis") == "usable"
            self._add(_Share(
                {**group.source, "requirement_id": line["id"], "original": line["original"], "optional": line["optional"]},
                asked.get("food_id"), asked["food"],
                unit, stocked_food.state_of(asked, unit, self.foods.get(asked.get("food_id"), {}).get("name", "")),
                stocked_food.basis_in_stock(asked.get("size"), unit), usable, asked.get("state") or "", needed,
                None if row["allocated"] is None else Fraction(row["allocated"]),
                least, most, row["status"], estimated, row, convention, line["id"] in unread, group.takes.get(line["id"])))

    def add_bought(self, dish, purchases):
        """Prepared portions the cook chose to buy, one share per linked use."""
        bought = {row["requirement_id"]: row for row in purchases if row["dish_id"] == dish.asked.id}
        for use in dish.expansion.result["uses"]:
            row = bought.get("component:" + encode(use["path"]))
            if not row:
                continue
            supply = use["supply"]
            amount = Fraction(supply["bought"])
            self._add(_Share(
                {"dish_id": dish.asked.id, "batch_id": None, "paths": [use["path"]], "recipe_id": use["recipe_id"],
                 "revision_id": use["revision_id"], "requirement_id": None, "original": use["label"], "optional": False},
                supply["food"]["id"], supply["food"]["name"], supply["unit"], "", "", False, "", (amount, amount), None,
                amount if row["status"] == "short" else Fraction(), amount, row["status"], row["estimated"], row,
                _convention(dish.document)))

    def _add(self, share):
        share.view = {**share.view, "unit": share.unit, "needed": None if share.needed is None else [str(v) for v in share.needed],
                      "shortfall": None if share.most is None else str(share.most),
                      "shortfall_min": str(share.least), "status": share.status,
                      **{name: True for name in stock_check.ESTIMATES if share.row.get(name)}}
        self.shares.append(share)

    def needs(self):
        groups = {}
        for share in self.shares:
            if share.needed is None and not share.unit:
                continue
            identity = [share.food_id, share.unit, key(share.state), key(share.basis), share.usable]
            if not share.food_id or not share.unit or share.needed is None:
                identity += [share.view[name] for name in ("dish_id", "batch_id", "requirement_id")]
            groups.setdefault(encode(identity), []).append(share)
        return [self._need(shares) for shares in groups.values()]

    def _need(self, shares):
        first = shares[0]
        needed = (None if first.needed is None else
                  tuple(sum((share.needed[end] for share in shares), Fraction()) for end in (0, 1)))
        most = None if any(s.most is None for s in shares) else sum((s.most for s in shares), Fraction())
        least = sum((share.least for share in shares), Fraction())
        taken = [share.allocated for share in shares if share.allocated is not None]
        states = {share.status for share in shares}
        need = {"food_id": first.food_id, "food": self.foods[first.food_id]["name"] if first.food_id in self.foods else first.food, "unit": first.unit,
                "state": first.state, "basis": first.basis, "usable": first.usable,
                "needed": None if needed is None else [str(value) for value in needed],
                "allocated": str(sum(taken, Fraction())) if taken else None,
                "shortfall": None if most is None else str(most), "shortfall_min": str(least),
                "status": "short" if least or states & {"short", "out"} else
                          "sufficient" if states <= {"sufficient", "always"} else
                          "available" if states <= {"sufficient", "always", "available"} else
                          "low" if states <= {"sufficient", "always", "available", "low"} else "unknown",
                "estimated": any(share.estimated for share in shares),
                **({"shortfall_estimated": True} if any(share.row.get(name) for share in shares if share.most
                                                        for name in stock_check.ESTIMATES) else {}),
                # Lines that share stock can take one exact amount together, whatever each of them takes of it.
                **({"allocated_estimated": True} if len({*map(sum, zip(*(share.takes for share in shares if share.takes)))}) > 1 else {})}
        return {**need, "accounting": self._accounting(shares, needed, sum(taken, Fraction()) if taken else None, least, most),
                "contributions": [share.view for share in shares]}

    def _accounting(self, shares, needed, taken, least, most):
        """The same totals in the unit this household counts the food in, when that can be worked out."""
        share = shares[0]
        food = food_scope({"food": share.food, "food_id": share.food_id})
        # Lines that agree on what is done at home are counted as they say it, and others as the plain food.
        alike = len({key(each.asked_state) for each in shares}) == 1
        # A unit that was saved without a state is of a can of sliced olives too.
        states = [share.asked_state] * alike + [share.state, stocked_food.in_stock(share.asked_state, share.unit, usable=share.usable, packed=False)]
        state = next((each for each in states if (food, key(each)) in self.units), share.state)
        unit = self.units.get((food, key(state)))
        # A cup is not one size everywhere, so recipes that disagree on it have no common total in cups.
        sizes = {unit_info(unit, each.convention) for each in shares} if unit else ()
        if needed is None or len(sizes) != 1:
            return None
        evidence = [] if any(each.unread for each in shares) else self.evidence

        def told(low, high):
            amount = {"unit": share.unit, **({"value": str(low)} if low == high else {"min": str(low), "max": str(high)})}
            result = choice_conversion({"food": share.food, "food_id": share.food_id, "state": state,
                                        "basis": "usable" if share.usable else None, "amount": amount},
                                       unit, share.convention, evidence)
            values = stock_check.bounds(result["amount"]) if result["status"] in ("exact", "estimated") else None
            return values, result["status"] == "estimated"

        total, estimated = told(*needed)
        if not total:
            return None

        def one_end(value, end):
            if not value:
                return None if value is None else "0"  # Nothing converts to nothing.
            values, _ = told(value, value)
            return str(values[end]) if values else None

        return {"unit": unit, "needed": [str(value) for value in total], "allocated": one_end(taken, 0),
                "shortfall": one_end(most, 1), "shortfall_min": one_end(least, 0),
                "estimated": estimated or any(each.estimated for each in shares)}

    def behind(self, entry, by_scope):
        """Every line that uses the food of one shopping suggestion, also those stock covers."""
        if "dish_id" in entry:
            scope = {name: entry[name] for name in ("dish_id", "batch_id")}
            if not entry["requirements"]:
                return [{**by_scope[tuple(scope.values())].source, "requirement_id": None, "original": entry["original"],
                         "optional": entry["optional"], "unit": None, "needed": None, "shortfall": None,
                         "shortfall_min": "0", "status": "unknown"}]
            return [share.view for share in self.shares if share.row["requirement_id"] in entry["requirements"]
                    and scope.items() <= share.row.items()]
        wanted = [entry[name] for name in ("food_id", "unit", "state", "basis")]

        def uses(share):
            row = share.row
            if [row["food_id"], row["unit"], row["state"], row["basis"]] == wanted:
                return True
            # Another food covers this line, though it asked for this one.
            return share.most == 0 and [share.food_id, share.unit, share.state, share.basis] == wanted
        return [share.view for share in self.shares if uses(share)]


def _missing(row, needed):
    """How much of a line is certainly missing, and how much might be, or None when nobody can tell."""
    if row["status"] in ("sufficient", "always"):
        return Fraction(), Fraction()
    if row["status"] == "out":
        return (needed[0], needed[1]) if needed else (Fraction(), None)
    if row["shortfall"] is None:
        return Fraction(), None
    return Fraction(row["shortfall_min"]) if row["status"] == "short" else Fraction(), Fraction(row["shortfall"])


# Why one cook's preferences chose something, the unit a total is also told in, and which packages to
# suggest. The rest says how a plan came to its amounts. None of them says what the dinner needs or lacks.
_TOLD = {"food_preference", "optional_preference", "accounting", "suggestions",
         "recipe_scaling", "changed_results", "yield_scale"}


def _facts(value):
    """A plan without `_TOLD`, so the same dinner reads the same for every member and package size."""
    if isinstance(value, dict):
        return {name: _facts(each) for name, each in value.items() if name not in _TOLD}
    return [_facts(each) for each in value] if isinstance(value, (list, tuple)) else value


def _digest(connection, actor, plan):
    """A fingerprint of the resolved dinner and of every balance it could draw on, whoever asks."""
    foods = {option["food_id"] for row in plan["rows"] for option in row["options"]}
    foods |= {use["supply"]["food"]["id"] for dish in plan["dishes"] for use in dish["uses"] if use["supply"]["food"]}
    balances = [[row[name] for name in ("food_id", "unit", "state", "basis", "version", "stale")]
                for row in stock.balances(connection, actor["household_id"]) if row["food_id"] in foods]
    return hashlib.sha256(encode([_facts(plan), balances]).encode()).hexdigest()

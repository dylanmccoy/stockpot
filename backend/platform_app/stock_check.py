"""Resolve plans against one household stock snapshot without changing balances."""
from collections import defaultdict
from dataclasses import dataclass, field, replace
from fractions import Fraction as F
from functools import cached_property, partial
import math
from itertools import permutations, product
import re
from types import SimpleNamespace
from typing import Any, NamedTuple, cast

from fastapi import HTTPException

from platform_app.catalog_values import key
from platform_app.catalog import live_relations
from platform_app.ingredient_models import every_requirement
from platform_app.measurement_evidence import EvidenceByFood, choice_conversion, is_typical, typical_conversion, usable_evidence
from platform_app.persistence import execute
from platform_app.plan_lines import scale_choice
from platform_app.questions import Asked
from platform_app.stocked_food import basis_in_stock, beside_name, CONTAINERS, in_stock, is_packed, state_of
from platform_app.typical_weights import ENOUGH, TOO_LITTLE
from platform_app.units import unit_info
from platform_app import draw_down, food_redirects, preferences, stock, typical_weights

# A named unit stays opaque until a food-specific conversion establishes it.
opaque_unit = stock.opaque_unit


def canonical_unit(raw, convention):
    info = unit_info(raw, convention)
    if info:
        return {"mass": "g", "volume": "ml", "count": "unit"}[info[1]]
    return opaque_unit(raw)


def normalize_units(value) -> Any:
    if isinstance(value, list):
        return [normalize_units(v) for v in value]
    if isinstance(value, dict):
        result = {k: normalize_units(v) for k, v in value.items()}
        if result.get("unit") and opaque_unit(result["unit"]):
            result["unit"] = opaque_unit(result["unit"])
            result.pop("source_unit", None)
        return result
    return value


def in_stock_units(choice):
    """A choice with named units as stock spells them. A bare number counts items."""
    amount = choice["amount"]
    if not amount.get("unit") and not amount.get("sum") and bounds(amount):
        choice = {**choice, "amount": {**amount, "unit": "unit"}}
    return normalize_units(choice)


def bounds(amount):
    if not amount or amount.get("kind", "measured") != "measured":
        return None
    if amount.get("value") is not None:
        return F(amount["value"]), F(amount["value"])
    if amount.get("min") is not None and amount.get("max") is not None:
        return F(amount["min"]), F(amount["max"])
    return None


def package_size(choice, convention, target):
    """Return one outer package's contents in the requested stock unit."""
    part = choice.get("package")
    if not part:
        return None
    count = F(1)
    while part:
        if not part.get("value") or part.get("approximate") or part.get("sum"):
            return None
        count *= F(part["value"])
        if not part.get("package"):
            info = unit_info(part.get("unit"), convention)
            dest = unit_info(target, convention)
            if info and dest and info[1] == dest[1]:
                return count * info[2] / dest[2]
            if opaque_unit(part.get("unit")) == target:
                return count
            return None
        part = part["package"]
    return None


def unread_package(choice, convention):
    """Whether the recipe describes a package whose contents cannot be worked out."""
    if not choice.get("package"):
        return False
    unit = preferred_unit(choice, convention)
    return unit is None or package_size(choice, convention, unit) is None


# What a row says is an estimate: the amount that its line asks for, and the one that it lacks.
ESTIMATES = ("amount_estimated", "shortfall_estimated")


def converted(choice, target, convention, evidence, context="", leaving=None):
    """What a choice asks for in another unit, whether that is an estimate and how it was worked out.

    `leaving` is the row of the food that leaves stock, if that is another one than the line names.
    """
    return _converted(choice, target, convention, evidence, context, leaving=leaving)[:3]


def shown_conversion(line, choice, target, convention, records, basis, context):
    """`choice_conversion` for a page, which also knows what a cup of the food typically weighs. It converts as stock does."""
    asked = typical_weights.asked(line, choice)
    result = choice_conversion(choice, target, convention, _of_plan(asked, convention, records), basis, context)
    if result["status"] != "unavailable" or basis != "consumption":
        return result
    need, estimated, conversion, _ = _converted(asked, target, convention, records, context)
    if not need:
        return result
    low, high = map(str, need)
    amount = {**choice["amount"], "sum": None, "unit": target, "source_unit": None, "approximate": estimated,
              "value": low if low == high else None, "min": None if low == high else low, "max": None if low == high else high}
    return {"status": "estimated" if estimated else "exact", "amount": amount, **conversion}


_NOT_TOLD: tuple = (None, False, {}, "")


def _converted(choice, target, convention, evidence, context="", name="", leaving=None):
    """`converted`, and the state in which stock has that amount.

    The first of these that tells counts: what the recipe states, what the household measured of the food that leaves stock,
    what it measured of the food of the line, and what the food that leaves stock typically weighs. Two that disagree in one
    of them tell nothing, and the next one does not settle it.
    """
    if not target:
        return _NOT_TOLD
    weights = evidence.typical(leaving["id"] if leaving else choice.get("food_id"))
    in_home_state = in_stock(choice.get("state"), target, packed=is_packed(choice, name))
    of_plan = [] if leaving else [record for record in evidence.about(choice) if record.get("context")]
    if found := _measured(choice, target, convention, of_plan, context, name):
        return found
    for records in _everywhere(choice, evidence, leaving):
        for reading in _readings(weights, choice, convention):
            if found := _measured(reading, target, convention, records, context, name):
                need, estimated, conversion, state = found
                return need, estimated, conversion, state if reading is choice else in_home_state
    weight = typical_weights.of_choice(weights, choice)
    if weight and choice.get("basis") in (None, "", "consumption"):
        result = typical_conversion(choice, target, convention, weight, context=context)
        if result["status"] == "estimated":
            return bounds(result["amount"]), True, _worked_out(result), in_home_state
    return _NOT_TOLD


def _readings(weights, choice, convention):
    """`measured_as` of a cup or a weight. A number of pieces is that of the food whatever else a line says."""
    amount = choice.get("amount") or {}
    return typical_weights.measured_as(weights, choice) if amount.get("sum") or unit_info(amount.get("unit"), convention) else [choice]


def _of_plan(choice, convention, evidence):
    """The measurements to ask for a choice as it is written: without those for every recipe if words nobody read may change it."""
    if _readings(None, choice, convention):
        return evidence
    return [record for record in evidence.about(choice) if record.get("context")]


def _everywhere(choice, evidence, leaving):
    """What the household measured for every recipe, as lists to ask one after another: of the food that leaves stock first."""
    if not leaving:
        if records := [record for record in evidence.about(choice) if not record.get("context")]:
            yield records
        return
    own = {name: choice.get(name) for name in ("food", "food_id")} | {"form": choice.get("form_constraint")}
    if records := [{**record, **own} for record in evidence.of_food(leaving["id"]) or ()
                   if not record.get("context") and key(record.get("form") or "") == key(leaving["form"] or "")]:
        yield records
    if records := [record for record in evidence.about(choice) if not record.get("context")]:
        yield records


def _worked_out(result):
    return {name: result[name] for name in ("version", "path", "evidence", "basis", "state") if name in result}


def _measured(choice, target, convention, records, context, name):
    """`_converted` with these measurements, or None if they say nothing of it.

    What was measured with the state as the line says it counts first. Then what is done at home only matters to a volume
    that was measured after it, as in “1 cup chopped onion”. Its weight is a weight of the plain food.
    """
    state, basis = choice.get("state") or "", choice.get("basis") or "consumption"
    usable = basis == "usable"
    # A usable amount is only of what was prepared, so all that was done keeps counting.
    unit, plain, packed, said = preferred_unit(choice, convention), in_stock(state, "g"), is_packed(choice, name), state
    # What a can holds was measured for the plain food, whatever it is cut into.
    measured = state if usable else plain if unit in CONTAINERS else in_stock(state, unit)

    def read(asked, unit):
        return choice_conversion(asked, unit, convention, records, basis=basis, context=context)

    def told(result, *earlier):
        steps = [*earlier, result]
        return bounds(result["amount"]), any(each["status"] == "estimated" for each in steps), {
            **_worked_out(result),
            **({name: [part for each in steps for part in each[name]] for name in ("path", "evidence")} if earlier else {})}

    result = read(choice, target)
    if result["status"] == "unavailable" and measured != state:
        # Without a state, a preparation would say that nobody knows when it is done.
        choice, state = {**choice, "state": measured, "preparation": []}, measured
        result = read(choice, target)
    if result["status"] in ("exact", "estimated"):
        return *told(result), in_stock(said if packed else state, target, usable=usable, packed=packed)
    if result["status"] == "unavailable" and measured != plain and not usable:
        result = read(choice, "g")
        if result["status"] in ("exact", "estimated"):
            weight = result
            same = {name: choice[name] for name in ("food", "food_id", "form_constraint", "unit_kind", "basis") if name in choice}
            result = read({**same, "state": plain, "amount": weight["amount"]}, target)
            if result["status"] in ("exact", "estimated"):
                return *told(result, weight), in_stock(said, "g", packed=packed)
    return _NOT_TOLD if result["status"] == "conflict" else None


def preferred_unit(choice, convention):
    part = choice.get("package") or choice.get("per_item") or choice.get("amount") or {}
    while part.get("package"):
        part = part["package"]
    if part.get("sum"):
        part = part["sum"][0]
    return canonical_unit(part.get("unit"), convention)


def _to_buy(choice, convention, evidence, context, leaving):
    """The unit to ask for a food in when no balance decides it: its own, or grams for a volume of cut food that has a weight."""
    unit, state = preferred_unit(choice, convention), choice.get("state")
    cut = choice.get("basis") != "usable" and unit not in CONTAINERS and in_stock(state, unit) != in_stock(state, "g")
    return "g" if cut and converted(choice, "g", convention, evidence, context, leaving)[0] else unit


def planned_amount(choice, convention, evidence, context=""):
    """How much a scaled choice asks for in its own unit, however the food is tracked.

    Returns the unit, the lowest and highest amount and whether that is an estimate. The amount is
    None without a measurement, and so is the unit unless there is one that cannot be added up.
    """
    amount = choice["amount"]
    if amount.get("kind", "measured") != "measured":
        return None, None, False
    choice = in_stock_units(choice)
    unit = preferred_unit(choice, convention)
    need, estimated, _ = converted(choice, unit, convention, evidence, context)
    if need:
        return unit, need, estimated
    # A unit without a conversion, such as a sprig, still counts by its own name.
    return key(amount.get("unit") or "") or unit, bounds(amount), bool(amount.get("approximate"))


def asked_in(choice, convention, evidence, context, leaving, unit):
    """The most that a scaled choice asks for in this unit, or None when nothing tells that. For `leaving` see `converted`."""
    need, _, _ = converted(in_stock_units(choice), unit, convention, evidence, context, leaving)
    return str(need[1]) if need else None


def snapshot(c, household, redirects):
    """Each food by every ID it has, the foods that satisfy it, and its balances as a cook reads them.

    The ID of a food that was merged into another finds that one. The other two list foods in use only.
    """
    foods = {r["id"]: dict(r) for r in execute(c, """SELECT * FROM foods
        WHERE household_id IS NULL OR household_id=:h""", h=household).mappings()}
    foods.update({retired: foods[food_redirects.resolve(redirects, retired)] for retired in redirects})
    relations = defaultdict(list)
    for row in sorted(live_relations(c, household, redirects), key=lambda row: row["source_id"]):
        if row["kind"] == "satisfies" and row["source_id"] in foods and row["target_id"] in foods:
            relations[row["target_id"]].append(row["source_id"])
    balances = defaultdict(list)
    for row in stock.with_unsaid(c, household, stock.balances(c, household, redirects=redirects), redirects):
        balances[row["food_id"]].append(row)
    return foods, relations, balances


@dataclass(eq=False)
class Stocked:
    """What one household has, and what decides which of it a plan takes. Loaded once, for any number of plans."""

    foods: dict
    relations: dict
    balances: dict
    tracking: preferences.Preferences
    # The foods this cook prefers, the package sizes to shop by and the measurements to convert with.
    favourites: dict
    purchase_sizes: dict
    evidence: EvidenceByFood
    # What was counted of a food before it was tracked by level, until somebody gives a level: `stock.older_counts`.
    older_counts: dict = field(default_factory=dict)
    _modes: dict = field(default_factory=dict)

    def mode(self, food_id):
        """How a food in use is tracked."""
        if food_id not in self._modes:
            self._modes[food_id] = self.tracking.choose(food_id)["value"]
        return self._modes[food_id]

    def balances_of(self, food_id):
        """What there is of one food. Nothing for a food that nobody ever had."""
        return self.balances.get(food_id, [])

    def level_of(self, food_id):
        """What is known of a food tracked by level: a level, "unknown" or "stale", and whether that is an estimate."""
        rows = [row for row in self.balances_of(food_id) if row["unit"] == "presence"]
        level = next((row for row in rows if not row["stale"]), None)
        counts = self.older_counts.get(food_id) or []
        if counts:
            there = [row for row in counts if not row["stale"] and F(row["value"])]
            stale = any(row["stale"] for row in counts)
            return "available" if there else "stale" if stale else "out", any(row["estimated"] for row in there or counts)
        return (level["value"], bool(level["estimated"])) if level else ("stale" if rows else "unknown", False)

    def less(self, taken):
        """The same stock without these amounts, by balance. None may be more than there is."""
        balances = {**self.balances}
        for food_id in {place.food_id for place in taken}:
            balances[food_id] = [{**row, "value": str(F(row["value"]) - taken[balance_key(row)])}
                                 if balance_key(row) in taken else row for row in self.balances_of(food_id)]
        return replace(self, balances=balances)

    @cached_property
    def _sizes(self):
        """The package sizes of each food, by unit, state and basis."""
        found = {}
        for (food_id, *place), size in self.purchase_sizes.items():
            found.setdefault(food_id, {})[tuple(place)] = size
        return found

    def about(self, food_id):
        """All that this stock knows of one food."""
        food = self.foods.get(food_id)
        # A food that was merged away has the row of the one it became, and is tracked as that one.
        mode = self.mode(food_id) if food and food["id"] == food_id else None
        return KnownFood(food, self.relations.get(food_id), self.balances.get(food_id), mode, self.favourites.get(food_id),
                         self._sizes.get(food_id), self.evidence.of_food(food_id), self.evidence.typical(food_id),
                         self.older_counts.get(food_id))

    def asking(self, about, measured_as, redirects):
        """This stock for who judges one recipe. All it knows it asks for, so that nothing it was told goes unnoticed.

        `about` gives a `KnownFood`, and `measured_as` the measurements of something without a food.
        """
        def part(name) -> Any:
            return Asked(lambda food_id: getattr(about(food_id), name))
        return Stocked(
            foods=part("food"), relations=part("satisfied_by"), balances=part("balances"), older_counts=part("older_counts"), favourites=part("favourite"), _modes=part("mode"),
            tracking=cast(Any, SimpleNamespace(redirects=redirects)),
            evidence=EvidenceByFood(part("measured"), Asked(measured_as), cast(Any, SimpleNamespace(of=lambda food_id: about(food_id).typical))),
            purchase_sizes=cast(Any, Asked(lambda place: (about(place[0]).sizes or {}).get(place[1:]))))


class KnownFood(NamedTuple):
    """One food in a `Stocked`: its row, the foods that satisfy it, its balances, its tracking, what this cook prefers to it,
    its package sizes, its measurements, what it typically weighs and what was counted before it was tracked by level."""

    food: dict | None = None
    satisfied_by: list | None = None
    balances: list | None = None
    mode: str | None = None
    favourite: dict | None = None
    sizes: dict | None = None
    measured: list | None = None
    typical: typical_weights.Weights | None = None
    older_counts: list | None = None


def balance_key(row):
    """Which balance a row of stock is."""
    return draw_down.BalanceKey(*(row[name] for name in ("food_id", "unit", "state", "basis")))


def load(c, actor):
    """Everything about the household's stock that a check reads."""
    tracking = stock.tracking_preferences(c, actor["household_id"])
    foods, relations, balances = snapshot(c, actor["household_id"], tracking.redirects)
    stocked = Stocked(foods, relations, balances, tracking, preferences.read(c, actor, "food.choice").known(),
                      preferences.purchase_sizes(c, actor), usable_evidence(c, actor))
    stocked.older_counts = stock.older_counts(c, actor["household_id"], tracking.redirects, [
        food_id for food_id, rows in balances.items() if stocked.mode(food_id) == "presence" and any(row["unit"] != "presence" for row in rows)])
    return stocked


def matches_form(requested, actual):
    return not requested or set(key(requested).split()) <= set(key(actual or "").split())


# What one package holds, and then the kind of package. A cup, pint or fluid ounce needs its region.
PACKAGE = re.compile(r"(\d+(?:\.\d+|/\d+)?)\s*("
                     r"(?i:(?:us|metric|uk|imperial)\s+(?:fl\s+oz|fluid\s+ounces?|cups?|pints?|quarts?|gallons?))"
                     r"|[a-zA-Z]+)(?:\s+([a-zA-Z]+))?")


def balance_measure(row, choice):
    """Return the physical quantity represented by one recorded stock unit."""
    unit, basis = row["unit"], (row["basis"] or "").strip()
    size = key(basis_in_stock(choice.get("size"), unit))
    if size and key(basis) != size:
        return None
    parsed = PACKAGE.fullmatch(basis) if basis else None
    if basis and not parsed and not size:
        return None
    if parsed and unit not in ("g", "ml", "unit"):
        if parsed[3] and opaque_unit(parsed[3]) != unit:
            return None
        try:
            value, physical = stock.canonical(parsed[1], parsed[2])
        except HTTPException:
            return None
        if physical not in ("g", "ml", "unit") or not value:
            return None
        return physical, value
    if unit not in ("g", "ml", "unit") and (choice.get("package") or choice.get("per_item")):
        return None
    return unit, F(1)


def candidates(choice, food_id, stocked, convention, context=""):
    foods = stocked.foods
    if not food_id or food_id not in foods:
        return [{"food_id": None, "food": choice["food"], "status": "unresolved", "estimated": False}]
    food_id = foods[food_id]["id"]
    ids = [food_id]
    # Only direct, approved satisfaction is automatic. Substitutions require a plan choice.
    if not (choice.get("satisfaction") or choice.get("substitution") or choice.get("package")
            or choice.get("per_item") or choice.get("yield")):
        ids += [identity for identity in stocked.relations.get(food_id, [])
                if matches_form(in_stock(choice.get("state"), None), foods[identity]["form"])
                and matches_form(choice.get("form_constraint"), foods[identity]["form"])]
    result = []
    for actual in dict.fromkeys(ids):
        food = foods[actual]
        mode = stocked.mode(actual)
        rows = [r for r in stocked.balances_of(actual) if (r["unit"] == "presence") == (mode == "presence")]
        base = {"food_id": actual, "food": food["name"], "mode": mode, "estimated": False}
        if mode in ("always", "untracked"):
            result.append({**base, "status": "always" if mode == "always" else "unknown"})
            continue
        if mode == "presence":
            level, estimated = stocked.level_of(actual)
            # How much is left is for the cook to see. A recipe only knows that there is some.
            status = "available" if level in stock.ON_HAND else "unknown" if level == "stale" else level
            doubted = {"stale": "needs_count", "unknown": "never_checked"}.get(level, "other_kind" if level != "out" else "cannot_tell")
            if not (matches_form(in_stock(choice.get("state"), None), food["form"])
                    and matches_form(choice.get("form_constraint"), food["form"])):
                status = "unknown"
            result.append({**base, "status": status, "estimated": estimated,
                           "presence": status, "stock_detail": stock_details(rows), "doubted": (doubted,)})
            continue
        usable = choice.get("basis") == "usable"
        if usable and not in_stock(choice.get("state"), None, usable=True):
            result.append({**base, "status": "unknown", "on_hand": _on_hand(rows), "stock_detail": stock_details(rows),
                           "doubted": _doubted((row, "not_converted") for row in rows)})
            continue
        form = key(choice.get("form_constraint") or "")
        def state_matches(row, state):
            recorded, state = (key(each if usable else beside_name(each, row["unit"], food["name"])) for each in (row["state"] or "", state))
            if state and recorded != state and not (not recorded and matches_form(state, food["form"])):
                return False
            # How much of the plain food a usable amount takes is not known.
            if not state and (recorded or usable):
                return False
            return not form or matches_form(form, food["form"])
        def enough(row):
            return any(state_matches(row, state_of(choice, unit, food["name"])) for unit in (None, row["unit"]))
        facts, leaving = stocked.evidence, None if actual == food_id else food
        compatible, apart = [], []
        for row in rows:
            measure = balance_measure(row, choice)
            if row["stale"] or not measure:
                apart.append((row, "other_kind"))
                continue
            physical, multiplier = measure
            need, estimate, conversion, state = _converted(choice, physical, convention, facts, context, food["name"], leaving)
            if not need and physical != row["unit"] and not choice.get("package"):
                physical, multiplier = row["unit"], F(1)
                need, estimate, conversion, state = _converted(choice, physical, convention, facts, context, food["name"], leaving)
            if need and state_matches(row, state):
                compatible.append(_Compared(row, physical, multiplier, need, estimate, conversion, state))
            else:
                apart.append((row, "other_kind" if need or not bounds(choice["amount"]) and not choice["amount"].get("sum") else "not_converted"))
        compatible = _without_guesses(compatible)
        if compatible:
            _, target, _, need, estimate, conversion, state = compatible[0]
        else:
            target = _to_buy(choice, convention, facts, context, leaving)
            need, estimate, conversion, state = _converted(choice, target, convention, facts, context, food["name"], leaving)
        if not need or usable and not state:
            # “To taste” is content with any that fits. An amount that cannot be compared is not.
            some = _on_hand(rows, None if bounds(choice["amount"]) or choice["amount"].get("sum") else enough)
            result.append({**base, "status": "unknown", "on_hand": some, "stock_detail": stock_details(rows), "doubted": _doubted(apart)})
            continue
        resources = []
        accepted = []
        roughly, typical = estimate, is_typical(conversion)
        weighs = _weighs(target, estimate)
        for row, physical, multiplier, row_need, row_estimate, row_conversion, _ in compatible:
            if not row_need[1]:
                continue
            ratio = need[1] / row_need[1]
            if need[0] != row_need[0] * ratio:
                continue
            identity = draw_down.BalanceKey(actual, row["unit"], row["state"], row["basis"])
            resources.append({"key": identity, "capacity": F(row["value"]), "factor": ratio * multiplier, "conversion": row_conversion, "estimated": row_estimate or bool(row["estimated"]), "guessed": bool(row["estimated"]), "weighs": _weighs(physical, row_estimate),
                              # What it gives the line goes by the weight of a cup, unless both do in the same way.
                              "measure_estimated": _weighs(physical, row_estimate) != weighs})
            accepted.append(row)
            typical |= is_typical(row_conversion)
            estimate |= row_estimate or bool(row["estimated"])
        uncertain = any(r["stale"] or (F(r["value"]) > 0 and r not in accepted) for r in rows)
        result.append({**base, "status": "quantity", "resources": resources, "need": need,
            "unit": target, "state": state, "basis": basis_in_stock(choice.get("size"), target),
            "estimated": estimate, "roughly": roughly, "weighs": weighs, "typical": typical, "uncertain_stock": uncertain, "stock_detail": stock_details(rows),
            "doubted": _doubted([*apart, *((each.row, "not_converted") for each in compatible if each.row not in accepted)]) if uncertain else (),
            "package_size": package_size(choice, convention, target)})
    return result


class _Compared(NamedTuple):
    """One balance beside what a choice asks for in its `unit`, of which it holds `multiplier` for each of its own."""

    row: Any
    unit: str
    multiplier: F
    need: tuple[F, F]
    estimated: bool
    conversion: dict
    state: str


def at_least(row):
    """What the line of a stock row takes at least, in its unit: the low end of a range, and less if a typical weight is too high."""
    typical = any(is_typical(source["conversion"]) for source in row["deduction_resources"])
    return F(row["needed"][0]) * (TOO_LITTLE if typical else 1)


def _without_guesses(compatible: list[_Compared]) -> list[_Compared]:
    """The balances to count, without those that only a typical weight compares where others do, so that a line is no estimate for nothing.

    An empty one tells nothing, unless the food is counted in grams, in which it is then asked for.
    """
    told = [each for each in compatible if not is_typical(each.conversion)]
    guessed = [each for each in compatible if is_typical(each.conversion) and (F(each.row["value"]) or not told and each.unit == "g")]
    covered = sum((F(each.row["value"]) * each.multiplier / each.need[1] for each in told if each.need[1]), F(0))
    return told if told and covered >= 1 else [*told, *guessed]


def _on_hand(rows, enough=None):
    """What a counted food's balances say about a need that has no amount in their units: some, none or unclear.

    `enough` tells which balances settle such a need whatever they hold. Without it none does.
    """
    held = [row for row in rows if row["stale"] or F(row["value"]) > 0]
    if enough and any(enough(row) for row in held if not row["stale"]):
        return "some"
    return "unclear" if held else "none"


def _doubted(apart):
    """Why balances that may be there do not count, from each with the reason that it has if it needs no count."""
    return tuple(dict.fromkeys("needs_count" if row["stale"] else why for row, why in apart if row["stale"] or F(row["value"])))


def stock_details(rows):
    return [{k: r[k] for k in ("unit", "state", "basis", "value", "estimated", "stale")} for r in rows]


def evaluate(option, remaining):
    """How one option stands against what is left: its status, how much is short, how much is used and the part that is short.

    A typical weight can be wrong by a scoop. So stock near it is neither enough nor too little, and that part counts its margin.
    """
    status = option["status"]
    if status != "quantity":
        return status, None, F(0), F(0)
    low, high = option["need"]
    least, most = (low * TOO_LITTLE, high * ENOUGH) if option.get("typical") else (low, high)
    available = sum((remaining.get(r["key"], r["capacity"]) * r["factor"]
                     for r in option["resources"]), F(0))
    used = min(available, high)
    short = max(F(0), high - available)
    if available >= most:
        status = "sufficient"
    elif option["uncertain_stock"] or available >= least:
        status = "unknown"
    else:
        status = "short"
    return status, short, used, max(F(0), (most - available) / most if most else F(0))


def consume(option, remaining, order=None):
    nxt = dict(remaining)
    if option["status"] != "quantity":
        return nxt
    needed = option["need"][1]
    resources = option["resources"]
    for index in (order if order is not None else range(len(resources))):
        resource = resources[index]
        identity, factor = resource["key"], resource["factor"]
        available = nxt.get(identity, resource["capacity"])
        used = min(available, needed / factor)
        nxt[identity] = available - used
        needed -= used * factor
    return nxt


def _weighs(unit, estimated):
    """How an amount in this unit goes with the weight of a cup, if it is worked out with one: grams up and a volume down."""
    return (1 if unit == "g" else -1) if estimated else 0


def _off(options):
    """How far the estimates of these lines can be off: the weight of a cup, and what a balance holds that is an estimate itself."""
    weighed = guessed = False
    for option in options:
        resources = option.get("resources") or []
        weighed = weighed or bool(option.get("weighs")) or any(each["weighs"] for each in resources)
        guessed = guessed or any(each["guessed"] for each in resources)
    band, exact = (TOO_LITTLE, ENOUGH), (F(1),)
    return [*product(band if weighed else exact, band if guessed else exact)] if weighed or guessed else []


def draw(option, left, order, weight, held):
    """What a line asks for and takes where its estimates are off by so much, in its unit. It takes that from `left`.

    A line is one part of each balance's own amount for it, so no factor between two units is needed. One that asks for
    nothing has no balances.
    """
    whole, part = option["need"][1] * weight ** option["weighs"], F(1)
    for index in order if option["status"] == "quantity" else ():
        resource = option["resources"][index]
        alone = option["need"][1] / resource["factor"] * weight ** resource["weighs"]
        there = left.get(resource["key"], resource["capacity"] * (held if resource["guessed"] else 1))
        used = min(there, part * alone)
        left[resource["key"]] = there - used
        part -= used / alone
    return whole, whole * (1 - part)


def penalty(status, fraction):
    return (0, F(0)) if status in ("sufficient", "available", "always", "omitted") else (1, fraction if fraction else F(1))


def allocation_order(items, group):
    def constraint(i):
        options = items[i].get("offered") or items[i]["options"]
        return (items[i]["optional"], len(options),
                min((len(o.get("resources", [])) for o in options), default=0), i)
    return sorted(group, key=constraint)


def _splits_matter(options):
    """Whether some way of splitting balances between lines could beat every order of using them whole.

    It cannot when any two lines draw on nested or separate sets of balances at the same rates.
    """
    rates = set()
    for option in options:
        found = sorted((r["key"], r["factor"]) for r in option.get("resources", []))
        rates.add(frozenset((name, factor / found[0][1]) for name, factor in found))
    kinds = [dict(rate) for rate in rates if rate]
    for i, one in enumerate(kinds):
        for other in kinds[i + 1:]:
            common = one.keys() & other.keys()
            if len(common) > 0 and (common != one.keys() and common != other.keys()
                                    or len({one[name] / other[name] for name in common}) > 1):
                return True
    return False


def allocate(items):
    """Search connected competitions for choices and resource assignments, with bounded work."""
    parent = list(range(len(items)))
    def root(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i
    owners, users = {}, defaultdict(set)
    for i, item in enumerate(items):
        for option in item["options"]:
            for resource in option.get("resources", []):
                identity = resource["key"]
                users[identity].add(i)
                if identity in owners:
                    parent[root(i)] = root(owners[identity])
                else:
                    owners[identity] = i
    groups = defaultdict(list)
    for i in range(len(items)):
        groups[root(i)].append(i)
    selected, incomplete = {}, set()
    for group in groups.values():
        ordered = allocation_order(items, group)
        variants, truncated = {}, False
        for i in ordered:
            for rank, option in enumerate(items[i]["options"]):
                resources = option.get("resources", [])
                base = tuple(sorted(range(len(resources)), key=lambda j: len(users[resources[j]["key"]])))
                if len(base) <= 4:
                    orders = list(permutations(base)) if base else [()]
                else:
                    # Explore each early constrained resource first. Report bounded search.
                    orders = [base] + [(j, *(k for k in base if k != j)) for j in base[1:8]]
                    if len(group) > 1:
                        truncated = True
                variants[i, rank] = orders
        def step(option, remaining, order):
            """What an option costs, by its amount and then with the margin of a typical weight, and what it leaves.

            Stock that covers the amount is no miss, or a line near its margin would move to a food that nobody has.
            """
            status, _, _, fraction = evaluate(option, remaining)
            with_margin = penalty(status, fraction)
            if option.get("typical"):
                status, _, _, fraction = evaluate({**option, "typical": False}, remaining)
            return (*penalty(status, fraction), *with_margin), consume(option, remaining, order)
        # Misses and their cost: of the required lines by amount and with the margin, then of the optional ones. The rank is last.
        nothing = (0, F(0)) * 4 + (0,)
        def add(score, i, cost, rank):
            costs = (*(0, F(0)) * 2, *cost) if items[i]["optional"] else (*cost, *(0, F(0)) * 2)
            return *(so_far + more for so_far, more in zip(score, costs)), score[-1] + rank
        remaining, score, greedy = {}, nothing, {}
        for i in ordered:
            possibilities = []
            for rank, option in enumerate(items[i]["options"]):
                order = variants[i, rank][0]
                cost, nxt = step(option, remaining, order)
                possibilities.append((add(score, i, cost, rank), rank, order, nxt))
            score, rank, order, remaining = min(possibilities, key=lambda p: p[0])
            greedy[i] = (rank, order)
        best_score, best, visits, limited = score, greedy, 0, False
        # The order a balance is used in only matters when two lines draw on overlapping ones.
        shared_split = len(group) > 1 and _splits_matter([o for i in group for o in items[i]["options"]])
        competing = shared_split or any(len(items[i]["options"]) > 1 for i in ordered)
        if len(ordered) <= 50 and competing:
            def visit(pos, remaining, score, path):
                nonlocal best_score, best, visits, limited
                visits += 1
                if visits > 20000:
                    limited = True
                    return
                if score >= best_score:
                    return
                if pos == len(ordered):
                    best_score, best = score, dict(path)
                    return
                i = ordered[pos]
                for rank, option in enumerate(items[i]["options"]):
                    seen = set()
                    for order in variants[i, rank]:
                        cost, nxt = step(option, remaining, order)
                        signature = frozenset(nxt.items())
                        if signature in seen:
                            continue
                        seen.add(signature)
                        path[i] = (rank, order)
                        visit(pos + 1, nxt, add(score, i, cost, rank), path)
                        if limited:
                            break
                    if limited:
                        break
                path.pop(i, None)
            visit(0, {}, nothing, {})
        elif len(ordered) > 50 and competing:
            limited = True
        selected.update(best)
        # Permuting whole balances does not exhaust fractional splits across requirements.
        unresolved_split = shared_split and (best_score[2] or best_score[6])
        if limited or truncated or unresolved_split:
            incomplete.update(group)
    return selected, incomplete


def summarize(statuses):
    if any(s == "short" or s == "out" for s in statuses):
        return "short"
    if any(s not in ("sufficient", "available", "always") for s in statuses):
        return "uncertain"
    return "ready"


@dataclass(frozen=True)
class Part:
    """One recipe's planned lines. A meal checks its dishes and batches together, one part each."""

    document: dict
    plan: dict
    # What every row of this part also says, such as its dish and batch.
    scope: dict = field(default_factory=dict)
    # The foods were settled when cooking started. One that no longer fits its line is unresolved, not refused.
    settled: bool = False
    # A food to stay with, by requirement, while its line accepts it. The line keeps its turn at the stock.
    keeping: dict = field(default_factory=dict)


def check(c, actor, document, plan, reserved=None, purchases=()):
    """Allocate stock to one plan's lines. See `allocate_parts`."""
    (choices,), checked = check_parts(c, actor, [Part(document, plan)], reserved, purchases)
    return choices, checked


def unsettled(plan):
    """The unread lines and remarks of a plan, without those of a line the cook left out."""
    used, omitted = set(), set()
    for req in plan["requirements"]:
        (used if req["included"] else omitted).add(req["ingredient_id"])
    return [line for line in plan["unresolved"] if line["ingredient_id"] not in omitted - used]


def _worth_offering(option, requested, wanted):
    """Whether an option can take part. A food that only satisfies the line must have some left.

    Otherwise a shortage moves to it, and the household is told to buy two foods instead of one.
    """
    return (option["status"] != "quantity" or option["food_id"] in (requested, *wanted)
            or any(resource["capacity"] for resource in option["resources"]))


def _might_cover(option):
    """Whether the household may hold this food in a form or amount that nobody can compare."""
    return option["status"] in ("unknown", "unresolved", "low") or bool(option.get("uncertain_stock"))


def _holds_some(option):
    return any(row["value"] != "out" if row["unit"] == "presence" else F(row["value"]) > 0
               for row in option.get("stock_detail", []))


def _left(item, option):
    """Whether any of a counted food is left when its need cannot be counted, over every food the line accepts.

    As in `_at_best`, an author's alternative that nobody can tell leaves doubt, and a food that only satisfies
    one does when some is on hand.
    """
    if option.get("mode") != "quantity" or option.get("need"):
        return None
    found, named = set(), set()
    for each in item["eligible"] or item["options"]:
        doubt = _holds_some(each) or _might_cover(each) and each["choice_id"] not in named
        found.add(each.get("on_hand") or ("unclear" if doubt else "none"))
        named.add(each["choice_id"])
    return next(word for word in ("some", "unclear", "none") if word in found)


def _relied_on(item, option, used):
    """The food on hand that makes this line had, if it is, or None: always there, or a range from 0 with none left.

    A counted food without a number is had when `_left` says "some", which any food the line accepts can cause.
    """
    if used or option["status"] in ("available", "low"):
        return option["food_id"]
    if _left(item, option) != "some":
        return None
    return next(each["food_id"] for each in (option, *item["offered"]) if each.get("on_hand") == "some")


def _in_doubt(item, option, remaining, near):
    """Why nobody can tell whether the household has what a line asks for: a cause and a food for each thing in doubt.

    `option` is the one that the plan shows, `remaining` what other lines left for it and `near` whether its typical weight
    makes it unsure. Only what the plan allows counts. A food that only stands in for another is in doubt when some of it is
    on hand, as most never are recorded.
    """
    found, named = [], set()
    for each in item["eligible"]:
        first, shown = each["choice_id"] not in named, each["food_id"] == option.get("food_id") and each["choice_id"] == option["choice_id"]
        named.add(each["choice_id"])
        left = remaining if shown else {}
        status = evaluate(each, left)[0]
        if status == "unresolved":
            found.append(("no_food", None))
        elif status == "unknown" and (first or _holds_some(each)):
            causes = each.get("doubted") or ()
            if each.get("mode") == "untracked":
                causes = "untracked",
            elif each["status"] == "quantity" and each.get("typical") and _nearly(each, left):
                causes = *causes, "too_close"
            found += [(cause, each["food_id"]) for cause in causes]
        elif shown and near and status == "sufficient":
            found.append(("too_close", each["food_id"]))
    return found or [("cannot_tell", option.get("food_id"))]


def _nearly(option, remaining):
    """Whether what stock has of a typical weight is about as much as that, so that nobody knows whether it is enough."""
    return evaluate({**option, "uncertain_stock": False}, remaining)[0] == "unknown"


def _at_best(item):
    """One line as `allocate` sees it when everything in doubt goes the household's way.

    Every range is at its low end, a food nobody can compare is enough, and the foods that
    satisfy one alternative add up. An author's alternative counts whenever nobody can tell. A food
    that only satisfies it counts when some is on hand, as most of those are never recorded.
    """
    found = {}
    for option in item["eligible"] or item["options"]:
        name = option["choice_id"]
        known = found.get(name)
        if known and not penalty(known["status"], None)[0]:
            continue
        measured = option["status"] == "quantity"
        if _might_cover(option) and (known is None or _holds_some(option)) or measured and not option["need"][0]:
            option = {"status": "available"}
        elif measured:
            low = option["need"][0] * (TOO_LITTLE if option.get("typical") else 1)
            so_far = known if known and known["status"] == "quantity" else {"need": (low, low), "resources": []}
            whole = so_far["need"][0]
            # Each food can state the need in its own unit, so compare them in the first one's.
            held = [{**r, "factor": r["factor"] * whole / low} for r in option["resources"] if r["capacity"]]
            option = {"status": "quantity", "need": so_far["need"], "uncertain_stock": False,
                      "resources": [*so_far["resources"], *held]}
        elif known and penalty(option["status"], None)[0]:
            continue
        found[name] = option
    return {"optional": item["optional"], "options": list(found.values())}


def certainly_missing(items):
    """The part of each line, from 0 to 1, that is missing even in the household's best case.

    This is a question of its own. The plan shown is chosen for the high end of every range, so
    what it lacks says nothing about what another plan could cover.
    """
    best = [_at_best(item) for item in items]
    chosen, limited = allocate(best)
    remaining, missing = {}, [F(0)] * len(items)
    for i in allocation_order(best, range(len(best))):
        rank, order = chosen[i]
        option = best[i]["options"][rank]
        status, _, _, fraction = evaluate(option, remaining)
        remaining = consume(option, remaining, order)
        if i not in limited and status in ("short", "out"):
            missing[i] = fraction or F(1)
    return missing


def _too_close(items, chosen, order, end):
    """The lines that stock covers only if no typical weight is higher than it says. Empty when no line uses one.

    Lines that share stock are judged together, those with an amount of their own first. `end` 0 asks for the low end of each
    range, and 1 for the high one.
    """
    options = {i: items[i]["options"][chosen[i][0]] for i in order}
    if not any(option.get("typical") for option in options.values()):
        return frozenset()
    remaining, close = {}, set()
    for i in sorted(order, key=lambda i: (items[i]["optional"], bool(options[i].get("typical")))):
        option = options[i]
        if option["status"] != "quantity":
            continue
        need = option["need"][end] * (ENOUGH if option.get("typical") else 1)
        option = {**option, "typical": False, "need": (need, need)}
        if evaluate(option, remaining)[0] != "sufficient":
            close.add(i)
        remaining = consume(option, remaining, chosen[i][1])
    return close


def _part_items(stocked, part, reserved):
    """What each line of one part could use, for `allocate`."""
    redirects = stocked.tracking.redirects
    convention = part.document.get("convention") or "us_customary"
    document = food_redirects.live_document(redirects, part.document)
    requirements = {need["id"]: (line, need) for line, need in every_requirement(document)}
    for req in part.plan["requirements"]:
        selected = req["selection"]
        line, need = requirements[req["id"]]
        choices = need["choices"]
        allowed = [ch for ch in choices if ch["id"] == selected["choice_id"]] if selected["explicit"] else choices
        if selected.get("stock_food_id"):
            allowed = [ch for ch in allowed if ch["id"] == selected["choice_id"]]
        preference = None
        if not selected["explicit"] and len(choices) == 1 and not choices[0].get("substitution"):
            preference = stocked.favourites.get(choices[0].get("food_id"))
        pinned = selected.get("stock_food_id") and food_redirects.resolve(redirects, selected["stock_food_id"])
        favourite = preference["value"] if preference else None
        all_options, eligible, options = [], [], []
        for ch in choices:
            scaled = in_stock_units(scale_choice(typical_weights.asked(line, ch), F(req["scale_factor"])))
            if selected.get("substitute") and ch["id"] == selected["choice_id"]:
                scaled = normalize_units({"food": selected["substitute"], "amount": req["amount"]})
            options_for_choice = candidates(scaled, scaled.get("food_id"), stocked, convention,
                                            selected.get("measurement_context", ""))
            unread = unread_package(scaled, convention)
            for option in options_for_choice:
                for resource in option.get("resources", []):
                    resource["capacity"] -= min(resource["capacity"], reserved.get(resource["key"], F(0)))
                option = {**option, "choice_id": ch["id"], "unread_package": unread}
                if not req["included"]:
                    option = {**option, "status": "omitted"}
                all_options.append(option)
                if ch in allowed and (not pinned or option["food_id"] == pinned):
                    eligible.append(option)
                if ch in allowed and _worth_offering(option, scaled.get("food_id"), (pinned, favourite)):
                    options.append(option)
        if favourite:
            options.sort(key=lambda o: o.get("food_id") != favourite)
        if pinned:
            options = [o for o in options if o.get("food_id") == pinned]
            if not options and not part.settled:
                raise HTTPException(422, {"message": "Selected stock food does not satisfy this requirement",
                                          **part.scope})
        # Omitted lines never compete for stock.
        if not options:
            options = [{"choice_id": selected["choice_id"], "food_id": None, "food": req["food"], "status": "unresolved"}]
        offered = options
        kept = [o for o in eligible if o["food_id"] == part.keeping[req["id"]]] if req["id"] in part.keeping else []
        yield {"req": req, "scope": part.scope, "optional": req["optional"], "options": kept or offered, "offered": offered, "kept": bool(kept),
               "eligible": eligible, "all_options": all_options, "preference": preference}


def check_parts(c, actor, parts, reserved=None, purchases=()):
    """Allocate the household's stock as it is now. See `allocate_parts`."""
    choices, checked, *_ = allocate_parts(load(c, actor), parts, reserved, purchases)
    return choices, checked


def allocate_parts(stocked, parts, reserved=None, purchases=()):
    """Allocate one stock snapshot to the lines of every part together. Reads no database.

    `reserved` is what linked uses already take from each balance, and `purchases`
    are the prepared portions the plan buys. Returns each part's chosen alternatives, one check, and the food
    that each line of a part relies on, and what each takes: as shown, and then where the estimates are off. The last says
    for each line why it is in doubt if it is, and works that out when it is called. Those last three
    are in no row, because replies and saved plans keep those.
    """
    choices, relied, doubts, items = [{} for _ in parts], [{} for _ in parts], [{} for _ in parts], []
    for position, part in enumerate(parts):
        items += [{**item, "part": position} for item in _part_items(stocked, part, reserved or {})]
    chosen, limited = allocate(items)
    # Evaluate in the same constrained order used by the search.
    order = allocation_order(items, range(len(items)))
    missing = certainly_missing(items)
    too_close, close_at_least = (_too_close(items, chosen, order, end) for end in (1, 0))
    # `least_left` follows the shown choices with every range at its low end.
    remaining, least_left, rows = {}, {}, {}
    # What is left where the estimates are off. An amount is an estimate if it is another one there.
    off, takes = [(*each, {}) for each in _off(items[i]["options"][chosen[i][0]] for i in order)], [{} for _ in parts]
    # The lines whose estimate has its margin already, so that one is ready when it is `sufficient`.
    settled = set()
    for priority, i in enumerate(order):
        item = items[i]
        req = item["req"]
        rank, resource_order = chosen[i]
        option = item["options"][rank]
        status, short, used, fraction = evaluate(option, remaining)
        option_rows = {}
        for candidate in item["all_options"]:
            candidate_status, _, candidate_used, _ = evaluate(candidate, remaining)
            available = candidate_status in ("sufficient", "available", "low", "always") or bool(candidate_used)
            option_key = (candidate["choice_id"], candidate.get("food_id"))
            entry = {"choice_id": candidate["choice_id"], "food_id": candidate.get("food_id"),
                     "food": candidate["food"], "status": candidate_status, "available": available}
            if option_key not in option_rows or available:
                option_rows[option_key] = entry
        doubts[item["part"]][req["id"]] = partial(_in_doubt, item, option, remaining, i in too_close)
        remaining = consume(option, remaining, resource_order)
        drawn = [draw(option, left, resource_order, weight, held) for weight, held, left in off] if option.get("need") else []
        takes[item["part"]][req["id"]] = [used, *(taken for _, taken in drawn)] if drawn else [used] * (1 + len(off))
        if status == "sufficient" and i in too_close:
            status = "unknown"
        if i in limited and status not in ("sufficient", "available", "always", "omitted"):
            status = "unknown"
        choices[item["part"]][req["id"]] = option["choice_id"]
        relied[item["part"]][req["id"]] = _relied_on(item, option, used)
        need = option.get("need")
        available = used if need else None
        low_short = None
        if need:
            least = need[0] * (TOO_LITTLE if option.get("typical") else 1)
            lowest = {**option, "typical": False, "need": (least, least)}
            low_short = evaluate(lowest, least_left)[1]
            least_left = consume(lowest, least_left, resource_order)
            low_short = min(low_short or F(0), least * missing[i])
            if low_short:  # What is missing for sure is missing from the whole typical weight.
                low_short += need[0] - least
        # Another food may do for a part of the line. Only a kept food stays the answer then.
        if status == "short" and not low_short or status == "out" and missing[i] < 1 and not (item["kept"] and missing[i]):
            status = "unknown"
        if status != "short" and need:
            low_short = F(0)
        row = {**item["scope"], "requirement_id": req["id"], "ingredient_id": req["ingredient_id"], "original": req["original"],
               "choice_id": option["choice_id"], "food_id": option.get("food_id"), "food": option["food"],
               "optional": req["optional"], "included": req["included"], "status": status,
               "unit": option.get("unit"), "state": option.get("state") or "", "basis": option.get("basis") or "", "needed": [str(v) for v in need] if need else None,
               "allocated": str(available) if available is not None else None,
               "shortfall": str(short) if short is not None else None,
               "shortfall_min": str(low_short) if low_short is not None else None,
               # Taking a range from stock needs approval. Only the first is an estimate of the amount itself.
               "approximate": bool(option.get("estimated")),
               "estimated": bool(option.get("estimated") or (need and need[0] != need[1])),
               "stock_detail": option.get("stock_detail", []),
               # How the food is tracked, and for a counted one without `needed` whether any is left.
               "mode": option.get("mode"), "on_hand": _left(item, option),
               "quantity_unverified": status == "available" and
                   (req["amount"].get("kind", "measured") == "measured"),
               "options": list(option_rows.values())}
        if item["preference"]:
            row["food_preference"] = item["preference"]
        row["deduction_priority"] = priority
        row["deduction_resources"] = draw_down.stored_sources(option.get("resources") or [], resource_order)
        if status == "unknown" and i in close_at_least:
            row["close"] = True
        if option.get("roughly"):
            row["amount_estimated"] = True
        if short and any(asked - taken != short for asked, taken in drawn):
            row["shortfall_estimated"] = True
        if option.get("typical"):
            settled.add(i)
        if option.get("package_size"):
            row["package_size"] = str(option["package_size"])
        if option.get("unread_package"):
            row["unread_package"] = True
        rows[i] = row
    ordered_rows = [rows[i] for i in range(len(items))]
    unresolved = [{**line, **part.scope} for part in parts for line in unsettled(part.plan)]
    suggestions = grocery_suggestions([*ordered_rows, *purchases], unresolved, stocked.purchase_sizes)
    def readiness_status(i, row):
        if row.get("quantity_unverified") or (row["approximate"] and row["status"] == "sufficient" and i not in settled):
            return "unknown"
        return row["status"]
    required = [readiness_status(i, r) for i, r in enumerate(ordered_rows) if r["included"] and not r["optional"]]
    optional = [readiness_status(i, r) for i, r in enumerate(ordered_rows) if r["included"] and r["optional"]]
    for line in unresolved:
        (optional if line.get("optional") else required).append("unknown")
    required += ["short"] * len(purchases)
    # The best case can lack another line than the plan shown, and the dinner is short all the same.
    for item, part in zip(items, missing):
        if part and item["req"]["included"]:
            (optional if item["optional"] else required).append("short")
    return choices, {"required": summarize(required), "optional": summarize(optional), "rows": ordered_rows,
                     "suggestions": suggestions, "search_limited": bool(limited)}, relied, takes, doubts


# A status that says something about stock. The others mean nobody has looked, or cannot tell.
_KNOWN = ("sufficient", "short", "out", "low", "available", "always")


def available(row, name):
    """The `name` of each option of a stock row that the household has some of."""
    return list(dict.fromkeys(o[name] for o in row["options"] if o["available"] and o[name]))


def availability_known(row):
    """Whether stock says anything about this row, so having nothing available means something."""
    return any(o["food_id"] and o["status"] in _KNOWN for o in row["options"])


def _own_scope(line):
    """The dish and batch of a line that shopping cannot merge with another dish's."""
    return {name: line[name] for name in ("dish_id", "batch_id") if name in line}


def grocery_suggestions(rows, unresolved, defaults):
    groups = {}
    for row in rows:
        if not row["included"] or row["status"] in ("sufficient", "available", "always", "omitted"):
            continue
        short = F(row["shortfall"]) if row.get("shortfall") is not None else None
        if short == 0:
            continue
        default = defaults.get((row.get("food_id"), row.get("unit"), row.get("state") or "", row.get("basis") or ""))
        size = default["size"] if default else row.get("package_size")
        identity = (row.get("food_id"), row.get("unit"), row.get("state"), row.get("basis"))
        own = {} if row.get("food_id") and row.get("unit") else _own_scope(row)
        if not row.get("food_id") or not row.get("unit"):
            identity = (*identity, row["requirement_id"], *own.values())
        if identity not in groups:
            groups[identity] = {"food_id": row.get("food_id"), "food": row["food"], "unit": row.get("unit"),
                "shortfall": "0" if short is not None else None, "package_size": size,
                "state": row.get("state") or "", "basis": row.get("basis") or "", "default_version": default["version"] if default else 0,
                "optional": True, "required_shortfall": "0", "optional_shortfall": "0", "estimated": row["estimated"],
                "uncertain": row["status"] in ("unknown", "unresolved"), "original": row["original"],
                "requirements": [], **own}
            if default:
                groups[identity].update(package_origin=default["origin"], package_reason=default["reason"])
        group = groups[identity]
        if group["package_size"] != size:
            group["package_size"] = None
            group["package_conflict"] = True
        if row.get("unread_package"):
            group["unread_package"] = True
        optional = row["optional"] or row["status"] == "low"
        group["optional"] &= optional
        if short is not None:
            group["shortfall"] = str(F(group["shortfall"]) + short)
            field = "optional_shortfall" if optional else "required_shortfall"
            group[field] = str(F(group[field]) + short)
        group["estimated"] |= row["estimated"]
        group["uncertain"] |= row["status"] in ("unknown", "unresolved")
        group["requirements"].append(row["requirement_id"])
    for line in unresolved:
        own = _own_scope(line)
        groups[("unresolved", line["ingredient_id"], *own.values())] = {**own, "food_id": None, "food": line["text"], "unit": None,
            "shortfall": None, "package_size": None, "optional": bool(line.get("optional")), "estimated": False,
            "uncertain": True, "original": line["text"], "requirements": []}
    for group in groups.values():
        size = F(group["package_size"]) if group.get("package_size") else None
        amount = F(group["shortfall"]) if group["shortfall"] is not None else None
        count = math.ceil(amount / size) if size and amount else None
        group["packages"] = count
        group["purchase_amount"] = str(size * count) if count else str(amount) if amount is not None else None
    return list(groups.values())
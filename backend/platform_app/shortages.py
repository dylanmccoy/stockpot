"""What a worked-out plan has, lacks or cannot tell, for each thing its recipes need.

Pure: it reads what `meal_plan` and `stock_check` returned and never the database, so one read can sort
every recipe. `sort` judges one row of the stock check. `needs` lists everything a plan asks for.
"""
from dataclasses import dataclass, replace
from fractions import Fraction as F

from platform_app.food_uses import use_line

HAD, LOW, MISSING, UNSURE = "had", "low", "missing", "unsure"


def sort(row):
    """Whether the household has what one included row of the stock check asks for.

    The low end of a range is enough, and so is an estimate. A typical weight needs more than it says, and a row that is
    `close` has less than that. Only a counted or checked food can be missing.
    """
    if row["status"] in ("sufficient", "available", "always"):
        return HAD
    if row.get("close"):
        return UNSURE
    if row["needed"] and row["allocated"] is not None and F(row["allocated"]) >= F(row["needed"][0]):
        return HAD
    if row["status"] == "low":
        return LOW
    if row["status"] in ("short", "out") or row["on_hand"] == "none":
        return MISSING
    return HAD if row["on_hand"] == "some" else UNSURE


@dataclass(frozen=True)
class Need:
    """One ingredient, unread line or linked recipe of a dish, with how it stands."""

    dish_id: str
    sort: str
    optional: bool
    # What a shopping item for it covers, as `shopping` stores it. One for each path that leads to it.
    covers: list
    # What to call it without a catalog food: the recipe's words, or a substitute the cook typed.
    name: str
    food_id: str | None = None
    # What to buy, in the unit stock counts in, or 0 of what is had. Both are None when there is no number.
    amount: F | None = None
    unit: str | None = None
    state: str = ""
    basis: str = ""
    # Whether that amount is an estimate. One that comes from the recipe and an exact balance is none.
    estimated: bool = False
    # Every food that would do for it. Only the one the cook picked, if there is one.
    accepts: frozenset = frozenset()
    # The line it is read from. The line keeps its ID when it is worded or read anew, and its needs do not.
    ingredient_id: str | None = None
    # The dish, batch and requirement of its row in the stock check, if it has one.
    checked_as: tuple | None = None
    # The prepared foods that may be there, so that nobody knows whether it is needed at all. Only for one that is `UNSURE` for that.
    perhaps: tuple = ()


def needs(plan):
    """Every need of a plan from `meal_plan.preview`: its lines first, then what no line could say."""
    dishes = {dish["dish_id"]: dish for dish in plan["dishes"]}
    batches = {(dish["dish_id"], batch["batch_id"]): batch for dish in plan["dishes"] for batch in dish["batches"]}
    asked = {(share["dish_id"], share["batch_id"], share["requirement_id"]): (each, share)
             for each in plan["needs"] for share in each["contributions"]}
    perhaps = {(identity, batch_id): foods for identity, dish in dishes.items() for batch_id, foods in _perhaps_there(dish).items()}

    def line(row):
        need = _line(row, dishes[row["dish_id"]], batches.get((row["dish_id"], row["batch_id"])), asked)
        # Nobody has to make what may be there, so nobody knows whether its ingredients are needed.
        foods = perhaps.get((row["dish_id"], row["batch_id"]))
        return replace(need, sort=UNSURE, perhaps=foods) if need.sort == MISSING and foods else need
    return [*(line(row) for row in plan["rows"] if row["included"]),
            *(_doubt(warning, dishes[warning["dish_id"]], batches.get((warning["dish_id"], warning.get("batch_id"))))
              for warning in plan["warnings"] if warning["code"] in ("unresolved_line", "pending_scale", "not_expanded")),
            *_bought(plan)]


def _perhaps_there(dish):
    """The batches of a dish that may need no making, because all of it may be there as prepared food that nobody can count,
    each with the IDs of those foods.

    Only what still has to be made decides that. A use that counted stock covers does not, and extra has to be made anyway.
    """
    uses = {tuple(use["path"]): use for use in dish["uses"]}
    extra = {tuple(choice["path"]) for choice in dish["component_choices"] if choice.get("extra_amount")}

    # The rest of a cook has no use of what is recorded, and a recorded part did need what is made for it.
    def uncounted(path):
        supply = uses[path]["supply"] if path in uses else None
        return supply is not None and supply["coverage"] == "unknown" and supply["food"] is not None and path not in extra

    def made(batch):
        return [path for path in map(tuple, batch["paths"]) if path in extra or path not in uses or F(uses[path]["supply"]["made"])]


    def foods(batch):
        """The uncounted food on each path to what is made, or nothing if one of them has none."""
        each = [[uses[path[:depth]]["supply"]["food"]["id"] for depth in range(1, len(path) + 1) if uncounted(path[:depth])]
                for path in made(batch)]
        return tuple(dict.fromkeys(food for found in each for food in found)) if all(each) else ()
    return {batch["batch_id"]: found for batch in dish["batches"] if (found := foods(batch))}


def _covers(batch, **what):
    """What an item for something in a dish's own recipe, or in one of its batches, covers."""
    if not batch:
        return [{"path": [], **what}]
    return [{"path": path, "revision_id": batch["revision_id"], **what} for path in batch["paths"]]


def _requirement(source, identity):
    return next(line for line in source["requirements"] if line["id"] == identity)


def _named(source, line, batch, food_id):
    """What an item for this need covers, and its name without a food.

    That is the recipe's own words, unless they name several foods. An item for the whole line also covers the
    line, which keeps its ID when it is worded anew. Its need does not.
    """
    name = substitute = line["selection"]["substitute"]
    apart = {"substitute": substitute} if substitute else {}
    if not substitute:
        alone = sum(each["ingredient_id"] == line["ingredient_id"] for each in source["requirements"]) == 1
        name = line["original"] if alone else line["source_choice"]["food"]
        if not food_id:
            apart = {"words": name, **({"ingredient_id": line["ingredient_id"]} if alone else {})}
    return _covers(batch, requirement_id=line["id"], **apart), name


def _line(row, dish, batch, asked):
    source = batch or dish
    line = _requirement(source, row["requirement_id"])
    selection, status = line["selection"], sort(row)
    amount, unit, state, basis = row["shortfall"], row["unit"], row["state"], row["basis"]
    if not row["needed"]:
        amount = unit = None
        whole, share = asked.get((row["dish_id"], row["batch_id"], line["id"]), (None, None))
        if share and share["needed"] and row["mode"] != "presence":
            amount, unit, state, basis = share["needed"][1], share["unit"], whole["state"], whole["basis"]
    amount, unit = _counted(amount, unit)
    if status == UNSURE and row.get("close") and not amount:
        amount = None  # Nobody knows whether any is missing. The unit stays, for an item that also has a number.
    return Need(row["dish_id"], status, row["optional"], *_named(source, line, batch, row["food_id"]), row["food_id"],
                amount, unit, state, basis, _estimated(row), _accepted(row, selection), line["ingredient_id"],
                (row["dish_id"], row["batch_id"], row["requirement_id"]))


def _estimated(row):
    """Whether what is short of a row is an estimate: the amount it asks for, what stock has of it, or what other lines leave."""
    return bool(row.get("amount_estimated") or row.get("shortfall_estimated"))


def _counted(amount, unit):
    """An amount with its unit, or neither."""
    return (None, None) if amount is None else (F(amount), unit)


def _accepted(row, selection):
    if selection.get("stock_food_id"):
        return frozenset([row["food_id"]])
    return frozenset(option["food_id"] for option in row["options"] if option["food_id"]
                     and (not selection["explicit"] or option["choice_id"] == selection["choice_id"]))


def _doubt(warning, dish, batch):
    """What the stock check was never asked: an unread line, an amount that waits for the cook, or a whole linked recipe."""
    if warning["code"] == "unresolved_line":
        return Need(dish["dish_id"], UNSURE, bool(warning["optional"]), name=warning["text"],
                    covers=_covers(batch, ingredient_id=warning["ingredient_id"], words=warning["text"]), ingredient_id=warning["ingredient_id"])
    if warning["code"] == "pending_scale":
        line = _requirement(batch, warning["requirement_id"])
        food = line["choice"].get("food_id")
        return Need(dish["dish_id"], UNSURE, bool(warning["optional"]), *_named(batch, line, batch, food), food,
                    accepts=frozenset([food] if food else []), ingredient_id=line["ingredient_id"])
    use = next(each for each in dish["uses"] if each["path"] == warning["path"])
    amount = use["supply"]["unresolved"]
    return _made(dish, use, UNSURE, amount if F(amount) else None)


def _bought(plan):
    """The prepared portions that the cook chose to buy."""
    # Shopping has a unit for a portion only if stock can count it.
    uncounted = {(entry["dish_id"], identity) for entry in plan["suggestions"] if not entry["unit"] for identity in entry["requirements"]}
    for dish in plan["dishes"]:
        for use in dish["uses"]:
            if F(use["supply"]["bought"]):
                counted = (dish["dish_id"], "component:" + use_line(use["path"])) not in uncounted
                need = _made(dish, use, MISSING, use["supply"]["bought"] if counted else None)
                yield replace(need, sort=UNSURE, perhaps=(need.food_id,)) if use["supply"]["coverage"] == "unknown" else need


def _made(dish, use, status, amount):
    """What a linked recipe makes, as one thing to get."""
    food = use["supply"]["food"]
    what = {name: use[name] for name in ("revision_id", "output_id") if use[name]}
    return Need(dish["dish_id"], status, False, [{"path": use["path"], **what, **({} if food else {"words": use["label"]})}],
                use["label"], food and food["id"], *_counted(amount, use["supply"]["unit"]), accepts=frozenset([food["id"]] if food else []))

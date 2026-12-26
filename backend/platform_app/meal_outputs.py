"""What a cooked batch made, where it went, and the part of it that is kept as stock.

A batch's output is split into what was used now, kept and thrown away, as exact fractions that add up.
Only a food the cook picks gets a credit. A note never does. What was used now went to the dishes, so
neither a dish nor its record deducts it.
"""
from datetime import datetime, timezone
from fractions import Fraction
from typing import Literal

from fastapi import HTTPException
from pydantic import Field, model_validator

from platform_app import catalog, food_redirects, meals, stock, stock_check, stock_settings
from platform_app.catalog_values import key
from platform_app.contracts import StrictModel
from platform_app.draw_down import quantity
from platform_app.observations import Observation, record
from platform_app.persistence import encode, execute
from platform_app.refusals import refuse
from platform_app.stale import stale_edit
from platform_app.units import unit_info

AMOUNTS = ("actual_amount", "used_amount", "retained_amount", "discarded_amount")


class NewFood(StrictModel):
    """A food made for these leftovers. The cook says that it is counted, or it could hold none."""

    name: meals.Name
    mode: Literal["quantity"]


class Credit(StrictModel):
    food_id: meals.Identity | None = None
    new_food: NewFood | None = None

    @model_validator(mode="after")
    def one_food(self):
        if (self.food_id is None) == (self.new_food is None):
            raise ValueError("Pick a food to keep this as, or name a new one")
        return self


class Output(StrictModel):
    """How the cook split what one batch made, in the unit of its recipe's output."""

    scope_id: meals.Identity
    actual_amount: str = Field(max_length=200)
    used_amount: str = Field(max_length=200)
    retained_amount: str = Field(max_length=200)
    discarded_amount: str = Field(max_length=200)
    credit: Credit | None = None


def planned(connection, actor, batch):
    """What a batch was planned to make, and the foods its leftovers could be kept as."""
    unit = _stock_unit(batch)
    linked = next((output.get("food_id") for output in batch["document"].get("outputs", [])
                   if output["id"] == batch["output_id"]), None)
    kept = [entry["food_id"] for entry in batch["retained"]]
    return {"unit": batch["unit"], "stock_unit": unit, "planned_amount": batch["total"], "needed_amount": batch["needed"],
            "foods": _foods(connection, actor, unit, linked, kept)}


def _stock_unit(batch):
    """The unit stock counts this output in, or None when it cannot."""
    return stock_check.canonical_unit(batch["unit"], batch["document"].get("convention") or "us_customary")


def _foods(connection, actor, unit, linked, kept):
    """The output's own food, then the ones the plan would keep it as, then every other one that could take it.

    Foods the household made or has counted come first. A food left out cannot take the credit now.
    """
    household = actor["household_id"]
    tracking = stock.tracking_preferences(connection, household)
    # The cook session froze these, so one can stand for another food by now.
    linked = linked and food_redirects.resolve(tracking.redirects, linked)
    kept = [food_redirects.resolve(tracking.redirects, food) for food in kept]
    named = list(dict.fromkeys(filter(None, [linked, *kept])))
    held = {}
    for balance in stock.balances(connection, household, redirects=tracking.redirects):
        held.setdefault(balance["food_id"], []).append(balance)
    everything = execute(connection, "SELECT id, household_id, name FROM foods WHERE household_id=:h OR household_id IS NULL",
                         h=household).mappings().all()
    others = [food["id"] for food in sorted(everything, key=lambda food: (
        food["household_id"] is None and food["id"] not in held, food["name"], food["id"]))
        if food["id"] not in tracking.redirects]
    found = []
    for food_id in dict.fromkeys([*named, *others]):
        mode = stock.setting(connection, household, food_id, tracking)[0]
        balances = held.get(food_id, [])
        if food_id not in named and (mode != "quantity" or not unit or _other_unit(balances, unit)):
            continue
        food = catalog.visible(connection, "foods", food_id, household)
        found.append({"id": food_id, "name": food["name"], "mode": mode, "needs_count": _uncounted(balances, unit),
                      "linked": food_id == linked, "planned": food_id in kept, "counted_in": _units(balances)})
    return found


def _units(balances):
    """Every unit a food is counted in. A jar of 500 g is counted in jars and in grams."""
    counted = [balance for balance in balances if balance["unit"] != "presence"]
    sizes = [stock_check.balance_measure(balance, {}) for balance in counted]
    return sorted({balance["unit"] for balance in counted} | {size[0] for size in sizes if size})


def _other_unit(balances, unit):
    units = _units(balances)
    return bool(units) and unit not in units


def _loose(balances, unit):
    return next((balance for balance in balances if balance["unit"] == unit and not balance["state"]
                 and not balance["basis"]), None)


def _uncounted(balances, unit):
    """Whether the food waits for a count, so that nothing can be added to it yet."""
    loose = _loose(balances, unit)
    return bool(loose["stale"]) if loose else any(balance["stale"] for balance in balances)


def check(outputs, reviewed, batches):
    """The splits by batch, or a refusal of one that does not fit the review or does not add up.

    `reviewed` holds the outputs of the review by scope, with None for a dish.
    """
    found = {output.scope_id: output for output in outputs}
    if len(found) != len(outputs) or any(not reviewed.get(scope) for scope in found):
        raise HTTPException(422, "Split the output of each batch in this cook review once")
    for scope, output in found.items():
        shown = [Fraction(reviewed[scope][name]) for name in ("planned_amount", "needed_amount") if reviewed[scope][name]]
        made, used, discarded = (quantity(getattr(output, name), *shown) for name in ("actual_amount", "used_amount", "discarded_amount"))
        left = made - used - discarded  # The screen fills this in as kept.
        if quantity(output.retained_amount, left) != left:
            raise HTTPException(422, "What was used, kept and thrown away must add up to what was made")
        if output.credit:
            if not Fraction(output.retained_amount):
                raise HTTPException(422, "Nothing was kept of this batch, so nothing can be added to stock")
            _credited(output, batches[scope])
    return found


def _credited(output, batch):
    """What was kept, in the unit stock counts it in."""
    unit, convention = _stock_unit(batch), batch["document"].get("convention") or "us_customary"
    if not unit:
        raise HTTPException(422, f"Stock cannot count “{batch['unit']}”. Record this batch without adding it to stock.")
    info = unit_info(batch["unit"], convention)
    amount = Fraction(output.retained_amount) * (info[2] if info else 1)
    if amount > 10**12:  # What was kept can be typed, so its size is limited after the conversion too.
        raise HTTPException(422, stock.UNBOUNDED)
    return amount, unit


def check_foods(connection, actor, outputs, batches):
    """Refuse a food that cannot take its credit, before anything is deducted."""
    units = {}
    for scope, output in outputs.items():
        if not output.credit:
            continue
        unit = _credited(output, batches[scope])[1]
        if output.credit.food_id:
            _target(connection, actor, output.credit.food_id, unit)
            continue
        name = output.credit.new_food.name
        first = units.setdefault(key(name), unit)
        if first != unit:
            # It has no ID yet, so the refusal names it.
            raise refuse(422, "other_unit", f"{name} cannot be counted in both {first} and {unit}. "
                         "Keep each batch as its own food.", name=name)


def _target(connection, actor, food_id, unit):
    """The food as it is now and its loose balance in this unit, if it has one."""
    catalog.visible(connection, "foods", food_id, actor["household_id"])
    food_id = food_redirects.resolve(food_redirects.saved(connection, actor["household_id"]), food_id)
    food = catalog.visible(connection, "foods", food_id, actor["household_id"])

    def refused(why):
        return stale_edit("stock_changed", f"{food['name']} {why}.", food_id=food_id)
    if stock.setting(connection, actor["household_id"], food_id)[0] != "quantity":
        raise refused("is not tracked by quantity, so nothing can be added to it")
    balances = stock.balances(connection, actor["household_id"], food_id)
    if _other_unit(balances, unit):
        raise refuse(422, "other_unit", f"{food['name']} is counted in {', '.join(_units(balances))}, not in {unit}.",
                     food_id=food_id)
    if _uncounted(balances, unit):
        raise refused("waits for a count. Count it on the Stock screen first")
    return food, _loose(balances, unit)


def keep(connection, actor, outputs, batches, *, operation_id, reason):
    """Add what was kept to stock, and return each batch's split as its record keeps it.

    Call it after every deduction. Each credit reads the balance as it is by then, because a line or
    another batch of the same record may have changed it.
    """
    made, created = {}, {}
    for scope, output in outputs.items():
        batch, credit = batches[scope], None
        if output.credit:
            credit = _add(connection, actor, output, batch, created, operation_id, reason)
        made[scope] = {"unit": batch["unit"], "planned_amount": batch["total"], "needed_amount": batch["needed"],
                       **{name: str(Fraction(getattr(output, name))) for name in AMOUNTS}, "credit": credit}
    return made


def _add(connection, actor, output, batch, created, operation_id, reason):
    amount, unit = _credited(output, batch)
    food_id, name = output.credit.food_id, output.credit.new_food and output.credit.new_food.name
    if name:
        # Two batches of one record can be kept as the same new food.
        food_id = created.get(key(name)) or _create(connection, actor, name, operation_id)
        created[key(name)] = food_id
    food, balance = _target(connection, actor, food_id, unit)
    # With no form and no package, or a later linked use could not draw on it.
    change = stock.write(connection, actor, stock.Change(
        operation_id=operation_id, food_id=food["id"], action="add", version=balance["version"] if balance else 0,
        unit=unit, reason=reason), amount)[0]
    return {"food_id": food["id"], "food": food["name"], "new_food": bool(name), "unit": unit, "amount": str(amount),
            "before": balance["value"] if balance else "0", "after": change["value"], "stock_change_id": change["id"]}


def _create(connection, actor, name, operation_id):
    """Make a food and have it counted, with the same history as doing both by hand."""
    food_id = catalog.create_food(connection, actor, catalog.FoodCreate(operation_id=operation_id, name=name))["id"]
    asked = stock_settings.Preview(scope="food", target=food_id, mode="quantity")
    digest = str(stock_settings.preview(connection, actor["household_id"], asked)["preview_digest"])
    setting = stock_settings.apply(connection, actor, stock_settings.SettingChange(
        operation_id=operation_id, preview_digest=digest, **asked.model_dump()))
    for action, result, alternatives in (("catalog.food.drafted", "approved", None),
                                         ("stock.setting", encode(setting), setting["alternatives"])):
        record(connection, operation_id, f"{action}:{food_id}", Observation(
            actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc), action=action,
            source=food_id, revision=None, result=result, alternatives=alternatives, choice="deliberate"))
    return food_id

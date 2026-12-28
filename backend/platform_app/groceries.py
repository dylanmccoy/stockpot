"""Editable grocery lists and household purchase-size defaults.

A list belongs to one recipe's plan, private to the cook who made it, or to a meal, shared by the household.

Drafts retain the checked need separately from the proposed purchase. They do not
credit stock except through checked purchases, which credit stock once and leave the rest outstanding.
"""
from datetime import datetime, timezone
from fractions import Fraction as F
from functools import partial
import json
import math
import re
from typing import Annotated, Literal, TypedDict

from fastapi import Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from platform_app import cook_plan, food_redirects, grocery_meals, meal_plan, operations, preferences, stock, stocked_food
from platform_app.catalog import visible
from platform_app.database import one, read_transaction
from platform_app.food_uses import EDITABLE, Pick, Use, reading
from platform_app.observations import Observation, record
from platform_app.persistence import encode, execute, uid
from platform_app.preference_subjects import parse_subject
from platform_app.stale import stale_edit


NEEDS_COUNT = "Count this stock before receiving it"
TRACKING_CHANGED = "Tracking changed; reload the grocery list"


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Operation(Model):
    operation_id: str = Field(min_length=1, max_length=128)


class Create(Operation):
    version: int = Field(ge=1)


class CreateForMeal(meal_plan.Preview):
    """The plan whose totals were shown, with their digest. A blank name is none."""

    operation_id: str = Field(min_length=1, max_length=128)
    preview_digest: str = Field(min_length=1, max_length=128)
    name: Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)] | None = None


class LineEdit(Model):
    id: str = Field(min_length=1, max_length=128)
    selected: bool
    package_size: str | None = Field(max_length=60)
    packages: int | None = Field(ge=1, le=1000000)
    purchase_amount: str | None = Field(max_length=200)
    unit: str | None = Field(max_length=80)
    remember_size: bool = False
    default_version: int | None = Field(default=None, ge=0)


class Edit(Operation):
    version: int = Field(ge=1)
    lines: list[LineEdit] = Field(max_length=15000)


class Delete(Operation):
    version: int = Field(ge=1)


class ReceiveLine(Model):
    id: str = Field(min_length=1, max_length=128)
    packages: int | None = Field(default=None, ge=1, le=1000000)
    amount: str | None = Field(default=None, max_length=200)
    # What the cook's copy of the list said about this food. Left out, it is not checked.
    default_version: int | None = Field(default=None, ge=0)
    tracking: str | None = Field(default=None, max_length=20)


class Receive(Operation):
    version: int = Field(ge=1)
    lines: list[ReceiveLine] = Field(min_length=1, max_length=15000)


class Default(Operation):
    food_id: str = Field(min_length=1, max_length=128)
    unit: str = Field(min_length=1, max_length=80)
    state: str = Field(default="", max_length=100)
    basis: str = Field(default="", max_length=100)
    size: str = Field(min_length=1, max_length=60)
    version: int = Field(ge=0)


def positive(value, *shown, factor=F(1)):
    """An amount above zero that someone typed, times `factor`, or one of the exact amounts `shown`, sent back."""
    if not value or not re.fullmatch(r"\d+(?:\.\d+|/\d+)?", value):
        raise HTTPException(422, "Enter a positive bounded quantity")
    try:
        n = F(value)
    except (ValueError, ZeroDivisionError) as exc:
        raise HTTPException(422, "Enter a positive bounded quantity") from exc
    amount = n * factor
    if n <= 0 or amount not in [F(each) for each in shown if each] and (max(n, amount) > 10**12 or n.denominator > 10**12):
        raise HTTPException(422, "Enter a positive bounded quantity")
    return amount


def named_in(reply):
    """The list and every recipe it names, whose removal must erase the saved reply."""
    recipes = [recipe["recipe_id"] for recipe in reply["meal"]["recipes"]] if reply["meal"] else [reply["recipe_id"]]
    return [reply["id"], *dict.fromkeys(recipes)]


def write(engine, actor, payload, action, change, *, about=named_in, **target):
    return operations.run(engine, actor, payload.operation_id, "grocery." + action,
                          operations.sent(payload, **target), change, about=about)


def read(c, actor, identity):
    row = one(c, """SELECT * FROM grocery_lists WHERE id=:id AND household_id=:h
        AND (actor_id=:a OR grocery_meal_id IS NOT NULL)""",
              id=identity, h=actor["household_id"], a=actor["id"])
    if not row:
        raise HTTPException(404, "Grocery list not found")
    lines = json.loads(row["data"])
    current_defaults = defaults(c, actor["household_id"])
    tracking = stock.tracking_preferences(c, actor["household_id"])
    for line in lines:
        # A list keeps what it was made with, and an earlier version also kept what is done at home, or a size.
        if line.get("state") or line.get("basis"):
            _, line["state"], line["basis"] = stocked_food.place(line.get("unit"), line.get("state"), line.get("basis"))
        if line.get("food_id") in tracking.redirects:
            line["food_id"] = food_redirects.resolve(tracking.redirects, line["food_id"])
            line["food"] = visible(c, "foods", line["food_id"], actor["household_id"])["name"]
        if line.get("state"):
            line["state"] = stocked_food.beside_name(line["state"], line.get("unit"), line["food"])
        default = current_defaults.get((line.get("food_id"), line.get("unit"), line.get("state") or "", line.get("basis") or ""))
        line["default_version"] = default["version"] if default else 0
        line["remembered_size"] = default["size"] if default else None
        line["available_defaults"] = [
            {"unit": unit, "size": entry["size"], "version": entry["version"]}
            for (food, unit, state, basis), entry in current_defaults.items()
            if food == line.get("food_id") and state == (line.get("state") or "")
            and basis == (line.get("basis") or "")]
        derive_received_state(line)
        line["tracking"] = stock.setting(c, actor["household_id"], line["food_id"], tracking)[0] if line.get("food_id") else None
    return {"id": row["id"], "recipe_id": row["recipe_id"], "revision_id": row["revision_id"],
            "plan_version": row["plan_version"], "version": row["version"], "created_at": row["created_at"],
            "meal": grocery_meals.view(c, row["grocery_meal_id"]) if row["grocery_meal_id"] else None,
            "lines": lines}


def defaults(c, household):
    """The saved package size that counts for each food that is not retired, by food, unit, state and basis."""
    sizes = preferences.read(c, {"household_id": household}, "purchase.size")
    found = {}
    for subject, food, unit, state, basis in stocked_food.plain_last(
            [(subject, *parse_subject(subject, "purchase", 4)) for subject in sizes.saved], lambda each: each[2:]):
        place = stocked_food.place(unit, state, basis)
        found[food, *place] = {"household_id": household, "food_id": food, **place._asdict(),
                               "size": sizes.saved_value(subject), "version": sizes.saved_version(subject)}
    return found


def stored_defaults(c, household) -> dict[tuple[str, str, str, str], dict]:
    """Every package size as it was saved, also of a retired food."""
    return {(r["food_id"], r["unit"], r["state"], r["basis"]): dict(r) for r in execute(c,
        "SELECT * FROM purchase_defaults WHERE household_id=:h", h=household).mappings()}


def save_default(c, actor, food_id: str, unit, state, basis, size, version, operation, shown=None):
    """Remember a package size that someone typed, or the exact one they were `shown`."""
    visible(c, "foods", food_id, actor["household_id"])
    food_id = food_redirects.resolve(food_redirects.saved(c, actor["household_id"]), food_id)
    # Store a canonical unit and amount, just like stock.
    factor, normalized = stock.canonical("1", unit)
    amount = positive(size, shown, factor=factor)
    if amount > 10**12:  # A line can still show a size from before this limit.
        raise HTTPException(422, "Enter a positive bounded quantity")
    _, state, basis = stocked_food.place(normalized, state, basis)
    key = dict(h=actor["household_id"], f=food_id, u=normalized, s=state, b=basis)
    row = defaults(c, actor["household_id"]).get((food_id, normalized, state, basis))
    current = row["version"] if row else 0
    if current != version:
        raise stale_edit("package_size_changed", "Purchase size changed. Reload before saving.", version=current)
    if row and F(row["size"]) == amount:
        return {"food_id": food_id, "unit": normalized, "state": state, "basis": basis, "size": str(amount), "version": current}
    execute(c, """INSERT INTO purchase_defaults(household_id,food_id,unit,state,basis,size,version)
        VALUES (:h,:f,:u,:s,:b,:size,:version) ON CONFLICT(household_id,food_id,unit,state,basis)
        DO UPDATE SET size=excluded.size,version=version+1""", **key, size=str(amount), version=current + 1)
    saved = defaults(c, actor["household_id"])[food_id, normalized, state, basis]
    result = {"food_id": food_id, "unit": normalized, "state": state, "basis": basis, "size": str(amount), "version": saved["version"]}
    record(c, "grocery:" + operation, "purchase.size." + food_id + "." + normalized + "." + state + "." + basis,
           Observation(actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
                       action="purchase.size", source=food_id, revision=None, result=encode(result),
                       choice="deliberate"))
    return result


# What a route replies. It only documents, as in measurement_evidence.py.
class PackageSize(TypedDict):
    food_id: str
    unit: Annotated[str, Field(description="As stock counts it: g, ml, unit, or the name of a package, such as can.")]
    state: str
    basis: str
    size: str
    version: int


def create(engine, actor, recipe_id, payload):
    def change(c):
        plan = cook_plan.open_plan(c, actor, recipe_id, before="creating a grocery list", version=payload.version)
        existing = one(c, """SELECT id FROM grocery_lists WHERE actor_id=:a AND recipe_id=:r
            AND plan_version=:v""", a=actor["id"], r=recipe_id, v=payload.version)
        if existing:
            return read(c, actor, existing["id"])
        return _start(c, actor, plan.show()["stock_check"]["suggestions"],
                      recipe=recipe_id, revision=plan.revision_id, plan=payload.version)

    return write(engine, actor, payload, "create", change, recipe_id=recipe_id)


def _start(c, actor, suggestions, *, recipe=None, revision=None, plan=None, meal=None):
    """A new list of `suggestions` for one owner: a recipe's saved plan or a frozen dinner."""
    identity = uid()
    lines = [{**s, "id": uid(), "selected": False} for s in suggestions]
    execute(c, """INSERT INTO grocery_lists(id,household_id,actor_id,recipe_id,revision_id,plan_version,grocery_meal_id,
            version,created_at,data) VALUES (:id,:h,:a,:recipe,:revision,:plan,:meal,1,:time,:data)""",
        id=identity, h=actor["household_id"], a=actor["id"], recipe=recipe, revision=revision, plan=plan, meal=meal,
        time=datetime.now(timezone.utc).isoformat(), data=encode(lines))
    return read(c, actor, identity)


def create_for_meal(engine, actor, payload):
    """Shop for the totals the cook was shown, or open the list the household already made from them."""
    def change(c):
        shown = meal_plan.preview(c, actor, payload)
        # A meal that is no longer ready has no digest, so it is refused here too.
        if shown["preview_digest"] != payload.preview_digest:
            raise stale_edit("preview_changed", "This meal's totals changed. Check the new totals first.")
        existing = grocery_meals.list_for(c, actor["household_id"], payload.preview_digest)
        if existing:
            return read(c, actor, existing)
        return _start(c, actor, shown["plan"]["suggestions"], meal=grocery_meals.freeze(c, actor, payload, shown))

    return write(engine, actor, payload, "create_for_meal", change)


def update(engine, actor, identity, payload):
    def change(c):
        draft = read(c, actor, identity)
        if draft["version"] != payload.version:
            raise stale_edit("grocery_list_changed", "Grocery list changed. Reload before editing.", version=draft["version"])
        lines = {line["id"]: line for line in draft["lines"]}
        if len(payload.lines) != len(lines) or {e.id for e in payload.lines} != lines.keys():
            raise HTTPException(422, "Send every grocery line once")
        saved_defaults = {}
        for edit in payload.lines:
            line = lines[edit.id]
            unit = line["unit"]
            unit_factor = F(1)
            if edit.unit and edit.unit != unit:
                if unit is not None:
                    raise HTTPException(422, "The checked need unit cannot be changed")
                unit_factor, unit = stock.canonical("1", edit.unit)
            if edit.package_size is not None:
                if not unit or edit.purchase_amount is not None:
                    raise HTTPException(422, "A package requires a unit and a package count")
                # The line's own size can be too large, from before that was refused. It stays, or no line could be edited.
                offered = [each["size"] for each in line["available_defaults"] if each["unit"] == unit and F(each["size"]) <= 10**12]
                size = positive(edit.package_size, line.get("package_size"), *offered, factor=unit_factor)
                count = edit.packages or (math.ceil(F(line["shortfall"]) / size) if line["shortfall"] else 1)
                if count > 1000000:
                    raise HTTPException(422, "Package count exceeds the supported limit")
                planned = {"package_size": str(size), "packages": count, "purchase_amount": str(size * count)}
            elif edit.purchase_amount is not None:
                if not unit or edit.packages is not None:
                    raise HTTPException(422, "A purchase amount requires a unit")
                planned = {"package_size": None, "packages": None,
                           "purchase_amount": str(positive(edit.purchase_amount, line.get("purchase_amount"), factor=unit_factor))}
            else:
                if edit.packages is not None:
                    raise HTTPException(422, "A package count requires a package size")
                planned = {"package_size": None, "packages": None, "purchase_amount": None}
            guard_received(line, unit, planned)
            previous_size = line.get("package_size")
            line.update(**planned, unit=unit, selected=edit.selected)
            if planned["package_size"] != previous_size:
                line.pop("package_origin", None)
                line.pop("package_reason", None)
            if (not edit.remember_size and line.get("food_id") and unit and planned["package_size"]
                    and planned["package_size"] != previous_size):
                record(c, "grocery:" + payload.operation_id, "purchase.package_chosen." + line["id"], Observation(
                    actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
                    action="purchase.package_chosen", source=line["food_id"], revision=draft["revision_id"],
                    result=encode({"food_id": line["food_id"], "unit": unit, "state": line.get("state") or "",
                                   "basis": line.get("basis") or "", "size": planned["package_size"]}),
                    choice="deliberate"))
            if edit.remember_size:
                if not line.get("food_id") or not unit or not line.get("package_size"):
                    raise HTTPException(422, "Choose a food and package size before remembering it")
                if edit.default_version is None:
                    raise HTTPException(422, "Reload the grocery list before remembering a package size")
                identity_key = (line["food_id"], unit, line.get("state") or "", line.get("basis") or "")
                proposed = (line["package_size"], edit.default_version)
                if identity_key in saved_defaults:
                    if saved_defaults[identity_key] != proposed:
                        raise HTTPException(422, "Conflicting package sizes for the same food")
                else:
                    save_default(c, actor, *identity_key, line["package_size"], edit.default_version, payload.operation_id,
                                 shown=line["package_size"])
                    saved_defaults[identity_key] = proposed

        execute(c, "UPDATE grocery_lists SET data=:data,version=version+1 WHERE id=:id",
                data=encode(list(lines.values())), id=identity)
        return read(c, actor, identity)

    return write(engine, actor, payload, "update", change, list_id=identity)


def derive_received_state(line):
    """Attach received and outstanding amounts derived from the append-only purchase entries."""
    purchases = line.setdefault("received_purchases", [])
    line["received_packages"] = sum(r["packages"] or 0 for r in purchases)
    line["received_amount"] = str(sum((F(r["amount"]) for r in purchases if r["amount"] is not None), F(0)))
    if line.get("package_size"):
        packages = max(0, (line.get("packages") or 0) - line["received_packages"])
        line["outstanding_packages"] = packages
        line["outstanding_amount"] = str(F(line["package_size"]) * packages)
        line["outstanding"] = packages > 0
    elif line.get("purchase_amount"):
        remaining = max(F(0), F(line["purchase_amount"]) - F(line["received_amount"]))
        line["outstanding_packages"] = None
        line["outstanding_amount"] = str(remaining)
        line["outstanding"] = remaining > 0
    else:
        line["outstanding_packages"] = None
        line["outstanding_amount"] = None
        line["outstanding"] = not purchases


def guard_received(line, unit, planned):
    """Receipts already credited stock, so the package they used cannot change underneath them."""
    if not line.get("received_purchases"):
        return
    if unit != line.get("unit") or planned["package_size"] != line.get("package_size"):
        raise HTTPException(422, "Received lines keep their unit and package size")
    if line.get("package_size") and planned["packages"] < line["received_packages"]:
        raise HTTPException(422, "Packages cannot drop below the packages already received")
    if planned["purchase_amount"] is None and line.get("purchase_amount") is None:
        return  # Nothing was planned, so there is no plan to undercut.
    amount = F(planned["purchase_amount"] or 0)
    if amount < F(line["received_amount"]):
        raise HTTPException(422, "Purchase cannot drop below the amount already received")


def balance_row(c, household, food, unit, state, basis):
    """The balance a purchase would credit. Presence items use the "presence" unit."""
    return stock.balance(c, household, food, unit or "presence", state, basis)


def needs_count(c, household, food, unit=None, state="", basis=""):
    """A tracking change leaves the old balance stale. Stock refuses credits until it is counted."""
    row = balance_row(c, household, food, unit, state, basis)
    return bool(row and row["stale"])


def credit(c, actor, operation_id, food, purchase, *, unit=None, state="", basis="", exact=None, estimated=False, tracking=None):
    """Add to one balance, or mark a presence item available when no unit is given. The `exact` amount was checked before."""
    row = balance_row(c, actor["household_id"], food, unit, state, basis)
    added = stock.Change(operation_id=operation_id, food_id=food, action="add",
        version=row["version"] if row else 0,
        unit=unit or "g", state=state, basis=basis, estimated=estimated, reason="Received purchase " + purchase)
    return stock.write(c, actor, added, exact, tracking)[0]


def receive_line(c, actor, operation_id, line, entry, purchase, now):
    """Return (purchase entry, None) when credited, or (None, reason) when the line stays outstanding.

    Lines whose tracking no longer fits the draft, or whose stock needs a count, are skipped so one cannot block the others.
    Input that contradicts the line's package or amount raises 422 and aborts the whole purchase.
    """
    food = line.get("food_id")
    if not food:
        return None, "Resolve the line before receiving it"
    mode = stock.setting(c, actor["household_id"], food)[0]
    if entry.tracking not in (None, mode):
        return None, TRACKING_CHANGED
    if mode == "presence":
        if line.get("unit") or line.get("package_size") or line.get("purchase_amount"):
            return None, TRACKING_CHANGED
        if needs_count(c, actor["household_id"], food):
            return None, NEEDS_COUNT
        if entry.packages is not None or entry.amount is not None:
            raise HTTPException(422, "Received purchases of foods tracked by presence record availability only")
        changed = credit(c, actor, operation_id, food, purchase)
        return {"received_purchase_id": purchase, "operation_id": operation_id, "created_at": now.isoformat(), "package_size": None,
                "packages": None, "amount": None, "unit": None, "stock_change_id": changed["id"]}, None
    if mode != "quantity":
        return None, "Not stock-tracked; no balance changed"
    unit = line.get("unit")
    if not unit:
        return None, "Choose a purchase unit before receiving"
    state, basis = line.get("state") or "", line.get("basis") or ""
    if needs_count(c, actor["household_id"], food, unit, state, basis):
        return None, NEEDS_COUNT
    if line.get("package_size"):
        if entry.amount is not None:
            raise HTTPException(422, "Received packages need a package count, not an amount")
        outstanding = line["outstanding_packages"]
        packages = outstanding if entry.packages is None else entry.packages
        if packages < 1 or packages > outstanding:
            raise HTTPException(422, "Received purchase exceeds the outstanding packages")
        amount = F(line["package_size"]) * packages
        if amount > 10**12:  # Only too large a purchase is refused. A package can be a long fraction of a gram.
            raise HTTPException(422, stock.UNBOUNDED)
    else:
        if entry.packages is not None:
            raise HTTPException(422, "A package count requires a package size")
        if entry.amount is None:
            raise HTTPException(422, "Enter the purchased amount")
        amount, packages = positive(entry.amount, line["outstanding_amount"]), None
        if line.get("purchase_amount") and amount > F(line["outstanding_amount"]):
            raise HTTPException(422, "Received purchase exceeds the outstanding amount")
    changed = credit(c, actor, operation_id, food, purchase, unit=unit, state=state, basis=basis, exact=amount)
    return {"received_purchase_id": purchase, "operation_id": operation_id, "created_at": now.isoformat(), "package_size": line.get("package_size"),
            "packages": packages, "amount": str(amount), "unit": unit, "stock_change_id": changed["id"]}, None


def purchase_evidence(line, entry):
    """What the purchase observation can say honestly: the planned count, accepted or edited, and remembered alternatives."""
    if entry["unit"] is None:
        return {"choice": "deliberate", "suggestion": None, "alternatives": None}
    planned = line.get("outstanding_amount")
    if line.get("package_size"):
        accepted = entry["packages"] == line["outstanding_packages"]
    else:
        accepted = planned is not None and entry["amount"] == planned
    alternatives = [f"{d['size']} {d['unit']}" for d in line.get("available_defaults", [])
                    if not (d["unit"] == entry["unit"] and d["size"] == line.get("package_size"))]
    return {"choice": "passive" if accepted else "deliberate",
            "suggestion": str(planned) if planned is not None else None, "alternatives": alternatives}


def receive(engine, actor, identity, payload):
    """Credit checked purchases once. Retries return the original outcome."""
    def change(c):
        draft = read(c, actor, identity)
        if draft["version"] != payload.version:
            raise stale_edit("grocery_list_changed", "Grocery list changed. Reload before receiving.", version=draft["version"])
        lines = {line["id"]: line for line in draft["lines"]}
        ids = [entry.id for entry in payload.lines]
        if len(set(ids)) != len(ids) or set(ids) - lines.keys():
            raise HTTPException(422, "Unknown or repeated grocery line")
        if any(not lines[line_id]["selected"] for line_id in ids):
            raise HTTPException(422, "Check a line before receiving it")
        purchase = uid()
        now = datetime.now(timezone.utc)
        skipped, credited = [], 0
        for entry in payload.lines:
            line = lines[entry.id]
            if entry.default_version not in (None, line["default_version"]):
                raise stale_edit("package_size_changed", "The usual package size of " + line["food"] +
                                 " changed. Compare the latest list before receiving.", version=line["default_version"])
            purchase_entry, reason = receive_line(c, actor, payload.operation_id, line, entry, purchase, now)
            if reason:
                skipped.append({"id": line["id"], "food": line["food"], "reason": reason})
                continue
            credited += 1
            line["received_purchases"] = [*line.get("received_purchases", []), purchase_entry]
            line["selected"] = False
            evidence = purchase_evidence(line, purchase_entry)
            record(c, payload.operation_id, "purchase.receive." + line["id"], Observation(actor_id=actor["id"],
                household_id=actor["household_id"], time=now, action="purchase.receive", source=line["food_id"],
                revision=draft["revision_id"], suggestion=evidence["suggestion"], alternatives=evidence["alternatives"],
                result=encode(purchase_entry), context={"state": line.get("state") or "",
                    "basis": line.get("basis") or ""}, choice=evidence["choice"]))
        if not credited:
            raise HTTPException(422, "No checked line can receive stock: " + "; ".join(s["reason"] for s in skipped))
        execute(c, "UPDATE grocery_lists SET data=:data,version=version+1 WHERE id=:id",
                data=encode(draft["lines"]), id=identity)
        result = read(c, actor, identity)
        result["received_purchase_id"] = purchase
        result["skipped"] = skipped
        return result

    return write(engine, actor, payload, "receive", change, list_id=identity)


def remove(engine, actor, identity, payload):
    def change(c):
        draft = read(c, actor, identity)
        if draft["version"] != payload.version:
            raise stale_edit("grocery_list_changed", "Grocery list changed. Reload before removing.", version=draft["version"])
        if any(line.get("received_purchases") for line in draft["lines"]):
            raise HTTPException(409, "Received purchases are part of stock history. Keep this grocery list.")
        meal = one(c, "SELECT grocery_meal_id AS id FROM grocery_lists WHERE id=:id", id=identity)["id"]
        execute(c, "DELETE FROM grocery_lists WHERE id=:id", id=identity)
        if meal:
            grocery_meals.release(c, meal)
        operations.forget(c, identity, "This grocery list was removed")
        return {"id": identity, "deleted": True}

    return write(engine, actor, payload, "delete", change, list_id=identity, about=[])


def summaries(c, actor, recipe_id=None, kind=None):
    """The actor's recipe lists and the household's meal lists, newest first."""
    rows = execute(c, """SELECT id,recipe_id,revision_id,plan_version,grocery_meal_id,version,created_at
        FROM grocery_lists WHERE household_id=:h AND (actor_id=:a OR grocery_meal_id IS NOT NULL)
        AND (:r IS NULL OR recipe_id=:r) AND (:kind IS NULL OR (grocery_meal_id IS NOT NULL) = (:kind = 'meal'))
        ORDER BY created_at DESC,id""", h=actor["household_id"], a=actor["id"], r=recipe_id, kind=kind).mappings()
    found = []
    for row in rows.all():
        meal = row["grocery_meal_id"]
        found.append({**{name: value for name, value in row.items() if name != "grocery_meal_id"},
                      "meal": grocery_meals.summary(c, meal) if meal else None})
    return found


class HoldingMeal(TypedDict):
    name: str | None
    dish_titles: list[str]


class HoldingList(TypedDict):
    """An old list that keeps its recipe from being removed. A recipe's own list has no meal."""
    id: str
    version: int
    created_at: str
    meal: HoldingMeal | None
    received: Annotated[bool, Field(description="It has a received purchase, so it stays for good.")]


def holding(c, actor, recipe_id) -> tuple[list[HoldingList], int]:
    """The lists for this recipe that the actor may remove, newest first, and how many only their maker may."""
    held = execute(c, """SELECT id,actor_id,grocery_meal_id,version,created_at,data FROM grocery_lists
        WHERE household_id=:h AND (recipe_id=:r OR grocery_meal_id IN (SELECT g.grocery_meal_id
            FROM grocery_meal_revisions g JOIN revisions v ON v.id=g.revision_id WHERE v.recipe_id=:r))
        ORDER BY created_at DESC,id""", h=actor["household_id"], r=recipe_id).mappings().all()
    found: list[HoldingList] = []
    for row in held:
        meal = grocery_meals.summary(c, row["grocery_meal_id"]) if row["grocery_meal_id"] else None
        if meal is None and row["actor_id"] != actor["id"]:
            continue
        found.append({"id": row["id"], "version": row["version"], "created_at": row["created_at"],
                      "meal": {"name": meal["name"], "dish_titles": meal["dish_titles"]} if meal else None,
                      "received": any(line.get("received_purchases") for line in json.loads(row["data"]))})
    return found, len(held) - len(found)


def naming(c, household, wanted):
    """Every list that names a wanted food. A recipe's list is its maker's alone."""
    rows = execute(c, """SELECT l.id,l.actor_id,l.version,l.data,l.revision_id,m.id AS meal,m.name,
            json_extract(v.document,'$.title') AS title FROM grocery_lists l
        LEFT JOIN grocery_meals m ON m.id=l.grocery_meal_id LEFT JOIN revisions v ON v.id=l.revision_id
        WHERE l.household_id=:h ORDER BY l.created_at DESC,l.id""", h=household).mappings()
    for row, uses in reading(rows, wanted, "data"):
        yield Use("grocery_list", EDITABLE, row["id"], row["title"] or row["name"] or "Meal", version=row["version"],
                  uses=uses, owner=None if row["meal"] else row["actor_id"],
                  picks=[pick for line in json.loads(row["data"]) if line.get("food_id") for pick in _picks(line, row["revision_id"])])


def _picks(line, revision):
    """What one line shops for. A meal's line says so in its contributions, for each dish."""
    pick = partial(Pick, line["food_id"], at=(line["id"],))
    for source in line.get("contributions", ()):
        if source["revision_id"]:
            yield pick(source["revision_id"], source["requirement_id"])
    for requirement in line.get("requirements", ()) if revision else ():
        _, linked, path = requirement.partition("component:")
        yield pick(revision, path=tuple(json.loads(path))) if linked else pick(revision, requirement)


def assign(c, household, identity, foods):
    """Make each of these lines about another food, by line ID. What was received of it stays as it was."""
    lines = json.loads(one(c, "SELECT data FROM grocery_lists WHERE id=:id AND household_id=:h", id=identity, h=household)["data"])
    for line in lines:
        if line["id"] in foods:
            line.update(food_id=foods[line["id"]], food=visible(c, "foods", foods[line["id"]], household)["name"])
    execute(c, "UPDATE grocery_lists SET data=:data,version=version+1 WHERE id=:id", data=encode(lines), id=identity)


def install(app, authenticate, engine):
    @app.get("/api/groceries")
    def lists(recipe_id: str | None = None, kind: Literal["recipe", "meal"] | None = None,
              actor=Depends(authenticate)):
        with read_transaction(engine) as c:
            return {"grocery_lists": summaries(c, actor, recipe_id, kind)}

    @app.get("/api/groceries/{identity}")
    def get(identity: str, actor=Depends(authenticate)):
        with read_transaction(engine) as c:
            return read(c, actor, identity)

    @app.put("/api/groceries/{identity}")
    def put(identity: str, payload: Edit, actor=Depends(authenticate)):
        return update(engine, actor, identity, payload)

    @app.delete("/api/groceries/{identity}")
    def delete(identity: str, payload: Delete, actor=Depends(authenticate)):
        return remove(engine, actor, identity, payload)

    @app.post("/api/groceries/{identity}/receive")
    def receive_purchases(identity: str, payload: Receive, actor=Depends(authenticate)):
        return receive(engine, actor, identity, payload)

    @app.post("/api/groceries/purchase-defaults", responses={200: {"model": PackageSize}})
    def set_default(payload: Default, actor=Depends(authenticate)):
        return write(engine, actor, payload, "default", lambda c: save_default(
            c, actor, payload.food_id, payload.unit, payload.state, payload.basis, payload.size, payload.version,
            payload.operation_id), about=[])

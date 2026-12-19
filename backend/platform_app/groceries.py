"""Editable grocery drafts and household purchase-size defaults.

Drafts retain the checked need separately from the proposed purchase. They do not
credit stock. Receipt belongs to the later explicit submission workflow.
"""
from datetime import datetime, timezone
from fractions import Fraction as F
import hashlib
import json
import math
from typing import Literal

from fastapi import Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from platform_app import stock
from platform_app.catalog import visible
from platform_app.database import one, read_transaction, write_transaction
from platform_app.observations import Observation, record
from platform_app.persistence import encode, execute, uid


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Operation(Model):
    operation_id: str = Field(min_length=1, max_length=128)


class Create(Operation):
    version: int = Field(ge=1)


class LineEdit(Model):
    id: str = Field(min_length=1, max_length=128)
    selected: bool
    package_size: str | None = Field(default=None, max_length=60)
    packages: int | None = Field(default=None, ge=1, le=1000000)
    purchase_amount: str | None = Field(default=None, max_length=60)
    unit: str | None = Field(default=None, max_length=80)
    remember_size: bool = False
    expected_default_version: int | None = Field(default=None, ge=0)


class Edit(Operation):
    version: int = Field(ge=1)
    lines: list[LineEdit] = Field(max_length=15000)


class Delete(Operation):
    version: int = Field(ge=1)


class ReceiveLine(Model):
    id: str = Field(min_length=1, max_length=128)
    packages: int | None = Field(default=None, ge=1, le=1000000)
    amount: str | None = Field(default=None, max_length=60)


class Receive(Operation):
    version: int = Field(ge=1)
    lines: list[ReceiveLine] = Field(min_length=1, max_length=15000)


class Recalibrate(Operation):
    food_id: str = Field(min_length=1, max_length=128)
    unit: str = Field(min_length=1, max_length=80)
    state: str = Field(default="", max_length=100)
    basis: str = Field(default="", max_length=100)
    fraction: Literal["1", "3/4", "1/2", "1/4", "0"]
    expected_version: int = Field(ge=0)


class Default(Operation):
    food_id: str = Field(min_length=1, max_length=128)
    unit: str = Field(min_length=1, max_length=80)
    state: str = Field(default="", max_length=100)
    basis: str = Field(default="", max_length=100)
    size: str = Field(min_length=1, max_length=60)
    version: int = Field(ge=0)


def positive(value):
    import re
    if not value or not re.fullmatch(r"\d+(?:\.\d+|/\d+)?", value):
        raise HTTPException(422, "Enter a positive bounded quantity")
    try:
        n = F(value)
    except (ValueError, ZeroDivisionError) as exc:
        raise HTTPException(422, "Enter a positive bounded quantity") from exc
    if n <= 0 or n > 10**12 or n.denominator > 10**12:
        raise HTTPException(422, "Enter a positive bounded quantity")
    return n


def fingerprint(action, payload, identity=None):
    return hashlib.sha256(encode([action, identity, payload.model_dump()]).encode()).hexdigest()


def prior(c, actor, operation, digest):
    row = one(c, "SELECT * FROM grocery_operations WHERE actor_id=:a AND operation_id=:o",
              a=actor["id"], o=operation)
    if row:
        if row["payload_hash"] != digest:
            raise HTTPException(409, "Operation key was used for different input")
        response = json.loads(row["response"])
        if response.get("_removed"):
            raise HTTPException(410, "This grocery draft was removed")
        return response
    return None


def remember(c, actor, operation, digest, response, list_id=None):
    execute(c, """INSERT INTO grocery_operations(actor_id,operation_id,payload_hash,response,list_id)
        VALUES (:a,:o,:hash,:response,:list)""", a=actor["id"], o=operation, hash=digest,
        response=encode(response), list=list_id)


def read(c, actor, identity):
    row = one(c, """SELECT * FROM grocery_lists WHERE id=:id AND household_id=:h AND actor_id=:a""",
              id=identity, h=actor["household_id"], a=actor["id"])
    if not row:
        raise HTTPException(404, "Grocery draft not found")
    lines = json.loads(row["data"])
    current_defaults = defaults(c, actor["household_id"])
    for line in lines:
        default = current_defaults.get((line.get("food_id"), line.get("unit"), line.get("state") or "", line.get("basis") or ""))
        line["default_version"] = default["version"] if default else 0
        line["remembered_size"] = default["size"] if default else None
        line["available_defaults"] = [
            {"unit": unit, "size": entry["size"], "version": entry["version"]}
            for (food, unit, state, basis), entry in current_defaults.items()
            if food == line.get("food_id") and state == (line.get("state") or "")
            and basis == (line.get("basis") or "")]
        receive_summary(line)
    return {"id": row["id"], "recipe_id": row["recipe_id"], "revision_id": row["revision_id"],
            "plan_version": row["plan_version"], "version": row["version"], "created_at": row["created_at"],
            "lines": lines}


def defaults(c, household):
    return {(r["food_id"], r["unit"], r["state"], r["basis"]): dict(r) for r in execute(c,
        "SELECT * FROM purchase_defaults WHERE household_id=:h", h=household).mappings()}


def save_default(c, actor, food_id, unit, state, basis, size, version, operation):
    visible(c, "foods", food_id, actor["household_id"])
    size = positive(size)
    # Store a canonical unit and amount, just like stock.
    amount, normalized = stock.canonical(str(size), unit)
    key = dict(h=actor["household_id"], f=food_id, u=normalized, s=state, b=basis)
    row = one(c, """SELECT * FROM purchase_defaults WHERE household_id=:h AND food_id=:f AND unit=:u AND state=:s AND basis=:b""", **key)
    current = row["version"] if row else 0
    if current != version:
        raise HTTPException(409, "Purchase size changed. Reload before saving.")
    if row and F(row["size"]) == amount:
        return {"food_id": food_id, "unit": normalized, "state": state, "basis": basis, "size": str(amount), "version": current}
    execute(c, """INSERT INTO purchase_defaults(household_id,food_id,unit,state,basis,size,version)
        VALUES (:h,:f,:u,:s,:b,:size,:version) ON CONFLICT(household_id,food_id,unit,state,basis)
        DO UPDATE SET size=excluded.size,version=excluded.version""", **key, size=str(amount), version=current+1)
    result = {"food_id": food_id, "unit": normalized, "state": state, "basis": basis, "size": str(amount), "version": current+1}
    record(c, "grocery:" + operation, "purchase.size." + food_id + "." + normalized + "." + state + "." + basis,
           Observation(actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
                       action="purchase.size", source=food_id, revision=None, result=encode(result),
                       choice="deliberate"))
    return result


def create(engine, actor, recipe_id, payload):
    from platform_app.cook_plan import read_plan
    digest = fingerprint("create", payload, recipe_id)
    with write_transaction(engine) as c:
        old = prior(c, actor, payload.operation_id, digest)
        if old is not None:
            return old
        plan = read_plan(c, actor, recipe_id)
        if plan["version"] != payload.version:
            raise HTTPException(409, "Cooking plan changed. Save and check it again.")
        from platform_app.recipes import read_recipe
        if read_recipe(c, actor, recipe_id).get("archived"):
            raise HTTPException(409, "Restore the recipe before creating a grocery draft")
        existing = one(c, """SELECT id FROM grocery_lists WHERE actor_id=:a AND recipe_id=:r
            AND plan_version=:v""", a=actor["id"], r=recipe_id, v=payload.version)
        if existing:
            result = read(c, actor, existing["id"])
            remember(c, actor, payload.operation_id, digest, result, existing["id"])
            return result
        identity = uid()
        lines = [{**s, "id": uid(), "selected": False} for s in plan["stock_check"]["suggestions"]]
        now = datetime.now(timezone.utc).isoformat()
        execute(c, """INSERT INTO grocery_lists(id,household_id,actor_id,recipe_id,revision_id,plan_version,version,created_at,data)
            VALUES (:id,:h,:a,:r,:rev,:pv,1,:time,:data)""", id=identity, h=actor["household_id"],
            a=actor["id"], r=recipe_id, rev=plan["revision_id"], pv=payload.version, time=now, data=encode(lines))
        result = read(c, actor, identity)
        remember(c, actor, payload.operation_id, digest, result, identity)
        return result


def update(engine, actor, identity, payload):
    digest = fingerprint("update", payload, identity)
    with write_transaction(engine) as c:
        old = prior(c, actor, payload.operation_id, digest)
        if old is not None:
            return old
        draft = read(c, actor, identity)
        if draft["version"] != payload.version:
            raise HTTPException(409, "Grocery draft changed. Reload before editing.")
        lines = {line["id"]: line for line in draft["lines"]}
        if len({e.id for e in payload.lines}) != len(payload.lines) or set(e.id for e in payload.lines) - lines.keys():
            raise HTTPException(422, "Unknown or duplicate grocery line")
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
                size = positive(edit.package_size) * unit_factor
                count = edit.packages or (math.ceil(F(line["shortfall"]) / size) if line["shortfall"] else 1)
                if count > 1000000:
                    raise HTTPException(422, "Package count exceeds the supported limit")
                planned = {"package_size": str(size), "packages": count, "purchase_amount": str(size * count)}
            elif edit.purchase_amount is not None:
                if not unit or edit.packages is not None:
                    raise HTTPException(422, "A purchase amount requires a unit")
                planned = {"package_size": None, "packages": None,
                           "purchase_amount": str(positive(edit.purchase_amount) * unit_factor)}
            else:
                if edit.packages is not None:
                    raise HTTPException(422, "A package count requires a package size")
                planned = {"package_size": None, "packages": None, "purchase_amount": None}
            guard_received(line, unit, planned)
            line.update(**planned, unit=unit, selected=edit.selected)
            if edit.remember_size:
                if not line.get("food_id") or not unit or not line.get("package_size"):
                    raise HTTPException(422, "Choose a food and package size before remembering it")
                if edit.expected_default_version is None:
                    raise HTTPException(422, "Reload the draft before remembering a package size")
                identity_key = (line["food_id"], unit, line.get("state") or "", line.get("basis") or "")
                proposed = (line["package_size"], edit.expected_default_version)
                if identity_key in saved_defaults:
                    if saved_defaults[identity_key] != proposed:
                        raise HTTPException(422, "Conflicting package sizes for the same food")
                else:
                    save_default(c, actor, *identity_key, line["package_size"], edit.expected_default_version, payload.operation_id)
                    saved_defaults[identity_key] = proposed

        execute(c, "UPDATE grocery_lists SET data=:data,version=version+1 WHERE id=:id",
                data=encode(list(lines.values())), id=identity)
        result = read(c, actor, identity)
        remember(c, actor, payload.operation_id, digest, result, identity)
        return result


def receive_summary(line):
    """Derive received and outstanding amounts from the append-only receipt entries."""
    receipts = line.setdefault("receipts", [])
    line["received_packages"] = sum(r["packages"] or 0 for r in receipts)
    line["received_amount"] = str(sum((F(r["amount"]) for r in receipts if r["amount"] is not None), F(0)))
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
        line["outstanding"] = not receipts


def guard_received(line, unit, planned):
    """Receipts already credited stock, so the package they used cannot change underneath them."""
    if not line.get("receipts"):
        return
    if unit != line.get("unit") or planned["package_size"] != line.get("package_size"):
        raise HTTPException(422, "Received lines keep their unit and package size")
    if line.get("package_size") and planned["packages"] < line["received_packages"]:
        raise HTTPException(422, "Packages cannot drop below the packages already received")
    amount = F(planned["purchase_amount"] or 0)
    if amount < F(line["received_amount"]):
        raise HTTPException(422, "Purchase cannot drop below the amount already received")


def balance_version(c, household, food, unit, state, basis):
    row = one(c, """SELECT version FROM stock_balances WHERE household_id=:h AND food_id=:f
        AND unit=:u AND state=:s AND basis=:b""", h=household, f=food, u=unit, s=state, b=basis)
    return row["version"] if row else 0


def receive(engine, actor, identity, payload):
    """Credit checked purchases once. Retries return the original outcome."""
    digest = fingerprint("receive", payload, identity)
    household = actor["household_id"]
    with write_transaction(engine) as c:
        old = prior(c, actor, payload.operation_id, digest)
        if old is not None:
            return old
        draft = read(c, actor, identity)
        if draft["version"] != payload.version:
            raise HTTPException(409, "Grocery draft changed. Reload before receiving.")
        lines = {line["id"]: line for line in draft["lines"]}
        ids = [entry.id for entry in payload.lines]
        if len(set(ids)) != len(ids) or set(ids) - lines.keys():
            raise HTTPException(422, "Unknown or repeated grocery line")
        if any(not lines[line_id]["selected"] for line_id in ids):
            raise HTTPException(422, "Check a line before receiving it")
        receipt = uid()
        now = datetime.now(timezone.utc)
        for entry in payload.lines:
            line = lines[entry.id]
            food = line.get("food_id")
            if not food:
                raise HTTPException(422, "Resolve the line before receiving it")
            mode = stock.setting(c, household, food)[0]
            if mode == "presence":
                if entry.packages is not None or entry.amount is not None:
                    raise HTTPException(422, "Presence receipts record availability only")
                unit, state, basis, packages, credit = "presence", "", "", None, None
                changed = stock.change(c, actor, stock.Change(operation_id=payload.operation_id, food_id=food,
                    action="add", expected_version=balance_version(c, household, food, "presence", "", ""),
                    reason="Grocery receipt " + receipt))
            elif mode == "quantity":
                unit, state, basis = line.get("unit"), line.get("state") or "", line.get("basis") or ""
                if not unit:
                    raise HTTPException(422, "Choose a purchase unit before receiving")
                if line.get("package_size"):
                    if entry.amount is not None:
                        raise HTTPException(422, "Package receipts use a package count")
                    outstanding = line["outstanding_packages"]
                    packages = outstanding if entry.packages is None else entry.packages
                    if packages < 1 or packages > outstanding:
                        raise HTTPException(422, "Receipt exceeds the outstanding packages")
                    credit = F(line["package_size"]) * packages
                else:
                    if entry.packages is not None:
                        raise HTTPException(422, "A package count requires a package size")
                    if entry.amount is None:
                        raise HTTPException(422, "Enter the purchased amount")
                    credit, packages = positive(entry.amount), None
                    if line.get("purchase_amount") and credit > F(line["outstanding_amount"]):
                        raise HTTPException(422, "Receipt exceeds the outstanding amount")
                changed = stock.change(c, actor, stock.Change(operation_id=payload.operation_id, food_id=food,
                    action="add", expected_version=balance_version(c, household, food, unit, state, basis),
                    unit=unit, state=state, basis=basis, amount=str(credit), reason="Grocery receipt " + receipt))
            else:
                raise HTTPException(409, "This food no longer accepts purchases. Reload the draft.")
            entry_record = {"receipt_id": receipt, "operation_id": payload.operation_id,
                            "created_at": now.isoformat(), "packages": packages,
                            "amount": str(credit) if credit is not None else None, "unit": None if mode == "presence" else unit,
                            "stock_change_id": changed["id"]}
            line["receipts"] = [*line.get("receipts", []), entry_record]
            line["selected"] = False
            record(c, payload.operation_id, "purchase.receive." + line["id"], Observation(actor_id=actor["id"],
                household_id=household, time=now, action="purchase.receive", source=food,
                revision=draft["revision_id"], result=encode(entry_record), choice="deliberate"))
        execute(c, "UPDATE grocery_lists SET data=:data,version=version+1 WHERE id=:id",
                data=encode(draft["lines"]), id=identity)
        result = read(c, actor, identity)
        result["receipt_id"] = receipt
        remember(c, actor, payload.operation_id, digest, result, identity)
        return result


def recalibrate_package(engine, actor, payload):
    """Set a balance to a fraction of the remembered package: a physical check."""
    digest = fingerprint("recalibrate-package", payload)
    with write_transaction(engine) as c:
        old = prior(c, actor, payload.operation_id, digest)
        if old is not None:
            return old
        visible(c, "foods", payload.food_id, actor["household_id"])
        unit = stock.canonical("1", payload.unit)[1]
        default = one(c, """SELECT size FROM purchase_defaults WHERE household_id=:h AND food_id=:f
            AND unit=:u AND state=:s AND basis=:b""", h=actor["household_id"], f=payload.food_id,
            u=unit, s=payload.state, b=payload.basis)
        if not default:
            raise HTTPException(422, "Remember a package size before recalibrating by fraction")
        amount = F(default["size"]) * F(payload.fraction)
        changed = stock.change(c, actor, stock.Change(operation_id=payload.operation_id, food_id=payload.food_id,
            action="recalibrate", expected_version=payload.expected_version, unit=unit, state=payload.state,
            basis=payload.basis, amount=str(amount), estimated=False,
            reason="Physical check: " + payload.fraction + " of a " + default["size"] + " " + unit + " package"))
        result = {**changed, "fraction": payload.fraction}
        record(c, payload.operation_id, "stock.recalibrate-package", Observation(actor_id=actor["id"],
            household_id=actor["household_id"], time=datetime.now(timezone.utc), action="stock.recalibrate-package",
            source=payload.food_id, revision=None, result=encode(result), choice="deliberate"))
        remember(c, actor, payload.operation_id, digest, result)
        return result


def remove(engine, actor, identity, payload):
    digest = fingerprint("delete", payload, identity)
    with write_transaction(engine) as c:
        old = prior(c, actor, payload.operation_id, digest)
        if old is not None:
            return old
        draft = read(c, actor, identity)
        if draft["version"] != payload.version:
            raise HTTPException(409, "Grocery draft changed. Reload before removing.")
        execute(c, "DELETE FROM grocery_lists WHERE id=:id", id=identity)
        execute(c, "UPDATE grocery_operations SET response=:removed WHERE list_id=:id",
                removed=encode({"_removed": True}), id=identity)
        result = {"id": identity, "deleted": True}
        remember(c, actor, payload.operation_id, digest, result)
        return result


def install(app, authenticate, engine):
    @app.get("/api/groceries")
    def lists(recipe_id: str | None = None, actor=Depends(authenticate)):
        with read_transaction(engine) as c:
            return [dict(r) for r in execute(c, """SELECT id,recipe_id,revision_id,plan_version,version,created_at
                FROM grocery_lists WHERE household_id=:h AND actor_id=:a AND (:r IS NULL OR recipe_id=:r)
                ORDER BY created_at DESC,id""", h=actor["household_id"], a=actor["id"], r=recipe_id).mappings()]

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

    @app.post("/api/stock/recalibrate-package")
    def recalibrate_by_package(payload: Recalibrate, actor=Depends(authenticate)):
        return recalibrate_package(engine, actor, payload)

    @app.post("/api/groceries/purchase-defaults")
    def set_default(payload: Default, actor=Depends(authenticate)):
        digest = fingerprint("default", payload)
        with write_transaction(engine) as c:
            old = prior(c, actor, payload.operation_id, digest)
            if old is not None:
                return old
            result = save_default(c, actor, payload.food_id, payload.unit, payload.state, payload.basis, payload.size,
                                  payload.version, payload.operation_id)
            remember(c, actor, payload.operation_id, digest, result)
            return result
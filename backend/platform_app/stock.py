"""Household stock balances and immutable, transactional changes."""
from datetime import datetime, timezone
from fractions import Fraction
import hashlib
import json
import re
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from platform_app.catalog import visible
from platform_app.database import one, write_transaction
from platform_app.measurements import ALIASES, US, METRIC, UK, unit_info
from platform_app.observations import Observation, record
from platform_app.persistence import encode, execute, uid

Mode = Literal["quantity", "presence", "always", "untracked"]
Presence = Literal["available", "low", "out", "unknown"]


class Mutation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: str = Field(min_length=1, max_length=128)


class Setting(Mutation):
    mode: Mode | None
    expected_version: int = Field(ge=0)
    preview_token: str | None = Field(default=None, max_length=128)


class Change(Mutation):
    food_id: str = Field(min_length=1, max_length=128)
    action: Literal["add", "remove", "recalibrate", "reverse"]
    expected_version: int = Field(ge=0)
    unit: str = Field(default="g", min_length=1, max_length=80)
    state: str = Field(default="", max_length=100)
    basis: str = Field(default="", max_length=100)
    amount: str | None = Field(default=None, max_length=60)
    presence: Presence | None = None
    estimated: bool = False
    reason: str = Field(min_length=1, max_length=500)
    reverse_id: str | None = Field(default=None, max_length=128)


def mutate(engine, actor, payload, action, perform, *, fingerprint_data=None):
    data = payload.model_dump() if fingerprint_data is None else fingerprint_data
    digest = hashlib.sha256(encode({"action": action, **data}).encode()).hexdigest()
    with write_transaction(engine) as c:
        previous = one(c, "SELECT * FROM stock_operations WHERE actor_id=:a AND operation_id=:o",
                       a=actor["id"], o=payload.operation_id)
        if previous:
            if previous["payload_hash"] != digest:
                raise HTTPException(409, "Operation key was used for different input")
            return json.loads(previous["response"])
        result = perform(c)
        execute(c, "INSERT INTO stock_operations VALUES (:a,:o,:hash,:response)",
                a=actor["id"], o=payload.operation_id, hash=digest, response=encode(result))
        record(c, "stock:" + payload.operation_id, action, Observation(
            actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
            action=action, source=result.get("id"), revision=None, result=encode(result), choice="deliberate",
            suggestion=result.get("suggestion"), alternatives=result.get("alternatives")))
        return result


def tracking_preferences(c, household):
    from platform_app.learning import effective_preferences
    return effective_preferences(c, {"household_id": household}, "stock.tracking")


def setting(c, h, food, learned=None):
    item = visible(c, "foods", food, h)
    for scope, identity in (("food", food), ("category", item["category_id"])):
        if identity:
            row = one(c, "SELECT mode,version FROM stock_settings WHERE household_id=:h AND scope=:s AND target=:t",
                      h=h, s=scope, t=identity)
            if row and row["mode"]:
                own = one(c, "SELECT version FROM stock_settings WHERE household_id=:h AND scope='food' AND target=:t", h=h, t=food)
                return row["mode"], scope, own["version"] if own else 0
    if learned is None:
        learned = tracking_preferences(c, h)
    category = learned.get(item["category_id"])
    mode = category["value"] if category else default_mode(item)
    own = one(c, "SELECT version FROM stock_settings WHERE household_id=:h AND scope='food' AND target=:t", h=h, t=food)
    return mode, ("manual_category" if category and category["origin"] == "manual" else
                  "learned_category" if category else "curated" if mode != "untracked" else "unknown"), own["version"] if own else 0


def default_mode(item):
    category, food = item["category_id"], item["id"]
    if food == "food:tap-water":
        return "always"
    return ("presence" if category == "category:herbs" or food in ("food:olive-oil", "food:salt")
            else "quantity" if category in ("category:produce", "category:dairy", "category:protein", "category:pantry")
            else "untracked")


OPAQUE = ("clove", "bulb", "can", "jar", "bunch", "bag", "bottle", "box", "package")


def opaque_unit(raw):
    token = " ".join((raw or "").lower().strip().rstrip(".").split())
    for unit in OPAQUE:
        if token in (unit, unit + "s", "boxes" if unit == "box" else unit + "s"):
            return unit
    return None


def canonical(amount, unit):
    normalized = " ".join(unit.lower().strip().rstrip(".").split())
    explicit = any(normalized.startswith(prefix) for prefix in ("us ", "metric ", "uk ", "imperial "))
    token = ALIASES.get(normalized, normalized)
    if not explicit and token in (set(US) | set(METRIC) | set(UK)):
        raise HTTPException(422, "Specify the regional convention for volume units")
    info = unit_info(unit, "metric")
    opaque = opaque_unit(unit)
    if not info and not opaque:
        raise HTTPException(422, "Use a compatible mass, volume, count or named package unit")
    try:
        if not isinstance(amount, str) or not re.fullmatch(r"\d+(?:\.\d+|/\d+)?", amount):
            raise ValueError()
        value = Fraction(amount)
        if value < 0 or value > 10**12 or value.denominator > 10**12:
            raise ValueError()
    except (ValueError, TypeError, ZeroDivisionError):
        raise HTTPException(422, "Enter a bounded nonnegative quantity")
    if not info:
        return value, opaque
    return value * info[2], {"mass": "g", "volume": "ml", "count": "unit"}[info[1]]


def change(c, actor, p):
    h = actor["household_id"]
    mode, _, _ = setting(c, h, p.food_id)
    if mode not in ("quantity", "presence"):
        raise HTTPException(409, "This food does not track a balance")
    if p.action != "reverse" and p.reverse_id:
        raise HTTPException(422, "Only reversals reference a previous change")
    target = None
    if p.action == "reverse":
        target = one(c, "SELECT * FROM stock_changes WHERE id=:id AND household_id=:h AND food_id=:f",
                     id=p.reverse_id, h=h, f=p.food_id)
        if not target:
            raise HTTPException(404, "Stock change not found")
        unit, state, basis = target["unit"], target["state"], target["basis"]
        if target["mode"] != mode or target["action"] not in ("add", "remove", "recalibrate"):
            raise HTTPException(409, "This change cannot be reversed in the current mode")
    else:
        state, basis = p.state, p.basis
        unit = canonical(p.amount, p.unit)[1] if mode == "quantity" else "presence"
    if unit == "presence" and (state or basis):
        raise HTTPException(422, "Presence has no quantity state or package basis")
    key = dict(h=h, f=p.food_id, u=unit, s=state, b=basis)
    where = "household_id=:h AND food_id=:f AND unit=:u AND state=:s AND basis=:b"
    row = one(c, "SELECT * FROM stock_balances WHERE " + where, **key)
    version = row["version"] if row else 0
    if version != p.expected_version:
        raise HTTPException(409, "Stock changed. Reload the current balance.")
    before = row["value"] if row else ("0" if mode == "quantity" else "unknown")
    before_est = bool(row["estimated"]) if row else False
    if target:
        if one(c, "SELECT id FROM stock_changes WHERE reverses_id=:id", id=target["id"]):
            raise HTTPException(409, "Change already reversed")
        later = one(c, """SELECT id FROM stock_changes WHERE household_id=:h AND food_id=:f
            AND sequence>:seq AND (action='mode' OR
            (unit=:u AND state=:s AND basis=:b AND action IN ('recalibrate','reverse'))) LIMIT 1""", **key, seq=target["sequence"])
        if later or (mode == "presence" and version != target["version"]):
            raise HTTPException(409, "A later check or correction protects this balance. Make a present-day adjustment.")
        if mode == "quantity":
            after = Fraction(before) - (Fraction(target["after_value"]) - Fraction(target["before_value"]))
            if after < 0:
                raise HTTPException(409, "Reversal would make stock negative. Make a present-day adjustment.")
            after = str(after)
        else:
            after = target["before_value"]
        estimated = before_est or bool(target["before_estimated"])
    elif mode == "presence":
        if p.amount is not None or (p.action == "recalibrate" and not p.presence) or (p.action != "recalibrate" and p.presence):
            raise HTTPException(422, "Presence uses a checked state or an add/remove action")
        after = p.presence if p.action == "recalibrate" else "available" if p.action == "add" else "out"
        estimated = p.estimated
    else:
        if p.presence is not None:
            raise HTTPException(422, "Quantity cannot include a presence state")
        quantity, _ = canonical(p.amount, p.unit)
        current = Fraction(before)
        value = quantity if p.action == "recalibrate" else current + (quantity if p.action == "add" else -quantity)
        if value < 0 and not (row and row["stale"]):  # An uncounted balance is refused below.
            # The version matched, so reloading cannot help.
            raise HTTPException(422, "Removal exceeds available stock")
        after = str(value)
        estimated = p.estimated if p.action == "recalibrate" else before_est or p.estimated
    if row and row["stale"] and p.action != "recalibrate":
        raise HTTPException(409, "Count this stock before using it again")
    execute(c, """INSERT INTO stock_balances(household_id,food_id,unit,state,basis,value,estimated,version,stale)
        VALUES (:h,:f,:u,:s,:b,:v,:e,:n,0) ON CONFLICT(household_id,food_id,unit,state,basis)
        DO UPDATE SET value=excluded.value,estimated=excluded.estimated,version=excluded.version,stale=0""",
        **key, v=after, e=int(estimated), n=version + 1)
    identity = uid()
    execute(c, """INSERT INTO stock_changes(id,household_id,food_id,unit,state,basis,mode,action,before_value,
        after_value,before_estimated,estimated,version,actor_id,created_at,reason,reverses_id)
        VALUES (:id,:h,:f,:u,:s,:b,:mode,:action,:before,:after,:be,:e,:v,:actor,:time,:reason,:rev)""",
        **key, id=identity, mode=mode, action=p.action, before=before, after=after, be=int(before_est),
        e=int(estimated), v=version + 1, actor=actor["id"], time=datetime.now(timezone.utc).isoformat(),
        reason=p.reason, rev=target["id"] if target else None)
    result = dict(id=identity, value=after, unit=unit, state=state, basis=basis, estimated=estimated, version=version + 1)
    if mode == "presence" and p.action == "recalibrate":
        result["alternatives"] = ["available", "low", "out", "unknown"]
    return result

"""Review and record a frozen cooking session in one request transaction."""

from dataclasses import asdict
from hashlib import sha256
import json

from fastapi import HTTPException
from sqlalchemy import select

from app.models import (
    InventoryItem,
    MealCompletion,
    PartialMealCompletion,
    PreparedEvent,
    PreparedStock,
    _utcnow,
)
from app.schemas.prepared_stock import PreparedUse
from app.services import prepared_stock
from app.services.inventory_math import ReqLine, StockRow, check_availability, deduct_calc
from app.services.prepared_stock import base_amount
from app.units import bucket_of, canon_unit, to_base


_UNSET = object()


def _requirements(session):
    groups = session.snapshot.get("requirements")
    if groups is None:
        from app.normalize import normalize_name
        groups = []
        identity = 0
        for dish in session.snapshot["dishes"]:
            lines = []
            for ingredient in dish["ingredients"]:
                identity += 1
                lines.append({"ingredient_id": identity, "item": ingredient["item"],
                    "normalized_name": normalize_name(ingredient["item"]),
                    "quantity": ingredient["quantity"], "unit": ingredient["unit"]})
            groups.append({"recipe_id": dish["recipe_id"], "title": dish["title"], "lines": lines})
    recorded = set(session.progress.get("recorded_components", []))
    excluded = {identity for component in session.snapshot.get("recordable", [])
                if component["key"] in recorded for identity in component["ingredient_ids"]}
    groups = [{**group, "lines": [line for line in group["lines"] if line["ingredient_id"] not in excluded]}
              for group in groups]
    return groups, [ReqLine(**row) for group in groups for row in group["lines"]]


def _stock(db):
    return [StockRow(row.id, row.match_name, row.unit_bucket, row.quantity_base)
            for row in db.scalars(select(InventoryItem).order_by(InventoryItem.id))]


def _parent_title(key, groups):
    position = json.loads(key)[0]
    return next((group["title"] for group in groups if group.get("position") == position), None)


def recordable_components(session, groups):
    if "recordable" in session.snapshot:
        return session.snapshot["recordable"]
    # Older sessions have only dish-level attribution. Keep their frozen inputs together.
    components = []
    from app.services.cooking_schedule import component_metadata
    dishes = session.snapshot["dishes"]
    metadata = component_metadata(dishes, session.snapshot.get("components"))
    if "requirements" not in session.snapshot:
        indices = list(range(len(dishes)))
    elif metadata is None:
        raise HTTPException(409, "This older session cannot identify its linked preparations.")
    else:
        indices = [index for index, parent in enumerate(metadata[0]) if parent is None]
    if len(indices) != len(groups):
        raise HTTPException(409, "This older session cannot identify its dish requirements.")
    for group, index in zip(groups, indices, strict=True):
        dish = dishes[index]
        source = dish.get("source", {})
        position = group.get("position", index)
        components.append({
            "key": f"dish:{index}", "parent_key": None, "title": group["title"],
            "label": f"{group['title']} (dish {position + 1})",
            "recipe_id": group["recipe_id"], "recipe_created_at": dish["recipe_created_at"],
            "yield_unit": source.get("yield_unit"),
            "expected_yield": (source["yield_quantity"] * dish["multiplier"]
                               if source.get("yield_quantity") and source.get("yield_unit") else None),
            "ingredient_ids": [line["ingredient_id"] for line in group["lines"]],
            "stock_keys": [line["key"] for line in session.snapshot.get("components", [])
                           if json.loads(line["key"])[0] == position],
        })
    return components


def remaining_stock_keys(session):
    if "recordable" not in session.snapshot:
        return None
    recorded = set(session.progress.get("recorded_components", []))
    excluded = {key for component in session.snapshot["recordable"] if component["key"] in recorded
                for key in component["stock_keys"]}
    return {line["key"] for line in session.snapshot.get("components", [])} - excluded


def _prepared_review_entry(
    db,
    remaining,
    *,
    key,
    title,
    unit,
    requested,
    stock_id,
    dish_title=None,
):
    """Build one prepared-stock review entry and decrement remaining preview stock."""
    stock = db.get(PreparedStock, stock_id) if stock_id else None
    bucket = bucket_of(unit)
    needed = base_amount(requested, unit)
    compatible = bool(stock and stock.unit_bucket == bucket)
    have = remaining.get(stock_id, stock.quantity_base if stock else 0)
    if compatible:
        remaining[stock_id] = max(0, have - needed)
    return {
        "key": key,
        "title": title,
        "unit": unit,
        "dish_title": dish_title,
        "requested": requested,
        "need_base": needed,
        "have_base": have,
        "base_unit": canon_unit(bucket),
        "compatible": compatible,
        "stock_id": stock_id,
    }


def consume_prepared_allocation(
    db,
    user,
    *,
    stock_id,
    title,
    unit,
    amount,
    key,
    request_key,
    dish_title=_UNSET,
):
    """Consume compatible prepared stock up to available balance and return an audit row."""
    stock = db.get(PreparedStock, stock_id) if stock_id else None
    bucket = bucket_of(unit)
    needed = base_amount(amount, unit)
    compatible = stock is not None and stock.unit_bucket == bucket
    before = stock.quantity_base if compatible else None
    taken = min(needed, before) if compatible else 0
    event_id = None
    if taken > 0:
        event = prepared_stock.consume_prepared(
            PreparedUse(
                request_key=request_key,
                stock_id=stock.id,
                amount=taken,
                unit=canon_unit(bucket),
            ),
            user,
            db,
        )
        event_id = event["event_id"]
    reason = (
        "ok"
        if taken == needed
        else "clamped to 0"
        if compatible
        else "incompatible or missing"
    )
    entry = {
        "key": key,
        "title": title,
        "unit": canon_unit(bucket),
        "requested": needed,
        "deducted": taken,
        "before": before,
        "after": stock.quantity_base if compatible else None,
        "event_id": event_id,
        "reason": reason,
    }
    if dish_title is not _UNSET:
        entry["dish_title"] = dish_title
    return entry


def review(session, db):
    groups, reqs = _requirements(session)
    available = check_availability(reqs, _stock(db))
    prepared = []
    stock_keys = remaining_stock_keys(session)
    used = session.progress.get("prepared_used", [])
    remaining = {}
    for line in session.snapshot.get("components", []):
        if (
            (stock_keys is not None and line["key"] not in stock_keys)
            or not line["used"]
            or line["key"] in used
        ):
            continue
        prepared.append(
            _prepared_review_entry(
                db,
                remaining,
                key=line["key"],
                title=line["title"],
                unit=line["unit"],
                requested=line["used"],
                stock_id=line["stock_id"],
                dish_title=_parent_title(line["key"], groups),
            )
        )
    lines = {line["ingredient_id"]: line for group in groups for line in group["lines"]}
    recorded = set(session.progress.get("recorded_components", []))
    pending = session.progress.get("pending_fresh", {})

    def factor(unit):
        converted = to_base(1, unit)
        return converted[0] if converted else 1

    components = [{**component,
                   "stock_keys": [*component["stock_keys"], *("fresh:" + key for key, value in pending.items()
                                  if value["parent_key"] == component["key"])],
                   "lines": [{**lines[i], "base_factor": factor(lines[i]["unit"])}
                             for i in component["ingredient_ids"] if i in lines]}
                  for component in recordable_components(session, groups) if component["key"] not in recorded]
    for key, line in pending.items():
        prepared.append(
            _prepared_review_entry(
                db,
                remaining,
                key="fresh:" + key,
                title=line["title"],
                unit=line["unit"],
                requested=line["amount"],
                stock_id=line["stock_id"],
            )
        )
    return {"session_id": session.id, "revision": session.revision,
            "components": components, "title": session.snapshot["title"], "dishes": groups,
            "availability": [asdict(line) for line in available], "prepared": prepared}


def _attributed(groups, deductions, deduct):
    """Allocate each group's actual draw to dishes in snapshot order."""
    actual = {}
    for entry in deductions:
        if entry["normalized_name"] and entry["deducted"] is not None:
            key = (entry["normalized_name"], bucket_of(entry["deducted_unit"]))
            actual[key] = actual.get(key, 0) + entry["deducted"]
    result = []
    for group in groups:
        lines = []
        for line in group["lines"]:
            bucket = bucket_of(line["unit"])
            value = line["quantity"]
            converted = to_base(value, line["unit"]) if value is not None else None
            needed = converted[0] if converted else value
            key = (line["normalized_name"], bucket)
            taken = min(needed, actual.get(key, 0)) if deduct and needed is not None else None
            if taken is not None:
                actual[key] = max(0, actual.get(key, 0) - taken)
            lines.append({**line, "requested_base": needed, "deducted_base": taken,
                          "base_unit": canon_unit(bucket)})
        result.append({**group, "lines": lines})
    return result


def apply_recording(session, groups, reqs, deduct, user, db, stock_keys=None):
    proposal = deduct_calc(reqs, _stock(db)) if deduct else None
    now = _utcnow()
    deductions = proposal.log_entries if proposal else []
    if proposal:
        for update in proposal.row_updates:
            row = db.get(InventoryItem, update.row_id)
            row.quantity_base = update.new_quantity_base
            row.updated_at = now

    prepared_used = set(session.progress.get("prepared_used", []))
    scoped_components = [
        line for line in session.snapshot.get("components", [])
        if stock_keys is None or line["key"] in stock_keys
    ]
    prepared_records = []
    for line in scoped_components:
        if line["key"] not in prepared_used:
            continue
        key_hash = sha256(line["key"].encode()).hexdigest()
        event = db.scalar(
            select(PreparedEvent).where(PreparedEvent.request_key == f"session:{session.id}:{key_hash}")
        )
        if event:
            amount = base_amount(line["used"], line["unit"])
            prepared_records.append({
                "title": line["title"],
                "dish_title": _parent_title(line["key"], groups),
                "unit": canon_unit(bucket_of(line["unit"])),
                "requested": amount,
                "deducted": amount,
                "before": None,
                "after": None,
                "event_id": event.id,
                "key": line["key"],
                "reason": "recorded earlier",
            })
    if deduct:
        for line in scoped_components:
            if not line["used"] or line["key"] in prepared_used:
                continue
            key_hash = sha256(line["key"].encode()).hexdigest()
            prepared_records.append(
                consume_prepared_allocation(
                    db,
                    user,
                    stock_id=line["stock_id"],
                    title=line["title"],
                    unit=line["unit"],
                    amount=line["used"],
                    key=line["key"],
                    request_key=f"completion:{session.id}:{key_hash}",
                    dish_title=_parent_title(line["key"], groups),
                )
            )

    return now, deductions, prepared_records


def complete(session, payload, user, db):
    prior = db.scalar(select(MealCompletion).where(MealCompletion.session_id == session.id))
    request = payload.model_dump(mode="json")
    if prior:
        if prior.request == request:
            return prior.result
        raise HTTPException(409, "This session has already been recorded.")
    if session.revision != payload.revision or session.progress["status"] not in ("active", "paused"):
        raise HTTPException(409, "This session changed on another device. Reload and try again.")
    if (db.scalar(select(MealCompletion).where(MealCompletion.request_key == str(payload.request_key)))
            or db.scalar(select(PartialMealCompletion).where(PartialMealCompletion.request_key == str(payload.request_key)))):
        raise HTTPException(409, "This completion identity was already used.")
    groups, reqs = _requirements(session)
    stock_keys = remaining_stock_keys(session)
    now, deductions, prepared_records = apply_recording(session, groups, reqs, payload.deduct, user, db, stock_keys)
    if payload.deduct:
        from app.services.partial_completion import apply_fresh_allocations
        pending = session.progress.get("pending_fresh", {})
        parents = {line["parent_key"] for line in pending.values()}
        _, fresh = apply_fresh_allocations(session, parents, pending, user, db)
        prepared_records.extend(fresh)

    record = MealCompletion(session_id=session.id, request_key=str(payload.request_key),
        request=request, created_by_id=user.id, created_at=now)
    db.add(record)
    db.flush()
    result = {"id": record.id, "session_id": session.id, "title": session.snapshot["title"],
              "meal_id": session.snapshot.get("meal_id"), "deducted": payload.deduct,
              "created_at": now.isoformat(), "dishes": _attributed(groups, deductions, payload.deduct), "deductions": deductions,
              "prepared": prepared_records, "prepared_used": session.progress.get("prepared_used", [])}
    record.result = result
    session.progress = {**session.progress, "status": "completed", "completion_id": record.id}
    session.revision += 1
    session.updated_at = now
    db.flush()
    return result

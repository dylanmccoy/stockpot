"""Review and record a frozen cooking session in one request transaction."""

from dataclasses import asdict
from hashlib import sha256
import json

from fastapi import HTTPException
from sqlalchemy import select

from app.models import InventoryItem, MealCompletion, PreparedEvent, PreparedStock, _utcnow
from app.services.inventory_math import ReqLine, StockRow, check_availability, deduct_calc
from app.units import bucket_of, canon_unit
from app.services.prepared_stock import base_amount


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
    return groups, [ReqLine(**row) for group in groups for row in group["lines"]]


def _stock(db):
    return [StockRow(row.id, row.match_name, row.unit_bucket, row.quantity_base)
            for row in db.scalars(select(InventoryItem).order_by(InventoryItem.id))]


def _parent_title(key, groups):
    position = json.loads(key)[0]
    return next((group["title"] for group in groups if group.get("position") == position), None)


def review(session, db):
    groups, reqs = _requirements(session)
    available = check_availability(reqs, _stock(db))
    prepared = []
    used = session.progress.get("prepared_used", [])
    remaining = {}
    for line in session.snapshot.get("components", []):
        if not line["used"] or line["key"] in used:
            continue
        row = db.get(PreparedStock, line["stock_id"])
        needed = base_amount(line["used"], line["unit"])
        have = remaining.get(line["stock_id"], row.quantity_base if row else 0)
        compatible = bool(row and row.unit_bucket == bucket_of(line["unit"]))
        prepared.append({"key": line["key"], "title": line["title"], "unit": line["unit"],
                         "dish_title": _parent_title(line["key"], groups),
                         "requested": line["used"], "need_base": needed, "have_base": have,
                         "base_unit": canon_unit(bucket_of(line["unit"])),
                         "compatible": compatible, "stock_id": line["stock_id"]})
        remaining[line["stock_id"]] = max(0, have - needed) if compatible else have
    return {"session_id": session.id, "revision": session.revision,
            "title": session.snapshot["title"], "dishes": groups,
            "availability": [asdict(line) for line in available], "prepared": prepared}


def _attributed(groups, deductions, deduct):
    """Allocate each group's actual draw to dishes in snapshot order."""
    from app.units import to_base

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


def complete(session, payload, user, db):
    prior = db.scalar(select(MealCompletion).where(MealCompletion.session_id == session.id))
    request = payload.model_dump(mode="json")
    if prior:
        if prior.request == request:
            return prior.result
        raise HTTPException(409, "This session has already been recorded.")
    if session.revision != payload.revision or session.progress["status"] not in ("active", "paused"):
        raise HTTPException(409, "This session changed on another device. Reload and try again.")
    if db.scalar(select(MealCompletion).where(MealCompletion.request_key == str(payload.request_key))):
        raise HTTPException(409, "This completion identity was already used.")
    groups, reqs = _requirements(session)
    proposal = deduct_calc(reqs, _stock(db)) if payload.deduct else None
    now = _utcnow()
    deductions = proposal.log_entries if proposal else []
    if proposal:
        for update in proposal.row_updates:
            row = db.get(InventoryItem, update.row_id)
            row.quantity_base = update.new_quantity_base
            row.updated_at = now

    prepared_records = []
    for line in session.snapshot.get("components", []):
        if line["key"] not in session.progress.get("prepared_used", []):
            continue
        key = sha256(line["key"].encode()).hexdigest()
        event = db.scalar(select(PreparedEvent).where(PreparedEvent.request_key == f"session:{session.id}:{key}"))
        if event:
            amount = base_amount(line["used"], line["unit"])
            prepared_records.append({"title": line["title"], "dish_title": _parent_title(line["key"], groups),
                "unit": canon_unit(bucket_of(line["unit"])),
                "requested": amount, "deducted": amount, "before": None, "after": None,
                "event_id": event.id, "key": line["key"], "reason": "recorded earlier"})
    if payload.deduct:
        from app.services.prepared_stock import consume_prepared
        from app.schemas.prepared_stock import PreparedUse

        for line in session.snapshot.get("components", []):
            if not line["used"] or line["key"] in session.progress.get("prepared_used", []):
                continue
            stock = db.get(PreparedStock, line["stock_id"])
            bucket = bucket_of(line["unit"])
            needed = base_amount(line["used"], line["unit"])
            compatible = stock is not None and stock.unit_bucket == bucket
            before = stock.quantity_base if compatible else None
            taken = min(needed, before) if compatible else 0
            event_id = None
            if taken > 0:
                key = sha256(line["key"].encode()).hexdigest()
                event = consume_prepared(PreparedUse(request_key=f"completion:{session.id}:{key}",
                    stock_id=line["stock_id"], amount=taken,
                    unit=canon_unit(bucket)), user, db)
                event_id = event["event_id"]
            prepared_records.append({"title": line["title"], "dish_title": _parent_title(line["key"], groups),
                "unit": canon_unit(bucket),
                "requested": needed, "deducted": taken, "before": before,
                "after": stock.quantity_base if compatible else None, "event_id": event_id,
                "key": line["key"], "reason": "ok" if taken == needed else
                    "clamped to 0" if compatible else "incompatible or missing" })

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

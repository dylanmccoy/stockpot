"""Record selected frozen components and their yield in one transaction."""

from math import isfinite

from fastapi import HTTPException
from sqlalchemy import select

from app.models import MealCompletion, PartialMealCompletion, PreparedStock, _utcnow
from app.services.meal_completion import (
    _attributed, _requirements, apply_recording, recordable_components,
)
from app.services.inventory_math import ReqLine
from app.services.prepared_stock import _record, base_amount, consume_prepared
from app.schemas.prepared_stock import PreparedUse
from app.units import bucket_of, canon_unit


def _credit(component, selection, session, user, db):
    actual, used, retained = selection.actual, selection.used_now, selection.retained
    if actual is None and used is None and retained is None:
        return None
    if (not component["yield_unit"] or actual is None or used is None or retained is None
            or used + retained > actual + 1e-9):
        raise HTTPException(422, "Yield requires compatible units and used plus retained cannot exceed actual.")
    unit = component["yield_unit"]
    bucket = bucket_of(unit)
    amount = base_amount(retained, unit)
    stock = None
    if amount > 0:
        stock = db.scalar(select(PreparedStock).where(
            PreparedStock.recipe_id == component["recipe_id"],
            PreparedStock.recipe_created_at == component["recipe_created_at"],
            PreparedStock.unit_bucket == bucket,
        ))
        if stock is None:
            stock = PreparedStock(recipe_id=component["recipe_id"],
                recipe_created_at=component["recipe_created_at"], title=component["title"],
                unit_bucket=bucket, display_unit=unit, quantity_base=0)
            db.add(stock)
        stock.quantity_base += amount
        db.flush()
    data = {"kind": "session_yield", "request_key": f"partial-yield:{session.id}:{component['key']}",
            "recipe_id": component["recipe_id"], "actual": actual, "used_now": used,
            "retained": retained, "unit": unit}
    _record(db, user, stock, data)
    return {"key": component["key"], "title": component.get("label", component["title"]), "unit": unit,
            "actual": actual, "used_now": used, "retained": retained,
            "stock_id": stock.id if stock else None}


def apply_fresh_allocations(session, parent_keys, pending, user, db):
    """Use retained output when its parent is recorded, without charging raw inputs again."""
    remaining, records = {}, []
    for key, line in pending.items():
        if line["parent_key"] not in parent_keys:
            remaining[key] = line
            continue
        stock = db.get(PreparedStock, line["stock_id"]) if line["stock_id"] else None
        bucket = bucket_of(line["unit"])
        needed = base_amount(line["amount"], line["unit"])
        compatible = bool(stock and stock.unit_bucket == bucket)
        before = stock.quantity_base if compatible else None
        taken = min(needed, before) if compatible else 0
        event_id = None
        if taken > 0:
            from hashlib import sha256
            event = consume_prepared(PreparedUse(
                request_key=f"fresh:{session.id}:{sha256(key.encode()).hexdigest()}",
                stock_id=stock.id, amount=taken, unit=canon_unit(bucket)), user, db)
            event_id = event["event_id"]
        records.append({"key": "fresh:" + key, "title": line["title"],
            "unit": canon_unit(bucket), "requested": needed, "deducted": taken,
            "before": before, "after": stock.quantity_base if compatible else None,
            "event_id": event_id, "reason": "ok" if taken == needed else "clamped to 0" if compatible else "incompatible or missing"})
    return remaining, records


def record_partial(session, payload, user, db):
    request = payload.model_dump(mode="json")
    prior = db.scalar(select(PartialMealCompletion).where(
        PartialMealCompletion.request_key == str(payload.request_key)))
    if prior:
        if prior.session_id == session.id and prior.request == request:
            return {**prior.result, "session_id": prior.session_id}
        raise HTTPException(409, "This recording identity was already used.")
    if db.scalar(select(MealCompletion).where(MealCompletion.request_key == str(payload.request_key))):
        raise HTTPException(409, "This recording identity was already used.")
    if session.revision != payload.revision or session.progress["status"] not in ("active", "paused"):
        raise HTTPException(409, "This session changed on another device. Reload and try again.")
    groups, _ = _requirements(session)
    components = recordable_components(session, groups)
    if "recordable" not in session.snapshot:
        session.snapshot = {**session.snapshot, "recordable": components}
    by_key = {component["key"]: component for component in components}
    recorded = set(session.progress.get("recorded_components", []))
    selected = {entry.key: entry for entry in payload.components}
    if len(selected) != len(payload.components) or selected.keys() - by_key.keys():
        raise HTTPException(422, "Choose distinct components from this session.")
    if recorded.intersection(selected):
        raise HTTPException(409, "A selected component was already recorded.")
    for component in components:
        if component["parent_key"] in selected and component["key"] not in selected and component["key"] not in recorded:
            raise HTTPException(422, "Record linked preparations before their parent.")
    lines = {line["ingredient_id"]: line for group in groups for line in group["lines"]}
    selected_groups = []
    stock_keys = set()
    for key, entry in selected.items():
        component = by_key[key]
        if set(entry.quantities) != set(component["ingredient_ids"]):
            raise HTTPException(422, "Review every input for the selected component.")
        actual_lines = []
        for identity, quantity in entry.quantities.items():
            if quantity is not None and (not isfinite(quantity) or quantity < 0):
                raise HTTPException(422, "Input quantities must be finite and nonnegative.")
            if quantity is None and lines[identity]["quantity"] is not None:
                raise HTTPException(422, "Enter a quantity for each measured input.")
            actual_lines.append({**lines[identity], "quantity": quantity})
        selected_groups.append({"position": component.get("position"), "recipe_id": component["recipe_id"], "title": component.get("label", component["title"]),
                                "lines": actual_lines})
        stock_keys.update(component["stock_keys"])
    reqs = [ReqLine(**line) for group in selected_groups for line in group["lines"]]
    now, deductions, prepared = apply_recording(session, selected_groups, reqs, payload.deduct, user, db, stock_keys)
    yields = []
    pending = dict(session.progress.get("pending_fresh", {}))
    for key, entry in selected.items():
        audit = _credit(by_key[key], entry, session, user, db)
        if audit:
            yields.append(audit)
            component = by_key[key]
            needed = max(0, (component["expected_yield"] or 0) - audit["used_now"])
            if component["parent_key"] and needed > 0:
                pending[key] = {"parent_key": component["parent_key"], "stock_id": audit["stock_id"],
                                "amount": needed, "unit": audit["unit"], "title": component["title"]}
    if payload.deduct:
        pending, fresh = apply_fresh_allocations(session, set(selected), pending, user, db)
        prepared.extend(fresh)
    else:
        pending = {key: line for key, line in pending.items() if line["parent_key"] not in selected}
    record = PartialMealCompletion(session_id=session.id, request_key=str(payload.request_key),
                                   request=request, created_by_id=user.id, created_at=now)
    db.add(record)
    db.flush()
    result = {"id": record.id, "session_id": session.id, "title": session.snapshot["title"],
              "meal_id": session.snapshot.get("meal_id"), "deducted": payload.deduct,
              "created_at": now.isoformat(), "dishes": _attributed(selected_groups, deductions, payload.deduct),
              "deductions": deductions, "prepared": prepared, "prepared_used": session.progress.get("prepared_used", []),
              "partial": True, "yields": yields}
    record.result = result
    session.progress = {**session.progress, "recorded_components": sorted(recorded | selected.keys()),
                        "pending_fresh": pending}
    session.revision += 1
    session.updated_at = now
    db.flush()
    return result

"""Plan prepared component use without changing inventory during previews."""

import json
from math import isclose, isfinite

from fastapi import HTTPException
from sqlalchemy import select

from app.models import PreparedStock
from app.normalize import normalize_name
from app.services.inventory_math import ReqLine
from app.units import bucket_of, to_base


def base_amount(amount, unit):
    converted = to_base(amount, unit)
    value = converted[0] if converted else amount
    if not isfinite(value):
        raise HTTPException(422, "Quantity is out of range")
    return value


class PreparedPlan:
    """One allocation pool shared by all dishes in a working plan."""

    def __init__(self, db, choices=None):
        self.choices = choices or {}
        self.used_choices = set()
        self.lines = []
        self.stock = list(db.scalars(select(PreparedStock).order_by(PreparedStock.id)))
        self.remaining = {row.id: row.quantity_base for row in self.stock}

    def allocate(self, recipe, path, amount):
        key = json.dumps(path, separators=(",", ":"), ensure_ascii=False)
        self.used_choices.add(key)
        choice = self.choices.get(key)
        mode = choice.mode if choice else "stock_first"
        unit = recipe.yield_unit
        bucket = bucket_of(unit)
        needed = base_amount(amount, unit)
        matching = [row for row in self.stock if row.recipe_id == recipe.id
                    and row.recipe_created_at == recipe.created_at.isoformat()]
        compatible = next((row for row in matching if row.unit_bucket == bucket), None)
        available = self.remaining[compatible.id] if compatible else 0
        incompatible = any(row.unit_bucket != bucket and self.remaining[row.id] > 0
                           for row in matching)
        used = 0 if mode == "make_all" else min(needed, available)
        if choice and choice.use_amount is not None and mode != "make_all":
            used = base_amount(choice.use_amount, unit)
            if used > min(needed, available) + 1e-8:
                raise HTTPException(409, "Prepared stock changed. Review the allocation.")
            used = min(used, needed, available)
        if isclose(used, needed, rel_tol=1e-12, abs_tol=0):
            used = needed
        if compatible:
            self.remaining[compatible.id] = max(0, self.remaining[compatible.id] - used)
        scale = needed / amount
        used_amount = amount if used == needed else used / scale
        balance = max(0, amount - used_amount)
        purchase = balance if mode == "buy_balance" else 0
        make = 0 if mode == "buy_balance" else balance
        self.lines.append({
            "key": key, "title": recipe.title, "recipe_id": recipe.id,
            "unit": unit, "required": amount, "available": available / scale,
            "used": used_amount, "make": make, "purchase": purchase,
            "mode": mode, "incompatible_stock": incompatible,
            "steps": recipe.steps if make else [],
            "stock_id": compatible.id if compatible and used else None,
        })
        return make, purchase

    def validate_choices(self):
        if self.choices.keys() - self.used_choices:
            raise HTTPException(409, "A component allocation changed. Review the plan.")

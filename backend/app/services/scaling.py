"""Scale authored quantities before rounding for display."""
from fractions import Fraction
from math import ceil


def batch_count(multiplier: float, capacity: float) -> int:
    return max(1, ceil(Fraction(str(multiplier)) / Fraction(str(capacity))))


def scale(value: float | None, multiplier: float, rule: dict | None = None) -> float | None:
    if value is None:
        return None
    rule = rule or {}
    mode = rule.get("mode", "linear")
    if mode == "fixed":
        return value
    if mode == "adjusted":
        return value * multiplier ** rule.get("exponent", 1)
    if mode == "batch":
        capacity = rule.get("capacity", 1)
        return value * batch_count(multiplier, capacity) / batch_count(1, capacity)
    return value * multiplier


def scale_action(action: dict, multiplier: float) -> dict:
    result = dict(action)
    rule = action.get("scaling") or {}
    result["output_quantity"] = scale(action.get("output_quantity"), multiplier, rule.get("output"))
    capacity = rule.get("batch_capacity")
    result["batch_count"] = batch_count(multiplier, capacity) if capacity else 1
    for field, key in (("active_minutes", "active"), ("passive_minutes", "passive")):
        value = scale(action.get(field), multiplier, rule.get(key) or {"mode": "fixed"})
        result[field] = round(value) if value is not None else None
    for change in sorted(rule.get("changes", []), key=lambda c: c["from_multiplier"]):
        if multiplier >= change["from_multiplier"]:
            for field in ("temperature", "equipment"):
                if change.get(field) is not None:
                    result[field] = change[field]
    return result

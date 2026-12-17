"""Validate portions against the single authoritative quantity of each source."""

from collections import defaultdict
from math import isclose, isfinite

from app.units import bucket_of, to_base


def _calculate(ingredients, steps) -> tuple[list[str], list[dict]]:
    sources = {("ingredient", row.id): (row.quantity, row.unit, row.item)
               for row in ingredients}
    for step in steps:
        data = step.action.data if step.action else {}
        if data.get("output_name"):
            sources[("result", step.id)] = (
                data.get("output_quantity"), data.get("output_unit"), data["output_name"]
            )

    uses = defaultdict(list)
    for step in steps:
        data = step.action.data if step.action else {}
        allocations = {(a["source"], a["source_id"]): a
                       for a in data.get("allocations", [])}
        for kind, ids in (("ingredient", data.get("ingredient_ids", [])),
                          ("result", data.get("input_step_ids", []))):
            for identity in ids:
                key = (kind, identity)
                uses[key].append((step.id, allocations.get(key)))

    issues, balances = [], []
    for key, entries in uses.items():
        if not any(entry is not None for _, entry in entries):
            continue
        total, unit, name = sources.get(key, (None, None, "Unknown source"))
        if total is None:
            if any(entry is not None and entry["mode"] != "to_taste" for _, entry in entries):
                issues.append(f"{name}: unmeasured sources must remain to taste.")
            continue
        base = to_base(total, unit)
        factor = base[0] / total if base else 1.0
        total_base = total * factor
        portions = []
        remainder_count = 0
        for step_id, entry in entries:
            if entry is None:
                portions.append((step_id, None, total_base, False))
                continue
            mode, amount = entry["mode"], entry.get("amount")
            if mode == "remainder":
                remainder_count += 1
                portions.append((step_id, entry, None, True))
            elif mode == "to_taste":
                issues.append(f"{name}: measured sources cannot be allocated to taste.")
            elif amount is None or not isfinite(amount) or amount <= 0:
                issues.append(f"{name}: enter a positive allocation.")
            elif mode == "proportion":
                portions.append((step_id, entry, total_base * amount, False))
            else:
                allocated_unit = entry.get("unit") or unit
                if bucket_of(allocated_unit) != bucket_of(unit):
                    issues.append(f"{name}: allocation units are incompatible.")
                    continue
                converted = to_base(amount, allocated_unit)
                portions.append((step_id, entry, converted[0] if converted else amount, False))
        assigned = sum(amount for _, _, amount, _ in portions if amount is not None)
        if remainder_count > 1:
            issues.append(f"{name}: only one remainder is allowed.")
        if assigned > total_base and not isclose(assigned, total_base, rel_tol=1e-9):
            issues.append(f"{name}: allocations exceed the total.")
        elif not remainder_count and not isclose(assigned, total_base, rel_tol=1e-9):
            issues.append(f"{name}: quantity remains unassigned.")

        remainder = max(0.0, total_base - assigned)
        spent = 0.0
        for step_id, entry, amount, is_remainder in portions:
            spent += remainder if is_remainder else amount
            if entry is not None:
                balances.append({"step_id": step_id, "source": key[0], "source_id": key[1],
                                 "remaining": max(0.0, (total_base - spent) / factor), "unit": unit})
    return list(dict.fromkeys(issues)), balances


def allocation_issues(ingredients, steps) -> list[str]:
    """Report incomplete divisions without preventing ordinary recipe saves."""
    return _calculate(ingredients, steps)[0]


def allocation_balances(ingredients, steps) -> list[dict]:
    """Show the remaining quantity after each explicit use in recipe order."""
    return _calculate(ingredients, steps)[1]

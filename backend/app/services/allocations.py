"""Validate divided quantities against their single authoritative source totals."""

from collections import defaultdict
from math import isclose, isfinite

from app.units import bucket_of, to_base


def allocation_issues(ingredients, steps) -> list[str]:
    """Report incomplete divisions without preventing ordinary recipe saves."""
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
                uses[key].append(allocations.get(key))
    issues = []
    for key, entries in uses.items():
        if not any(entry is not None for entry in entries):
            continue
        total, unit, name = sources.get(key, (None, None, "Unknown source"))
        if total is None:
            if any(entry is None or entry["mode"] != "to_taste" for entry in entries):
                issues.append(f"{name}: unmeasured sources must remain to taste.")
            continue
        base = to_base(total, unit)
        total_base = base[0] if base else total
        assigned = 0.0
        remainders = 0
        for entry in entries:
            if entry is None:
                assigned += total_base
                continue
            mode, amount = entry["mode"], entry.get("amount")
            if mode == "remainder":
                remainders += 1
            elif mode == "to_taste":
                issues.append(f"{name}: measured sources cannot be allocated to taste.")
            elif amount is None or not isfinite(amount) or amount <= 0:
                issues.append(f"{name}: enter a positive allocation.")
            elif mode == "proportion":
                assigned += total_base * amount
            else:
                allocated_unit = entry.get("unit") or unit
                if bucket_of(allocated_unit) != bucket_of(unit):
                    issues.append(f"{name}: allocation units are incompatible.")
                    continue
                converted = to_base(amount, allocated_unit)
                assigned += converted[0] if converted else amount
        if remainders > 1:
            issues.append(f"{name}: only one remainder is allowed.")
        if assigned > total_base and not isclose(assigned, total_base, rel_tol=1e-9):
            issues.append(f"{name}: allocations exceed the total.")
        elif not remainders and not isclose(assigned, total_base, rel_tol=1e-9):
            issues.append(f"{name}: quantity remains unassigned.")
    return list(dict.fromkeys(issues))


def allocation_balances(ingredients, steps) -> list[dict]:
    """Show the quantity remaining after each explicit use in recipe order."""
    sources = {("ingredient", row.id): (row.quantity, row.unit)
               for row in ingredients}
    for step in steps:
        data = step.action.data if step.action else {}
        if data.get("output_name"):
            sources[("result", step.id)] = (data.get("output_quantity"), data.get("output_unit"))
    spent = defaultdict(float)
    balances = []
    for step in steps:
        data = step.action.data if step.action else {}
        allocations = {(a["source"], a["source_id"]): a for a in data.get("allocations", [])}
        for kind, ids in (("ingredient", data.get("ingredient_ids", [])),
                          ("result", data.get("input_step_ids", []))):
            for identity in ids:
                key = (kind, identity)
                total, unit = sources.get(key, (None, None))
                if total is None:
                    continue
                entry = allocations.get(key)
                base = to_base(total, unit)
                factor = base[0] / total if base else 1.0
                total_base = total * factor
                if entry is None or entry["mode"] == "remainder":
                    spent[key] = total_base
                elif entry["mode"] == "proportion":
                    spent[key] += total_base * entry["amount"]
                elif entry["mode"] == "amount":
                    entry_unit = entry.get("unit") or unit
                    if bucket_of(entry_unit) != bucket_of(unit):
                        continue
                    converted = to_base(entry["amount"], entry_unit)
                    spent[key] += converted[0] if converted else entry["amount"]
                if entry is not None:
                    balances.append({"step_id": step.id, "source": kind, "source_id": identity,
                                     "remaining": max(0.0, (total_base - spent[key]) / factor),
                                     "unit": unit})
    return balances

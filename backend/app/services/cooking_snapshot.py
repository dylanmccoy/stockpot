"""Resolve structured action quantities and links for an immutable cooking snapshot."""

from app.services.recipe_choices import resolve_ingredients
from app.units import bucket_of, to_base


def _fraction(amount, unit, total, total_unit):
    """Express an allocation as a fraction of its original ingredient."""
    if not total:
        return None
    if bucket_of(unit) != bucket_of(total_unit):
        return None
    allocated = to_base(amount, unit)
    whole = to_base(total, total_unit)
    if allocated and whole:
        return allocated[0] / whole[0]
    return amount / total


def resolve_snapshot_actions(recipe, selections, multiplier, step_ids, actions):
    selected = {row.source.id: row for row in resolve_ingredients(recipe, selections)}
    original = {row.id: row for row in recipe.ingredients}
    visible_steps = set(step_ids)
    result = []
    for action in actions:
        if action is None:
            result.append(None)
            continue
        action = dict(action)
        action["input_step_ids"] = [i for i in action["input_step_ids"] if i in visible_steps]
        action["prerequisite_step_ids"] = [
            i for i in action["prerequisite_step_ids"] if i in visible_steps
        ]
        allocations = []
        for allocation in action["allocations"]:
            allocation = dict(allocation)
            identity = allocation["source_id"]
            if allocation["source"] == "result":
                if identity not in visible_steps:
                    continue
            else:
                if identity not in selected:
                    continue
                chosen, source = selected[identity], original[identity]
                if (chosen.item, chosen.quantity, chosen.unit) != (source.item, source.quantity, source.unit):
                    if allocation["mode"] == "amount" and allocation["amount"] is not None:
                        fraction = _fraction(
                            allocation["amount"], allocation["unit"] or source.unit,
                            source.quantity, source.unit,
                        )
                        if fraction is None or chosen.quantity is None:
                            allocation.update(mode="to_taste", amount=None, unit=None)
                        else:
                            allocation.update(amount=chosen.quantity * fraction * multiplier, unit=chosen.unit)
                        allocations.append(allocation)
                        continue
                    if chosen.quantity is None and allocation["mode"] in ("proportion", "remainder"):
                        allocation.update(mode="to_taste", amount=None, unit=None)
            if allocation["mode"] == "amount" and allocation["amount"] is not None:
                allocation["amount"] *= multiplier
            allocations.append(allocation)
        action["allocations"] = allocations
        if action.get("output_quantity") is not None:
            action["output_quantity"] *= multiplier
        result.append(action)
    return result

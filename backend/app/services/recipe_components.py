"""Resolve linked recipes into planned batches and ingredient requirements."""

from collections import defaultdict
from dataclasses import replace
from datetime import datetime
from math import isfinite

from fastapi import HTTPException

from app.models import Recipe, RecipeComposition
from app.services.recipe_choices import recipe_requirements
from app.units import bucket_of, to_base


def _reference(db, link):
    recipe = db.get(Recipe, link["recipe_id"])
    created = datetime.fromisoformat(link["recipe_created_at"])
    return recipe if recipe and recipe.created_at == created else None


def save_composition(db, recipe, payload):
    """Preserve omitted fields for older clients and validate new references."""
    fields = payload.model_fields_set
    if not fields.intersection({"yield_quantity", "yield_unit", "components"}):
        return
    old = recipe.composition
    links = ([link.model_dump(mode="json") for link in payload.components]
             if "components" in fields else list(recipe.components))
    previous = {(link["recipe_id"], link["recipe_created_at"]) for link in recipe.components}
    batches = {}
    for link in links:
        identity = (link["recipe_id"], link["recipe_created_at"])
        # Parse timestamps before comparing, allowing equivalent UTC spellings.
        target = _reference(db, link)
        if not target and identity not in previous:
            raise HTTPException(422, "A linked recipe is unavailable")
        batch = link["batch"].strip()
        if batch in batches and batches[batch] != identity:
            raise HTTPException(422, "A batch must reference one recipe")
        batches[batch] = identity
        link["batch"] = batch
        pending = [target] if target else []
        seen = set()
        while pending:
            current = pending.pop()
            if current.id == recipe.id:
                raise HTTPException(422, "Recursive recipe links are not allowed")
            if current.id in seen:
                continue
            seen.add(current.id)
            pending.extend(child for entry in current.components
                           if (child := _reference(db, entry)) is not None)
    if old is None and not links and not payload.yield_quantity and not payload.yield_unit:
        return
    if old is None:
        old = RecipeComposition()
        recipe.composition = old
    if "yield_quantity" in fields:
        old.yield_quantity = payload.yield_quantity
    if "yield_unit" in fields:
        old.yield_unit = payload.yield_unit
    old.components = links


def _amount_in_yield_units(amount, unit, yield_unit):
    if bucket_of(unit) != bucket_of(yield_unit):
        return None
    source, target = to_base(amount, unit), to_base(1, yield_unit)
    if source and target:
        return source[0] / target[0]
    return amount


def component_plan(db, recipe, multiplier=1, selections=None, prepared=None, prefix=(), ownership=None):
    """Return planned batches, issues and raw requirements, preserving provenance."""
    requirements, batches, issues, repairs = [], [], [], []
    next_id = 0
    visited = 0

    def problem(message, owner):
        issues.append(message)
        repairs.append({"recipe_id": owner.id, "message": message})

    def visit(current, factor, path, choices, parent_batch_index=None):
        nonlocal next_id, visited
        visited += 1
        if visited > 1000 or len(path) > 64:
            if not any("too large" in issue for issue in issues):
                problem("Linked recipe plan is too large. Reduce nesting or batches.", current)
            return
        for line in recipe_requirements(current, factor, choices):
            if path:
                next_id += 1
                line = replace(line, ingredient_id=-next_id)
            requirements.append(line)
            if ownership is not None:
                ownership["lines"].append(parent_batch_index)
        grouped = defaultdict(list)
        for link in current.components:
            grouped[link["batch"]].append(link)
        for name, uses in grouped.items():
            target = _reference(db, uses[0])
            label = " / ".join((*path, name))
            if target is None:
                problem(f"{label}: linked recipe is unavailable", current)
                continue
            if target.id in ancestry:
                problem(f"{label}: recursive recipe link", current)
                continue
            if not target.yield_quantity or not target.yield_unit:
                problem(f"{label}: {target.title} needs a yield and unit", target)
                continue
            amounts = [_amount_in_yield_units(link["amount"], link.get("unit"),
                                              target.yield_unit) for link in uses]
            if any(amount is None for amount in amounts):
                problem(f"{label}: incompatible units for {target.title}", current)
                continue
            # Combine uses before scaling the linked recipe to their total yield.
            count = sum(amounts) / target.yield_quantity
            if not isfinite(count * factor) or count * factor <= 0:
                problem(f"{label}: required scale is out of range", current)
                continue
            if visited >= 1000:
                if not any("too large" in issue for issue in issues):
                    problem("Linked recipe plan is too large. Reduce nesting or batches.", current)
                break
            required = sum(amounts) * factor
            make = required
            if prepared is not None:
                make, _ = prepared.allocate(target, [*prefix, *path, name], required)
                if ownership is not None:
                    ownership["stock"].append((prepared.lines[-1]["key"], parent_batch_index))
            if make <= 0:
                continue
            make_factor = make / target.yield_quantity
            batch_index = len(batches)
            batches.append({"path": label, "parent_batch_index": parent_batch_index,
                            "recipe_id": target.id, "title": target.title,
                            "steps": target.steps, "yield_quantity": target.yield_quantity,
                            "yield_unit": target.yield_unit, "required_amount": make,
                            "multiplier": make_factor})
            ancestry.add(target.id)
            visit(target, make_factor, (*path, name), {}, batch_index)
            ancestry.remove(target.id)

    ancestry = {recipe.id}
    visit(recipe, multiplier, (), selections or {})
    return requirements, batches, issues, repairs


def planned_requirements(db, recipe, multiplier, selections, prepared=None, prefix=()):
    """Resolve requirements for one recipe and raise ``409`` if its component plan has issues."""
    requirements, _, issues, _ = component_plan(
        db, recipe, multiplier, selections, prepared, prefix
    )
    if issues:
        raise HTTPException(409, detail="; ".join(issues))
    return requirements


def expanded_requirements(db, recipe, multiplier, selections):
    return planned_requirements(db, recipe, multiplier, selections)

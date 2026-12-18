"""Resolve author options once for every working recipe calculation."""

from dataclasses import dataclass
import re

from fastapi import HTTPException

from app.normalize import normalize_name
from app.schemas.recipe import RecipeIngredientRead, ResolvedRecipe
from app.services.inventory_math import ReqLine
from app.units import bucket_of, to_base
from app.services.scaling import scale, scale_action


@dataclass(frozen=True)
class SelectedIngredient:
    source: object
    item: str
    quantity: float | None
    unit: str | None

    def requirement(self, multiplier: float) -> ReqLine:
        return ReqLine(
            self.source.id, self.item, normalize_name(self.item),
            scale(self.quantity, multiplier, self.source.scaling), self.unit,
        )


def resolve_ingredients(recipe, selections):
    by_id = {row.id: row for row in recipe.ingredients}
    if not set(selections) <= set(by_id):
        raise HTTPException(status_code=422, detail="Selection refers to an unknown ingredient")
    result = []
    for row in recipe.ingredients:
        default = (row.default_alternative or -1) if row.default_included else None
        choice = selections.get(row.id, default)
        if choice is None:
            if not row.optional:
                raise HTTPException(status_code=422, detail="Only optional ingredients can be omitted")
        elif choice == -1:
            result.append(SelectedIngredient(row, row.item, row.quantity, row.unit))
        else:
            alt = next((alt for alt in row.alternatives if alt["id"] == choice), None)
            if alt is None:
                raise HTTPException(status_code=422, detail="Selection refers to an unknown alternative")
            result.append(SelectedIngredient(row, alt["item"], alt.get("quantity"), alt.get("unit")))
    return result


def recipe_requirements(recipe, multiplier, selections):
    return [row.requirement(multiplier) for row in resolve_ingredients(recipe, selections)]


def _instruction(text, rows, selected):
    """Rewrite only the occurrences used by this action, including explicit amounts."""
    groups = {}
    for row in rows:
        groups.setdefault(row.item.casefold(), []).append(row)
    names = sorted(groups, key=len, reverse=True)
    if not names:
        return text
    pattern = re.compile(
        r"(?<!\w)(?:" + "|".join(
            f"(?P<n{i}>{re.escape(groups[name][0].item)})" for i, name in enumerate(names)
        ) + r")(?!\w)", re.IGNORECASE,
    )
    parts, cursor, ambiguous = [], 0, set()
    for match in pattern.finditer(text):
        candidates = groups[names[int(match.lastgroup[1:])]]
        if len(candidates) > 1:
            choices = [(selected.get(row.id).item if row.id in selected else None) for row in candidates]
            if len(set(choices)) > 1:
                ambiguous.update(row.id for row in candidates)
                continue
        source = candidates[0]
        chosen = selected.get(source.id)
        before = text[cursor:match.start()]
        after = text[match.end():]
        if chosen is None:
            # Remove a standalone garnish or a joined ingredient from the instruction.
            if re.fullmatch(r"\s*(?:add|garnish|sprinkle|top|finish)(?:\s+with)?\s*", text[:match.start()], re.I) and re.fullmatch(r"[.!]?\s*", after):
                return ""
            before = re.sub(r"\s+(?:with|and)\s*$", "", before, flags=re.I)
            after_join = re.match(r"\s+and\s+", after, re.I)
            if after_join:
                cursor = match.end() + after_join.end()
            else:
                cursor = match.end()
            parts.append(before)
            continue
        if (chosen.item, chosen.quantity, chosen.unit) != (source.item, source.quantity, source.unit):
            # A written amount for the original is adjusted to the alternative's
            # amount, retaining the fraction used when a step divides the input.
            unit = re.escape(source.unit or "")
            amount_pattern = r"(?<![\w.])(\d+(?:\.\d+)?)\s*" + (unit + r"\s+" if unit else r"\s+") + r"(?:of\s+)?$"
            amount = re.search(amount_pattern, before, re.I)
            if amount and source.quantity:
                prefix = before[:amount.start()]
                if chosen.quantity is not None:
                    quantity = chosen.quantity * float(amount.group(1)) / source.quantity
                    prefix += f"{quantity:g} " + (f"{chosen.unit} " if chosen.unit else "")
                before = prefix
            parts.append(before + chosen.item)
        else:
            parts.append(before + match.group())
        cursor = match.end()
    parts.append(text[cursor:])
    result = "".join(parts)
    if ambiguous:
        details = [
            f"ingredient {row.position + 1}: {selected[row.id].item if row.id in selected else 'omit'}"
            for row in rows if row.id in ambiguous
        ]
        result += " (" + "; ".join(details) + ")"
    return result


def _selected_allocation(allocation, selected):
    """Keep an authored portion proportional when its ingredient is substituted."""
    if allocation.get("source") != "ingredient":
        return allocation
    choice = selected.get(allocation.get("source_id"))
    if choice is None:
        return None
    source = choice.source
    if choice.quantity is None and allocation.get("mode") == "amount":
        return {**allocation, "amount": None, "unit": None}
    if (allocation.get("mode") != "amount" or source.quantity is None
            or choice.quantity is None or allocation.get("amount") is None
            or (source.quantity == choice.quantity and source.unit == choice.unit)):
        return allocation
    unit = allocation.get("unit") or source.unit
    total = to_base(source.quantity, source.unit)
    part = to_base(allocation["amount"], unit)
    if total and part and total[1] == part[1]:
        fraction = part[0] / total[0]
    elif bucket_of(unit) == bucket_of(source.unit):
        fraction = allocation["amount"] / source.quantity
    else:
        return allocation
    return {**allocation, "amount": choice.quantity * fraction, "unit": choice.unit}


def resolved_recipe(recipe, multiplier, selections):
    selected = resolve_ingredients(recipe, selections)
    by_id = {row.source.id: row for row in selected}
    ingredients = [
        RecipeIngredientRead.model_validate(row.source).model_copy(update={
            "item": row.item,
            "quantity": scale(row.quantity, multiplier, row.source.scaling),
            "unit": row.unit,
            "normalized_name": normalize_name(row.item),
        }) for row in selected
    ]
    result_factors = {}
    for step in recipe.step_records:
        if step.action and step.action.data.get("output_quantity"):
            action = step.action.data
            result_factors[step.id] = scale(action["output_quantity"], multiplier, (action.get("scaling") or {}).get("output")) / action["output_quantity"]
    steps, actions, step_ids = [], [], []
    for step in recipe.step_records:
        action = dict(step.action.data) if step.action else None
        linked = action.get("ingredient_ids", []) if action else []
        if linked and not any(identity in by_id for identity in linked):
            continue
        rows = [row for row in recipe.ingredients if not linked or row.id in linked]
        instruction = _instruction(step.text, rows, by_id)
        if not instruction:
            continue
        steps.append(instruction)
        step_ids.append(step.id)
        if action:
            action["label"] = _instruction(action["label"], rows, by_id) or action["label"]
            action["ingredient_ids"] = [identity for identity in linked if identity in by_id]
            action = scale_action(action, multiplier)
            allocations = []
            for allocation in action.get("allocations", []):
                resolved = _selected_allocation(allocation, by_id)
                if resolved is None:
                    continue
                if resolved.get("mode") == "amount" and resolved.get("amount") is not None:
                    source_id = resolved.get("source_id")
                    selected_row = by_id.get(source_id) if resolved.get("source") == "ingredient" else None
                    if selected_row and selected_row.quantity:
                        factor = scale(selected_row.quantity, multiplier, selected_row.source.scaling) / selected_row.quantity
                    elif resolved.get("source") == "result":
                        factor = result_factors.get(source_id, multiplier)
                    else:
                        factor = multiplier
                    resolved = {**resolved, "amount": resolved["amount"] * factor}
                allocations.append(resolved)
            action["allocations"] = allocations
        actions.append(action)
    visible = set(step_ids)
    for action in actions:
        if action is None:
            continue
        action["input_step_ids"] = [
            identity for identity in action.get("input_step_ids", []) if identity in visible
        ]
        action["prerequisite_step_ids"] = [
            identity for identity in action.get("prerequisite_step_ids", []) if identity in visible
        ]
        action["allocations"] = [
            allocation for allocation in action.get("allocations", [])
            if allocation.get("source") != "result" or allocation.get("source_id") in visible
        ]
        action["mentions"] = [
            mention for mention in action.get("mentions", [])
            if (mention.get("source") == "ingredient" and mention.get("source_id") in by_id)
            or (mention.get("source") == "result" and mention.get("source_id") in visible)
        ]
    return ResolvedRecipe(ingredients=ingredients, steps=steps, step_ids=step_ids, step_actions=actions)

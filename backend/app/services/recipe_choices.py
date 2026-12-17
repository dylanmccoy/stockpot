"""Resolve author options once for every working recipe calculation."""

from dataclasses import dataclass
import re

from fastapi import HTTPException

from app.normalize import normalize_name
from app.schemas.recipe import RecipeIngredientRead, ResolvedRecipe
from app.services.inventory_math import ReqLine


@dataclass(frozen=True)
class SelectedIngredient:
    source: object
    item: str
    quantity: float | None
    unit: str | None

    def requirement(self, multiplier: float) -> ReqLine:
        return ReqLine(
            self.source.id, self.item, normalize_name(self.item),
            None if self.quantity is None else self.quantity * multiplier, self.unit,
        )


def resolve_ingredients(recipe, selections):
    by_id = {row.id: row for row in recipe.ingredients}
    if not set(selections) <= set(by_id):
        raise HTTPException(status_code=422, detail="Selection refers to an unknown ingredient")
    result = []
    for row in recipe.ingredients:
        default = (row.default_alternative if row.default_alternative is not None else -1) if row.default_included else None
        choice = selections.get(row.id, default)
        if choice is None:
            if not row.optional:
                raise HTTPException(status_code=422, detail="Only optional ingredients can be omitted")
            continue
        if choice == -1:
            result.append(SelectedIngredient(row, row.item, row.quantity, row.unit))
        elif 0 <= choice < len(row.alternatives):
            alt = row.alternatives[choice]
            result.append(SelectedIngredient(row, alt["item"], alt.get("quantity"), alt.get("unit")))
        else:
            raise HTTPException(status_code=422, detail="Selection refers to an unknown alternative")
    return result


def recipe_requirements(recipe, multiplier, selections):
    return [row.requirement(multiplier) for row in resolve_ingredients(recipe, selections)]


def resolved_recipe(recipe, multiplier, selections):
    selected = resolve_ingredients(recipe, selections)
    by_id = {row.source.id: row for row in selected}
    ingredients = [
        RecipeIngredientRead.model_validate(row.source).model_copy(update={
            "item": row.item,
            "quantity": None if row.quantity is None else row.quantity * multiplier,
            "unit": row.unit,
            "normalized_name": normalize_name(row.item),
        }) for row in selected
    ]
    steps, actions = [], []
    for step in recipe.step_records:
        action = dict(step.action.data) if step.action else None
        linked = action.get("ingredient_ids", []) if action else []
        if linked and not any(identity in by_id for identity in linked):
            continue
        replacements = {
            row.item: (by_id[row.id].item if row.id in by_id else "no " + row.item)
            for row in recipe.ingredients
            if row.id not in by_id or by_id[row.id].item != row.item
        }
        pattern = (
            re.compile(r"(?<!\w)(" + "|".join(re.escape(name) for name in sorted(replacements, key=len, reverse=True)) + r")(?!\w)", re.I)
            if replacements else None
        )

        def replace(text):
            if not pattern or not text:
                return text
            lookup = {key.casefold(): value for key, value in replacements.items()}
            return pattern.sub(lambda match: lookup[match.group().casefold()], text)

        steps.append(replace(step.text))
        if action:
            action["label"] = replace(action["label"])
            action["ingredient_ids"] = [identity for identity in linked if identity in by_id]
        actions.append(action)
    return ResolvedRecipe(ingredients=ingredients, steps=steps, step_actions=actions)

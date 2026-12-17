"""Combine a working meal's ingredients before comparing with household stock."""

from app.services.inventory_math import (
    ReqLine,
    StockRow,
    check_availability,
    generate_lines,
)
from app.units import Dimension, from_base
from app.normalize import normalize_name
from app.services.recipe_choices import resolve_ingredients
from app.services.scaling import scale


def meal_requirements(dishes, stock):
    """Return canonical requirements with per-dish sources and grocery shortfalls.

    Each dish supplies its title, multiplier and ordered recipe ingredients.
    Stock entries are inventory models with canonical quantities.
    """
    requests = []
    sources = {}
    for position, recipe, multiplier, selections in dishes:
        lines = []
        for ing in resolve_ingredients(recipe, selections):
            # Occurrences can repeat across dishes, so assign a unique request ID.
            key = len(sources)
            quantity = scale(ing.quantity, multiplier, ing.source.scaling)
            line = ReqLine(key, ing.item, normalize_name(ing.item), quantity, ing.unit)
            lines.append(line)
            sources[key] = {
                "dish_position": position,
                "dish_title": recipe.title,
                "ingredient_id": ing.source.id,
                "quantity": quantity,
                "unit": ing.unit,
            }
        requests.append(lines)

    rows = [
        StockRow(row.id, row.match_name, row.unit_bucket, row.quantity_base)
        for row in stock
    ]
    groups = {}
    for line in check_availability([line for dish in requests for line in dish], rows):
        key = (line.group_key, line.status == "to_taste")
        if key not in groups:
            norm, bucket = line.group_key.split("|", 1)
            preferred = next(
                (row.display_unit for row in stock
                 if row.match_name == norm and row.unit_bucket == bucket
                 and row.display_unit),
                None,
            )
            display = preferred or line.group_unit
            try:
                dimension = Dimension(bucket)
            except ValueError:
                dimension = None
            def display_amount(amount):
                if amount is None or dimension is None:
                    return amount
                converted = from_base(amount, dimension, display)
                return amount if converted is None else converted

            if dimension is not None and from_base(1, dimension, display) is None:
                display = line.group_unit
            groups[key] = {
                "normalized_name": norm,
                "item": line.item,
                "unit": line.group_unit,
                "need": line.group_need,
                "have": line.group_have,
                "short": line.group_short,
                "status": line.status,
                "nettable": line.nettable,
                "display_unit": display,
                "display_need": display_amount(line.group_need),
                "display_have": display_amount(line.group_have),
                "display_short": display_amount(line.group_short),
                "sources": [],
            }
        groups[key]["sources"].append(sources[line.ingredient_id])
    return list(groups.values()), generate_lines(requests, rows)


def meal_serving_multiplier(recipe, dish):
    """Use the current yield unless the cook explicitly supplied a basis."""
    from fastapi import HTTPException

    if recipe.servings is None and dish.base_servings and not dish.base_servings_manual:
        raise HTTPException(status_code=409, detail="A recipe needs a serving basis")
    basis = (dish.base_servings if dish.base_servings_manual else recipe.servings) or recipe.servings or 1
    return (dish.portions if dish.portions is not None else basis) / basis

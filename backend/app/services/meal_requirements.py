"""Combine a working meal's ingredients before comparing with household stock."""

import json

from fastapi import HTTPException

from app.normalize import normalize_name
from app.services.inventory_math import (
    GroceryLineDTO,
    ReqLine,
    StockRow,
    check_availability,
    generate_lines,
)
from app.services.prepared_stock import PreparedPlan, base_amount
from app.services.recipe_components import planned_requirements
from app.units import Dimension, bucket_of, canon_unit, from_base


def _display_conversion(stock, norm: str, bucket: str, fallback_unit: str):
    preferred = next(
        (
            row.display_unit
            for row in stock
            if row.match_name == norm and row.unit_bucket == bucket and row.display_unit
        ),
        None,
    )
    display = preferred or fallback_unit
    try:
        dimension = Dimension(bucket)
    except ValueError:
        dimension = None
    if dimension is not None and from_base(1, dimension, display) is None:
        display = fallback_unit
    return dimension, display


def _to_display_amount(amount, dimension, display: str):
    if amount is None or dimension is None:
        return amount
    converted = from_base(amount, dimension, display)
    return amount if converted is None else converted


def _collect_dish_requirements(dishes, db, prepared):
    requests = []
    sources = {}
    for position, recipe, multiplier, selections in dishes:
        lines = []
        for ing in planned_requirements(db, recipe, multiplier, selections, prepared, (position,)):
            key = len(sources)
            lines.append(ReqLine(key, ing.item, ing.normalized_name, ing.quantity, ing.unit))
            sources[key] = {
                "dish_position": position,
                "dish_title": recipe.title,
                "ingredient_id": ing.ingredient_id,
                "quantity": ing.quantity,
                "unit": ing.unit,
            }
        requests.append(lines)
    return requests, sources


def _build_availability_groups(requests, rows, stock, sources):
    groups = {}
    for line in check_availability([line for dish in requests for line in dish], rows):
        key = (line.group_key, line.status == "to_taste")
        if key not in groups:
            norm, bucket = line.group_key.split("|", 1)
            dimension, display = _display_conversion(stock, norm, bucket, line.group_unit)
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
                "display_need": _to_display_amount(line.group_need, dimension, display),
                "display_have": _to_display_amount(line.group_have, dimension, display),
                "display_short": _to_display_amount(line.group_short, dimension, display),
                "sources": [],
            }
        groups[key]["sources"].append(sources[line.ingredient_id])
    return groups


def _purchase_groups(prepared_lines, dishes):
    # Purchases explicitly selected for a linked preparation must not be
    # netted against unrelated raw inventory with the same name.
    purchases = {}
    titles = {position: recipe.title for position, recipe, _, _ in dishes}
    for line in prepared_lines:
        if not line["purchase"]:
            continue
        bucket = bucket_of(line["unit"])
        key = (line["recipe_id"], bucket)
        amount = base_amount(line["purchase"], line["unit"])
        position = json.loads(line["key"])[0]
        if key not in purchases:
            unit = canon_unit(bucket)
            purchases[key] = {
                "normalized_name": normalize_name(line["title"]),
                "item": line["title"],
                "unit": unit,
                "need": 0,
                "have": 0,
                "short": 0,
                "status": "missing",
                "nettable": True,
                "display_unit": unit,
                "display_need": 0,
                "display_have": 0,
                "display_short": 0,
                "sources": [],
            }
        group = purchases[key]
        group["need"] += amount
        group["short"] += amount
        group["display_need"] += amount
        group["display_short"] += amount
        group["sources"].append({
            "dish_position": position,
            "dish_title": titles[position],
            "ingredient_id": -line["recipe_id"],
            "quantity": line["purchase"],
            "unit": line["unit"],
        })
    return purchases


def meal_requirements(dishes, stock, db, choices=None):
    """Return canonical requirements with per-dish sources and grocery shortfalls.

    Each dish supplies its title, multiplier and ordered recipe ingredients.
    Stock entries are inventory models with canonical quantities.
    """
    prepared = PreparedPlan(db, choices)
    requests, sources = _collect_dish_requirements(dishes, db, prepared)
    rows = [
        StockRow(row.id, row.match_name, row.unit_bucket, row.quantity_base)
        for row in stock
    ]
    groups = _build_availability_groups(requests, rows, stock, sources)
    prepared.validate_choices()
    purchases = _purchase_groups(prepared.lines, dishes)
    groceries = generate_lines(requests, rows)
    for group in purchases.values():
        groups[("purchase", len(groups))] = group
        groceries.append(
            GroceryLineDTO(group["item"], group["normalized_name"], group["need"], group["unit"], True)
        )
    return list(groups.values()), groceries, prepared.lines


def meal_serving_multiplier(recipe, dish):
    """Use the current yield unless the cook explicitly supplied a basis."""
    if recipe.servings is None and dish.base_servings and not dish.base_servings_manual:
        raise HTTPException(status_code=409, detail="A recipe needs a serving basis")
    basis = (dish.base_servings if dish.base_servings_manual else recipe.servings) or recipe.servings or 1
    return (dish.portions if dish.portions is not None else basis) / basis

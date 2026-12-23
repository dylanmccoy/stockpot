"""Which preferences exist, who owns each one and how its subjects are named."""
import json
from typing import Literal, get_args

from fastapi import HTTPException

from platform_app import food_redirects
from platform_app.catalog import visible
from platform_app.catalog_values import key
from platform_app.database import one
from platform_app.ingredient_models import requirements
from platform_app.persistence import encode, execute

# The subject for a person's own units, wherever no food or category has its own.
PERSONAL_UNITS = "personal.units"
DisplayMode = Literal["original", "metric", "us", "weight_first"]
UNIT_MODES = get_args(DisplayMode)

CAPABILITIES = {"food.choice": "personal", "food.identity": "household", "food.substitution": "household",
                "measurement.estimate": "household", "stock.tracking": "household",
                "purchase.size": "household", "display.personal_units": "personal",
                "cook.optional": "personal", "measurement.accounting": "household"}


def scope(actor, capability):
    kind = CAPABILITIES.get(capability)
    if not kind:
        raise HTTPException(404, "Learning capability not found")
    return actor["household_id"], actor["id"] if kind == "personal" else actor["household_id"]


def subject_key(prefix, *parts):
    return prefix + ":" + encode(list(parts))


def display_subjects(activity, choice, category=None):
    """What a cook can set units for at one ingredient choice: its food and that food's category."""
    food = choice.get("food_id")
    named = ("food", food) if food else ("name", key(choice["food"]))
    return {"food": subject_key("display", activity, *named),
            **({"category": subject_key("display", activity, "category", category)} if category else {})}


def parse_subject(subject, prefix, length):
    try:
        if not subject.startswith(prefix + ":"):
            raise ValueError()
        parts = json.loads(subject[len(prefix) + 1:])
        if not isinstance(parts, list) or len(parts) != length or not all(isinstance(p, str) for p in parts):
            raise ValueError()
        if subject != subject_key(prefix, *parts):
            raise ValueError()
        return parts
    except (ValueError, TypeError) as exc:
        raise HTTPException(422, "Invalid learning scope") from exc


def split_subject(capability, subject):
    """The food a subject is about and the rest of its parts, or None when it is about no single food."""
    if capability in ("food.choice", "food.substitution", "stock.tracking"):
        return subject, ()  # Tracking can name a category instead. Food and category IDs never coincide.
    prefix, _, parts = subject.partition(":")
    shape = {"purchase.size": "purchase", "measurement.accounting": "accounting", "measurement.estimate": "estimate",
             "display.personal_units": "display"}.get(capability)
    if prefix != shape:
        return None, ()
    parts = json.loads(parts)
    if capability == "display.personal_units":
        activity, kind, target = parts
        return (target, (activity,)) if kind == "food" else (None, ())
    food, *rest = parts
    if capability != "purchase.size":
        food = food.removeprefix("id:") if food.startswith("id:") else None
    return food, tuple(rest)


def with_food(capability, subject, food_id):
    """The same subject about another food. Only for a subject that `split_subject` finds a food in."""
    if capability in ("food.choice", "food.substitution", "stock.tracking"):
        return food_id
    prefix, _, parts = subject.partition(":")
    parts = json.loads(parts)
    if capability == "display.personal_units":
        return subject_key(prefix, parts[0], "food", food_id)
    return subject_key(prefix, food_id if capability == "purchase.size" else "id:" + food_id, *parts[1:])


def alike(redirects, capability, subject):
    """The subject as it is about the living food, then as it was about each food merged into that one."""
    # Nothing to rename without redirects, so an unreadable subject is still refused where it is checked.
    food = split_subject(capability, subject)[0] if redirects else None
    if food is None:
        return [subject]
    foods = food_redirects.alike(redirects, food)
    return [subject] if len(foods) == 1 else [with_food(capability, subject, each) for each in foods]


def live(redirects, capability, subject):
    """The subject about the food that its own food stands for now."""
    return alike(redirects, capability, subject)[0]


def unit_of(capability, subject):
    """The unit a package size is counted in, to show beside its value."""
    _, rest = split_subject(capability, subject)
    return {"unit": rest[0]} if rest and capability == "purchase.size" else {}


def validate_subject(connection, household, capability, subject):
    if capability == "food.identity":
        alias, form = parse_subject(subject, "identity", 2)
        redirects = food_redirects.saved(connection, household)
        named = execute(connection, """SELECT f.id FROM food_aliases a JOIN foods f ON f.id=a.food_id
            WHERE a.normalized=:n AND (a.household_id IS NULL OR a.household_id=:h)
            AND (f.household_id IS NULL OR f.household_id=:h)""", n=alias, h=household).scalars().all()
        # A name of a merged food was taught under its own form, and since then under the survivor's.
        foods = {food for each in named for food in (each, food_redirects.resolve(redirects, each))}
        if not one(connection, "SELECT id FROM foods WHERE form=:f AND id IN (SELECT value FROM json_each(:foods))",
                   f=form, foods=encode(sorted(foods))):
            raise HTTPException(404, "Approved alias not found in this form")
        return
    if capability == "food.substitution":
        visible(connection, "foods", subject, household)
        return
    if capability == "cook.optional":
        recipe, requirement = parse_subject(subject, "optional", 2)
        row = one(connection, "SELECT id FROM recipes WHERE id=:r AND household_id=:h", r=recipe, h=household)
        if not row:
            raise HTTPException(404, "Recipe not found")
        revisions = execute(connection, "SELECT document FROM revisions WHERE recipe_id=:r", r=recipe).scalars()
        found = False
        for document in revisions:
            for line, req in requirements(json.loads(document)):
                if req.get("id") == requirement:
                    found = True
                    if line.get("optional") or req.get("optional"):
                        return
        if found:
            raise HTTPException(422, "Requirement is not optional")
        raise HTTPException(404, "Optional requirement not found in this recipe")
    if capability == "measurement.estimate":
        food, state, form, basis, convention, context, source, target = parse_subject(subject, "estimate", 8)
        if food.startswith("id:"):
            visible(connection, "foods", food[3:], household)
        elif not food.startswith("name:") or not food[5:]:
            raise HTTPException(422, "Invalid estimate food")
        if (basis not in ("purchase", "consumption", "usable") or convention not in ("us_customary", "metric", "uk")
                or {source, target} != {"mass", "volume"} or not context):
            raise HTTPException(422, "Invalid measurement context")
        return
    if capability == "measurement.accounting":
        food, state, basis = parse_subject(subject, "accounting", 3)
        if food.startswith("id:"):
            visible(connection, "foods", food[3:], household)
        elif not food.startswith("name:") or not food[5:]:
            raise HTTPException(422, "Invalid accounting food")
        if basis not in ("purchase", "consumption", "usable"):
            raise HTTPException(422, "Invalid accounting basis")
        return
    if capability == "display.personal_units":
        if subject == PERSONAL_UNITS:
            return
        activity, kind, target = parse_subject(subject, "display", 3)
        if activity not in ("cooking", "shopping", "inventory") or kind not in ("food", "category", "name"):
            raise HTTPException(422, "Invalid personal units scope")
        if kind == "name":
            if not target or len(target) > 300 or key(target) != target:
                raise HTTPException(422, "Invalid food name")
        else:
            visible(connection, "foods" if kind == "food" else "food_categories", target, household)
        return
    if capability == "purchase.size":
        parts = parse_subject(subject, "purchase", 4)
        visible(connection, "foods", parts[0], household)
        if not parts[1]:
            raise HTTPException(422, "A purchase unit is required")
        return
    if capability in ("food.choice", "stock.tracking"):
        category = capability == "stock.tracking" and one(connection, """SELECT id FROM food_categories
            WHERE id=:id AND (household_id IS NULL OR household_id=:h)""", id=subject, h=household)
        visible(connection, "food_categories" if category else "foods", subject, household)

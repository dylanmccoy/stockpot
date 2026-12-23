"""The dinner a meal's grocery list was made for, frozen when the list is created.

It holds the included dishes with their choices, and what they needed then. The revisions it names
are pinned, so its recipes stay readable for as long as the list does.
"""
from datetime import datetime, timezone
import json

from platform_app.database import one
from platform_app.food_uses import PINNED, Use, reading
from platform_app.persistence import encode, execute, uid


def _revisions(dishes, plan):
    """Every revision the dinner reads: its dishes, their linked recipes and what the cook pinned."""
    found = {dish["revision_id"] for dish in dishes}
    found |= {choice["revision_id"] for dish in dishes for choice in dish["component_choices"]}
    for dish in plan["dishes"]:
        found |= {linked["revision_id"] for linked in (*dish["uses"], *dish["batches"])}
    return sorted(found - {None})


def freeze(connection, actor, payload, shown):
    """Store a ready meal as `meal_plan.preview` worked it out. An omitted dish is left out."""
    identity = uid()
    dishes = [{**dish.data(), "position": position}
              for position, dish in enumerate(payload.dishes, 1) if dish.included]
    execute(connection, """INSERT INTO grocery_meals
        (id, household_id, preview_digest, meal_id, meal_version, name, multiplier, dishes, needs, created_at)
        VALUES (:id, :household, :digest, :meal, :version, :name, :multiplier, :dishes, :needs, :time)""",
        id=identity, household=actor["household_id"], digest=shown["preview_digest"], meal=payload.meal_id,
        version=payload.version, name=payload.name or None, multiplier=payload.multiplier, dishes=encode(dishes),
        needs=encode(shown["plan"]["needs"]), time=datetime.now(timezone.utc).isoformat())
    for revision in _revisions(dishes, shown["plan"]):
        execute(connection, "INSERT INTO grocery_meal_revisions VALUES (:meal, :revision)",
                meal=identity, revision=revision)
    return identity


def list_for(connection, household, digest):
    """The ID of the list this household already made from the same totals, or None."""
    found = one(connection, """SELECT l.id FROM grocery_lists l JOIN grocery_meals m ON m.id = l.grocery_meal_id
        WHERE m.household_id = :household AND m.preview_digest = :digest""", household=household, digest=digest)
    return found["id"] if found else None


def view(connection, identity):
    """The dinner as its list shows it, with each recipe it names."""
    meal = one(connection, """SELECT meal_id AS id, meal_version AS version, name, multiplier, dishes
        FROM grocery_meals WHERE id = :id""", id=identity)
    recipes = [dict(row) for row in execute(connection, """SELECT v.recipe_id, v.id AS revision_id,
            json_extract(v.document, '$.title') AS title
        FROM grocery_meal_revisions g JOIN revisions v ON v.id = g.revision_id
        WHERE g.grocery_meal_id = :id ORDER BY v.recipe_id, v.number""", id=identity).mappings()]
    return {**meal, "dishes": json.loads(meal["dishes"]), "recipes": recipes}


def summary(connection, identity):
    """What tells one dinner from another in a list of lists."""
    meal = view(connection, identity)
    titles = {recipe["revision_id"]: recipe["title"] for recipe in meal["recipes"]}
    return {"id": meal["id"], "version": meal["version"], "name": meal["name"],
            "dish_titles": [titles[dish["revision_id"]] for dish in meal["dishes"]]}


def release(connection, identity):
    """Forget the dinner of a list that is being removed, which frees its recipes."""
    execute(connection, "DELETE FROM grocery_meal_revisions WHERE grocery_meal_id = :id", id=identity)
    execute(connection, "DELETE FROM grocery_meals WHERE id = :id", id=identity)


def count_using(connection, recipe_id):
    """How many meal lists name this recipe, as a dish or through a link."""
    return one(connection, """SELECT COUNT(DISTINCT g.grocery_meal_id) AS count FROM grocery_meal_revisions g
        JOIN revisions v ON v.id = g.revision_id WHERE v.recipe_id = :recipe""", recipe=recipe_id)["count"]


def naming(connection, household, wanted):
    """Every frozen dinner that names a wanted food. It changes only with its list."""
    rows = execute(connection, """SELECT m.id, m.name, m.dishes, m.needs, l.version FROM grocery_meals m
        JOIN grocery_lists l ON l.grocery_meal_id = m.id WHERE m.household_id = :household
        ORDER BY m.created_at DESC, m.id""", household=household).mappings()
    for row, uses in reading(rows, wanted, "dishes", "needs"):
        yield Use("grocery_meal", PINNED, row["id"], row["name"] or "Meal", version=row["version"], uses=uses)

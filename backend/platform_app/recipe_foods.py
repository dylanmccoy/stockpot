"""Which foods each recipe asks for, to find the recipes that use several foods at once.

`revision_foods` is a copy of what the current revisions say, each food by the ID that its recipe was saved with. Only
a new revision and the removal of a recipe change it. Whoever reads it says which IDs mean the same food by now.
"""
import json

from platform_app.ingredient_models import foods_named
from platform_app.persistence import encode, execute


def copy(connection, document, revision_id, former_id=None):
    """Note the foods of a new revision in place of those of the one before."""
    execute(connection, "DELETE FROM revision_foods WHERE revision_id = :former", former=former_id)
    execute(connection, "INSERT INTO revision_foods (food_id, revision_id) SELECT value, :revision FROM json_each(:foods)",
            revision=revision_id, foods=encode(sorted(foods_named(document))))


def remove(connection, recipe_id):
    execute(connection, "DELETE FROM revision_foods WHERE revision_id IN (SELECT id FROM revisions WHERE recipe_id = :id)",
            id=recipe_id)


def using(connection, household, wanted):
    """The IDs of the household's recipes that ask for a food of every group in `wanted`, archived recipes too."""
    # One row, because each row that Python takes lets other work go first.
    return json.loads(execute(connection, """SELECT json_group_array(id) FROM (SELECT r.id FROM recipes r
        WHERE r.household_id = :household AND NOT EXISTS (SELECT 1 FROM json_each(:wanted) food WHERE NOT EXISTS (
            SELECT 1 FROM json_each(food.value) same JOIN revision_foods f ON f.food_id = same.value AND f.revision_id = r.head_id))
        ORDER BY r.id)""", household=household, wanted=encode(wanted)).scalar_one())

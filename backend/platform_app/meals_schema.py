"""Named household meals and their ordered dish links."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    """CREATE TABLE meals (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        name TEXT NOT NULL,
        multiplier TEXT NOT NULL,
        version INTEGER NOT NULL CHECK(version >= 1)
    )""",
    "CREATE INDEX meals_household ON meals(household_id)",
    """CREATE TABLE meal_dishes (
        meal_id TEXT NOT NULL REFERENCES meals(id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        position INTEGER NOT NULL,
        recipe_id TEXT NOT NULL REFERENCES recipes(id),
        revision_id TEXT NOT NULL REFERENCES revisions(id),
        included INTEGER NOT NULL CHECK(included IN (0,1)),
        factor TEXT NOT NULL,
        selections TEXT NOT NULL,
        component_choices TEXT NOT NULL,
        PRIMARY KEY(meal_id, id)
    )""",
    "CREATE INDEX meal_dishes_recipe ON meal_dishes(recipe_id)",
))

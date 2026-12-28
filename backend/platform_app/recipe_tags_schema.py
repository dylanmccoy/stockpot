"""The words that a household puts on its recipes, and which recipe has which.

`name` is as a cook wrote it. `normalized` is what two spellings of the same tag share, as `recipe_tags` works it out.
"""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    """CREATE TABLE recipe_tags (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        name TEXT NOT NULL,
        normalized TEXT NOT NULL,
        version INTEGER NOT NULL CHECK (version >= 1),
        UNIQUE(household_id, normalized)
    )""",
    """CREATE TABLE tagged_recipes (
        recipe_id TEXT NOT NULL REFERENCES recipes(id),
        tag_id TEXT NOT NULL REFERENCES recipe_tags(id),
        PRIMARY KEY(recipe_id, tag_id)
    )""",
    "CREATE INDEX tagged_recipes_tag ON tagged_recipes(tag_id)",
))

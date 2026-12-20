"""Version 15 personal recipe view defaults and per-recipe overrides."""

VIEW_TABLES = frozenset({"recipe_view_preferences", "recipe_view_overrides"})

MIGRATION_15 = (
    """CREATE TABLE recipe_view_preferences (
        user_id TEXT PRIMARY KEY REFERENCES users(id),
        version INTEGER NOT NULL CHECK(version >= 1),
        format TEXT NOT NULL CHECK(format IN ('traditional','engineering'))
    )""",
    """CREATE TABLE recipe_view_overrides (
        user_id TEXT NOT NULL REFERENCES users(id),
        recipe_id TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
        format TEXT NOT NULL CHECK(format IN ('traditional','engineering')),
        PRIMARY KEY(user_id, recipe_id)
    )""",
    "UPDATE platform_version SET version = 15",
)

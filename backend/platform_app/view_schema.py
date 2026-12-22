"""Personal recipe view defaults, per-recipe overrides, kitchen settings and diagram layouts."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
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
    """CREATE TABLE kitchen_view_preferences (
        user_id TEXT PRIMARY KEY REFERENCES users(id),
        version INTEGER NOT NULL CHECK(version >= 1),
        density TEXT NOT NULL CHECK(density IN ('comfortable','compact')),
        text_size INTEGER NOT NULL CHECK(text_size IN (100,125,150,200)),
        theme TEXT NOT NULL CHECK(theme IN ('light','dark')),
        monochrome INTEGER NOT NULL CHECK(monochrome IN (0,1))
    )""",
    """CREATE TABLE recipe_diagram_layouts (
        user_id TEXT NOT NULL REFERENCES users(id),
        recipe_id TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
        version INTEGER NOT NULL CHECK(version >= 1),
        source_revision TEXT NOT NULL REFERENCES revisions(id) ON DELETE CASCADE,
        rows TEXT NOT NULL CHECK(json_valid(rows)),
        widths TEXT NOT NULL CHECK(json_valid(widths)),
        PRIMARY KEY(user_id, recipe_id)
    )""",
))

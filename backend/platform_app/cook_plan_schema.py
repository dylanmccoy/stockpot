"""Personal working cook plans."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    """CREATE TABLE cook_plans (
        actor_id TEXT NOT NULL REFERENCES users(id),
        recipe_id TEXT NOT NULL REFERENCES recipes(id),
        revision_id TEXT NOT NULL REFERENCES revisions(id),
        version INTEGER NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY(actor_id, recipe_id)
    )""",
))

"""Reviewed engineering conversions."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    """CREATE TABLE conversions (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        recipe_id TEXT NOT NULL REFERENCES recipes(id),
        base_revision TEXT NOT NULL REFERENCES revisions(id),
        actor_id TEXT NOT NULL REFERENCES users(id),
        state TEXT NOT NULL CHECK (state IN ('review', 'approved', 'rejected', 'cancelled')),
        version INTEGER NOT NULL,
        provenance TEXT NOT NULL,
        document TEXT NOT NULL,
        passages TEXT NOT NULL,
        warnings TEXT NOT NULL,
        applied_revision TEXT REFERENCES revisions(id),
        exchange_id TEXT UNIQUE REFERENCES prompt_exchanges(id),
        origin_conversion_id TEXT REFERENCES conversions(id),
        conflicts TEXT NOT NULL,
        generated TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )""",
))

"""Versioned household observations."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    """CREATE TABLE observations (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        actor_id TEXT NOT NULL REFERENCES users(id),
        operation_id TEXT NOT NULL,
        event_key TEXT NOT NULL,
        envelope TEXT NOT NULL,
        UNIQUE(actor_id, operation_id, event_key)
    )""",
))

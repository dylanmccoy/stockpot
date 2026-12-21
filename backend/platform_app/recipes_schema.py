"""Recipes, immutable revisions and shared save receipts."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    """CREATE TABLE recipes (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        head_id TEXT REFERENCES revisions(id),
        archived INTEGER NOT NULL DEFAULT 0,
        source_revision_id TEXT REFERENCES revisions(id)
    )""",
    """CREATE TABLE revisions (
        id TEXT PRIMARY KEY NOT NULL,
        recipe_id TEXT NOT NULL REFERENCES recipes(id),
        number INTEGER NOT NULL,
        parent_id TEXT REFERENCES revisions(id),
        actor_id TEXT NOT NULL REFERENCES users(id),
        created_at TEXT NOT NULL,
        document TEXT NOT NULL,
        reason TEXT,
        UNIQUE(recipe_id, number)
    )""",
    "CREATE TRIGGER immutable_revision_update BEFORE UPDATE ON revisions BEGIN SELECT RAISE(ABORT, 'Revisions are immutable'); END",
    """CREATE TRIGGER immutable_revision_delete BEFORE DELETE ON revisions
       WHEN NOT EXISTS (SELECT 1 FROM purge_authorizations WHERE recipe_id = OLD.recipe_id)
       BEGIN SELECT RAISE(ABORT, 'Revisions are immutable'); END""",
    """CREATE TABLE operations (
        actor_id TEXT NOT NULL REFERENCES users(id),
        operation_id TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        response TEXT NOT NULL,
        PRIMARY KEY(actor_id, operation_id)
    )""",
))

"""Captured sources, import drafts and their receipts."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    """CREATE TABLE source_blobs (
        household_id TEXT NOT NULL REFERENCES households(id),
        digest TEXT NOT NULL, compressed BLOB NOT NULL, byte_size INTEGER NOT NULL,
        PRIMARY KEY(household_id, digest)
    )""",
    """CREATE TABLE import_sources (
        id TEXT PRIMARY KEY NOT NULL, household_id TEXT NOT NULL,
        digest TEXT NOT NULL, origin TEXT, method TEXT NOT NULL, encoding TEXT NOT NULL, media_type TEXT NOT NULL,
        captured_at TEXT NOT NULL, category TEXT NOT NULL,
        FOREIGN KEY(household_id, digest) REFERENCES source_blobs(household_id, digest)
    )""",
    """CREATE TABLE imports (
        id TEXT PRIMARY KEY NOT NULL, household_id TEXT NOT NULL REFERENCES households(id),
        source_id TEXT NOT NULL REFERENCES import_sources(id), state TEXT NOT NULL,
        head_id TEXT REFERENCES import_drafts(id), recipe_id TEXT REFERENCES recipes(id)
    )""",
    """CREATE TABLE import_drafts (
        id TEXT PRIMARY KEY NOT NULL, import_id TEXT NOT NULL REFERENCES imports(id),
        parent_id TEXT REFERENCES import_drafts(id), document TEXT NOT NULL,
        actor_id TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL,
        kind TEXT NOT NULL
    )""",
    "CREATE TRIGGER immutable_import_draft_update BEFORE UPDATE ON import_drafts BEGIN SELECT RAISE(ABORT, 'Draft revisions are immutable'); END",
    """CREATE TABLE import_runs (
        id TEXT PRIMARY KEY NOT NULL, import_id TEXT NOT NULL REFERENCES imports(id),
        version TEXT NOT NULL, evidence TEXT NOT NULL
    )""",
    """CREATE TABLE import_operations (
        actor_id TEXT NOT NULL REFERENCES users(id), operation_id TEXT NOT NULL,
        payload_hash TEXT NOT NULL, response TEXT NOT NULL,
        PRIMARY KEY(actor_id, operation_id)
    )""",
))

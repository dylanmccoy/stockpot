"""Portable prompt exchanges."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    """CREATE TABLE prompt_exchanges (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        recipe_id TEXT NOT NULL REFERENCES recipes(id),
        base_revision TEXT NOT NULL REFERENCES revisions(id),
        actor_id TEXT NOT NULL REFERENCES users(id),
        state TEXT NOT NULL CHECK (state IN ('exported', 'validated', 'approved', 'rejected', 'cancelled')),
        prompt_version TEXT NOT NULL,
        prompt_sha256 TEXT NOT NULL,
        redaction_count INTEGER NOT NULL,
        draft_response TEXT,
        draft_format TEXT,
        validated_document TEXT,
        applied_revision TEXT REFERENCES revisions(id),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )""",
))

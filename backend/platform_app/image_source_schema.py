"""Uploaded recipe images and the transcript each upload owns. Their bytes live in `source_blobs`."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    """CREATE TABLE image_sources (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        digest TEXT NOT NULL,
        media_type TEXT NOT NULL CHECK (media_type IN ('image/jpeg', 'image/png')),
        width INTEGER NOT NULL,
        height INTEGER NOT NULL,
        origin TEXT,
        attribution TEXT,
        category TEXT NOT NULL,
        actor_id TEXT NOT NULL REFERENCES users(id),
        captured_at TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('review', 'approved')),
        recipe_id TEXT REFERENCES recipes(id),
        approved_revision TEXT REFERENCES revisions(id),
        approved_version INTEGER,
        reading_rules TEXT,
        FOREIGN KEY(household_id, digest) REFERENCES source_blobs(household_id, digest),
        CHECK ((state = 'approved') = (approved_version IS NOT NULL)),
        CHECK ((approved_version IS NULL) = (reading_rules IS NULL)),
        CHECK ((recipe_id IS NULL) = (approved_revision IS NULL)),
        CHECK (recipe_id IS NULL OR state = 'approved')
    )""",
    "CREATE INDEX image_sources_blob ON image_sources(household_id, digest)",
    "CREATE INDEX image_sources_recipe ON image_sources(recipe_id)",
    """CREATE TABLE image_transcripts (
        id TEXT PRIMARY KEY NOT NULL,
        source_id TEXT NOT NULL UNIQUE REFERENCES image_sources(id),
        version INTEGER NOT NULL,
        text TEXT NOT NULL,
        actor_id TEXT NOT NULL REFERENCES users(id),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )""",
))

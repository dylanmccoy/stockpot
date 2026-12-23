"""The one picture a recipe keeps: a photo, whose bytes live in `source_blobs`, or a chosen drawing.

A null passes a CHECK, so each rule compares what is null. The size limit and the drawing's lists
stay in code, where they can grow without a table change.
"""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    """CREATE TABLE recipe_pictures (
        recipe_id TEXT PRIMARY KEY NOT NULL REFERENCES recipes(id),
        household_id TEXT NOT NULL REFERENCES households(id),
        version INTEGER NOT NULL CHECK (version >= 1),
        digest TEXT,
        media_type TEXT CHECK (media_type IN ('image/jpeg', 'image/png')),
        width INTEGER CHECK (width >= 1),
        height INTEGER CHECK (height >= 1),
        origin TEXT,
        drawing TEXT CHECK (json_valid(drawing) AND json_type(drawing) = 'object'),
        actor_id TEXT NOT NULL REFERENCES users(id),
        updated_at TEXT NOT NULL,
        FOREIGN KEY(household_id, digest) REFERENCES source_blobs(household_id, digest),
        CHECK ((digest IS NULL) = (drawing IS NOT NULL)),
        CHECK ((digest IS NULL) = (media_type IS NULL)),
        CHECK ((digest IS NULL) = (width IS NULL)),
        CHECK ((digest IS NULL) = (height IS NULL)),
        CHECK (origin IS NULL OR digest IS NOT NULL)
    )""",
    "CREATE INDEX recipe_pictures_blob ON recipe_pictures(household_id, digest)",
))

"""Cook reviews and immutable cook records."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    """CREATE TABLE cook_reviews (
        id TEXT PRIMARY KEY, actor_id TEXT NOT NULL REFERENCES users(id),
        household_id TEXT NOT NULL REFERENCES households(id), recipe_id TEXT NOT NULL REFERENCES recipes(id),
        revision_id TEXT NOT NULL REFERENCES revisions(id), snapshot TEXT NOT NULL,
        -- What a split of two foods made of its lines. The snapshot never changes.
        checked_again TEXT)""",
    """CREATE TABLE cook_records (
        id TEXT PRIMARY KEY, review_id TEXT NOT NULL UNIQUE REFERENCES cook_reviews(id),
        actor_id TEXT NOT NULL REFERENCES users(id), household_id TEXT NOT NULL REFERENCES households(id),
        recipe_id TEXT NOT NULL REFERENCES recipes(id), revision_id TEXT NOT NULL REFERENCES revisions(id),
        created_at TEXT NOT NULL, result TEXT NOT NULL)""",
    """CREATE TRIGGER immutable_cook_record_update BEFORE UPDATE ON cook_records
        BEGIN SELECT RAISE(ABORT,'Cook records are immutable'); END""",
    """CREATE TRIGGER immutable_cook_record_delete BEFORE DELETE ON cook_records
        BEGIN SELECT RAISE(ABORT,'Cook records are immutable'); END""",
))

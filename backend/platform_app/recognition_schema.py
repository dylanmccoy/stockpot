"""What a person decided about one page reading. The reading itself is the result of its job in `owned_jobs`."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    """CREATE TABLE image_reading_decisions (
        job_id TEXT PRIMARY KEY NOT NULL REFERENCES owned_jobs(id),
        source_id TEXT NOT NULL REFERENCES image_sources(id),
        decisions TEXT NOT NULL,
        accepted_version INTEGER NOT NULL CHECK (accepted_version >= 1),
        actor_id TEXT NOT NULL REFERENCES users(id),
        accepted_at TEXT NOT NULL
    )""",
    "CREATE INDEX image_reading_decisions_source ON image_reading_decisions(source_id)",
))

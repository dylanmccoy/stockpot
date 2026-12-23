"""Who allowed which evaluation case for training, and which files of examples were made."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    # One row for each decision. The newest version decides. `case_digest` names what was allowed, and
    # it covers the hash of the original page, so it never leaves the server.
    """CREATE TABLE training_consents (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        manifest_id TEXT NOT NULL,
        case_id TEXT NOT NULL,
        version INTEGER NOT NULL CHECK (version >= 1),
        state TEXT NOT NULL CHECK (state IN ('allowed', 'revoked')),
        case_digest TEXT,
        reason TEXT,
        actor_id TEXT NOT NULL REFERENCES users(id),
        decided_at TEXT NOT NULL,
        UNIQUE (household_id, manifest_id, case_id, version),
        CHECK ((state = 'allowed') = (case_digest IS NOT NULL)),
        CHECK ((state = 'allowed') = (reason IS NOT NULL))
    )""",
    """CREATE TRIGGER training_consents_saved BEFORE UPDATE ON training_consents
        BEGIN SELECT RAISE(ABORT, 'A saved training decision cannot change'); END""",
    # `cases` holds the ID, the line digest and the consent version of each example, never its text.
    """CREATE TABLE training_exports (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        actor_id TEXT NOT NULL REFERENCES users(id),
        created_at TEXT NOT NULL,
        manifest_id TEXT NOT NULL,
        dataset_version TEXT NOT NULL,
        file_sha256 TEXT NOT NULL,
        byte_size INTEGER NOT NULL CHECK (byte_size > 0),
        cases TEXT NOT NULL CHECK (json_valid(cases))
    )""",
    "CREATE INDEX training_exports_household ON training_exports(household_id, created_at)",
    """CREATE TRIGGER training_exports_saved BEFORE UPDATE ON training_exports
        BEGIN SELECT RAISE(ABORT, 'A saved training export cannot change'); END""",
))

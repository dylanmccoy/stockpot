"""Learning storage and stable observation ordering."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    """CREATE TABLE learning_observation_order (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        observation_id TEXT NOT NULL UNIQUE REFERENCES observations(id) ON DELETE CASCADE
    )""",
    """CREATE TRIGGER order_learning_observation AFTER INSERT ON observations BEGIN
        INSERT INTO learning_observation_order(observation_id) VALUES (NEW.id); END""",
    """CREATE TABLE learning_rules (
        household_id TEXT NOT NULL REFERENCES households(id), owner_id TEXT NOT NULL,
        capability TEXT NOT NULL, version INTEGER NOT NULL, rule TEXT NOT NULL,
        PRIMARY KEY(household_id,owner_id,capability,version)
    )""",
    """CREATE TABLE learning_operations (
        actor_id TEXT NOT NULL REFERENCES users(id), operation_id TEXT NOT NULL,
        payload_hash TEXT NOT NULL, response TEXT NOT NULL, PRIMARY KEY(actor_id,operation_id)
    )""",
    """CREATE TABLE learning_state (
        household_id TEXT NOT NULL REFERENCES households(id), owner_id TEXT NOT NULL,
        capability TEXT NOT NULL, active_version INTEGER NOT NULL, enabled INTEGER NOT NULL,
        PRIMARY KEY(household_id,owner_id,capability)
    )""",
    """CREATE TABLE learning_runs (
        id TEXT PRIMARY KEY, household_id TEXT NOT NULL REFERENCES households(id),
        owner_id TEXT NOT NULL, capability TEXT NOT NULL, version INTEGER NOT NULL,
        fingerprint TEXT NOT NULL, result TEXT NOT NULL
    )""",
    """CREATE TABLE learning_resets (
        household_id TEXT NOT NULL REFERENCES households(id), owner_id TEXT NOT NULL,
        capability TEXT NOT NULL, subject TEXT NOT NULL, cutoff INTEGER NOT NULL,
        PRIMARY KEY(household_id,owner_id,capability,subject)
    )""",
    """CREATE TABLE learning_disabled (
        id TEXT PRIMARY KEY, household_id TEXT NOT NULL REFERENCES households(id),
        owner_id TEXT NOT NULL, capability TEXT NOT NULL,
        start_sequence INTEGER NOT NULL, end_sequence INTEGER
    )""",
    """CREATE TABLE learning_invalidations (
        household_id TEXT NOT NULL REFERENCES households(id), observation_id TEXT PRIMARY KEY,
        sequence INTEGER NOT NULL, event_time TEXT NOT NULL, supersedes TEXT NOT NULL
    )""",
    """CREATE TABLE learning_overrides (
        household_id TEXT NOT NULL REFERENCES households(id), owner_id TEXT NOT NULL,
        capability TEXT NOT NULL, subject TEXT NOT NULL, value TEXT NOT NULL,
        PRIMARY KEY(household_id,owner_id,capability,subject)
    )""",
))

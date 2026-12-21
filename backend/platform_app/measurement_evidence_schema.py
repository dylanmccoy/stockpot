"""Immutable measurement evidence and household unit preferences."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    """CREATE TABLE measurement_evidence (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        actor_id TEXT NOT NULL REFERENCES users(id),
        payload TEXT NOT NULL
    )""",
    """CREATE TRIGGER immutable_measurement_update BEFORE UPDATE ON measurement_evidence
       BEGIN SELECT RAISE(ABORT, 'Evidence is immutable'); END""",
    """CREATE TRIGGER immutable_measurement_delete BEFORE DELETE ON measurement_evidence
       BEGIN SELECT RAISE(ABORT, 'Evidence is immutable'); END""",
    """CREATE TABLE measurement_preferences (
        household_id TEXT NOT NULL REFERENCES households(id),
        food_key TEXT NOT NULL, state TEXT NOT NULL, basis TEXT NOT NULL,
        unit TEXT NOT NULL, PRIMARY KEY(household_id, food_key, state, basis)
    )""",
))

"""Cook sessions: one immutable snapshot each, the recipes it pins and the lines checked so far."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    """CREATE TABLE cook_sessions (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        actor_id TEXT NOT NULL REFERENCES users(id),
        started_at TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('active','abandoned')),
        version INTEGER NOT NULL CHECK(version >= 1),
        snapshot TEXT NOT NULL
    )""",
    "CREATE INDEX cook_sessions_household ON cook_sessions(household_id, state)",
    """CREATE TRIGGER immutable_cook_session_snapshot BEFORE UPDATE OF snapshot ON cook_sessions
       BEGIN SELECT RAISE(ABORT, 'A cook session keeps the snapshot it started with'); END""",
    """CREATE TABLE cook_session_pins (
        cook_session_id TEXT NOT NULL REFERENCES cook_sessions(id) ON DELETE CASCADE,
        recipe_id TEXT NOT NULL REFERENCES recipes(id),
        revision_id TEXT NOT NULL REFERENCES revisions(id),
        PRIMARY KEY(cook_session_id, revision_id)
    )""",
    "CREATE INDEX cook_session_pins_recipe ON cook_session_pins(recipe_id)",
    # A row means checked. Unchecking a line deletes its row.
    """CREATE TABLE cook_session_checks (
        cook_session_id TEXT NOT NULL REFERENCES cook_sessions(id) ON DELETE CASCADE,
        scope_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('ingredient','step')),
        line_id TEXT NOT NULL,
        PRIMARY KEY(cook_session_id, scope_id, kind, line_id)
    )""",
))

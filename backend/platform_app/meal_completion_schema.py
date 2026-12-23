"""Cook reviews of whole meals, the records made from them and the parts already recorded."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    # Pending only. Completing or abandoning the cook session deletes its reviews.
    """CREATE TABLE meal_cook_reviews (
        id TEXT PRIMARY KEY NOT NULL,
        cook_session_id TEXT NOT NULL REFERENCES cook_sessions(id) ON DELETE CASCADE,
        actor_id TEXT NOT NULL REFERENCES users(id),
        review TEXT NOT NULL,
        UNIQUE(cook_session_id, actor_id)
    )""",
    # The cook session's own pins name every recipe revision, and a record keeps the cook session.
    """CREATE TABLE meal_cook_records (
        id TEXT PRIMARY KEY NOT NULL,
        cook_session_id TEXT NOT NULL REFERENCES cook_sessions(id),
        actor_id TEXT NOT NULL REFERENCES users(id),
        created_at TEXT NOT NULL,
        result TEXT NOT NULL
    )""",
    "CREATE INDEX meal_cook_records_session ON meal_cook_records(cook_session_id)",
    # One effect per dish or batch of a cook session, whoever records it.
    """CREATE TABLE meal_cook_scopes (
        cook_session_id TEXT NOT NULL REFERENCES cook_sessions(id),
        scope_id TEXT NOT NULL,
        record_id TEXT NOT NULL REFERENCES meal_cook_records(id),
        PRIMARY KEY(cook_session_id, scope_id)
    )""",
    *(f"""CREATE TRIGGER immutable_{table}_{action} BEFORE {action.upper()} ON {table}
        BEGIN SELECT RAISE(ABORT,'Cook records are immutable'); END"""
      for table in ("meal_cook_records", "meal_cook_scopes") for action in ("update", "delete")),
))

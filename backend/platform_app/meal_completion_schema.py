"""Cook reviews of a meal or some of its parts, the records made from them, the parts already recorded and the
records that were undone."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    # Pending only. Recording a part deletes every review that holds it. Closing the cook session deletes the rest.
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
    # One effect per dish or batch of a cook session, whoever records it, and at most one stock credit for what was kept.
    """CREATE TABLE meal_cook_scopes (
        cook_session_id TEXT NOT NULL REFERENCES cook_sessions(id),
        scope_id TEXT NOT NULL,
        record_id TEXT NOT NULL REFERENCES meal_cook_records(id),
        credit_change_id TEXT UNIQUE REFERENCES stock_changes(id),
        PRIMARY KEY(cook_session_id, scope_id)
    )""",
    # A record never changes, so a row here says that it was undone. It still keeps its recipes.
    """CREATE TABLE meal_cook_undos (
        record_id TEXT PRIMARY KEY NOT NULL REFERENCES meal_cook_records(id),
        undone_by TEXT NOT NULL REFERENCES users(id),
        undone_at TEXT NOT NULL
    )""",
    *(f"""CREATE TRIGGER immutable_{table}_{action} BEFORE {action.upper()} ON {table}
        BEGIN SELECT RAISE(ABORT,'Cook records are immutable'); END"""
      for table in ("meal_cook_records", "meal_cook_scopes", "meal_cook_undos") for action in ("update", "delete")),
))

"""Versioned, isolated platform database. Existing unrecognized files are never modified."""

from contextlib import contextmanager
from pathlib import Path
import sqlite3

from sqlalchemy import create_engine, event, text
from sqlalchemy.engine import URL

BASELINE = (
    "CREATE TABLE platform_version (version INTEGER NOT NULL)",
    "INSERT INTO platform_version VALUES (1)",
    """CREATE TABLE households (
        id TEXT PRIMARY KEY NOT NULL
    )""",
    """CREATE TABLE users (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL
    )""",
    """CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id),
        expires_at INTEGER NOT NULL
    )""",
    """CREATE TABLE recipes (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        head_id TEXT REFERENCES revisions(id)
    )""",
    """CREATE TABLE revisions (
        id TEXT PRIMARY KEY NOT NULL,
        recipe_id TEXT NOT NULL REFERENCES recipes(id),
        number INTEGER NOT NULL,
        parent_id TEXT REFERENCES revisions(id),
        actor_id TEXT NOT NULL REFERENCES users(id),
        created_at TEXT NOT NULL,
        document TEXT NOT NULL,
        UNIQUE(recipe_id, number)
    )""",
    "CREATE TRIGGER immutable_revision_update BEFORE UPDATE ON revisions BEGIN SELECT RAISE(ABORT, 'Revisions are immutable'); END",
    "CREATE TRIGGER immutable_revision_delete BEFORE DELETE ON revisions BEGIN SELECT RAISE(ABORT, 'Revisions are immutable'); END",
    """CREATE TABLE operations (
        actor_id TEXT NOT NULL REFERENCES users(id),
        operation_id TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        response TEXT NOT NULL,
        PRIMARY KEY(actor_id, operation_id)
    )""",
    """CREATE TABLE observations (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        actor_id TEXT NOT NULL REFERENCES users(id),
        operation_id TEXT NOT NULL,
        event_key TEXT NOT NULL,
        envelope TEXT NOT NULL,
        UNIQUE(actor_id, operation_id, event_key)
    )""",
)


def open_database(path: Path):
    """Initialize a new file or validate the platform version before opening it for writes."""
    path = path.resolve()
    if path.exists():
        try:
            with sqlite3.connect(path.as_uri() + "?mode=ro", uri=True) as connection:
                versions = connection.execute("SELECT version FROM platform_version").fetchall()
        except sqlite3.Error as exc:
            raise RuntimeError("Refusing an unrecognized database; choose a new platform path") from exc
        if versions != [(1,)]:
            raise RuntimeError("Unsupported platform schema version")
    else:
        path.parent.mkdir(parents=True, exist_ok=True)
        # Exclusive creation prevents accidentally initializing a concurrently created file.
        with path.open("xb"):
            pass
        engine = create_engine(URL.create("sqlite", database=str(path)))
        try:
            with engine.connect() as connection:
                connection.exec_driver_sql("BEGIN IMMEDIATE")
                for statement in BASELINE:
                    connection.exec_driver_sql(statement)
                connection.commit()
        finally:
            engine.dispose()
    engine = create_engine(
        URL.create("sqlite", database=str(path)),
        connect_args={"check_same_thread": False, "timeout": 5},
    )

    @event.listens_for(engine, "connect")
    def configure(connection, _):
        connection.execute("PRAGMA foreign_keys=ON")

    return engine


@contextmanager
def write_transaction(engine):
    """Serialize the short check-and-write section across connections."""
    with engine.connect() as connection:
        connection.exec_driver_sql("BEGIN IMMEDIATE")
        try:
            yield connection
            connection.commit()
        except BaseException:
            connection.rollback()
            raise


def one(connection, sql, **params):
    return connection.execute(text(sql), params).mappings().first()

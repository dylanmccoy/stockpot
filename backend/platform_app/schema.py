"""Create and check a SQLite file from feature definitions.

The registry lives in `database.FEATURES`. This module imports no feature, so any
`*_schema` module can import `Feature` without a cycle.
"""
from contextlib import closing
from dataclasses import dataclass
from functools import lru_cache
import hashlib
from pathlib import Path
import shutil
import sqlite3
from tempfile import TemporaryDirectory

MARKER = "CREATE TABLE platform_version (version TEXT NOT NULL)"


@dataclass(frozen=True)
class Feature:
    """One feature's tables, indexes and triggers, with the rows it must always have.

    Each seed is an insert statement and its values. Seeded tables need an `id` column.
    """
    ddl: tuple[str, ...]
    seeds: tuple[tuple[str, tuple], ...] = ()


class SchemaError(Exception):
    """A file does not have exactly the current definitions."""


@dataclass(frozen=True)
class _Expected:
    identity: str
    objects: dict
    seed_ids: dict


def create(connection, features):
    """Apply every definition, seed and the identity in one transaction."""
    connection.execute("PRAGMA foreign_keys=ON")
    connection.execute("BEGIN IMMEDIATE")
    try:
        _build(connection, features)
        connection.execute("INSERT INTO platform_version VALUES (?)", (_expected(features).identity,))
        connection.execute("COMMIT")
    except BaseException:
        connection.rollback()
        raise


def open_read_only(path: Path, features):
    """Open a file that matches the definitions, or raise SchemaError and change nothing."""
    try:
        # Even a read-only open leaves -wal and -shm files beside a write-ahead file.
        if _is_write_ahead(path):
            check_copy(path, features)
        connection = _connect(path, "mode=ro")
        try:
            check(connection, features)
        except BaseException:
            connection.close()
            raise
        return connection
    except sqlite3.DatabaseError as exc:
        if getattr(exc, "sqlite_errorcode", None) == sqlite3.SQLITE_NOTADB:
            raise SchemaError("it is not a SQLite database") from exc
        raise


def check_copy(path, features):
    """Check what a file holds after SQLite recovery, without letting recovery touch the file."""
    path = path.resolve()
    with TemporaryDirectory() as folder:
        copy = Path(folder) / path.name
        # The side file goes first. Replaying it also repairs pages that change while the main file is copied.
        for suffix in ("-journal", "-wal", ""):
            source = path.with_name(path.name + suffix)
            if not suffix or source.exists():
                shutil.copyfile(source, copy.with_name(source.name))
        with closing(_connect(copy, "mode=rw")) as connection:
            check(connection, features)


def check(connection, features):
    """Compare the actual structure, identity and seed rows with the definitions."""
    _check_objects(connection, features)
    expected = _expected(features)
    identities = [row[0] for row in connection.execute("SELECT version FROM platform_version")]
    if identities != [expected.identity]:
        raise SchemaError(f"its schema identity is {identities!r}, not {expected.identity!r}")
    for table, required in expected.seed_ids.items():
        missing = sorted(required - _ids(connection, table))
        if missing:
            raise SchemaError(f"{table} is missing required rows: {_some(missing)}")


def _connect(path, mode):
    return sqlite3.connect(f"{path.resolve().as_uri()}?{mode}", uri=True, timeout=30)


def _is_write_ahead(path):
    """Tell whether a file uses write-ahead logging, without creating anything beside it.

    A write-ahead file needs shared memory, so a read-only open without locks fails with
    SQLITE_CANTOPEN. Other files open. Reading the header directly would drop this process's
    other locks on the file.
    """
    with closing(_connect(path, "mode=ro&nolock=1")) as connection:
        try:
            connection.execute("SELECT count(*) FROM sqlite_schema").fetchone()
        except sqlite3.DatabaseError as exc:
            return getattr(exc, "sqlite_errorcode", None) == sqlite3.SQLITE_CANTOPEN
    return False


def _build(connection, features):
    connection.execute(MARKER)
    for feature in features:
        for statement in feature.ddl:
            connection.execute(statement)
    for feature in features:
        for statement, values in feature.seeds:
            connection.execute(statement, values)


def _objects(connection):
    """Every table, index, trigger and view with its stored SQL, which holds all of its rules."""
    return {f"{kind} {name}": sql for kind, name, sql in connection.execute(
        "SELECT type, name, sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name")}


def _ids(connection, table):
    return {row[0] for row in connection.execute(f'SELECT id FROM "{table}"')}


@lru_cache(maxsize=8)
def _expected(features):
    """Build the definitions in memory, so SQLite itself says what a correct file contains."""
    with closing(sqlite3.connect(":memory:")) as connection:
        _build(connection, features)
        objects = _objects(connection)
        digest = hashlib.sha256(repr(sorted(objects.items())).encode())
        seed_ids = {}
        for table in sorted(name.removeprefix("table ") for name in objects if name.startswith("table ")):
            seeded = sorted(connection.execute(f'SELECT * FROM "{table}"').fetchall(), key=repr)
            if seeded:
                digest.update(repr((table, seeded)).encode())
                seed_ids[table] = _ids(connection, table)
        return _Expected(digest.hexdigest(), objects, seed_ids)


def _check_objects(connection, features):
    expected, actual = _expected(features).objects, _objects(connection)
    problems = [f"missing {name}" for name in expected if name not in actual]
    problems += [f"unexpected {name}" for name in actual if name not in expected]
    problems += [f"different {name}" for name in expected if name in actual and actual[name] != expected[name]]
    if problems:
        raise SchemaError(_some(problems))


def _some(items, limit=5):
    more = f" and {len(items) - limit} more" if len(items) > limit else ""
    return ", ".join(items[:limit]) + more

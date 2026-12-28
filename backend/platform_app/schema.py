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
# SQLite keeps the index of a full-text (FTS5) table in helper tables beside it, and makes them with it. Another
# SQLite may write their SQL otherwise, so only their columns count. `content` has one for each column of the table.
HELPER_COLUMNS = {"config": ("k", "v"), "data": ("id", "block"), "docsize": ("id", "sz"), "idx": ("segid", "term", "pgno")}


@dataclass(frozen=True)
class Feature:
    """One feature's tables, indexes and triggers, with the rows it must always have.

    Each seed is an insert statement and its values. Seeded tables need an `id` column.
    """
    ddl: tuple[str, ...]
    seeds: tuple[tuple[str, tuple], ...] = ()


class SchemaError(Exception):
    """A file does not have exactly these definitions. `identity` is the one it claims, if any."""

    def __init__(self, problem, identity=None):
        super().__init__(problem)
        self.identity = identity


SIDE_FILES = ("-journal", "-wal", "-shm")


def side_files(path):
    """What SQLite left beside a path. It would apply these to any other file that is put there."""
    return [side for suffix in SIDE_FILES if (side := path.with_name(path.name + suffix)).exists()]


def discard(path):
    """Delete an unfinished file of our own, with what SQLite left beside it."""
    for left in (path, *side_files(path)):
        left.unlink(missing_ok=True)


def identity_of(features):
    """What a file made from these definitions says it is."""
    return _expected(features).identity


@dataclass(frozen=True)
class _Expected:
    identity: str
    objects: dict
    seed_ids: dict
    helpers: dict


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
    expected, claimed = _expected(features), _claimed(connection)
    _check_objects(connection, features, claimed)
    if claimed != expected.identity:
        raise SchemaError(f"its schema identity is {claimed!r}, not {expected.identity!r}", claimed)
    for table, required in expected.seed_ids.items():
        missing = sorted(required - _ids(connection, table))
        if missing:
            raise SchemaError(f"{table} is missing required rows: {_some(missing)}", claimed)


def seed_rows(features):
    """The rows every file has, by table and ID. Each row is a dictionary of its columns."""
    with closing(sqlite3.connect(":memory:")) as connection:
        _build(connection, features)
        connection.row_factory = sqlite3.Row
        return {table: {row["id"]: dict(row) for row in connection.execute(f'SELECT * FROM "{table}"')}
                for table in _expected(features).seed_ids}


def definitions(features):
    """The SQL of every table, index, trigger and view by name, such as `table meals`."""
    return dict(_expected(features).objects)


def helper_tables(connection):
    """The tables in which SQLite keeps the index of a full-text table. It knows their names, so no other table is one."""
    return {name for name, in connection.execute(
        "SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'shadow'")}


def _claimed(connection):
    """The identity a file gives itself, or None if it is not a platform file."""
    if "table platform_version" not in _objects(connection):
        return None
    found = [row[0] for row in connection.execute("SELECT * FROM platform_version")]
    return found[0] if len(found) == 1 else found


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
    """Every table, index, trigger and view with its stored SQL, which holds all of its rules. Helper tables follow from another."""
    helpers = helper_tables(connection)
    return {f"{kind} {name}": sql for kind, name, sql in connection.execute(
        "SELECT type, name, sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name")
        if kind != "table" or name not in helpers}


def _columns(connection, table, hidden=True):
    return tuple(name for name, in connection.execute(
        "SELECT name FROM pragma_table_xinfo(?) WHERE hidden = 0 OR ? ORDER BY cid", (table, hidden)))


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
        helpers = {}
        for name, sql in objects.items():
            if sql.startswith("CREATE VIRTUAL TABLE"):
                table = name.removeprefix("table ")
                content = ("id", *(f"c{place}" for place in range(len(_columns(connection, table, hidden=False)))))
                helpers |= {f"{table}_{part}": columns for part, columns in {**HELPER_COLUMNS, "content": content}.items()}
        return _Expected(digest.hexdigest(), objects, seed_ids, helpers)


def _check_objects(connection, features, claimed):
    expected, actual = _expected(features).objects, _objects(connection)
    problems = [f"missing {name}" for name in expected if name not in actual]
    problems += [f"unexpected {name}" for name in actual if name not in expected]
    problems += [f"different {name}" for name in expected if name in actual and actual[name] != expected[name]]
    helpers = helper_tables(connection)
    for table, columns in _expected(features).helpers.items():
        if table not in helpers:
            problems.append(f"missing table {table}")
        elif _columns(connection, table) != columns:
            problems.append(f"different table {table}")
    if "table platform_version" not in actual:
        raise SchemaError("it is not a platform database")
    if problems:
        raise SchemaError(_some(problems), claimed)


def _some(items, limit=5):
    more = f" and {len(items) - limit} more" if len(items) > limit else ""
    return ", ".join(items[:limit]) + more

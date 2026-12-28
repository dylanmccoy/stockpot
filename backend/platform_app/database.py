"""One current platform schema and its transactions. Startup never changes a file of another version."""

from contextlib import closing, contextmanager
from contextvars import ContextVar
import os
from pathlib import Path
import sqlite3

from sqlalchemy import create_engine, event, text
from sqlalchemy.engine import URL

from platform_app import (
    accounts_schema, catalog_schema, conversion_schema, cook_plan_schema, meals_schema, cook_records_schema,
    cook_sessions_schema, evaluation_runs_schema, food_resolution_schema, grocery_schema, history_schema, image_source_schema, imports_schema,
    learning_schema, meal_completion_schema, measurement_evidence_schema, measurements_schema,
    observations_schema, operations_schema, owned_jobs_schema, prompt_exchange_schema, qualification_schema, recipe_pictures_schema,
    recipes_schema,
    migrations, recognition_schema, schema, span_resolution_schema, stage_schema, stock_schema, view_schema,
    evaluation_namespaces_schema,
    planned_meals_schema,
    training_export_schema,
    shopping_schema,
    recipe_tags_schema,
)
from platform_app.persistence import uid

# The only registration. Order matters where a trigger or seed needs an earlier table.
FEATURES = tuple(module.SCHEMA for module in (
    accounts_schema, recipes_schema, operations_schema, observations_schema, history_schema, imports_schema, image_source_schema,
    recipe_pictures_schema, stage_schema, prompt_exchange_schema, owned_jobs_schema, recognition_schema, conversion_schema, food_resolution_schema,
    span_resolution_schema, measurements_schema,
    measurement_evidence_schema, view_schema, catalog_schema, stock_schema, grocery_schema,
    cook_plan_schema, meals_schema, cook_sessions_schema, meal_completion_schema, cook_records_schema, learning_schema, evaluation_runs_schema,
    qualification_schema,
    evaluation_namespaces_schema,
    planned_meals_schema,
    training_export_schema,
    shopping_schema,
    recipe_tags_schema,
))


class IncompatibleDatabase(RuntimeError):
    """The file does not have this build's schema. Waiting or retrying cannot help."""


def overwrite_deleted(connection):
    """Overwrite most deleted text in the file, which a backup would copy. It is no proof that all is gone.

    For every connection that deletes from a household's file. Whether SQLite does it by itself depends on the Python.
    """
    connection.execute("PRAGMA secure_delete=ON")


def current_version():
    """The version this build reads and writes."""
    return migrations.version_of(FEATURES)


def open_known(path: Path):
    """Open a file of this version or an earlier one for reading. Returns it with its version.

    Raises schema.SchemaError for any other file and leaves it unchanged.
    """
    version = current_version()
    try:
        return _open_as(path, version), version
    except schema.SchemaError as exc:
        earlier = _earlier(exc)
        if earlier is None:
            raise
        return _open_as(path, earlier), earlier


def is_other_version(exc: schema.SchemaError):
    """Whether a refused file is of no version this build knows. Otherwise it is a damaged one."""
    return exc.identity != current_version().identity and migrations.find(exc.identity) is None


def _earlier(exc):
    """The earlier version that a refused file says it is."""
    found = migrations.find(exc.identity)
    return found if found and found.identity != current_version().identity else None


def _create(path):
    """Build the complete file under a temporary name, then publish it without replacing anything."""
    path.parent.mkdir(parents=True, exist_ok=True)
    building = path.with_name(f".{path.name}.{uid()}.tmp")
    try:
        with closing(sqlite3.connect(building, isolation_level=None)) as connection:
            schema.create(connection, FEATURES)
        try:
            os.link(building, path)
        except FileExistsError:
            pass  # Another process finished first. The caller checks its file.
    finally:
        building.unlink(missing_ok=True)


def _open_as(path, version):
    try:
        return schema.open_read_only(path, version.features)
    except sqlite3.OperationalError as exc:
        if getattr(exc, "sqlite_errorcode", None) != sqlite3.SQLITE_READONLY_ROLLBACK:
            raise
        _finish_interrupted_write(path, version)
        return schema.open_read_only(path, version.features)


def _finish_interrupted_write(path, version):
    """Let SQLite return to the last commit after a crash, but only in a file of this version."""
    journal = path.with_name(path.name + "-journal")
    try:
        schema.check_copy(path, version.features)
    except (schema.SchemaError, sqlite3.Error, FileNotFoundError):
        if journal.exists():
            raise
        return  # Another process recovered the file during the copy. The caller checks the result.
    with closing(sqlite3.connect(path)) as connection:
        connection.execute("SELECT count(*) FROM sqlite_schema").fetchone()


def open_database(path: Path):
    """Create an unused path or check an existing file, then open it for writes.

    The engine keeps the file open until it is disposed, so `migrate` can see that it is in use.
    """
    path = path.resolve()
    if not path.exists():
        if leftovers := schema.side_files(path):
            raise RuntimeError(f"Refusing to create {path} beside {leftovers[0].name}, which belongs to an earlier "
                               "file and would damage a new one. Move it away or choose another path.")
        _create(path)
    checked = path.stat()
    try:
        _open_as(path, current_version()).close()
    except (schema.SchemaError, sqlite3.Error) as exc:
        refusal = IncompatibleDatabase if isinstance(exc, schema.SchemaError) else RuntimeError
        raise refusal(_refusal(path, exc)) from exc
    engine = create_engine(
        URL.create("sqlite", database=str(path)),
        connect_args={"check_same_thread": False, "timeout": 5},
        hide_parameters=True,  # An error can end in a log, and the values are a household's words.
    )

    @event.listens_for(engine, "connect")
    def configure(connection, _):
        connection.execute("PRAGMA foreign_keys=ON")
        overwrite_deleted(connection)

    engine.connect().close()  # The pool keeps this connection.
    if not os.path.samestat(checked, path.stat()):
        engine.dispose()
        raise RuntimeError(f"{path} was replaced during the start. Start again.")
    return engine


def _refusal(path, exc):
    earlier = _earlier(exc) if isinstance(exc, schema.SchemaError) else None
    if earlier:
        return (f"Refusing an older database: {path} has version {earlier.label}, and this build needs version "
                f"{current_version().label}. The file was not changed. Stop the app and its worker, then run "
                f"`python -m platform_app.admin migrate --database {path} --archives <backup folder>`.")
    return (f"Refusing an unrecognized or incompatible database: {path} ({exc}). The file was not changed. "
            "Choose an unused platform path, or open this file with the build that created it.")


@contextmanager
def _locked(connection):
    """Commit what the block writes, or nothing of it."""
    connection.exec_driver_sql("BEGIN IMMEDIATE")
    try:
        yield
        connection.commit()
    except BaseException:
        connection.rollback()
        raise


@contextmanager
def write_transaction(engine):
    """Serialize the short check-and-write section across connections."""
    with engine.connect() as connection, _locked(connection):
        yield connection
    commits = _commits.get()
    if commits is not None:
        commits.append(True)


def one(connection, sql, **params):
    return connection.execute(text(sql), params).mappings().first()

@contextmanager
def read_transaction(engine):
    """Keep multi-query reads on one SQLite snapshot, including during removal."""
    with engine.connect() as connection:
        connection.exec_driver_sql("BEGIN")
        try:
            yield connection
        finally:
            connection.rollback()


_commits: ContextVar[list | None] = ContextVar("commits", default=None)


class CountCommits:
    """Lets a refusal say truthfully whether its request had already saved something."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        # A list, because a route runs in a thread with a copy of this context.
        token = _commits.set([])
        try:
            await self.app(scope, receive, send)
        finally:
            _commits.reset(token)


def request_committed():
    return bool(_commits.get())


def is_busy(exc):
    """Whether another connection held the lock past the wait, at any step of a transaction."""
    code = getattr(getattr(exc, "orig", exc), "sqlite_errorcode", None)
    return code is not None and code & 0xFF == sqlite3.SQLITE_BUSY


BRIEF_WAIT_MS = 200


@contextmanager
def brief_write_transaction(engine):
    """A write for housekeeping that a caller's read can do without. Raises quickly when the database is locked."""
    with engine.connect() as connection:
        before = connection.exec_driver_sql("PRAGMA busy_timeout").scalar()
        connection.exec_driver_sql(f"PRAGMA busy_timeout={BRIEF_WAIT_MS}")
        try:
            with _locked(connection):
                yield connection
        finally:
            # The pool hands this connection to other writes, which need the full wait.
            connection.exec_driver_sql(f"PRAGMA busy_timeout={int(before)}")

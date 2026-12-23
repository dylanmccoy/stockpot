"""One current platform schema and its transactions. Existing incompatible files are never modified."""

from contextlib import closing, contextmanager
import os
from pathlib import Path
import sqlite3

from sqlalchemy import create_engine, event, text
from sqlalchemy.engine import URL

from platform_app import (
    accounts_schema, catalog_schema, conversion_schema, cook_plan_schema, meals_schema, cook_records_schema,
    cook_sessions_schema, evaluation_runs_schema, food_resolution_schema, grocery_schema, history_schema, image_source_schema, imports_schema,
    learning_schema, meal_completion_schema, measurement_evidence_schema, measurements_schema,
    observations_schema, operations_schema, owned_jobs_schema, prompt_exchange_schema, qualification_schema, recipes_schema,
    recognition_schema, schema, span_resolution_schema, stage_schema, stock_schema, view_schema,
    evaluation_namespaces_schema,
    training_export_schema,
)
from platform_app.persistence import uid

# The only registration. Order matters where a trigger or seed needs an earlier table.
FEATURES = tuple(module.SCHEMA for module in (
    accounts_schema, recipes_schema, operations_schema, observations_schema, history_schema, imports_schema, image_source_schema,
    stage_schema, prompt_exchange_schema, owned_jobs_schema, recognition_schema, conversion_schema, food_resolution_schema,
    span_resolution_schema, measurements_schema,
    measurement_evidence_schema, view_schema, catalog_schema, stock_schema, grocery_schema,
    cook_plan_schema, meals_schema, cook_sessions_schema, meal_completion_schema, cook_records_schema, learning_schema, evaluation_runs_schema,
    qualification_schema,
    evaluation_namespaces_schema,
    training_export_schema,
))


class IncompatibleDatabase(RuntimeError):
    """The file does not have this build's schema. Waiting or retrying cannot help."""


def open_read_only(path: Path):
    """Open a compatible platform file for reading, or raise schema.SchemaError."""
    return schema.open_read_only(path, FEATURES)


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


def _check_file(path):
    try:
        open_read_only(path).close()
    except sqlite3.OperationalError as exc:
        if getattr(exc, "sqlite_errorcode", None) != sqlite3.SQLITE_READONLY_ROLLBACK:
            raise
        _finish_interrupted_write(path)
        open_read_only(path).close()


def _finish_interrupted_write(path):
    """Let SQLite return to the last commit after a crash, but only in a file this build may change."""
    journal = path.with_name(path.name + "-journal")
    try:
        schema.check_copy(path, FEATURES)
    except (schema.SchemaError, sqlite3.Error, FileNotFoundError):
        if journal.exists():
            raise
        return  # Another process recovered the file during the copy. The caller checks the result.
    with closing(sqlite3.connect(path)) as connection:
        connection.execute("SELECT count(*) FROM sqlite_schema").fetchone()


def open_database(path: Path):
    """Create an unused path or check an existing file, then open it for writes."""
    path = path.resolve()
    if not path.exists():
        _create(path)
    try:
        _check_file(path)
    except (schema.SchemaError, sqlite3.Error) as exc:
        refusal = IncompatibleDatabase if isinstance(exc, schema.SchemaError) else RuntimeError
        raise refusal(
            f"Refusing an unrecognized or incompatible database: {path} ({exc}). The file was not changed. "
            "Choose an unused platform path, or open this file with the build that created it."
        ) from exc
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

@contextmanager
def read_transaction(engine):
    """Keep multi-query reads on one SQLite snapshot, including during removal."""
    with engine.connect() as connection:
        connection.exec_driver_sql("BEGIN")
        try:
            yield connection
        finally:
            connection.rollback()

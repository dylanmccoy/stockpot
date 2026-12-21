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


MIGRATION_2 = (
    """CREATE TABLE source_blobs (
        household_id TEXT NOT NULL REFERENCES households(id),
        digest TEXT NOT NULL, compressed BLOB NOT NULL, byte_size INTEGER NOT NULL,
        PRIMARY KEY(household_id, digest)
    )""",
    """CREATE TABLE import_sources (
        id TEXT PRIMARY KEY NOT NULL, household_id TEXT NOT NULL,
        digest TEXT NOT NULL, origin TEXT, method TEXT NOT NULL, encoding TEXT NOT NULL, media_type TEXT NOT NULL,
        captured_at TEXT NOT NULL, category TEXT NOT NULL,
        FOREIGN KEY(household_id, digest) REFERENCES source_blobs(household_id, digest)
    )""",
    """CREATE TABLE imports (
        id TEXT PRIMARY KEY NOT NULL, household_id TEXT NOT NULL REFERENCES households(id),
        source_id TEXT NOT NULL REFERENCES import_sources(id), state TEXT NOT NULL,
        head_id TEXT REFERENCES import_drafts(id), recipe_id TEXT REFERENCES recipes(id)
    )""",
    """CREATE TABLE import_drafts (
        id TEXT PRIMARY KEY NOT NULL, import_id TEXT NOT NULL REFERENCES imports(id),
        parent_id TEXT REFERENCES import_drafts(id), document TEXT NOT NULL,
        actor_id TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL,
        kind TEXT NOT NULL
    )""",
    "CREATE TRIGGER immutable_import_draft_update BEFORE UPDATE ON import_drafts BEGIN SELECT RAISE(ABORT, 'Draft revisions are immutable'); END",
    """CREATE TABLE import_runs (
        id TEXT PRIMARY KEY NOT NULL, import_id TEXT NOT NULL REFERENCES imports(id),
        version TEXT NOT NULL, evidence TEXT NOT NULL
    )""",
    """CREATE TABLE import_operations (
        actor_id TEXT NOT NULL REFERENCES users(id), operation_id TEXT NOT NULL,
        payload_hash TEXT NOT NULL, response TEXT NOT NULL,
        PRIMARY KEY(actor_id, operation_id)
    )""",
    "UPDATE platform_version SET version = 2",
)

MIGRATION_3 = (
    """CREATE TABLE prompt_exchanges (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        recipe_id TEXT NOT NULL REFERENCES recipes(id),
        base_revision TEXT NOT NULL REFERENCES revisions(id),
        actor_id TEXT NOT NULL REFERENCES users(id),
        state TEXT NOT NULL CHECK (state IN ('exported', 'validated', 'approved', 'rejected', 'cancelled')),
        prompt_version TEXT NOT NULL,
        prompt_sha256 TEXT NOT NULL,
        redaction_count INTEGER NOT NULL,
        draft_response TEXT,
        draft_format TEXT,
        validated_document TEXT,
        applied_revision TEXT REFERENCES revisions(id),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )""",
    "UPDATE platform_version SET version = 3",
)

from platform_app.catalog_schema import CATALOG_TABLES, MIGRATION_5
from platform_app.stock_schema import STOCK_TABLES, MIGRATION_9
from platform_app.grocery_schema import GROCERY_TABLES, MIGRATION_10
from platform_app.stage_schema import STAGE_TABLES, MIGRATION_12
from platform_app.learning_schema import LEARNING_TABLES, MIGRATION_13
from platform_app.view_schema import VIEW_TABLES, MIGRATION_17

# Owner-scoped durable jobs (P22A1a). The owner is synthetic: no foreign key to a domain table.
OWNED_JOB_TABLES = frozenset({"owned_jobs", "owned_job_grants"})
MIGRATION_15 = (
    """CREATE TABLE owned_jobs (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        owner_kind TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        input_version INTEGER NOT NULL CHECK (input_version >= 1),
        input_digest TEXT NOT NULL,
        task TEXT NOT NULL,
        attempt INTEGER NOT NULL CHECK (attempt >= 1),
        frozen_input TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('queued', 'sending', 'uncertain', 'submitted', 'complete',
            'cancelled', 'failed', 'superseded', 'needs_attention')),
        problem TEXT,
        detail TEXT,
        next_due REAL NOT NULL,
        claim_token TEXT,
        claim_expires REAL,
        remote_id TEXT,
        cancel_requested INTEGER NOT NULL DEFAULT 0 CHECK (cancel_requested IN (0, 1)),
        calls INTEGER NOT NULL DEFAULT 0 CHECK (calls >= 0),
        active_seconds REAL NOT NULL DEFAULT 0 CHECK (active_seconds >= 0),
        result TEXT,
        created_at REAL NOT NULL,
        updated_at REAL NOT NULL,
        UNIQUE(household_id, owner_kind, owner_id, input_version, input_digest, task, attempt)
    )""",
    "CREATE INDEX owned_jobs_due ON owned_jobs(state, next_due)",
    "CREATE INDEX owned_jobs_owner ON owned_jobs(household_id, owner_kind, owner_id, task)",
    """CREATE TABLE owned_job_grants (
        household_id TEXT NOT NULL REFERENCES households(id),
        owner_kind TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        task TEXT NOT NULL,
        grants INTEGER NOT NULL CHECK (grants >= 0),
        PRIMARY KEY(household_id, owner_kind, owner_id, task)
    )""",
    "UPDATE platform_version SET version = 15",
)

CURRENT_SCHEMA_VERSION = 17
SCHEMA_TABLES = VIEW_TABLES | LEARNING_TABLES | STAGE_TABLES | GROCERY_TABLES | STOCK_TABLES | CATALOG_TABLES | OWNED_JOB_TABLES | frozenset(
    {
        "platform_version",
        "households",
        "users",
        "sessions",
        "recipes",
        "revisions",
        "operations",
        "observations",
        "source_blobs",
        "import_sources",
        "imports",
        "import_drafts",
        "import_runs",
        "import_operations",
        "prompt_exchanges",
        "purge_authorizations",
        "lifecycle_operations",
        "personal_display_preferences",
        "household_measurement_settings",
        "measurement_evidence",
        "measurement_preferences",
        "cook_plans",
        "cook_reviews",
        "cook_records",
        "conversions",
    }
)


MIGRATION_4 = (
    "ALTER TABLE recipes ADD COLUMN archived INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE recipes ADD COLUMN source_revision_id TEXT REFERENCES revisions(id)",
    "ALTER TABLE revisions ADD COLUMN reason TEXT",
    "CREATE TABLE purge_authorizations (recipe_id TEXT PRIMARY KEY REFERENCES recipes(id))",
    "DROP TRIGGER immutable_revision_delete",
    """CREATE TRIGGER immutable_revision_delete BEFORE DELETE ON revisions
       WHEN NOT EXISTS (SELECT 1 FROM purge_authorizations WHERE recipe_id = OLD.recipe_id)
       BEGIN SELECT RAISE(ABORT, 'Revisions are immutable'); END""",
    "CREATE TABLE lifecycle_operations (actor_id TEXT NOT NULL REFERENCES users(id), operation_id TEXT NOT NULL, payload_hash TEXT NOT NULL, response TEXT NOT NULL, PRIMARY KEY(actor_id, operation_id))",
    "UPDATE platform_version SET version = 4",
)


MIGRATION_6 = (
    """CREATE TABLE personal_display_preferences (
        user_id TEXT PRIMARY KEY REFERENCES users(id),
        mode TEXT NOT NULL CHECK(mode IN ('original', 'metric', 'us'))
    )""",
    """INSERT INTO personal_display_preferences (user_id, mode)
        SELECT actor_id, json_extract(envelope, '$.result') FROM observations o
        WHERE json_extract(envelope, '$.action') = 'display.personal_units'
        AND json_extract(envelope, '$.result') IN ('original', 'metric', 'us')
        AND o.rowid = (SELECT MAX(o2.rowid) FROM observations o2 WHERE o2.actor_id = o.actor_id
            AND json_extract(o2.envelope, '$.action') = 'display.personal_units')""",
    "UPDATE platform_version SET version = 6",
)


MIGRATION_7 = (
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
    "UPDATE platform_version SET version = 7",
)


MIGRATION_8 = (
    """CREATE TABLE cook_plans (
        actor_id TEXT NOT NULL REFERENCES users(id),
        recipe_id TEXT NOT NULL REFERENCES recipes(id),
        revision_id TEXT NOT NULL REFERENCES revisions(id),
        version INTEGER NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY(actor_id, recipe_id)
    )""",
    "UPDATE platform_version SET version = 8",
)


MIGRATION_11 = (
    """CREATE TABLE cook_reviews (
        id TEXT PRIMARY KEY, actor_id TEXT NOT NULL REFERENCES users(id),
        household_id TEXT NOT NULL REFERENCES households(id), recipe_id TEXT NOT NULL REFERENCES recipes(id),
        revision_id TEXT NOT NULL REFERENCES revisions(id), snapshot TEXT NOT NULL)""",
    """CREATE TABLE cook_records (
        id TEXT PRIMARY KEY, review_id TEXT NOT NULL UNIQUE REFERENCES cook_reviews(id),
        actor_id TEXT NOT NULL REFERENCES users(id), household_id TEXT NOT NULL REFERENCES households(id),
        recipe_id TEXT NOT NULL REFERENCES recipes(id), revision_id TEXT NOT NULL REFERENCES revisions(id),
        created_at TEXT NOT NULL, result TEXT NOT NULL)""",
    """CREATE TRIGGER immutable_cook_record_update BEFORE UPDATE ON cook_records
        BEGIN SELECT RAISE(ABORT,'Cook records are immutable'); END""",
    """CREATE TRIGGER immutable_cook_record_delete BEFORE DELETE ON cook_records
        BEGIN SELECT RAISE(ABORT,'Cook records are immutable'); END""",
    "UPDATE platform_version SET version = 11",
)


MIGRATION_14 = (
    """ALTER TABLE personal_display_preferences RENAME TO old_personal_display_preferences""",
    """CREATE TABLE personal_display_preferences (
        user_id TEXT PRIMARY KEY REFERENCES users(id),
        mode TEXT NOT NULL CHECK(mode IN ('original','metric','us','weight_first'))
    )""",
    """INSERT INTO personal_display_preferences SELECT * FROM old_personal_display_preferences""",
    """DROP TABLE old_personal_display_preferences""",
    """CREATE TABLE household_measurement_settings (
        household_id TEXT PRIMARY KEY REFERENCES households(id),
        trusted_estimates INTEGER NOT NULL CHECK(trusted_estimates IN (0,1))
    )""",
    "UPDATE platform_version SET version = 14",
)


MIGRATION_16 = (
    """CREATE TABLE conversions (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        recipe_id TEXT NOT NULL REFERENCES recipes(id),
        base_revision TEXT NOT NULL REFERENCES revisions(id),
        actor_id TEXT NOT NULL REFERENCES users(id),
        state TEXT NOT NULL CHECK (state IN ('review', 'approved', 'rejected', 'cancelled')),
        version INTEGER NOT NULL,
        provenance TEXT NOT NULL,
        document TEXT NOT NULL,
        passages TEXT NOT NULL,
        warnings TEXT NOT NULL,
        applied_revision TEXT REFERENCES revisions(id),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )""",
    "UPDATE platform_version SET version = 16",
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
        if versions not in ([(1,)], [(2,)], [(3,)], [(4,)], [(5,)], [(6,)], [(7,)], [(8,)], [(9,)], [(10,)], [(11,)], [(12,)], [(13,)], [(14,)], [(15,)], [(16,)], [(17,)]):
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

    with write_transaction(engine) as connection:
        version = connection.exec_driver_sql("SELECT version FROM platform_version").scalar_one()
        if version == 1:
            for statement in MIGRATION_2:
                connection.exec_driver_sql(statement)
            version = 2
        if version == 2:
            for statement in MIGRATION_3:
                connection.exec_driver_sql(statement)
            version = 3
        if version == 3:
            for statement in MIGRATION_4:
                connection.exec_driver_sql(statement)
            version = 4
        if version == 4:
            for statement in MIGRATION_5:
                connection.exec_driver_sql(statement)
            from platform_app.catalog_seed import seed
            seed(connection)
            version = 5
        if version == 5:
            for statement in MIGRATION_6:
                connection.exec_driver_sql(statement)
            version = 6
        if version == 6:
            for statement in MIGRATION_7:
                connection.exec_driver_sql(statement)
            version = 7
        if version == 7:
            for statement in MIGRATION_8:
                connection.exec_driver_sql(statement)
            version = 8
        if version == 8:
            for statement in MIGRATION_9:
                connection.exec_driver_sql(statement)
            version = 9
        if version == 9:
            for statement in MIGRATION_10:
                connection.exec_driver_sql(statement)
            version = 10
        if version == 10:
            for statement in MIGRATION_11:
                connection.exec_driver_sql(statement)
            version = 11
        if version == 11:
            for statement in MIGRATION_12:
                connection.exec_driver_sql(statement)
            version = 12
        if version == 12:
            for statement in MIGRATION_13:
                connection.exec_driver_sql(statement)
            version = 13
        if version == 13:
            for statement in MIGRATION_14:
                connection.exec_driver_sql(statement)
            version = 14
        if version == 14:
            for statement in MIGRATION_15:
                connection.exec_driver_sql(statement)
            version = 15
        if version == 15:
            for statement in MIGRATION_16:
                connection.exec_driver_sql(statement)
            version = 16
        if version == 16:
            for statement in MIGRATION_17:
                connection.exec_driver_sql(statement)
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

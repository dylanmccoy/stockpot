"""Imported evaluation cases. A namespace holds one whole bundle and never changes or goes away."""
from platform_app.schema import Feature


def _immutable(table, what):
    return tuple(f"""CREATE TRIGGER {table}_{event.lower()} BEFORE {event} ON {table}
        BEGIN SELECT RAISE(ABORT, '{what} cannot change'); END""" for event in ("UPDATE", "DELETE"))


SCHEMA = Feature(ddl=(
    """CREATE TABLE evaluation_namespaces (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        actor_id TEXT NOT NULL REFERENCES users(id),
        dataset_version TEXT NOT NULL,
        case_count INTEGER NOT NULL CHECK (case_count >= 1),
        byte_size INTEGER NOT NULL CHECK (byte_size >= 1),
        attachments TEXT NOT NULL CHECK (json_type(attachments) = 'array'),
        created_at TEXT NOT NULL,
        UNIQUE (id, household_id)
    )""",
    "CREATE INDEX evaluation_namespaces_household ON evaluation_namespaces(household_id)",
    """CREATE TABLE evaluation_namespace_cases (
        namespace_id TEXT NOT NULL,
        household_id TEXT NOT NULL,
        case_id TEXT NOT NULL,
        entry TEXT NOT NULL CHECK (json_type(entry) = 'object'),
        PRIMARY KEY (namespace_id, case_id),
        FOREIGN KEY (namespace_id, household_id) REFERENCES evaluation_namespaces(id, household_id)
    )""",
    *_immutable("evaluation_namespaces", "Imported cases"),
    *_immutable("evaluation_namespace_cases", "An imported case"),
    """CREATE TRIGGER evaluation_namespace_cases_whole BEFORE INSERT ON evaluation_namespace_cases
        WHEN (SELECT count(*) FROM evaluation_namespace_cases WHERE namespace_id = NEW.namespace_id)
            >= (SELECT case_count FROM evaluation_namespaces WHERE id = NEW.namespace_id)
        BEGIN SELECT RAISE(ABORT, 'Imported cases cannot change'); END""",
))

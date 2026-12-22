"""One operation receipt per client write. `about` lists the records whose removal erases the reply."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    """CREATE TABLE operations (
        actor_id TEXT NOT NULL REFERENCES users(id),
        operation_id TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        response TEXT NOT NULL,
        about TEXT NOT NULL,
        PRIMARY KEY(actor_id, operation_id)
    )""",
))

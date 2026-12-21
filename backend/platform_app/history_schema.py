"""Archive, fork and permanent removal."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    "CREATE TABLE purge_authorizations (recipe_id TEXT PRIMARY KEY REFERENCES recipes(id))",
    "CREATE TABLE lifecycle_operations (actor_id TEXT NOT NULL REFERENCES users(id), operation_id TEXT NOT NULL, payload_hash TEXT NOT NULL, response TEXT NOT NULL, PRIMARY KEY(actor_id, operation_id))",
))

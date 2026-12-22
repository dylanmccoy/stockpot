"""Archive, fork and permanent removal."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    "CREATE TABLE purge_authorizations (recipe_id TEXT PRIMARY KEY REFERENCES recipes(id))",
))

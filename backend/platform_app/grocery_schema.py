"""Grocery drafts and purchase defaults. Forward-only migration 10."""
GROCERY_TABLES = frozenset({"grocery_lists", "purchase_defaults", "grocery_operations"})
MIGRATION_10 = (
    """CREATE TABLE grocery_lists (
        id TEXT PRIMARY KEY, household_id TEXT NOT NULL REFERENCES households(id),
        actor_id TEXT NOT NULL REFERENCES users(id), recipe_id TEXT NOT NULL REFERENCES recipes(id),
        revision_id TEXT NOT NULL REFERENCES revisions(id), plan_version INTEGER NOT NULL,
        version INTEGER NOT NULL, created_at TEXT NOT NULL, data TEXT NOT NULL,
        UNIQUE(actor_id,recipe_id,plan_version))""",
    """CREATE TABLE purchase_defaults (
        household_id TEXT NOT NULL REFERENCES households(id), food_id TEXT NOT NULL REFERENCES foods(id),
        unit TEXT NOT NULL, state TEXT NOT NULL, basis TEXT NOT NULL, size TEXT NOT NULL, version INTEGER NOT NULL,
        PRIMARY KEY(household_id,food_id,unit,state,basis))""",
    """CREATE TABLE grocery_operations (
        actor_id TEXT NOT NULL REFERENCES users(id), operation_id TEXT NOT NULL,
        payload_hash TEXT NOT NULL, response TEXT NOT NULL, list_id TEXT,
        PRIMARY KEY(actor_id,operation_id))""",
    "UPDATE platform_version SET version=10",
)
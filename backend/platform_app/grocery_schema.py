"""Grocery drafts, purchase defaults and their receipts."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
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
))

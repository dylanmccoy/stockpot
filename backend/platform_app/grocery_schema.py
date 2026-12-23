"""Grocery drafts and purchase defaults."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    # The dinner a list was made for. It outlives the saved meal, so `meal_id` is no foreign key.
    """CREATE TABLE grocery_meals (
        id TEXT PRIMARY KEY NOT NULL, household_id TEXT NOT NULL REFERENCES households(id),
        preview_digest TEXT NOT NULL, meal_id TEXT, meal_version INTEGER, name TEXT, multiplier TEXT NOT NULL,
        dishes TEXT NOT NULL, needs TEXT NOT NULL, created_at TEXT NOT NULL,
        CHECK((meal_id IS NULL) = (meal_version IS NULL)),
        UNIQUE(household_id,preview_digest))""",
    """CREATE TABLE grocery_meal_revisions (
        grocery_meal_id TEXT NOT NULL REFERENCES grocery_meals(id),
        revision_id TEXT NOT NULL REFERENCES revisions(id),
        PRIMARY KEY(grocery_meal_id,revision_id))""",
    "CREATE INDEX grocery_meal_revisions_revision ON grocery_meal_revisions(revision_id)",
    # One owner each: a recipe's plan or a dinner. A check on a null passes, so it asks IS NULL.
    """CREATE TABLE grocery_lists (
        id TEXT PRIMARY KEY, household_id TEXT NOT NULL REFERENCES households(id),
        actor_id TEXT NOT NULL REFERENCES users(id), recipe_id TEXT REFERENCES recipes(id),
        revision_id TEXT REFERENCES revisions(id), plan_version INTEGER,
        grocery_meal_id TEXT UNIQUE REFERENCES grocery_meals(id),
        version INTEGER NOT NULL, created_at TEXT NOT NULL, data TEXT NOT NULL,
        CHECK((recipe_id IS NULL) = (grocery_meal_id IS NOT NULL)
            AND (revision_id IS NULL) = (recipe_id IS NULL) AND (plan_version IS NULL) = (recipe_id IS NULL)),
        UNIQUE(actor_id,recipe_id,plan_version))""",
    """CREATE TABLE purchase_defaults (
        household_id TEXT NOT NULL REFERENCES households(id), food_id TEXT NOT NULL REFERENCES foods(id),
        unit TEXT NOT NULL, state TEXT NOT NULL, basis TEXT NOT NULL, size TEXT NOT NULL, version INTEGER NOT NULL,
        PRIMARY KEY(household_id,food_id,unit,state,basis))""",
))

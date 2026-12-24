"""Stock balances, their ledger and tap water."""
from platform_app.catalog_seed import alias_seed
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    """CREATE TABLE stock_settings (
        household_id TEXT NOT NULL REFERENCES households(id), scope TEXT NOT NULL CHECK(scope IN ('food','category')),
        target TEXT NOT NULL, mode TEXT CHECK(mode IN ('quantity','presence','always','untracked')),
        version INTEGER NOT NULL, PRIMARY KEY(household_id,scope,target))""",
    """CREATE TABLE stock_balances (
        household_id TEXT NOT NULL REFERENCES households(id), food_id TEXT NOT NULL REFERENCES foods(id),
        unit TEXT NOT NULL, state TEXT NOT NULL, basis TEXT NOT NULL, value TEXT NOT NULL,
        estimated INTEGER NOT NULL, version INTEGER NOT NULL, stale INTEGER NOT NULL,
        PRIMARY KEY(household_id,food_id,unit,state,basis))""",
    # `first_id` joins the entries of one change that touched the rows of several foods. It names the first.
    # `merge_id` names the food merge that moved the stock. That merge is saved after its entries.
    """CREATE TABLE stock_changes (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
        household_id TEXT NOT NULL REFERENCES households(id), food_id TEXT NOT NULL REFERENCES foods(id),
        unit TEXT NOT NULL, state TEXT NOT NULL, basis TEXT NOT NULL, mode TEXT NOT NULL,
        action TEXT NOT NULL, before_value TEXT NOT NULL, after_value TEXT NOT NULL,
        before_estimated INTEGER NOT NULL, estimated INTEGER NOT NULL, version INTEGER NOT NULL,
        actor_id TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL, reason TEXT NOT NULL,
        reverses_id TEXT UNIQUE REFERENCES stock_changes(id),
        first_id TEXT REFERENCES stock_changes(id),
        merge_id TEXT REFERENCES food_merges(id) DEFERRABLE INITIALLY DEFERRED)""",
    """CREATE TRIGGER immutable_stock_update BEFORE UPDATE ON stock_changes
        BEGIN SELECT RAISE(ABORT,'Stock history is immutable'); END""",
    """CREATE TRIGGER immutable_stock_delete BEFORE DELETE ON stock_changes
        BEGIN SELECT RAISE(ABORT,'Stock history is immutable'); END""",
), seeds=(
    ("""INSERT INTO foods(id,household_id,name,normalized,form,category_id,state)
        VALUES (?,NULL,?,?,'',NULL,'curated')""", ("food:tap-water", "Tap water", "tap water")),
    *(alias_seed(name, "tap-water") for name in (
        "water", "cold water", "warm water", "lukewarm water", "hot water", "boiling water")),
))

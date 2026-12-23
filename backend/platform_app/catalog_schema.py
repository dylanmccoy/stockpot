"""Food catalog tables and curated foods."""
from platform_app.catalog_seed import SEEDS
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    """CREATE TABLE food_categories (
        id TEXT PRIMARY KEY, household_id TEXT REFERENCES households(id),
        name TEXT NOT NULL, normalized TEXT NOT NULL
    )""",
    """CREATE UNIQUE INDEX category_scope_name ON food_categories(COALESCE(household_id,''),normalized)""",
    """CREATE TABLE foods (
        id TEXT PRIMARY KEY, household_id TEXT REFERENCES households(id),
        name TEXT NOT NULL, normalized TEXT NOT NULL, form TEXT NOT NULL,
        category_id TEXT REFERENCES food_categories(id),
        state TEXT NOT NULL CHECK(state IN ('curated','draft','approved'))
    )""",
    """CREATE UNIQUE INDEX food_scope_name_form ON foods(COALESCE(household_id,''),normalized,form)""",
    """CREATE TABLE food_aliases (
        id TEXT PRIMARY KEY, household_id TEXT REFERENCES households(id),
        food_id TEXT NOT NULL REFERENCES foods(id), name TEXT NOT NULL, normalized TEXT NOT NULL
    )""",
    """CREATE UNIQUE INDEX alias_scope_name ON food_aliases(COALESCE(household_id,''),normalized)""",
    """CREATE TABLE food_relations (
        id TEXT PRIMARY KEY, household_id TEXT REFERENCES households(id),
        source_id TEXT NOT NULL REFERENCES foods(id), target_id TEXT NOT NULL REFERENCES foods(id),
        kind TEXT NOT NULL CHECK(kind IN ('satisfies','substitute')),
        note TEXT NOT NULL, quantity_factor TEXT, requested_unit TEXT, substitute_unit TEXT, CHECK(source_id <> target_id)
    )""",
    """CREATE UNIQUE INDEX relation_scope ON food_relations(COALESCE(household_id,''),source_id,target_id,kind)""",
    # One household's food that now stands for another. A food with a row here is retired there.
    """CREATE TABLE food_redirects (
        household_id TEXT NOT NULL REFERENCES households(id), source_id TEXT NOT NULL REFERENCES foods(id),
        target_id TEXT NOT NULL REFERENCES foods(id), version INTEGER NOT NULL,
        PRIMARY KEY(household_id,source_id), CHECK(source_id <> target_id)
    )""",
    # What each merge changed. `stock_sequence` is the last stock change before anything that came later.
    """CREATE TABLE food_merges (
        id TEXT PRIMARY KEY NOT NULL, household_id TEXT NOT NULL REFERENCES households(id),
        actor_id TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL,
        source_id TEXT NOT NULL REFERENCES foods(id), survivor_id TEXT NOT NULL REFERENCES foods(id),
        decisions TEXT NOT NULL, effects TEXT NOT NULL, redirect_version INTEGER NOT NULL,
        stock_sequence INTEGER NOT NULL, CHECK(source_id <> survivor_id)
    )""",
    """CREATE TRIGGER immutable_merge_update BEFORE UPDATE ON food_merges
        BEGIN SELECT RAISE(ABORT,'A food merge is immutable'); END""",
    """CREATE TRIGGER immutable_merge_delete BEFORE DELETE ON food_merges
        BEGIN SELECT RAISE(ABORT,'A food merge is immutable'); END""",
    # A merge that was undone. Its redirect is gone, and `effects` holds what the undo changed, like the merge's own.
    """CREATE TABLE food_merge_undos (
        merge_id TEXT PRIMARY KEY NOT NULL REFERENCES food_merges(id), household_id TEXT NOT NULL REFERENCES households(id),
        actor_id TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL,
        effects TEXT NOT NULL, stock_sequence INTEGER NOT NULL
    )""",
    """CREATE TRIGGER immutable_merge_undo_update BEFORE UPDATE ON food_merge_undos
        BEGIN SELECT RAISE(ABORT,'An undone food merge is immutable'); END""",
    """CREATE TRIGGER immutable_merge_undo_delete BEFORE DELETE ON food_merge_undos
        BEGIN SELECT RAISE(ABORT,'An undone food merge is immutable'); END""",
    # A relationship that one household stopped using in a merge. The merge is saved after its effects.
    """CREATE TABLE retired_relations (
        household_id TEXT NOT NULL REFERENCES households(id),
        relation_id TEXT NOT NULL REFERENCES food_relations(id),
        merge_id TEXT NOT NULL REFERENCES food_merges(id) DEFERRABLE INITIALLY DEFERRED,
        PRIMARY KEY(household_id,relation_id)
    )""",
), seeds=SEEDS)

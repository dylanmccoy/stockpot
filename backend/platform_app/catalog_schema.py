"""Forward-only catalog migration."""
MIGRATION_5 = (
    """CREATE TABLE food_categories (
        id TEXT PRIMARY KEY, household_id TEXT REFERENCES households(id),
        name TEXT NOT NULL, normalized TEXT NOT NULL
    )""",
    """CREATE UNIQUE INDEX category_scope_name ON food_categories(COALESCE(household_id,''),normalized)""",
    """CREATE TABLE foods (
        id TEXT PRIMARY KEY, household_id TEXT REFERENCES households(id),
        name TEXT NOT NULL, normalized TEXT NOT NULL, form TEXT NOT NULL,
        category_id TEXT REFERENCES food_categories(id),
        status TEXT NOT NULL CHECK(status IN ('curated','draft','approved'))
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
    """CREATE TABLE catalog_operations (
        actor_id TEXT NOT NULL REFERENCES users(id), operation_id TEXT NOT NULL,
        payload_hash TEXT NOT NULL, response TEXT NOT NULL, PRIMARY KEY(actor_id,operation_id)
    )""",
    "UPDATE platform_version SET version = 5",
)
CATALOG_TABLES = frozenset({"food_categories", "foods", "food_aliases", "food_relations", "catalog_operations"})

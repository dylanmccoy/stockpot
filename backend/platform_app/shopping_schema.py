"""The household's shopping list, one row per thing to buy.

A null passes a CHECK, so each rule compares what is null. Why an item was added is checked in code,
where the list of reasons can grow without a table change.
"""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    # `requirement_ids` says what the item covers in `revision_id`, as `shopping.py` describes.
    # Items with the same food can share one stock change.
    """CREATE TABLE shopping_items (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        version INTEGER NOT NULL CHECK (version >= 1),
        added_by TEXT NOT NULL REFERENCES users(id),
        added_at TEXT NOT NULL,
        added_from TEXT NOT NULL,
        name TEXT NOT NULL CHECK (trim(name) <> ''),
        food_id TEXT REFERENCES foods(id),
        amount TEXT,
        unit TEXT,
        state TEXT NOT NULL DEFAULT '',
        basis TEXT NOT NULL DEFAULT '',
        package_size TEXT,
        packages INTEGER CHECK (packages >= 1),
        amount_edited INTEGER NOT NULL DEFAULT 0 CHECK (amount_edited IN (0, 1)),
        food_edited INTEGER NOT NULL DEFAULT 0 CHECK (food_edited IN (0, 1)),
        uncertain INTEGER NOT NULL DEFAULT 0 CHECK (uncertain IN (0, 1)),
        optional INTEGER NOT NULL DEFAULT 0 CHECK (optional IN (0, 1)),
        recipe_id TEXT REFERENCES recipes(id),
        revision_id TEXT REFERENCES revisions(id),
        requirement_ids TEXT CHECK (json_type(requirement_ids) = 'array' AND json_array_length(requirement_ids) > 0),
        ticked_by TEXT REFERENCES users(id),
        ticked_at TEXT,
        received_purchase_id TEXT,
        received_by TEXT REFERENCES users(id),
        received_at TEXT,
        received_amount TEXT,
        received_unit TEXT,
        stock_change_id TEXT REFERENCES stock_changes(id),
        CHECK (packages IS NULL OR package_size IS NOT NULL),
        CHECK ((recipe_id IS NULL) = (revision_id IS NULL)),
        CHECK ((recipe_id IS NULL) = (requirement_ids IS NULL)),
        CHECK ((ticked_by IS NULL) = (ticked_at IS NULL)),
        CHECK ((received_at IS NULL) = (received_purchase_id IS NULL)),
        CHECK ((received_at IS NULL) = (received_by IS NULL)),
        CHECK (received_at IS NOT NULL OR (received_amount IS NULL AND stock_change_id IS NULL)),
        CHECK (received_amount IS NOT NULL OR received_unit IS NULL)
    )""",
    "CREATE INDEX shopping_items_household ON shopping_items(household_id, received_at)",
    "CREATE INDEX shopping_items_recipe ON shopping_items(recipe_id)",
))

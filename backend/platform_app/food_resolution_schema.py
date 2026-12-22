"""Food proposals and measurement reviews. Each answer stays on the proposal's owned jobs."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    """CREATE TABLE food_proposals (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        actor_id TEXT NOT NULL REFERENCES users(id),
        recipe_id TEXT NOT NULL REFERENCES recipes(id),
        revision_id TEXT NOT NULL REFERENCES revisions(id),
        occurrence_id TEXT NOT NULL,
        requirement INTEGER CHECK (requirement >= 0),
        choice INTEGER CHECK (choice >= 0),
        task TEXT NOT NULL CHECK (task IN ('food-rank', 'measurement-spans')),
        state TEXT NOT NULL CHECK (state IN ('open', 'approved', 'cancelled', 'superseded')),
        frozen TEXT NOT NULL,
        digest TEXT NOT NULL,
        decision TEXT,
        applied_revision TEXT REFERENCES revisions(id),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CHECK ((task = 'food-rank') = (requirement IS NOT NULL AND choice IS NOT NULL)),
        CHECK ((state = 'approved') = (decision IS NOT NULL)),
        CHECK ((state = 'approved') = (applied_revision IS NOT NULL))
    )""",
    """CREATE UNIQUE INDEX food_proposals_open ON food_proposals(recipe_id, occurrence_id, requirement, choice)
        WHERE state = 'open'""",
    # A measurement review has no choice, and NULLs never collide in the index above.
    """CREATE UNIQUE INDEX food_proposals_open_spans ON food_proposals(recipe_id, occurrence_id)
        WHERE state = 'open' AND task = 'measurement-spans'""",
    "CREATE INDEX food_proposals_recipe ON food_proposals(recipe_id)",
))

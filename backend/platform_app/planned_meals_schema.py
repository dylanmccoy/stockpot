"""Planned meals: a recipe, a saved meal or leftovers on one day.

A plan names what is eaten, never a revision. The rules one row can break are checked here. A null
passes a CHECK, so each rule compares what is null. The limit for a day and which cook fits a plan are
checked by the feature.
"""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    """CREATE TABLE planned_meals (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        version INTEGER NOT NULL CHECK (version >= 1),
        created_by TEXT NOT NULL REFERENCES users(id),
        created_at TEXT NOT NULL,
        planned_on TEXT NOT NULL
            CHECK (planned_on IS date(planned_on) AND planned_on BETWEEN '2000-01-01' AND '2999-12-31'),
        slot TEXT NOT NULL CHECK (slot IN ('breakfast', 'lunch', 'dinner', 'snack')),
        position INTEGER NOT NULL CHECK (typeof(position) = 'integer' AND position >= 0),
        kind TEXT NOT NULL CHECK (kind IN ('cook', 'leftovers')),
        recipe_id TEXT REFERENCES recipes(id),
        meal_id TEXT REFERENCES meals(id) ON DELETE CASCADE,
        scale TEXT,
        portions INTEGER CHECK (portions IS NULL OR (typeof(portions) = 'integer' AND portions BETWEEN 1 AND 1000)),
        leftover_of_id TEXT REFERENCES planned_meals(id) ON DELETE SET NULL,
        cook_record_id TEXT UNIQUE REFERENCES cook_records(id),
        cook_session_id TEXT REFERENCES cook_sessions(id) ON DELETE SET NULL,
        CHECK ((recipe_id IS NULL) != (meal_id IS NULL)),
        CHECK ((kind = 'cook') = (scale IS NOT NULL)),
        CHECK ((kind = 'leftovers') = (portions IS NOT NULL)),
        CHECK (leftover_of_id IS NULL OR (kind = 'leftovers' AND leftover_of_id != id)),
        CHECK (cook_record_id IS NULL OR (kind = 'cook' AND recipe_id IS NOT NULL AND cook_session_id IS NULL)),
        CHECK (cook_session_id IS NULL OR kind = 'cook')
    )""",
    "CREATE INDEX planned_meals_day ON planned_meals(household_id, planned_on)",
    "CREATE INDEX planned_meals_recipe ON planned_meals(recipe_id)",
    "CREATE INDEX planned_meals_meal ON planned_meals(meal_id)",
    # One cook fulfils at most one plan of the same recipe or meal.
    """CREATE UNIQUE INDEX planned_meals_cook_session
        ON planned_meals(cook_session_id, COALESCE(recipe_id, meal_id))""",
    # A linked cook and the plan that leftovers come from would no longer match.
    """CREATE TRIGGER planned_meal_subject BEFORE UPDATE OF household_id, kind, recipe_id, meal_id ON planned_meals
        BEGIN SELECT RAISE(ABORT, 'A planned meal keeps what it is a plan for'); END""",
))

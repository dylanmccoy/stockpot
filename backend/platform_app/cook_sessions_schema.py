"""Cook sessions: one immutable snapshot each, the recipes it pins, the lines checked so far, the timers,
the one schedule in force and what the cook reported about its tasks."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    # `touched_at` is when the cook was last started or changed, whatever changed.
    """CREATE TABLE cook_sessions (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        actor_id TEXT NOT NULL REFERENCES users(id),
        started_at TEXT NOT NULL,
        touched_at TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('active','abandoned','completed')),
        version INTEGER NOT NULL CHECK(version >= 1),
        checks_version INTEGER NOT NULL CHECK(checks_version BETWEEN 1 AND version),
        paused_at TEXT,
        guidance TEXT NOT NULL CHECK(guidance IN ('self_paced','guided')),
        snapshot TEXT NOT NULL
    )""",
    "CREATE INDEX cook_sessions_household ON cook_sessions(household_id, state)",
    """CREATE TRIGGER immutable_cook_session_snapshot BEFORE UPDATE OF snapshot ON cook_sessions
       BEGIN SELECT RAISE(ABORT, 'A cook session keeps the snapshot it started with'); END""",
    """CREATE TABLE cook_session_pins (
        cook_session_id TEXT NOT NULL REFERENCES cook_sessions(id) ON DELETE CASCADE,
        recipe_id TEXT NOT NULL REFERENCES recipes(id),
        revision_id TEXT NOT NULL REFERENCES revisions(id),
        PRIMARY KEY(cook_session_id, revision_id)
    )""",
    "CREATE INDEX cook_session_pins_recipe ON cook_session_pins(recipe_id)",
    # A row means checked. Unchecking a line deletes its row.
    """CREATE TABLE cook_session_checks (
        cook_session_id TEXT NOT NULL REFERENCES cook_sessions(id) ON DELETE CASCADE,
        scope_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('ingredient','step')),
        line_id TEXT NOT NULL,
        PRIMARY KEY(cook_session_id, scope_id, kind, line_id)
    )""",
    # The deadline while it runs or the seconds left while it is paused. An ended timer keeps the one it had.
    # A timer can name one step or one action of a scope.
    """CREATE TABLE cook_session_timers (
        id TEXT PRIMARY KEY NOT NULL,
        cook_session_id TEXT NOT NULL REFERENCES cook_sessions(id) ON DELETE CASCADE,
        label TEXT NOT NULL,
        scope_id TEXT,
        action_id TEXT,
        step_id TEXT,
        duration_seconds INTEGER NOT NULL CHECK(duration_seconds >= 1),
        started_at TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('running','paused','cancelled','acknowledged')),
        deadline_at TEXT,
        remaining_seconds INTEGER CHECK(remaining_seconds >= 1),
        CHECK((scope_id IS NULL) = (action_id IS NULL AND step_id IS NULL)),
        CHECK(action_id IS NULL OR step_id IS NULL),
        CHECK((deadline_at IS NULL) != (remaining_seconds IS NULL)),
        CHECK(state != 'running' OR deadline_at IS NOT NULL),
        CHECK(state != 'paused' OR remaining_seconds IS NOT NULL)
    )""",
    "CREATE INDEX cook_session_timers_session ON cook_session_timers(cook_session_id)",
    # The request with the cook's answers about shared tools, and the solver's reply in minutes from `from_at`. A new schedule replaces the row.
    # `version` is the cook session's when it was saved. `outcome` is what the target came to. `baseline` has the start and
    # finish of each task when the cook last saved a schedule. What is worked out again after a task action keeps it.
    """CREATE TABLE cook_session_schedules (
        cook_session_id TEXT PRIMARY KEY NOT NULL REFERENCES cook_sessions(id) ON DELETE CASCADE,
        version INTEGER NOT NULL CHECK(version >= 1),
        saved_at TEXT NOT NULL,
        from_at TEXT NOT NULL,
        mode TEXT NOT NULL CHECK(mode IN ('start_now','ready_by')),
        ready_by_at TEXT,
        time_zone TEXT NOT NULL,
        plating_minutes TEXT NOT NULL,
        equipment_answers TEXT NOT NULL,
        outcome TEXT CHECK(outcome IN ('met','impossible','unproven')),
        solution TEXT NOT NULL,
        baseline TEXT NOT NULL,
        CHECK((mode = 'ready_by') = (ready_by_at IS NOT NULL)),
        CHECK((mode = 'ready_by') = (outcome IS NOT NULL))
    )""",
    # What the cook reported about the tasks, one row for each write, named by the version it made. `task_reports` reads
    # them. Undoing one made since the cook last saved a schedule deletes it. Undoing an older one adds an `undo` row, as
    # that schedule was planned around it. `again` only planned again at its time. A delay is told in minutes and applied
    # as an instant: the task starts no earlier than `held_minutes` after `held_from_at`.
    """CREATE TABLE cook_session_reports (
        cook_session_id TEXT NOT NULL REFERENCES cook_sessions(id) ON DELETE CASCADE,
        version INTEGER NOT NULL CHECK(version >= 1),
        at TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('start','complete','delay','undo','again')),
        task_id TEXT,
        undone TEXT CHECK(undone IN ('start','complete','delay')),
        delay_minutes TEXT NOT NULL,
        added_active_minutes TEXT NOT NULL,
        added_passive_minutes TEXT NOT NULL,
        held_from_at TEXT,
        held_minutes TEXT,
        PRIMARY KEY(cook_session_id, version),
        CHECK((kind = 'again') = (task_id IS NULL)),
        CHECK((kind = 'undo') = (undone IS NOT NULL)),
        CHECK(kind = 'delay' OR (delay_minutes = '0' AND added_active_minutes = '0' AND added_passive_minutes = '0')),
        CHECK((held_from_at IS NULL) = (held_minutes IS NULL)),
        CHECK((delay_minutes = '0') = (held_from_at IS NULL))
    )""",
))

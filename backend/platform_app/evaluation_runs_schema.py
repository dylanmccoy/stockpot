"""Household evaluation runs. A finished run never changes."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    """CREATE TABLE evaluation_runs (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        actor_id TEXT NOT NULL REFERENCES users(id),
        manifest_id TEXT NOT NULL,
        baseline TEXT NOT NULL,
        manifest TEXT NOT NULL,
        started_at TEXT NOT NULL,
        deadline_at REAL NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('running', 'complete', 'failed')),
        finished_at TEXT,
        report TEXT,
        error_code TEXT,
        CHECK ((state = 'running' AND finished_at IS NULL AND report IS NULL AND error_code IS NULL)
            OR (state = 'complete' AND finished_at IS NOT NULL AND report IS NOT NULL AND error_code IS NULL)
            OR (state = 'failed' AND finished_at IS NOT NULL AND report IS NULL AND error_code IS NOT NULL))
    )""",
    "CREATE UNIQUE INDEX evaluation_runs_running ON evaluation_runs(household_id) WHERE state = 'running'",
    "CREATE INDEX evaluation_runs_household ON evaluation_runs(household_id, started_at)",
    """CREATE TRIGGER evaluation_runs_finished BEFORE UPDATE ON evaluation_runs WHEN OLD.state != 'running'
        BEGIN SELECT RAISE(ABORT, 'A finished evaluation run cannot change'); END""",
))

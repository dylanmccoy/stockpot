"""Household evaluation runs, offline and queued. A finished run, attempt and a frozen case never change."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    # An offline run finishes inside its request, by a deadline. A queued run waits for the worker and
    # keeps its results on its attempts, so it has neither a deadline nor a report.
    """CREATE TABLE evaluation_runs (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        actor_id TEXT NOT NULL REFERENCES users(id),
        kind TEXT NOT NULL CHECK (kind IN ('offline', 'queued')),
        manifest_id TEXT NOT NULL,
        baseline TEXT NOT NULL,
        manifest TEXT NOT NULL,
        settings TEXT,
        started_at TEXT NOT NULL,
        deadline_at REAL,
        state TEXT NOT NULL CHECK (state IN ('pending', 'running', 'complete', 'failed', 'cancelled')),
        finished_at TEXT,
        report TEXT,
        error_code TEXT,
        CHECK ((kind = 'offline' AND settings IS NULL AND deadline_at IS NOT NULL AND (
                (state = 'running' AND finished_at IS NULL AND report IS NULL AND error_code IS NULL)
                OR (state = 'complete' AND finished_at IS NOT NULL AND report IS NOT NULL AND error_code IS NULL)
                OR (state = 'failed' AND finished_at IS NOT NULL AND report IS NULL AND error_code IS NOT NULL)))
            OR (kind = 'queued' AND settings IS NOT NULL AND deadline_at IS NULL AND report IS NULL AND (
                (state IN ('pending', 'running') AND finished_at IS NULL AND error_code IS NULL)
                OR (state IN ('complete', 'cancelled') AND finished_at IS NOT NULL AND error_code IS NULL)
                OR (state = 'failed' AND finished_at IS NOT NULL AND error_code IS NOT NULL))))
    )""",
    "CREATE UNIQUE INDEX evaluation_runs_running ON evaluation_runs(household_id, kind) WHERE state = 'running'",
    "CREATE INDEX evaluation_runs_household ON evaluation_runs(household_id, started_at)",
    """CREATE TRIGGER evaluation_runs_finished BEFORE UPDATE ON evaluation_runs
        WHEN OLD.state NOT IN ('pending', 'running')
        BEGIN SELECT RAISE(ABORT, 'A finished evaluation run cannot change'); END""",
    """CREATE TABLE evaluation_cases (
        run_id TEXT NOT NULL REFERENCES evaluation_runs(id),
        case_id TEXT NOT NULL,
        frozen TEXT NOT NULL,
        digest TEXT NOT NULL,
        request_digest TEXT NOT NULL,
        blocked TEXT,
        PRIMARY KEY (run_id, case_id)
    )""",
    "CREATE INDEX evaluation_cases_request ON evaluation_cases(request_digest)",
    """CREATE TRIGGER evaluation_cases_frozen BEFORE UPDATE ON evaluation_cases
        BEGIN SELECT RAISE(ABORT, 'A frozen evaluation case cannot change'); END""",
    """CREATE TABLE evaluation_attempts (
        id TEXT PRIMARY KEY NOT NULL,
        run_id TEXT NOT NULL,
        case_id TEXT NOT NULL,
        repetition INTEGER NOT NULL CHECK (repetition BETWEEN 1 AND 10),
        position INTEGER NOT NULL CHECK (position >= 1),
        state TEXT NOT NULL CHECK (state IN ('pending', 'active', 'complete', 'failed', 'cancelled')),
        job_id TEXT UNIQUE REFERENCES owned_jobs(id),
        source_id TEXT REFERENCES evaluation_attempts(id),
        result TEXT,
        error_code TEXT,
        error_detail TEXT,
        finished_at TEXT,
        UNIQUE (run_id, case_id, repetition),
        UNIQUE (run_id, position),
        FOREIGN KEY (run_id, case_id) REFERENCES evaluation_cases(run_id, case_id),
        CHECK (state != 'active' OR job_id IS NOT NULL),
        CHECK (state != 'complete' OR (result IS NULL) != (source_id IS NULL)),
        CHECK (state != 'failed' OR error_code IS NOT NULL),
        CHECK (result IS NULL OR state IN ('complete', 'failed')),
        CHECK ((finished_at IS NOT NULL) = (state IN ('complete', 'failed', 'cancelled')))
    )""",
    "CREATE UNIQUE INDEX evaluation_attempts_active ON evaluation_attempts(run_id) WHERE state = 'active'",
    """CREATE TRIGGER evaluation_attempts_finished BEFORE UPDATE ON evaluation_attempts
        WHEN OLD.state IN ('complete', 'failed', 'cancelled')
        BEGIN SELECT RAISE(ABORT, 'A finished evaluation attempt cannot change'); END""",
))

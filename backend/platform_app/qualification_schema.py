"""Saved qualifications: which finished runs were compared, and what a person recorded about them."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    # The report is computed from the runs on every read. The verdict and rules are what the person saw.
    """CREATE TABLE evaluation_qualifications (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        actor_id TEXT NOT NULL REFERENCES users(id),
        variable TEXT NOT NULL CHECK (variable = 'model'),
        findings TEXT NOT NULL CHECK (json_valid(findings)),
        rationale TEXT,
        verdict TEXT NOT NULL CHECK (verdict IN (
            'insufficient_evidence', 'blocked', 'needs_rationale', 'eligible_for_review')),
        rules TEXT NOT NULL,
        created_at TEXT NOT NULL,
        CHECK (verdict != 'needs_rationale' OR rationale IS NOT NULL)
    )""",
    "CREATE INDEX evaluation_qualifications_household ON evaluation_qualifications(household_id, created_at)",
    """CREATE TRIGGER evaluation_qualifications_saved BEFORE UPDATE ON evaluation_qualifications
        BEGIN SELECT RAISE(ABORT, 'A saved qualification cannot change'); END""",
    """CREATE TABLE evaluation_qualification_runs (
        qualification_id TEXT NOT NULL REFERENCES evaluation_qualifications(id),
        run_id TEXT NOT NULL REFERENCES evaluation_runs(id),
        side TEXT NOT NULL CHECK (side IN ('baseline', 'candidate')),
        PRIMARY KEY (qualification_id, run_id)
    )""",
    """CREATE TRIGGER evaluation_qualification_runs_saved BEFORE UPDATE ON evaluation_qualification_runs
        BEGIN SELECT RAISE(ABORT, 'A saved qualification cannot change'); END""",
))

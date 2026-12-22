"""Unverified examples of measurement wording nobody knows. P23B2 reviews and exports them."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    """CREATE TABLE challenge_candidates (
        id TEXT PRIMARY KEY NOT NULL,
        version INTEGER NOT NULL CHECK (version = 1),
        household_id TEXT NOT NULL REFERENCES households(id),
        proposal_id TEXT NOT NULL REFERENCES food_proposals(id),
        occurrence_id TEXT NOT NULL,
        job_id TEXT NOT NULL REFERENCES owned_jobs(id),
        input_digest TEXT NOT NULL,
        source_family TEXT NOT NULL,
        reason TEXT NOT NULL CHECK (reason = 'unfamiliar'),
        parser_version TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status = 'unverified'),
        created_at TEXT NOT NULL,
        UNIQUE (household_id, proposal_id, occurrence_id, input_digest)
    )""",
    "CREATE INDEX challenge_candidates_proposal ON challenge_candidates(proposal_id)",
))

"""Owner-scoped durable jobs. The owner is synthetic, so it has no foreign key to a domain table."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    """CREATE TABLE owned_jobs (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        owner_kind TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        input_version INTEGER NOT NULL CHECK (input_version >= 1),
        input_digest TEXT NOT NULL,
        task TEXT NOT NULL,
        attempt INTEGER NOT NULL CHECK (attempt >= 1),
        frozen_input TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('queued', 'sending', 'uncertain', 'submitted', 'complete',
            'cancelled', 'failed', 'superseded', 'needs_attention')),
        problem TEXT,
        detail TEXT,
        next_due REAL NOT NULL,
        claim_token TEXT,
        claim_expires REAL,
        remote_id TEXT,
        cancel_requested INTEGER NOT NULL DEFAULT 0 CHECK (cancel_requested IN (0, 1)),
        calls INTEGER NOT NULL DEFAULT 0 CHECK (calls >= 0),
        active_seconds REAL NOT NULL DEFAULT 0 CHECK (active_seconds >= 0),
        result TEXT,
        created_at REAL NOT NULL,
        updated_at REAL NOT NULL,
        UNIQUE(household_id, owner_kind, owner_id, input_version, input_digest, task, attempt)
    )""",
    "CREATE INDEX owned_jobs_due ON owned_jobs(state, next_due)",
    "CREATE INDEX owned_jobs_owner ON owned_jobs(household_id, owner_kind, owner_id, task)",
    """CREATE TABLE owned_job_grants (
        household_id TEXT NOT NULL REFERENCES households(id),
        owner_kind TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        task TEXT NOT NULL,
        grants INTEGER NOT NULL CHECK (grants >= 0),
        PRIMARY KEY(household_id, owner_kind, owner_id, task)
    )""",
))

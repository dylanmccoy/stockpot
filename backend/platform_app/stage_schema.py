"""Durable stage records. One row per submission, so earlier attempts are preserved.

`import_id` has no foreign key: a queued job must still be cancellable after its
import is deleted.
"""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    """CREATE TABLE import_stages (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        actor_id TEXT NOT NULL REFERENCES users(id),
        import_id TEXT NOT NULL,
        task TEXT NOT NULL,
        attempt INTEGER NOT NULL,
        request_key TEXT NOT NULL,
        request_after TEXT,
        client_key TEXT NOT NULL,
        input_digest TEXT NOT NULL,
        input_revision TEXT NOT NULL,
        output_kind TEXT NOT NULL,
        versions TEXT NOT NULL,
        requested TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('queued', 'sending', 'submitted', 'complete',
            'failed', 'superseded', 'cancelled', 'needs_attention')),
        problem TEXT,
        detail TEXT,
        external_id TEXT,
        provider_status TEXT,
        execution TEXT,
        result TEXT,
        prompt_sha256 TEXT CHECK (length(prompt_sha256) = 64),
        raw_output TEXT,
        raw_output_cut INTEGER NOT NULL DEFAULT 0
            CHECK (raw_output_cut = 0 OR (raw_output_cut = 1 AND raw_output IS NOT NULL)),
        remote_cancel TEXT CHECK (remote_cancel IN ('requested', 'confirmed', 'unconfirmed')),
        backoff INTEGER NOT NULL DEFAULT 0,
        next_at REAL NOT NULL,
        lease_token TEXT,
        lease_until REAL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        budget_import_id TEXT NOT NULL,
        lineage_id TEXT NOT NULL,
        stage_digest TEXT NOT NULL,
        scope TEXT,
        decisions TEXT,
        active_seconds REAL,
        active_complete INTEGER,
        UNIQUE(actor_id, request_key)
    )""",
    "CREATE INDEX import_stages_due ON import_stages(next_at)",
    "CREATE INDEX import_stages_import ON import_stages(import_id, task)",
    "CREATE INDEX import_stages_budget ON import_stages(household_id, budget_import_id)",
    """CREATE TABLE import_stage_grants (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        budget_import_id TEXT NOT NULL,
        import_id TEXT NOT NULL,
        task TEXT NOT NULL,
        budget TEXT NOT NULL CHECK (budget IN ('calls', 'active_seconds')),
        allowance REAL NOT NULL,
        actor_id TEXT NOT NULL REFERENCES users(id),
        operation_id TEXT NOT NULL,
        after TEXT,
        payload_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(actor_id, operation_id)
    )""",
))

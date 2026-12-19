"""Durable stage records. One row per submission, so earlier attempts are preserved.

`import_id` has no foreign key: a queued job must still be cancellable after its
import is deleted.
"""

STAGE_TABLES = frozenset({"import_stages"})

MIGRATION_12 = (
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
        state TEXT NOT NULL CHECK (state IN ('pending', 'running', 'waiting', 'submitted', 'complete',
            'failed', 'skipped', 'cancelled', 'needs_attention')),
        problem TEXT,
        detail TEXT,
        external_id TEXT,
        provider_status TEXT,
        execution TEXT,
        result TEXT,
        raw_output TEXT,
        remote_cancel TEXT CHECK (remote_cancel IN ('requested', 'confirmed', 'unconfirmed')),
        backoff INTEGER NOT NULL DEFAULT 0,
        next_at REAL NOT NULL,
        lease_token TEXT,
        lease_until REAL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(actor_id, request_key)
    )""",
    "CREATE INDEX import_stages_due ON import_stages(next_at)",
    "CREATE INDEX import_stages_import ON import_stages(import_id, task)",
    "UPDATE platform_version SET version = 12",
)

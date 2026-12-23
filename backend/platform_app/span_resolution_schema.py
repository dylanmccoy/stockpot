"""Unverified examples of measurement wording nobody knows, and the review of every challenge case."""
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
        state TEXT NOT NULL CHECK (state = 'unverified'),
        created_at TEXT NOT NULL,
        UNIQUE (household_id, proposal_id, occurrence_id, input_digest)
    )""",
    "CREATE INDEX challenge_candidates_proposal ON challenge_candidates(proposal_id)",
    # What people decided about challenge cases. A case is computed, so `case_ids` lists every ID it had.
    # The evidence is what the person saw. Removing it deletes the row, and `withdrawn` then keeps an
    # older decision from counting again. A row holds the answer a person gave, never the source.
    """CREATE TABLE challenge_decisions (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        number INTEGER NOT NULL CHECK (number >= 1),
        case_ids TEXT NOT NULL CHECK (json_type(case_ids) = 'array'),
        state TEXT NOT NULL CHECK (state IN ('verified', 'rejected', 'withdrawn')),
        evidence_kind TEXT CHECK (evidence_kind IN ('food_proposal', 'evaluation_attempt', 'import')),
        evidence_id TEXT,
        input_sha256 TEXT,
        expected TEXT CHECK (expected IS NULL OR json_type(expected) = 'object'),
        reason TEXT,
        correction_origin TEXT CHECK (correction_origin = 'household_preference'),
        actor_id TEXT REFERENCES users(id),
        decided_at TEXT NOT NULL,
        UNIQUE (household_id, number),
        CHECK ((state = 'verified') = (expected IS NOT NULL)),
        CHECK (state = 'rejected' OR correction_origin IS NULL),
        CHECK ((state = 'withdrawn') = (evidence_kind IS NULL)),
        CHECK ((evidence_kind IS NULL) = (evidence_id IS NULL)),
        CHECK ((evidence_kind IS NULL) = (input_sha256 IS NULL)),
        CHECK ((evidence_kind IS NULL) = (reason IS NULL)),
        CHECK ((evidence_kind IS NULL) = (actor_id IS NULL))
    )""",
    "CREATE INDEX challenge_decisions_evidence ON challenge_decisions(household_id, evidence_kind, evidence_id)",
    """CREATE TRIGGER challenge_decisions_saved BEFORE UPDATE ON challenge_decisions
        BEGIN SELECT RAISE(ABORT, 'A saved challenge decision cannot change'); END""",
    # Another name for a recorded source family. The newest row of each counts, and null takes it back.
    """CREATE TABLE challenge_families (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        number INTEGER NOT NULL CHECK (number >= 1),
        recorded_family TEXT NOT NULL,
        assigned_family TEXT,
        actor_id TEXT NOT NULL REFERENCES users(id),
        assigned_at TEXT NOT NULL,
        UNIQUE (household_id, number)
    )""",
    """CREATE TRIGGER challenge_families_saved BEFORE UPDATE ON challenge_families
        BEGIN SELECT RAISE(ABORT, 'A saved family assignment cannot change'); END""",
))

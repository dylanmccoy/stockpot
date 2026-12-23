"""Households, users, sign-in sessions and the codes that let someone join a household."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    """CREATE TABLE households (
        id TEXT PRIMARY KEY NOT NULL
    )""",
    """CREATE TABLE users (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL
    )""",
    """CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id),
        expires_at INTEGER NOT NULL
    )""",
    # Only the hash of a code. `open` past `expires_at` means expired.
    """CREATE TABLE join_codes (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        created_by TEXT NOT NULL REFERENCES users(id),
        code_hash TEXT NOT NULL UNIQUE,
        state TEXT NOT NULL CHECK (state IN ('open', 'used', 'cancelled')),
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
    )""",
    "CREATE INDEX join_codes_household ON join_codes(household_id)",
))

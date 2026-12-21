"""Households, users and sign-in sessions."""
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
))

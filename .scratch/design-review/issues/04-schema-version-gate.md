# Enforce schema compatibility on start / restore / update / rollback

Status: wontfix
Type: task
Severity: med-high
Blocked by: —
Related: ../../post-v1-route/issues/08-alembic-adoption.md
Parent: ../README.md

## Problem

`create_all()` adds tables, never columns. Restore validates table names only.
Update/rollback validation is `import app.main`, which never opens the DB. So
a `models.py` change pulled into the shared checkout goes live on the next
supervisor restart, and an old-era snapshot passes restore then 500s. Update
validation also silently depends on import-time `app = create_app(...)`.

Triage: do this as a cheap stopgap now, or fold into post-v1 ticket 08 (Alembic).

## Evidence

- `backend/app/main.py:132,177`, `backend/app/restore.py:216`, `deploy/lib.sh:307-314`
- `README.md:455-457,501-506` — "same schema era" only documented

## Options

- **(recommended)** Stamp `PRAGMA user_version = SCHEMA_VERSION` in lifespan; one Python `check_schema(db_path)` called by start, restore, update, rollback; refuse on mismatch.
- Adopt Alembic now (ticket 08) — while only one prod DB exists.
- `deploy_validate_build` opens a copy of the live DB and diffs `PRAGMA table_info` vs `Base.metadata`.

## Acceptance

- Bumping `SCHEMA_VERSION` without a migration makes start/update refuse with a clear message.
- Restoring a snapshot with a different version is refused.

## Source

Cross-seam D #4.

## Comments

- 2026-12-23: V1 is being retired. Dylan uses only the platform once it is ready. The platform checks the whole schema whenever it opens, backs up or restores a file, and refuses another one unchanged.

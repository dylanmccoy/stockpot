# One maintenance / DB lock shared by supervise, keeper, deploy and ops

Status: wontfix — replaced by [H03](../../../docs/platform/tickets/H03.md)
Type: task
Severity: high
Blocked by: —
Parent: ../README.md

## Problem

Nothing coordinates the processes that touch the app or the DB file:

- `update`/`rollback` call `control.sh stop/start` while `supervise.sh` (3s poll) restarts the app mid-swap; the switch's `start` then fails "already running" → restore path `rm -rf`s the dist being served.
- Keeper Scheduled Task repeats every 5 min; after a clean `wsl-keeper.sh stop` it starts again (README claims it stays stopped).
- `restore.replace_database` "writers stopped" is a docstring only; a live uvicorn keeps writing to the unlinked inode (silent loss). Stale `-journal`/`-wal` not checked.
- `provision`/`recover` likewise assume a stopped app.

## Evidence

- `deploy/lib.sh:378-396`, `deploy/supervise.sh:235-263`, README runbooks 9/10/13 (`README.md:423-512,741-746`)
- `deploy/windows/register-keeper-task.ps1:168-170`, `README.md:1118-1120`
- `backend/app/restore.py:100,247`, `app/recover.py:8`, `app/provision.py:10`

## Options

- **(recommended)** `flock` on `$RECIPE_DEPLOY_RUNTIME_DIR/db.lock`, held by the app for its lifetime; supervise/keeper skip restarts while a `maintenance` lock exists; update/rollback/restore/provision/recover take it (non-blocking, refuse if held) with a trap to release. Python side additionally does `BEGIN EXCLUSIVE` + refuses on sibling `-journal/-wal/-shm`.
- `deploy/maintenance.sh <cmd>` that stops keeper → runs op → restarts; operators never call ops raw.
- Python ops probe `127.0.0.1:$PORT/api/health` and refuse if it answers.

## Acceptance

- `test_deploy.py` case: update and rollback succeed with `supervise.sh start` active.
- `restore --replace` / `provision` / `recover` refuse while the app runs.
- Keeper does not restart during maintenance; README runbooks 9/10/13/18 updated.

## Source

Wave-1 deploy #1, #2; ops #1; cross-seam D #8.

## Comments

- 2026-12-23: V1 is being retired. Dylan uses only the platform once it is ready. What still matters on the platform moved to [H03](../../../docs/platform/tickets/H03.md). The rest is not carried over.

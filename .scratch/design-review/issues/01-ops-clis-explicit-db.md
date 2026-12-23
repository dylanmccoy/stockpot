# Ops CLIs must target the live DB explicitly

Status: wontfix — replaced by [H02](../../../docs/platform/tickets/H02.md)
Type: task
Severity: high
Blocked by: —
Parent: ../README.md

## Problem

`provision` / `recover` (and `restore` defaults) fall back to
`settings.database_url` = cwd-relative `sqlite:///./recipe.db`, i.e.
`backend/recipe.db` (the dev DB). The live DB is
`~/.local/share/recipe-app/recipe.db`, resolved only in `deploy/lib.sh`.
Following the README runbook edits the wrong DB and reports success.

## Evidence

- `backend/scripts/provision.py:68`, `backend/scripts/recover.py:50` — `args.database_url or settings.database_url`
- `backend/app/config.py:11,14` — `env_file=".env"`, default `sqlite:///./recipe.db`
- `README.md:286-288,329-332` — runbook runs them with no DB argument
- `deploy/lib.sh:110,185` — the only resolver of the real path

## Options

- **(recommended)** Ops CLIs require `--database` (no default); add thin `deploy/*.sh` wrappers passing `$RECIPE_DEPLOY_DB_FILE`; runbook calls the wrappers.
- Python CLIs refuse relative / in-checkout DB paths (mirror the `lib.sh:190` guard).
- CLIs read `deploy.env` themselves (third config reader — avoid).

## Acceptance

- Running any ops CLI without an explicit DB exits non-zero with a clear message.
- Runbooks 6/7 (provision/recover) use the wrapper; a `test_deploy.py` case proves the wrapper hits `RECIPE_DEPLOY_DB_FILE`.

## Source

Design review 2026-09-26, cross-seam D #1.

## Comments

- 2026-12-23: V1 is being retired. Dylan uses only the platform once it is ready. What still matters on the platform moved to [H02](../../../docs/platform/tickets/H02.md). The rest is not carried over.

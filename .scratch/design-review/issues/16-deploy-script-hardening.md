# Deploy script hardening (rollback scope, build path, error handling, config)

Status: wontfix — replaced by [H03](../../../docs/platform/tickets/H03.md)
Type: task
Severity: med
Blocked by: 03
Parent: ../README.md

## Problem

- Rollback is frontend-only: backend code + `.venv` are always live; `update.sh` runs `uv sync` before validation; `--staging-dir` skips it; no SHA recorded per build (`lib.sh:330-352`, `update.sh:513-535`).
- `install.sh` ignores `RECIPE_DEPLOY_FRONTEND_DIST` and rebuilds the live dist in place (`install.sh:7,59-62`).
- `set -e` is off inside `deploy_switch_build` (called as an `if` condition); restore path reports "rolled back" even when restart failed (`lib.sh:380-394`, `update.sh:558`, `rollback.sh:696`).
- `deploy.env` silently overrides exported env (`lib.sh:38-47`).
- Numeric config unvalidated: bad `SUPERVISE_INTERVAL` → tight loop; `BUILD_KEEP=0` deletes the just-archived build.
- ps1 scripts duplicate distro/checkout config; `$Distro` unquoted.
- README runbook drift: runbook 13 wrong `cd`/`run &`, nonexistent `wsl-keeper.sh start`, stale runbook numbers in scripts.

## Options

- **(recommended)** Record git SHA + `uv.lock` hash per archived build, rollback refuses on mismatch; move `uv sync` after validation; shared `deploy_build_frontend <outdir>`; explicit step checks with distinct exit code for "restore also failed"; env-wins precedence; `_deploy_require_int`; ps1 read `deploy.env`; test that greps README `deploy/*.sh <subcmd>` against usage lines.
- Full release dirs behind a `current` symlink.

## Acceptance

- `test_deploy.py` cases for each bullet; shellcheck stays clean.

## Source

Wave-1 deploy #3–#8, #10.

## Comments

- 2026-12-23: V1 is being retired. Dylan uses only the platform once it is ready. What still matters on the platform moved to [H03](../../../docs/platform/tickets/H03.md). The rest is not carried over.

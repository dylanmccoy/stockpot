# Make deploy tests hermetic and test the config the host actually runs

Status: wontfix — replaced by [H03](../../../docs/platform/tickets/H03.md)
Type: task
Severity: med
Blocked by: 02
Parent: ../README.md

## Problem

- `test_control_lifecycle_uses_one_explicit_db_from_any_cwd` (`test_deploy.py:256`) and `test_recover_deployment_from_a_scheduled_snapshot` (`:1119`) fail locally because the developer's `backend/recipe.db` exists; the fixture points `RECIPE_DEPLOY_CHECKOUT` at the real repo (`:98-108`). Test bugs, green only on clean CI.
- `install.sh:74-76` silently adopts `backend/recipe.db` when no `--adopt-from` — implicit adopt tested 0×.
- Every harness sets `RECIPE_DEPLOY_ENV_FILE` to a nonexistent file, so the real `deploy.env` + `.env` combination is tested 0× (why ticket 02 was invisible).
- Same flows tested 2–3× (adoption, update, rollback in pytest + two Playwright suites via three `.mjs` servers); 0× for ps1, schema drift, runbook-style ops CLIs. `test_deploy.py` (1787 lines, fixed port 8988) runs in the unit CI job.

## Options

- **(recommended)** Remove implicit adopt (require `--adopt-from`); tests compare `backend/recipe.db` existence/mtime before vs after; add one test with `deploy.env.example` + hostile `backend/.env` + hostile `frontend/.env` asserting effective prod values; merge deployment + update Playwright suites on one `e2e/boot-deployment.mjs`; move `test_deploy.py` to its own marker/CI job.
- Run deploy tests against a throwaway `git worktree`.

## Acceptance

- Full backend suite green on a dev machine with `backend/recipe.db` and `.env` files present.

## Source

Cross-seam D #3, #5, #6; wave-1 contract (duplicated Playwright servers).

## Comments

- 2026-12-23: V1 is being retired. Dylan uses only the platform once it is ready. What still matters on the platform moved to [H03](../../../docs/platform/tickets/H03.md). The rest is not carried over.

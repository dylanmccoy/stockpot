# Isolate production config from dev `.env` files

Status: wontfix — replaced by [H03](../../../docs/platform/tickets/H03.md)
Type: task
Severity: high
Blocked by: —
Parent: ../README.md

## Problem

`RECIPE_DEPLOY_CHECKOUT` is the dev checkout. `control.sh` `cd`s into
`backend/`, so pydantic loads dev `backend/.env`; `update.sh`/`install.sh`
`npm run build` load dev `frontend/.env`. Only `RECIPE_ALLOW_REGISTRATION` is
pinned (`deploy/deploy.env:135`). Effects today:

- Prod bundle `frontend/dist/assets/index-DN1H2Vun.js` contains the "Create an account" form (`VITE_ENABLE_REGISTER=1`); backend 403s it.
- CORS origins, session TTL, registration code leak from dev `.env` unpinned.
- Local `npm run test:e2e:production -g "registration stays closed"` fails; CI is green only because it has no `.env`.

Decision needed: separate checkout vs. pinning env.

## Evidence

- `deploy/deploy.env` (`RECIPE_DEPLOY_CHECKOUT=/home/dylan/projects/dylan/recipe`)
- `deploy/control.sh:115`, `backend/app/config.py:11`
- `deploy/install.sh:59`, `deploy/update.sh:74-76`, `frontend/.env:5`
- `pages/Login.tsx:118`, `RegisterForm.tsx:136` (comment claims prod never mounts it)

## Options

- **(recommended)** Prod builds/runs from a separate `git worktree` at a tag; Vite `--mode production` + committed `.env.production`; `Settings` uses `env_file=None` when `frontend_dist` is set.
- Keep one checkout; `lib.sh` exports every app `RECIPE_*` key explicitly; build with `VITE_ENABLE_REGISTER=` empty.
- Drive the register form from a runtime `GET /api/auth/config` so there is one switch.

## Acceptance

- Prod bundle contains no sign-up UI even with a hostile `frontend/.env` present.
- Effective prod settings are independent of `backend/.env` (test with a hostile file present — see ticket 17).
- `net-check.sh` asserts `/api/auth/register` → 403.

## Source

Cross-seam C #1, D #2. Verified on disk 2026-09-26.

## Comments

- 2026-12-23: V1 is being retired. Dylan uses only the platform once it is ready. What still matters on the platform moved to [H03](../../../docs/platform/tickets/H03.md). The rest is not carried over.

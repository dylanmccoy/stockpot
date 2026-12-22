# backend/AGENTS.md

## Platform work

[Backend platform map](platform_app/AGENTS.md) pairs each feature with source files, requirements and tests.

Use [the platform plan](../docs/platform/README.md) and its ticket contracts.
Start with the [platform file map](../docs/platform/implementation.md#find-the-existing-path),
[transaction rules](../docs/platform/implementation.md#authenticated-reads-and-writes)
and [platform tests](../docs/platform/testing.md).
Use a separate, unused database path after a
[schema change](../docs/platform/implementation.md#schema-changes). Never reset a
database as a side effect of model changes.

## V1 maintenance

The remaining sections apply only to v1. Import direction is one-way in `app/`.
`config → database → models → schemas/routers → main`.
Full architecture and the command table are in the root `AGENTS.md`.

## Read only what the ticket cites

`.scratch/backend-v1/spec.md` is ~1700 lines (v1 planning was archived there
from `docs/spec.md` — the `docs/` path no longer exists). Do **not** read it
whole. Every feature area maps to 2–3 sections and one test file — read those,
nothing else. The ticket's **Spec:** field names the exact anchors.

To read one section: `grep -nE '^#{1,6} ' .scratch/backend-v1/spec.md` for the
line-numbered heading list, then `Read` with `offset`/`limit` bounded to the
cited section.

| Area | `.scratch/backend-v1/spec.md` §§ | Test file |
| --- | --- | --- |
| `normalize.py` (food-name canonicalization) | 2.1 | `tests/test_normalize.py` |
| `units.py` (unit tokens, buckets, to/from base, `Quantity`) | 2.2 | `tests/test_units.py` |
| `services/ingredient_parse.py` (pasted line → structured) | 2.3 | `tests/test_ingredient_parse.py` |
| `config.py` / `database.py` / `main.py` / `security.py` | 3.1–3.4 | `tests/test_config.py`, `test_engine_listeners.py`, `test_exception_handlers.py` |
| `services/inventory_math.py` — `aggregate`, `check_availability`, `generate_lines`, `add_to_inventory_calc`, `deduct_calc` | 4, 4.1–4.5 | `tests/test_inventory_math.py` |
| Auth API (`routers/auth.py`) | 5.1 | `tests/test_auth.py` |
| Recipes CRUD (`routers/recipes.py`) | 5.2 | `tests/test_recipes.py` |
| Availability endpoint | 5.3 | `tests/test_recipes.py` |
| Cook + made-history | 5.4 | `tests/test_recipes.py`, `tests/test_cook_logs.py` |
| Inventory API (`routers/inventory.py`) | 5.5 + §1 "inventory_items" | `tests/test_inventory.py` |
| Grocery API (`routers/grocery.py`) | 5.6 + §1 "grocery_*" | `tests/test_grocery.py` |
| Concurrency / transactions | 6 | `tests/test_transactions.py`, `tests/test_concurrency.py` |
| Locked contract oracles (R-7) | 7 "Locked contract oracles" | per oracle-lock ticket |

All data-model tables live in `.scratch/backend-v1/spec.md` §1. Phase checkboxes
to tick on close: `.scratch/backend-v1/issues/phase-N.md`. Ticket dependency
order and the R-7 rules: `.scratch/backend-v1/issues/README.md`.

## File map (`backend/app/`)

| File | Responsibility |
| --- | --- |
| `config.py` | `Settings` (pydantic-settings). All config from `RECIPE_`-prefixed env / `backend/.env`. Knobs: `database_url`, `cors_origins`, `frontend_dist`. |
| `database.py` | `engine`, `SessionLocal`, `Base`, `get_db()` dependency. SQLite → `check_same_thread=False`. No module-level session. |
| `models.py` | Every ORM table (SQLAlchemy 2.0 `Mapped[...]`). |
| `normalize.py` | Pure: food-name normalization. |
| `units.py` | Pure: `normalize_unit_token`, `bucket_of`, `to_base`/`from_base`, `Quantity`. |
| `security.py` | Password hashing, session-token mint/verify, `get_current_user`. |
| `backup.py` | `create_backup()` — live SQLite snapshot via the online backup API (private-household-deployment ticket 02a). CLI wrapper: `scripts/backup.py`. Unattended daily scheduling: `deploy/backup-run.sh` + `deploy/windows/register-backup-task.ps1` (ticket 07a). |
| `backup_status.py` | `gather()` / `prune()` — read the snapshot directory + `backup-runs.log` for the latest success, its age, and the latest failure (flags no success / older than the 24h target), and count-based local retention that a failed run can't defeat (private-household-deployment ticket 07b). CLI wrapper: `scripts/backup_status.py`; `deploy/backup-run.sh` calls it `--prune` after each successful snapshot. |
| `restore.py` | `recover_snapshot()` — validate a snapshot and materialize a session-cleared copy at a new path (private-household-deployment ticket 02b; never overwrites an existing DB). `replace_database()` — recover a snapshot *over* the existing configured DB with writers stopped, preserving the current DB as a snapshot first and refusing if that preservation/validation fails (ticket 02c). CLI wrapper: `scripts/restore.py` (`--replace`). The end-to-end deployment recovery — pick the newest scheduled snapshot (07a) → `--replace` → restart → verify access, within the one-day target — is README runbook 15 / ticket 07c (`tests/test_deploy.py`). |
| `provision.py` | `provision_accounts()` — create household logins directly in a stopped deployment's DB using `RegisterRequest` validation + `hash_password`, no token issued, registration never opened (private-household-deployment ticket 03a). CLI wrapper: `scripts/provision.py`. |
| `recover.py` | `recover_password()` — reset one existing account's password (`hash_password`) directly in a stopped deployment's DB and delete all of its sessions; other users and household records untouched, never creates an account (private-household-deployment ticket 03b). CLI wrapper: `scripts/recover.py`. |
| `schemas/` | Pydantic request/response models, one module per resource, re-exported from `schemas/__init__.py`. `*Read` uses `from_attributes=True`. |
| `routers/` | One `APIRouter` per resource, each with its own `/api/<x>` prefix. Register in `main.py` via `app.include_router(...)`. |
| `services/ingredient_parse.py` | Pure: pasted-line → structured ingredient. |
| `services/inventory_math.py` | Pure calc layer for inventory / availability / grocery / cook (spec §4). |
| `main.py` | Builds the `FastAPI` app, CORS, `include_router`; opt-in built-frontend serving when `Settings.frontend_dist` is set (`_mount_frontend`: entry doc + assets in ticket 01a, client-side-route fallback in 01b). Schema = a lifespan `Base.metadata.create_all()` — no migrations. |

## V1 invariants

- V1 startup only creates missing tables. Test schema changes in an isolated database.
- Mutating routers carry `route_class=TransactionRoute` and `Depends(get_current_user)`.
  The `tests/test_transactions.py` route-class guard must stay green.
- Handlers never commit; use `db.flush()` when ids or defaults are needed before returning. Missing row → `HTTPException(404)`.
- `TransactionRoute` owns the commit; `get_db` owns session lifetime. A Core
  `UPDATE` does **not** fire the ORM `onupdate` — bind `_utcnow()` explicitly.
- The three R-7 oracle-lock tickets (`phase-4a`, `-5a`, `-6a`) deliver an
  **accepted, locked, non-green** black-box suite. They do not go green. Every
  other ticket ends `cd backend && uv run pytest -n 4 --dist worksteal` green.
- `.scratch/backend-v1/spec.md` is edited only via a paired spec+test change
  when a locked oracle proves it wrong (`.scratch/backend-v1/plan.md`
  §Independent contract-test gate).
- Do not read `docs/frontend/` — it is not backend implementation authority
  (`.scratch/backend-v1/plan.md` §"Phase scope fence").

## Commands

Full table in root `AGENTS.md`. From `backend/`: `uv run pytest -n 4 --dist worksteal` (all),
`uv run pytest tests/test_inventory.py::test_name` (one).

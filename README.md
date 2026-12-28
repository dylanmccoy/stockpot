# Stockpot

A household recipe manager: structured recipes with their food, amounts and steps,
stock, meal plans, shopping lists and cooking. A FastAPI + SQLAlchemy + SQLite backend
serves a React + TypeScript frontend.

- **Run it for a household** · [Household operation](docs/platform/operations.md) installs, updates, backs up and rolls back on the household PC.
- **Work on it** · Start with the [plan](docs/platform/README.md) and its [roadmap](docs/platform/tickets/README.md).
- **The first app** · It is no longer here. [Household operation](docs/platform/operations.md) says where its code and data are.

## Layout

- `backend/` — the app in `platform_app/`, the household installation in `platform_deploy/`, tools in `scripts/`, tests in `tests/`. Managed with `uv`.
- `frontend/` — the app in `src/platform/`, browser tests in `platform-e2e/`. Vite, React and TypeScript, managed with `npm`.
- `deploy/` — the commands and the Windows task of the household installation.
- `docs/platform/` — plan, contracts, guides and tickets.

## Develop

Two terminals, from the root of the repository. `make help` lists all commands.

```bash
make install        # the packages of both
make dev-backend    # the API on http://127.0.0.1:8019, with a database of its own
make dev-frontend   # the page on http://127.0.0.1:5179
```

- Register with the code `dev`. The database is `backend/dev.db` in this checkout. For another one, run `make dev-backend STOCKPOT_PLATFORM_DB=<absolute path>`.
- The [installation guide](docs/platform/install.md) has the settings, the operator commands and local AI.
- Never point a development server at the database of the household.

## Check

```bash
make lint           # Ruff and ESLint, as in CI
make typecheck      # basedpyright and tsc
make test           # pytest and Vitest
make build          # type check and production build
```

The browser tests need Chromium, once: `npx playwright install --with-deps chromium`. From `frontend/`:

```bash
npx playwright test --config playwright.platform.config.ts
```

[Test a platform ticket](docs/platform/testing.md) has the focused commands.

## CI

Two workflows run parallel jobs on pull requests and on pushes to `main`.
`.github/workflows/checks.yml` has `backend-checks` and always runs.
`.github/workflows/ci.yml` has the other jobs and skips a change to only `docs/`
and Markdown. `.github/actions/setup` installs the locked dependencies and
caches them.

A push to `main` skips the suites if the same code passed them in the last seven
days, mostly in its own pull request. The job `tested` then links to that run.
`.github/code-key.sh` decides what is the same code: everything but docs. To run
everything anyway, such as for a release candidate: `gh workflow run ci.yml --ref main`.

- **backend** — `uv run pytest -n auto --dist worksteal`, split in five with
  `--shard 1/5` to `--shard 5/5`. Leaves out the tests marked `alone` or `docs`.
- **backend-checks** — `uv run ruff check`, `uv run basedpyright`, the ticket
  check, `uv run pytest -m "alone or docs"` and `shellcheck` on every script: the
  time limits that need a quiet machine, and the tests that read docs.
- **frontend** — `npm run test:run`, in two shards.
- **frontend-checks** — `npm run lint`, `npm run format:check`,
  `npm run api:check` and `npm run build`.
- **platform-browser** — the platform Playwright suite in eight parts, made by
  `platform-e2e/shard.sh`: every eighth test goes to the same part.
- **platform-browser-repeat** — on a pull request, each browser test file that it
  changes, five times.

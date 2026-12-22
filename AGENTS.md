# AGENTS.md

Single source of truth for every coding agent. Each `CLAUDE.md` here only points to
the `AGENTS.md` beside it, so put edits in `AGENTS.md`. The root one is a symlink:
an `@` import there is skipped when Claude starts in a subfolder.

## Communication style

- **Lead with the answer.** First 1–3 sentences (or a short table) state the
  outcome/conclusion. Supporting detail follows — never make the reader parse
  a paragraph to find the point.
- **Prefer lists and tables to prose.** If a sentence has more than one
  clause of justification or more than one item, it's probably a bullet list.
- **One idea per line.** Avoid stacking qualifiers/parentheticals into a
  single dense sentence — split them into short sentences or sub-bullets.
- **Rationale gets a clause, not a paragraph**, unless the user asks "why" or
  is choosing between options. State *what*, only elaborate *why* on request
  or when it changes a decision.
- **For multi-part work** (a plan, a multi-file change, several findings):
  give a one-line summary per part first (e.g. a table), then full detail
  underneath or on request — don't make the summary and the detail the same
  wall of text.
- Keep all the technical specifics (exact names, numbers, edge cases) — cut
  redundant framing and throat-clearing, not information.

## Commands

All backend commands run from `backend/`; all frontend commands from `frontend/`.

| Task | Command |
| --- | --- |
| Install backend deps | `uv sync` |
| Run backend (dev) | `uv run uvicorn app.main:app --reload` (serves on :8000, OpenAPI at `/docs`) |
| Run all backend tests | `uv run pytest -n 4 --dist worksteal` (4 parallel workers; drop both flags to debug with `-s` or `--pdb`) |
| Run one backend test | `uv run pytest tests/test_recipes.py::test_create_and_list_recipe` |
| Lint backend | `uv run ruff check` (mistakes only; rules in `pyproject.toml`) |
| Add a backend dep | `uv add <pkg>` (runtime) / `uv add --dev <pkg>` (dev) |
| Install frontend deps | `npm install` |
| Run frontend (dev) | `npm run dev` (serves on :5173, proxies `/api` → `:8000`) |
| Type-check + build frontend | `npm run build` |
| Type-check only | `npm run typecheck` |
| Lint frontend | `npm run lint` (ESLint; `.eslintrc.cjs`) |
| Format frontend | `npm run format` / check with `npm run format:check` (Prettier) |
| Run frontend tests | `npm run test:run` (Vitest + MSW) |
| Run browser E2E / visual tests | `npm run test:e2e` (Playwright; boots the dev server itself — Vite only, no backend) |
| Run auth integration E2E vs real backend | `npm run test:integration` (needs `uv` on PATH; `playwright.integration.config.ts` boots an isolated throwaway-DB backend + Vite on dedicated ports) |
| Run production-serving smoke E2E | `npm run build && npm run test:e2e:production` (needs `uv` on PATH; boots the *built* frontend behind a real backend, one origin, no dev proxy — see root `README.md` "Operating the server" #4) |
| Update visual baselines | `npm run test:e2e:update` (regenerate on the same OS CI uses) |
| One-time Playwright browser setup | `npx playwright install --with-deps chromium` (the `--with-deps` half needs root) |

Local dev needs two terminals: backend and frontend.

## Architecture

Two independent apps in one repo; the only contract between them is the JSON HTTP
API under `/api`.

**Per-area maps.** `backend/AGENTS.md` and `frontend/AGENTS.md` are the navigation
maps for each app: file map, the feature-area → spec-section → test-file table, and
the invariants agents keep re-deriving. Read the one for the app you're working in
before opening spec files, and let each ticket's **Files:** / **Spec:** / **Tests:**
header point you at the exact sections.

- **Backend** (`backend/app/`) — layered FastAPI, one-way imports
  `config → database → models → schemas/routers → main`. Mutating routers use
  `route_class=TransactionRoute`, which owns the commit; `get_db` only owns
  session lifetime — handlers commit nothing themselves. Tests wire the app
  via `create_app(test_settings, test_engine)`, the only test-database seam
  (real HTTP through `TestClient`, no dependency overrides). V1 creates
  missing tables at startup. Use a separate platform development database.
  Follow the [fresh schema policy](docs/platform/implementation.md#schema-changes)
  while fixtures are disposable. Never delete a database on model edits.
- **Frontend** (`frontend/src/`) — Vite + React 18 + TS strict, `react-router-dom`
  v6, TanStack Query for all server state, CSS Modules + a token layer, MSW for
  tests. Built mock-first against MSW, wired to real endpoints as each backend
  phase lands.

**Platform work** follows [the platform plan](docs/platform/README.md) and
[ticket order](docs/platform/tickets/README.md). Use the
[backend map](backend/platform_app/AGENTS.md), [frontend map](frontend/src/platform/AGENTS.md),
[implementation workflow](docs/platform/implementation.md) and
[platform test commands](docs/platform/testing.md). These supersede v1 contracts
and phase rules for this initiative. Use isolated fixtures and leave v1 data alone.

**V1 doc partition.**

- Backend v1 planning is archived under `.scratch/backend-v1/` (`spec.md`,
  `plan.md`, `issues/phase-*.md`, `issues/issues.md`); `docs/decisions.md` and
  `docs/features.md` remain live in `docs/`.
- Frontend planning lives in `docs/frontend/` and is **not backend implementation
  authority** — a backend phase must not read it as a requirement source or edit
  it (`.scratch/backend-v1/plan.md` §"Phase scope fence").
- Frontend work reads `.scratch/backend-v1/spec.md` as the contract.

## Active efforts

| Effort (`.scratch/<slug>/`) | Status |
| --- | --- |
| `backend-v1` | archived — shipped, spec/plan frozen |
| `backend-v1-grilling` | archived — decisions folded into `backend-v1/spec.md` |
| `frontend-v1` | archived — shipped, all tickets `done` |
| `private-household-deployment` | archived — shipped, host commissioning (ticket 08) complete |
| `post-v1-route` | active — ongoing research/backlog (wayfinder map) |
| `design-review` | active — 23 fix tickets from the 2026-09-26 seam + cross-seam design review |

## Agent skills

- For `/implement`, `/stockpot-implement` or `$implement` on a platform ticket,
  follow the [project workflow](.agents/skills/implement/SKILL.md) once.
  It supersedes personal implement defaults for this repository. In Claude,
  `/stockpot-implement` selects it directly if a personal command shadows it.

- **Issue tracker** — issues and specs as markdown files under
  `.scratch/<feature-slug>/`. See `docs/agents/issue-tracker.md`.
- **Triage labels** — five canonical roles, each label string equal to its name.
  See `docs/agents/triage-labels.md`.
- **Domain docs** — single-context: `CONTEXT.md` + `docs/adr/` at the repo
  root. See `docs/agents/domain.md`.
